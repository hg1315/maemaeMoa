"""체결 내역 화면의 인식 글자에서 거래 행을 읽는다(계약 "자동 인식으로 거래 만들기").

틀린 숫자가 조용히 대시보드에 들어가는 것이 가장 나쁘다. 그래서
- 숫자는 쉼표 자리까지 맞는 꼴(1,234,567)만 받고, 다른 글자가 섞이면 버린다.
- 단가·수량·금액이 '|단가 × 수량 − 금액| < 수량'(일평균 단가의 반올림 범위)일 때만 거래를 만든다.
  어긋나면 무엇이 틀렸는지 알 수 없으므로 그 행은 만들지 않고 skipped로 센다(고치지 않는다).
- 실현손익은 매도에서, 부호가 맞고 화면의 수익률이 '손익 ÷ (금액 − 손익)'과 정확히 맞을 때만 받는다.
- 연도가 드러난 날짜와 매수/매도가 함께 읽힌 행만 거래 후보다. 연도 없는 날짜(2/2)는 후보로만 남는다.

행 모양(미래에셋 종목별 체결 화면에서 확인):
    2026.01.29   31,700   9   285,300           ← 체결일, 일평균 체결단가, 체결수량, 체결금액
    매수         31,218   42  -                 ← 구분, 평균매수단가, 잔고수량, 손익금액(수익률)
    2026.01.28   76,288   49  3,738,090
    매도         -        260 188,677(5.32%)
열 순서는 머리글(단가·수량·금액)에서 읽고, 머리글이 흐리면 위 순서를 쓴다.
"""

from __future__ import annotations

import re
from collections import Counter
from dataclasses import dataclass
from datetime import date
from decimal import ROUND_DOWN, ROUND_HALF_UP, Decimal
from typing import Any

from .suggest import EARLIEST, NameDictionary, find_instruments

_ROW_DATE = re.compile(
    r"^(?P<y>[0-9]{4})[ ]?(?P<sep>[./-])[ ]?(?P<m>[0-9]{1,2})[ ]?(?P=sep)[ ]?(?P<d>[0-9]{1,2})(?![0-9])"
)
_SIDE = re.compile(r"^(매수|매도)(?![가-힣])")
# 0이거나, 0이 아닌 숫자로 시작해 쉼표 자리가 맞는 수. "1.076,448"처럼 쉼표를 마침표로 읽은 것은 받지 않는다.
_NUMBER = re.compile(r"0|[1-9][0-9]{0,2}(?:,[0-9]{3})*")
# 천 단위 구분자 자리에 마침표가 섞인 수(쉼표를 마침표로 읽은 것). 손익에서만, 수익률이 정확히 맞을 때만 구제한다.
_MISREAD_NUMBER = re.compile(r"[1-9][0-9]{0,2}(?:[.,][0-9]{3})+")
# 숫자 한가운데(마침표·쉼표·숫자 뒤)에서 시작하는 조각은 손익으로 읽지 않는다.
_PNL = re.compile(
    r"(?<![0-9.,])(?P<pnl>[+-]?[0-9][0-9.,]*)\s*\(\s*(?P<rate>[+-]?[0-9]+(?:\.[0-9]+)?)\s*%\s*\)"
)
_COLUMNS = ("price", "quantity", "amount")
_HEADER_WORDS = {"price": "단가", "quantity": "수량", "amount": "금액"}
_SIDES = {"매수": "buy", "매도": "sell"}
_NUMBER_LIMIT = 10**13


def _number(token: str) -> int | None:
    """쉼표 자리까지 맞는 0 이상 정수만. 그 밖의 글자가 섞이면 None."""
    if not _NUMBER.fullmatch(token):
        return None
    value = int(token.replace(",", ""))
    return value if value < _NUMBER_LIMIT else None


# 숫자 칸 안의 흔한 오인식(계약 F28): O→0, l·I→1, 쉼표 자리에 찍힌 마침표. 고친 값은 검산을 통과할 때만 쓴다.
_DIGIT_FIXES = str.maketrans({"O": "0", "o": "0", "l": "1", "I": "1", ".": ","})


def _fixed_number(token: str) -> int | None:
    return _number(token.translate(_DIGIT_FIXES))


def _header_columns(line: str) -> dict[str, int]:
    compact = "".join(line.split())
    return {column: compact.find(word) for column, word in _HEADER_WORDS.items() if word in compact}


def _has_header(lines: list[str]) -> bool:
    """열 머리글로 보이는 줄(단가·수량·금액 가운데 둘 이상)이 하나라도 있는지."""
    return any(len(_header_columns(line)) >= 2 for line in lines)


def _column_order(lines: list[str]) -> tuple[str, ...] | None:
    """첫 행보다 앞의 머리글에서 단가·수량·금액 순서를 읽는다. 셋 다 보이면 그 순서,
    둘만 보이면 기본 순서(단가·수량·금액)와 어긋나지 않을 때 기본 순서. 머리글이 없거나 어긋나면 None.
    '체결'이 든 줄(체결단가·체결수량·체결금액)을 먼저 본다."""
    for line in sorted(lines, key=lambda text: "체결" not in text):
        found = _header_columns(line)
        if len(found) < 2:
            continue
        ordered = tuple(sorted(found, key=found.__getitem__))
        if len(ordered) == 3:
            return ordered
        if [column for column in _COLUMNS if column in found] == list(ordered):
            return _COLUMNS
        return None
    return None


def _date_of(match: re.Match[str], upload_date: date) -> str | None:
    try:
        day = date(int(match["y"]), int(match["m"]), int(match["d"]))
    except ValueError:
        return None
    return day.isoformat() if EARLIEST <= day <= upload_date else None


def _strip_noise(tokens: list[str]) -> list[str]:
    """열 사이에 끼는 _ | 、 같은 잡음은 뺀다(숫자 자리에 생긴 것이면 개수가 맞지 않아 걸러진다)."""
    return [token for token in tokens if any(ch.isalnum() for ch in token)]


def _amount_cells(tokens: list[str]) -> list[str]:
    """단가·수량·금액 후보 칸. 같은 줄의 손익(…(…%)) 칸은 뺀다(손익은 _checked_pnl이 따로 읽는다)."""
    return [token for token in tokens if not any(ch in token for ch in "()%")]


def _has_digit(tokens: list[str]) -> bool:
    return any(any(ch.isdigit() for ch in token) for token in tokens)


def _checked_numbers(tokens: list[str], order: tuple[str, ...], fix_digits: bool = False) -> dict[str, int | None]:
    empty = {column: None for column in _COLUMNS}
    if len(tokens) != 3:
        return empty
    for parse in (_number, _fixed_number) if fix_digits else (_number,):
        values = dict(zip(order, (parse(token) for token in tokens)))
        price, quantity, amount = values["price"], values["quantity"], values["amount"]
        if price is None or quantity is None or amount is None or quantity < 1:
            continue
        # 일평균 체결단가는 금액 ÷ 수량을 원 단위로 맞춘 값이라 단가 × 수량은 금액과 수량 미만으로만 다르다.
        if abs(price * quantity - amount) < quantity:
            return values
    return empty


def _rate_matches(pnl: int, cost: int, shown: str, min_places: int) -> bool:
    """화면의 수익률이 손익 ÷ 원가 × 100을 화면의 자릿수로 반올림하거나 버린 값과 정확히 같은가.
    소수 자릿수가 min_places보다 적으면 검산이 너무 느슨하므로 맞지 않는 것으로 본다."""
    places = len(shown.split(".")[1]) if "." in shown else 0
    if places < min_places:
        return False
    displayed = Decimal(shown)
    step = Decimal(1).scaleb(displayed.as_tuple().exponent)
    computed = Decimal(pnl) * 100 / Decimal(cost)
    return displayed in (computed.quantize(step, ROUND_HALF_UP), computed.quantize(step, ROUND_DOWN))


def _checked_pnl(line: str, amount: int | None) -> int | None:
    """매도 둘째 줄의 '손익(수익률%)'. 부호가 일치하고 수익률이 손익 ÷ (금액 − 손익)과 정확히 맞을 때만.

    천 단위 쉼표를 마침표로 읽은 손익("1.076,448")도 같은 검산이 정확히 맞으면 받는다. 자릿수는 그대로이고
    구분자만 다른 것이라, 숫자를 고쳐 넣는 것이 아니다. 검산이 하나라도 어긋나면 null."""
    match = _PNL.search(line)
    if match is None or amount is None:
        return None
    raw = match["pnl"]
    sign = -1 if raw.startswith("-") else 1
    token = raw.lstrip("+-")
    value = _number(token)
    # 정상 꼴이면 수익률 소수 한 자리 이상으로 검산, 마침표가 섞여 구제하는 것이면 소수 둘째 자리 이상으로만.
    min_places = 1
    if value is None and _MISREAD_NUMBER.fullmatch(token):
        value = int(token.replace(",", "").replace(".", ""))
        min_places = 2
    if value is None or value >= _NUMBER_LIMIT:
        return None
    pnl = sign * value
    rate = match["rate"]
    rate_sign = -1 if rate.startswith("-") else 1
    if pnl != 0 and Decimal(rate.lstrip("+-")) != 0 and (pnl < 0) != (rate_sign < 0):
        return None
    cost = amount - pnl
    if cost <= 0 or not _rate_matches(pnl, cost, rate, min_places):
        return None
    return pnl


@dataclass(frozen=True)
class ReadRows:
    trades: list[dict[str, Any]]
    # 거래 행으로 보이는데(날짜로 시작하고 매수·매도나 숫자 둘 이상이 있음) 거래로 만들지 못한 행 수.
    skipped: int
    # 날짜와 매수/매도를 읽은 행마다 (row_key, 종목). 숫자를 못 읽은 행도 들어간다. 여러 번 읽은 결과를 합칠 때 쓴다.
    slots: tuple[tuple[str, str | None], ...] = ()
    # 이 읽기에서 정한 열 순서(못 정했으면 None)와 머리글로 보이는 줄이 있었는지. 여러 번 읽은 결과를 합칠 때 쓴다.
    order: tuple[str, ...] | None = None
    header_seen: bool = False


def _looks_like_row(rest: list[str], side_found: bool) -> bool:
    """화면 아래 '2026.02.02 15:41 기준' 같은 날짜 줄은 거래 행으로 세지 않는다."""
    return side_found or sum(1 for token in rest if any(ch.isdigit() for ch in token)) >= 2


def _headerless_order(lines: list[str], starts: list[int], parse: Any) -> tuple[str, ...] | None:
    """열 머리글이 화면에 없을 때(스크롤해 머리글이 잘린 화면) 위 행 모양이면 기본 순서(단가·수량·금액)를 쓴다.

    단가와 수량은 서로 바꿔도 검산이 맞으므로 머리글 없이 순서를 정하려면 근거가 따로 있어야 한다. 이 화면의
    매수 둘째 줄은 '매수 평균매수단가 잔고수량 -'이고, 그날 산 뒤의 잔고수량은 산 수량보다 적을 수 없다.
    둘째 줄까지 숫자가 읽힌 매수 행이 하나 이상 있고 그 행들이 모두 '잔고수량 ≥ 둘째 칸'을 만족할 때만 기본 순서를 쓴다.
    하나라도 어긋나면 순서를 모르는 것으로 둔다(행은 만들지 않고 skipped로 센다)."""
    confirmed = 0
    for index in starts:
        if index + 1 >= len(lines):
            continue
        side = _SIDE.match(lines[index + 1])
        if side is None or side.group(1) != "매수":
            continue
        match = _ROW_DATE.match(lines[index])
        cells = _amount_cells(_strip_noise(lines[index][match.end():].split()))
        second = _strip_noise(lines[index + 1][side.end():].split())
        if len(cells) != 3 or len(second) < 2:
            continue
        quantity, balance = parse(cells[1]), parse(second[1])
        if quantity is None or balance is None:
            continue
        if balance < quantity:
            return None
        confirmed += 1
    return _COLUMNS if confirmed else None


def _first_row(
    lines: list[str], parse: Any = None, allow_headerless: bool = True
) -> tuple[int | None, tuple[str, ...] | None]:
    """(거래 행을 읽기 시작할 줄, 열 순서).

    날짜로 시작하는 줄 가운데, 그 앞에서 열 머리글(단가·수량·금액)을 찾을 수 있는 첫 줄부터 읽는다.
    휴대폰 원본 스크린샷에는 머리글 위에 조회기간("2025.11.28 ~ 2026.11.28")처럼 날짜로 시작하는 줄이 있어,
    그 줄을 첫 행으로 잡으면 머리글을 못 찾아 모든 행을 버리게 된다. 머리글이 어디에도 없으면 첫 날짜 줄부터
    읽고, 열 순서는 _headerless_order로 정한다(정하지 못하면 None: 행은 만들지 않고 skipped로 센다).
    머리글이 보이는데 기본 순서와 어긋나면(예: 수량·단가만 보임) 추측하지 않고 None이다.
    allow_headerless가 False면(첫 번째 읽기에서 머리글을 본 사진의 추가 읽기) 머리글 없는 기본 순서를 쓰지 않는다."""
    starts = [index for index, line in enumerate(lines) if _ROW_DATE.match(line)]
    if not starts:
        return None, None
    for index in starts:
        order = _column_order(lines[:index])
        if order is not None:
            return index, order
    if not allow_headerless or _has_header(lines):
        return starts[0], None
    return starts[0], _headerless_order(lines, starts, parse or _number)


def read_trades(
    text: str,
    upload_date: date,
    *,
    screen_instruments: list[str],
    dictionary: NameDictionary,
    db_names: list[str],
    fix_digits: bool = False,
    allow_headerless: bool = True,
) -> ReadRows:
    """거래 후보와 만들지 못한 행 수. 각 후보의 row_key는 같은 사진을 다시 읽어도 같은 행을 가리키는 키다.

    fix_digits: 숫자 칸의 흔한 오인식(O→0, l·I→1, 쉼표 자리의 마침표)을 고쳐 본다. 고친 값은 검산을 통과할 때만
    쓴다. 계약 F28에서 추가 읽기에만 쓴다(첫 번째 읽기는 예전 그대로).
    allow_headerless: 머리글이 없을 때 기본 열 순서를 추측해도 되는지(_first_row)."""
    lines = [line.strip() for line in text.split("\n") if line.strip()]
    header_seen = _has_header(lines)
    first_row, order = _first_row(lines, _fixed_number if fix_digits else _number, allow_headerless)
    if first_row is None:
        return ReadRows([], 0, header_seen=header_seen)
    # 화면에 종목이 하나만 보이면(종목별 체결 화면) 그 종목, 여럿이거나 없으면 행 안에서 찾고 없으면 null.
    screen_instrument = screen_instruments[0] if len(screen_instruments) == 1 else None

    trades: list[dict[str, Any]] = []
    skipped = 0
    slots: list[tuple[str, str | None]] = []
    ordinal: dict[tuple[str, str], int] = {}
    index = first_row
    while index < len(lines):
        match = _ROW_DATE.match(lines[index])
        if match is None:
            index += 1
            continue
        day = _date_of(match, upload_date)
        first = lines[index]
        # OCR이 날짜와 구분 사이에 끼워 넣는 잡음(、 _ |)을 먼저 뺀다.
        rest = _strip_noise(first[match.end():].split())
        second = lines[index + 1] if index + 1 < len(lines) and not _ROW_DATE.match(lines[index + 1]) else ""
        side_match = _SIDE.match(second) if second else None
        side_line = second
        cells = rest
        if side_match is not None:
            index += 2
            if not _has_digit(rest):
                # 날짜 줄에는 날짜·종목만 있고 숫자는 구분 줄에 있는 화면(행마다 종목명이 있는 목록).
                cells = _strip_noise(second[side_match.end():].split())
        else:
            index += 1
            if rest and rest[0] in _SIDES:
                # 날짜와 구분이 한 줄에 있는 화면.
                side_match, side_line, cells = _SIDE.match(rest[0]), " ".join(rest[1:]), rest[1:]
        if not _looks_like_row(cells, side_match is not None):
            continue
        if day is None or side_match is None:
            skipped += 1
            continue
        side = _SIDES[side_match.group(1)]
        # 순번은 숫자를 못 읽은 행에도 매긴다. 그래야 다시 인식할 때 뒤 행들의 열쇠가 밀리지 않는다.
        key = (day, side)
        ordinal[key] = ordinal.get(key, 0) + 1
        row_key = f"{day}|{side}|{ordinal[key]}"
        # 행 안에 종목명이 따로 보이면(여러 종목이 섞인 체결 목록) 그것을 쓴다.
        row_names = find_instruments(f"{first}\n{second}", dictionary, db_names)
        instrument = row_names[0] if len(row_names) == 1 else screen_instrument
        slots.append((row_key, instrument))
        if order is None:
            skipped += 1
            continue
        numbers = _checked_numbers(_amount_cells(cells), order, fix_digits)
        if numbers["quantity"] is None and numbers["amount"] is None:
            skipped += 1
            continue
        pnl = _checked_pnl(side_line, numbers["amount"]) if side == "sell" else None
        trades.append(
            {
                "row_key": row_key,
                "date": day,
                "instrument": instrument,
                "side": side,
                "quantity": numbers["quantity"],
                "price": numbers["price"],
                "amount": numbers["amount"],
                "realized_pnl": pnl,
            }
        )
    return ReadRows(trades, skipped, tuple(slots), order, header_seen)


def _group(row_key: str) -> str:
    return row_key.rsplit("|", 1)[0]


def merge_reads(reads: list[ReadRows]) -> ReadRows:
    """같은 사진을 여러 번 읽은 결과를 합친다(계약 F28 합치기).

    행(날짜·매수/매도·순번)은 첫 번째 읽기 기준이다. 행마다 검산을 통과한 읽기만 쓰고, 두 읽기가 같은 행을
    다른 값으로 통과시키면 그 행은 만들지 않는다(건너뛴 행). 추가 읽기에서 같은 날짜·매수/매도의 행 수가
    첫 번째 읽기와 다르면 순번이 어긋날 수 있으므로 그 날짜·매수/매도의 행에는 그 읽기를 쓰지 않는다.
    열 순서가 첫 번째 읽기와 다른 추가 읽기는 통째로 쓰지 않는다(단가·수량이 뒤바뀐 값이 검산을 통과할 수 있다).
    종목은 첫 번째 읽기의 것이다. 읽기가 하나면 그대로 돌려준다."""
    base = reads[0]
    if len(reads) == 1:
        return base
    reads = [base] + [read for read in reads[1:] if read.order is not None and read.order == base.order]
    counts = [Counter(_group(key) for key, _ in read.slots) for read in reads]
    by_key = [{trade["row_key"]: trade for trade in read.trades} for read in reads]
    merged: list[dict[str, Any]] = []
    for key, instrument in base.slots:
        group = _group(key)
        found = [
            by_key[index][key]
            for index in range(len(reads))
            if key in by_key[index] and counts[index][group] == counts[0][group]
        ]
        if not found:
            continue
        values = {(trade["quantity"], trade["price"], trade["amount"]) for trade in found}
        pnls = {trade["realized_pnl"] for trade in found if trade["realized_pnl"] is not None}
        if len(values) != 1 or len(pnls) > 1:
            continue
        merged.append({**found[0], "instrument": instrument, "realized_pnl": next(iter(pnls), None)})
    total = len(base.trades) + base.skipped
    return ReadRows(merged, total - len(merged), base.slots, base.order, base.header_seen)
