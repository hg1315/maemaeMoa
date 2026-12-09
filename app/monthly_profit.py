"""월별 투자수익(계약 0.23.0, 앱 제보 44). 증권 앱이 보여 주는 달마다의 투자수익을 한 건씩 적어 둔다.
실현손익·배당금·시장 일지 합계와 섞지 않는 참고 기록이다.

- 표는 database.SCHEMA(7판)가 만든다. 달(YYYY-MM)마다 한 건이고 PUT은 통째로 쓴다(없으면 만든다).
- 검증 오류(422) 본문은 거래와 같이 {"detail", "field"}(ledger.FieldError).
- suggest는 캡처의 글자 인식 결과에서 달과 금액을 읽어 볼 뿐 저장하지 않는다.
"""

from __future__ import annotations

import re
import sqlite3
from collections.abc import Mapping
from typing import TYPE_CHECKING, Any

from fastapi import FastAPI, Request
from starlette.concurrency import run_in_threadpool
from starlette.responses import JSONResponse

from . import ledger, library
from .errors import ApiError
from .market_journal import _DASHES, _is_number, _memo
from .metadata import _choice, _given

if TYPE_CHECKING:
    from .runtime import Runtime

FIELDS = ("amount", "memo", "asset_id")
NOT_FOUND = "월별 투자수익 기록을 찾을 수 없습니다."
_LIMIT = ledger.NUMBER_LIMIT
_MONTH = re.compile(r"^(\d{4})-(\d{2})$")


# ── 검증 ─────────────────────────────────────────────────────────────


def parse_month(value: Any, field: str = "month", label: str = "달") -> str:
    match = _MONTH.match(value) if isinstance(value, str) else None
    if match is None or not 1900 <= int(match.group(1)) or not 1 <= int(match.group(2)) <= 12:
        raise ledger.FieldError(f"{label}은(는) YYYY-MM 꼴로 보내 주세요.", field)
    return value


def parse_body(payload: Any) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise ledger.FieldError("월별 투자수익은 JSON 객체로 보내 주세요.", None)
    if any(key not in FIELDS for key in payload):
        raise ledger.FieldError("입력할 수 없거나 알 수 없는 항목이 들어 있습니다.", None)
    amount = payload.get("amount")
    if not _is_number(amount) or amount != int(amount):
        raise ledger.FieldError("투자수익을 원 단위 정수로 입력해 주세요.", "amount")
    amount = int(amount)
    if abs(amount) >= _LIMIT:
        raise ledger.FieldError("투자수익이 너무 큽니다.", "amount")
    asset_id = payload.get("asset_id")
    if asset_id is not None and (not isinstance(asset_id, str) or not asset_id):
        raise ledger.FieldError("캡처(asset_id)는 사진 id여야 합니다.", "asset_id")
    return {"amount": amount, "memo": _memo(payload.get("memo")), "asset_id": asset_id}


# ── 저장과 조회 ─────────────────────────────────────────────────────


def _json(row: sqlite3.Row) -> dict[str, Any]:
    asset_id = row["asset_id"]
    asset = (
        {"id": asset_id, "thumbnail_url": f"/api/assets/{asset_id}/thumbnail", "original_url": f"/api/assets/{asset_id}/original"}
        if asset_id
        else None
    )
    return {
        "month": row["month"],
        "amount": row["amount"],
        "memo": row["memo"],
        "asset": asset,
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def get_record(connection: sqlite3.Connection, month: str) -> dict[str, Any] | None:
    row = connection.execute("SELECT * FROM monthly_profit WHERE month = ?", (month,)).fetchone()
    return _json(row) if row is not None else None


def put_record(connection: sqlite3.Connection, month: str, values: dict[str, Any]) -> dict[str, Any]:
    asset_id = values["asset_id"]
    if asset_id is not None and asset_id not in library.assets_by_id(connection, [asset_id]):
        raise ledger.FieldError("붙인 캡처를 찾을 수 없습니다.", "asset_id")
    now = ledger._now()
    connection.execute(
        "INSERT INTO monthly_profit (month, amount, memo, asset_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) "
        "ON CONFLICT(month) DO UPDATE SET amount = excluded.amount, memo = excluded.memo, "
        "asset_id = excluded.asset_id, updated_at = excluded.updated_at",
        (month, values["amount"], values["memo"], asset_id, now, now),
    )
    record = get_record(connection, month)
    assert record is not None
    return record


def delete_record(connection: sqlite3.Connection, month: str) -> bool:
    return connection.execute("DELETE FROM monthly_profit WHERE month = ?", (month,)).rowcount > 0


def list_records(connection: sqlite3.Connection, params: Mapping[str, str]) -> dict[str, Any]:
    lower = _given(params, "from")
    upper = _given(params, "to")
    lower = parse_month(lower, "from", "시작 달(from)") if lower is not None else None
    upper = parse_month(upper, "to", "끝 달(to)") if upper is not None else None
    ascending = _choice(params, "order", ledger.ORDERS, "월별 투자수익 순서(order)") == "asc"
    where: list[str] = []
    values: list[Any] = []
    if lower is not None:
        where.append("month >= ?")
        values.append(lower)
    if upper is not None:
        where.append("month <= ?")
        values.append(upper)
    condition = f" WHERE {' AND '.join(where)}" if where else ""
    rows = connection.execute(
        f"SELECT * FROM monthly_profit{condition} ORDER BY month {'ASC' if ascending else 'DESC'}", values
    ).fetchall()
    items = [_json(row) for row in rows]
    years: list[dict[str, Any]] = []
    for item in items:
        year = int(item["month"][:4])
        if not years or years[-1]["year"] != year:
            years.append({"year": year, "amount": 0, "count": 0})
        years[-1]["amount"] += item["amount"]
        years[-1]["count"] += 1
    return {"items": items, "total": len(items), "years": years}


# ── 캡처에서 읽기(가능한 만큼) ──────────────────────────────────────

_YEAR_MONTH = re.compile(r"(?<!\d)(\d{4})\s*(?:[.\-/]|년)\s*(\d{1,2})(?!\d)(?!\s*[.\-/]\s*\d)\s*(?:월)?")


def read_month_screens(texts: list[str]) -> dict[str, Any]:
    """0.23.1: 같은 캡처를 여러 번 읽은 글자(첫 번째 읽기 먼저)에서 칸마다 처음 읽힌 값을 쓴다."""
    result: dict[str, Any] = {"month": None, "amount": None}
    for text in texts:
        found = read_month_screen(text)
        for key in result:
            if result[key] is None:
                result[key] = found[key]
    return result


def read_month_screen(raw: str) -> dict[str, Any]:
    """`2026.12`(달)과 큰 `-1,234원`(금액)을 읽는다. %는 읽지 않는다. 못 읽으면 None."""
    lines = [line.strip() for line in raw.translate(_DASHES).splitlines() if line.strip()]
    month = None
    for line in lines:
        for match in _YEAR_MONTH.finditer(line):
            year, number = int(match.group(1)), int(match.group(2))
            if 1900 <= year <= 9999 and 1 <= number <= 12:
                month = f"{year:04d}-{number:02d}"
                break
        if month:
            break
    return {"month": month, "amount": _month_amount(lines)}


# 수익 라벨: `투자수익`·`평가손익`·`투자손익`(띄어 써도 된다). `투자수익률`은 라벨이 아니다.
_PROFIT_LABEL = re.compile(r"(?:투자\s*수익|평가\s*손익|투자\s*손익)(?!\s*률)")
# 라벨과 금액 사이의 숫자 없는 기준 안내 줄(시간평잔 기준)은 건너뛴다.
_BASIS_NOTE = re.compile(r"^[^\d]*기준[^\d]*$")
# 0.23.1: 금액 숫자는 콤마 묶음, 점 묶음(묶음이 둘 이상일 때만: `1.045.989`. `12.345`는 소수와 헷갈려 아니다), 묶지 않은 숫자.
# 콤마와 점을 섞은 것(`1,234.567`)은 아니다.
_DIGITS = r"(\d{1,3}(?:,\d{3})+|\d{1,3}(?:\.\d{3}){2,}|\d+)"
_PERCENT_TAIL = r"(?:\s*\(\s*[+\-]?\s*\d+(?:\.\d+)?\s*%\s*\))?"
_STRICT_WON = re.compile(rf"([+\-]?)\s*{_DIGITS}\s*원{_PERCENT_TAIL}")
# 다음 줄 금액 앞의 인식 잡티: 기호 1~2개(붙어도 된다) 또는 한글 한 글자와 공백(`© -1,234원`, `_-1.234.567원`, `대 -1,234원`).
_NOISE = r"(?:(?:[^\w\s+\-]|_){1,2}\s*|[가-힣]\s+)?"
_LOOSE_WON = re.compile(rf"{_NOISE}([+\-]?)\s*{_DIGITS}\s*원{_PERCENT_TAIL}\s*(?:[^\w\s%()]|_){{0,2}}")
# `원`을 `24`·`74`·`!`·`H!`로 읽은 줄: 콤마 묶음이 바르게 끝난 뒤에 그 글자만 붙어 있을 때(`-1,234,56724`)만 받는다.
_GLITCH_WON = re.compile(rf"{_NOISE}([+\-]?)\s*(\d{{1,3}}(?:,\d{{3}})+)(?:24|74|!|H!)")


def _won(match: re.Match[str] | None) -> int | None:
    if match is None:
        return None
    value = int(re.sub(r"[,.]", "", match.group(2)))
    value = -value if match.group(1) == "-" else value
    return value if abs(value) < _LIMIT else None


def _next_line_won(line: str) -> int | None:
    """라벨 다음 줄의 금액. 줄 전체가 (잡티 +) 금액 하나여야 한다."""
    return _won(_LOOSE_WON.fullmatch(line) or _GLITCH_WON.fullmatch(line))


def _month_amount(lines: list[str]) -> int | None:
    """수익 라벨 줄에 숫자가 있으면 라벨 뒤 글이 원 금액 하나(뒤 `(±x%)` 허용)일 때만 그 금액.
    숫자가 없으면 다음 줄(기준 안내 줄은 건너뛴다)이 원 금액만 있을 때(뒤 `(±x%)` 허용) 그 금액.
    라벨이 없거나 두 줄 모두 금액이 없으면 None이다. 잔고(`총자산`·`평가금액`)를 잘못 채우기보다 비워 둔다."""
    marker = next((index for index, line in enumerate(lines) if _PROFIT_LABEL.search(line)), None)
    if marker is None:
        return None
    line = lines[marker]
    if any(char.isdigit() for char in line):
        # 숫자가 있는 라벨 줄은 라벨 뒤 글 전체가 잘 짜인 금액 하나여야 한다. 아니면 다음 줄로 넘어가지 않고 비운다.
        tail = line[_PROFIT_LABEL.search(line).end() :].strip().lstrip(":：").strip()
        return _won(_STRICT_WON.fullmatch(tail))
    following = next((line for line in lines[marker + 1 :] if not _BASIS_NOTE.match(line)), "")
    return _next_line_won(following)


def suggest_from_asset(connection: sqlite3.Connection, asset_id: str) -> dict[str, Any] | None:
    asset = library.get_asset(connection, asset_id)
    if asset is None:
        return None
    analysis = asset.get("analysis") or {}
    suggested = analysis.get("suggested") or {}
    # 0.23.1: 첫 번째 읽기 다음에 캡처용 읽기(capture_texts)를 차례로 본다.
    texts = [suggested.get("text") or asset.get("text") or "", *(suggested.get("capture_texts") or [])]
    result = read_month_screens(texts)
    result["state"] = analysis.get("state")
    return result


# ── 경로 ─────────────────────────────────────────────────────────────


def register(app: FastAPI, runtime: Runtime) -> None:
    """세션 인증 경로. 기기 토큰은 devices.TOKEN_ROUTES에 없으므로 열리지 않는다."""

    @app.get("/api/monthly-profit")
    def get_records(request: Request) -> JSONResponse:
        with runtime.database.read() as connection:
            return JSONResponse(list_records(connection, request.query_params))

    # /api/monthly-profit/{month}보다 먼저 둔다.
    @app.get("/api/monthly-profit/suggest")
    def get_suggestion(request: Request) -> JSONResponse:
        asset_id = _given(request.query_params, "asset_id")
        if not asset_id:
            raise ledger.FieldError("읽을 캡처(asset_id)를 알려 주세요.", "asset_id")
        with runtime.database.read() as connection:
            result = suggest_from_asset(connection, asset_id)
        if result is None:
            raise ApiError(404, "사진을 찾을 수 없습니다.")
        return JSONResponse(result)

    @app.get("/api/monthly-profit/{month}")
    def get_one(month: str) -> JSONResponse:
        month = parse_month(month)
        with runtime.database.read() as connection:
            record = get_record(connection, month)
        if record is None:
            raise ApiError(404, NOT_FOUND)
        return JSONResponse(record)

    @app.put("/api/monthly-profit/{month}")
    async def put_one(month: str, request: Request) -> JSONResponse:
        month = parse_month(month)
        values = parse_body(await ledger._trade_body(request))

        def apply() -> dict[str, Any]:
            with runtime.database.write() as connection:
                return put_record(connection, month, values)

        return JSONResponse(await run_in_threadpool(apply))

    @app.delete("/api/monthly-profit/{month}")
    def delete_one(month: str) -> JSONResponse:
        month = parse_month(month)
        with runtime.database.write() as connection:
            removed = delete_record(connection, month)
        if not removed:
            raise ApiError(404, NOT_FOUND)
        return JSONResponse({"ok": True})
