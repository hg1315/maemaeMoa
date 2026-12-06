"""매매모아 DB 스냅샷과 데이터 점검. 표준 라이브러리만 쓴다.

snapshot  실행 중인 앱의 SQLite DB를 백업 API로 복사한다(한 시점의 일관된 사본).
          무결성 검사를 통과한 것만 남기고 오래된 스냅샷은 지운다.
verify    DB(또는 스냅샷)의 사진 기록마다 원본·썸네일 파일이 있고 크기가 맞는지 확인한다.
          --hash 를 주면 원본의 SHA-256도 대조한다. 아무것도 쓰지 않는다.

컨테이너 안:  python /opt/moa/deploy/backup_db.py snapshot
복구 연습:    python deploy/backup_db.py verify --data <복원한 data 폴더> --db <스냅샷> --hash

실행 중인 DB 파일을 그냥 복사하면 쓰는 도중의 상태가 찍힐 수 있다. 그래서 파일 복사가 아니라
sqlite3 백업 API를 쓴다. 파일 이름과 폴더 구조는 app/runtime.py, app/uploads.py 와 맞춘 것이다.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sqlite3
import sys
import time
from contextlib import closing
from datetime import datetime
from pathlib import Path

DB_NAME = "moa.sqlite3"
EXTENSIONS = {"jpeg": "jpg", "png": "png", "webp": "webp"}  # app/images.py 와 같다
ASSET_ID = re.compile(r"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")
SNAPSHOT = re.compile(r"moa-\d{8}-\d{6}\.sqlite3")
STALE_PARTIAL_SECONDS = 24 * 60 * 60


class Failure(Exception):
    """사용자에게 그대로 보여 줄 실패 사유."""


def open_readonly(path: Path) -> sqlite3.Connection:
    if not path.is_file():
        raise Failure(f"DB 파일이 없습니다: {path}")
    return sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True, timeout=30)


def check_integrity(connection: sqlite3.Connection, label: str) -> None:
    rows = [row[0] for row in connection.execute("PRAGMA integrity_check")]
    if rows != ["ok"]:
        raise Failure(f"{label}: 무결성 검사 실패 ({'; '.join(map(str, rows[:3]))})")
    broken = connection.execute("PRAGMA foreign_key_check").fetchmany(3)
    if broken:
        raise Failure(f"{label}: 외래 키가 끊어진 행이 있습니다 ({len(broken)}건 이상)")


def count(connection: sqlite3.Connection, table: str) -> int | None:
    known = connection.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", (table,)).fetchone()
    return connection.execute(f'SELECT COUNT(*) FROM "{table}"').fetchone()[0] if known else None


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        while chunk := handle.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def sync_file(path: Path) -> None:
    # 쓰기 가능하게 열어야 Windows에서도 fsync가 된다.
    with open(path, "r+b") as handle:
        os.fsync(handle.fileno())


def snapshot(data: Path, out: Path, keep: int) -> None:
    source_path = data / DB_NAME
    if not source_path.is_file():
        raise Failure(f"DB 파일이 없습니다: {source_path}")
    out.mkdir(parents=True, exist_ok=True)
    name = f"moa-{datetime.now():%Y%m%d-%H%M%S}"
    final, partial = out / f"{name}.sqlite3", out / f"{name}.partial"
    if final.exists():
        raise Failure(f"같은 이름의 스냅샷이 이미 있습니다: {final.name}")
    try:
        with closing(open_readonly(source_path)) as source, closing(sqlite3.connect(partial)) as target:
            source.backup(target)
            # 원본이 WAL 모드여도 스냅샷은 파일 하나로 끝나게 한다.
            target.execute("PRAGMA journal_mode = DELETE")
            check_integrity(target, "스냅샷")
            summary = {
                "created": datetime.now().astimezone().isoformat(timespec="seconds"),
                "user_version": target.execute("PRAGMA user_version").fetchone()[0],
                "assets": count(target, "assets"),
                "users": count(target, "users"),
            }
        sync_file(partial)
        summary["bytes"] = partial.stat().st_size
        summary["sha256"] = file_sha256(partial)
        os.replace(partial, final)
    except BaseException:
        partial.unlink(missing_ok=True)
        raise
    note = out / f"{name}.json"
    note.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    removed = prune(out, keep)
    print(
        f"스냅샷 완료: {final} (사진 기록 {summary['assets']}건, {summary['bytes']:,}바이트, "
        f"오래된 스냅샷 {removed}개 삭제)"
    )


def prune(out: Path, keep: int) -> int:
    snapshots = sorted(path for path in out.iterdir() if SNAPSHOT.fullmatch(path.name))
    removed = 0
    for old in snapshots[:-keep] if keep > 0 else []:
        old.unlink()
        old.with_suffix(".json").unlink(missing_ok=True)
        removed += 1
    for leftover in out.glob("moa-*.partial"):
        if time.time() - leftover.stat().st_mtime > STALE_PARTIAL_SECONDS:
            leftover.unlink(missing_ok=True)
    return removed


def verify(data: Path, db: Path | None, with_hash: bool) -> None:
    db_path = db or data / DB_NAME
    originals, thumbnails = data / "originals", data / "thumbnails"
    with closing(open_readonly(db_path)) as connection:
        check_integrity(connection, "DB")
        columns = {row[1] for row in connection.execute("PRAGMA table_info(assets)")}
        if not {"id", "format", "size", "sha256"} <= columns:
            raise Failure("assets 표의 구조가 이 스크립트가 아는 것과 다릅니다. 스크립트를 앱 버전에 맞춰야 합니다.")
        assets = connection.execute("SELECT id, format, size, sha256 FROM assets ORDER BY seq").fetchall()
        # 제보 첨부(data/issues/<id>.<확장자>). 이슈 기능이 없던 판의 DB에는 표가 없다.
        attachments = (
            connection.execute("SELECT id, format, size FROM issue_attachments ORDER BY created_at, id").fetchall()
            if count(connection, "issue_attachments") is not None
            else []
        )

    problems: dict[str, list[str]] = {
        "원본 없음": [], "원본 크기 다름": [], "원본 해시 다름": [], "썸네일 없음": [], "알 수 없는 기록": [],
        "제보 첨부 없음": [], "제보 첨부 크기 다름": [],
    }
    for asset_id, image_format, size, sha256 in assets:
        extension = EXTENSIONS.get(image_format)
        if extension is None or not ASSET_ID.fullmatch(asset_id):
            problems["알 수 없는 기록"].append(asset_id)
            continue
        original = originals / f"{asset_id}.{extension}"
        if not original.is_file():
            problems["원본 없음"].append(asset_id)
        elif original.stat().st_size != size:
            problems["원본 크기 다름"].append(asset_id)
        elif with_hash and file_sha256(original) != sha256:
            problems["원본 해시 다름"].append(asset_id)
        thumbnail = thumbnails / f"{asset_id}.webp"
        if not thumbnail.is_file() or thumbnail.stat().st_size == 0:
            problems["썸네일 없음"].append(asset_id)

    for attachment_id, image_format, size in attachments:
        extension = EXTENSIONS.get(image_format)
        if extension is None or not ASSET_ID.fullmatch(str(attachment_id)):
            problems["알 수 없는 기록"].append(str(attachment_id))
            continue
        attached = data / "issues" / f"{attachment_id}.{extension}"
        if not attached.is_file():
            problems["제보 첨부 없음"].append(attachment_id)
        elif attached.stat().st_size != size:
            problems["제보 첨부 크기 다름"].append(attachment_id)

    known = {row[0] for row in assets}
    extra = sum(
        1
        for folder in (originals, thumbnails)
        if folder.is_dir()
        for path in folder.iterdir()
        if path.is_file() and path.stem not in known
    )
    print(f"DB: {db_path}")
    print(f"사진 기록 {len(assets)}건, 제보 첨부 {len(attachments)}건, 원본 대조 방식: {'크기 + SHA-256' if with_hash else '크기'}")
    failed = False
    for label, ids in problems.items():
        if ids:
            failed = True
            shown = ", ".join(ids[:5]) + (" …" if len(ids) > 5 else "")
            print(f"  문제 - {label}: {len(ids)}건 ({shown})")
    if extra:
        # 스냅샷 이후에 올린 사진이면 정상이다. 실패로 치지 않는다.
        print(f"  참고 - 기록에 없는 파일 {extra}개(스냅샷 뒤에 올린 사진이거나 남은 파일)")
    if failed:
        raise Failure("기록과 파일이 맞지 않습니다.")
    print("결과: 모든 기록의 원본과 썸네일(제보 첨부 포함)이 있습니다.")


def main() -> None:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description="매매모아 DB 스냅샷과 데이터 점검")
    commands = parser.add_subparsers(dest="command", required=True)
    default_data = os.environ.get("MOA_DATA_DIR") or "/data"

    make = commands.add_parser("snapshot", help="DB 스냅샷을 만든다")
    make.add_argument("--data", type=Path, default=Path(default_data), help="데이터 폴더 (기본: MOA_DATA_DIR 또는 /data)")
    make.add_argument("--out", type=Path, default=Path("/backup"), help="스냅샷을 둘 폴더 (기본: /backup)")
    make.add_argument("--keep", type=int, default=14, help="남길 스냅샷 수 (기본 14, 0이면 지우지 않음)")

    check = commands.add_parser("verify", help="기록과 파일이 맞는지 확인한다")
    check.add_argument("--data", type=Path, default=Path(default_data), help="데이터 폴더")
    check.add_argument("--db", type=Path, default=None, help="대조할 DB 또는 스냅샷 (기본: 데이터 폴더의 DB)")
    check.add_argument("--hash", action="store_true", help="원본의 SHA-256까지 대조한다(느리다)")

    args = parser.parse_args()
    try:
        if args.command == "snapshot":
            if args.keep < 0:
                raise Failure("--keep 은 0 이상이어야 합니다.")
            snapshot(args.data, args.out, args.keep)
        else:
            verify(args.data, args.db, args.hash)
    except Failure as failure:
        print(f"실패: {failure}", file=sys.stderr)
        raise SystemExit(1) from None
    except (OSError, sqlite3.Error) as error:
        print(f"실패: {type(error).__name__}: {error}", file=sys.stderr)
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
