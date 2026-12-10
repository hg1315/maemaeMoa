"""종목 지도(계약 "종목 지도 › GET /api/instruments/map").

숫자는 화면마다 같아야 하므로 계산을 새로 하지 않고 기존 함수를 그대로 부른다.
- 기간 합계(trades·buy_amount·sell_amount·realized_pnl): 대시보드 by_instrument와 같은 ledger.instrument_totals.
- 실현 수익률: 통계 by_instrument와 같은 ledger_stats.instrument_return_rates.
- 보유(quantity·cost·avg_price·complete): 보유 추정과 같은 ledger_stats.positions. 기준일은 to(없으면 오늘).
시장·구분은 종목명 사전(app/suggest.py의 market_of)에서 찾는다. 개별주·ETF 구분(category, 계약 F23)과 그 거르기는
사진 종목 API와 같은 app/suggest.py의 category_of·parse_category를 쓴다. 거르면 groups도 거른 종목으로 센다.

지도에 오르는 종목: 기간 안에 거래가 있는 종목, 그리고 기간 안 거래는 없어도 기준일에 보유 중인(수량 > 0) 종목.
"""

from __future__ import annotations

import sqlite3
from collections import Counter
from collections.abc import Mapping
from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

from . import ledger, ledger_stats
from .suggest import category_of, market_of, parse_category

_SEOUL = ZoneInfo("Asia/Seoul")
OTHER_GROUP = "기타"


def group_name(market: str | None, kind: str | None) -> str:
    if kind == "etf":
        return "ETF"
    if kind == "stock" and market in {"KOSPI", "KOSDAQ"}:
        return f"{market} 주식"
    return OTHER_GROUP


def _without_instrument(connection: sqlite3.Connection, lower: str | None, upper: str | None, scope: str) -> int:
    where, values = ledger.date_range(lower, upper)
    where += [ledger.scope_filter(scope), "t.instrument_key IS NULL"]
    return connection.execute(f"SELECT COUNT(*) FROM trades t WHERE {' AND '.join(where)}", values).fetchone()[0]


def instrument_map(connection: sqlite3.Connection, params: Mapping[str, str]) -> dict[str, Any]:
    lower, upper = ledger.bounds(params, with_day=False)
    scope = ledger.parse_scope(params)
    wanted = parse_category(params)
    as_of = upper or datetime.now(_SEOUL).date().isoformat()

    totals = {row["key"]: row for row in ledger.instrument_totals(connection, lower, upper, scope) if row["key"] is not None}
    rates = ledger_stats.instrument_return_rates(connection, lower, upper, scope)
    held, _ = ledger_stats.positions(connection, as_of, scope)
    keys = list(totals) + [key for key, position in held.items() if key not in totals and position.quantity > 0]

    items = []
    for key in keys:
        row = totals.get(key)
        position = held[key].json() if key in held else None
        name = row["name"] if row is not None else position["name"]
        found = market_of(name)
        market, kind = found if found else (None, None)
        category = category_of(name)
        if wanted is not None and category != wanted:
            continue
        items.append(
            {
                "name": name,
                "market": market,
                "type": kind,
                "category": category,
                "group": group_name(market, kind),
                "trades": row["trades"] if row is not None else 0,
                "buy_amount": row["buy_amount"] if row is not None else None,
                "sell_amount": row["sell_amount"] if row is not None else None,
                "realized_pnl": row["realized_pnl"] if row is not None else None,
                "return_rate": rates.get(key),
                "quantity": position["quantity"] if position else None,
                "cost": position["cost"] if position else None,
                "avg_price": position["avg_price"] if position else None,
                "complete": position["complete"] if position else None,
                "adjusted_at": position["adjusted_at"] if position else None,
                "last_date": row["last_date"] if row is not None else position["last_date"],
            }
        )
    # 정렬: 보유 원가 내림차순(null은 뒤), 그다음 매수 금액 내림차순(null은 뒤), 그다음 이름.
    items.sort(key=lambda item: item["name"])
    items.sort(key=lambda item: (item["buy_amount"] is None, -(item["buy_amount"] or 0)))
    items.sort(key=lambda item: (item["cost"] is None, -(item["cost"] or 0)))

    counts = Counter(item["group"] for item in items)
    groups = [{"name": name, "instruments": count} for name, count in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))]
    return {
        "range": {"from": lower, "to": upper},
        "items": items,
        "groups": groups,
        "excluded": {"no_instrument": _without_instrument(connection, lower, upper, scope)},
    }
