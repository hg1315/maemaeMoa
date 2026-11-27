"""자동 인식이 읽은 거래 행을 원장에 넣는다. 저장·검증·종목 정규화·상태 읽기는 app/ledger.py 함수를 쓴다.

같은 사진을 다시 인식할 때
- 사용자가 손댄 거래는 건드리지 않는다: 고친 것(edited), 확인한 것(confirmed), 지운 것.
- 손대지 않은 auto·needs_review 거래는 같은 행이 다시 읽히면 그 거래를 새 값으로 고친다(거래 id 유지,
  ledger.refresh_auto_trade). 새 결과에 그 행이 없으면 지운다.
- 행 열쇠(row_key: 날짜|구분|같은 날·구분 안의 순번)를 analysis_trades에 남겨, 남겨 둔 거래와 같은 행을 또 만들지 않는다.
  사용자가 거래의 날짜를 고쳐도 열쇠는 처음 읽은 행을 가리키므로 중복이 생기지 않는다.
  사용자가 지운 거래의 열쇠도 남겨 두어(거래 id는 이미 없는 채로) 그 행을 되살리지 않는다.
"""

from __future__ import annotations

import logging
import sqlite3
from typing import Any

from . import ledger
from .errors import ApiError

logger = logging.getLogger("moa")

TRADE_FIELDS = ("date", "instrument", "side", "quantity", "price", "amount", "realized_pnl")


def _untouched(flags: dict[str, Any] | None) -> bool:
    """사용자가 손대지 않은 자동 거래인가. 없으면(사용자가 지움) False."""
    return (
        flags is not None
        and flags["source"] == "auto"
        and flags["status"] == "needs_review"
        and not flags["edited"]
    )


def _forget(connection: sqlite3.Connection, seq: int, key: str) -> None:
    connection.execute("DELETE FROM analysis_trades WHERE asset_seq = ? AND row_key = ?", (seq, key))


def apply(connection: sqlite3.Connection, seq: int, asset_id: str, rows: list[dict[str, Any]]) -> bool:
    """이 사진의 자동 거래를 rows로 맞춘다. 이번 결과로 거래를 하나라도 만들거나 고쳤으면 True."""
    kept: set[str] = set()
    refreshable: dict[str, str] = {}
    for key, trade_id in connection.execute(
        "SELECT row_key, trade_id FROM analysis_trades WHERE asset_seq = ?", (seq,)
    ).fetchall():
        if _untouched(ledger.trade_flags(connection, trade_id)):
            refreshable[key] = trade_id
        else:
            kept.add(key)

    applied = False
    seen: set[str] = set()
    for row in rows:
        key = row["row_key"]
        seen.add(key)
        if key in kept:
            continue
        payload = {field: row[field] for field in TRADE_FIELDS}
        if key in refreshable:
            try:
                trade = ledger.refresh_auto_trade(
                    connection, refreshable[key], ledger.parse_trade(payload, partial=True)
                )
            except ApiError:
                # 원장 규칙에 맞지 않는 새 값으로는 고치지 않는다. 예전 값도 새 결과가 아니므로 지운다.
                logger.info("사진 %s의 거래 행 하나가 원장 규칙에 맞지 않아 예전 자동 거래를 지웠습니다.", asset_id)
                ledger.delete_trade(connection, refreshable[key])
                _forget(connection, seq, key)
                continue
            applied = applied or trade is not None
            continue
        try:
            values = ledger.parse_trade({"asset_id": asset_id, **payload}, partial=False)
            trade = ledger.insert_trade(connection, values, source="auto")
        except ApiError:
            # 원장 규칙에 맞지 않는 행은 만들지 않는다(숫자를 고쳐 넣지 않는다).
            logger.info("사진 %s의 거래 행 하나가 원장 규칙에 맞지 않아 건너뛰었습니다.", asset_id)
            continue
        connection.execute(
            "INSERT INTO analysis_trades (asset_seq, row_key, trade_id) VALUES (?, ?, ?)",
            (seq, key, trade["id"]),
        )
        applied = True

    # 새 결과에 없는 행의 손대지 않은 자동 거래는 지운다(새 결과로 바꾼다).
    for key, trade_id in refreshable.items():
        if key not in seen:
            ledger.delete_trade(connection, trade_id)
            _forget(connection, seq, key)
    return applied
