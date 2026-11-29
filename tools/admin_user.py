r"""로컬 전용: 기존 매매모아 데이터 폴더에 관리자 계정을 하나 더한다(계약 F13).

    .\.venv\Scripts\python.exe tools\admin_user.py --data <기존 데이터 폴더> --username <이름> --password-stdin [--allow-short-password]

- 새 관리자는 기존 관리자와 같은 자료 공간을 같은 권한으로 관리한다. 기존 계정·세션·기기·자료는 그대로 둔다.
- 실행 전에 서버를 멈추고 데이터 폴더를 백업한다. 판이 낮은 DB면 계정을 추가하는 같은 트랜잭션 안에서 판을 올린다
  (낮은 판을 쓰던 옛 서버로는 다시 열지 않는다).
- 비밀번호는 --password-stdin(표준 입력의 첫 줄, UTF-8) 또는 터미널의 비노출 입력으로만 받는다. 명령행 인수로 받지 않고,
  화면·로그에 쓰지 않는다. 사용자명도 출력하지 않는다.
- 비밀번호는 10~200자. --allow-short-password를 명시한 신뢰하는 로컬 운영자만 6~200자를 쓸 수 있다.
- 거절(종료 코드 2): 잘못된 인수·입력, 데이터 폴더나 DB가 없음, 계정이 하나도 없음(첫 계정은 웹의 처음 설정으로 만든다),
  같은 사용자명(대소문자·전각 차이만 다른 이름 포함), 이 도구보다 새 판의 DB. 거절할 때는 DB를 읽기 전용으로만 열고
  폴더·파일을 만들거나 고치지 않는다.
- 모든 검사를 통과하면 쓰기 잠금 안에서 다시 확인하고, 판 올리기·계정 추가·외래키 검사를 한 트랜잭션으로 커밋한다.
  중간에 실패하면 되돌려 아무것도 바뀌지 않는다(종료 코드 1). 성공은 종료 코드 0.
"""

from __future__ import annotations

import argparse
import getpass
import sqlite3
import sys
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

from app import auth, database  # noqa: E402
from app.errors import ApiError  # noqa: E402
from app.security import hash_password  # noqa: E402

EXIT_OK, EXIT_FAILED, EXIT_REJECTED = 0, 1, 2

NO_OWNER = "이 데이터 폴더에는 아직 계정이 없습니다. 첫 계정은 웹 화면의 처음 설정으로 만들어 주세요."
DUPLICATE = "같은 사용자명의 관리자가 이미 있습니다(대소문자·전각 차이만 다른 이름도 같은 이름으로 봅니다). 다른 이름을 써 주세요."


class Rejected(Exception):
    """사용자에게 보여 줄 한국어 문장. 비밀번호·사용자명을 담지 않는다."""


class _Parser(argparse.ArgumentParser):
    def error(self, message: str) -> None:  # argparse의 영어 오류에는 사용자가 친 값이 섞이므로 쓰지 않는다
        raise Rejected("명령 인수가 올바르지 않습니다. --data, --username, --password-stdin, --allow-short-password만 받습니다"
                       "(비밀번호는 인수로 받지 않습니다).")


def _parser() -> argparse.ArgumentParser:
    parser = _Parser(
        prog="admin_user.py",
        description="기존 매매모아 데이터 폴더에 관리자 계정을 하나 더한다(로컬 전용). 서버를 멈추고 백업한 뒤 실행한다.",
        allow_abbrev=False,
    )
    parser.add_argument("--data", required=True, help="서버가 쓰는 기존 데이터 폴더(moa.sqlite3가 있는 곳)")
    parser.add_argument("--username", required=True, help="새 관리자의 사용자명(2~40자)")
    parser.add_argument("--password-stdin", action="store_true", help="비밀번호를 표준 입력의 첫 줄(UTF-8)에서 읽는다")
    parser.add_argument("--allow-short-password", action="store_true", help="신뢰하는 로컬 운영자만: 6~200자 비밀번호를 허용한다")
    return parser


def _database_file(data: str) -> Path:
    """폴더와 DB 파일이 이미 있는지만 본다(만들지 않는다)."""
    folder = Path(data).expanduser()
    if not folder.is_dir():
        raise Rejected("데이터 폴더가 없습니다. 서버가 쓰는 기존 데이터 폴더를 --data로 알려 주세요.")
    path = folder / database.DATABASE_NAME
    if not path.is_file():
        raise Rejected(f"이 폴더에는 매매모아 데이터({database.DATABASE_NAME})가 없습니다. 기존 데이터 폴더를 알려 주세요.")
    return path


def _read_password(from_stdin: bool) -> str:
    if from_stdin:
        raw = sys.stdin.buffer.readline()
        try:
            line = raw.decode("utf-8")
        except UnicodeDecodeError:
            raise Rejected("표준 입력의 비밀번호를 UTF-8로 읽지 못했습니다.") from None
        line = line.removeprefix("﻿")
        return line[:-1].removesuffix("\r") if line.endswith("\n") else line
    if not sys.stdin.isatty():
        raise Rejected("비밀번호는 --password-stdin으로 표준 입력에 넣거나, 터미널에서 실행해 비노출로 입력해 주세요.")
    try:
        first = getpass.getpass("새 관리자 비밀번호(화면에 보이지 않습니다): ")
        second = getpass.getpass("한 번 더 입력해 주세요: ")
    except (EOFError, KeyboardInterrupt):
        raise Rejected("비밀번호 입력을 취소했습니다.") from None
    if first != second:
        raise Rejected("두 번 입력한 비밀번호가 다릅니다.")
    return first


def _existing_keys(connection: sqlite3.Connection) -> list[str]:
    """계정 표의 사용자명 키. 표가 없으면 매매모아 DB가 아니다."""
    exists = connection.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'").fetchone()
    if exists is None:
        raise Rejected("매매모아 데이터베이스가 아니거나 계정 표가 없습니다.")
    return [auth.username_key(row[0]) for row in connection.execute("SELECT username FROM users")]


def _check_owner_and_name(keys: list[str], key: str) -> None:
    if not keys:
        raise Rejected(NO_OWNER)
    if key in keys:
        raise Rejected(DUPLICATE)


def precheck(path: Path, key: str) -> None:
    """읽기 전용으로 열어 본다. 파일을 만들거나 고치지 않는다(mode=ro, 판 올리기 없음)."""
    try:
        with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=15)) as connection:
            version = connection.execute("PRAGMA user_version").fetchone()[0]
            if version > database.SCHEMA_VERSION:
                raise Rejected("이 도구보다 새 판의 데이터입니다. 최신 코드의 도구로 실행해 주세요.")
            keys = _existing_keys(connection)
    except sqlite3.DatabaseError:
        raise Rejected("데이터베이스를 읽지 못했습니다(매매모아 데이터가 아니거나, 손상됐거나, 다른 프로그램이 쓰는 중입니다).") from None
    _check_owner_and_name(keys, key)


def add_admin(path: Path, username: str, key: str, password_hash: str) -> int:
    """쓰기 잠금 안에서 다시 확인하고, 판 올리기·계정 추가·외래키 검사를 한 트랜잭션으로 커밋한다. 관리자 수를 돌려준다."""
    created_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    with closing(sqlite3.connect(str(path), timeout=15, isolation_level=None)) as connection:
        connection.row_factory = sqlite3.Row
        # 판 올리기가 표를 다시 만들 때 연결된 세션·기기 행이 지워지지 않게 외래키를 끈다(트랜잭션 밖에서만 바뀐다).
        connection.execute("PRAGMA foreign_keys = OFF")
        connection.execute("BEGIN IMMEDIATE")
        try:
            # 검사와 쓰기 사이에 다른 곳에서 계정이 바뀌었을 수 있다. 잠금 안에서 다시 본다.
            _check_owner_and_name(_existing_keys(connection), key)
            database.prepare(connection)
            connection.execute(
                "INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)",
                (username, password_hash, created_at),
            )
            if connection.execute("PRAGMA foreign_key_check").fetchall():
                raise database.MigrationError("외래키가 맞지 않습니다.")
            count = connection.execute("SELECT COUNT(*) FROM users").fetchone()[0]
            connection.execute("COMMIT")
        except BaseException:
            if connection.in_transaction:
                connection.execute("ROLLBACK")
            raise
    return int(count)


def main(argv: list[str] | None = None) -> int:
    try:
        args = _parser().parse_args(argv)
        path = _database_file(args.data)
        username = auth.normalize_username(args.username)
        try:
            auth.check_username(username)
            password = _read_password(args.password_stdin)
            auth.check_admin_password(password, allow_short=args.allow_short_password)
        except ApiError as error:
            raise Rejected(error.detail) from None
        key = auth.username_key(username)
        precheck(path, key)
        # 해시는 쓰기 잠금을 잡기 전에 만든다(scrypt는 시간이 걸린다).
        password_hash = hash_password(password)
        del password
        count = add_admin(path, username, key, password_hash)
    except Rejected as error:
        print(f"거절했습니다: {error}", file=sys.stderr)
        return EXIT_REJECTED
    except Exception as error:  # 판 올리기 실패·잠금 시간 초과 등. 트랜잭션은 이미 되돌렸다
        reason = error if isinstance(error, database.MigrationError) else "데이터베이스를 쓰지 못했습니다(다른 프로그램이 쓰는 중일 수 있습니다)."
        print(f"관리자 계정을 추가하지 못했습니다. 데이터는 바뀌지 않았습니다: {reason}", file=sys.stderr)
        return EXIT_FAILED
    print(f"관리자 계정을 하나 추가했습니다(이제 관리자 {count}명).")
    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main())
