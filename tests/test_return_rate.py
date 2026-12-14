"""계약 0.26.0: 수익률은 저장하지 않고 거래·종목·기간의 같은 식으로 계산한다."""

from test_ledger import LedgerCase


class ReturnRateTests(LedgerCase):
    def sell(self, **fields):
        return self.trade(date="2026-01-05", side="sell", instrument="가상종목", **fields)

    def test_single_trade_known_missing_zero_loss_and_rounding(self):
        for amount, pnl, expected in [
            (120, 20, 0.2), (80, -20, -0.2), (100, 0, 0),
            (None, 20, None), (120, None, None), (0, None, None),
            (20, 20, None), (10, 20, None), (0, -20, -1),
            (33, 1, 0.0313), (31, -1, -0.0313),
        ]:
            with self.subTest(amount=amount, pnl=pnl):
                made = self.sell(amount=amount, realized_pnl=pnl)
                self.assertEqual(made["return_rate"], expected)
                self.assertEqual(self.trades()["items"][0]["return_rate"], expected)
        buy = self.trade(date="2026-01-05", side="buy", amount=100)
        self.assertIsNone(buy["return_rate"])

    def test_patch_recomputes_and_does_not_store_supplied_rate(self):
        made = self.sell(amount=120, realized_pnl=20)
        updated = self.patch_trade(made["id"], {"amount": 100}).json()
        self.assertEqual(updated["return_rate"], 0.25)
        updated = self.patch_trade(made["id"], {"realized_pnl": -25}).json()
        self.assertEqual(updated["return_rate"], -0.2)
        self.assertEqual(self.patch_trade(made["id"], {"return_rate": 123}).status_code, 422)
        self.assertEqual(self.trades()["items"][0]["return_rate"], -0.2)
        self.assertIsNone(self.patch_trade(made["id"], {"amount": None}).json()["return_rate"])

    def test_instrument_summary_matches_stats_map_period_and_scope(self):
        self.sell(amount=120, realized_pnl=20)  # 20 / 100
        self.sell(amount=240, realized_pnl=-60, status="needs_review")  # -60 / 300
        self.sell(realized_pnl=7)  # 손익 합계에는 포함, 수익률에는 제외
        self.trade(date="2025-12-01", side="sell", instrument="가상종목", amount=200, realized_pnl=100)
        self.trade(date="2026-01-05", side="buy", instrument="매수전용", amount=100)
        for params, expected in [({}, 0.12), ({"from": "2026-01-01"}, -0.1),
                                 ({"from": "2026-01-01", "scope": "confirmed"}, 0.2)]:
            with self.subTest(params=params):
                dash = self.get_json("/api/dashboard", **params)
                row = next(r for r in dash["by_instrument"] if r["name"] == "가상종목")
                stats = self.get_json("/api/trades/stats", **params)
                mapped = self.get_json("/api/instruments/map", **params)
                self.assertEqual(row["return_rate"], expected)
                self.assertEqual(next(r for r in stats["by_instrument"] if r["name"] == "가상종목")["return_rate"], expected)
                self.assertEqual(next(r for r in mapped["items"] if r["name"] == "가상종목")["return_rate"], expected)
                self.assertIsNone(next(r for r in dash["by_instrument"] if r["name"] == "매수전용")["return_rate"])
        self.assertEqual(row["realized_pnl"], 27, '금액 없는 매도의 손익은 기존 합계에 남는다')
