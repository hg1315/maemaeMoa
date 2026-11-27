"""캡처 모음(계약 "캡처 보관함과 모음 › 모음").

- 자동 모음(유형·종목·월·정리할 것)은 저장하지 않고 그때그때 센다. 내 모음은 사진 태그 그대로다.
- 모음 목록은 사진을 GET /api/assets(record 기준) 순서로 한 번 읽고, 태그·종목·월 소속을 한 번씩 읽어
  파이썬에서 모음별로 나눈다(쿼리 4번, 모음 수와 무관). 순서대로 나누므로 모음마다 처음 4장이 곧 표지이고,
  첫 사진의 최근 기록 날짜가 곧 그 모음의 latest_date다(날짜 없는 사진은 순서의 맨 뒤에 온다).
  예전에는 창 함수 SQL 한 번이었는데, 모음 멤버 행마다 자동 인덱스와 정렬이 들어 캡처 3,000장에 60ms 안팎이
  걸렸다(docs/nas-deploy.md 2-2절, R10). 결과는 바이트까지 같다.
- 모음 건수는 그 모음의 query를 GET /api/assets에 넘겼을 때의 total과 같은 조건으로 센다.
"""

from __future__ import annotations

import calendar
import sqlite3
from collections.abc import Iterable
from typing import Any

from . import library
from .errors import ApiError
from .metadata import MAX_NAMES, BulkChange, invalid, name_key

COVERS = 4
_ID_CHUNK = 500
GROUPS = (("user", "내 모음"), ("kind", "유형"), ("instrument", "종목"), ("month", "월"), ("state", "정리할 것"))
KIND_TITLES = {"trade": "체결 내역", "holdings": "보유 현황", "profit": "실현손익", "memo": "메모", "other": "기타"}
STATE_TITLES = {"needs_review": "확인 필요", "undated": "날짜 없음"}
_NOT_FOUND = "모음을 찾을 수 없습니다."

# GET /api/assets(record 기준)와 같은 순서: 가장 최근 기록 날짜 내림차순, 날짜 없는 사진은 맨 뒤,
# 같으면 uploaded_at 내림차순, 그다음 등록 순서 내림차순(app/library.py의 search_assets).
_RANKED_SQL = """
SELECT a.seq AS seq, a.id AS id, a.kind AS kind, a.status AS status, MAX(d.date) AS latest
FROM assets a LEFT JOIN asset_dates d ON d.asset_seq = a.seq
GROUP BY a.seq
ORDER BY latest IS NULL, latest DESC, a.uploaded_at DESC, a.seq DESC
"""
# 사진마다의 소속(사진, 모음 열쇠). 모음마다 GET /api/assets의 조건과 같다.
_TAGS_SQL = "SELECT l.asset_seq, t.name FROM asset_tags l JOIN tags t ON t.id = l.tag_id"
_INSTRUMENTS_SQL = "SELECT l.asset_seq, i.name FROM asset_instruments l JOIN instruments i ON i.id = l.instrument_id"
_MONTHS_SQL = "SELECT DISTINCT asset_seq, substr(date, 1, 7) FROM asset_dates"


def _members(connection: sqlite3.Connection, sql: str) -> dict[int, list[str]]:
    grouped: dict[int, list[str]] = {}
    for seq, key in connection.execute(sql):
        grouped.setdefault(seq, []).append(key)
    return grouped


def _month_item(key: str) -> tuple[str, dict[str, str]]:
    year, month = int(key[:4]), int(key[5:7])
    last = calendar.monthrange(year, month)[1]
    return f"{year}년 {month}월", {"from": f"{key}-01", "to": f"{key}-{last:02d}"}


def _item(group: str, key: str, found: dict[str, Any]) -> dict[str, Any]:
    if group == "user":
        name, query = key, {"tag": key}
    elif group == "kind":
        name, query = KIND_TITLES[key], {"kind": key}
    elif group == "instrument":
        name, query = key, {"instrument": key}
    elif group == "month":
        name, query = _month_item(key)
    else:
        name, query = STATE_TITLES[key], {"status": key}
    return {
        "id": f"{'tag' if group == 'user' else group}:{key}",
        "name": name,
        "count": found["count"],
        "covers": found["covers"],
        "latest_date": found["latest_date"],
        "query": query,
    }


def list_collections(connection: sqlite3.Connection) -> dict[str, Any]:
    tags = _members(connection, _TAGS_SQL)
    instruments_of = _members(connection, _INSTRUMENTS_SQL)
    months = _members(connection, _MONTHS_SQL)
    found: dict[tuple[str, str], dict[str, Any]] = {}
    total = 0
    for row in connection.execute(_RANKED_SQL):
        total += 1
        seq, latest = row["seq"], row["latest"]
        keys_of_asset = [("kind", row["kind"])]
        keys_of_asset += [("user", name) for name in tags.get(seq, ())]
        keys_of_asset += [("instrument", name) for name in instruments_of.get(seq, ())]
        keys_of_asset += [("month", month) for month in months.get(seq, ())]
        if row["status"] == "needs_review":
            keys_of_asset.append(("state", "needs_review"))
        if latest is None:
            keys_of_asset.append(("state", "undated"))
        for member in keys_of_asset:
            entry = found.get(member)
            if entry is None:
                # 순서대로 오므로 처음 만나는 사진의 날짜가 그 모음에서 가장 최근이다(없으면 모두 없다).
                found[member] = entry = {"count": 0, "latest_date": latest, "covers": []}
            entry["count"] += 1
            if len(entry["covers"]) < COVERS:
                entry["covers"].append(row["id"])

    def keys(group: str) -> list[str]:
        return sorted(key for (grp, key) in found if grp == group)

    # keys()는 이름순이고 sort는 안정 정렬이라, 한 번 더 정렬하면 "그다음 이름"이 지켜진다.
    # 종목: latest_date 내림차순, null("")은 내림차순에서 맨 뒤로 간다.
    instruments = sorted(keys("instrument"), key=lambda k: found[("instrument", k)]["latest_date"] or "", reverse=True)
    ordered = {
        "user": sorted(keys("user"), key=lambda k: -found[("user", k)]["count"]),
        "kind": [k for k in KIND_TITLES if ("kind", k) in found],
        "instrument": instruments,
        "month": sorted(keys("month"), reverse=True),
        "state": [k for k in STATE_TITLES if ("state", k) in found],
    }
    return {
        "total": total,
        "groups": [
            {"key": group, "title": title, "items": [_item(group, key, found[(group, key)]) for key in ordered[group]]}
            for group, title in GROUPS
        ],
    }


# ── 일괄 변경 ────────────────────────────────────────────────────────


def _find_seqs(connection: sqlite3.Connection, ids: list[str]) -> dict[str, int]:
    found: dict[str, int] = {}
    for start in range(0, len(ids), _ID_CHUNK):
        chunk = ids[start:start + _ID_CHUNK]
        marks = ", ".join("?" * len(chunk))
        for row in connection.execute(f"SELECT id, seq FROM assets WHERE id IN ({marks})", chunk):
            found[row["id"]] = row["seq"]
    return found


def _tag_names(connection: sqlite3.Connection, seq: int) -> list[str]:
    return [
        name
        for (name,) in connection.execute(
            "SELECT t.name FROM asset_tags l JOIN tags t ON t.id = l.tag_id WHERE l.asset_seq = ? ORDER BY l.position",
            (seq,),
        )
    ]


def bulk_update(connection: sqlite3.Connection, change: BulkChange) -> int:
    """한 트랜잭션에서 고른 사진을 모두 바꾼다. 하나라도 안 되면 예외를 던져 전부 되돌린다.
    실제로 무엇이 바뀐(태그·유형·상태 값, 또는 자동 반영 표시) 사진 수를 돌려준다."""
    seqs = _find_seqs(connection, change.ids)
    if len(seqs) != len(change.ids):
        raise ApiError(404, "고른 사진 중 찾을 수 없는 사진이 있습니다. 아무것도 바꾸지 않았습니다.")
    remove_keys = {name_key(name) for name in change.remove_tags}
    updated = 0
    for asset_id in change.ids:
        seq = seqs[asset_id]
        row = connection.execute("SELECT kind, status FROM assets WHERE seq = ?", (seq,)).fetchone()
        changes: dict[str, Any] = {}
        if change.add_tags or change.remove_tags:
            current = _tag_names(connection, seq)
            kept = [name for name in current if name_key(name) not in remove_keys]
            present = {name_key(name) for name in kept}
            new = kept + [name for name in change.add_tags if name_key(name) not in present]
            if len(new) > MAX_NAMES:
                raise invalid(f"태그가 {MAX_NAMES}개를 넘는 사진이 생겨 아무것도 바꾸지 않았습니다.")
            if new != current:
                changes["tags"] = new
        if change.kind is not None and change.kind != row["kind"]:
            changes["kind"] = change.kind
        if change.status is not None and change.status != row["status"]:
            changes["status"] = change.status
        if changes:
            library.apply_changes(connection, seq, changes)
        # 사용자가 kind를 정한 것으로 친다(값이 같아도). 자동 반영 표시에서 kind를 뺀다.
        dropped = library.drop_applied(connection, seq, ("kind",)) if change.kind is not None else False
        if changes or dropped:
            updated += 1
    return updated


# ── 내 모음 이름 바꾸기·지우기 ──────────────────────────────────────


def _tag_row(connection: sqlite3.Connection, name: str) -> sqlite3.Row:
    row = connection.execute("SELECT id, name FROM tags WHERE name_key = ?", (name_key(name),)).fetchone()
    if row is None:
        raise ApiError(404, _NOT_FOUND)
    return row


def _linked(connection: sqlite3.Connection, tag_id: int) -> list[int]:
    return [seq for (seq,) in connection.execute("SELECT asset_seq FROM asset_tags WHERE tag_id = ?", (tag_id,))]


def _refresh(connection: sqlite3.Connection, seqs: Iterable[int]) -> None:
    for seq in seqs:
        library.refresh_search(connection, seq)


def rename_collection(connection: sqlite3.Connection, old: str, new: str) -> int:
    """그 태그가 붙은 모든 사진에서 이름을 바꾼다. 새 이름의 모음이 이미 있으면 그 모음으로 합친다
    (합칠 때는 먼저 있던 모음의 표기를 따른다). 바뀐 사진 수를 돌려준다."""
    source = _tag_row(connection, old)
    seqs = _linked(connection, source["id"])
    target = connection.execute("SELECT id FROM tags WHERE name_key = ?", (name_key(new),)).fetchone()
    if target is None or target["id"] == source["id"]:
        # 다른 모음과 겹치지 않으면 이름만 바꾼다(대소문자·띄어쓰기만 바꾸는 것도 여기).
        connection.execute("UPDATE tags SET name = ?, name_key = ? WHERE id = ?", (new, name_key(new), source["id"]))
    else:
        for seq in seqs:
            both = connection.execute(
                "SELECT 1 FROM asset_tags WHERE asset_seq = ? AND tag_id = ?", (seq, target["id"])
            ).fetchone()
            if both:
                connection.execute("DELETE FROM asset_tags WHERE asset_seq = ? AND tag_id = ?", (seq, source["id"]))
            else:
                connection.execute(
                    "UPDATE asset_tags SET tag_id = ? WHERE asset_seq = ? AND tag_id = ?", (target["id"], seq, source["id"])
                )
        connection.execute("DELETE FROM tags WHERE id = ?", (source["id"],))
    _refresh(connection, seqs)
    return len(seqs)


def delete_collection(connection: sqlite3.Connection, name: str) -> int:
    """태그만 떼고 캡처는 남긴다. 태그를 뗀 사진 수를 돌려준다."""
    tag = _tag_row(connection, name)
    seqs = _linked(connection, tag["id"])
    connection.execute("DELETE FROM asset_tags WHERE tag_id = ?", (tag["id"],))
    connection.execute("DELETE FROM tags WHERE id = ?", (tag["id"],))
    _refresh(connection, seqs)
    return len(seqs)
