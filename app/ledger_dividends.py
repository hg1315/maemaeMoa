"""배당금·이자 기록(계약 F24·F33·F34). 거래와 따로 저장하고 실현손익·매수·매도 합계에 섞지 않는다.

- 저장하는 값은 사용자가 적은 값뿐이다. 주당 배당금·수익률은 저장하지도 응답에 넣지도 않는다.
- 종목 이름의 정규화와 같은 종목 판정은 거래(app/ledger.py)와 같은 함수·같은 목록을 쓴다.
  표시 이름: 사진의 종목 목록 → 거래 → 다른 배당금 → 입력한 표기 순으로 먼저 저장된 표기를 따른다.
- 검증 오류(422) 본문은 거래와 같이 {"detail", "field"}(ledger.FieldError).
"""

from __future__ import annotations

import sqlite3
import uuid
from collections.abc import Mapping
from typing import TYPE_CHECKING, Any

from fastapi import FastAPI, Request
from starlette.concurrency import run_in_threadpool
from starlette.responses import JSONResponse

from . import ledger
from .errors import ApiError
from .metadata import _choice, _given, _integer, parse_date

if TYPE_CHECKING:
    from .runtime import Runtime

# 기존 DB에는 이 표만 새로 생긴다(다른 표·자료는 그대로).
SCHEMA = (
    """
    CREATE TABLE IF NOT EXISTS dividends (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        date TEXT NOT NULL,
        instrument TEXT NOT NULL,
        instrument_key TEXT NOT NULL,
        quantity INTEGER,
        amount INTEGER NOT NULL,
        kind TEXT NOT NULL DEFAULT 'dividend',
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )
    """,
    "CREATE INDEX IF NOT EXISTS dividends_by_date ON dividends (date, created_at, seq)",
    "CREATE INDEX IF NOT EXISTS dividends_by_instrument ON dividends (instrument_key)",
)

FIELDS = ("date", "instrument", "quantity", "amount", "note", "kind")
# F34: 배당금과 이자(CMA 등). 이자에는 수량이 없다.
KINDS = ("dividend", "interest")
_READ_ONLY = ("id", "created_at", "updated_at")
_REQUIRED = {"date": "받은 날을 입력해 주세요.", "instrument": "종목을 입력해 주세요.", "amount": "받은 금액을 입력해 주세요."}
NOT_FOUND = "배당금 기록을 찾을 수 없습니다."
_KIND_INVALID = "기록 종류(kind)는 dividend 또는 interest여야 합니다."
_INTEREST_QUANTITY = "이자 기록에는 수량을 적을 수 없습니다."

_SELECT = (
    "SELECT d.*, COALESCE(i.name, d.instrument) AS display FROM dividends d "
    "LEFT JOIN instruments i ON i.name_key = d.instrument_key"
)
_ORDER_DESC = "d.date DESC, d.created_at DESC, d.seq DESC"
_ORDER_ASC = "d.date, d.created_at, d.seq"


def initialize(connection: sqlite3.Connection) -> None:
    for statement in SCHEMA:
        connection.execute(statement)
    # F34 전에 만든 표에는 kind 열을 더한다(기존 기록은 모두 배당금).
    columns = {row["name"] for row in connection.execute("PRAGMA table_info(dividends)").fetchall()}
    if "kind" not in columns:
        connection.execute("ALTER TABLE dividends ADD COLUMN kind TEXT NOT NULL DEFAULT 'dividend'")
    # 같은 종목 판정 규칙이 바뀌면 열쇠만 다시 만든다(거래의 _rekey와 같다).
    for row in connection.execute("SELECT seq, instrument, instrument_key FROM dividends").fetchall():
        key = ledger.name_key(row["instrument"])
        if key != row["instrument_key"]:
            connection.execute("UPDATE dividends SET instrument_key = ? WHERE seq = ?", (key, row["seq"]))


# ── 검증 ─────────────────────────────────────────────────────────────


def _parse(field: str, value: Any) -> Any:
    if field == "kind":
        if value not in KINDS:
            raise ledger.FieldError(_KIND_INVALID, field)
        return value
    if value is None and field in _REQUIRED:
        raise ledger.FieldError(_REQUIRED[field], field)
    if field == "date":
        try:
            return parse_date(value, "받은 날")
        except ApiError as exc:
            raise ledger.FieldError(exc.detail, field) from None
    parsed = ledger.parse_field(field, value)  # 수량(1 이상)·금액(0 이상)·상한·메모·종목 정규화는 거래와 같다.
    if field == "instrument" and parsed is None:
        raise ledger.FieldError(_REQUIRED[field], field)
    return parsed


def parse_dividend(payload: Any, partial: bool) -> dict[str, Any]:
    """POST(partial=False)·PATCH(partial=True) 본문. id·시각과 모르는 필드는 422."""
    if not isinstance(payload, dict):
        raise ledger.FieldError("배당금 내용은 JSON 객체로 보내 주세요.", None)
    unknown = [key for key in payload if key not in FIELDS]
    if unknown:
        named = next((key for key in unknown if key in _READ_ONLY), None)
        raise ledger.FieldError("입력할 수 없거나 알 수 없는 항목이 들어 있습니다.", named)
    if not partial:
        for field, message in _REQUIRED.items():
            if field not in payload:
                raise ledger.FieldError(message, field)
    values = {field: _parse(field, payload[field]) for field in FIELDS if field in payload}
    if not partial:
        values.setdefault("kind", "dividend")
        if values["kind"] == "interest" and values.get("quantity") is not None:
            raise ledger.FieldError(_INTEREST_QUANTITY, "quantity")
    return values


# ── 저장과 조회 ─────────────────────────────────────────────────────


def _resolve(connection: sqlite3.Connection, name: str, exclude: str | None) -> tuple[str, str]:
    key = ledger.name_key(name)
    for sql in (
        "SELECT name FROM instruments WHERE name_key = ?",
        "SELECT instrument AS name FROM trades WHERE instrument_key = ? ORDER BY seq LIMIT 1",
    ):
        row = connection.execute(sql, (key,)).fetchone()
        if row is not None:
            return row["name"], key
    row = connection.execute(
        "SELECT instrument AS name FROM dividends WHERE instrument_key = ? AND id IS NOT ? ORDER BY seq LIMIT 1",
        (key, exclude),
    ).fetchone()
    return (row["name"] if row else name), key


def _json(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "date": row["date"],
        "instrument": row["display"],
        "quantity": row["quantity"],
        "amount": row["amount"],
        "kind": row["kind"],
        "note": row["note"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def get_dividend(connection: sqlite3.Connection, dividend_id: str) -> dict[str, Any] | None:
    row = connection.execute(f"{_SELECT} WHERE d.id = ?", (dividend_id,)).fetchone()
    return _json(row) if row else None


def insert_dividend(connection: sqlite3.Connection, values: dict[str, Any]) -> dict[str, Any]:
    instrument, key = _resolve(connection, values["instrument"], None)
    now = ledger._now()
    dividend_id = str(uuid.uuid4())
    connection.execute(
        "INSERT INTO dividends (id, date, instrument, instrument_key, quantity, amount, kind, note, created_at, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (dividend_id, values["date"], instrument, key, values.get("quantity"), values["amount"],
         values.get("kind", "dividend"), values.get("note") or "", now, now),
    )
    result = get_dividend(connection, dividend_id)
    assert result is not None
    return result


def update_dividend(connection: sqlite3.Connection, dividend_id: str, changes: dict[str, Any]) -> dict[str, Any] | None:
    current = connection.execute("SELECT kind, quantity FROM dividends WHERE id = ?", (dividend_id,)).fetchone()
    if current is None:
        return None
    if changes:
        columns = dict(changes)
        if columns.get("kind", current["kind"]) == "interest":
            if columns.get("quantity") is not None:
                raise ledger.FieldError(_INTEREST_QUANTITY, "quantity")
            if current["quantity"] is not None:
                columns["quantity"] = None
        if "instrument" in columns:
            columns["instrument"], columns["instrument_key"] = _resolve(connection, columns["instrument"], dividend_id)
        columns["updated_at"] = ledger._now()
        # 열 이름은 FIELDS와 위 고정 이름에서만 온다.
        assignments = ", ".join(f"{column} = ?" for column in columns)
        connection.execute(f"UPDATE dividends SET {assignments} WHERE id = ?", [*columns.values(), dividend_id])
    return get_dividend(connection, dividend_id)


def delete_dividend(connection: sqlite3.Connection, dividend_id: str) -> bool:
    return connection.execute("DELETE FROM dividends WHERE id = ?", (dividend_id,)).rowcount > 0


def _range_where(lower: str | None, upper: str | None, kind: str | None = None) -> tuple[list[str], list[Any]]:
    where: list[str] = []
    values: list[Any] = []
    if kind is not None:
        where.append("d.kind = ?")
        values.append(kind)
    if lower is not None:
        where.append("d.date >= ?")
        values.append(lower)
    if upper is not None:
        where.append("d.date <= ?")
        values.append(upper)
    return where, values


def _kind_param(params: Mapping[str, str]) -> str | None:
    """쿼리 kind=dividend|interest. 생략·빈 값은 둘 다, 모르는 값은 422."""
    return _choice(params, "kind", KINDS, "기록 종류(kind)")


def list_dividends(connection: sqlite3.Connection, params: Mapping[str, str]) -> dict[str, Any]:
    lower, upper = ledger.bounds(params, with_day=False)
    kind = _kind_param(params)
    instrument = _given(params, "instrument")
    key = (ledger.name_key(instrument) or None) if instrument is not None else None
    ascending = _choice(params, "order", ledger.ORDERS, "배당금 순서(order)") == "asc"
    limit = _integer(params, "limit", ledger.DEFAULT_LIMIT, 1, ledger.MAX_LIMIT, "limit")
    offset = min(_integer(params, "offset", 0, 0, None, "offset"), ledger._MAX_OFFSET)

    where, values = _range_where(lower, upper, kind)
    if key is not None:
        where.append("d.instrument_key = ?")
        values.append(key)
    condition = f" WHERE {' AND '.join(where)}" if where else ""
    summary = connection.execute(
        f"SELECT COUNT(*) AS total, SUM(d.amount) AS total_amount FROM dividends d{condition}", values
    ).fetchone()
    rows = connection.execute(
        f"{_SELECT}{condition} ORDER BY {_ORDER_ASC if ascending else _ORDER_DESC} LIMIT ? OFFSET ?",
        [*values, limit, offset],
    ).fetchall()
    return {"items": [_json(row) for row in rows], "total": summary["total"], "total_amount": summary["total_amount"]}


def summarize_dividends(connection: sqlite3.Connection, params: Mapping[str, str]) -> dict[str, Any]:
    """F33 배당금 요약. 기간 형식은 list_dividends와 같다(틀리면 422)."""
    lower, upper = ledger.bounds(params, with_day=False)
    where, values = _range_where(lower, upper, _kind_param(params))
    condition = f" WHERE {' AND '.join(where)}" if where else ""
    total = connection.execute(
        f"SELECT COUNT(*) AS count, SUM(d.amount) AS total_amount, "
        f"SUM(CASE WHEN d.kind = 'dividend' THEN d.amount END) AS dividend_amount, "
        f"SUM(CASE WHEN d.kind = 'interest' THEN d.amount END) AS interest_amount FROM dividends d{condition}",
        values,
    ).fetchone()
    # F34: 묶음은 (kind, 종목)이다. 같은 종목은 instrument_key로 묶고, 이름은 목록(GET /api/dividends)과 같은 표시 이름을 쓴다.
    instruments = connection.execute(
        f"SELECT (SELECT COALESCE(i.name, e.instrument) FROM dividends e "
        f"LEFT JOIN instruments i ON i.name_key = e.instrument_key "
        f"WHERE e.instrument_key = d.instrument_key ORDER BY e.seq LIMIT 1) AS instrument, "
        f"d.kind AS kind, SUM(d.amount) AS amount, COUNT(*) AS count FROM dividends d{condition} "
        f"GROUP BY d.kind, d.instrument_key",
        values,
    ).fetchall()
    by_instrument = sorted(
        (
            {"kind": row["kind"], "instrument": row["instrument"], "amount": row["amount"], "count": row["count"]}
            for row in instruments
        ),
        key=lambda item: (-item["amount"], item["instrument"], item["kind"]),
    )

    def periods(length: int, name: str) -> list[dict[str, Any]]:
        rows = connection.execute(
            f"SELECT substr(d.date, 1, {length}) AS period, SUM(d.amount) AS amount, COUNT(*) AS count, "
            f"SUM(CASE WHEN d.kind = 'dividend' THEN d.amount ELSE 0 END) AS dividend_amount, "
            f"SUM(CASE WHEN d.kind = 'interest' THEN d.amount ELSE 0 END) AS interest_amount "
            f"FROM dividends d{condition} GROUP BY period ORDER BY period",
            values,
        ).fetchall()
        return [
            {
                name: row["period"],
                "amount": row["amount"],
                "count": row["count"],
                "dividend_amount": row["dividend_amount"],
                "interest_amount": row["interest_amount"],
            }
            for row in rows
        ]

    return {
        "total_amount": total["total_amount"],
        "count": total["count"],
        "dividend_amount": total["dividend_amount"],
        "interest_amount": total["interest_amount"],
        "by_instrument": by_instrument,
        "by_month": periods(7, "month"),
        "by_year": periods(4, "year"),
    }


def dashboard_totals(connection: sqlite3.Connection, lower: str | None, upper: str | None) -> dict[str, Any]:
    """대시보드 totals의 dividends·dividend_amount(배당금만)와 interest·interest_amount(이자만, F34).
    합은 없으면 null. scope와 무관하다."""
    where, values = _range_where(lower, upper)
    condition = f" WHERE {' AND '.join(where)}" if where else ""
    row = connection.execute(
        f"SELECT COUNT(CASE WHEN d.kind = 'dividend' THEN 1 END) AS dividends, "
        f"SUM(CASE WHEN d.kind = 'dividend' THEN d.amount END) AS dividend_amount, "
        f"COUNT(CASE WHEN d.kind = 'interest' THEN 1 END) AS interest, "
        f"SUM(CASE WHEN d.kind = 'interest' THEN d.amount END) AS interest_amount FROM dividends d{condition}",
        values,
    ).fetchone()
    return {
        "dividends": row["dividends"],
        "dividend_amount": row["dividend_amount"],
        "interest": row["interest"],
        "interest_amount": row["interest_amount"],
    }


# ── 경로 ─────────────────────────────────────────────────────────────


def register(app: FastAPI, runtime: Runtime) -> None:
    """세션 인증 경로. 기기 토큰은 devices.TOKEN_ROUTES에 없으므로 열리지 않는다."""

    @app.get("/api/dividends")
    def get_dividends(request: Request) -> JSONResponse:
        with runtime.database.read() as connection:
            return JSONResponse(list_dividends(connection, request.query_params))

    # /api/dividends/{dividend_id} 경로보다 먼저 둔다.
    @app.get("/api/dividends/summary")
    def get_dividend_summary(request: Request) -> JSONResponse:
        with runtime.database.read() as connection:
            return JSONResponse(summarize_dividends(connection, request.query_params))

    @app.post("/api/dividends")
    async def create_dividend(request: Request) -> JSONResponse:
        values = parse_dividend(await ledger._trade_body(request), partial=False)

        def apply() -> dict[str, Any]:
            with runtime.database.write() as connection:
                return insert_dividend(connection, values)

        return JSONResponse(await run_in_threadpool(apply))

    @app.patch("/api/dividends/{dividend_id}")
    async def patch_dividend(dividend_id: str, request: Request) -> JSONResponse:
        changes = parse_dividend(await ledger._trade_body(request), partial=True)

        def apply() -> dict[str, Any] | None:
            with runtime.database.write() as connection:
                return update_dividend(connection, dividend_id, changes)

        dividend = await run_in_threadpool(apply)
        if dividend is None:
            raise ApiError(404, NOT_FOUND)
        return JSONResponse(dividend)

    @app.delete("/api/dividends/{dividend_id}")
    def remove_dividend(dividend_id: str) -> JSONResponse:
        with runtime.database.write() as connection:
            removed = delete_dividend(connection, dividend_id)
        if not removed:
            raise ApiError(404, NOT_FOUND)
        return JSONResponse({"ok": True})
