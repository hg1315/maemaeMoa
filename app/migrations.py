"""스키마 판 올리기. Database.initialize가 쓰기 잠금 안에서 부른다."""

from __future__ import annotations

import sqlite3
import uuid

from . import library
from .metadata import name_key


def upgrade(connection: sqlite3.Connection, version: int) -> None:
    """version판을 지금 판으로 올린다. 판마다 한 번만 돈다(이미 지난 단계는 다시 하지 않는다).
    database.prepare가 외래키를 끈 쓰기 트랜잭션 안에서 부르고, 끝나면 외래키 무결성을 검사한다."""
    if version < 2:
        if version >= 1:
            # 1판은 대소문자만 무시했다. 이제 공백도 무시하므로 키를 다시 만들고 겹치는 이름을 합친다.
            changed = _rekey(connection, "instruments", "asset_instruments", "instrument_id")
            changed |= _rekey(connection, "tags", "asset_tags", "tag_id")
            for seq in sorted(changed):
                library.refresh_search(connection, seq)
        # 1판에서 올라온 사진은 아직 인식하지 않았다. 대기열에 넣는다(인식을 쓸 수 없으면 시작할 때 skipped로 바뀐다).
        connection.execute(
            "INSERT INTO asset_analysis (asset_seq, state, queued_seq) "
            "SELECT seq, 'pending', seq FROM assets WHERE seq NOT IN (SELECT asset_seq FROM asset_analysis)"
        )
    if version < 3:
        _multi_admin(connection)
    if version < 4:
        _space_uuid(connection)
    if version < 5:
        _issue_question(connection)
    if version < 6:
        _market_journal(connection)
    if version < 7:
        _monthly_profit(connection)
    if version < 8:
        _holding_baselines(connection)
    if version < 9:
        columns = {row[1] for row in connection.execute("PRAGMA table_info(holding_baselines)")}
        if "cost" not in columns:
            connection.execute("ALTER TABLE holding_baselines ADD COLUMN cost INTEGER")
    if version < 10:
        _notes(connection)


def _notes(connection: sqlite3.Connection) -> None:
    """10판(0.27.0): 기존 자료를 유지하고 독립 매매 노트 표·색인만 만든다."""
    from . import database

    for statement in database._SCHEMA_STATEMENTS:
        if "notes" in statement:
            connection.execute(statement)


def _holding_baselines(connection: sqlite3.Connection) -> None:
    """8판(계약 0.24.0, 앱 제보 58): 종목별 보유 기준점 표. database.SCHEMA가 이미 만들었으면 아무것도 하지 않는다."""
    from . import database

    for statement in database._SCHEMA_STATEMENTS:
        if "holding_baselines" in statement:
            connection.execute(statement)


def _monthly_profit(connection: sqlite3.Connection) -> None:
    """7판(계약 0.23.0, 앱 제보 44): 월별 투자수익 표. database.SCHEMA가 이미 만들었으면 아무것도 하지 않는다."""
    from . import database

    for statement in database._SCHEMA_STATEMENTS:
        if "monthly_profit" in statement:
            connection.execute(statement)


def _market_journal(connection: sqlite3.Connection) -> None:
    """6판(계약 F39): 시장 일지 표. database.SCHEMA가 이미 만들었으면 아무것도 하지 않는다(다른 자료는 그대로)."""
    from . import database  # database가 이 모듈을 불러 쓰므로 여기서 불러온다.

    for statement in database._SCHEMA_STATEMENTS:
        if "market_journal" in statement:
            connection.execute(statement)


_ISSUES_V5 = """CREATE TABLE issues_v5 (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK (kind IN ('bug', 'request')),
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'question', 'done', 'wontfix')),
    resolution TEXT NOT NULL DEFAULT '',
    fixed_in TEXT,
    context TEXT NOT NULL DEFAULT '{}',
    app_version TEXT,
    app_commit TEXT,
    asset_id TEXT REFERENCES assets(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    closed_at TEXT
)"""
_ISSUE_COLUMNS = (
    "id, kind, title, body, status, resolution, fixed_in, context, app_version, app_commit, asset_id, "
    "created_at, updated_at, closed_at"
)


def _issue_question(connection: sqlite3.Connection) -> None:
    """5판(계약 F38): 제보 상태에 question(확인 필요)을 더한다. CHECK 제약은 ALTER로 못 바꾸므로 3판과 같은 순서
    (새 표 → 복사 → 옛 표 지우기 → 이름 바꾸기)로 다시 만든다. 외래키가 꺼져 있어 첨부·GitHub 대응 행은 그대로 남고
    이름을 바꾼 뒤 새 표를 가리킨다. id를 그대로 옮기고, AUTOINCREMENT 순번(지운 번호를 다시 쓰지 않음)도 되살린다.
    이미 question을 받는 표(새 DB)는 건드리지 않는다."""
    if "'question'" in _table_sql(connection, "issues"):
        return
    sequence = connection.execute("SELECT seq FROM sqlite_sequence WHERE name = 'issues'").fetchone()
    connection.execute(_ISSUES_V5)
    connection.execute(f"INSERT INTO issues_v5 ({_ISSUE_COLUMNS}) SELECT {_ISSUE_COLUMNS} FROM issues ORDER BY id")
    connection.execute("DROP TABLE issues")
    connection.execute("ALTER TABLE issues_v5 RENAME TO issues")
    connection.execute("CREATE INDEX IF NOT EXISTS issues_by_status ON issues (status, id)")
    connection.execute("CREATE INDEX IF NOT EXISTS issues_by_asset ON issues (asset_id)")
    if sequence is not None:
        connection.execute(
            "UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'issues'", (sequence[0],)
        )
        if connection.execute("SELECT changes()").fetchone()[0] == 0:
            connection.execute("INSERT INTO sqlite_sequence (name, seq) VALUES ('issues', ?)", (sequence[0],))


def _space_uuid(connection: sqlite3.Connection) -> None:
    """4판(계약 F16): 이 데이터 공간의 임의 UUID를 한 번 만든다. 이미 있으면 그대로 둔다.
    표(moa_instance·github_links)는 스키마가 만들고, 기존 행(사용자·세션·기기·사진·거래·제보·첨부)은 건드리지 않는다."""
    connection.execute(
        "INSERT OR IGNORE INTO moa_instance (key, value) VALUES ('space_uuid', ?)", (str(uuid.uuid4()),)
    )


def _multi_admin(connection: sqlite3.Connection) -> None:
    """3판(계약 F13): 관리자 여럿.

    - users: 'id = 1' 제약을 없애고 사용자명이 겹치지 않게 한다. 기존 행의 id·표기·비밀번호 해시·만든 시각은 그대로 옮긴다.
    - devices: 연결한 관리자(user_id)를 붙인다. 2판의 기기는 모두 그때의 유일한 계정(소유자)의 것이다.
    SQLite는 제약을 바꾸는 ALTER가 없어 새 표를 만들어 옮긴 뒤 이름을 바꾼다(SQLite 문서의 순서: 새 표 → 복사 →
    옛 표 지우기 → 새 표 이름 바꾸기). 외래키가 꺼져 있어 옛 표를 지울 때 세션·올린 곳 기록이 지워지지 않고,
    이름을 바꾼 뒤 그 행들이 새 표를 가리킨다. 이미 3판 모양인 표(새 DB)는 건드리지 않는다."""
    users_sql = _table_sql(connection, "users")
    if "CHECK" in users_sql.upper() or "UNIQUE" not in users_sql.upper():
        connection.execute(
            "CREATE TABLE users_v3 (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, "
            "password_hash TEXT NOT NULL, created_at TEXT NOT NULL)"
        )
        connection.execute(
            "INSERT INTO users_v3 (id, username, password_hash, created_at) "
            "SELECT id, username, password_hash, created_at FROM users ORDER BY id"
        )
        connection.execute("DROP TABLE users")
        connection.execute("ALTER TABLE users_v3 RENAME TO users")

    columns = {row[1] for row in connection.execute("PRAGMA table_info(devices)")}
    if "user_id" not in columns:
        owner = connection.execute("SELECT id FROM users ORDER BY id LIMIT 1").fetchone()
        has_devices = connection.execute("SELECT 1 FROM devices LIMIT 1").fetchone() is not None
        if has_devices and owner is None:
            # 계정 없이 기기만 있는 DB는 정상적으로 생길 수 없다. 기기를 지우지 않고 판 올리기를 멈춘다.
            raise MigrationError("연결된 기기가 있는데 계정이 없어 기기의 주인을 정할 수 없습니다.")
        connection.execute(
            "CREATE TABLE devices_v3 (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, "
            "name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, last_used_at TEXT)"
        )
        if has_devices:
            connection.execute(
                "INSERT INTO devices_v3 (id, user_id, name, token_hash, created_at, last_used_at) "
                "SELECT id, ?, name, token_hash, created_at, last_used_at FROM devices ORDER BY rowid",
                (owner[0],),
            )
        connection.execute("DROP TABLE devices")
        connection.execute("ALTER TABLE devices_v3 RENAME TO devices")
    connection.execute("CREATE INDEX IF NOT EXISTS devices_by_user ON devices (user_id)")


def _table_sql(connection: sqlite3.Connection, name: str) -> str:
    row = connection.execute("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", (name,)).fetchone()
    return row[0] if row and row[0] else ""


class MigrationError(Exception):
    """판을 올릴 수 없는 DB. 트랜잭션을 되돌려 원래 DB를 그대로 둔다."""


def _rekey(connection: sqlite3.Connection, table: str, link: str, column: str) -> set[int]:
    """새 키가 같은 이름들을 가장 먼저 저장된 행(id가 가장 작은 행)으로 합친다. 연결이 바뀐 사진을 돌려준다."""
    groups: dict[str, list[int]] = {}
    names: dict[int, str] = {}
    for row in connection.execute(f"SELECT id, name FROM {table} ORDER BY id"):
        groups.setdefault(name_key(row["name"]), []).append(row["id"])
        names[row["id"]] = row["name"]

    changed: set[int] = set()
    for ids in groups.values():
        keep, merged = ids[0], ids[1:]
        for old in merged:
            for (seq,) in connection.execute(f"SELECT asset_seq FROM {link} WHERE {column} = ?", (old,)).fetchall():
                changed.add(seq)
                already = connection.execute(
                    f"SELECT 1 FROM {link} WHERE asset_seq = ? AND {column} = ?", (seq, keep)
                ).fetchone()
                if already:
                    connection.execute(f"DELETE FROM {link} WHERE asset_seq = ? AND {column} = ?", (seq, old))
                else:
                    connection.execute(
                        f"UPDATE {link} SET {column} = ? WHERE asset_seq = ? AND {column} = ?", (keep, seq, old)
                    )
            connection.execute(f"DELETE FROM {table} WHERE id = ?", (old,))
    # 합칠 것을 다 지운 뒤에 키를 바꿔야 UNIQUE 제약에 걸리지 않는다.
    for key, ids in groups.items():
        connection.execute(f"UPDATE {table} SET name_key = ? WHERE id = ?", (key, ids[0]))
    return changed
