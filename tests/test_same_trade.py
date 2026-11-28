"""같은 거래를 두 번 세지 않기 계약 테스트. 기준: docs/api-contract.md "거래와 대시보드 › 같은 거래를 두 번 세지 않기".

갤럭시 앱은 같은 체결 화면을 여러 번 찍어 올린다. 여기서는 가짜 OCR이 같은(또는 장중·마감처럼 조금 다른) 체결 화면 글자를
돌려주게 하고, 바이트가 다른 그림으로 여러 번 올린다(같은 파일이면 중복 업로드로 끝나 인식까지 가지 않는다).
숫자는 모두 지어낸 작은 값이다. 찍은 시각은 기기 토큰으로 올릴 때의 origin.captured_at으로 정한다.
"""

import json
import sys
import time
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from moa_testkit import OK, SUGGESTED_KEYS, TRADE_SCREEN_TEXT, has_feature, unique_png  # noqa: E402
from test_ledger import LedgerCase  # noqa: E402
from test_trade_rows import BUY, SELL, TradeRowCase, screen, values  # noqa: E402

BUY_ROW = ["2026.01.29 100 3 300", "매수 100 3 -"]
SELL_ROW = ["2026.01.28 200 2 400", "매도 - 0 50(14.29%)"]
# 장이 끝난 뒤의 같은 날 같은 종목 매수 한 줄(그날 합계라 수량·금액이 늘었다)
CLOSE_ROW = ["2026.01.29 100 5 500", "매수 100 5 -"]
BUY_CLOSE = {**BUY, "quantity": 5, "amount": 500}
OPEN_SCREEN = TRADE_SCREEN_TEXT                     # 매수 3주 + 매도
CLOSE_SCREEN = screen(CLOSE_ROW, SELL_ROW)          # 매수 5주 + 같은 매도
# 종목 이름이 화면에 없는 체결 화면(머리글에서 종목 줄만 뺐다)
NO_NAME_HEAD = [line for line in TRADE_SCREEN_TEXT.split("\n")[:4] if line != "기아"]
CONTRACT_SUGGESTED = SUGGESTED_KEYS | {"trades", "skipped_rows", "matched_rows", "updated_trades"}
# 장중 3주 → 마감 5주로 바뀐 매수의 updated_trades 항목(계약 81485a2)
BUY_CHANGES = {"quantity": {"from": 3, "to": 5}, "amount": {"from": 300, "to": 500}}


def no_name_screen(*rows):
    return "\n".join(NO_NAME_HEAD + [line for row in rows for line in row])


def next_second():
    """다음 초가 될 때까지 기다린다. 올린 시각(uploaded_at)은 초 단위라 앞뒤를 가르려면 초가 달라야 한다."""
    time.sleep(1.0 - (time.time() % 1.0) + 0.05)


class SameTradeCase(TradeRowCase, LedgerCase):
    REQUIRES = ("analysis", "trade_rows", "same_trade")

    def all_trades(self):
        body = self.get_json("/api/trades", limit=500)
        for trade in body["items"]:
            self.assert_trade_shape(trade)
        self.assertEqual(body["total"], len(body["items"]))
        return body["items"]

    def one(self, trades, **match):
        found = [t for t in trades if all(t[key] == value for key, value in match.items())]
        self.assertEqual(len(found), 1, f"{match}에 맞는 거래가 하나여야 합니다: {[values(t) for t in trades]}")
        return found[0]

    def ids_for(self, asset_id):
        return sorted(t["id"] for t in self.asset_trades(asset_id))

    def totals(self):
        return self.dashboard()["totals"]

    def matched(self, asset):
        return asset["analysis"]["suggested"]["matched_rows"]

    def assert_updates(self, asset, expected):
        """계약 81485a2의 updated_trades(그 Ledger 수정이 들어온 뒤에만 본다)."""
        if has_feature("same_trade_rules"):
            self.assertEqual(asset["analysis"]["suggested"]["updated_trades"], expected)

    def assert_evidence_order(self, trade, expected):
        """계약 81485a2: asset_ids는 붙은 순서이고 다시 인식해도 바뀌지 않는다. 그 수정 전에는 내용만 본다(C-11)."""
        if has_feature("same_trade_rules"):
            self.assertEqual(trade["asset_ids"], expected, "다시 인식해도 근거 순서는 바뀌지 않는다")
        else:
            self.assertCountEqual(trade["asset_ids"], expected)

    def merge(self, trade_id, into):
        return self.client.post(f"/api/trades/{trade_id}/merge", json={"into": into})

    def keep_both(self, trade_id):
        return self.client.post(f"/api/trades/{trade_id}/keep-both")

    # 기기 토큰으로 올리기(찍은 시각을 정하려고)
    def pair_token(self):
        response = self.client.post(
            "/api/devices/pair", json={"username": self.USERNAME, "password": self.PASSWORD, "name": "시험 폰"}
        )
        self.assertEqual(response.status_code, OK, response.text[:300])
        return response.json()["token"]

    def captured(self, token, text, captured_at):
        """토큰으로 origin.captured_at을 붙여 올리고, 인식이 끝난 Asset을 세션으로 다시 읽는다."""
        self.ocr.text = text
        origin = {"app": "M-STOCK", "captured_at": captured_at, "path": "DCIM/Screenshots"}
        saved = dict(self.client.cookies)
        self.client.cookies.clear()
        try:
            response = self.client.post(
                "/api/assets",
                files=[("files", ("Screenshot_20260129_100000_M-STOCK.png", unique_png(), "image/png"))],
                data={"origin": json.dumps(origin)},
                headers={"Authorization": f"Bearer {token}"},
            )
        finally:
            for key, value in saved.items():
                self.client.cookies.set(key, value)
        self.assertEqual(response.status_code, OK, response.text[:300])
        items = response.json()["items"]
        self.assertEqual(len(items), 1, response.text[:300])
        asset = self.get_asset(items[0]["id"])
        self.assertEqual(asset["analysis"]["state"], "done", asset["analysis"])
        self.assertEqual(asset["origin"]["captured_at"], captured_at)
        return asset


# ---------------------------------------------------------------------------
# 완전히 같은 거래: 새로 만들지 않고 근거만 덧붙인다
# ---------------------------------------------------------------------------


class SameScreenTests(SameTradeCase):
    def test_same_screen_three_times_counts_once(self):
        first = self.analyzed(OPEN_SCREEN)
        made = {t["side"]: t for t in self.all_trades()}
        before = self.totals()
        self.assertEqual(self.matched(first), 0)
        second = self.analyzed(OPEN_SCREEN)
        third = self.analyzed(OPEN_SCREEN)
        trades = self.all_trades()
        self.assertCountEqual([values(t) for t in trades], [BUY, SELL], "같은 화면을 올릴 때마다 거래가 늘었습니다.")
        for trade in trades:
            self.assertEqual(trade["id"], made[trade["side"]]["id"], "같은 거래의 id가 바뀌었습니다.")
            self.assertEqual(trade["asset_ids"], [first["id"], second["id"], third["id"]], "근거 캡처는 올린 차례대로 덧붙는다")
            self.assertEqual(trade["asset_id"], first["id"])
            self.assertEqual((trade["source"], trade["status"], trade["conflict_with"]), ("auto", "needs_review", None))
        self.assertEqual((self.matched(second), self.matched(third)), (2, 2), "이미 있는 거래와 같은 행 수")
        expected_ids = sorted(made[side]["id"] for side in made)
        for asset in (first, second, third):
            self.assertEqual(self.ids_for(asset["id"]), expected_ids, "asset_id 조회는 근거에 그 캡처가 든 거래 전부")
        for asset in (first, second, third):
            self.assert_updates(asset, [])   # 값이 바뀐 거래가 없으면 빈 배열
        after = self.totals()
        self.assertEqual(after, before, "합계가 캡처 수만큼 부풀었습니다.")
        self.assertEqual((after["trades"], after["buy_amount"], after["sell_amount"], after["realized_pnl"], after["conflicts"]),
                         (2, 300, 400, 50, 0))

    def test_manual_trade_keeps_and_gains_evidence(self):
        """직접 입력한 거래와 같아도 새로 만들지 않는다. 직접 입력한 거래가 남고 근거만 붙는다."""
        manual = self.trade(date="2026-01-29", side="buy", instrument="기아", quantity=3, price=100, amount=300)
        self.assertEqual((manual["asset_ids"], manual["asset_id"], manual["conflict_with"]), ([], None, None))
        asset = self.analyzed(OPEN_SCREEN)
        trades = self.all_trades()
        self.assertCountEqual([values(t) for t in trades], [BUY, SELL])
        buy = self.one(trades, side="buy")
        self.assertEqual(buy["id"], manual["id"])
        self.assertEqual((buy["source"], buy["status"], buy["asset_ids"], buy["asset_id"], buy["conflict_with"]),
                         ("manual", "confirmed", [asset["id"]], asset["id"], None))
        self.assertEqual(self.one(trades, side="sell")["source"], "auto")
        self.assertEqual(self.matched(asset), 1)

    def test_realized_pnl_is_not_part_of_sameness(self):
        """같은 거래의 기준은 종목·날짜·매수/매도·수량·단가·금액이다(실현손익은 들지 않는다)."""
        manual = self.trade(date="2026-01-28", side="sell", instrument="기아", quantity=2, price=200, amount=400,
                            realized_pnl=None)
        asset = self.analyzed(OPEN_SCREEN)
        sells = [t for t in self.all_trades() if t["side"] == "sell"]
        self.assertEqual([t["id"] for t in sells], [manual["id"]], "실현손익만 다른 행으로 거래를 또 만들었습니다.")
        self.assertEqual(sells[0]["asset_ids"], [asset["id"]])
        self.assertIsNone(sells[0]["realized_pnl"], "직접 입력한(확인된) 거래의 값이 바뀌었습니다.")

    def test_reanalysis_keeps_evidence_and_ids(self):
        first = self.analyzed(OPEN_SCREEN)
        second = self.analyzed(OPEN_SCREEN)
        before = {t["id"]: t for t in self.all_trades()}
        self.reanalyze(first["id"], OPEN_SCREEN)
        self.reanalyze(second["id"], OPEN_SCREEN)
        after = {t["id"]: t for t in self.all_trades()}
        self.assertEqual(set(after), set(before), "다시 인식이 거래를 새로 만들거나 지웠습니다.")
        for trade_id, trade in after.items():
            self.assertEqual(values(trade), values(before[trade_id]))
            self.assert_evidence_order(trade, [first["id"], second["id"]])

    def test_deleting_evidence_keeps_the_trade(self):
        first = self.analyzed(OPEN_SCREEN)
        second = self.analyzed(OPEN_SCREEN)
        self.assertEqual(self.client.delete(f"/api/assets/{first['id']}").status_code, 200)
        trades = self.all_trades()
        self.assertEqual(len(trades), 2)
        for trade in trades:
            self.assertEqual((trade["asset_ids"], trade["asset_id"]), ([second["id"]], second["id"]))
        self.assertEqual(self.asset_trades(first["id"]), [])
        self.assertEqual(self.client.delete(f"/api/assets/{second['id']}").status_code, 200)
        trades = self.all_trades()
        self.assertCountEqual([values(t) for t in trades], [BUY, SELL], "근거가 하나도 안 남아도 거래는 남는다")
        for trade in trades:
            self.assertEqual((trade["asset_ids"], trade["asset_id"]), ([], None))
        self.assertEqual(self.totals()["trades"], 2)


class SuggestedKeyTests(SameTradeCase):
    def test_suggested_has_only_contract_keys(self):
        """계약의 제안값 키: kind·side·dates·date_candidates·instruments·text + trades·skipped_rows·matched_rows."""
        self.analyzed(OPEN_SCREEN)
        suggested = self.analyzed(OPEN_SCREEN)["analysis"]["suggested"]
        self.assertLessEqual(set(suggested), CONTRACT_SUGGESTED,
                             f"계약에 없는 제안값 키: {sorted(set(suggested) - CONTRACT_SUGGESTED)}")


# ---------------------------------------------------------------------------
# 종목·날짜·매수/매도는 같고 값이 다를 때
# ---------------------------------------------------------------------------


class LaterCaptureTests(SameTradeCase):
    """찍은 시각이 없으면 올린 시각으로 앞뒤를 정한다. 나중에 올린 것이 더 나중 캡처다."""

    def test_later_capture_updates_untouched_auto_trade(self):
        first = self.analyzed(OPEN_SCREEN)
        buy = self.one(self.all_trades(), side="buy")
        next_second()   # 올린 시각은 초 단위다. 같은 초에 올린 둘은 앞뒤가 없다(C-10)
        second = self.analyzed(CLOSE_SCREEN)
        trades = self.all_trades()
        self.assertCountEqual([values(t) for t in trades], [BUY_CLOSE, SELL], "장 마감 값으로 바뀌어야 합니다.")
        updated = self.one(trades, side="buy")
        self.assertEqual(updated["id"], buy["id"], "거래를 새로 만들지 말고 값을 바꾼다")
        self.assertEqual((updated["asset_ids"], updated["source"], updated["status"], updated["conflict_with"]),
                         ([first["id"], second["id"]], "auto", "needs_review", None))
        self.assertGreaterEqual(self.matched(second), 1, "같은 매도 행은 이미 있는 거래와 같다")
        self.assert_updates(second, [{"trade_id": buy["id"], "changes": BUY_CHANGES}])
        totals = self.totals()
        self.assertEqual((totals["trades"], totals["buy_amount"], totals["conflicts"]), (2, 500, 0))
        # 예전 캡처를 다시 인식해도 값은 되돌아가지 않는다(더 예전 캡처는 근거만).
        again_first = self.reanalyze(first["id"], OPEN_SCREEN)
        again = self.one(self.all_trades(), side="buy")
        self.assertEqual((values(again), again["id"]), (BUY_CLOSE, buy["id"]))
        self.assert_evidence_order(again, [first["id"], second["id"]])
        self.assert_updates(again_first, [])

    def test_captures_uploaded_together_do_not_flip_on_reanalysis(self):
        """계약 81485a2(C-10): 한 번에 올린 캡처들은 시각이 같다. 나중 것으로 보지 않으므로 다시 인식해도 값이 뒤집히지 않는다."""
        if not has_feature("same_trade_rules"):
            self.skipTest("같은 시각 규칙(계약 81485a2)의 Ledger 수정이 main에 없다")
        self.ocr.by_size = {(24, 24): OPEN_SCREEN, (40, 40): CLOSE_SCREEN}
        body = self.upload_ok([("open.png", unique_png((24, 24))), ("close.png", unique_png((40, 40)))])
        self.assertEqual(len(body["items"]), 2)
        self.assertEqual(len({item["uploaded_at"] for item in body["items"]}), 1, "시험 전제: 한 요청의 캡처는 올린 시각이 같다")
        ids = {item["filename"]: item["id"] for item in body["items"]}
        trades = self.all_trades()
        self.assertEqual(len(trades), 2, [values(t) for t in trades])
        buy = self.one(trades, side="buy")
        self.assertIn(values(buy), (BUY, BUY_CLOSE))
        self.assertCountEqual(buy["asset_ids"], list(ids.values()))
        for name in ("open.png", "close.png", "open.png", "close.png"):
            self.reanalyze(ids[name], "")
            again = self.one(self.all_trades(), side="buy")
            self.assertEqual((again["id"], values(again), again["asset_ids"]), (buy["id"], values(buy), buy["asset_ids"]),
                             f"{name}을 다시 인식했더니 값이나 근거 순서가 바뀌었습니다.")

    def test_confirmed_trade_is_kept_and_new_value_conflicts(self):
        first = self.analyzed(OPEN_SCREEN)
        self.assertEqual(self.client.post("/api/trades/confirm", json={"asset_id": first["id"]}).json(), {"updated": 2})
        kept = self.one(self.all_trades(), side="buy")
        second = self.analyzed(CLOSE_SCREEN)
        trades = self.all_trades()
        self.assertEqual(len(trades), 3, [values(t) for t in trades])
        still = self.one(trades, id=kept["id"])
        self.assertEqual((values(still), still["status"], still["conflict_with"]), (BUY, "confirmed", None),
                         "확인한 거래를 바꿨습니다.")
        extra = self.one(trades, side="buy", quantity=5)
        self.assertEqual(
            (values(extra), extra["source"], extra["status"], extra["asset_ids"], extra["conflict_with"]),
            (BUY_CLOSE, "auto", "needs_review", [second["id"]], kept["id"]),
        )
        sell = self.one(trades, side="sell")
        self.assertEqual((sell["status"], sell["asset_ids"]), ("confirmed", [first["id"], second["id"]]))
        self.assertEqual(self.matched(second), 1)
        totals = self.totals()
        self.assertEqual((totals["trades"], totals["buy_amount"], totals["unconfirmed"], totals["conflicts"]),
                         (3, 800, 1, 1), "값이 다른 거래도 합계에 든다(확인 전 거래와 같다)")
        # 다시 인식해도 값이 다른 거래를 또 만들지 않는다.
        self.reanalyze(second["id"], CLOSE_SCREEN)
        again = self.all_trades()
        self.assertEqual(sorted(t["id"] for t in again), sorted(t["id"] for t in trades))
        self.assertEqual(self.one(again, id=extra["id"])["conflict_with"], kept["id"])

    def test_edited_trade_is_kept_and_new_value_conflicts(self):
        self.analyzed(OPEN_SCREEN)
        buy = self.one(self.all_trades(), side="buy")
        response = self.patch_trade(buy["id"], {"quantity": 4, "amount": 400})
        self.assertEqual(response.status_code, 200, response.text[:300])
        self.analyzed(CLOSE_SCREEN)
        trades = self.all_trades()
        edited = self.one(trades, id=buy["id"])
        self.assertEqual((edited["quantity"], edited["amount"], edited["conflict_with"]), (4, 400, None),
                         "사용자가 고친 거래를 바꿨습니다.")
        extra = self.one(trades, side="buy", quantity=5)
        self.assertEqual((extra["status"], extra["conflict_with"]), ("needs_review", buy["id"]))
        self.assertEqual(self.totals()["conflicts"], 1)


class CaptureTimeTests(SameTradeCase):
    """찍은 시각(origin.captured_at)이 있으면 올린 차례가 아니라 그 시각으로 앞뒤를 정한다."""

    REQUIRES = SameTradeCase.REQUIRES + ("devices",)

    def setUp(self):
        super().setUp()
        self.token = self.pair_token()

    def test_older_capture_only_adds_evidence(self):
        close = self.captured(self.token, CLOSE_SCREEN, "2026-01-29T16:00:00+09:00")
        opening = self.captured(self.token, OPEN_SCREEN, "2026-01-29T10:00:00+09:00")
        trades = self.all_trades()
        self.assertCountEqual([values(t) for t in trades], [BUY_CLOSE, SELL], "예전 캡처가 값을 되돌렸습니다.")
        buy = self.one(trades, side="buy")
        self.assertEqual((buy["asset_ids"], buy["conflict_with"]), ([close["id"], opening["id"]], None))

    def test_later_capture_by_time_updates(self):
        opening = self.captured(self.token, OPEN_SCREEN, "2026-01-29T10:00:00+09:00")
        close = self.captured(self.token, CLOSE_SCREEN, "2026-01-29T16:00:00+09:00")
        buy = self.one(self.all_trades(), side="buy")
        self.assertEqual((values(buy), buy["asset_ids"]), (BUY_CLOSE, [opening["id"], close["id"]]))
        self.assert_updates(close, [{"trade_id": buy["id"], "changes": BUY_CHANGES}])

    def test_same_capture_time_keeps_the_existing_value(self):
        """계약 81485a2: 시각이 같으면 나중 것으로 보지 않고 기존 값을 그대로 둔다."""
        if not has_feature("same_trade_rules"):
            self.skipTest("같은 시각 규칙(계약 81485a2)의 Ledger 수정이 main에 없다")
        first = self.captured(self.token, OPEN_SCREEN, "2026-01-29T15:30:00+09:00")
        second = self.captured(self.token, CLOSE_SCREEN, "2026-01-29T15:30:00+09:00")
        buy = self.one(self.all_trades(), side="buy")
        self.assertEqual((values(buy), buy["asset_ids"]), (BUY, [first["id"], second["id"]]))
        self.assert_updates(second, [])

    def test_capture_time_wins_over_upload_order(self):
        """웹으로 지금 올린 캡처(찍은 시각 없음 → 올린 시각) 뒤에, 오래전에 찍은 캡처가 늦게 올라와도 예전 것이다."""
        web = self.analyzed(OPEN_SCREEN)
        old = self.captured(self.token, CLOSE_SCREEN, "2026-01-29T16:00:00+09:00")
        buy = self.one(self.all_trades(), side="buy")
        self.assertEqual((values(buy), buy["asset_ids"]), (BUY, [web["id"], old["id"]]),
                         "올린 차례가 아니라 찍은 시각으로 앞뒤를 정한다")


# ---------------------------------------------------------------------------
# 종목 없는 행: 완전히 같을 때만 같은 거래
# ---------------------------------------------------------------------------


class NoInstrumentTests(SameTradeCase):
    def test_identical_rows_without_instrument_are_one_trade(self):
        first = self.analyzed(no_name_screen(BUY_ROW))
        trade = self.one(self.all_trades(), side="buy")
        self.assertEqual(values(trade), {**BUY, "instrument": None}, "시험 전제: 종목 없는 행")
        second = self.analyzed(no_name_screen(BUY_ROW))
        trades = self.all_trades()
        self.assertEqual([t["id"] for t in trades], [trade["id"]], "종목이 둘 다 null이어도 같은 거래다")
        self.assertEqual(trades[0]["asset_ids"], [first["id"], second["id"]])
        self.assertEqual(self.matched(second), 1)

    def test_manual_trade_without_instrument_matches(self):
        manual = self.trade(date="2026-01-29", side="buy", quantity=3, price=100, amount=300)
        asset = self.analyzed(no_name_screen(BUY_ROW))
        trades = self.all_trades()
        self.assertEqual([t["id"] for t in trades], [manual["id"]])
        self.assertEqual(trades[0]["asset_ids"], [asset["id"]])

    def test_different_values_without_instrument_are_separate_trades(self):
        self.analyzed(no_name_screen(BUY_ROW))
        first = self.one(self.all_trades(), side="buy")
        second = self.analyzed(no_name_screen(CLOSE_ROW))       # 더 나중 캡처지만 종목을 모른다
        trades = self.all_trades()
        self.assertCountEqual([values(t) for t in trades],
                              [{**BUY, "instrument": None}, {**BUY_CLOSE, "instrument": None}],
                              "종목 없는 행의 값을 바꾸거나 합쳤습니다(같은 날의 다른 종목일 수 있다).")
        self.assertEqual(values(self.one(trades, id=first["id"])), {**BUY, "instrument": None})
        for trade in trades:
            self.assertIsNone(trade["conflict_with"])
        self.assertEqual(self.matched(second), 0)
        self.assertEqual(self.totals()["conflicts"], 0)

    def test_confirmed_trade_without_instrument_gives_no_conflict(self):
        first = self.analyzed(no_name_screen(BUY_ROW))
        self.client.post("/api/trades/confirm", json={"asset_id": first["id"]})
        self.analyzed(no_name_screen(CLOSE_ROW))
        trades = self.all_trades()
        self.assertEqual(len(trades), 2)
        for trade in trades:
            self.assertIsNone(trade["conflict_with"], "종목 없는 행에는 값이 다른 같은 날 거래 규칙을 쓰지 않는다")
        self.assertEqual(self.totals()["conflicts"], 0)


# ---------------------------------------------------------------------------
# 사용자의 선택: 하나로 합치기 / 둘 다 두기
# ---------------------------------------------------------------------------


class ConflictChoiceTests(SameTradeCase):
    def setUp(self):
        super().setUp()
        self.first = self.analyzed(OPEN_SCREEN)
        self.client.post("/api/trades/confirm", json={"asset_id": self.first["id"]})
        self.kept = self.one(self.all_trades(), side="buy")
        self.second = self.analyzed(CLOSE_SCREEN)
        self.extra = self.one(self.all_trades(), side="buy", quantity=5)
        self.assertEqual(self.extra["conflict_with"], self.kept["id"], "시험 전제: 값이 다른 같은 날 거래")

    def test_merge_into_the_confirmed_trade(self):
        response = self.merge(self.extra["id"], self.kept["id"])
        self.assertEqual(response.status_code, 200, response.text[:300])
        merged = response.json()
        self.assert_trade_shape(merged)
        self.assertEqual(merged["id"], self.kept["id"], "응답은 남는 거래(into)")
        self.assertEqual((values(merged), merged["status"], merged["asset_ids"], merged["conflict_with"]),
                         (BUY, "confirmed", [self.first["id"], self.second["id"]], None))
        trades = self.all_trades()
        self.assertNotIn(self.extra["id"], [t["id"] for t in trades], "합친 거래(id)는 지운다")
        self.assertEqual(self.one(trades, id=self.kept["id"]), merged)
        self.assertEqual(self.patch_trade(self.extra["id"], {"note": "x"}).status_code, 404)
        self.assertIn(self.kept["id"], self.ids_for(self.second["id"]))
        totals = self.totals()
        self.assertEqual((totals["trades"], totals["buy_amount"], totals["conflicts"]), (2, 300, 0))
        # 사용자가 합쳐서 지운 거래는 다시 인식해도 되살리지 않는다.
        for _ in range(2):
            self.reanalyze(self.second["id"], CLOSE_SCREEN)
            self.assertEqual(sorted(t["id"] for t in self.all_trades()), sorted(t["id"] for t in trades),
                             "합친 거래가 다시 인식에서 되살아났습니다.")
        self.assertEqual(self.totals()["conflicts"], 0)

    def test_merge_the_other_way(self):
        response = self.merge(self.kept["id"], self.extra["id"])
        self.assertEqual(response.status_code, 200, response.text[:300])
        merged = response.json()
        self.assertEqual((merged["id"], values(merged)), (self.extra["id"], BUY_CLOSE))
        self.assertEqual(merged["asset_ids"], [self.second["id"], self.first["id"]], "id의 근거를 into에 합친다")
        # A78: 상대 거래가 지워졌으니 conflict_with가 없는 거래를 가리키면 안 된다.
        self.assertIsNone(merged["conflict_with"])
        trades = self.all_trades()
        self.assertNotIn(self.kept["id"], [t["id"] for t in trades])
        self.assertEqual(self.totals()["conflicts"], 0)
        self.reanalyze(self.first["id"], OPEN_SCREEN)
        self.assertEqual(sorted(t["id"] for t in self.all_trades()), sorted(t["id"] for t in trades),
                         "합쳐서 지운 거래가 다시 인식에서 되살아났습니다.")

    def test_merge_errors_change_nothing(self):
        """계약 81485a2: into가 없는 거래면 404, 자기 자신이거나 빠졌으면 422. 없는 id는 공통 규칙대로 404."""
        before = self.all_trades()
        missing = str(uuid.uuid4())
        cases = [
            ("자기 자신으로", self.merge(self.extra["id"], self.extra["id"]), 422),
            ("없는 into", self.merge(self.extra["id"], missing), 404),
            ("없는 id", self.merge(missing, self.kept["id"]), 404),
            ("into 빠짐", self.client.post(f"/api/trades/{self.extra['id']}/merge", json={}), 422),
            ("into가 문자열 아님", self.client.post(f"/api/trades/{self.extra['id']}/merge", json={"into": 5}), 422),
        ]
        for label, response, status in cases:
            with self.subTest(label):
                if label == "없는 into" and not has_feature("same_trade_rules"):
                    self.skipTest("없는 into → 404(계약 81485a2)의 Ledger 수정이 main에 없다")
                self.assert_error(response, status, label)
        self.assertEqual(self.all_trades(), before)

    def test_keep_both(self):
        response = self.keep_both(self.extra["id"])
        self.assertEqual(response.status_code, 200, response.text[:300])
        trades = self.all_trades()
        self.assertEqual(len(trades), 3)
        self.assertIsNone(self.one(trades, id=self.extra["id"])["conflict_with"])
        self.assertEqual(values(self.one(trades, id=self.extra["id"])), BUY_CLOSE)
        self.assertEqual(values(self.one(trades, id=self.kept["id"])), BUY)
        totals = self.totals()
        self.assertEqual((totals["trades"], totals["conflicts"], totals["buy_amount"]), (3, 0, 800))
        # 사용자가 둘 다 맞다고 정했으니 다시 인식해도 또 만들거나 다시 묶지 않는다.
        self.reanalyze(self.second["id"], CLOSE_SCREEN)
        again = self.all_trades()
        self.assertEqual(sorted(t["id"] for t in again), sorted(t["id"] for t in trades))
        self.assertIsNone(self.one(again, id=self.extra["id"])["conflict_with"])
        self.assert_error(self.keep_both(str(uuid.uuid4())), 404, "없는 거래")


# ---------------------------------------------------------------------------
# 사용자가 손댄 거래: 근거 캡처가 여럿이어도 다시 인식이 건드리지 않는다
# ---------------------------------------------------------------------------


class TouchedSharedTradeTests(SameTradeCase):
    def test_deleted_shared_trade_stays_deleted(self):
        first = self.analyzed(OPEN_SCREEN)
        second = self.analyzed(OPEN_SCREEN)
        buy = self.one(self.all_trades(), side="buy")
        self.assertEqual(self.client.delete(f"/api/trades/{buy['id']}").status_code, 200)
        for asset in (first, second, first):
            self.reanalyze(asset["id"], OPEN_SCREEN)
            self.assertEqual([values(t) for t in self.all_trades()], [SELL],
                             "지운 거래가 근거 캡처를 다시 인식할 때 되살아났습니다.")

    def test_edited_shared_trade_is_left_alone(self):
        first = self.analyzed(OPEN_SCREEN)
        second = self.analyzed(OPEN_SCREEN)
        buy = self.one(self.all_trades(), side="buy")
        self.assertEqual(self.patch_trade(buy["id"], {"quantity": 4, "amount": 400}).status_code, 200)
        for asset in (second, first):
            self.reanalyze(asset["id"], OPEN_SCREEN)
            trades = self.all_trades()
            self.assertEqual(len(trades), 2, f"고친 행을 또 만들었습니다: {[values(t) for t in trades]}")
            edited = self.one(trades, id=buy["id"])
            self.assertEqual((edited["quantity"], edited["amount"]), (4, 400))
        self.assertEqual(self.totals()["conflicts"], 0)


if __name__ == "__main__":
    import unittest

    unittest.main()
