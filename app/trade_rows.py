"""체결 내역 화면의 인식 글자에서 거래 행을 읽는다(계약 "자동 인식으로 거래 만들기").

틀린 숫자가 조용히 대시보드에 들어가는 것이 가장 나쁘다. 그래서
- 숫자는 쉼표 자리까지 맞는 꼴(1,234,567)만 받고, 다른 글자가 섞이면 버린다.
- 단가·수량·금액은 '단가 × 수량'과 '금액'의 차이가 수량보다 작을 때(일평균 단가의 반올림 범위)만 받는다.
  셋 중 무엇이 틀렸는지 알 수 없으면 셋 다 null로 둔다(고치지 않는다).
- 실현손익은 매도에서, 화면의 수익률과 '손익 ÷ (금액 − 손익)'이 맞을 때만 받는다.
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
from datetime import date
from typing import Any

from .suggest import EARLIEST, NameDictionary, find_instruments

_ROW_DATE = re.compile(
    r"^(?P<y>[0-9]{4})[ ]?(?P<sep>[./-])[ ]?(?P<m>[0-9]{1,2})[ ]?(?P=sep)[ ]?(?P<d>[0-9]{1,2})(?![0-9])"
)
_SIDE = re.compile(r"^(매수|매도)(?![가-힣])")
# 0이거나, 0이 아닌 숫자로 시작해 쉼표 자리가 맞는 수. "1.076,448"처럼 쉼표를 마침표로 읽은 것은 받지 않는다.
_NUMBER = re.compile(r"0|[1-9][0-9]{0,2}(?:,[0-9]{3})*")
# 숫자 한가운데(마침표·쉼표·숫자 뒤)에서 시작하는 조각은 손익으로 읽지 않는다.
_PNL = re.compile(
    r"(?<![0-9.,])(?P<pnl>[+-]?[0-9][0-9,]*)\s*\(\s*(?P<rate>[+-]?[0-9]+(?:\.[0-9]+)?)\s*%\s*\)"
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


def _column_order(lines: list[str]) -> tuple[str, ...] | None:
    """첫 행보다 앞의 머리글에서 단가·수량·금액 순서를 읽는다. 셋 다 보이면 그 순서,
    둘만 보이면 기본 순서(단가·수량·금액)와 어긋나지 않을 때 기본 순서. 머리글이 없으면 None.
    '체결'이 든 줄(체결단가·체결수량·체결금액)을 먼저 본다."""
    for line in sorted(lines, key=lambda text: "체결" not in text):
        compact = "".join(line.split())
        found = {column: compact.find(word) for column, word in _HEADER_WORDS.items() if word in compact}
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
    """열 사이에 끼는 _ | 같은 글자 하나짜리 잡음은 뺀다(숫자 자리에 생긴 것이면 개수가 맞지 않아 걸러진다)."""
    return [token for token in tokens if any(ch.isalnum() for ch in token)]


def _checked_numbers(tokens: list[str], order: tuple[str, ...]) -> dict[str, int | None]:
    empty = {column: None for column in _COLUMNS}
    if len(tokens) != 3:
        return empty
    values = dict(zip(order, (_number(token) for token in tokens)))
    price, quantity, amount = values["price"], values["quantity"], values["amount"]
    if price is None or quantity is None or amount is None or quantity < 1:
        return empty
    # 일평균 체결단가는 금액 ÷ 수량을 원 단위로 맞춘 값이라 단가 × 수량은 금액과 수량 미만으로만 다르다.
    if abs(price * quantity - amount) >= quantity:
        return empty
    return values


def _checked_pnl(line: str, amount: int | None) -> int | None:
    """매도 둘째 줄의 '손익(수익률%)'. 수익률이 손익 ÷ (금액 − 손익)과 맞을 때만."""
    match = _PNL.search(line)
    if match is None or amount is None:
        return None
    raw = match["pnl"]
    sign = -1 if raw.startswith("-") else 1
    value = _number(raw.lstrip("+-"))
    if value is None:
        return None
    pnl = sign * value
    rate = float(match["rate"])
    if (pnl < 0) != (rate < 0) and pnl != 0 and rate != 0:
        return None
    cost = amount - pnl
    if cost <= 0:
        return None
    if abs(pnl / cost * 100 - rate) > 0.0051 * max(1.0, abs(rate) / 100):
        return None
    return pnl


def read_trades(
    text: str,
    upload_date: date,
    *,
    screen_instruments: list[str],
    dictionary: NameDictionary,
    db_names: list[str],
) -> list[dict[str, Any]]:
    """거래 후보 목록. 각 후보의 row_key는 같은 사진을 다시 읽어도 같은 행을 가리키는 키다."""
    lines = [line.strip() for line in text.split("\n") if line.strip()]
    first_row = next((i for i, line in enumerate(lines) if _ROW_DATE.match(line)), None)
    if first_row is None:
        return []
    order = _column_order(lines[:first_row])
    if order is None:
        return []
    # 화면에 종목이 하나만 보이면(종목별 체결 화면) 그 종목, 여럿이거나 없으면 행 안에서 찾고 없으면 null.
    screen_instrument = screen_instruments[0] if len(screen_instruments) == 1 else None

    trades: list[dict[str, Any]] = []
    ordinal: dict[tuple[str, str], int] = {}
    index = first_row
    while index < len(lines):
        match = _ROW_DATE.match(lines[index])
        if match is None:
            index += 1
            continue
        day = _date_of(match, upload_date)
        first = lines[index]
        rest = first[match.end():].split()
        second = lines[index + 1] if index + 1 < len(lines) and not _ROW_DATE.match(lines[index + 1]) else ""
        side_match = _SIDE.match(second) if second else None
        side_line = second
        if side_match is not None:
            index += 2
        else:
            index += 1
            if rest and rest[0] in _SIDES:
                # 날짜와 구분이 한 줄에 있는 화면.
                side_match, side_line, rest = _SIDE.match(rest[0]), " ".join(rest[1:]), rest[1:]
        if day is None or side_match is None:
            continue
        side = _SIDES[side_match.group(1)]
        numbers = _checked_numbers(_strip_noise(rest), order)
        if numbers["quantity"] is None and numbers["amount"] is None:
            continue
        pnl = _checked_pnl(side_line, numbers["amount"]) if side == "sell" else None
        # 행 안에 종목명이 따로 보이면(여러 종목이 섞인 체결 목록) 그것을 쓴다.
        row_names = find_instruments(f"{first}\n{second}", dictionary, db_names)
        key = (day, side)
        ordinal[key] = ordinal.get(key, 0) + 1
        trades.append(
            {
                "row_key": f"{day}|{side}|{ordinal[key]}",
                "date": day,
                "instrument": row_names[0] if len(row_names) == 1 else screen_instrument,
                "side": side,
                "quantity": numbers["quantity"],
                "price": numbers["price"],
                "amount": numbers["amount"],
                "realized_pnl": pnl,
            }
        )
    return trades
