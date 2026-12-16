"""거래 원장과 대시보드 집계 (계약 "거래와 대시보드" 절, "통계·보유·내보내기"의 태그).

원칙
- 원화·수량은 정수로만 받는다. 화면에 없던 값은 null이고 0과 다르다. 단가×수량으로 금액을 만들지 않는다.
- 합계는 SQLite SUM으로 낸다. SUM은 더할 값(null이 아닌 값)이 하나도 없으면 NULL을 돌려주므로
  "더할 값이 없으면 null" 규칙이 그대로 지켜진다. 건수는 COUNT라 0이 나온다.
- 종목 이름의 정규화와 같은 종목 판정은 사진 쪽(app/metadata.py)의 함수를 그대로 쓴다.
  표시 이름은 사진의 종목 목록(instruments 표)에 같은 종목이 있으면 그 표기를 따른다.
- 근거 캡처는 여러 개다(trade_assets, 계약 "같은 거래를 두 번 세지 않기"). 응답의 asset_id는 그 첫 번째.
  캡처를 지우면 외래 키(ON DELETE CASCADE)가 근거에서만 뺀다. 근거가 하나도 안 남아도 거래는 남는다.
  trades.asset_id 열은 L7부터 쓰지 않는다(이전할 때 trade_assets로 옮기고 비운다).
- 통계·보유(ledger_stats)와 CSV(ledger_io)는 응답에서만 계산하고 거래 행에 써넣지 않는다.
"""

from __future__ import annotations

import json
import sqlite3
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import TYPE_CHECKING, Any
from zoneinfo import ZoneInfo

from fastapi import FastAPI, Request
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import UploadFile
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.responses import JSONResponse, Response

from . import library, metadata
from .errors import ApiError
from .metadata import _choice, _given, _integer, invalid, is_storable, normalize_name, parse_date

if TYPE_CHECKING:
    from .database import Database
    from .runtime import Runtime

# 계약 "통계·보유·내보내기"는 거래 통계와 거래 태그를 GET /api/stats, GET /api/tags로 적었지만
# 두 경로는 이미 사진 통계·사진 태그(계약 "엔드포인트" 절, 기존 테스트, web/api.js)가 쓰고 있다.
# Lead가 정할 때까지 겹치지 않는 경로에 둔다. 정해지면 이 두 줄만 바꾼다.
STATS_PATH = "/api/trades/stats"
TAGS_PATH = "/api/trades/tags"

_SCHEMA = (
    """
    CREATE TABLE IF NOT EXISTS trades (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        asset_id TEXT REFERENCES assets(id) ON DELETE SET NULL,
        date TEXT NOT NULL,
        instrument TEXT,
        instrument_key TEXT,
        side TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
        quantity INTEGER,
        price INTEGER,
        amount INTEGER,
        realized_pnl INTEGER,
        status TEXT NOT NULL CHECK (status IN ('needs_review', 'confirmed')),
        source TEXT NOT NULL CHECK (source IN ('manual', 'auto')),
        note TEXT NOT NULL DEFAULT '',
        edited INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        CHECK (side = 'sell' OR realized_pnl IS NULL)
    )
    """,
    "CREATE INDEX IF NOT EXISTS trades_by_date ON trades (date, created_at, seq)",
    "CREATE INDEX IF NOT EXISTS trades_by_asset ON trades (asset_id)",
    "CREATE INDEX IF NOT EXISTS trades_by_instrument ON trades (instrument_key)",
    # L2: 거래 태그. 기존 DB에는 이 표만 새로 생기고 기존 거래는 태그 없음([])이 된다(거래 행은 그대로).
    """
    CREATE TABLE IF NOT EXISTS trade_tags (
        trade_seq INTEGER NOT NULL REFERENCES trades(seq) ON DELETE CASCADE,
        name_key TEXT NOT NULL,
        name TEXT NOT NULL,
        position INTEGER NOT NULL,
        PRIMARY KEY (trade_seq, name_key)
    ) WITHOUT ROWID
    """,
    "CREATE INDEX IF NOT EXISTS trade_tags_by_key ON trade_tags (name_key, trade_seq)",
    # L7: 근거 캡처 목록. position 오름차순이고 첫 번째가 응답의 asset_id다.
    """
    CREATE TABLE IF NOT EXISTS trade_assets (
        trade_seq INTEGER NOT NULL REFERENCES trades(seq) ON DELETE CASCADE,
        asset_seq INTEGER NOT NULL REFERENCES assets(seq) ON DELETE CASCADE,
        position INTEGER NOT NULL,
        PRIMARY KEY (trade_seq, asset_seq)
    ) WITHOUT ROWID
    """,
    "CREATE INDEX IF NOT EXISTS trade_assets_by_asset ON trade_assets (asset_seq, trade_seq)",
    # L7: 사용자가 정한 "이 값으로 읽힌 행은 이 거래다". 자동 인식이 읽은 행이 여기 있는 값과 같으면
    # trade_id의 거래에 근거만 붙이고, 그 거래가 없으면(사용자가 지움) 다시 만들지 않는다.
    # 남기는 때: 사용자가 자동·근거 있는 거래를 지울 때(지운 값), 고칠 때(고치기 전 값), 합칠 때(합쳐 없어진 값).
    # trade_id는 외래 키가 아니다. 거래가 지워져도 남아야 "지운 거래"를 알아본다.
    """
    CREATE TABLE IF NOT EXISTS trade_aliases (
        seq INTEGER PRIMARY KEY,
        trade_id TEXT NOT NULL,
        date TEXT NOT NULL,
        instrument TEXT,
        instrument_key TEXT,
        side TEXT NOT NULL,
        quantity INTEGER,
        price INTEGER,
        amount INTEGER
    )
    """,
    "CREATE INDEX IF NOT EXISTS trade_aliases_by_day ON trade_aliases (date, side)",
    "CREATE INDEX IF NOT EXISTS trade_aliases_by_trade ON trade_aliases (trade_id)",
)
# L7에서 trades에 더한 열. 기존 DB에는 ALTER TABLE로 더한다(새 DB도 같은 길).
# conflict_with: 같은 날 같은 종목에 값이 다른, 사용자가 손댄 거래의 id. 그 거래가 지워지면 null.
# read_at: 이 거래의 지금 값을 읽은 캡처의 시각(UTC, _stamp 형식). 직접 입력한 거래는 null.
_COLUMNS = (
    ("conflict_with", "TEXT REFERENCES trades(id) ON DELETE SET NULL"),
    ("read_at", "TEXT"),
)
# edited: 사용자가 PATCH로 고친 거래(1). 응답에는 내보내지 않는다.
# 다시 인식할 때 "사용자가 고치지 않은 auto 거래만 바꾼다"는 계약 규칙에 쓴다.

FIELDS = (
    "asset_id", "date", "instrument", "side", "quantity", "price", "amount", "realized_pnl", "status", "note", "tags",
)
SIDES = ("buy", "sell")
STATUSES = ("needs_review", "confirmed")
SCOPES = ("all", "confirmed")
NUMBER_LIMIT = 10**13
NOTE_LIMIT = 1000
TAG_LIMIT = 10
TAG_LENGTH = 20
DEFAULT_LIMIT = 100
MAX_LIMIT = 500
RECENT_COUNT = 10
_MAX_OFFSET = 2**62
_ID_CHUNK = 500
# 쉼표·줄바꿈은 계약상 금지. 세미콜론은 CSV에서 태그를 잇는 글자라 왕복이 깨지지 않게 함께 막는다.
_TAG_FORBIDDEN = (",", ";", "\n", "\r")

# 정수 필드: (최솟값 또는 None, 표시 이름)
_NUMBERS = {"quantity": (1, "수량"), "price": (0, "단가"), "amount": (0, "금액"), "realized_pnl": (None, "실현손익")}

_NOT_FOUND = "거래를 찾을 수 없습니다."
_SEOUL = ZoneInfo("Asia/Seoul")
# 같은 거래의 기준(계약): 종목·날짜·매수/매도·수량·단가·금액이 모두 같다. 종목은 같은 종목 판정 열쇠로 비교한다.
SIGNATURE = ("instrument_key", "date", "side", "quantity", "price", "amount")
_SIGNATURE_WHERE = (
    "date = ? AND side = ? AND instrument_key IS ? AND quantity IS ? AND price IS ? AND amount IS ?"
)
# 응답에 키로 보여 줄 수 있는 읽기 전용 필드(알 수 없는 필드라도 이 이름이면 field로 알려 준다).
_READ_ONLY = ("id", "source", "created_at", "updated_at")


class FieldError(ApiError):
    """거래 검증 오류(422). 본문은 {"detail": 문장, "field": 필드 이름 또는 null}(계약 "거래와 대시보드 › 엔드포인트").

    ApiError의 하위 클래스라 ApiError를 잡는 곳(CSV 가져오기, 자동 인식)은 그대로 동작한다.
    """

    def __init__(self, detail: str, field: str | None) -> None:
        super().__init__(422, detail)
        self.field = field

# 응답에 쓰는 종목 표기: 사진 목록에 같은 종목이 있으면 그 표기, 없으면 거래에 저장한 표기.
DISPLAY_JOIN = "LEFT JOIN instruments i ON i.name_key = t.instrument_key"
_SELECT = f"SELECT t.*, COALESCE(i.name, t.instrument) AS display FROM trades t {DISPLAY_JOIN}"
_ORDER = "t.date DESC, t.created_at DESC, t.seq DESC"
ORDER_ASC = "t.date, t.created_at, t.seq"
# GET /api/trades의 order(계약 F22). 기본 desc이고, 대시보드 recent는 늘 최신순이다.
ORDERS = ("desc", "asc")


# ── 이름 ─────────────────────────────────────────────────────────────


def name_key(name: str) -> str:
    """같은 종목인지 가리는 키. 사진의 종목과 같은 함수를 쓴다(직접 구현하지 않는다)."""
    key = getattr(metadata, "name_key", None)
    if key is not None:
        return key(name)
    # metadata.name_key(공백 무시, B2)가 들어오기 전 규칙: 사진 쪽 instruments.name_key와 같은 식.
    return metadata.fold(normalize_name(name))


def tag_key(name: str) -> str:
    """같은 태그인지 가리는 키: 대소문자·공백 무시(계약). B2의 name_key가 들어오면 그 결과와 같다."""
    return "".join(name_key(name).split())


def _resolve_instrument(
    connection: sqlite3.Connection, name: str | None, exclude: str | None
) -> tuple[str | None, str | None]:
    """먼저 저장된 표기를 따른다: 사진의 종목 목록 → 다른 거래 → 입력한 표기 순."""
    if name is None:
        return None, None
    key = name_key(name)
    row = connection.execute("SELECT name FROM instruments WHERE name_key = ?", (key,)).fetchone()
    if row is None:
        row = connection.execute(
            "SELECT instrument AS name FROM trades WHERE instrument_key = ? AND id IS NOT ? ORDER BY seq LIMIT 1",
            (key, exclude),
        ).fetchone()
    return (row["name"] if row else name), key


def _store_tags(connection: sqlite3.Connection, seq: int, tags: list[str]) -> None:
    """태그를 통째로 바꾼다. 다른 거래에 같은 태그가 있으면 먼저 저장된 표기를 따른다."""
    connection.execute("DELETE FROM trade_tags WHERE trade_seq = ?", (seq,))
    rows = []
    for position, name in enumerate(tags):
        key = tag_key(name)
        existing = connection.execute(
            "SELECT name FROM trade_tags WHERE name_key = ? ORDER BY trade_seq LIMIT 1", (key,)
        ).fetchone()
        rows.append((seq, key, existing["name"] if existing else name, position))
    connection.executemany(
        "INSERT INTO trade_tags (trade_seq, name_key, name, position) VALUES (?, ?, ?, ?)", rows
    )


def _rekey(connection: sqlite3.Connection) -> None:
    """같은 종목·태그 판정 규칙이 바뀌어도(B2: 공백 무시) 키를 다시 만들고 표기를 하나로 맞춘다."""
    first: dict[str, str] = {}
    for row in connection.execute(
        "SELECT seq, instrument, instrument_key FROM trades WHERE instrument IS NOT NULL ORDER BY seq"
    ).fetchall():
        key = name_key(row["instrument"])
        name = first.setdefault(key, row["instrument"])
        if key != row["instrument_key"] or name != row["instrument"]:
            connection.execute(
                "UPDATE trades SET instrument = ?, instrument_key = ? WHERE seq = ?", (name, key, row["seq"])
            )

    tag_first: dict[str, str] = {}
    seen: set[tuple[int, str]] = set()
    rebuilt: list[tuple[int, str, str, int]] = []
    changed = False
    for row in connection.execute(
        "SELECT trade_seq, name_key, name, position FROM trade_tags ORDER BY trade_seq, position"
    ).fetchall():
        key = tag_key(row["name"])
        if (row["trade_seq"], key) in seen:
            changed = True  # 새 규칙에서 한 거래 안의 두 태그가 같아졌다. 앞의 것만 남긴다.
            continue
        seen.add((row["trade_seq"], key))
        name = tag_first.setdefault(key, row["name"])
        changed |= key != row["name_key"] or name != row["name"]
        rebuilt.append((row["trade_seq"], key, name, row["position"]))
    if changed:
        connection.execute("DELETE FROM trade_tags")
        connection.executemany(
            "INSERT INTO trade_tags (trade_seq, name_key, name, position) VALUES (?, ?, ?, ?)", rebuilt
        )

    for row in connection.execute(
        "SELECT seq, instrument, instrument_key FROM trade_aliases WHERE instrument IS NOT NULL"
    ).fetchall():
        key = name_key(row["instrument"])
        if key != row["instrument_key"]:
            connection.execute("UPDATE trade_aliases SET instrument_key = ? WHERE seq = ?", (key, row["seq"]))


def _add_columns(connection: sqlite3.Connection) -> None:
    present = {row["name"] for row in connection.execute("PRAGMA table_info(trades)")}
    for name, declaration in _COLUMNS:
        if name not in present:
            connection.execute(f"ALTER TABLE trades ADD COLUMN {name} {declaration}")


def _move_evidence(connection: sqlite3.Connection) -> None:
    """L7 이전: 거래마다 근거 캡처 하나(trades.asset_id). 그것을 근거 목록의 첫 번째로 옮기고 열은 비운다.
    열을 비워 두어야 다음 시작 때 다시 옮기지 않는다(사용자가 근거를 뺀 거래에 되살리지 않는다)."""
    connection.execute(
        "INSERT OR IGNORE INTO trade_assets (trade_seq, asset_seq, position) "
        "SELECT t.seq, a.seq, 0 FROM trades t JOIN assets a ON a.id = t.asset_id"
    )
    connection.execute("UPDATE trades SET asset_id = NULL WHERE asset_id IS NOT NULL")


def _fill_read_at(connection: sqlite3.Connection) -> None:
    """L7 이전의 자동 거래: 값을 읽은 시각을 근거 캡처의 시각(없으면 거래를 만든 시각)으로 채운다."""
    for row in connection.execute(
        "SELECT t.seq, t.created_at, (SELECT ta.asset_seq FROM trade_assets ta WHERE ta.trade_seq = t.seq "
        "ORDER BY ta.position, ta.asset_seq LIMIT 1) AS asset_seq "
        "FROM trades t WHERE t.source = 'auto' AND t.read_at IS NULL"
    ).fetchall():
        moment = capture_time(connection, row["asset_seq"]) if row["asset_seq"] is not None else None
        connection.execute(
            "UPDATE trades SET read_at = ? WHERE seq = ?", (moment or _parse_stamp(row["created_at"]), row["seq"])
        )


def initialize(database: Database) -> None:
    """원장 표를 만든다(없는 표만). Runtime.ensure_ready가 사진 스키마를 만든 뒤 부른다."""
    with database.write() as connection:
        for statement in _SCHEMA:
            connection.execute(statement)
        _add_columns(connection)
        _move_evidence(connection)
        _fill_read_at(connection)
        _rekey(connection)
        from . import ledger_dividends  # 이 모듈을 불러 쓰는 모듈이라 여기서 불러온다.

        ledger_dividends.initialize(connection)


# ── 검증 ─────────────────────────────────────────────────────────────


def _parse_number(value: Any, field: str) -> int | None:
    if value is None:
        return None
    low, label = _NUMBERS[field]
    # JSON true/false는 파이썬에서 int의 하위형이라 따로 막는다. 1.0 같은 실수도 받지 않는다.
    if isinstance(value, bool) or not isinstance(value, int):
        raise invalid(f"{label}은(는) 정수로 입력해 주세요. 값이 없으면 null로 보냅니다.")
    if low is not None and value < low:
        raise invalid(f"{label}은(는) {low} 이상이어야 합니다.")
    if abs(value) >= NUMBER_LIMIT:
        raise invalid(f"{label}은(는) 10조 미만이어야 합니다.")
    return value


def _parse_instrument(value: Any) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str) or not is_storable(value):
        raise invalid("종목은 문자열이나 null이어야 합니다.")
    name = normalize_name(value)
    if not name:
        return None
    if len(name) > metadata.MAX_NAME_LENGTH:
        raise invalid(f"종목 이름은 {metadata.MAX_NAME_LENGTH}자까지 입력할 수 있습니다.")
    return name


def _parse_tags(value: Any) -> list[str]:
    if not isinstance(value, list):
        raise invalid("태그는 문자열 배열이어야 합니다.")
    tags: dict[str, str] = {}
    for item in value:
        if not isinstance(item, str) or not is_storable(item):
            raise invalid("태그는 문자열이어야 합니다.")
        # 줄바꿈은 정규화가 공백으로 바꾸므로 그 전에 본다.
        if any(mark in item for mark in _TAG_FORBIDDEN):
            raise invalid("태그에는 쉼표·세미콜론·줄바꿈을 넣을 수 없습니다.")
        name = normalize_name(item)
        if not 1 <= len(name) <= TAG_LENGTH:
            raise invalid(f"태그는 1~{TAG_LENGTH}자로 입력해 주세요.")
        tags.setdefault(tag_key(name), name)
    if len(tags) > TAG_LIMIT:
        raise invalid(f"태그는 거래 하나에 {TAG_LIMIT}개까지 넣을 수 있습니다.")
    return list(tags.values())


def parse_field(field: str, value: Any) -> Any:
    """필드 하나를 검증해 저장할 값으로 바꾼다. CSV 가져오기도 이 함수를 쓴다. 틀리면 FieldError(field)."""
    try:
        return _parse_field(field, value)
    except FieldError:
        raise
    except ApiError as exc:
        raise FieldError(exc.detail, field) from None


def _parse_field(field: str, value: Any) -> Any:
    if field == "date":
        return parse_date(value, "거래 날짜")
    if field == "side":
        if value not in SIDES:
            raise invalid("매수·매도 구분은 buy 또는 sell이어야 합니다.")
        return value
    if field == "status":
        if value not in STATUSES:
            raise invalid("확인 상태 값이 올바르지 않습니다.")
        return value
    if field == "instrument":
        return _parse_instrument(value)
    if field == "tags":
        return _parse_tags(value)
    if field == "asset_id":
        if value is not None and not (isinstance(value, str) and is_storable(value)):
            raise invalid("근거 사진은 사진 id 문자열이나 null이어야 합니다.")
        return value
    if field == "note":
        if not isinstance(value, str) or not is_storable(value):
            raise invalid("메모는 문자열이어야 합니다.")
        if len(value) > NOTE_LIMIT:
            raise invalid(f"메모는 {NOTE_LIMIT}자까지 입력할 수 있습니다.")
        return value
    return _parse_number(value, field)


def parse_trade(payload: Any, partial: bool) -> dict[str, Any]:
    """POST(partial=False)·PATCH(partial=True) 본문을 검증한다. id·source·시각은 받지 않는다."""
    if not isinstance(payload, dict):
        raise FieldError("거래 내용은 JSON 객체로 보내 주세요.", None)
    unknown = [key for key in payload if key not in FIELDS]
    if unknown:
        # 읽기 전용 필드(source 등)는 이름을 알려 주고, 정말 모르는 이름은 되돌려 보내지 않는다.
        named = next((key for key in unknown if key in _READ_ONLY), None)
        raise FieldError("입력할 수 없거나 알 수 없는 항목이 들어 있습니다.", named)
    if not partial:
        if "date" not in payload:
            raise FieldError("거래 날짜를 입력해 주세요.", "date")
        if "side" not in payload:
            raise FieldError("매수·매도 구분을 입력해 주세요.", "side")
    return {field: parse_field(field, payload[field]) for field in FIELDS if field in payload}


def check_side_pnl(side: str, realized_pnl: int | None) -> None:
    if side == "buy" and realized_pnl is not None:
        raise FieldError("매수 거래에는 실현손익을 넣을 수 없습니다.", "realized_pnl")


def _check_asset(connection: sqlite3.Connection, asset_id: str | None) -> int | None:
    """근거 사진의 seq. asset_id가 None이면 None, 없는 사진이면 422."""
    if asset_id is None:
        return None
    row = connection.execute("SELECT seq FROM assets WHERE id = ?", (asset_id,)).fetchone()
    if row is None:
        raise FieldError("근거 사진을 찾을 수 없습니다.", "asset_id")
    return int(row["seq"])


@dataclass(frozen=True)
class TradeQuery:
    lower: str | None
    upper: str | None
    instrument_key: str | None
    no_instrument: bool
    no_amount: bool
    no_pnl: bool
    side: str | None
    status: str | None
    asset_id: str | None
    tag_key: str | None
    limit: int
    offset: int
    ascending: bool = False


def flag(params: Mapping[str, str], name: str) -> bool:
    value = _given(params, name)
    if value is None or value in {"0", "false"}:
        return False
    if value in {"1", "true"}:
        return True
    raise invalid(f"{name}는 1로 보내 주세요.")


def bounds(params: Mapping[str, str], with_day: bool) -> tuple[str | None, str | None]:
    """date와 from·to를 함께 보내면 둘을 모두 만족하는 범위로 좁힌다(사진 조회와 같다)."""
    day = _given(params, "date") if with_day else None
    low = [parse_date(v, "조회 날짜") for v in (day, _given(params, "from")) if v is not None]
    high = [parse_date(v, "조회 날짜") for v in (day, _given(params, "to")) if v is not None]
    return (max(low) if low else None), (min(high) if high else None)


def parse_scope(params: Mapping[str, str]) -> str:
    return _choice(params, "scope", SCOPES, "집계 범위") or "all"


def parse_trade_query(params: Mapping[str, str], paged: bool = True) -> TradeQuery:
    """GET /api/trades 쿼리. CSV 내보내기(paged=False)는 limit·offset 없이 전부 내보낸다."""
    lower, upper = bounds(params, with_day=True)
    instrument = _given(params, "instrument")
    tag = _given(params, "tag")
    return TradeQuery(
        lower=lower,
        upper=upper,
        instrument_key=(name_key(instrument) or None) if instrument is not None else None,
        no_instrument=flag(params, "no_instrument"),
        no_amount=flag(params, "no_amount"),
        no_pnl=flag(params, "no_pnl"),
        side=_choice(params, "side", SIDES, "매수·매도 구분"),
        status=_choice(params, "status", STATUSES, "확인 상태"),
        asset_id=_given(params, "asset_id"),
        tag_key=(tag_key(tag) or None) if tag is not None else None,
        limit=_integer(params, "limit", DEFAULT_LIMIT, 1, MAX_LIMIT, "limit") if paged else -1,
        offset=min(_integer(params, "offset", 0, 0, None, "offset"), _MAX_OFFSET) if paged else 0,
        ascending=paged and _choice(params, "order", ORDERS, "거래 순서(order)") == "asc",
    )


# ── 저장과 조회 ─────────────────────────────────────────────────────


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _stamp(moment: datetime) -> str:
    """시각 비교용 문자열(UTC, 마이크로초까지). 시간대 없는 시각은 한국 시각으로 본다."""
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=_SEOUL)
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def _parse_stamp(text: str | None) -> str | None:
    if not text:
        return None
    try:
        return _stamp(datetime.fromisoformat(text))
    except ValueError:
        return None


def capture_time(connection: sqlite3.Connection, asset_seq: int) -> str | None:
    """캡처의 시각: origin.captured_at(찍은 시각), 없으면 올린 시각(계약 "같은 거래를 두 번 세지 않기")."""
    row = connection.execute(
        "SELECT a.uploaded_at, o.captured_at FROM assets a LEFT JOIN asset_origins o ON o.asset_seq = a.seq "
        "WHERE a.seq = ?",
        (asset_seq,),
    ).fetchone()
    if row is None:
        return None
    return _parse_stamp(row["captured_at"]) or _parse_stamp(row["uploaded_at"])


def _trade_json(row: sqlite3.Row, tags: list[str], evidence: list[str]) -> dict[str, Any]:
    # ledger_stats가 이 모듈의 조회 도우미를 쓰므로 응답을 만들 때 가져온다.
    from .ledger_stats import _return_rate

    return {
        "id": row["id"],
        "asset_id": evidence[0] if evidence else None,
        "asset_ids": evidence,
        "date": row["date"],
        "instrument": row["display"],
        "side": row["side"],
        "quantity": row["quantity"],
        "price": row["price"],
        "amount": row["amount"],
        "realized_pnl": row["realized_pnl"],
        "return_rate": _return_rate([row]) if row["side"] == "sell" and row["realized_pnl"] is not None else None,
        "status": row["status"],
        "conflict_with": row["conflict_with"],
        "source": row["source"],
        "note": row["note"],
        "tags": tags,
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def hydrate(connection: sqlite3.Connection, rows: Sequence[sqlite3.Row]) -> list[dict[str, Any]]:
    """거래 행(_SELECT 결과)에 태그와 근거 캡처를 붙인다. 500건마다 쿼리 두 번."""
    tags: dict[int, list[str]] = {row["seq"]: [] for row in rows}
    evidence: dict[int, list[str]] = {row["seq"]: [] for row in rows}
    seqs = list(tags)
    for start in range(0, len(seqs), _ID_CHUNK):
        chunk = seqs[start : start + _ID_CHUNK]
        marks = ", ".join("?" * len(chunk))
        for seq, name in connection.execute(
            f"SELECT trade_seq, name FROM trade_tags WHERE trade_seq IN ({marks}) ORDER BY trade_seq, position",
            chunk,
        ):
            tags[seq].append(name)
        for seq, asset_id in connection.execute(
            f"SELECT ta.trade_seq, a.id FROM trade_assets ta JOIN assets a ON a.seq = ta.asset_seq "
            f"WHERE ta.trade_seq IN ({marks}) ORDER BY ta.trade_seq, ta.position, ta.asset_seq",
            chunk,
        ):
            evidence[seq].append(asset_id)
    return [_trade_json(row, tags[row["seq"]], evidence[row["seq"]]) for row in rows]


def get_trade(connection: sqlite3.Connection, trade_id: str) -> dict[str, Any] | None:
    rows = connection.execute(f"{_SELECT} WHERE t.id = ?", (trade_id,)).fetchall()
    return hydrate(connection, rows)[0] if rows else None


def _insert(
    connection: sqlite3.Connection,
    values: dict[str, Any],
    source: str,
    read_at: str | None = None,
    conflict_with: str | None = None,
) -> tuple[str, int]:
    """검증을 마친 값으로 거래를 만들고 (id, seq)를 돌려준다. values의 asset_id는 근거의 첫 번째가 된다."""
    record = {field: values.get(field) for field in FIELDS if field not in ("tags", "asset_id")}
    record["status"] = values.get("status") or ("confirmed" if source == "manual" else "needs_review")
    record["note"] = values.get("note") or ""
    check_side_pnl(record["side"], record["realized_pnl"])
    asset_seq = _check_asset(connection, values.get("asset_id"))
    record["instrument"], record["instrument_key"] = _resolve_instrument(connection, record["instrument"], None)
    now = _now()
    record.update(
        id=str(uuid.uuid4()), source=source, created_at=now, updated_at=now, read_at=read_at,
        conflict_with=conflict_with,
    )
    cursor = connection.execute(
        "INSERT INTO trades (id, date, instrument, instrument_key, side, quantity, price, amount, "
        "realized_pnl, status, source, note, created_at, updated_at, read_at, conflict_with) VALUES (:id, :date, "
        ":instrument, :instrument_key, :side, :quantity, :price, :amount, :realized_pnl, :status, :source, :note, "
        ":created_at, :updated_at, :read_at, :conflict_with)",
        record,
    )
    seq = int(cursor.lastrowid)
    if values.get("tags"):
        _store_tags(connection, seq, values["tags"])
    if asset_seq is not None:
        add_evidence(connection, seq, asset_seq)
    return record["id"], seq


def insert_trade(
    connection: sqlite3.Connection, values: dict[str, Any], source: str = "manual", fetch: bool = True
) -> dict[str, Any] | None:
    """검증을 마친 값으로 거래를 만든다. 직접 만든 거래는 기본 confirmed, 자동 인식은 needs_review."""
    trade_id, _ = _insert(connection, values, source)
    return get_trade(connection, trade_id) if fetch else None


def _signature(row: Mapping[str, Any]) -> tuple[Any, ...]:
    return tuple(row[field] for field in SIGNATURE)


def _has_evidence(connection: sqlite3.Connection, seq: int) -> bool:
    return connection.execute("SELECT 1 FROM trade_assets WHERE trade_seq = ? LIMIT 1", (seq,)).fetchone() is not None


def _from_capture(connection: sqlite3.Connection, row: sqlite3.Row) -> bool:
    """캡처와 이어진 거래인가(자동 인식이 만들었거나 근거 캡처가 있다). 이런 거래를 지우거나 고친 값만 기억한다."""
    return row["source"] == "auto" or _has_evidence(connection, row["seq"])


def remember(connection: sqlite3.Connection, trade_id: str, row: Mapping[str, Any]) -> None:
    """row의 값(SIGNATURE 열과 instrument)으로 읽힌 행은 trade_id의 거래라고 기억한다. 같은 값의 예전 기억은 바꾼다."""
    signature = _signature(row)
    connection.execute(f"DELETE FROM trade_aliases WHERE {_SIGNATURE_WHERE}", _where_values(signature))
    connection.execute(
        "INSERT INTO trade_aliases (trade_id, date, instrument, instrument_key, side, quantity, price, amount) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        (trade_id, row["date"], row["instrument"], row["instrument_key"], row["side"], row["quantity"],
         row["price"], row["amount"]),
    )


def _where_values(signature: Sequence[Any]) -> list[Any]:
    """SIGNATURE 순서의 값을 _SIGNATURE_WHERE 순서로."""
    key, day, side, quantity, price, amount = signature
    return [day, side, key, quantity, price, amount]


def update_trade(
    connection: sqlite3.Connection, trade_id: str, changes: dict[str, Any], mark_edited: bool = True
) -> dict[str, Any] | None:
    """검증을 마친 변경을 적용한다. 사용자 수정(PATCH)은 edited를 1로 남긴다.

    asset_id: 사진 id면 그 캡처를 근거의 첫 번째로(없던 근거면 더한다, 다른 근거는 그대로). null이면 근거를 모두 뺀다.
    사용자가 캡처와 이어진 거래의 값(SIGNATURE)을 바꾸면 고치기 전 값을 기억한다(같은 화면이 또 들어와도
    고친 거래에 근거만 붙도록)."""
    row = connection.execute("SELECT * FROM trades WHERE id = ?", (trade_id,)).fetchone()
    if row is None:
        return None
    if not changes:
        return get_trade(connection, trade_id)
    # 고친 뒤의 모습으로 검사한다. sell→buy로 바꾸면서 실현손익을 남기면 422(조용히 지우지 않는다).
    check_side_pnl(changes.get("side", row["side"]), changes.get("realized_pnl", row["realized_pnl"]))
    columns = {field: value for field, value in changes.items() if field not in ("tags", "asset_id")}
    first_asset = _check_asset(connection, changes["asset_id"]) if "asset_id" in changes else None
    if "instrument" in columns:
        columns["instrument"], columns["instrument_key"] = _resolve_instrument(
            connection, columns["instrument"], trade_id
        )
    if mark_edited and _from_capture(connection, row):
        after = {**dict(row), **columns}
        if _signature(after) != _signature(row):
            remember(connection, trade_id, row)
    if "tags" in changes:
        _store_tags(connection, row["seq"], changes["tags"])
    if "asset_id" in changes:
        if first_asset is None:
            connection.execute("DELETE FROM trade_assets WHERE trade_seq = ?", (row["seq"],))
        else:
            add_evidence(connection, row["seq"], first_asset, first=True)
    if mark_edited:
        columns["edited"] = 1
    columns["updated_at"] = _now()
    # 열 이름은 FIELDS와 위 고정 이름에서만 온다.
    assignments = ", ".join(f"{column} = ?" for column in columns)
    connection.execute(f"UPDATE trades SET {assignments} WHERE id = ?", [*columns.values(), trade_id])
    return get_trade(connection, trade_id)


# ── 근거 캡처 ───────────────────────────────────────────────────────


def add_evidence(
    connection: sqlite3.Connection, trade_seq: int, asset_seq: int, first: bool = False, position: int | None = None
) -> None:
    """근거에 캡처를 더한다(이미 있으면 그대로). first면 맨 앞으로 옮기고, position을 주면 그 자리에 둔다
    (다시 인식할 때 뗐다가 다시 붙이는 캡처가 원래 차례를 지키게, 계약: asset_ids 순서는 다시 인식해도 그대로)."""
    if position is not None:
        connection.execute(
            "INSERT INTO trade_assets (trade_seq, asset_seq, position) VALUES (?, ?, ?) "
            "ON CONFLICT (trade_seq, asset_seq) DO NOTHING",
            (trade_seq, asset_seq, position),
        )
        return
    if first:
        connection.execute(
            "INSERT INTO trade_assets (trade_seq, asset_seq, position) VALUES (?, ?, "
            "(SELECT COALESCE(MIN(position) - 1, 0) FROM trade_assets WHERE trade_seq = ?)) "
            "ON CONFLICT (trade_seq, asset_seq) DO UPDATE SET position = excluded.position",
            (trade_seq, asset_seq, trade_seq),
        )
        return
    connection.execute(
        "INSERT INTO trade_assets (trade_seq, asset_seq, position) VALUES (?, ?, "
        "(SELECT COALESCE(MAX(position) + 1, 0) FROM trade_assets WHERE trade_seq = ?)) "
        "ON CONFLICT (trade_seq, asset_seq) DO NOTHING",
        (trade_seq, asset_seq, trade_seq),
    )


def remove_evidence(connection: sqlite3.Connection, trade_seq: int, asset_seq: int) -> tuple[int | None, bool]:
    """근거에서 캡처 하나를 뺀다. (그 캡처가 있던 자리 또는 None, 근거가 남았는가)."""
    row = connection.execute(
        "DELETE FROM trade_assets WHERE trade_seq = ? AND asset_seq = ? RETURNING position", (trade_seq, asset_seq)
    ).fetchone()
    return (row["position"] if row else None), _has_evidence(connection, trade_seq)


def evidenced_by(connection: sqlite3.Connection, asset_seq: int) -> set[int]:
    """이 캡처가 근거인 거래들의 seq."""
    return {row[0] for row in connection.execute("SELECT trade_seq FROM trade_assets WHERE asset_seq = ?", (asset_seq,))}


# ── 자동 인식(Backend)용 공개 함수: trades 표를 직접 읽거나 쓰지 않게 한다 ──

_STATE = "SELECT seq, id, source, status, edited, read_at, conflict_with FROM trades"


def trade_state(connection: sqlite3.Connection, trade_id: str) -> sqlite3.Row | None:
    """판정에 쓰는 거래 상태: seq, id, source, status, edited, read_at, conflict_with. 없으면 None."""
    return connection.execute(f"{_STATE} WHERE id = ?", (trade_id,)).fetchone()


def untouched(state: Mapping[str, Any] | None) -> bool:
    """사용자가 손대지 않은 자동 거래인가(자동으로 만들었고, 확인 전이고, 고치거나 합치거나 둘 다 두기를 하지 않았다)."""
    return (
        state is not None
        and state["source"] == "auto"
        and state["status"] == "needs_review"
        and not state["edited"]
    )


def signature_of(values: Mapping[str, Any]) -> tuple[Any, ...]:
    """parse_trade를 거친 값의 SIGNATURE(종목은 같은 종목 판정 열쇠로)."""
    instrument = values.get("instrument")
    key = name_key(instrument) if instrument is not None else None
    return (key or None, values["date"], values["side"], values.get("quantity"), values.get("price"),
            values.get("amount"))


def find_exact(connection: sqlite3.Connection, signature: Sequence[Any]) -> list[sqlite3.Row]:
    """SIGNATURE가 모두 같은 거래(만든 순서)."""
    return connection.execute(
        f"{_STATE} WHERE {_SIGNATURE_WHERE} ORDER BY seq", _where_values(signature)
    ).fetchall()


def find_same_day(connection: sqlite3.Connection, signature: Sequence[Any]) -> list[sqlite3.Row]:
    """종목·날짜·매수/매도가 같은 거래(만든 순서). 종목이 없으면 찾지 않는다."""
    key, day, side = signature[0], signature[1], signature[2]
    if key is None:
        return []
    return connection.execute(
        f"{_STATE} WHERE date = ? AND side = ? AND instrument_key = ? ORDER BY seq", (day, side, key)
    ).fetchall()


def find_alias(connection: sqlite3.Connection, signature: Sequence[Any]) -> str | None:
    """사용자가 정한 같은 값의 거래 id(지운 거래일 수 있다). 없으면 None."""
    row = connection.execute(
        f"SELECT trade_id FROM trade_aliases WHERE {_SIGNATURE_WHERE} ORDER BY seq DESC LIMIT 1",
        _where_values(signature),
    ).fetchone()
    return row["trade_id"] if row else None


def insert_auto_trade(
    connection: sqlite3.Connection, values: dict[str, Any], read_at: str | None, conflict_with: str | None
) -> sqlite3.Row:
    """자동 인식이 읽은 행으로 needs_review 거래를 만든다. values의 asset_id가 근거가 된다."""
    trade_id, _ = _insert(connection, values, "auto", read_at=read_at, conflict_with=conflict_with)
    state = trade_state(connection, trade_id)
    assert state is not None
    return state


def refresh_auto_trade(connection: sqlite3.Connection, trade_id: str, changes: dict[str, Any]) -> dict[str, Any] | None:
    """다시 인식한 값으로 자동 거래를 바꾼다. edited 표시는 남기지 않는다.

    changes는 parse_trade(payload, partial=True)를 거친 값이다(검증 규칙은 POST·PATCH와 같다).
    사용자가 손대지 않은 자동 거래(source auto, status needs_review, edited 아님)만 바꾸고 Trade를 돌려준다.
    거래가 없거나 사용자가 정한 거래면 아무것도 하지 않고 None.
    """
    if not untouched(trade_state(connection, trade_id)):
        return None
    if "status" in changes or "asset_id" in changes:
        raise FieldError("다시 인식한 값으로는 확인 상태나 근거를 바꿀 수 없습니다.", None)
    return update_trade(connection, trade_id, changes, mark_edited=False)


def set_reading(connection: sqlite3.Connection, trade_id: str, read_at: str | None, conflict_with: str | None) -> None:
    """자동 거래의 값을 읽은 시각과 값이 다른 같은 날 거래를 적는다."""
    connection.execute(
        "UPDATE trades SET read_at = ?, conflict_with = ? WHERE id = ?", (read_at, conflict_with, trade_id)
    )


def note_reading(connection: sqlite3.Connection, trade_seq: int, read_at: str | None) -> None:
    """같은 값을 더 나중 캡처에서 또 읽었으면 읽은 시각만 늦춘다."""
    if read_at is not None:
        connection.execute(
            "UPDATE trades SET read_at = ? WHERE seq = ? AND (read_at IS NULL OR read_at < ?)",
            (read_at, trade_seq, read_at),
        )


def discard_auto_trade(connection: sqlite3.Connection, trade_id: str) -> None:
    """새 인식 결과에 없는 손대지 않은 자동 거래를 지운다. 사용자가 지운 것이 아니므로 값을 기억하지 않는다."""
    connection.execute("DELETE FROM trade_aliases WHERE trade_id = ?", (trade_id,))
    connection.execute("DELETE FROM trades WHERE id = ?", (trade_id,))


def delete_trade(connection: sqlite3.Connection, trade_id: str) -> bool:
    """사용자가 거래를 지운다. 캡처와 이어진 거래면 그 값을 "지운 거래"로 기억한다(다른 캡처가 또 읽어도 되살리지 않는다)."""
    row = connection.execute("SELECT * FROM trades WHERE id = ?", (trade_id,)).fetchone()
    if row is None:
        return False
    if _from_capture(connection, row):
        remember(connection, trade_id, row)
    connection.execute("DELETE FROM trades WHERE seq = ?", (row["seq"],))
    return True


# ── 값이 다른 같은 날 거래: 합치기 / 둘 다 두기 ─────────────────────


def merge_trades(connection: sqlite3.Connection, trade_id: str, payload: Any) -> dict[str, Any] | None:
    """trade_id의 근거를 into에 합치고 trade_id를 지운다. 남는 거래(into)를 돌려준다. trade_id가 없으면 None.

    사용자가 정한 것이므로 into는 손댄 거래가 된다(다시 인식이 값을 바꾸지 않는다). 없어지는 거래의 값과
    그 거래를 가리키던 캡처 행·기억은 into를 가리키게 한다(같은 화면이 또 들어와도 into에 근거만 붙는다)."""
    if not isinstance(payload, dict) or set(payload) != {"into"}:
        raise FieldError("합쳐서 남길 거래를 into로 보내 주세요.", "into")
    into = payload["into"]
    if not isinstance(into, str) or not is_storable(into):
        raise FieldError("into는 거래 id 문자열이어야 합니다.", "into")
    source = connection.execute("SELECT * FROM trades WHERE id = ?", (trade_id,)).fetchone()
    if source is None:
        return None
    if into == trade_id:
        raise FieldError("같은 거래끼리는 합칠 수 없습니다.", "into")
    target = connection.execute("SELECT seq FROM trades WHERE id = ?", (into,)).fetchone()
    if target is None:
        raise ApiError(404, "합쳐서 남길 거래를 찾을 수 없습니다.")  # 계약: 없는 into는 404
    for row in connection.execute(
        "SELECT asset_seq FROM trade_assets WHERE trade_seq = ? ORDER BY position, asset_seq", (source["seq"],)
    ).fetchall():
        add_evidence(connection, target["seq"], row["asset_seq"])
    if _table_exists(connection, "analysis_trades"):
        connection.execute("UPDATE analysis_trades SET trade_id = ? WHERE trade_id = ?", (into, trade_id))
    connection.execute("UPDATE trade_aliases SET trade_id = ? WHERE trade_id = ?", (into, trade_id))
    remember(connection, into, source)
    connection.execute(
        "UPDATE trades SET conflict_with = CASE WHEN id = ? THEN NULL ELSE ? END WHERE conflict_with = ?",
        (into, into, trade_id),
    )
    connection.execute("DELETE FROM trades WHERE seq = ?", (source["seq"],))
    connection.execute("UPDATE trades SET edited = 1, updated_at = ? WHERE seq = ?", (_now(), target["seq"]))
    return get_trade(connection, into)


def keep_both(connection: sqlite3.Connection, trade_id: str) -> dict[str, Any] | None:
    """둘 다 맞는 거래: conflict_with를 null로. 사용자가 정한 것이므로 손댄 거래가 된다. 없으면 None."""
    row = connection.execute("SELECT seq, conflict_with FROM trades WHERE id = ?", (trade_id,)).fetchone()
    if row is None:
        return None
    if row["conflict_with"] is not None:
        connection.execute(
            "UPDATE trades SET conflict_with = NULL, edited = 1, updated_at = ? WHERE seq = ?", (_now(), row["seq"])
        )
    return get_trade(connection, trade_id)


def confirm_trades(connection: sqlite3.Connection, payload: Any) -> int:
    """{ids:[...]} 또는 {asset_id} 하나. 확인 전(needs_review)이던 거래를 confirmed로 바꾸고 바뀐 수를 돌려준다."""
    if not isinstance(payload, dict) or set(payload) not in ({"ids"}, {"asset_id"}):
        raise invalid("확인할 거래를 ids 배열이나 asset_id 하나로 보내 주세요.")
    now = _now()
    sql = "UPDATE trades SET status = 'confirmed', updated_at = ? WHERE status = 'needs_review' AND "
    if "asset_id" in payload:
        asset_id = payload["asset_id"]
        if not isinstance(asset_id, str) or not is_storable(asset_id):
            raise invalid("asset_id는 사진 id 문자열이어야 합니다.")
        return connection.execute(sql + f"seq IN ({_EVIDENCED_BY})", (now, asset_id)).rowcount
    ids = payload["ids"]
    if not isinstance(ids, list) or not all(isinstance(item, str) and is_storable(item) for item in ids):
        raise invalid("ids는 거래 id 문자열의 배열이어야 합니다.")
    unique = list(dict.fromkeys(ids))
    updated = 0
    for start in range(0, len(unique), _ID_CHUNK):
        chunk = unique[start : start + _ID_CHUNK]
        marks = ", ".join("?" * len(chunk))
        updated += connection.execute(sql + f"id IN ({marks})", (now, *chunk)).rowcount
    return updated


# 근거에 그 캡처(id)가 든 거래의 seq
_EVIDENCED_BY = "SELECT ta.trade_seq FROM trade_assets ta JOIN assets a ON a.seq = ta.asset_seq WHERE a.id = ?"


def date_range(lower: str | None, upper: str | None) -> tuple[list[str], list[Any]]:
    where: list[str] = []
    values: list[Any] = []
    if lower is not None:
        where.append("t.date >= ?")
        values.append(lower)
    if upper is not None:
        where.append("t.date <= ?")
        values.append(upper)
    return where, values


def scope_filter(scope: str) -> str:
    return "t.status = 'confirmed'" if scope == "confirmed" else "1"


def _trade_filter(query: TradeQuery) -> tuple[str, list[Any]]:
    where, values = date_range(query.lower, query.upper)
    if query.instrument_key is not None:
        where.append("t.instrument_key = ?")
        values.append(query.instrument_key)
    if query.no_instrument:
        where.append("t.instrument IS NULL")
    if query.no_amount:
        where.append("t.amount IS NULL")
    if query.no_pnl:
        where.append("t.side = 'sell' AND t.realized_pnl IS NULL")
    for column in ("side", "status"):
        value = getattr(query, column)
        if value is not None:
            where.append(f"t.{column} = ?")
            values.append(value)
    if query.asset_id is not None:
        where.append(f"t.seq IN ({_EVIDENCED_BY})")
        values.append(query.asset_id)
    if query.tag_key is not None:
        where.append("EXISTS (SELECT 1 FROM trade_tags g WHERE g.trade_seq = t.seq AND g.name_key = ?)")
        values.append(query.tag_key)
    return (f" WHERE {' AND '.join(where)}" if where else ""), values


def search_trades(connection: sqlite3.Connection, query: TradeQuery) -> tuple[list[dict[str, Any]], int]:
    condition, values = _trade_filter(query)
    total = connection.execute(f"SELECT COUNT(*) FROM trades t{condition}", values).fetchone()[0]
    rows = connection.execute(
        f"{_SELECT}{condition} ORDER BY {ORDER_ASC if query.ascending else _ORDER} LIMIT ? OFFSET ?",
        [*values, query.limit, query.offset],
    ).fetchall()
    return hydrate(connection, rows), int(total)


def all_trades_ascending(connection: sqlite3.Connection, query: TradeQuery) -> list[dict[str, Any]]:
    """CSV 내보내기용: 필터에 맞는 거래 전부, 날짜 오름차순·만든 시각 오름차순."""
    condition, values = _trade_filter(query)
    rows = connection.execute(f"{_SELECT}{condition} ORDER BY {ORDER_ASC}", values).fetchall()
    return hydrate(connection, rows)


def list_trade_tags(connection: sqlite3.Connection) -> list[dict[str, Any]]:
    """거래 태그: 쓴 거래 수 내림차순, 그다음 이름. (trade_seq, name_key)가 기본 키라 행 수가 곧 거래 수다."""
    rows = connection.execute(
        "SELECT MIN(name) AS name, COUNT(*) AS trades FROM trade_tags GROUP BY name_key ORDER BY trades DESC, name"
    )
    return [{"name": row["name"], "trades": row["trades"]} for row in rows]


def overall_dates(connection: sqlite3.Connection) -> tuple[str | None, str | None]:
    row = connection.execute("SELECT MIN(date), MAX(date) FROM trades").fetchone()
    return row[0], row[1]


# ── 대시보드 ─────────────────────────────────────────────────────────

# 매수 금액·매도 금액·실현손익. CASE에 걸리지 않거나 값이 null인 행은 SUM에서 빠진다.
_SUMS = (
    "SUM(CASE WHEN t.side = 'buy' THEN t.amount END) AS buy_amount, "
    "SUM(CASE WHEN t.side = 'sell' THEN t.amount END) AS sell_amount, "
    "SUM(CASE WHEN t.side = 'sell' THEN t.realized_pnl END) AS realized_pnl"
)
_SUM_KEYS = ("buy_amount", "sell_amount", "realized_pnl")


def _table_exists(connection: sqlite3.Connection, name: str) -> bool:
    return connection.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", (name,)).fetchone() is not None


def _asset_summary(connection: sqlite3.Connection) -> dict[str, int]:
    stats = library.stats(connection)
    pending = 0
    # 자동 인식 상태 표는 B2에서 생긴다. 없으면 인식 대기 사진도 없다.
    if _table_exists(connection, "asset_analysis"):
        pending = connection.execute(
            "SELECT COUNT(*) FROM asset_analysis WHERE state IN ('pending', 'running')"
        ).fetchone()[0]
    return {
        "total": stats["assets"],
        "undated": stats["undated"],
        "needs_review": stats["needs_review"],
        "analysis_pending": int(pending),
    }


def instrument_totals(
    connection: sqlite3.Connection, lower: str | None, upper: str | None, scope: str
) -> list[sqlite3.Row]:
    """기간·범위 안 종목별 합계(대시보드 by_instrument와 종목 지도가 함께 쓴다). key는 같은 종목 판정 열쇠
    (종목 없는 거래는 key가 NULL인 한 줄로, 맨 뒤). 정렬: 최근 날짜 내림차순, 그다음 이름."""
    where, values = date_range(lower, upper)
    picked = f" WHERE {' AND '.join([*where, scope_filter(scope)])}"
    return connection.execute(
        "SELECT t.instrument_key AS key, COALESCE(MIN(i.name), MIN(t.instrument)) AS name, COUNT(*) AS trades, "
        "SUM(CASE WHEN t.side = 'buy' THEN t.quantity END) AS buy_quantity, "
        "SUM(CASE WHEN t.side = 'buy' THEN t.amount END) AS buy_amount, "
        "SUM(CASE WHEN t.side = 'sell' THEN t.quantity END) AS sell_quantity, "
        "SUM(CASE WHEN t.side = 'sell' THEN t.amount END) AS sell_amount, "
        "SUM(CASE WHEN t.side = 'sell' THEN t.realized_pnl END) AS realized_pnl, "
        "MIN(t.date) AS first_date, MAX(t.date) AS last_date "
        f"FROM trades t {DISPLAY_JOIN}{picked} "
        "GROUP BY t.instrument_key ORDER BY t.instrument_key IS NULL, last_date DESC, name",
        values,
    ).fetchall()


def dashboard(connection: sqlite3.Connection, params: Mapping[str, str]) -> dict[str, Any]:
    lower, upper = bounds(params, with_day=False)
    scope = parse_scope(params)

    where, values = date_range(lower, upper)
    in_range = f" WHERE {' AND '.join(where)}" if where else ""
    in_scope = scope_filter(scope)
    picked = f" WHERE {' AND '.join([*where, in_scope])}"

    # 요약: 기간 안 거래를 한 번 훑는다. unconfirmed만 scope와 무관하다.
    s = in_scope
    totals_row = connection.execute(
        "SELECT "
        f"COUNT(CASE WHEN {s} THEN 1 END) AS trades, "
        f"COUNT(CASE WHEN {s} AND t.side = 'buy' THEN 1 END) AS buy_count, "
        f"COUNT(CASE WHEN {s} AND t.side = 'sell' THEN 1 END) AS sell_count, "
        f"COUNT(DISTINCT CASE WHEN {s} THEN t.instrument_key END) AS instruments, "
        f"SUM(CASE WHEN {s} AND t.side = 'buy' THEN t.amount END) AS buy_amount, "
        f"SUM(CASE WHEN {s} AND t.side = 'sell' THEN t.amount END) AS sell_amount, "
        f"SUM(CASE WHEN {s} AND t.side = 'sell' THEN t.realized_pnl END) AS realized_pnl, "
        "COUNT(CASE WHEN t.status = 'needs_review' THEN 1 END) AS unconfirmed, "
        "COUNT(CASE WHEN t.conflict_with IS NOT NULL THEN 1 END) AS conflicts, "
        f"COUNT(CASE WHEN {s} AND t.amount IS NULL THEN 1 END) AS missing_amount, "
        f"COUNT(CASE WHEN {s} AND t.side = 'sell' AND t.realized_pnl IS NULL THEN 1 END) AS missing_pnl "
        f"FROM trades t{in_range}",
        values,
    ).fetchone()
    totals = {
        key: totals_row[key]
        for key in (
            "trades", "buy_count", "sell_count", "instruments", "buy_amount", "sell_amount",
            "realized_pnl", "unconfirmed", "conflicts", "missing_amount", "missing_pnl",
        )
    }
    from . import ledger_dividends

    totals.update(ledger_dividends.dashboard_totals(connection, lower, upper))
    first_date, last_date = overall_dates(connection)

    from .ledger_stats import _return_rate, instrument_return_rates

    # 날짜·월 수익률도 통계와 같은 청산 매도 계산을 쓴다. 묶음마다 다시 조회하지 않는다.
    closed_groups: dict[str, dict[str, list[sqlite3.Row]]] = {"date": {}, "month": {}}
    for row in connection.execute(
        f"SELECT t.date, t.amount, t.realized_pnl FROM trades t{picked} "
        "AND t.side = 'sell' AND t.realized_pnl IS NOT NULL",
        values,
    ):
        for label, bucket in (("date", row["date"]), ("month", row["date"][:7])):
            closed_groups[label].setdefault(bucket, []).append(row)

    def grouped(column: str, label: str) -> list[dict[str, Any]]:
        rows = connection.execute(
            f"SELECT {column} AS bucket, COUNT(*) AS trades, "
            "COUNT(CASE WHEN t.side = 'buy' THEN 1 END) AS buy_count, "
            "COUNT(CASE WHEN t.side = 'sell' THEN 1 END) AS sell_count, "
            f"{_SUMS} FROM trades t{picked} "
            "GROUP BY bucket ORDER BY bucket",
            values,
        ).fetchall()
        return [
            {
                label: row["bucket"], "trades": row["trades"],
                **{k: row[k] for k in _SUM_KEYS},
                "buy_count": row["buy_count"], "sell_count": row["sell_count"],
                "return_rate": _return_rate(closed_groups[label].get(row["bucket"], [])),
            }
            for row in rows
        ]

    instrument_rows = instrument_totals(connection, lower, upper, scope)

    rates = instrument_return_rates(connection, lower, upper, scope)
    by_instrument = [
        {
            "return_rate": rates.get(row["key"]),
            **{
                key: row[key]
                for key in (
                    "name", "trades", "buy_quantity", "buy_amount", "sell_quantity", "sell_amount",
                    "realized_pnl", "last_date", "first_date",
                )
            },
        }
        for row in instrument_rows
    ]

    recent = connection.execute(
        f"{_SELECT}{picked} ORDER BY {_ORDER} LIMIT ?", [*values, RECENT_COUNT]
    ).fetchall()

    return {
        "range": {"from": lower, "to": upper, "first_date": first_date, "last_date": last_date},
        "totals": totals,
        "by_month": grouped("substr(t.date, 1, 7)", "month"),
        "by_date": grouped("t.date", "date"),
        "by_instrument": by_instrument,
        "recent": hydrate(connection, recent),
        "assets": _asset_summary(connection),
    }


# ── 경로 ─────────────────────────────────────────────────────────────


async def _read_json(request: Request) -> Any:
    body = await request.body()
    try:
        return json.loads(body)
    except (ValueError, RecursionError):
        raise invalid("요청 본문이 올바른 JSON이 아닙니다.") from None


async def _trade_body(request: Request) -> Any:
    """거래 POST·PATCH 본문. JSON이 아니면 이것도 거래 검증 오류(field: null)로 답한다."""
    try:
        return await _read_json(request)
    except ApiError as exc:
        raise FieldError(exc.detail, None) from None


async def _field_error(request: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, FieldError)
    return JSONResponse({"detail": exc.detail, "field": exc.field}, status_code=exc.status_code)


def register(app: FastAPI, runtime: Runtime) -> None:
    """거래·대시보드·통계·보유·CSV·달력 경로. 인증·Origin·본문 크기는 GuardMiddleware가 검사한다."""
    from . import ledger_calendar, ledger_dividends, ledger_io, ledger_map, ledger_stats  # 이 모듈을 불러 쓰는 모듈들이라 여기서 불러온다.

    # FieldError는 ApiError보다 구체적인 형이라 이 처리기가 먼저 잡는다. 다른 경로의 오류 형태는 그대로다.
    app.add_exception_handler(FieldError, _field_error)
    ledger_dividends.register(app, runtime)

    @app.get("/api/calendar/months")
    def calendar_months(request: Request) -> JSONResponse:
        with runtime.database.read() as connection:
            return JSONResponse(ledger_calendar.calendar_months(connection, request.query_params))

    @app.get("/api/calendar/overview")
    def calendar_overview(request: Request) -> JSONResponse:
        with runtime.database.read() as connection:
            return JSONResponse(ledger_calendar.calendar_overview(connection, request.query_params))

    @app.get("/api/trades")
    def list_trades(request: Request) -> JSONResponse:
        query = parse_trade_query(request.query_params)
        with runtime.database.read() as connection:
            items, total = search_trades(connection, query)
        return JSONResponse({"items": items, "total": total})

    @app.post("/api/trades")
    async def create_trade(request: Request) -> JSONResponse:
        values = parse_trade(await _trade_body(request), partial=False)

        def apply() -> dict[str, Any] | None:
            with runtime.database.write() as connection:
                return insert_trade(connection, values)

        return JSONResponse(await run_in_threadpool(apply))

    @app.post("/api/trades/confirm")
    async def confirm(request: Request) -> JSONResponse:
        payload = await _read_json(request)

        def apply() -> int:
            with runtime.database.write() as connection:
                return confirm_trades(connection, payload)

        return JSONResponse({"updated": await run_in_threadpool(apply)})

    @app.get(TAGS_PATH)
    def trade_tags() -> JSONResponse:
        with runtime.database.read() as connection:
            return JSONResponse({"items": list_trade_tags(connection)})

    @app.get(STATS_PATH)
    def trade_stats(request: Request) -> JSONResponse:
        with runtime.database.read() as connection:
            return JSONResponse(ledger_stats.stats(connection, request.query_params))

    @app.patch("/api/trades/{trade_id}")
    async def patch_trade(trade_id: str, request: Request) -> JSONResponse:
        changes = parse_trade(await _trade_body(request), partial=True)

        def apply() -> dict[str, Any] | None:
            with runtime.database.write() as connection:
                return update_trade(connection, trade_id, changes)

        trade = await run_in_threadpool(apply)
        if trade is None:
            raise ApiError(404, _NOT_FOUND)
        return JSONResponse(trade)

    @app.post("/api/trades/{trade_id}/merge")
    async def merge_trade(trade_id: str, request: Request) -> JSONResponse:
        payload = await _trade_body(request)

        def apply() -> dict[str, Any] | None:
            with runtime.database.write() as connection:
                return merge_trades(connection, trade_id, payload)

        trade = await run_in_threadpool(apply)
        if trade is None:
            raise ApiError(404, _NOT_FOUND)
        return JSONResponse(trade)

    @app.post("/api/trades/{trade_id}/keep-both")
    def keep_both_trades(trade_id: str) -> JSONResponse:
        with runtime.database.write() as connection:
            trade = keep_both(connection, trade_id)
        if trade is None:
            raise ApiError(404, _NOT_FOUND)
        return JSONResponse(trade)

    @app.delete("/api/trades/{trade_id}")
    def remove_trade(trade_id: str) -> JSONResponse:
        with runtime.database.write() as connection:
            removed = delete_trade(connection, trade_id)
        if not removed:
            raise ApiError(404, _NOT_FOUND)
        return JSONResponse({"ok": True})

    @app.get("/api/dashboard")
    def get_dashboard(request: Request) -> JSONResponse:
        with runtime.database.read() as connection:
            return JSONResponse(dashboard(connection, request.query_params))

    @app.get("/api/instruments/map")
    def instruments_map(request: Request) -> JSONResponse:
        with runtime.database.read() as connection:
            return JSONResponse(ledger_map.instrument_map(connection, request.query_params))

    @app.get("/api/holdings")
    def get_holdings(request: Request) -> JSONResponse:
        with runtime.database.read() as connection:
            return JSONResponse(ledger_stats.holdings(connection, request.query_params))

    @app.get("/api/export/trades.csv")
    def export_trades(request: Request) -> Response:
        query = parse_trade_query(request.query_params, paged=False)
        with runtime.database.read() as connection:
            content = ledger_io.export_csv(all_trades_ascending(connection, query))
        return Response(
            content.encode("utf-8"),
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="{ledger_io.export_filename()}"'},
        )

    @app.post("/api/import/trades")
    async def import_trades(request: Request) -> JSONResponse:
        dry_run = flag(request.query_params, "dry_run")
        try:
            form = await request.form(max_files=1, max_fields=4, max_part_size=64 * 1024)
        except StarletteHTTPException as exc:
            reason = str(exc.detail)
            if "Too many" in reason or "exceeded" in reason:
                raise ApiError(413, "한 번에 보낸 파일이나 항목이 너무 많거나 큽니다.") from None
            raise invalid("가져오기 요청 형식이 올바르지 않습니다.") from None
        try:
            upload = form.get("file")
            if not isinstance(upload, UploadFile):
                raise invalid("file 항목에 CSV 파일을 넣어 주세요.")
            data = await upload.read(ledger_io.IMPORT_MAX_BYTES + 1)
        finally:
            await form.close()
        rows = ledger_io.read_csv(data)  # 크기·인코딩·머리글·행 수 검사. 행 내용 오류는 결과의 errors로 간다.

        def apply() -> dict[str, Any]:
            with runtime.database.write() as connection:
                return ledger_io.import_rows(connection, rows, dry_run)

        return JSONResponse(await run_in_threadpool(apply))
