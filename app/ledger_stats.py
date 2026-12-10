"""거래 통계(승률·손익비·누적 손익)와 보유 추정 (계약 "통계·보유·내보내기").

- 응답에서만 계산하고 거래 행에는 아무것도 써넣지 않는다.
- 돈은 정수, 나눗셈은 Fraction으로 정확히 하고 마지막에 한 번만 반올림한다(부동소수점 누적 없음).
- 계산에 필요한 값이 없으면 추측하지 않고 null(보유는 issues에 사유)을 준다.
"""

from __future__ import annotations

import math
import sqlite3
from collections.abc import Mapping
from datetime import date
from decimal import Decimal
from fractions import Fraction
from typing import Any

from .ledger import (
    DISPLAY_JOIN,
    ORDER_ASC,
    bounds,
    date_range,
    overall_dates,
    parse_scope,
    scope_filter,
)
from .metadata import _given, parse_date

_ISSUE_ORDER = ("missing_quantity", "missing_price", "sell_exceeds_buy")


def round_won(value: Fraction) -> int:
    """원 단위 반올림. 0.5는 0에서 먼 쪽으로(2.5→3, -2.5→-3)."""
    magnitude = math.floor(abs(value) + Fraction(1, 2))
    return magnitude if value >= 0 else -magnitude


def round_ratio(value: Fraction) -> float:
    """소수 넷째 자리까지 반올림(0.5는 0에서 먼 쪽). 정확한 값을 반올림한 뒤에만 float로 바꾼다."""
    return float(Fraction(round_won(value * 10000), 10000))


def _rate(part: int, whole: int) -> float | None:
    return round_ratio(Fraction(part, whole)) if whole else None


def _return_rate(closed: list[sqlite3.Row]) -> float | None:
    """실현 수익률: 금액과 실현손익이 모두 있는 매도만으로 Σ손익 ÷ Σ(금액 − 손익). 분모가 0 이하면 null."""
    usable = [row for row in closed if row["amount"] is not None]
    if not usable:
        return None
    profit = sum(row["realized_pnl"] for row in usable)
    basis = sum(row["amount"] - row["realized_pnl"] for row in usable)
    return round_ratio(Fraction(profit, basis)) if basis > 0 else None


def _trade_ref(row: sqlite3.Row | None) -> dict[str, Any] | None:
    if row is None:
        return None
    return {"trade_id": row["id"], "date": row["date"], "instrument": row["display"], "realized_pnl": row["realized_pnl"]}


def _streak(closed: list[sqlite3.Row]) -> dict[str, Any]:
    """연속 승·패. 실현손익 0(even)은 연속을 끊지 않고 건너뛴다."""
    current_kind: str | None = None
    current_length = 0
    longest = {"win": 0, "loss": 0}
    for row in closed:
        pnl = row["realized_pnl"]
        if pnl == 0:
            continue
        kind = "win" if pnl > 0 else "loss"
        current_length = current_length + 1 if kind == current_kind else 1
        current_kind = kind
        longest[kind] = max(longest[kind], current_length)
    return {
        "current_kind": current_kind,
        "current_length": current_length,
        "max_win": longest["win"],
        "max_loss": longest["loss"],
    }


def _equity(closed: list[sqlite3.Row]) -> tuple[list[dict[str, Any]], int | None]:
    """청산 거래가 있는 날만의 누적 실현손익과 최대 낙폭(시작값 0을 최고점 후보로 포함)."""
    daily: dict[str, int] = {}
    for row in closed:  # 이미 날짜 오름차순
        daily[row["date"]] = daily.get(row["date"], 0) + row["realized_pnl"]
    points = []
    cumulative = peak = drawdown = 0
    for day, pnl in daily.items():
        cumulative += pnl
        peak = max(peak, cumulative)
        drawdown = min(drawdown, cumulative - peak)
        points.append({"date": day, "realized_pnl": pnl, "cumulative": cumulative})
    return points, (drawdown if points else None)


def _by_weekday(rows: list[sqlite3.Row]) -> list[dict[str, Any]]:
    days = [{"weekday": n, "trades": 0, "closed": 0, "wins": 0, "losses": 0, "realized_pnl": None} for n in range(7)]
    for row in rows:
        day = days[date.fromisoformat(row["date"]).weekday()]  # 0=월 … 6=일
        day["trades"] += 1
        pnl = row["realized_pnl"]
        if row["side"] == "sell" and pnl is not None:
            day["closed"] += 1
            day["wins"] += pnl > 0
            day["losses"] += pnl < 0
            day["realized_pnl"] = (day["realized_pnl"] or 0) + pnl
    return days


def _by_instrument(closed: list[sqlite3.Row]) -> list[dict[str, Any]]:
    groups: dict[str | None, list[sqlite3.Row]] = {}
    for row in closed:
        groups.setdefault(row["instrument_key"], []).append(row)
    items = []
    for key, members in groups.items():
        wins = sum(row["realized_pnl"] > 0 for row in members)
        losses = sum(row["realized_pnl"] < 0 for row in members)
        items.append(
            {
                "name": members[0]["display"] if key is not None else None,
                "closed": len(members),
                "wins": wins,
                "losses": losses,
                "win_rate": _rate(wins, wins + losses),
                "realized_pnl": sum(row["realized_pnl"] for row in members),
                "return_rate": _return_rate(members),
            }
        )
    named = sorted((item for item in items if item["name"] is not None), key=lambda item: item["name"])
    named.sort(key=lambda item: item["realized_pnl"], reverse=True)  # 안정 정렬: 같은 손익은 이름순
    return named + [item for item in items if item["name"] is None]


def _scoped_rows(connection: sqlite3.Connection, lower: str | None, upper: str | None, scope: str) -> list[sqlite3.Row]:
    """기간·범위 안의 거래, 날짜 오름차순·만든 시각 오름차순(통계와 종목 지도가 함께 쓴다)."""
    where, values = date_range(lower, upper)
    where.append(scope_filter(scope))
    return connection.execute(
        "SELECT t.id, t.date, t.side, t.amount, t.realized_pnl, t.instrument_key, "
        f"COALESCE(i.name, t.instrument) AS display FROM trades t {DISPLAY_JOIN} "
        f"WHERE {' AND '.join(where)} ORDER BY {ORDER_ASC}",
        values,
    ).fetchall()


def _closed(rows: list[sqlite3.Row]) -> list[sqlite3.Row]:
    """청산 거래: 실현손익이 적힌 매도."""
    return [row for row in rows if row["side"] == "sell" and row["realized_pnl"] is not None]


def instrument_return_rates(
    connection: sqlite3.Connection, lower: str | None, upper: str | None, scope: str
) -> dict[str | None, float | None]:
    """종목 열쇠 → 실현 수익률. 통계 by_instrument의 return_rate와 같은 계산이다(청산 거래가 있는 종목만)."""
    groups: dict[str | None, list[sqlite3.Row]] = {}
    for row in _closed(_scoped_rows(connection, lower, upper, scope)):
        groups.setdefault(row["instrument_key"], []).append(row)
    return {key: _return_rate(members) for key, members in groups.items()}


def stats(connection: sqlite3.Connection, params: Mapping[str, str]) -> dict[str, Any]:
    lower, upper = bounds(params, with_day=False)
    scope = parse_scope(params)
    rows = _scoped_rows(connection, lower, upper, scope)
    first_date, last_date = overall_dates(connection)

    # 청산 거래: 범위 안의 실현손익이 적힌 매도.
    closed = _closed(rows)
    wins = [row["realized_pnl"] for row in closed if row["realized_pnl"] > 0]
    losses = [row["realized_pnl"] for row in closed if row["realized_pnl"] < 0]
    gross_profit = sum(wins) if wins else None
    gross_loss = sum(losses) if losses else None
    exact_avg_win = Fraction(gross_profit, len(wins)) if wins else None
    exact_avg_loss = Fraction(gross_loss, len(losses)) if losses else None

    best = worst = None
    for row in closed:  # 같은 값이면 앞선 거래를 남긴다(엄격한 비교).
        if best is None or row["realized_pnl"] > best["realized_pnl"]:
            best = row
        if worst is None or row["realized_pnl"] < worst["realized_pnl"]:
            worst = row

    equity, max_drawdown = _equity(closed)
    return {
        "range": {"from": lower, "to": upper, "first_date": first_date, "last_date": last_date},
        "closed": len(closed),
        "wins": len(wins),
        "losses": len(losses),
        "even": len(closed) - len(wins) - len(losses),
        "win_rate": _rate(len(wins), len(wins) + len(losses)),
        "gross_profit": gross_profit,
        "gross_loss": gross_loss,
        "profit_factor": (
            round_ratio(Fraction(gross_profit, -gross_loss))
            if gross_profit is not None and gross_loss is not None
            else None
        ),
        "avg_win": round_won(exact_avg_win) if exact_avg_win is not None else None,
        "avg_loss": round_won(exact_avg_loss) if exact_avg_loss is not None else None,
        # 반올림하기 전의 정확한 평균끼리 나눈다(중간 반올림 없음).
        "payoff_ratio": (
            round_ratio(exact_avg_win / -exact_avg_loss)
            if exact_avg_win is not None and exact_avg_loss is not None
            else None
        ),
        "return_rate": _return_rate(closed),
        "best": _trade_ref(best),
        "worst": _trade_ref(worst),
        "streak": _streak(closed),
        "equity": equity,
        "max_drawdown": max_drawdown,
        "by_weekday": _by_weekday(rows),
        "by_instrument": _by_instrument(closed),
    }


# ── 보유 추정 (이동평균법) ───────────────────────────────────────────


class _Position:
    def __init__(self, name: str, first_date: str) -> None:
        self.name = name
        self.quantity = 0
        self.cost: Fraction | None = Fraction(0)  # None: 금액·단가가 모두 없는 매수가 있어 원가를 모른다
        self.buy_quantity = 0
        self.sell_quantity = 0
        self.first_date = first_date
        self.last_date = first_date
        self.issues: set[str] = set()
        self.adjusted_at: str | None = None

    def rebase(self, row: sqlite3.Row) -> None:
        """증권사 기준점(앱 제보 58): 그날까지의 계산을 버리고 수량·원가를 기준점 값으로 덮는다. 사유도 지운다."""
        self.quantity = row["quantity"]
        self.cost = baseline_cost(row) if row["quantity"] > 0 else Fraction(0)
        self.issues.clear()
        self.adjusted_at = row["date"]

    def apply(self, row: sqlite3.Row) -> None:
        self.last_date = row["date"]
        quantity = row["quantity"]
        if quantity is None:
            self.issues.add("missing_quantity")  # 건너뛴다
            return
        if row["side"] == "buy":
            self.quantity += quantity
            self.buy_quantity += quantity
            if row["amount"] is not None:
                spent: int | None = row["amount"]
            elif row["price"] is not None:
                spent = row["price"] * quantity
            else:
                spent = None
                self.issues.add("missing_price")
            self.cost = None if self.cost is None or spent is None else self.cost + spent
            return
        self.sell_quantity += quantity
        if quantity > self.quantity:
            # 기록된 보유보다 많이 팔았다(앞선 매수 기록이 빠졌다). 0으로 두고 계속한다.
            self.issues.add("sell_exceeds_buy")
            self.quantity = 0
        elif self.cost is not None:
            # 직전 평균 단가 × 판 수량만큼 원가를 뺀다 = 원가 × 남은 수량 ÷ 이전 수량.
            self.cost = self.cost * (self.quantity - quantity) / self.quantity
            self.quantity -= quantity
        else:
            self.quantity -= quantity
        if self.quantity == 0:
            # 다 팔면 원가는 정확히 0이다. 원가를 모르게 만든 매수가 더는 보유분에 없으므로 사유를 지우고
            # 다음 매수부터 다시 계산한다(계약: missing_price).
            self.cost = Fraction(0)
            self.issues.discard("missing_price")

    def json(self) -> dict[str, Any]:
        issues = [issue for issue in _ISSUE_ORDER if issue in self.issues]
        known = self.cost is not None
        return {
            "name": self.name,
            "quantity": self.quantity,
            "avg_price": round_won(self.cost / self.quantity) if known and self.quantity > 0 else None,
            "cost": round_won(self.cost) if known else None,
            "buy_quantity": self.buy_quantity,
            "sell_quantity": self.sell_quantity,
            "first_date": self.first_date,
            "last_date": self.last_date,
            "complete": not issues,
            "issues": issues,
            "adjusted_at": self.adjusted_at,
        }


def positions(connection: sqlite3.Connection, as_of: str | None, scope: str) -> tuple[dict[str, _Position], int]:
    """종목 열쇠 → 이동평균 보유 계산(as_of까지의 거래), 그리고 종목 없는 거래 수. 보유 추정과 종목 지도가 함께 쓴다."""
    where, values = date_range(None, as_of)
    where.append(scope_filter(scope))
    rows = connection.execute(
        "SELECT t.date, t.side, t.quantity, t.price, t.amount, t.instrument_key, "
        f"COALESCE(i.name, t.instrument) AS display FROM trades t {DISPLAY_JOIN} "
        f"WHERE {' AND '.join(where)} ORDER BY {ORDER_ASC}",
        values,
    ).fetchall()

    # 증권사 기준점(계약 0.24.0): 범위와 상관없이 as_of까지의 것을 종목·날짜 순으로.
    pending: dict[str, list[sqlite3.Row]] = {}
    for base in connection.execute(
        "SELECT b.instrument_key, b.date, b.quantity, b.avg_price, b.cost, COALESCE(i.name, b.instrument) AS display "
        "FROM holding_baselines b LEFT JOIN instruments i ON i.name_key = b.instrument_key "
        "WHERE ? IS NULL OR b.date <= ? ORDER BY b.instrument_key, b.date DESC",
        (as_of, as_of),
    ):
        pending.setdefault(base["instrument_key"], []).append(base)  # 끝이 가장 이른 날짜

    found: dict[str, _Position] = {}
    no_instrument = 0

    def settle(key: str, before: str | None) -> None:
        """before보다 이른 날짜(None이면 전부)의 기준점을 차례로 덮는다."""
        queue = pending.get(key)
        while queue and (before is None or queue[-1]["date"] < before):
            base = queue.pop()
            if key not in found:
                found[key] = _Position(base["display"], base["date"])
            found[key].rebase(base)

    for row in rows:
        key = row["instrument_key"]
        if key is None:
            no_instrument += 1
            continue
        settle(key, row["date"])
        if key not in found:
            found[key] = _Position(row["display"], row["date"])
        found[key].apply(row)
    for key in list(pending):
        settle(key, None)
    return found, no_instrument


def _exact_avg(value: Any) -> Fraction:
    """저장된 평균 단가(정수 또는 소수 둘째 자리까지의 REAL)를 정확한 분수로."""
    return Fraction(Decimal(repr(value))) if isinstance(value, float) else Fraction(value)


def baseline_cost(row: sqlite3.Row) -> Fraction:
    """입력 원가가 있으면 그대로, 기존 평균 단가 기준점이면 반올림 전 곱을 쓴다."""
    return Fraction(row["cost"]) if row["cost"] is not None else row["quantity"] * _exact_avg(row["avg_price"])


def holdings(connection: sqlite3.Connection, params: Mapping[str, str]) -> dict[str, Any]:
    scope = parse_scope(params)
    raw_as_of = _given(params, "as_of")
    as_of = parse_date(raw_as_of, "기준 날짜") if raw_as_of is not None else None
    found, no_instrument = positions(connection, as_of, scope)
    items = sorted((position.json() for position in found.values()), key=lambda item: item["name"])
    items.sort(key=lambda item: item["last_date"], reverse=True)
    items.sort(key=lambda item: item["quantity"] == 0)  # 보유 중인 종목 먼저(안정 정렬)
    return {"as_of": as_of, "items": items, "excluded": {"no_instrument": no_instrument}}
