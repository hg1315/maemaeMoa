"""이슈(버그 제보·요청)와 앱 버전 API (계약 "이슈 (버그 제보·요청)").

- 이슈 본문·제목에는 사용자가 금액이나 종목을 적을 수 있다. 로그에 찍지 않는다.
- 첨부는 캡처 업로드와 같은 판정(실제 디코딩한 형식, 화소 수는 디코딩 전에 확인)을 쓴다.
  파일 이름은 첨부 id(uuid)로만 만들고, 올린 파일 이름은 쓰지 않는다. 데이터 폴더의 issues/ 아래에 두고
  정적으로 공개하지 않는다(인증된 GET으로만 준다).
- 파일과 DB: 임시 폴더에 쓴 뒤 같은 트랜잭션 안에서 제자리로 옮기고, 실패하면 옮긴 파일을 지운다.
  이슈를 지우면 행을 먼저 지우고(첨부 행은 함께 지워진다) 그다음 파일을 지운다.
"""

from __future__ import annotations

import json
import os
import sqlite3
import tempfile
import threading
import uuid
from collections.abc import Mapping
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import TYPE_CHECKING, Any

from fastapi import FastAPI, Request
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import UploadFile
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.responses import JSONResponse, Response

from . import images
from .config import MAX_ISSUE_ATTACHMENT_BYTES, MAX_ISSUE_ATTACHMENTS, MAX_JSON_BYTES
from .database import Database
from .errors import ApiError
from .metadata import _choice, _integer, invalid, is_storable

if TYPE_CHECKING:
    from .runtime import Runtime

KINDS = ("bug", "request")
STATUSES = ("open", "in_progress", "question", "done", "wontfix")
CLOSED = frozenset({"done", "wontfix"})
STATUS_FILTERS = (*STATUSES, "active")
CONTEXT_KEYS = ("route", "viewport", "user_agent", "theme")
CONTEXT_VALUE_MAX = 300
TITLE_MAX, BODY_MAX, RESOLUTION_MAX, FIXED_IN_MAX = 120, 5000, 2000, 40
DEFAULT_LIMIT, MAX_LIMIT = 50, 200
CREATE_FIELDS = ("kind", "title", "body", "context", "asset_id")
PATCH_FIELDS = ("kind", "title", "body", "status", "resolution", "fixed_in")
ATTACHMENT_CACHE_CONTROL = "private, no-store"

_NOT_FOUND = "이슈를 찾을 수 없습니다."
_ATTACHMENT_NOT_FOUND = "첨부를 찾을 수 없습니다."
_LABELS = {"kind": "종류", "title": "제목", "body": "내용", "status": "상태", "resolution": "처리 내용", "fixed_in": "고친 버전"}


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# ── 검증 ─────────────────────────────────────────────────────────────


def _text(value: Any, field: str, limit: int) -> str:
    label = _LABELS[field]
    if not isinstance(value, str) or not is_storable(value):
        raise invalid(f"{label}은(는) 문자열이어야 합니다.")
    if len(value) > limit:
        raise invalid(f"{label}은(는) {limit}자까지 입력할 수 있습니다.")
    return value


def _title(value: Any) -> str:
    title = _text(value, "title", 10**6).strip()
    if not title:
        raise invalid("제목을 입력해 주세요.")
    if len(title) > TITLE_MAX:
        raise invalid(f"제목은 {TITLE_MAX}자까지 입력할 수 있습니다.")
    return title


def _choice_value(value: Any, field: str, choices: tuple[str, ...]) -> str:
    if not isinstance(value, str) or value not in choices:
        raise invalid(f"{_LABELS[field]} 값이 올바르지 않습니다.")
    return value


def _fixed_in(value: Any) -> str | None:
    if value is None:
        return None
    text = _text(value, "fixed_in", 10**6).strip()
    if len(text) > FIXED_IN_MAX:
        raise invalid(f"고친 버전은 {FIXED_IN_MAX}자까지 입력할 수 있습니다.")
    return text or None


def _context(value: Any) -> dict[str, str]:
    if value is None:
        return {}
    if not isinstance(value, dict):
        raise invalid("함께 보내는 정보(context)는 JSON 객체여야 합니다.")
    unknown = [key for key in value if key not in CONTEXT_KEYS]
    if unknown:
        raise invalid(f"함께 보내는 정보에는 {', '.join(CONTEXT_KEYS)}만 넣을 수 있습니다.")
    context: dict[str, str] = {}
    for key in CONTEXT_KEYS:
        if key not in value:
            continue
        item = value[key]
        if not isinstance(item, str) or not is_storable(item):
            raise invalid("함께 보내는 정보의 값은 문자열이어야 합니다.")
        if len(item) > CONTEXT_VALUE_MAX:
            raise invalid(f"함께 보내는 정보의 값은 {CONTEXT_VALUE_MAX}자까지입니다.")
        context[key] = item
    return context


def _only(payload: Any, fields: tuple[str, ...], what: str) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise invalid(f"{what} 내용은 JSON 객체로 보내 주세요.")
    if any(key not in fields for key in payload):
        raise invalid(f"{what}에 넣을 수 없거나 알 수 없는 항목이 들어 있습니다.")
    return payload


def parse_create(payload: Any) -> dict[str, Any]:
    payload = _only(payload, CREATE_FIELDS, "제보")
    if "kind" not in payload:
        raise invalid("버그인지 요청인지(kind) 골라 주세요.")
    if "title" not in payload:
        raise invalid("제목을 입력해 주세요.")
    asset_id = payload.get("asset_id")
    if asset_id is not None and not (isinstance(asset_id, str) and is_storable(asset_id)):
        raise invalid("asset_id는 캡처 id 문자열이나 null이어야 합니다.")
    return {
        "kind": _choice_value(payload["kind"], "kind", KINDS),
        "title": _title(payload["title"]),
        "body": _text(payload.get("body", ""), "body", BODY_MAX) if payload.get("body") is not None else "",
        "context": _context(payload.get("context")),
        "asset_id": asset_id,
    }


def parse_patch(payload: Any) -> dict[str, Any]:
    payload = _only(payload, PATCH_FIELDS, "이슈 수정")
    changes: dict[str, Any] = {}
    if "kind" in payload:
        changes["kind"] = _choice_value(payload["kind"], "kind", KINDS)
    if "title" in payload:
        changes["title"] = _title(payload["title"])
    if "body" in payload:
        changes["body"] = _text(payload["body"], "body", BODY_MAX)
    if "status" in payload:
        changes["status"] = _choice_value(payload["status"], "status", STATUSES)
    if "resolution" in payload:
        changes["resolution"] = _text(payload["resolution"], "resolution", RESOLUTION_MAX)
    if "fixed_in" in payload:
        changes["fixed_in"] = _fixed_in(payload["fixed_in"])
    return changes


def _issue_id(value: str) -> int:
    if not value.isascii() or not value.isdigit() or len(value) > 18:
        raise ApiError(404, _NOT_FOUND)
    return int(value)


# ── 저장소 ───────────────────────────────────────────────────────────


class IssueStore:
    def __init__(self, database: Database, data_dir: Path, app_version: str | None, app_commit: str | None) -> None:
        self._database = database
        self.folder = data_dir / "issues"
        self._staging = data_dir / "tmp"
        self._version = app_version
        self._commit = app_commit
        # 첨부 판정(디코딩)은 한 번에 하나만 한다(RAM 2GB 장비).
        self._decode_lock = threading.Lock()

    def request_wake(self) -> dict[str, Any]:
        """제보 내용 없이 순번·요청 시각만 기록한다. DB 잠금으로 프로세스 간 중복도 막는다."""
        path = self.folder.parent / "wake.json"
        with self._database.write():
            now = datetime.now(timezone.utc)
            previous = json.loads(path.read_text(encoding="utf-8")) if path.exists() else None
            if previous is not None and now - datetime.fromisoformat(previous["requested_at"]) < timedelta(seconds=60):
                return {"accepted": False, "requested_at": previous["requested_at"]}
            requested_at = now.isoformat().replace("+00:00", "Z")
            record = {"seq": previous["seq"] + 1 if previous else 1, "requested_at": requested_at}
            temporary = None
            try:
                with tempfile.NamedTemporaryFile(
                    mode="w", encoding="utf-8", dir=path.parent, prefix=".wake-", suffix=".tmp", delete=False
                ) as handle:
                    temporary = Path(handle.name)
                    json.dump(record, handle)
                os.replace(temporary, path)
            finally:
                if temporary is not None:
                    temporary.unlink(missing_ok=True)
            return {"accepted": True, "requested_at": requested_at}

    def attachment_path(self, attachment_id: str, image_format: str) -> Path:
        return self.folder / f"{attachment_id}.{images.EXTENSIONS[image_format]}"

    # 조회

    def _json(self, connection: sqlite3.Connection, row: sqlite3.Row) -> dict[str, Any]:
        attachments = [
            {
                "id": item["id"],
                "url": f"/api/issues/{row['id']}/attachments/{item['id']}",
                "width": item["width"],
                "height": item["height"],
            }
            for item in connection.execute(
                "SELECT id, width, height FROM issue_attachments WHERE issue_id = ? ORDER BY created_at, rowid",
                (row["id"],),
            )
        ]
        return {
            "id": row["id"],
            "kind": row["kind"],
            "title": row["title"],
            "body": row["body"],
            "status": row["status"],
            "resolution": row["resolution"],
            "fixed_in": row["fixed_in"],
            "context": json.loads(row["context"]),
            "app_version": row["app_version"],
            "app_commit": row["app_commit"],
            "asset_id": row["asset_id"],
            "attachments": attachments,
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
            "closed_at": row["closed_at"],
        }

    def _get(self, connection: sqlite3.Connection, issue_id: int) -> dict[str, Any] | None:
        row = connection.execute("SELECT * FROM issues WHERE id = ?", (issue_id,)).fetchone()
        return self._json(connection, row) if row else None

    def get(self, issue_id: int) -> dict[str, Any]:
        with self._database.read() as connection:
            issue = self._get(connection, issue_id)
        if issue is None:
            raise ApiError(404, _NOT_FOUND)
        return issue

    def search(self, params: Mapping[str, str]) -> dict[str, Any]:
        status = _choice(params, "status", STATUS_FILTERS, "상태")
        kind = _choice(params, "kind", KINDS, "종류")
        limit = _integer(params, "limit", DEFAULT_LIMIT, 1, MAX_LIMIT, "limit")
        offset = min(_integer(params, "offset", 0, 0, None, "offset"), 2**62)
        where: list[str] = []
        values: list[Any] = []
        if status == "active":
            where.append("status IN ('open', 'in_progress')")
        elif status is not None:
            where.append("status = ?")
            values.append(status)
        if kind is not None:
            where.append("kind = ?")
            values.append(kind)
        condition = f" WHERE {' AND '.join(where)}" if where else ""
        with self._database.read() as connection:
            total = connection.execute(f"SELECT COUNT(*) FROM issues{condition}", values).fetchone()[0]
            rows = connection.execute(
                f"SELECT * FROM issues{condition} ORDER BY id DESC LIMIT ? OFFSET ?", [*values, limit, offset]
            ).fetchall()
            items = [self._json(connection, row) for row in rows]
            counts = {status_name: 0 for status_name in STATUSES}
            for row in connection.execute("SELECT status, COUNT(*) AS count FROM issues GROUP BY status"):
                counts[row["status"]] = row["count"]
        return {"items": items, "total": int(total), "counts": counts}

    # 쓰기

    def create(self, values: dict[str, Any]) -> dict[str, Any]:
        now = _now()
        with self._database.write() as connection:
            if values["asset_id"] is not None and connection.execute(
                "SELECT 1 FROM assets WHERE id = ?", (values["asset_id"],)
            ).fetchone() is None:
                raise invalid("제보에 연결한 캡처를 찾을 수 없습니다.")
            cursor = connection.execute(
                "INSERT INTO issues (kind, title, body, status, resolution, fixed_in, context, app_version, app_commit, "
                "asset_id, created_at, updated_at, closed_at) VALUES (?, ?, ?, 'open', '', NULL, ?, ?, ?, ?, ?, ?, NULL)",
                (
                    values["kind"], values["title"], values["body"], json.dumps(values["context"], ensure_ascii=False),
                    self._version, self._commit, values["asset_id"], now, now,
                ),
            )
            issue = self._get(connection, int(cursor.lastrowid))
        assert issue is not None
        return issue

    def update(self, issue_id: int, changes: dict[str, Any]) -> dict[str, Any]:
        with self._database.write() as connection:
            row = connection.execute("SELECT status, closed_at FROM issues WHERE id = ?", (issue_id,)).fetchone()
            if row is None:
                raise ApiError(404, _NOT_FOUND)
            if changes:
                columns = dict(changes)
                if "status" in changes:
                    was_closed = row["status"] in CLOSED
                    if changes["status"] in CLOSED:
                        # 닫힌 채로 done↔wontfix만 바꾸면 처음 닫은 시각을 둔다.
                        columns["closed_at"] = row["closed_at"] if was_closed and row["closed_at"] else _now()
                    else:
                        columns["closed_at"] = None
                columns["updated_at"] = _now()
                # 열 이름은 PATCH_FIELDS와 위 고정 이름에서만 온다.
                assignments = ", ".join(f"{column} = ?" for column in columns)
                connection.execute(f"UPDATE issues SET {assignments} WHERE id = ?", [*columns.values(), issue_id])
            issue = self._get(connection, issue_id)
        assert issue is not None
        return issue

    def delete(self, issue_id: int) -> None:
        with self._database.write() as connection:
            # GitHub에 보내는 중(계약 F16)이면 지우지 않는다. 전송 권한도 같은 쓰기 잠금 안에서 잡으므로, 삭제가 먼저
            # 끝났으면 그 뒤의 전송은 제보를 찾지 못해 시작하지 않는다. 연결된 GitHub 글은 자동으로 지우거나 닫지 않는다.
            link = connection.execute("SELECT state FROM github_links WHERE issue_id = ?", (issue_id,)).fetchone()
            if link is not None and link["state"] == "sending":
                raise ApiError(409, "이 제보는 지금 GitHub에 보내는 중이라 지울 수 없습니다. 끝난 뒤에 다시 시도해 주세요.")
            files = connection.execute(
                "SELECT id, format FROM issue_attachments WHERE issue_id = ?", (issue_id,)
            ).fetchall()
            if connection.execute("DELETE FROM issues WHERE id = ?", (issue_id,)).rowcount == 0:
                raise ApiError(404, _NOT_FOUND)
        for item in files:
            _remove(self.attachment_path(item["id"], item["format"]))

    # 첨부

    def _decode(self, data: bytes) -> images.Inspected:
        try:
            with self._decode_lock:
                return images.inspect(data)
        except images.TooManyPixels:
            raise ApiError(413, "첨부 이미지의 화소 수가 4천만을 넘어 올릴 수 없습니다.") from None
        except images.UnsupportedImage:
            raise ApiError(415, "지원하지 않는 이미지입니다. JPEG, PNG, WebP 파일만 첨부할 수 있습니다.") from None

    def add_attachment(self, issue_id: int, upload: UploadFile) -> dict[str, Any]:
        megabytes = MAX_ISSUE_ATTACHMENT_BYTES // (1024 * 1024)
        upload.file.seek(0)
        data = upload.file.read(MAX_ISSUE_ATTACHMENT_BYTES + 1)
        if len(data) > MAX_ISSUE_ATTACHMENT_BYTES:
            raise ApiError(413, f"첨부 이미지는 {megabytes}MB까지 올릴 수 있습니다.")
        # 이슈가 없거나 이미 3장이면 디코딩하기 전에 거절한다(아래 트랜잭션에서 다시 확인한다).
        self._check_room(issue_id)
        inspected = self._decode(data)
        attachment_id = str(uuid.uuid4())
        self.folder.mkdir(parents=True, exist_ok=True)
        self._staging.mkdir(parents=True, exist_ok=True)
        staged = self._staging / f"issue-{attachment_id}.part"
        target = self.attachment_path(attachment_id, inspected.format)
        placed = False
        try:
            with open(staged, "wb") as handle:
                handle.write(data)
                handle.flush()
                os.fsync(handle.fileno())
            with self._database.write() as connection:
                self._room(connection, issue_id)
                connection.execute(
                    "INSERT INTO issue_attachments (id, issue_id, format, width, height, size, created_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (attachment_id, issue_id, inspected.format, inspected.width, inspected.height, len(data), _now()),
                )
                connection.execute("UPDATE issues SET updated_at = ? WHERE id = ?", (_now(), issue_id))
                os.replace(staged, target)
                placed = True
                issue = self._get(connection, issue_id)
        except BaseException:
            if placed:
                _remove(target)
            raise
        finally:
            _remove(staged)
        assert issue is not None
        return issue

    def _check_room(self, issue_id: int) -> None:
        with self._database.read() as connection:
            self._room(connection, issue_id)

    @staticmethod
    def _room(connection: sqlite3.Connection, issue_id: int) -> None:
        if connection.execute("SELECT 1 FROM issues WHERE id = ?", (issue_id,)).fetchone() is None:
            raise ApiError(404, _NOT_FOUND)
        count = connection.execute("SELECT COUNT(*) FROM issue_attachments WHERE issue_id = ?", (issue_id,)).fetchone()[0]
        if count >= MAX_ISSUE_ATTACHMENTS:
            raise invalid(f"첨부는 이슈 하나에 {MAX_ISSUE_ATTACHMENTS}장까지입니다.")

    def attachment_file(self, issue_id: int, attachment_id: str) -> tuple[Path, str]:
        with self._database.read() as connection:
            row = connection.execute(
                "SELECT id, format FROM issue_attachments WHERE id = ? AND issue_id = ?", (attachment_id, issue_id)
            ).fetchone()
        if row is None:
            raise ApiError(404, _ATTACHMENT_NOT_FOUND)
        # 경로는 요청 주소가 아니라 DB에 저장된 id로 만든다.
        return self.attachment_path(row["id"], row["format"]), images.MEDIA_TYPES[row["format"]]

    def delete_attachment(self, issue_id: int, attachment_id: str) -> dict[str, Any]:
        with self._database.write() as connection:
            row = connection.execute(
                "SELECT id, format FROM issue_attachments WHERE id = ? AND issue_id = ?", (attachment_id, issue_id)
            ).fetchone()
            if row is None:
                raise ApiError(404, _ATTACHMENT_NOT_FOUND)
            connection.execute("DELETE FROM issue_attachments WHERE id = ?", (attachment_id,))
            connection.execute("UPDATE issues SET updated_at = ? WHERE id = ?", (_now(), issue_id))
            issue = self._get(connection, issue_id)
        _remove(self.attachment_path(row["id"], row["format"]))
        assert issue is not None
        return issue


def _remove(path: Path) -> None:
    try:
        path.unlink(missing_ok=True)
    except OSError:
        pass  # 남은 파일은 어떤 행도 가리키지 않는다. 백업 목록도 DB 행에서 만든다.


# ── 경로 ─────────────────────────────────────────────────────────────


async def _read_json(request: Request) -> Any:
    body = await request.body()
    try:
        return json.loads(body)
    except (ValueError, RecursionError):
        raise invalid("요청 본문이 올바른 JSON이 아닙니다.") from None


def register(app: FastAPI, runtime: Runtime) -> None:
    """버전·이슈 경로. 인증·Origin·본문 크기는 GuardMiddleware가 이미 검사한다."""

    @app.get("/api/version")
    def get_version() -> JSONResponse:
        return JSONResponse({"version": runtime.app_version, "commit": runtime.app_commit})

    @app.get("/api/issues")
    def list_issues(request: Request) -> JSONResponse:
        return JSONResponse(runtime.issues.search(request.query_params))

    @app.post("/api/issues")
    async def create_issue(request: Request) -> JSONResponse:
        values = parse_create(await _read_json(request))
        return JSONResponse(await run_in_threadpool(runtime.issues.create, values))

    @app.post("/api/issues/wake")
    def request_issue_wake() -> JSONResponse:
        return JSONResponse(runtime.issues.request_wake())

    @app.get("/api/issues/{issue_id}")
    def get_issue(issue_id: str) -> JSONResponse:
        return JSONResponse(runtime.issues.get(_issue_id(issue_id)))

    @app.patch("/api/issues/{issue_id}")
    async def patch_issue(issue_id: str, request: Request) -> JSONResponse:
        number = _issue_id(issue_id)
        changes = parse_patch(await _read_json(request))
        return JSONResponse(await run_in_threadpool(runtime.issues.update, number, changes))

    @app.delete("/api/issues/{issue_id}")
    def delete_issue(issue_id: str) -> JSONResponse:
        runtime.issues.delete(_issue_id(issue_id))
        return JSONResponse({"ok": True})

    @app.post("/api/issues/{issue_id}/attachments")
    async def add_attachment(issue_id: str, request: Request) -> JSONResponse:
        number = _issue_id(issue_id)
        try:
            form = await request.form(max_files=4, max_fields=4, max_part_size=MAX_JSON_BYTES)
        except StarletteHTTPException:
            raise invalid("첨부 요청 형식이 올바르지 않습니다.") from None
        try:
            files = [value for key, value in form.multi_items() if key == "file"]
            if len(files) != 1 or not isinstance(files[0], UploadFile):
                raise invalid("file 항목에 이미지 파일 하나를 넣어 주세요.")
            issue = await run_in_threadpool(runtime.issues.add_attachment, number, files[0])
        finally:
            await form.close()
        return JSONResponse(issue)

    @app.get("/api/issues/{issue_id}/attachments/{attachment_id}")
    def get_attachment(issue_id: str, attachment_id: str) -> Response:
        path, media_type = runtime.issues.attachment_file(_issue_id(issue_id), attachment_id)
        try:
            content = path.read_bytes()
        except OSError:
            raise ApiError(404, _ATTACHMENT_NOT_FOUND) from None
        return Response(content, media_type=media_type, headers={"Cache-Control": ATTACHMENT_CACHE_CONTROL})

    @app.delete("/api/issues/{issue_id}/attachments/{attachment_id}")
    def delete_attachment(issue_id: str, attachment_id: str) -> JSONResponse:
        return JSONResponse(runtime.issues.delete_attachment(_issue_id(issue_id), attachment_id))
