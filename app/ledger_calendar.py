"""기록 있는 달 집계(계약 F10). 사진과 거래는 각각의 날짜로 독립 집계한다."""

from __future__ import annotations

import re
import sqlite3
from collections.abc import Mapping
from typing import Any

from .metadata import invalid, parse_basis


def calendar_months(connection: sqlite3.Connection, params: Mapping[str, str]) -> dict[str, Any]:
    year = params.get("year", "")
    if re.fullmatch(r"[0-9]{4}", year) is None or not 1900 <= int(year) <= 9999:
        raise invalid("연도는 1900부터 9999까지 ASCII 숫자 4자리로 지정해 주세요.")
    basis = parse_basis(params)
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
