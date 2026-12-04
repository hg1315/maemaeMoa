"""기록 있는 달과 월·년 종합 집계(계약 F10). 사진과 거래는 각각의 날짜로 센다."""

from __future__ import annotations

import re
import sqlite3
from collections.abc import Mapping
from typing import Any

from .metadata import invalid


def _parse_year(year: str | None) -> str:
    if year is None or re.fullmatch(r"[0-9]{4}", year) is None or not 1900 <= int(year) <= 9999:
        raise invalid("연도는 1900부터 9999까지 ASCII 숫자 4자리로 지정해 주세요.")
    return year


def calendar_months(connection: sqlite3.Connection, params: Mapping[str, str]) -> dict[str, Any]:
    year = _parse_year(params.get("year"))
    # 생략만 record로 기본 처리하며, 명시적인 빈 문자열은 잘못된 값이다.
    basis = params.get("date_basis", "record")
    if basis not in ("record", "upload"):
        raise invalid("날짜 기준 값이 올바르지 않습니다.")
    # 다음 해를 만들지 않으므로 9999년도 같은 범위 조건으로 처리한다.
    first, last = f"{year}-01-01", f"{year}-12-31"

    if basis == "upload":
        asset_sql = (
            "SELECT substr(upload_date, 1, 7) AS month, COUNT(*) AS assets, 0 AS trades "
            "FROM assets WHERE upload_date >= ? AND upload_date <= ? GROUP BY month"
        )
    else:
        # 하루별 건수를 더하면 같은 사진이 한 달 안에서 중복되므로 사진 식별자로 센다.
        asset_sql = (
            "SELECT substr(date, 1, 7) AS month, COUNT(DISTINCT asset_seq) AS assets, 0 AS trades "
            "FROM asset_dates WHERE date >= ? AND date <= ? GROUP BY month"
        )

    # 사진과 거래를 조인하지 않아 근거 사진 수와 무관하게 거래 한 건을 한 번만 센다.
    # asset_sql은 위 두 고정 SQL 중 하나이며, 요청 값은 모두 바인딩한다.
    rows = connection.execute(
        "SELECT month, SUM(assets) AS assets, SUM(trades) AS trades FROM ("
        f"{asset_sql} UNION ALL "
        "SELECT substr(date, 1, 7) AS month, 0 AS assets, COUNT(*) AS trades "
        "FROM trades WHERE date >= ? AND date <= ? GROUP BY month"
        ") GROUP BY month ORDER BY month",
        (first, last, first, last),
    )
    return {
        "months": [
            {"month": row["month"], "assets": row["assets"], "trades": row["trades"]}
            for row in rows
        ]
    }


# 조인 없이 각각 집계해 사진의 여러 기록일이나 거래의 여러 근거가 건수를 부풀리지 않게 한다.
_OVERVIEW_SOURCES = (
    ("asset_dates", "date", "COUNT(DISTINCT asset_seq) AS record_assets"),
    ("assets", "upload_date", "COUNT(*) AS uploaded_assets"),
    (
        "trades",
        "date",
        "COUNT(*) AS trades, "
        "SUM(CASE WHEN side = 'buy' THEN amount END) AS buy_amount, "
        "SUM(CASE WHEN side = 'sell' THEN amount END) AS sell_amount, "
        "SUM(CASE WHEN side = 'sell' THEN realized_pnl END) AS realized_pnl, "
        "COUNT(CASE WHEN amount IS NULL THEN 1 END) AS missing_amount, "
        "COUNT(CASE WHEN side = 'sell' AND realized_pnl IS NULL THEN 1 END) AS missing_pnl",
    ),
)


def _empty_overview() -> dict[str, Any]:
    return {
        "record_assets": 0,
        "uploaded_assets": 0,
        "trades": 0,
        "buy_amount": None,
        "sell_amount": None,
        "realized_pnl": None,
        "missing_amount": 0,
        "missing_pnl": 0,
    }


def _overview_counts(
    connection: sqlite3.Connection,
    first: str | None,
    last: str | None,
    period_length: int | None,
) -> dict[str, dict[str, Any]]:
    """월·년별로, period_length=None이면 기간 전체를 독립 집계한다."""
    result: dict[str, dict[str, Any]] = {}
    for table, column, aggregates in _OVERVIEW_SOURCES:
        # SQL 식별자·표현식은 모듈 안에서만 정하고, 요청 날짜는 모두 바인딩한다.
        period = f"substr({column}, 1, {period_length})" if period_length is not None else "''"
        where = f" WHERE {column} >= ? AND {column} <= ?" if first is not None else ""
        values = (first, last) if first is not None else ()
        group = " GROUP BY period" if period_length is not None else ""
        rows = connection.execute(
            f"SELECT {period} AS period, {aggregates} FROM {table}{where}{group}", values
        )
        for row in rows:
            bucket = result.setdefault(row["period"], _empty_overview())
            bucket.update({key: row[key] for key in row.keys() if key != "period"})
    return result


def calendar_overview(connection: sqlite3.Connection, params: Mapping[str, str]) -> dict[str, Any]:
    unit = params.get("unit", "month")
    if unit not in ("month", "year"):
        raise invalid("집계 단위는 month 또는 year로 지정해 주세요.")

    year = None
    if unit == "month":
        year = _parse_year(params.get("year"))
    elif "year" in params:
        # 연도별 보기는 유효한 year를 지정해도 전체 기간을 반환하지만 잘못된 값은 거부한다.
        _parse_year(params.get("year"))
    first, last = (f"{year}-01-01", f"{year}-12-31") if year is not None else (None, None)

    periods = _overview_counts(connection, first, last, 7 if unit == "month" else 4)
    # 월·년별 건수를 더하면 여러 기간에 기록일이 있는 같은 사진이 중복된다.
    # GROUP BY 없는 집계는 빈 DB에서도 한 행을 반환하며 건수는 0, 통화는 null이다.
    totals = _overview_counts(connection, first, last, None)[""]
    items = [{"period": period, **periods[period]} for period in sorted(periods)]
    if unit == "year":
        # 그해까지(그해 포함) 실현손익 합. 더할 값이 하나도 없으면 null이다.
        cumulative = None
        for item in items:
            if item["realized_pnl"] is not None:
                cumulative = (cumulative or 0) + item["realized_pnl"]
            item["cumulative_realized_pnl"] = cumulative
        items.reverse()
    return {
        "unit": unit,
        "year": int(year) if year is not None else None,
        "totals": totals,
        "items": items,
    }
