"""시장 일지(계약 F39, 앱 제보 34). 날짜마다 코스피·코스닥 지수, 투자자별 순매수, 오늘·누적 수익(평가 기준, 직접 입력)과
메모·캡처를 적어 둔다. 실현손익·배당금 합계와는 섞지 않는 참고 기록이다.

- 표는 database.SCHEMA(6판)가 만든다. 캡처는 기존 사진(assets)이고 일지는 그 id만 잇는다.
- 검증 오류(422) 본문은 거래와 같이 {"detail", "field"}(ledger.FieldError).
- suggest는 캡처의 글자 인식 결과에서 값을 읽어 볼 뿐 저장하지 않는다(가능한 만큼, 사람이 확인한다).
"""

from __future__ import annotations

import math
import re
import sqlite3
from collections.abc import Mapping
from datetime import date, datetime
from typing import TYPE_CHECKING, Any
from zoneinfo import ZoneInfo

from fastapi import FastAPI, Request
from starlette.concurrency import run_in_threadpool
from starlette.responses import JSONResponse

from . import ledger, library
from .ocr import COLUMN_MARK, COLUMNS_HEADER, paired_markets_line, side_by_side
from .errors import ApiError
from .metadata import _choice, _given, _integer, parse_date

if TYPE_CHECKING:
    from .runtime import Runtime

MARKETS = ("kospi", "kosdaq")
INDEX_FIELDS = ("close", "change", "change_pct", "individual", "foreign", "institution")
INVESTORS = ("individual", "foreign", "institution")
FIELDS = ("kospi", "kosdaq", "today_profit", "total_profit", "memo", "asset_ids")
MAX_ASSETS = 10
MEMO_LIMIT = 1000
NOT_FOUND = "시장 일지를 찾을 수 없습니다."
EMPTY = "기록할 내용을 하나 이상 입력해 주세요."
_MARKET_NAME = {"kospi": "코스피", "kosdaq": "코스닥"}
_INDEX_LABEL = {
    "close": "종가",
    "change": "전일 대비",
    "change_pct": "등락률",
    "individual": "개인 순매수",
    "foreign": "외국인 순매수",
    "institution": "기관 순매수",
}
# (최솟값 초과 조건, 절댓값 상한). close는 0보다 커야 한다.
_INDEX_LIMIT = {"close": 10**6, "change": 10**6, "change_pct": 1000, "individual": 10**7, "foreign": 10**7, "institution": 10**7}
_PROFIT_LIMIT = ledger.NUMBER_LIMIT
_PROFIT_LABEL = {"today_profit": "오늘의 투자수익", "total_profit": "누적 수익"}

COLUMNS = tuple(f"{market}_{field}" for market in MARKETS for field in INDEX_FIELDS) + ("today_profit", "total_profit")


# ── 검증 ─────────────────────────────────────────────────────────────


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _index_value(market: str, field: str, value: Any) -> int | float | None:
    if value is None:
        return None
    name = f"{market}.{field}"
    label = f"{_MARKET_NAME[market]} {_INDEX_LABEL[field]}"
    limit = _INDEX_LIMIT[field]
    if field in INVESTORS:
        if not _is_number(value) or value != int(value):
            raise ledger.FieldError(f"{label}은(는) 억원 단위 정수로 입력해 주세요.", name)
        value = int(value)
        if abs(value) >= limit:
            raise ledger.FieldError(f"{label}이(가) 너무 큽니다.", name)
        return value
    if not _is_number(value):
        raise ledger.FieldError(f"{label}은(는) 숫자로 입력해 주세요.", name)
    value = round(float(value), 2)
    if field == "close" and value <= 0:
        raise ledger.FieldError(f"{label}은(는) 0보다 커야 합니다.", name)
    if abs(value) >= limit:
        raise ledger.FieldError(f"{label}이(가) 너무 큽니다.", name)
    return value


def _index(market: str, value: Any) -> dict[str, Any]:
    if value is None:
        return {field: None for field in INDEX_FIELDS}
    if not isinstance(value, dict):
        raise ledger.FieldError(f"{_MARKET_NAME[market]} 값은 JSON 객체로 보내 주세요.", market)
    unknown = [key for key in value if key not in INDEX_FIELDS]
    if unknown:
        raise ledger.FieldError("입력할 수 없거나 알 수 없는 항목이 들어 있습니다.", market)
    return {field: _index_value(market, field, value.get(field)) for field in INDEX_FIELDS}


def _profit(field: str, value: Any) -> int | None:
    if value is None:
        return None
    label = _PROFIT_LABEL[field]
    if not _is_number(value) or value != int(value):
        raise ledger.FieldError(f"{label}은(는) 원 단위 정수로 입력해 주세요.", field)
    value = int(value)
    if abs(value) >= _PROFIT_LIMIT:
        raise ledger.FieldError(f"{label}이(가) 너무 큽니다.", field)
    return value


def _memo(value: Any) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise ledger.FieldError("메모는 문자열이어야 합니다.", "memo")
    value = value.strip()
    if len(value) > MEMO_LIMIT:
        raise ledger.FieldError(f"메모는 {MEMO_LIMIT}자까지 입력할 수 있습니다.", "memo")
    return value or None


def _asset_ids(value: Any) -> list[str]:
    if value is None:
        return []
    if not isinstance(value, list) or not all(isinstance(item, str) and item for item in value):
        raise ledger.FieldError("캡처 목록(asset_ids)은 사진 id 배열이어야 합니다.", "asset_ids")
    unique = list(dict.fromkeys(value))
    if len(unique) > MAX_ASSETS:
        raise ledger.FieldError(f"캡처는 {MAX_ASSETS}장까지 붙일 수 있습니다.", "asset_ids")
    return unique


def parse_date_param(value: str) -> str:
    try:
        return parse_date(value, "날짜")
    except ApiError as exc:
        raise ledger.FieldError(exc.detail, "date") from None


def parse_entry(payload: Any) -> dict[str, Any]:
    """PUT 본문. 빠진 키는 비운다. 모르는 키·틀린 값·빈 일지는 422."""
    if not isinstance(payload, dict):
        raise ledger.FieldError("시장 일지 내용은 JSON 객체로 보내 주세요.", None)
    unknown = [key for key in payload if key not in FIELDS]
    if unknown:
        raise ledger.FieldError("입력할 수 없거나 알 수 없는 항목이 들어 있습니다.", None)
    values: dict[str, Any] = {}
    for market in MARKETS:
        for field, value in _index(market, payload.get(market)).items():
            values[f"{market}_{field}"] = value
    for field in _PROFIT_LABEL:
        values[field] = _profit(field, payload.get(field))
    values["memo"] = _memo(payload.get("memo"))
    values["asset_ids"] = _asset_ids(payload.get("asset_ids"))
    if all(values[column] is None for column in COLUMNS) and values["memo"] is None and not values["asset_ids"]:
        raise ledger.FieldError(EMPTY, None)
    return values


# ── 저장과 조회 ─────────────────────────────────────────────────────


def _json(row: sqlite3.Row, assets: list[dict[str, Any]]) -> dict[str, Any]:
    entry: dict[str, Any] = {"date": row["date"]}
    for market in MARKETS:
        entry[market] = {field: row[f"{market}_{field}"] for field in INDEX_FIELDS}
    entry["today_profit"] = row["today_profit"]
    entry["total_profit"] = row["total_profit"]
    entry["memo"] = row["memo"]
    entry["assets"] = [
        {"id": asset["id"], "thumbnail_url": asset["thumbnail_url"], "original_url": asset["original_url"]}
        for asset in assets
    ]
    entry["created_at"] = row["created_at"]
    entry["updated_at"] = row["updated_at"]
    return entry


def _assets_of(connection: sqlite3.Connection, dates: list[str]) -> dict[str, list[dict[str, Any]]]:
    grouped: dict[str, list[dict[str, Any]]] = {day: [] for day in dates}
    if not dates:
        return grouped
    marks = ", ".join("?" for _ in dates)
    for row in connection.execute(
        f"SELECT date, asset_id FROM market_journal_assets WHERE date IN ({marks}) ORDER BY date, position", dates
    ):
        asset_id = row["asset_id"]
        grouped[row["date"]].append(
            {
                "id": asset_id,
                "thumbnail_url": f"/api/assets/{asset_id}/thumbnail",
                "original_url": f"/api/assets/{asset_id}/original",
            }
        )
    return grouped


def get_entry(connection: sqlite3.Connection, day: str) -> dict[str, Any] | None:
    row = connection.execute("SELECT * FROM market_journal WHERE date = ?", (day,)).fetchone()
    if row is None:
        return None
    return _json(row, _assets_of(connection, [day])[day])


def put_entry(connection: sqlite3.Connection, day: str, values: dict[str, Any]) -> dict[str, Any]:
    asset_ids = values["asset_ids"]
    if asset_ids:
        known = library.assets_by_id(connection, asset_ids)
        missing = next((asset_id for asset_id in asset_ids if asset_id not in known), None)
        if missing is not None:
            raise ledger.FieldError("붙인 캡처 중 찾을 수 없는 사진이 있습니다.", "asset_ids")
    now = ledger._now()
    columns = [*COLUMNS, "memo"]
    data = [values[column] for column in columns]
    assignments = ", ".join(f"{column} = excluded.{column}" for column in columns)
    connection.execute(
        f"INSERT INTO market_journal (date, {', '.join(columns)}, created_at, updated_at) "
        f"VALUES (?, {', '.join('?' for _ in columns)}, ?, ?) "
        f"ON CONFLICT(date) DO UPDATE SET {assignments}, updated_at = excluded.updated_at",
        [day, *data, now, now],
    )
    connection.execute("DELETE FROM market_journal_assets WHERE date = ?", (day,))
    connection.executemany(
        "INSERT INTO market_journal_assets (date, asset_id, position) VALUES (?, ?, ?)",
        [(day, asset_id, position) for position, asset_id in enumerate(asset_ids)],
    )
    entry = get_entry(connection, day)
    assert entry is not None
    return entry


def delete_entry(connection: sqlite3.Connection, day: str) -> bool:
    return connection.execute("DELETE FROM market_journal WHERE date = ?", (day,)).rowcount > 0


def list_entries(connection: sqlite3.Connection, params: Mapping[str, str]) -> dict[str, Any]:
    lower, upper = ledger.bounds(params, with_day=False)
    ascending = _choice(params, "order", ledger.ORDERS, "시장 일지 순서(order)") == "asc"
    limit = _integer(params, "limit", ledger.DEFAULT_LIMIT, 1, ledger.MAX_LIMIT, "limit")
    offset = min(_integer(params, "offset", 0, 0, None, "offset"), ledger._MAX_OFFSET)
    where: list[str] = []
    values: list[Any] = []
    if lower is not None:
        where.append("date >= ?")
        values.append(lower)
    if upper is not None:
        where.append("date <= ?")
        values.append(upper)
    condition = f" WHERE {' AND '.join(where)}" if where else ""
    total = connection.execute(f"SELECT COUNT(*) FROM market_journal{condition}", values).fetchone()[0]
    rows = connection.execute(
        f"SELECT * FROM market_journal{condition} ORDER BY date {'ASC' if ascending else 'DESC'} LIMIT ? OFFSET ?",
        [*values, limit, offset],
    ).fetchall()
    assets = _assets_of(connection, [row["date"] for row in rows])
    return {"items": [_json(row, assets[row["date"]]) for row in rows], "total": total}


def list_years(connection: sqlite3.Connection) -> dict[str, Any]:
    """일지가 있는 해(0.23.8, 앱 제보 53). 잘못 적은 해(0026·2926 등)도 고칠 수 있게 그대로 넣는다. 오름차순 'YYYY'."""
    rows = connection.execute("SELECT DISTINCT substr(date, 1, 4) AS year FROM market_journal ORDER BY year").fetchall()
    return {"years": [row["year"] for row in rows if isinstance(row["year"], str) and row["year"].isdigit() and len(row["year"]) == 4]}


# ── 캡처에서 읽기(가능한 만큼) ──────────────────────────────────────

_DASHES = str.maketrans({"−": "-", "–": "-", "—": "-", "－": "-", "＋": "+", "△": "▲", "▽": "▼", "，": ","})
_NUMBER = re.compile(r"([+\-▲▼]?)\s*(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(%?)")
_INVESTOR = re.compile(r"(개인|외국인|기관)\s*[:：]?\s*([+\-▲▼]?)\s*(\d{1,3}(?:,\d{3})+|\d+)")
_INVESTOR_KEY = {"개인": "individual", "외국인": "foreign", "기관": "institution"}
# 0.23.2: 앞에 숫자·점·콤마가 붙은 금액(`+15.477,365원`의 477,365)은 금액이 아니다.
_AMOUNT = re.compile(r"(?<![\d.,])([+\-]?)\s*(\d{1,3}(?:,\d{3})+|\d+)\s*원")
# 라벨과 금액 사이에 끼는 인식 잡티 줄(숫자 없는 1~3글자: `o`, `@`, `oO`).
_NOISE_LINE = re.compile(r"^\D{1,3}$")
# 원 금액만 있는 줄. 뒤에 붙은 수익률 괄호(`+1,234원 (0.5%)`)는 허용한다. 글이 앞에 붙은 줄(`총 입금액 : 5,555원`)은 아니다.
_AMOUNT_ONLY = re.compile(r"^[+\-]?\s*(\d{1,3}(?:,\d{3})+|\d+)\s*원(\s*\(\s*[+\-]?\s*\d+(?:\.\d+)?\s*%\s*\))?$")
_MONTH_DAY = re.compile(r"(?:(\d{4})\s*년\s*)?(\d{1,2})\s*월\s*(\d{1,2})\s*일")
_SEOUL = ZoneInfo("Asia/Seoul")


def _market_of(line: str) -> str | None:
    lowered = line.lower()
    if "코스닥" in line or "kosdaq" in lowered:
        return "kosdaq"
    if "코스피" in line or "kospi" in lowered:
        return "kospi"
    return None


def _strip_market(line: str) -> str:
    return re.sub(r"(?i)코스피|코스닥|kospi|kosdaq", " ", line)


def _amount(text: str) -> int | None:
    match = _AMOUNT.search(text)
    if match is None:
        return None
    value = int(match.group(2).replace(",", ""))
    value = -value if match.group(1) == "-" else value
    return value if abs(value) < _PROFIT_LIMIT else None


def _line_amount(line: str, following: str, signed: bool = False, after: str = "") -> int | None:
    """줄의 원 금액. 없으면 다음 줄이 원 금액만 있는 줄일 때 그 금액(큰 잔고·입금액 줄을 잘못 읽지 않게).
    0.23.2(앱 제보 47): `signed`면 다음 줄 금액은 +/− 부호가 있을 때(또는 0)만 받는다. 앱의 오늘 손익은 늘
    부호를 붙이고, 펜 표시에 손익 글자가 가려지면 바로 아래의 부호 없는 큰 잔고가 다음 줄이 되기 때문이다.
    `signed`일 때 다음 줄이 숫자 없는 1~3글자 잡티(펜 동그라미 조각)면 그다음 줄(`after`)을 다음 줄로 본다."""
    if signed and _NOISE_LINE.match(following.strip()):
        following = after
    value = _amount(line)
    if value is None and _AMOUNT_ONLY.match(following):
        value = _amount(following)
        if signed and value and following.lstrip()[:1] not in ("+", "-"):
            value = None
    return value


def _summary_date(line: str, today: date) -> str | None:
    """0.23.0(앱 제보 42): `N월 D일 투자 현황 요약`의 날짜. 연도가 없으면 오늘이거나 지난 가장 가까운 해."""
    match = _MONTH_DAY.search(line)
    if match is None:
        return None
    month, day = int(match.group(2)), int(match.group(3))
    if match.group(1):
        years = [int(match.group(1))]
    else:
        years = [today.year - back for back in range(0, 5)]
    for year in years:
        try:
            found = date(year, month, day)
        except ValueError:
            continue
        if match.group(1) or found <= today:
            return found.isoformat()
    return None


def read_screen(raw: str, today: date | None = None) -> dict[str, Any]:
    """지수 캡처 글자에서 값을 읽는다. 못 읽은 칸은 None. 사람이 확인하고 저장한다."""
    return read_screens([raw], today)


def read_screens(texts: list[str], today: date | None = None) -> dict[str, Any]:
    """0.23.1: 같은 캡처를 여러 번 읽은 글자(첫 번째 읽기 먼저)에서 칸마다 처음 읽힌 값을 쓴다.
    `오늘의 수익` 줄(보조)은 어느 읽기에서도 `오늘의 투자수익`을 못 읽었을 때만 쓴다."""
    today = today or datetime.now(_SEOUL).date()
    result: dict[str, Any] | None = None
    fallback: int | None = None
    # 0.23.3(앱 제보 48): 두 시장 카드가 나란한 캡처면 지수 칸은 카드를 나눠 읽은 글자(COLUMNS_HEADER)에서만 받는다.
    # 섞여 읽힌 줄에서 다른 카드의 값을 받는 것보다 비워 두는 편이 낫다.
    paired = any(raw.startswith(COLUMNS_HEADER) or side_by_side(raw) for raw in texts)
    for raw in texts:
        if raw.startswith(COLUMNS_HEADER):
            found, fallback_today = _read_columns(raw, today), None
        else:
            found, fallback_today = _read_one(raw, today)
        if paired and not raw.startswith(COLUMNS_HEADER):
            for market in MARKETS:
                found[market] = {field: None for field in INDEX_FIELDS}
        if fallback is None:
            fallback = fallback_today
        if result is None:
            result = found
            continue
        for key, value in found.items():
            if isinstance(value, dict):
                for field, item in value.items():
                    if result[key][field] is None:
                        result[key][field] = item
            elif result[key] is None:
                result[key] = value
    if result is None:
        result, _ = _read_one("", today)
    if result["today_profit"] is None:
        result["today_profit"] = fallback
    # 읽기마다 방향을 따로 정하므로, 합친 전일 대비의 부호는 등락률의 부호를 따른다.
    for market in MARKETS:
        change, pct = result[market]["change"], result[market]["change_pct"]
        if change is not None and pct:
            # 등락률이 0이 아닌데 전일 대비가 0이면 잘못 읽은 값이다(-0.0을 내지 않는다).
            result[market]["change"] = (abs(change) if pct > 0 else -abs(change)) if change else None
        close = result[market]["close"]
        if change is not None and close is not None and not _plausible_change(market, abs(change), close):
            result[market]["change"] = None
    return result


# 0.23.1: 지수 값으로 받을 범위. 범위 밖이면(전일 대비 값, 소수점을 놓친 값 등) 지수로 쓰지 않는다.
_CLOSE_RANGE = {"kospi": (1000, 20000), "kosdaq": (300, 5000)}


def _plausible_close(market: str, digits: str) -> float | None:
    low, high = _CLOSE_RANGE[market]
    value = float(digits.replace(",", ""))
    if low <= value < high:
        return round(value, 2)
    # 소수점을 놓친 지수(`573074`, `72438`): 구분 기호 없는 다섯 자리 이상이고 100으로 나눠야 범위 안일 때만.
    if digits.isdigit() and len(digits) >= 5 and low <= value / 100 < high:
        return round(value / 100, 2)
    return None


def _plausible_change(market: str, value: float, close: float | None) -> bool:
    """전일 대비는 그 시장의 가장 낮은 지수 값의 절반보다 작고, 지수 값을 알면 그 30%보다 작아야 한다."""
    if value >= _CLOSE_RANGE[market][0] / 2:
        return False
    return close is None or value < close * 0.3


def _dotless_change(value: float, close: float | None, pct: float) -> float | None:
    """전일 대비 = 지수 × 등락률 ÷ (100 + 등락률). 100으로 나눈 값이 등락률 반올림(±0.005%p) 안에서 맞을 때만 그 값."""
    if close is None or not pct or pct <= -100:
        return None
    expected = close * abs(pct) / (100 + pct)
    candidate = value / 100
    if abs(candidate - expected) <= close * 0.006 / 100 + 0.01:
        return round(candidate, 2)
    return None


_COLUMN_LINE = re.compile(
    "^" + re.escape(COLUMN_MARK).replace(re.escape("{market}"), "(" + "|".join(MARKETS) + ")") + "$", re.MULTILINE
)


def _read_columns(raw: str, today: date) -> dict[str, Any]:
    """0.23.3(앱 제보 48): 카드를 나눠 읽은 글자. 시장 줄(`[moa:column kospi]`) 아래 글자는 그 시장 칸에만 넣는다
    (라벨을 잘못 읽어도 다른 시장으로 넘어가지 않는다). 시장 줄 없는 글자와 지수 밖 칸은 쓰지 않는다."""
    result, _ = _read_one("", today)
    parts = _COLUMN_LINE.split(raw.replace("\r\n", "\n"))
    for market, body in zip(parts[1::2], parts[2::2]):
        found, _ = _read_one(body, today, only=market)
        for field, value in found[market].items():
            if result[market][field] is None:
                result[market][field] = value
    return result


def _read_one(raw: str, today: date, only: str | None = None) -> tuple[dict[str, Any], int | None]:
    found: dict[str, Any] = {market: {field: None for field in INDEX_FIELDS} for market in MARKETS}
    found["today_profit"] = None
    found["total_profit"] = None
    found["date"] = None
    fallback_today: int | None = None
    lines = [line.strip() for line in raw.translate(_DASHES).splitlines() if line.strip()]
    signs: dict[str, bool] = {market: False for market in MARKETS}
    # `only`면 처음부터 그 시장이고, 라벨 줄을 만나도 다른 시장으로 바꾸지 않는다.
    current: str | None = only
    for index, line in enumerate(lines):
        following = lines[index + 1] if index + 1 < len(lines) else ""
        if "현황" in line and found["date"] is None:
            found["date"] = _summary_date(line, today)
            current = None
            continue
        if "수익" in line and ("오늘" in line or "누적" in line):
            if "누적" in line:
                if found["total_profit"] is None:
                    found["total_profit"] = _line_amount(line, following)
            elif "투자수익" in line.replace(" ", ""):
                if found["today_profit"] is None:
                    after = lines[index + 2] if index + 2 < len(lines) else ""
                    found["today_profit"] = _line_amount(line, following, signed=True, after=after)
            elif fallback_today is None:
                # `오늘의 수익 -1,234원 (0.12%)`: 오늘의 투자수익을 못 읽었을 때만 쓴다.
                fallback_today = _line_amount(line, following)
            current = None
            continue
        # 0.23.3(앱 제보 48): 나란한 카드의 라벨 줄 아래는 어느 시장의 값인지 알 수 없다.
        if paired_markets_line(line):
            current = only
            continue
        market = _market_of(line)
        if market is not None:
            current = only or market
            line = _strip_market(line)
        if current is None:
            continue
        target = found[current]
        investors = list(_INVESTOR.finditer(line))
        for match in investors:
            key = _INVESTOR_KEY[match.group(1)]
            if target[key] is None:
                value = int(match.group(3).replace(",", ""))
                value = -value if match.group(2) in ("-", "▼") else value
                if abs(value) < _INDEX_LIMIT[key]:
                    target[key] = value
        if investors:
            continue
        has_percent = False
        numbers = list(_NUMBER.finditer(line))
        # 0.23.1: 이름을 못 읽은 순매수 줄(`+1,212 -343 +56`)은 지수 줄이 아니다(방향도 정하지 않는다).
        if not any(match.group(3) for match in numbers) and sum(match.group(1) in ("+", "-") for match in numbers) >= 2:
            continue
        # 등락률(%)이 있는 줄에 % 아닌 수가 하나뿐이면 그 수는 범위 밖이어도 전일 대비일 수 있다(`206.92 (-3.48%)`).
        plain = [match for match in numbers if not match.group(3)]
        lone = len(plain) == 1 and len(plain) < len(numbers)
        dotless: float | None = None
        line_pct: float | None = None
        for match in numbers:
            sign, digits, percent = match.groups()
            value = float(digits.replace(",", ""))
            if sign in ("-", "▼"):
                signs[current] = True
            if percent:
                has_percent = True
                if line_pct is None:
                    line_pct = -value if sign == "-" else value
                if target["change_pct"] is None and value < _INDEX_LIMIT["change_pct"]:
                    target["change_pct"] = round(value, 2)
            # 지수 값은 부호 없이 보이고 범위 안이어야 한다.
            elif target["close"] is None and sign not in ("+", "-") and _plausible_close(current, digits) is not None:
                target["close"] = _plausible_close(current, digits)
            # 지수 값을 읽기 전의 부호 없는 범위 밖 수(시각·잘못 읽은 지수)는 위의 한 수 줄일 때만 전일 대비다.
            elif target["close"] is None and not sign and not lone:
                continue
            elif target["change"] is None and _plausible_change(current, value, target["close"]):
                target["change"] = round(value, 2)
            elif target["change"] is None and dotless is None and sign not in ("+", "-") and digits.isdigit():
                dotless = value
        # 0.23.3(앱 제보 48): 소수점을 놓친 전일 대비(`13.82`가 `1382`)는 같은 줄의 등락률과 지수 값으로 맞을 때만 고친다.
        if target["change"] is None and dotless is not None and line_pct is not None:
            target["change"] = _dotless_change(dotless, target["close"], line_pct)
        # 0.22.2(앱 제보 36): 등락률 줄에 `하락`만 적혀 있으면 내림이다(상승·하락 종목 수 줄은 둘 다 있어 건너뛴다).
        if has_percent and "하락" in line and "상승" not in line:
            signs[current] = True
        # 0.23.0(앱 제보 42): 지수 값 뒤에 붙은 ▼(`1,234.56 ▼`)도 내림이다.
        if "▼" in line:
            signs[current] = True
    for market in MARKETS:
        if signs[market]:
            for field in ("change", "change_pct"):
                if found[market][field] is not None:
                    found[market][field] = -found[market][field]
    return found, fallback_today


def suggest_from_asset(connection: sqlite3.Connection, asset_id: str) -> dict[str, Any] | None:
    asset = library.get_asset(connection, asset_id)
    if asset is None:
        return None
    analysis = asset.get("analysis") or {}
    suggested = analysis.get("suggested") or {}
    text = suggested.get("text") or asset.get("text") or ""
    # 0.23.1: 첫 번째 읽기 다음에 캡처용 읽기(capture_texts)를 차례로 본다.
    result = read_screens([text, *(suggested.get("capture_texts") or [])])
    result["state"] = analysis.get("state")
    return result


# ── 경로 ─────────────────────────────────────────────────────────────


def register(app: FastAPI, runtime: Runtime) -> None:
    """세션 인증 경로. 기기 토큰은 devices.TOKEN_ROUTES에 없으므로 열리지 않는다."""

    @app.get("/api/market-journal")
    def get_entries(request: Request) -> JSONResponse:
        with runtime.database.read() as connection:
            return JSONResponse(list_entries(connection, request.query_params))

    # /api/market-journal/{date}보다 먼저 둔다.
    @app.get("/api/market-journal/years")
    def get_years() -> JSONResponse:
        with runtime.database.read() as connection:
            return JSONResponse(list_years(connection))

    @app.get("/api/market-journal/suggest")
    def get_suggestion(request: Request) -> JSONResponse:
        asset_id = _given(request.query_params, "asset_id")
        if not asset_id:
            raise ledger.FieldError("읽을 캡처(asset_id)를 알려 주세요.", "asset_id")
        with runtime.database.read() as connection:
            result = suggest_from_asset(connection, asset_id)
        if result is None:
            raise ApiError(404, "사진을 찾을 수 없습니다.")
        return JSONResponse(result)

    @app.get("/api/market-journal/{day}")
    def get_one(day: str) -> JSONResponse:
        day = parse_date_param(day)
        with runtime.database.read() as connection:
            entry = get_entry(connection, day)
        if entry is None:
            raise ApiError(404, NOT_FOUND)
        return JSONResponse(entry)

    @app.put("/api/market-journal/{day}")
    async def put_one(day: str, request: Request) -> JSONResponse:
        day = parse_date_param(day)
        values = parse_entry(await ledger._trade_body(request))

        def apply() -> dict[str, Any]:
            with runtime.database.write() as connection:
                return put_entry(connection, day, values)

        return JSONResponse(await run_in_threadpool(apply))

    @app.delete("/api/market-journal/{day}")
    def delete_one(day: str) -> JSONResponse:
        day = parse_date_param(day)
        with runtime.database.write() as connection:
            removed = delete_entry(connection, day)
        if not removed:
            raise ApiError(404, NOT_FOUND)
        return JSONResponse({"ok": True})
