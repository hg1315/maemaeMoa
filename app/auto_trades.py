"""자동 인식이 읽은 거래 행을 원장에 넣는다. 저장·검증·종목 정규화·상태 읽기는 app/ledger.py 함수를 쓴다.

같은 거래를 두 번 세지 않는다(계약 "거래와 대시보드 › 같은 거래를 두 번 세지 않기").
갤럭시가 같은 체결 화면을 여러 번 올려도 거래는 하나다. 근거 캡처(trade_assets)만 늘어난다.

행 하나를 정하는 순서
1. 종목·날짜·매수/매도·수량·단가·금액이 모두 같은 거래가 있으면 그 거래의 근거에 이 캡처를 붙인다
   (직접 입력한 거래, 확인한 거래도 같다). matched_rows에 센다.
2. 사용자가 정한 같은 값(ledger.trade_aliases: 고치기 전 값, 합쳐 없어진 값, 지운 값)이 있으면
   그 거래에 근거만 붙인다. 그 거래를 사용자가 지웠으면 다시 만들지 않는다.
3. 종목이 있고 종목·날짜·매수/매도가 같은 거래가 있으면(값이 다르다):
   - 그중 손대지 않은 자동 거래가 하나면 그 거래다. 이 캡처가 그 거래의 값을 읽은 캡처보다 나중이면 값을 이 캡처
     것으로 바꾸고(무엇이 바뀌었는지 updated_trades에 남긴다), 더 예전이거나 시각이 같으면(한 번에 올린 캡처들)
     근거만 붙인다. 같은 시각을 나중으로 보면 다시 인식할 때마다 값이 이 캡처 저 캡처로 뒤집힌다(계약, C-10).
   - 아니면(사용자가 손댄 거래뿐이거나, 손대지 않은 자동 거래가 둘 이상이라 어느 것인지 모르면) 새 거래를 만들고
     conflict_with에 같은 날 거래(손댄 거래를 먼저)의 id를 적는다. 사용자가 합치기 / 둘 다 두기를 고른다.
   종목이 없는 행은 3을 쓰지 않는다(같은 날의 다른 종목일 수 있다).
4. 아니면 새 거래.
한 캡처의 두 행이 같은 거래에 붙지는 않는다(이 캡처가 이미 근거인 거래는 1~3에서 뺀다).

같은 사진을 다시 인식할 때
- 사용자가 손댄 거래는 건드리지 않는다: 고친 것(edited), 확인한 것(confirmed), 합치거나 둘 다 두기를 고른 것, 지운 것.
- 손대지 않은 자동 거래에서는 이 캡처를 근거에서 먼저 뺀 뒤 새 결과로 위 순서를 다시 밟는다. 같은 거래에 다시 붙으면
  원래 자리로 돌아간다(asset_ids 순서는 다시 인식해도 그대로, 계약 C-11).
  다른 캡처가 아직 근거면 거래는 남는다(그 행이 이번에 안 읽혀도). 이 캡처만 근거였던 거래는 같은 행이 다시
  새 거래가 되면 그 거래를 새 값으로 고쳐 쓰고(거래 id 유지), 아니면 지운다.
- 행 열쇠(row_key: 날짜|구분|같은 날·구분 안의 순번)를 analysis_trades에 남겨, 남겨 둔 거래와 같은 행을 또 만들지 않는다.
  사용자가 거래의 날짜를 고쳐도 열쇠는 처음 읽은 행을 가리키므로 중복이 생기지 않는다.
  사용자가 지운 거래의 열쇠도 남겨 두어(거래 id는 이미 없는 채로) 그 행을 되살리지 않는다.
판정은 인식 결과를 반영하는 쓰기 트랜잭션(analysis._finish) 안에서 한다. 사용자의 수정·삭제와 섞이지 않는다.
"""

from __future__ import annotations

import logging
import sqlite3
from dataclasses import dataclass, field
from typing import Any

from . import ledger
from .errors import ApiError

logger = logging.getLogger("moa")

TRADE_FIELDS = ("date", "instrument", "side", "quantity", "price", "amount", "realized_pnl")
# 같은 날 다른 값으로 바꿀 때 무엇이 바뀌었는지 남기는 필드(종목·날짜·구분은 같다)
CHANGED_FIELDS = ("quantity", "price", "amount", "realized_pnl")


@dataclass
class Outcome:
    applied: bool = False  # 거래를 하나라도 만들거나 고치거나 근거를 붙였다
    matched: int = 0  # 이미 있는 거래와 같아서 새로 만들지 않은 행 수(suggested.matched_rows)
    # 더 나중 캡처라 값을 바꾼 거래(suggested.updated_trades): {trade_id, changes: {필드: {from, to}}}
    updated: list[dict[str, Any]] = field(default_factory=list)


def _remember_row(connection: sqlite3.Connection, seq: int, key: str, trade_id: str) -> None:
    connection.execute(
        "INSERT OR REPLACE INTO analysis_trades (asset_seq, row_key, trade_id) VALUES (?, ?, ?)", (seq, key, trade_id)
    )


def _forget(connection: sqlite3.Connection, seq: int, key: str) -> None:
    connection.execute("DELETE FROM analysis_trades WHERE asset_seq = ? AND row_key = ?", (seq, key))


def _newer(moment: str | None, read_at: str | None) -> bool:
    """이 캡처가 거래의 값을 읽은 캡처보다 나중인가. 시각이 같으면 나중이 아니다(한 번에 올린 캡처들, 계약).
    거래의 시각을 모르면 나중으로 본다."""
    if read_at is None:
        return True
    return moment is not None and moment > read_at


class _Run:
    def __init__(self, connection: sqlite3.Connection, seq: int, asset_id: str) -> None:
        self.connection = connection
        self.seq = seq
        self.asset_id = asset_id
        self.moment = ledger.capture_time(connection, seq)
        self.outcome = Outcome()
        self.kept: set[str] = set()
        self.reusable: dict[str, str] = {}  # 행 열쇠 → 이 캡처만 근거였던 손대지 않은 자동 거래 id
        self.exclude: set[int] = set()  # 이 캡처가 이미 근거인 거래와 다시 정할 거래(seq)
        self.positions: dict[int, int] = {}  # 거래 seq → 이 캡처가 근거에서 있던 자리(다시 붙으면 그 자리로)

    def release(self) -> None:
        """지난 결과에서 이 캡처의 몫을 뗀다. 사용자가 손댄 거래와 지운 거래는 그대로 두고 그 행을 건너뛴다."""
        for key, trade_id in self.connection.execute(
            "SELECT row_key, trade_id FROM analysis_trades WHERE asset_seq = ?", (self.seq,)
        ).fetchall():
            state = ledger.trade_state(self.connection, trade_id)
            if not ledger.untouched(state):
                self.kept.add(key)
                continue
            _forget(self.connection, self.seq, key)
            position, remaining = ledger.remove_evidence(self.connection, state["seq"], self.seq)
            if position is not None:
                self.positions[state["seq"]] = position
            if not remaining:
                self.reusable[key] = trade_id
                self.exclude.add(state["seq"])
        self.exclude |= ledger.evidenced_by(self.connection, self.seq)

    def link(self, key: str, state: sqlite3.Row) -> None:
        ledger.add_evidence(self.connection, state["seq"], self.seq, position=self.positions.get(state["seq"]))
        _remember_row(self.connection, self.seq, key, state["id"])
        self.exclude.add(state["seq"])
        self.outcome.applied = True

    def place(self, row: dict[str, Any]) -> None:
        key = row["row_key"]
        if key in self.kept:
            return
        try:
            values = ledger.parse_trade({field: row[field] for field in TRADE_FIELDS}, partial=False)
            ledger.check_side_pnl(values["side"], values["realized_pnl"])
        except ApiError:
            # 원장 규칙에 맞지 않는 행은 만들지 않는다(숫자를 고쳐 넣지 않는다).
            logger.info("사진 %s의 거래 행 하나가 원장 규칙에 맞지 않아 건너뛰었습니다.", self.asset_id)
            return
        signature = ledger.signature_of(values)

        # 1. 완전히 같은 거래
        same = [state for state in ledger.find_exact(self.connection, signature) if state["seq"] not in self.exclude]
        if same:
            self.link(key, same[0])
            ledger.note_reading(self.connection, same[0]["seq"], self.moment)
            self.outcome.matched += 1
            return

        # 2. 사용자가 정한 같은 값
        alias = ledger.find_alias(self.connection, signature)
        if alias is not None:
            state = ledger.trade_state(self.connection, alias)
            if state is None:
                _remember_row(self.connection, self.seq, key, alias)  # 사용자가 지운 거래: 되살리지 않는다
                return
            if state["seq"] not in self.exclude:
                self.link(key, state)
                self.outcome.matched += 1
                return

        # 3. 같은 종목·날짜·구분의 다른 값
        conflict_with = None
        candidates = [
            state for state in ledger.find_same_day(self.connection, signature) if state["seq"] not in self.exclude
        ]
        open_ = [state for state in candidates if ledger.untouched(state)]
        if len(open_) == 1:
            self.follow(key, open_[0], values)
            return
        if candidates:
            touched = [state for state in candidates if not ledger.untouched(state)]
            conflict_with = (touched or candidates)[0]["id"]

        # 4. 새 거래(이 행이 전에 만든 거래가 있으면 그 id로)
        self.create(key, values, conflict_with)

    def follow(self, key: str, state: sqlite3.Row, values: dict[str, Any]) -> None:
        """같은 날 같은 종목의 손대지 않은 자동 거래: 더 나중 캡처면 값을 바꾸고, 아니면 근거만 붙인다."""
        self.link(key, state)
        self.outcome.matched += 1
        if not _newer(self.moment, state["read_at"]):
            return
        before = ledger.get_trade(self.connection, state["id"])
        new_values = {name: values[name] for name in CHANGED_FIELDS}
        try:
            after = ledger.refresh_auto_trade(self.connection, state["id"], new_values)
        except ApiError:
            logger.info("사진 %s의 거래 행 하나가 원장 규칙에 맞지 않아 값을 바꾸지 않았습니다.", self.asset_id)
            return
        if before is None or after is None:
            return
        ledger.set_reading(self.connection, state["id"], self.moment, state["conflict_with"])
        changes = {
            name: {"from": before[name], "to": after[name]} for name in CHANGED_FIELDS if before[name] != after[name]
        }
        if changes:
            self.outcome.updated.append({"trade_id": state["id"], "changes": changes})

    def create(self, key: str, values: dict[str, Any], conflict_with: str | None) -> None:
        reuse = self.reusable.pop(key, None)
        if reuse is not None:
            try:
                ledger.refresh_auto_trade(self.connection, reuse, dict(values))
            except ApiError:
                # 원장 규칙에 맞지 않는 새 값으로는 고치지 않는다. 예전 값도 새 결과가 아니므로 지운다.
                logger.info("사진 %s의 거래 행 하나가 원장 규칙에 맞지 않아 예전 자동 거래를 지웠습니다.", self.asset_id)
                ledger.discard_auto_trade(self.connection, reuse)
                return
            ledger.set_reading(self.connection, reuse, self.moment, conflict_with)
            state = ledger.trade_state(self.connection, reuse)
            assert state is not None
            self.link(key, state)
            return
        try:
            state = ledger.insert_auto_trade(
                self.connection, {**values, "asset_id": self.asset_id}, self.moment, conflict_with
            )
        except ApiError:
            logger.info("사진 %s의 거래 행 하나가 원장 규칙에 맞지 않아 건너뛰었습니다.", self.asset_id)
            return
        _remember_row(self.connection, self.seq, key, state["id"])
        self.exclude.add(state["seq"])
        self.outcome.applied = True

    def finish(self) -> None:
        """새 결과에서 다시 쓰이지 않은, 이 캡처만 근거였던 손대지 않은 자동 거래는 지운다."""
        for trade_id in self.reusable.values():
            ledger.discard_auto_trade(self.connection, trade_id)


def apply(connection: sqlite3.Connection, seq: int, asset_id: str, rows: list[dict[str, Any]]) -> Outcome:
    """이 사진의 자동 거래를 rows로 맞춘다."""
    run = _Run(connection, seq, asset_id)
    run.release()
    for row in rows:
        run.place(row)
    run.finish()
    return run.outcome
