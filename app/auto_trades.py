"""자동 인식이 읽은 거래 행을 원장에 넣는다. 저장·검증·종목 정규화는 app/ledger.py 함수를 그대로 쓴다.

같은 사진을 다시 인식할 때
- 사용자가 고쳤거나(edited) 확인했거나(confirmed) 직접 만든(manual) 거래는 그대로 둔다.
- 고치지 않은 auto·needs_review 거래만 새 결과로 바꾼다.
- 행 열쇠(row_key: 날짜|구분|같은 날·구분 안의 순번)를 analysis_trades에 남겨, 남겨 둔 거래와 같은 행을 또 만들지 않는다.
  사용자가 거래의 날짜를 고쳐도 열쇠는 처음 읽은 행을 가리키므로 중복이 생기지 않는다.
"""

from __future__ import annotations

import logging
import sqlite3
from typing import Any

from . import ledger
from .errors import ApiError

logger = logging.getLogger("moa")

TRADE_FIELDS = ("date", "instrument", "side", "quantity", "price", "amount", "realized_pnl")


def _replaceable(connection: sqlite3.Connection, trade_id: str) -> bool | None:
    """None: 거래가 없다(사용자가 지움). True: 고치지 않은 auto·needs_review. False: 사용자가 정한 거래."""
    row = connection.execute("SELECT status, source, edited FROM trades WHERE id = ?", (trade_id,)).fetchone()
    if row is None:
        return None
    return row["source"] == "auto" and row["status"] == "needs_review" and not row["edited"]


def apply(connection: sqlite3.Connection, seq: int, asset_id: str, rows: list[dict[str, Any]]) -> bool:
    """이 사진의 자동 거래를 rows로 맞춘다. 이번에 거래를 하나라도 만들었으면 True."""
    kept: set[str] = set()
    for key, trade_id in connection.execute(
        "SELECT row_key, trade_id FROM analysis_trades WHERE asset_seq = ?", (seq,)
    ).fetchall():
        state = _replaceable(connection, trade_id)
        if state is False:
            kept.add(key)
            continue
        if state is True:
            ledger.delete_trade(connection, trade_id)
        connection.execute("DELETE FROM analysis_trades WHERE asset_seq = ? AND row_key = ?", (seq, key))

    created = False
    for row in rows:
        if row["row_key"] in kept:
            continue
        payload = {"asset_id": asset_id, **{field: row[field] for field in TRADE_FIELDS}}
        try:
            values = ledger.parse_trade(payload, partial=False)
            trade = ledger.insert_trade(connection, values, source="auto")
        except ApiError:
            # 원장 규칙에 맞지 않는 행은 만들지 않는다(숫자를 고쳐 넣지 않는다).
            logger.info("사진 %s의 거래 행 하나가 원장 규칙에 맞지 않아 건너뛰었습니다.", asset_id)
            continue
        connection.execute(
            "INSERT INTO analysis_trades (asset_seq, row_key, trade_id) VALUES (?, ?, ?)",
            (seq, row["row_key"], trade["id"]),
        )
        created = True
    return created
