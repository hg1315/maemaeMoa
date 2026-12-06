"""매매모아 이슈 도구: 앱이 받은 버그 제보·요청을 개발 쪽에서 읽고 로컬에서 추적한다.

서버를 거치지 않고 데이터 폴더의 DB를 직접 연다(로그인 비밀번호가 필요 없다). 표준 라이브러리만 쓴다.
이 도구는 GitHub에 아무것도 보내지 않는다(공개 요약 등록은 앱 화면의 F16 기능이다).

    python tools/issues.py list [--status active] [--kind bug]
    python tools/issues.py show 12
    python tools/issues.py --data <데이터 폴더> sync [--out <로컬 폴더>]
    python tools/issues.py --data <데이터 폴더> start 12
    python tools/issues.py --data <데이터 폴더> close 12 --fixed-in 1a2b3c4 [--note "달력 다음 달 버튼 고침"]
    python tools/issues.py --data <데이터 폴더> reopen 12
    python tools/issues.py --data <데이터 폴더> ask 12 --note "입력한 날짜가 맞는지 확인해 주세요"

데이터 폴더:
- list·show: --data → MOA_DATA_DIR → 저장소의 data/. DB를 읽기 전용으로 연다.
- sync·start·close·reopen·ask: 명시한 --data 또는 비어 있지 않은 MOA_DATA_DIR가 있어야 한다. 없으면 실제 자료를
  추측해 고르지 않고 종료 코드 2로 거절한다.
- start·close·reopen·ask는 짧은 트랜잭션으로 고친다(busy timeout 15초). 서버가 켜져 있어도 된다.
- close에서 --note를 빼면 기존 처리 내용을 그대로 둔다. --note ""처럼 빈 문자열을 명시하면 처리 내용을 비운다.
- ask(계약 F38)는 상태를 question(확인 필요)으로 바꾸고 --note를 처리 내용으로 남긴다. 사용자가 앱에서 답하면 다시 열림이 된다.

sync:
- 이슈 하나에 0012-bug.md 하나를 만들거나 고친다. 기본 출력은 저장소의 Git 밖 .team/issues/다.
  저장소 안에서는 Git이 무시하는 .team/ 또는 종전 issues/ 아래만 허용하고, 그 밖의 저장소 안 경로는 종료 코드 2로
  거절한다(원문이 공개 저장소에 커밋되지 않게). 저장소 밖 경로는 명시하면 허용한다.
- 임시 파일에 쓴 뒤 교체한다(중간에 잘린 파일을 남기지 않는다). 내용이 같으면 파일을 다시 쓰지 않는다.
- 첨부 이미지는 옮기지 않고 장수만 적는다(캡처에 금융 정보가 있을 수 있다).
- DB에 없는 번호의 파일은 지우지 않고 알리기만 한다(다른 데이터 폴더로 돌려도 기존 파일이 사라지지 않게).
- 이 출력은 GitHub 공개 게시물이 아니다.

커밋에서 로컬 제보는 (앱 제보 12), 실제 GitHub 번호는 (#34)로 구별한다.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sqlite3
import sys
import tempfile
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
DEFAULT_OUT = REPO / ".team" / "issues"
# 저장소 안에서 sync 출력을 허용하는 맨 위 폴더(둘 다 .gitignore에 있다).
REPO_OUT_ROOTS = (".team", "issues")
DATABASE_NAME = "moa.sqlite3"
STATUSES = ("open", "in_progress", "question", "done", "wontfix")
KINDS = ("bug", "request")
STATUS_LABELS = {"open": "열림", "in_progress": "처리 중", "question": "확인 필요", "done": "처리됨", "wontfix": "안 함"}
KIND_LABELS = {"bug": "버그", "request": "요청"}
CONTEXT_LABELS = {"route": "화면 주소", "viewport": "화면 크기", "user_agent": "브라우저", "theme": "테마"}
FIXED_IN_MAX, RESOLUTION_MAX = 40, 2000
BUSY_MS = 15000
_FILE = re.compile(r"(?P<id>[0-9]{4,})-(?P<kind>bug|request)\.md")


class Failure(Exception):
    """사용자에게 보여 줄 한 줄 오류. code는 종료 코드다."""

    code = 1


class UsageFailure(Failure):
    """명령을 그대로 실행하면 안 되는 입력(데이터 폴더를 정하지 않음, 허용하지 않는 출력 경로)."""

    code = 2


def data_dir(argument: str | None, *, required: bool = False) -> Path:
    """데이터 폴더. required면 명시한 --data나 비어 있지 않은 MOA_DATA_DIR만 받는다(저장소 data/로 넘어가지 않는다)."""
    raw = (argument or "").strip() or os.environ.get("MOA_DATA_DIR", "").strip()
    if not raw:
        if required:
            raise UsageFailure("데이터 폴더를 정해 주세요: --data <폴더> 또는 MOA_DATA_DIR. 실제 자료를 추측해 고르지 않습니다.")
        return REPO / "data"
    path = Path(raw).expanduser()
    return path if path.is_absolute() else REPO / path


def output_dir(argument: str | None) -> Path:
    """sync 출력 폴더. 저장소 안이면 .team/ 또는 issues/ 아래만, 저장소 밖은 명시한 경로를 그대로 받는다."""
    if argument is None or not argument.strip():
        return DEFAULT_OUT
    path = Path(argument.strip()).expanduser()
    resolved = (path if path.is_absolute() else REPO / path).resolve()
    try:
        relative = resolved.relative_to(REPO.resolve())
    except ValueError:
        return resolved
    allowed = {os.path.normcase(name) for name in REPO_OUT_ROOTS}
    if not relative.parts or os.path.normcase(relative.parts[0]) not in allowed:
        raise UsageFailure(
            "저장소 안에서는 .team/ 또는 issues/ 아래에만 내보낼 수 있습니다(원문이 공개 저장소에 커밋되지 않게)."
        )
    return resolved


def database_path(folder: Path) -> Path:
    path = folder / DATABASE_NAME
    if not path.is_file():
        raise Failure(f"데이터 폴더에 DB가 없습니다: {folder}")
    return path


def _check_table(connection: sqlite3.Connection) -> None:
    found = connection.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'issues'").fetchone()
    if found is None:
        raise Failure("이 DB에는 아직 이슈 표가 없습니다. 새 버전 서버를 한 번 실행하면 생깁니다.")


def open_read_only(folder: Path) -> sqlite3.Connection:
    uri = database_path(folder).resolve().as_uri() + "?mode=ro"
    connection = sqlite3.connect(uri, uri=True, timeout=BUSY_MS / 1000)
    connection.row_factory = sqlite3.Row
    _check_table(connection)
    return connection


def open_for_write(folder: Path) -> sqlite3.Connection:
    connection = sqlite3.connect(database_path(folder), timeout=BUSY_MS / 1000, isolation_level=None)
    connection.row_factory = sqlite3.Row
    connection.execute(f"PRAGMA busy_timeout = {BUSY_MS}")
    connection.execute("PRAGMA foreign_keys = ON")
    _check_table(connection)
    return connection


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _attachment_counts(connection: sqlite3.Connection) -> dict[int, int]:
    return {
        row["issue_id"]: row["count"]
        for row in connection.execute("SELECT issue_id, COUNT(*) AS count FROM issue_attachments GROUP BY issue_id")
    }


def _issue(connection: sqlite3.Connection, issue_id: int) -> sqlite3.Row:
    row = connection.execute("SELECT * FROM issues WHERE id = ?", (issue_id,)).fetchone()
    if row is None:
        raise Failure(f"#{issue_id} 이슈가 없습니다.")
    return row


# ── 읽기 ─────────────────────────────────────────────────────────────


def command_list(args: argparse.Namespace) -> None:
    where, values = [], []
    if args.status == "active":
        where.append("status IN ('open', 'in_progress')")
    elif args.status:
        where.append("status = ?")
        values.append(args.status)
    if args.kind:
        where.append("kind = ?")
        values.append(args.kind)
    condition = f" WHERE {' AND '.join(where)}" if where else ""
    with closing(open_read_only(data_dir(args.data))) as connection:
        rows = connection.execute(f"SELECT * FROM issues{condition} ORDER BY id DESC", values).fetchall()
        attachments = _attachment_counts(connection)
    if not rows:
        print("이슈가 없습니다.")
        return
    for row in rows:
        clip = f"  첨부 {attachments[row['id']]}장" if attachments.get(row["id"]) else ""
        print(
            f"#{row['id']:<4} {KIND_LABELS[row['kind']]:<3} {STATUS_LABELS[row['status']]:<4} "
            f"{row['created_at'][:10]}  {row['title']}{clip}"
        )


def command_show(args: argparse.Namespace) -> None:
    with closing(open_read_only(data_dir(args.data))) as connection:
        row = _issue(connection, args.id)
        attachments = _attachment_counts(connection).get(args.id, 0)
    print(render(row, attachments))


# ── 파일로 옮기기 ────────────────────────────────────────────────────


def _yaml(value: object) -> str:
    """앞머리 값. 문자열은 JSON 표기(YAML의 큰따옴표 문자열과 같다)로 쓴다."""
    if value is None:
        return "null"
    if isinstance(value, int):
        return str(value)
    return json.dumps(str(value), ensure_ascii=False)


def render(row: sqlite3.Row, attachments: int) -> str:
    front = {
        "id": row["id"],
        "kind": row["kind"],
        "status": row["status"],
        "created": row["created_at"],
        "app_version": row["app_version"],
        "app_commit": row["app_commit"],
        "fixed_in": row["fixed_in"],
    }
    lines = ["---", *(f"{key}: {_yaml(value)}" for key, value in front.items()), "---", ""]
    lines += [f"# {row['title']}", "", f"{KIND_LABELS[row['kind']]} · {STATUS_LABELS[row['status']]}", ""]
    lines += ["## 내용", "", row["body"].strip() or "(없음)", ""]
    lines += ["## 처리 내용", "", row["resolution"].strip() or "(없음)", ""]
    context = json.loads(row["context"] or "{}")
    if context:
        lines += ["## 함께 보낸 정보", ""]
        lines += [f"- {CONTEXT_LABELS.get(key, key)}: {value}" for key, value in context.items()]
        lines.append("")
    if attachments:
        lines += [f"첨부 이미지 {attachments}장(이미지는 저장소에 옮기지 않는다).", ""]
    return "\n".join(lines)


def _write_atomic(target: Path, content: str) -> None:
    """같은 폴더의 임시 파일에 다 쓴 뒤 바꿔 넣는다. 실패하면 임시 파일을 지우고 기존 파일은 그대로 둔다."""
    handle = tempfile.NamedTemporaryFile(
        "w", encoding="utf-8", newline="\n", dir=target.parent, prefix=f".{target.name}.", suffix=".tmp", delete=False
    )
    temporary = Path(handle.name)
    try:
        with handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, target)
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise


def command_sync(args: argparse.Namespace) -> None:
    out = output_dir(args.out)
    with closing(open_read_only(data_dir(args.data, required=True))) as connection:
        rows = connection.execute("SELECT * FROM issues ORDER BY id").fetchall()
        attachments = _attachment_counts(connection)
    out.mkdir(parents=True, exist_ok=True)
    existing: dict[int, list[Path]] = {}
    for path in out.iterdir():
        match = _FILE.fullmatch(path.name)
        if match and path.is_file():
            existing.setdefault(int(match["id"]), []).append(path)

    created = updated = unchanged = renamed = 0
    for row in rows:
        target = out / f"{row['id']:04d}-{row['kind']}.md"
        content = render(row, attachments.get(row["id"], 0))
        if target.is_file() and target.read_text(encoding="utf-8") == content:
            unchanged += 1
        else:
            if target.is_file():
                updated += 1
            else:
                created += 1
            _write_atomic(target, content)
        for old in existing.get(row["id"], []):
            if old.name != target.name and old.is_file():
                # 종류가 바뀌면 파일 이름이 바뀐다. 새 파일을 다 쓴 뒤에 옛 이름을 지운다.
                old.unlink()
                renamed += 1
    orphans = sorted(set(existing) - {row["id"] for row in rows})
    print(f"{out}: 새 파일 {created}, 고침 {updated}, 그대로 {unchanged}, 이름 바꿈 {renamed}")
    if orphans:
        print("DB에 없는 번호의 파일(지우지 않았습니다): " + ", ".join(f"#{number}" for number in orphans))


# ── 상태 바꾸기 ──────────────────────────────────────────────────────


def _set_status(args: argparse.Namespace, status: str, **extra: object) -> None:
    with closing(open_for_write(data_dir(args.data, required=True))) as connection:
        connection.execute("BEGIN IMMEDIATE")
        try:
            row = _issue(connection, args.id)
            now = _now()
            if status in ("done", "wontfix"):
                closed_at = row["closed_at"] if row["status"] in ("done", "wontfix") and row["closed_at"] else now
            else:
                closed_at = None
            columns = {"status": status, "closed_at": closed_at, "updated_at": now, **extra}
            assignments = ", ".join(f"{column} = ?" for column in columns)
            try:
                connection.execute(f"UPDATE issues SET {assignments} WHERE id = ?", [*columns.values(), args.id])
            except sqlite3.IntegrityError:
                # 5판 전 DB는 question을 받지 않는다(서버를 새 버전으로 한 번 켜면 판이 오른다).
                raise Failure("이 DB는 아직 이 상태를 받지 못합니다. 새 버전 서버를 한 번 실행한 뒤 다시 해 주세요.") from None
            connection.execute("COMMIT")
        except BaseException:
            if connection.in_transaction:
                connection.execute("ROLLBACK")
            raise
    print(f"#{args.id} → {STATUS_LABELS[status]}")


def command_start(args: argparse.Namespace) -> None:
    _set_status(args, "in_progress")


def command_reopen(args: argparse.Namespace) -> None:
    _set_status(args, "open")


def command_close(args: argparse.Namespace) -> None:
    fixed_in = args.fixed_in.strip()
    if not fixed_in or len(fixed_in) > FIXED_IN_MAX:
        raise Failure(f"--fixed-in은 1~{FIXED_IN_MAX}자로 적어 주세요(고친 커밋 해시나 버전).")
    extra: dict[str, object] = {"fixed_in": fixed_in}
    # --note를 빼면(None) 기존 처리 내용을 그대로 둔다. 빈 문자열을 명시하면 비운다.
    if args.note is not None:
        if len(args.note) > RESOLUTION_MAX:
            raise Failure(f"--note는 {RESOLUTION_MAX}자까지입니다.")
        extra["resolution"] = args.note
    _set_status(args, "done", **extra)


def command_ask(args: argparse.Namespace) -> None:
    note = args.note.strip()
    if not note:
        raise Failure("--note에 사용자에게 물어볼 내용을 적어 주세요.")
    if len(note) > RESOLUTION_MAX:
        raise Failure(f"--note는 {RESOLUTION_MAX}자까지입니다.")
    _set_status(args, "question", resolution=note)


def build_parser() -> argparse.ArgumentParser:
    data_help = "데이터 폴더(기본: MOA_DATA_DIR, 그다음 저장소의 data/)"
    parser = argparse.ArgumentParser(description="매매모아 이슈(버그 제보·요청) 도구")
    parser.add_argument("--data", help=data_help)
    # --data는 하위 명령 앞뒤 어디에 와도 된다. 하위 명령 쪽은 주지 않았을 때 앞의 값을 덮지 않게 SUPPRESS.
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--data", default=argparse.SUPPRESS, help=data_help)
    commands = parser.add_subparsers(dest="command", required=True)

    listing = commands.add_parser("list", parents=[common], help="이슈 목록")
    listing.add_argument("--status", choices=(*STATUSES, "active"))
    listing.add_argument("--kind", choices=KINDS)
    listing.set_defaults(handler=command_list)

    show = commands.add_parser("show", parents=[common], help="이슈 하나 보기")
    show.add_argument("id", type=int)
    show.set_defaults(handler=command_show)

    sync = commands.add_parser("sync", parents=[common], help="이슈를 로컬 폴더의 Markdown 파일로 옮기기(GitHub에 보내지 않음)")
    sync.add_argument(
        "--out", default=None, help="출력 폴더(기본: 저장소의 Git 밖 .team/issues/. 저장소 안은 .team/ 또는 issues/ 아래만)"
    )
    sync.set_defaults(handler=command_sync)

    for name, handler, text in (("start", command_start, "처리 중으로"), ("reopen", command_reopen, "다시 열기")):
        sub = commands.add_parser(name, parents=[common], help=text)
        sub.add_argument("id", type=int)
        sub.set_defaults(handler=handler)

    close = commands.add_parser("close", parents=[common], help="처리됨으로 닫기")
    close.add_argument("id", type=int)
    close.add_argument("--fixed-in", required=True, help="고친 커밋 해시나 버전(40자 이하)")
    close.add_argument("--note", default=None, help="처리 내용(2000자 이하). 빼면 기존 처리 내용을 유지, 빈 문자열이면 비움")
    close.set_defaults(handler=command_close)

    ask = commands.add_parser("ask", parents=[common], help="사용자에게 되묻기(확인 필요)")
    ask.add_argument("id", type=int)
    ask.add_argument("--note", required=True, help="사용자에게 물어볼 내용(2000자 이하). 처리 내용에 남는다")
    ask.set_defaults(handler=command_ask)
    return parser


def main(argv: list[str] | None = None) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="replace")
    args = build_parser().parse_args(argv)
    try:
        args.handler(args)
    except Failure as error:
        print(f"오류: {error}", file=sys.stderr)
        return error.code
    except sqlite3.OperationalError as error:
        print(f"오류: DB를 열거나 고치지 못했습니다({error}).", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
