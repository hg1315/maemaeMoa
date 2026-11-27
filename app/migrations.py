"""스키마 판 올리기. Database.initialize가 쓰기 잠금 안에서 부른다."""

from __future__ import annotations

import sqlite3

from . import library
from .metadata import name_key


def upgrade(connection: sqlite3.Connection, version: int) -> None:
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
