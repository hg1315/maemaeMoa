"""매매모아 서버 진입점.

    python -m uvicorn app.main:app --host 127.0.0.1 --port 8765

`create_app(data_dir, ocr=None, sync_analysis=False)`은 호출할 때마다 서로 독립된 앱을 만든다.
데이터 폴더는 첫 API 요청 때 만든다(이미 데이터가 있으면 서버 시작 때 열어 대기 중인 인식을 이어서 한다).
"""

from __future__ import annotations

import json
import os
import re
from collections.abc import AsyncIterator, Callable, Iterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any
from urllib.parse import quote

from fastapi import FastAPI, Request
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import UploadFile
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.responses import JSONResponse, Response, StreamingResponse

from . import collections_api, devices, github, images, issues, ledger, library
from . import account, app_update, backup, holding_baselines, market_journal, monthly_profit, notes, pwa, server_move
from .compression import CompressionMiddleware
from .setup_code import is_same_machine
from .config import IMAGE_CACHE_CONTROL, MAX_JSON_BYTES, SESSION_COOKIE, SESSION_SECONDS, WEB_DIR
from .security import session_cookie
from .errors import ApiError, install_error_handlers
from .guard import SESSION_SCOPE_KEY, GuardMiddleware
from .metadata import (
    invalid,
    parse_asset_query,
    parse_basis,
    parse_bulk,
    parse_changes,
    parse_collection_name,
    parse_fields,
    parse_month,
)
from .runtime import Runtime
from .suggest import category_of, parse_category
from .uploads import remove_file

_NOT_FOUND = "사진을 찾을 수 없습니다."
ANALYSIS_TARGETS = ("unrecognized", "all")
_STREAM_CHUNK = 64 * 1024

# multipart 파서 한도. 계약의 20개 제한은 UploadService가 413으로 답한다.
_FORM_MAX_FILES = 100
_FORM_MAX_FIELDS = 20

# Windows는 레지스트리의 MIME 설정이 틀릴 수 있어(nosniff면 스크립트가 막힌다) 직접 정한다.
_STATIC_TYPES = {
    ".html": "text/html",
    ".css": "text/css",
    ".js": "text/javascript",
    ".mjs": "text/javascript",
    ".json": "application/json",
    ".webmanifest": "application/manifest+json",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
    ".txt": "text/plain",
}
_UNSAFE_SEGMENT = re.compile(r'[\x00-\x1f\\:*?"<>|]')


_session_cookie = session_cookie


async def _read_json(request: Request) -> Any:
    body = await request.body()
    try:
        return json.loads(body)
    except (ValueError, RecursionError):
        raise invalid("요청 본문이 올바른 JSON이 아닙니다.") from None


def _client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def _not_modified(request: Request, etag: str) -> bool:
    return request.headers.get("if-none-match") == etag


def _attachment(filename: str, extension: str) -> str:
    """다운로드 파일명. 경로·제어 문자를 걷어 내고 ASCII 대체 이름과 UTF-8 이름을 함께 준다."""
    name = filename.replace("\\", "/").rsplit("/", 1)[-1]
    name = "".join(ch for ch in name if ch.isprintable()).strip(" .")[:150]
    if not name:
        name = f"capture.{extension}"
    fallback = re.sub(r"[^A-Za-z0-9._-]", "_", name).strip("._")
    if not re.search(r"[A-Za-z0-9]", fallback):
        fallback = f"capture.{extension}"
    return f"attachment; filename=\"{fallback}\"; filename*=UTF-8''{quote(name, safe='')}"


def _stream_file(path: Path) -> Iterator[bytes]:
    with open(path, "rb") as handle:
        while chunk := handle.read(_STREAM_CHUNK):
            yield chunk


def _static_file(request: Request, relative: str) -> Response:
    missing = ApiError(404, "요청한 화면 파일을 찾을 수 없습니다.")
    segments = relative.split("/")
    for segment in segments:
        if not segment or segment[0] == "." or segment[-1] in ". " or _UNSAFE_SEGMENT.search(segment):
            raise missing
    media_type = _STATIC_TYPES.get(os.path.splitext(segments[-1])[1].lower())
    if media_type is None:
        raise missing
    try:
        root = WEB_DIR.resolve(strict=True)
        path = root.joinpath(*segments).resolve(strict=True)
        # 링크를 따라가 web/ 밖으로 나가는 경로는 주지 않는다.
        if not path.is_relative_to(root) or not path.is_file():
            raise missing
        info = path.stat()
        content = path.read_bytes()
    except (OSError, ValueError):
        raise missing from None
    etag = f'"{info.st_mtime_ns:x}-{info.st_size:x}"'
    # 빌드 없이 파일을 바로 고치므로 매번 재검증하게 한다.
    headers = {"Cache-Control": "no-cache", "ETag": etag}
    if _not_modified(request, etag):
        return Response(status_code=304, headers=headers)
    return Response(content, media_type=media_type, headers=headers)


def create_app(
    data_dir: str | os.PathLike[str] | None = None,
    ocr: Callable[[Path], str] | None = None,
    sync_analysis: bool = False,
    github_transport: github.Transport | None = None,
    github_credentials: github.Credentials | None = None,
    github_write_interval: float = github.DEFAULT_WRITE_INTERVAL,
    github_clock: github.Clock | None = None,
) -> FastAPI:
    """`ocr`: 테스트용 인식기 주입(Tesseract 대신 쓴다). `sync_analysis`: 응답 전에 인식을 끝낸다(테스트용).

    GitHub 연동(계약 F16·F17) 시험 경계: `github_transport(method, url, headers, body, timeout) -> (status, headers, body)`
    (HTTP 교환 한 번, redirect를 따르지 않는다), `github_credentials() -> str | None`(앱 설정·MOA_GITHUB_TOKEN이 없고
    MOA_GITHUB_USE_GIT_CREDENTIALS=1일 때만 부른다), `github_write_interval`(쓰기 요청 사이 최소 초, 기본 1),
    `github_clock() -> float`(유닉스 epoch 초. 주입하면 JWT 시각·응답 Date 비교·앱 토큰 남은 시간·실패 뒤 쉬기·한도 대기가
    모두 이 시계를 본다. 기본은 time.time과 time.monotonic)."""
    runtime = Runtime(
        data_dir,
        recognizer=ocr,
        sync_analysis=sync_analysis,
        github_transport=github_transport,
        github_credentials=github_credentials,
        github_write_interval=github_write_interval,
        github_clock=github_clock,
    )

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        # 재시작 전에 대기 중이던 사진을 이어서 처리한다. 데이터가 없으면 폴더를 만들지 않는다.
        await run_in_threadpool(runtime.resume)
        try:
            yield
        finally:
            await run_in_threadpool(runtime.shutdown)

    app = FastAPI(
        title="매매모아", docs_url=None, redoc_url=None, openapi_url=None, redirect_slashes=False, lifespan=lifespan
    )
    app.state.runtime = runtime
    install_error_handlers(app)
    app.add_middleware(GuardMiddleware, runtime=runtime)
    # 나중에 더한 미들웨어가 바깥이다. 압축은 Guard가 붙인 헤더와 오류 응답까지 본 뒤에 한다.
    app.add_middleware(CompressionMiddleware)

    def session_response(username: str, token: str) -> JSONResponse:
        response = JSONResponse({"username": username})
        response.headers.append("Set-Cookie", _session_cookie(token, SESSION_SECONDS, runtime.secure_cookie))
        return response

    # ── 인증 ─────────────────────────────────────────────────────────

    @app.get("/api/auth/status")
    def auth_status(request: Request) -> JSONResponse:
        same = is_same_machine(request.client.host if request.client else None, request.headers)
        return JSONResponse(runtime.auth.status(request.cookies.get(SESSION_COOKIE), same))

    @app.post("/api/auth/setup")
    async def auth_setup(request: Request) -> JSONResponse:
        payload = await _read_json(request)
        same = is_same_machine(request.client.host if request.client else None, request.headers)
        username, token = await run_in_threadpool(runtime.auth.setup, payload, same)
        return session_response(username, token)

    @app.post("/api/auth/login")
    async def auth_login(request: Request) -> JSONResponse:
        payload = await _read_json(request)
        username, token = await run_in_threadpool(runtime.auth.login, payload, _client_ip(request))
        return session_response(username, token)

    @app.post("/api/auth/logout")
    def auth_logout(request: Request) -> JSONResponse:
        runtime.auth.logout(request.scope[SESSION_SCOPE_KEY])
        response = JSONResponse({"ok": True})
        response.headers.append("Set-Cookie", _session_cookie("", 0, runtime.secure_cookie))
        return response

    # ── 사진 ─────────────────────────────────────────────────────────

    @app.get("/api/assets")
    def list_assets(request: Request) -> JSONResponse:
        query = parse_asset_query(request.query_params)
        with runtime.database.read() as connection:
            items, total = library.search_assets(connection, query)
        return JSONResponse({"items": items, "total": total})

    @app.post("/api/assets")
    async def upload_assets(request: Request) -> JSONResponse:
        try:
            form = await request.form(
                max_files=_FORM_MAX_FILES, max_fields=_FORM_MAX_FIELDS, max_part_size=MAX_JSON_BYTES
            )
        except StarletteHTTPException as exc:
            reason = str(exc.detail)
            if "Too many" in reason or "exceeded" in reason:
                raise ApiError(413, "한 번에 보낸 파일이나 항목이 너무 많거나 큽니다.") from None
            raise invalid("업로드 요청 형식이 올바르지 않습니다.") from None
        try:
            uploads: list[UploadFile] = []
            metadata: str | None = None
            origin: str | None = None
            file_metadata: str | None = None
            for key, value in form.multi_items():
                if key == "files":
                    if not isinstance(value, UploadFile):
                        raise invalid("files 항목에는 사진 파일을 넣어 주세요.")
                    uploads.append(value)
                elif key == "metadata" and metadata is None:
                    if not isinstance(value, str):
                        raise invalid("metadata는 JSON 문자열로 보내 주세요.")
                    metadata = value
                elif key == "origin" and origin is None:
                    if not isinstance(value, str):
                        raise invalid("origin은 JSON 문자열로 보내 주세요.")
                    origin = value
                elif key == "file_metadata":
                    if file_metadata is not None or not isinstance(value, str):
                        raise invalid("file_metadata는 한 개의 JSON 문자열로 보내 주세요.")
                    file_metadata = value
            # 기기 토큰으로 올렸으면 그 기기를 올린 곳으로 기록한다(가드가 토큰을 확인해 넣어 둔다).
            device = request.scope.get(devices.DEVICE_SCOPE_KEY)
            new_ids, duplicate_ids = await run_in_threadpool(runtime.uploads.store, uploads, metadata, origin, device, file_metadata)
        finally:
            await form.close()
        # 기본은 백그라운드 작업자를 깨우기만 한다. 동기 모드면 여기서 인식을 끝낸다.
        await run_in_threadpool(runtime.analyzer.after_upload, new_ids)
        return JSONResponse(await run_in_threadpool(runtime.uploads.render, new_ids, duplicate_ids))

    @app.get("/api/assets/{asset_id}")
    def get_asset(asset_id: str) -> JSONResponse:
        with runtime.database.read() as connection:
            asset = library.get_asset(connection, asset_id)
        if asset is None:
            raise ApiError(404, _NOT_FOUND)
        return JSONResponse(asset)

    @app.patch("/api/assets/{asset_id}")
    async def patch_asset(asset_id: str, request: Request) -> JSONResponse:
        changes = parse_changes(await _read_json(request))

        def apply() -> dict[str, Any] | None:
            with runtime.database.write() as connection:
                return library.update_asset(connection, asset_id, changes)

        asset = await run_in_threadpool(apply)
        if asset is None:
            raise ApiError(404, _NOT_FOUND)
        return JSONResponse(asset)

    @app.delete("/api/assets/{asset_id}")
    def delete_asset(asset_id: str) -> JSONResponse:
        with runtime.database.write() as connection:
            removed = library.delete_asset(connection, asset_id)
        if removed is None:
            raise ApiError(404, _NOT_FOUND)
        # 행을 먼저 지운다. 파일 삭제가 실패해도 깨진 사진이 목록에 남지 않는다.
        remove_file(runtime.uploads.original_path(removed["id"], removed["format"]))
        remove_file(runtime.uploads.thumbnail_path(removed["id"]))
        return JSONResponse({"ok": True})

    def stored_file(asset_id: str) -> Any:
        with runtime.database.read() as connection:
            stored = library.find_file(connection, asset_id)
        if stored is None:
            raise ApiError(404, _NOT_FOUND)
        return stored

    @app.get("/api/assets/{asset_id}/thumbnail")
    def get_thumbnail(asset_id: str, request: Request) -> Response:
        stored = stored_file(asset_id)
        etag = f'"t-{stored["sha256"]}"'
        headers = {"Cache-Control": IMAGE_CACHE_CONTROL, "ETag": etag}
        if _not_modified(request, etag):
            return Response(status_code=304, headers=headers)
        try:
            # 경로는 URL이 아니라 DB에 저장된 id로 만든다.
            content = runtime.uploads.thumbnail_path(stored["id"]).read_bytes()
        except OSError:
            raise ApiError(404, "썸네일 파일을 찾을 수 없습니다.") from None
        return Response(content, media_type="image/webp", headers=headers)

    @app.get("/api/assets/{asset_id}/original")
    def get_original(asset_id: str, request: Request) -> Response:
        stored = stored_file(asset_id)
        image_format = stored["format"]
        etag = f'"{stored["sha256"]}"'
        headers = {"Cache-Control": IMAGE_CACHE_CONTROL, "ETag": etag}
        if request.query_params.get("download") in {"1", "true"}:
            headers["Content-Disposition"] = _attachment(stored["filename"], images.EXTENSIONS[image_format])
        if _not_modified(request, etag):
            return Response(status_code=304, headers=headers)
        path = runtime.uploads.original_path(stored["id"], image_format)
        try:
            headers["Content-Length"] = str(path.stat().st_size)
        except OSError:
            raise ApiError(404, "원본 파일을 찾을 수 없습니다.") from None
        # 원본은 최대 15MB라 메모리에 올리지 않고 흘려보낸다.
        return StreamingResponse(_stream_file(path), media_type=images.MEDIA_TYPES[image_format], headers=headers)

    # ── 자동 인식 ────────────────────────────────────────────────────

    @app.post("/api/assets/{asset_id}/analyze")
    def analyze_asset(asset_id: str) -> JSONResponse:
        with runtime.database.read() as connection:
            if library.find_file(connection, asset_id) is None:
                raise ApiError(404, _NOT_FOUND)
        if not runtime.analyzer.enabled:
            reason = runtime.analyzer.reason or "인식 엔진이 준비되지 않았습니다."
            raise ApiError(409, f"자동 인식을 쓸 수 없습니다. {reason}")
        if not runtime.analyzer.request(asset_id):
            raise ApiError(404, _NOT_FOUND)
        with runtime.database.read() as connection:
            asset = library.get_asset(connection, asset_id)
        if asset is None:
            raise ApiError(404, _NOT_FOUND)
        return JSONResponse(asset)

    @app.get("/api/analysis/status")
    def analysis_status() -> JSONResponse:
        return JSONResponse(runtime.analyzer.status())

    @app.post("/api/analysis/run")
    async def run_analysis(request: Request) -> JSONResponse:
        body = await request.body()
        try:
            payload = json.loads(body) if body.strip() else {}
        except (ValueError, RecursionError):
            raise invalid("요청 본문이 올바른 JSON이 아닙니다.") from None
        if not isinstance(payload, dict) or any(key != "target" for key in payload):
            raise invalid("한 번에 인식하기는 {target} 항목만 있는 JSON 객체로 보내 주세요.")
        target = payload.get("target", "unrecognized")
        if target not in ANALYSIS_TARGETS:
            raise invalid("target은 unrecognized 또는 all이어야 합니다.")
        if not runtime.analyzer.enabled:
            reason = runtime.analyzer.reason or "인식 엔진이 준비되지 않았습니다."
            raise ApiError(409, f"자동 인식을 쓸 수 없습니다. {reason}")
        return JSONResponse({"queued": await run_in_threadpool(runtime.analyzer.run, target)})

    # ── 모음과 일괄 분류 ─────────────────────────────────────────────

    @app.get("/api/collections")
    def list_collections() -> JSONResponse:
        with runtime.database.read() as connection:
            return JSONResponse(collections_api.list_collections(connection))

    @app.post("/api/assets/bulk")
    async def bulk_assets(request: Request) -> JSONResponse:
        change = parse_bulk(await _read_json(request))

        def apply() -> int:
            with runtime.database.write() as connection:
                return collections_api.bulk_update(connection, change)

        return JSONResponse({"updated": await run_in_threadpool(apply)})

    @app.post("/api/collections/rename")
    async def rename_collection(request: Request) -> JSONResponse:
        payload = parse_fields(await _read_json(request), ("from", "to"), "모음 이름 바꾸기")
        old = parse_collection_name(payload["from"], "바꿀 모음 이름")
        new = parse_collection_name(payload["to"], "새 모음 이름")

        def apply() -> int:
            with runtime.database.write() as connection:
                return collections_api.rename_collection(connection, old, new)

        return JSONResponse({"updated": await run_in_threadpool(apply)})

    @app.post("/api/collections/delete")
    async def delete_collection(request: Request) -> JSONResponse:
        payload = parse_fields(await _read_json(request), ("name",), "모음 지우기")
        name = parse_collection_name(payload["name"], "지울 모음 이름")

        def apply() -> int:
            with runtime.database.write() as connection:
                return collections_api.delete_collection(connection, name)

        return JSONResponse({"updated": await run_in_threadpool(apply)})

    # ── 모아 보기 ────────────────────────────────────────────────────

    @app.get("/api/instruments")
    def list_instruments(request: Request) -> JSONResponse:
        # F23: 종목마다 구분(stock|etf)을 붙이고 category로 거른다(없으면 전체, 모르는 값 422).
        wanted = parse_category(request.query_params)
        with runtime.database.read() as connection:
            items = library.list_instruments(connection)
        for item in items:
            item["category"] = category_of(item["name"])
        if wanted is not None:
            items = [item for item in items if item["category"] == wanted]
        return JSONResponse({"items": items})

    @app.get("/api/tags")
    def list_tags() -> JSONResponse:
        with runtime.database.read() as connection:
            return JSONResponse({"items": library.list_tags(connection)})

    @app.get("/api/calendar")
    def calendar(request: Request) -> JSONResponse:
        first, last = parse_month(request.query_params)
        basis = parse_basis(request.query_params)
        with runtime.database.read() as connection:
            return JSONResponse({"days": library.calendar_days(connection, first, last, basis)})

    @app.get("/api/stats")
    def stats() -> JSONResponse:
        with runtime.database.read() as connection:
            return JSONResponse(library.stats(connection))

    ledger.register(app, runtime)
    account.register(app, runtime)
    backup.register(app, runtime)
    pwa.register(app)
    issues.register(app, runtime)
    github.register(app, runtime)
    devices.register(app, runtime)
    app_update.register(app, runtime)
    server_move.register(app, runtime)
    market_journal.register(app, runtime)
    monthly_profit.register(app, runtime)
    holding_baselines.register(app, runtime)
    notes.register(app, runtime)

    # ── 화면 파일 (web/이 없어도 API는 동작한다) ─────────────────────

    @app.get("/")
    def index(request: Request) -> Response:
        return _static_file(request, "index.html")

    @app.get("/static/{file_path:path}")
    def static_file(file_path: str, request: Request) -> Response:
        return _static_file(request, file_path)

    return app


app = create_app()
