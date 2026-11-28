"""사진 메타데이터 저장과 조회. 모든 함수는 호출자가 연 연결(트랜잭션) 안에서 동작한다."""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Iterable, Sequence
from typing import Any

from .metadata import SEARCH_SEPARATOR, AssetQuery, name_key, search_part

# 표 이름과 열 이름은 이 상수에서만 온다. 사용자 값은 항상 ? 로 바인딩한다.
_NAME_TABLES = {
    "instruments": ("instruments", "asset_instruments", "instrument_id"),
    "tags": ("tags", "asset_tags", "tag_id"),
}
_SCALAR_FIELDS = ("title", "kind", "side", "status", "note", "text")

_LATEST_DATE = "(SELECT MAX(d.date) FROM asset_dates d WHERE d.asset_seq = a.seq)"

# side=buy는 buy와 both, side=sell은 sell과 both를 찾는다.
_SIDE_MATCHES = {"buy": ("buy", "both"), "sell": ("sell", "both"), "both": ("both",), "none": ("none",)}
# analysis=pending은 running도 찾는다.
_ANALYSIS_MATCHES = {
    "pending": ("pending", "running"),
    "done": ("done",),
    "failed": ("failed",),
    "skipped": ("skipped",),
}

# 자동 인식이 채울 수 있는 필드(계약의 applied 순서).
AUTO_FIELDS = ("dates", "instruments", "kind", "side", "text")


def _placeholders(count: int) -> str:
    return ", ".join("?" * count)


def _analysis_json(row: sqlite3.Row | None) -> dict[str, Any]:
    if row is None:
        # 인식 상태 행이 없는 사진은 없어야 하지만, 있더라도 화면이 깨지지 않게 건너뜀으로 보인다.
        return {"state": "skipped", "engine": None, "analyzed_at": None, "error": None, "applied": [], "suggested": None}
    return {
        "state": row["state"],
        "engine": row["engine"],
        "analyzed_at": row["analyzed_at"],
        "error": row["error"],
        "applied": json.loads(row["applied"]),
        "suggested": json.loads(row["suggested"]) if row["suggested"] else None,
    }


def _origin_json(row: sqlite3.Row | None) -> dict[str, Any] | None:
    """올린 곳 기록(읽기 전용). 웹에서 origin 없이 올린 사진은 null."""
    if row is None:
        return None
    return {"device": row["device"], "app": row["app"], "captured_at": row["captured_at"], "path": row["path"]}


def _asset_json(
    row: sqlite3.Row,
    dates: list[str],
    instruments: list[str],
    tags: list[str],
    analysis: sqlite3.Row | None,
    origin: sqlite3.Row | None = None,
) -> dict[str, Any]:
    asset_id = row["id"]
    return {
        "id": asset_id,
        "filename": row["filename"],
        "title": row["title"],
        "uploaded_at": row["uploaded_at"],
        "upload_date": row["upload_date"],
        "dates": dates,
        "instruments": instruments,
        "tags": tags,
        "kind": row["kind"],
        "side": row["side"],
        "status": row["status"],
        "note": row["note"],
        "text": row["text"],
        "width": row["width"],
        "height": row["height"],
        "size": row["size"],
        "thumbnail_url": f"/api/assets/{asset_id}/thumbnail",
        "original_url": f"/api/assets/{asset_id}/original",
        "analysis": _analysis_json(analysis),
        "origin": _origin_json(origin),
    }


def _hydrate(connection: sqlite3.Connection, rows: Sequence[sqlite3.Row]) -> list[dict[str, Any]]:
    """사진 행에 날짜·종목·태그·인식 상태를 붙인다. 사진 수와 무관하게 쿼리 4번."""
    if not rows:
        return []
    seqs = [row["seq"] for row in rows]
    marks = _placeholders(len(seqs))
    dates: dict[int, list[str]] = {seq: [] for seq in seqs}
    for seq, day in connection.execute(
        f"SELECT asset_seq, date FROM asset_dates WHERE asset_seq IN ({marks}) ORDER BY date", seqs
    ):
        dates[seq].append(day)
    names: dict[str, dict[int, list[str]]] = {}
    for field, (table, link, column) in _NAME_TABLES.items():
        grouped: dict[int, list[str]] = {seq: [] for seq in seqs}
        for seq, name in connection.execute(
            f"SELECT l.asset_seq, n.name FROM {link} l JOIN {table} n ON n.id = l.{column} "
            f"WHERE l.asset_seq IN ({marks}) ORDER BY l.position",
            seqs,
        ):
            grouped[seq].append(name)
        names[field] = grouped
    analyses = {
        row["asset_seq"]: row
        for row in connection.execute(f"SELECT * FROM asset_analysis WHERE asset_seq IN ({marks})", seqs)
    }
    origins = {
        row["asset_seq"]: row
        for row in connection.execute(f"SELECT * FROM asset_origins WHERE asset_seq IN ({marks})", seqs)
    }
    return [
        _asset_json(
            row,
            dates[row["seq"]],
            names["instruments"][row["seq"]],
            names["tags"][row["seq"]],
            analyses.get(row["seq"]),
            origins.get(row["seq"]),
        )
        for row in rows
    ]


def get_asset(connection: sqlite3.Connection, asset_id: str) -> dict[str, Any] | None:
    rows = connection.execute("SELECT * FROM assets WHERE id = ?", (asset_id,)).fetchall()
    return _hydrate(connection, rows)[0] if rows else None


def assets_by_id(connection: sqlite3.Connection, asset_ids: Iterable[str]) -> dict[str, dict[str, Any]]:
    ids = list(asset_ids)
    if not ids:
        return {}
    rows = connection.execute(f"SELECT * FROM assets WHERE id IN ({_placeholders(len(ids))})", ids).fetchall()
    return {asset["id"]: asset for asset in _hydrate(connection, rows)}


def find_file(connection: sqlite3.Connection, asset_id: str) -> sqlite3.Row | None:
    return connection.execute(
        "SELECT id, sha256, filename, format FROM assets WHERE id = ?", (asset_id,)
    ).fetchone()


def find_id_by_hash(connection: sqlite3.Connection, sha256: str) -> str | None:
    row = connection.execute("SELECT id FROM assets WHERE sha256 = ?", (sha256,)).fetchone()
    return row["id"] if row else None


def insert_asset(connection: sqlite3.Connection, record: dict[str, Any]) -> int:
    cursor = connection.execute(
        "INSERT INTO assets (id, sha256, filename, format, size, width, height, uploaded_at, upload_date) "
        "VALUES (:id, :sha256, :filename, :format, :size, :width, :height, :uploaded_at, :upload_date)",
        record,
    )
    return int(cursor.lastrowid)


def _replace_names(connection: sqlite3.Connection, field: str, seq: int, names: list[str]) -> None:
    table, link, column = _NAME_TABLES[field]
    ids: list[int] = []
    for name in names:
        key = name_key(name)
        # 대소문자나 공백만 다른 이름이 이미 있으면 먼저 저장된 표기에 연결한다.
        row = connection.execute(f"SELECT id FROM {table} WHERE name_key = ?", (key,)).fetchone()
        if row is None:
            cursor = connection.execute(f"INSERT INTO {table} (name, name_key) VALUES (?, ?)", (name, key))
            ids.append(int(cursor.lastrowid))
        else:
            ids.append(row["id"])
    connection.execute(f"DELETE FROM {link} WHERE asset_seq = ?", (seq,))
    connection.executemany(
        f"INSERT INTO {link} (asset_seq, {column}, position) VALUES (?, ?, ?)",
        [(seq, name_id, position) for position, name_id in enumerate(ids)],
    )
    _drop_unused_names(connection, field)


def _drop_unused_names(connection: sqlite3.Connection, field: str) -> None:
    """어떤 사진에도 연결되지 않은 이름은 지운다(목록에 남지 않고, 표기를 고쳐 다시 넣을 수 있다)."""
    table, link, column = _NAME_TABLES[field]
    connection.execute(f"DELETE FROM {table} WHERE id NOT IN (SELECT {column} FROM {link})")


def refresh_search(connection: sqlite3.Connection, seq: int) -> None:
    """q 검색 대상(파일명·제목·메모·본문·종목·태그)을 접어서 한 열에 모아 둔다."""
    row = connection.execute("SELECT filename, title, note, text FROM assets WHERE seq = ?", (seq,)).fetchone()
    parts = [search_part(row["filename"]), search_part(row["title"]), search_part(row["note"]), search_part(row["text"])]
    for table, link, column in _NAME_TABLES.values():
        # 이름 키는 공백을 지우므로, q 부분 일치에는 보이는 표기를 접어서 쓴다.
        parts.extend(
            search_part(name)
            for (name,) in connection.execute(
                f"SELECT n.name FROM {link} l JOIN {table} n ON n.id = l.{column} "
                "WHERE l.asset_seq = ? ORDER BY l.position",
                (seq,),
            )
        )
    connection.execute("UPDATE assets SET search = ? WHERE seq = ?", (SEARCH_SEPARATOR.join(parts), seq))


def apply_changes(connection: sqlite3.Connection, seq: int, changes: dict[str, Any]) -> None:
    """검증을 마친 변경을 적용한다. 배열은 통째로 바꾸고 없는 필드는 건드리지 않는다."""
    scalars = {field: changes[field] for field in _SCALAR_FIELDS if field in changes}
    if scalars:
        assignments = ", ".join(f"{field} = ?" for field in scalars)
        connection.execute(f"UPDATE assets SET {assignments} WHERE seq = ?", [*scalars.values(), seq])
    if "dates" in changes:
        connection.execute("DELETE FROM asset_dates WHERE asset_seq = ?", (seq,))
        connection.executemany(
            "INSERT INTO asset_dates (asset_seq, date) VALUES (?, ?)", [(seq, day) for day in changes["dates"]]
        )
    for field in _NAME_TABLES:
        if field in changes:
            _replace_names(connection, field, seq, changes[field])
    refresh_search(connection, seq)


def update_asset(connection: sqlite3.Connection, asset_id: str, changes: dict[str, Any]) -> dict[str, Any] | None:
    """사용자의 PATCH. 사용자가 보낸 필드는 자동 반영 표시(applied)에서 뺀다."""
    row = connection.execute("SELECT seq FROM assets WHERE id = ?", (asset_id,)).fetchone()
    if row is None:
        return None
    apply_changes(connection, row["seq"], changes)
    if "dates" in changes:
        connection.execute("INSERT OR IGNORE INTO asset_date_protection (asset_seq) VALUES (?)", (row["seq"],))
    drop_applied(connection, row["seq"], changes)
    return get_asset(connection, asset_id)


def drop_applied(connection: sqlite3.Connection, seq: int, fields: Iterable[str]) -> bool:
    """사용자가 정한 필드를 자동 반영 표시(analysis.applied)에서 뺀다. 뺀 것이 있으면 True."""
    analysis = connection.execute("SELECT applied FROM asset_analysis WHERE asset_seq = ?", (seq,)).fetchone()
    if analysis is None:
        return False
    fields = set(fields)
    applied = json.loads(analysis["applied"])
    remaining = [field for field in applied if field not in fields]
    if remaining == applied:
        return False
    connection.execute("UPDATE asset_analysis SET applied = ? WHERE asset_seq = ?", (json.dumps(remaining), seq))
    return True


def current_values(connection: sqlite3.Connection, seq: int) -> dict[str, Any]:
    """자동 인식이 채울 수 있는 필드의 지금 값."""
    row = connection.execute("SELECT kind, side, text FROM assets WHERE seq = ?", (seq,)).fetchone()
    values: dict[str, Any] = {"kind": row["kind"], "side": row["side"], "text": row["text"]}
    values["dates"] = [day for (day,) in connection.execute(
        "SELECT date FROM asset_dates WHERE asset_seq = ? ORDER BY date", (seq,)
    )]
    table, link, column = _NAME_TABLES["instruments"]
    values["instruments"] = [name for (name,) in connection.execute(
        f"SELECT n.name FROM {link} l JOIN {table} n ON n.id = l.{column} WHERE l.asset_seq = ? ORDER BY l.position",
        (seq,),
    )]
    return values


def instrument_names(connection: sqlite3.Connection) -> list[str]:
    """DB에 있는 종목 이름(먼저 저장된 것부터)."""
    return [name for (name,) in connection.execute("SELECT name FROM instruments ORDER BY id")]


def delete_asset(connection: sqlite3.Connection, asset_id: str) -> sqlite3.Row | None:
    """행을 지우고, 호출자가 파일을 지울 수 있게 지워진 사진의 파일 정보를 돌려준다."""
    row = find_file(connection, asset_id)
    if row is None:
        return None
    connection.execute("DELETE FROM assets WHERE id = ?", (asset_id,))
    for field in _NAME_TABLES:
        _drop_unused_names(connection, field)
    return row


def _name_filter(field: str) -> str:
    table, link, column = _NAME_TABLES[field]
    return (
        f"EXISTS (SELECT 1 FROM {link} l JOIN {table} n ON n.id = l.{column} "
        "WHERE l.asset_seq = a.seq AND n.name_key = ?)"
    )


def search_assets(connection: sqlite3.Connection, query: AssetQuery) -> tuple[list[dict[str, Any]], int]:
    where: list[str] = []
    values: list[Any] = []

    if query.needle is not None:
        # instr은 % 와 _ 를 글자 그대로 본다.
        where.append("instr(a.search, ?) > 0")
        values.append(query.needle)

    if query.lower is not None or query.upper is not None:
        column = "a.upload_date" if query.basis == "upload" else "d.date"
        bounds: list[str] = []
        if query.lower is not None:
            bounds.append(f"{column} >= ?")
            values.append(query.lower)
        if query.upper is not None:
            bounds.append(f"{column} <= ?")
            values.append(query.upper)
        condition = " AND ".join(bounds)
        if query.basis == "upload":
            where.append(condition)
        else:
            # 같은 날짜 하나가 범위 안에 있어야 한다(양 끝에만 날짜가 있는 사진은 빠진다).
            where.append(f"EXISTS (SELECT 1 FROM asset_dates d WHERE d.asset_seq = a.seq AND {condition})")

    if query.instrument_key is not None:
        where.append(_name_filter("instruments"))
        values.append(query.instrument_key)
    if query.tag_key is not None:
        where.append(_name_filter("tags"))
        values.append(query.tag_key)
    if query.kind is not None:
        where.append("a.kind = ?")
        values.append(query.kind)
    if query.side is not None:
        sides = _SIDE_MATCHES[query.side]
        where.append(f"a.side IN ({_placeholders(len(sides))})")
        values.extend(sides)
    if query.status == "undated":
        where.append("NOT EXISTS (SELECT 1 FROM asset_dates d WHERE d.asset_seq = a.seq)")
    elif query.status is not None:
        where.append("a.status = ?")
        values.append(query.status)
    if query.analysis is not None:
        states = _ANALYSIS_MATCHES[query.analysis]
        where.append(
            "EXISTS (SELECT 1 FROM asset_analysis x WHERE x.asset_seq = a.seq "
            f"AND x.state IN ({_placeholders(len(states))}))"
        )
        values.extend(states)

    condition = f" WHERE {' AND '.join(where)}" if where else ""
    total = connection.execute(f"SELECT COUNT(*) FROM assets a{condition}", values).fetchone()[0]

    if query.basis == "upload":
        order = "a.uploaded_at DESC, a.seq DESC"
    else:
        order = "latest IS NULL, latest DESC, a.uploaded_at DESC, a.seq DESC"
    rows = connection.execute(
        f"SELECT a.*, {_LATEST_DATE} AS latest FROM assets a{condition} ORDER BY {order} LIMIT ? OFFSET ?",
        [*values, query.limit, query.offset],
    ).fetchall()
    return _hydrate(connection, rows), int(total)


def list_instruments(connection: sqlite3.Connection) -> list[dict[str, Any]]:
    rows = connection.execute(
        "SELECT n.name AS name, COUNT(DISTINCT l.asset_seq) AS count, MAX(d.date) AS latest_date "
        "FROM instruments n JOIN asset_instruments l ON l.instrument_id = n.id "
        "LEFT JOIN asset_dates d ON d.asset_seq = l.asset_seq "
        "GROUP BY n.id ORDER BY latest_date IS NULL, latest_date DESC, n.name"
    )
    return [{"name": row["name"], "count": row["count"], "latest_date": row["latest_date"]} for row in rows]


def list_tags(connection: sqlite3.Connection) -> list[dict[str, Any]]:
    rows = connection.execute(
        "SELECT n.name AS name, COUNT(*) AS count FROM tags n JOIN asset_tags l ON l.tag_id = n.id "
        "GROUP BY n.id ORDER BY count DESC, n.name"
    )
    return [{"name": row["name"], "count": row["count"]} for row in rows]


def calendar_days(connection: sqlite3.Connection, first: str, last: str, basis: str) -> list[dict[str, Any]]:
    if basis == "upload":
        sql = (
            "SELECT upload_date AS day, COUNT(*) AS count FROM assets "
            "WHERE upload_date >= ? AND upload_date <= ? GROUP BY upload_date ORDER BY upload_date"
        )
    else:
        # (asset_seq, date)가 기본 키라 날짜별 행 수가 곧 서로 다른 사진 수다.
        sql = (
            "SELECT date AS day, COUNT(*) AS count FROM asset_dates "
            "WHERE date >= ? AND date <= ? GROUP BY date ORDER BY date"
        )
    return [{"date": row["day"], "count": row["count"]} for row in connection.execute(sql, (first, last))]


def stats(connection: sqlite3.Connection) -> dict[str, Any]:
    row = connection.execute(
        "SELECT "
        "(SELECT COUNT(*) FROM assets) AS assets, "
        "(SELECT COUNT(DISTINCT instrument_id) FROM asset_instruments) AS instruments, "
        "(SELECT COUNT(*) FROM assets a WHERE NOT EXISTS "
        "   (SELECT 1 FROM asset_dates d WHERE d.asset_seq = a.seq)) AS undated, "
        "(SELECT COUNT(*) FROM assets WHERE status = 'needs_review') AS needs_review, "
        "(SELECT MAX(date) FROM asset_dates) AS latest_date"
    ).fetchone()
    return {key: row[key] for key in ("assets", "instruments", "undated", "needs_review", "latest_date")}
