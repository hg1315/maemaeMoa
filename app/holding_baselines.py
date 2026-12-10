"""증권사 기준으로 맞추기(계약 0.24.0, 앱 제보 58): 종목별 보유 기준점.

증권사 앱이 보여 주는 수량과 평균 단가 또는 원가를 그날의 기준점으로 적어 둔다. 보유 추정(ledger_stats.positions)은
그날 거래까지 반영한 뒤 이 값으로 덮고 이후 거래를 이어 계산한다. 거래 행은 바꾸지 않는다.

- 표는 database.SCHEMA(9판)가 만든다. 원가 입력은 정수 합계를 보존하고, 기존 행은 평균 단가를 쓴다.
- 검증 오류(422) 본문은 거래와 같이 {"detail", "field"}(ledger.FieldError).
"""

from __future__ import annotations

import math
import sqlite3
from collections.abc import Mapping
from decimal import Decimal, InvalidOperation
from typing import TYPE_CHECKING, Any

from fastapi import FastAPI, Request
from starlette.concurrency import run_in_threadpool
from starlette.responses import JSONResponse

from . import ledger, metadata
from .errors import ApiError
from .ledger_stats import baseline_cost, round_won
from .metadata import _given, name_key, normalize_name

if TYPE_CHECKING:
    from .runtime import Runtime

PATH = "/api/holdings/baselines"
FIELDS = ("instrument", "date", "quantity", "avg_price", "cost")
NOT_FOUND = "보유 기준점을 찾을 수 없습니다."
_LIMIT = ledger.NUMBER_LIMIT


# ── 검증 ─────────────────────────────────────────────────────────────


def parse_instrument(value: Any) -> str:
    if not isinstance(value, str) or not metadata.is_storable(value):
        raise ledger.FieldError("종목 이름을 입력해 주세요.", "instrument")
    name = normalize_name(value)
    if not name or not name_key(name):
        raise ledger.FieldError("종목 이름을 입력해 주세요.", "instrument")
    if len(name) > metadata.MAX_NAME_LENGTH:
        raise ledger.FieldError(f"종목 이름은 {metadata.MAX_NAME_LENGTH}자까지 입력할 수 있습니다.", "instrument")
    return name


def parse_day(value: Any) -> str:
    try:
        return metadata.parse_date(value, "날짜")
    except ApiError as exc:
        raise ledger.FieldError(exc.detail, "date") from None


def _is_number(value: Any) -> bool:
    # 큰 정수를 float로 바꾸면 math.isfinite 자체가 OverflowError를 낸다.
    return not isinstance(value, bool) and (isinstance(value, int) or isinstance(value, float) and math.isfinite(value))


def parse_body(payload: Any) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise ledger.FieldError("보유 기준점은 JSON 객체로 보내 주세요.", None)
    if any(key not in FIELDS for key in payload):
        raise ledger.FieldError("입력할 수 없거나 알 수 없는 항목이 들어 있습니다.", None)
    instrument = parse_instrument(payload.get("instrument"))
    day = parse_day(payload.get("date"))
    quantity = payload.get("quantity")
    if not _is_number(quantity) or quantity != int(quantity) or quantity < 0:
        raise ledger.FieldError("보유 수량을 0 이상의 정수로 입력해 주세요.", "quantity")
    quantity = int(quantity)
    if quantity >= _LIMIT:
        raise ApiError(400, "보유 수량이 너무 큽니다.")
    if ("avg_price" in payload) == ("cost" in payload):
        raise ledger.FieldError("평균 단가 또는 원가 중 하나만 입력해 주세요.", None)
    if "cost" in payload:
        cost = payload["cost"]
        if not _is_number(cost) or cost < 0 or cost != int(cost):
            raise ledger.FieldError("원가를 0 이상의 정수로 입력해 주세요.", "cost")
        if cost >= _LIMIT:
            raise ApiError(400, "원가가 너무 큽니다.")
        if quantity > 0 and cost == 0:
            raise ledger.FieldError("보유 수량이 있으면 원가를 입력해 주세요.", "cost")
        if quantity == 0 and cost != 0:
            raise ledger.FieldError("보유 수량이 0이면 원가도 0으로 입력해 주세요.", "cost")
        return {"instrument": instrument, "date": day, "quantity": quantity,
                "avg_price": int(cost) / quantity if quantity else 0, "cost": int(cost)}
    avg_price = payload.get("avg_price")
    if not _is_number(avg_price) or avg_price < 0:
        raise ledger.FieldError("평균 단가를 0 이상의 숫자로 입력해 주세요.", "avg_price")
    try:
        exact = Decimal(repr(avg_price))
    except InvalidOperation:
        raise ledger.FieldError("평균 단가를 0 이상의 숫자로 입력해 주세요.", "avg_price") from None
    if exact >= _LIMIT or quantity * exact >= _LIMIT:
        raise ApiError(400, "평균 단가가 너무 큽니다.")
    if exact != exact.quantize(Decimal("0.01")):
        raise ledger.FieldError("평균 단가는 소수 둘째 자리까지 입력할 수 있습니다.", "avg_price")
    if quantity > 0 and exact == 0:
        raise ledger.FieldError("보유 수량이 있으면 평균 단가를 입력해 주세요.", "avg_price")
    value = int(exact) if exact == exact.to_integral_value() else float(exact)
    return {"instrument": instrument, "date": day, "quantity": quantity, "avg_price": value, "cost": None}


# ── 저장과 조회 ─────────────────────────────────────────────────────


def _number(value: Any) -> int | float:
    return int(value) if isinstance(value, float) and value.is_integer() else value


def _item(row: sqlite3.Row) -> dict[str, Any]:
    cost = baseline_cost(row)
    avg_price = float(cost / row["quantity"]) if row["cost"] is not None and row["quantity"] else row["avg_price"]
    return {
        "instrument": row["display"],
        "date": row["date"],
        "quantity": row["quantity"],
        "avg_price": _number(avg_price),
        "cost": round_won(cost),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


_SELECT = (
    "SELECT b.instrument_key, b.date, b.quantity, b.avg_price, b.cost, b.created_at, b.updated_at, "
    "COALESCE(i.name, b.instrument) AS display FROM holding_baselines b "
    "LEFT JOIN instruments i ON i.name_key = b.instrument_key"
)


def list_baselines(connection: sqlite3.Connection, params: Mapping[str, str]) -> dict[str, Any]:
    raw = _given(params, "instrument")
    if raw is not None:
        key = name_key(parse_instrument(raw))
        rows = connection.execute(f"{_SELECT} WHERE b.instrument_key = ? ORDER BY b.date", (key,)).fetchall()
    else:
        rows = connection.execute(f"{_SELECT} ORDER BY display, b.date").fetchall()
    return {"items": [_item(row) for row in rows]}


def get_baseline(connection: sqlite3.Connection, key: str, day: str) -> dict[str, Any] | None:
    row = connection.execute(f"{_SELECT} WHERE b.instrument_key = ? AND b.date = ?", (key, day)).fetchone()
    return _item(row) if row else None


def put_baseline(connection: sqlite3.Connection, values: dict[str, Any]) -> dict[str, Any]:
    display, key = ledger._resolve_instrument(connection, values["instrument"], None)
    now = ledger._now()
    connection.execute(
        "INSERT INTO holding_baselines (instrument_key, instrument, date, quantity, avg_price, cost, created_at, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(instrument_key, date) DO UPDATE SET "
        "instrument = excluded.instrument, quantity = excluded.quantity, avg_price = excluded.avg_price, "
        "cost = excluded.cost, "
        "updated_at = excluded.updated_at",
        (key, display, values["date"], values["quantity"], values["avg_price"], values["cost"], now, now),
    )
    item = get_baseline(connection, key, values["date"])
    assert item is not None
    return item


def delete_baseline(connection: sqlite3.Connection, instrument: str, day: str) -> bool:
    return (
        connection.execute(
            "DELETE FROM holding_baselines WHERE instrument_key = ? AND date = ?", (name_key(instrument), day)
        ).rowcount
        > 0
    )


# ── 경로 ─────────────────────────────────────────────────────────────


def register(app: FastAPI, runtime: Runtime) -> None:
    """세션 인증 경로. 기기 토큰은 devices.TOKEN_ROUTES에 없으므로 열리지 않는다."""

    @app.get(PATH)
    def get_baselines(request: Request) -> JSONResponse:
        with runtime.database.read() as connection:
            return JSONResponse(list_baselines(connection, request.query_params))

    @app.put(PATH)
    async def put_one(request: Request) -> JSONResponse:
        values = parse_body(await ledger._trade_body(request))

        def apply() -> dict[str, Any]:
            with runtime.database.write() as connection:
                return put_baseline(connection, values)

        return JSONResponse(await run_in_threadpool(apply))

    @app.delete(PATH)
    def delete_one(request: Request) -> JSONResponse:
        instrument = parse_instrument(_given(request.query_params, "instrument"))
        day = parse_day(_given(request.query_params, "date"))
        with runtime.database.write() as connection:
            removed = delete_baseline(connection, instrument, day)
        if not removed:
            raise ApiError(404, NOT_FOUND)
        return JSONResponse({"ok": True})
