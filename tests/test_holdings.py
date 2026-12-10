"""보유 추정 계약 테스트. 기준: docs/api-contract.md "통계·보유·내보내기 › GET /api/holdings".

숫자는 지어낸 작은 값이다. 원가가 원 단위 정수로 떨어지게 골라 반올림 방식에 기대지 않는다(평균 단가
반올림만 따로 본다). 기대값은 이동평균법으로 손 계산했다.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from test_ledger import LedgerCase  # noqa: E402

ITEM_KEYS = {
    "name", "quantity", "avg_price", "cost", "buy_quantity", "sell_quantity", "first_date", "last_date",
    "complete", "issues", "adjusted_at",
}
ISSUES = {"missing_quantity", "missing_price", "sell_exceeds_buy"}


def item(name, quantity, avg_price, cost, buy_quantity, sell_quantity, first_date, last_date, issues=(),
         adjusted_at=None):
    return {"name": name, "quantity": quantity, "avg_price": avg_price, "cost": cost,
            "buy_quantity": buy_quantity, "sell_quantity": sell_quantity, "first_date": first_date,
            "last_date": last_date, "complete": not issues, "issues": sorted(issues),
            "adjusted_at": adjusted_at}


class HoldingsCase(LedgerCase):
    REQUIRES = ("holdings",)

    def holdings(self, **params):
        body = self.get_json("/api/holdings", **params)
        self.assertEqual(set(body), {"as_of", "items", "excluded"})
        self.assertEqual(set(body["excluded"]), {"no_instrument"})
        for row in body["items"]:
            self.assertEqual(set(row), ITEM_KEYS, "보유 항목에 계약에 없는 값(현재가·평가손익 등)")
            self.assertLessEqual(set(row["issues"]), ISSUES)
            self.assertEqual(row["complete"], not row["issues"], "issues가 있으면 complete: false")
            for key in ("quantity", "buy_quantity", "sell_quantity"):
                self.assertIs(type(row[key]), int, key)
            for key in ("avg_price", "cost"):
                self.assertTrue(row[key] is None or type(row[key]) is int, f"{key}={row[key]!r}")
        return body

    def normalized(self, body):
        """issues 순서는 계약에 없으므로 정렬해서 비교한다."""
        return [{**row, "issues": sorted(row["issues"])} for row in body["items"]]

    def buy(self, date, instrument, quantity, amount=None, price=None, **extra):
        return self.trade(date=date, side="buy", instrument=instrument, quantity=quantity, amount=amount,
                          price=price, **extra)

    def sell(self, date, instrument, quantity, **extra):
        return self.trade(date=date, side="sell", instrument=instrument, quantity=quantity, **extra)


class HoldingsTests(HoldingsCase):
    """종목 여섯 개와 종목 없는 거래 두 건(만든 순서대로).

    기아      01-05 매수 10 금액1000(단가 99는 무시: 금액 우선) / 01-06 매수 10 단가130 금액없음(→1300)
              / 01-07 매도 5 (평균 115 × 5 = 575 차감)                     → 15주, 원가 1725, 평균 115
    하이브    01-05 매수 3 금액300 / 01-06 매도 5(초과) → 0 / 01-07 매수 1 금액120 → 1주, 120, 평균 120
    현대차    01-05 매수 4 금액400 / 01-08 매도 4 → 0 / 01-09 매수 2 금액300 → 2주, 300, 평균 150(재매수)
    LG전자    01-05 매수 10 금액1000 / 01-06 매수 수량없음 금액500(건너뜀) / 01-08 매도 4 → 6주, 600, 평균 100
    SK하이닉스 01-05 매수 5 금액500 / 01-06 매수 5 금액·단가 없음 → 10주, 원가 모름
    셀트리온  01-03 매수 2 금액200 / 01-10 매도 2 → 0주(정리됨), 원가 0
    (없음)    01-05 매수 1 금액10 / 01-08 매도 1
    """

    def setUp(self):
        super().setUp()
        self.buy("2026-01-05", "기아", 10, amount=1000, price=99)
        self.buy("2026-01-06", "기아", 10, price=130)
        self.kia_sell = self.sell("2026-01-07", "기아", 5, amount=700, realized_pnl=125)
        self.buy("2026-01-05", "하이브", 3, amount=300)
        self.sell("2026-01-06", "하이브", 5)
        self.buy("2026-01-07", "하이브", 1, amount=120)
        self.buy("2026-01-05", "현대차", 4, amount=400)
        self.sell("2026-01-08", "현대차", 4)
        self.buy("2026-01-09", "현대차", 2, amount=300)
        self.buy("2026-01-05", "LG전자", 10, amount=1000)
        self.buy("2026-01-06", "LG전자", None, amount=500)
        self.sell("2026-01-08", "LG전자", 4)
        self.buy("2026-01-05", "SK하이닉스", 5, amount=500)
        self.buy("2026-01-06", "SK하이닉스", 5)
        self.buy("2026-01-03", "셀트리온", 2, amount=200)
        self.sell("2026-01-10", "셀트리온", 2)
        self.buy("2026-01-05", None, 1, amount=10)
        self.sell("2026-01-08", None, 1)

    def test_moving_average_and_order(self):
        """정렬: 수량 > 0 먼저, 그다음 last_date 내림차순, 이름. 정리된 종목도 포함한다."""
        body = self.holdings()
        self.assertIsNone(body["as_of"])
        self.assertEqual(body["excluded"], {"no_instrument": 2})
        self.assertEqual(self.normalized(body), [
            item("현대차", 2, 150, 300, 6, 4, "2026-01-05", "2026-01-09"),
            item("LG전자", 6, 100, 600, 10, 4, "2026-01-05", "2026-01-08", ["missing_quantity"]),
            item("기아", 15, 115, 1725, 20, 5, "2026-01-05", "2026-01-07"),
            item("하이브", 1, 120, 120, 4, 5, "2026-01-05", "2026-01-07", ["sell_exceeds_buy"]),
            item("SK하이닉스", 10, None, None, 10, 0, "2026-01-05", "2026-01-06", ["missing_price"]),
            item("셀트리온", 0, None, 0, 2, 2, "2026-01-03", "2026-01-10"),
        ])

    def test_as_of_includes_that_day(self):
        body = self.holdings(as_of="2026-01-06")
        self.assertEqual(body["as_of"], "2026-01-06")
        self.assertEqual(body["excluded"], {"no_instrument": 1})
        self.assertEqual(self.normalized(body), [
            item("LG전자", 10, 100, 1000, 10, 0, "2026-01-05", "2026-01-06", ["missing_quantity"]),
            item("SK하이닉스", 10, None, None, 10, 0, "2026-01-05", "2026-01-06", ["missing_price"]),
            item("기아", 20, 115, 2300, 20, 0, "2026-01-05", "2026-01-06"),
            item("현대차", 4, 100, 400, 4, 0, "2026-01-05", "2026-01-05"),
            item("셀트리온", 2, 100, 200, 2, 0, "2026-01-03", "2026-01-03"),
            item("하이브", 0, None, 0, 3, 5, "2026-01-05", "2026-01-06", ["sell_exceeds_buy"]),
        ])
        self.assertEqual(self.holdings(as_of="2026-01-02"), {"as_of": "2026-01-02", "items": [],
                                                              "excluded": {"no_instrument": 0}})

    def test_scope_confirmed(self):
        self.assertEqual(self.client.patch(f"/api/trades/{self.kia_sell['id']}",
                                           json={"status": "needs_review"}).status_code, 200)
        kia = [row for row in self.holdings(scope="confirmed")["items"] if row["name"] == "기아"]
        self.assertEqual(kia, [item("기아", 20, 115, 2300, 20, 0, "2026-01-05", "2026-01-06")])
        kia = [row for row in self.holdings()["items"] if row["name"] == "기아"]
        self.assertEqual(kia[0]["quantity"], 15, "기본 scope는 all")

    def test_nothing_is_written_back_to_trades(self):
        before = self.trades(limit=500)
        self.holdings()
        self.assertEqual(self.trades(limit=500), before)
        for trade in before["items"]:
            if trade["side"] == "sell":
                self.assertTrue(trade["realized_pnl"] is None or trade["id"] == self.kia_sell["id"],
                                "보유 계산이 실현손익을 써넣었습니다.")


class HoldingsBoundaryTests(HoldingsCase):
    def test_empty(self):
        self.assertEqual(self.holdings(), {"as_of": None, "items": [], "excluded": {"no_instrument": 0}})

    def test_avg_price_is_rounded_to_won(self):
        """계약 101d170: 반올림은 0.5를 0에서 먼 쪽으로(150.5 → 151. 은행가 반올림이면 150)."""
        self.buy("2026-01-05", "가", 3, amount=1000)    # 333.33…
        self.buy("2026-01-05", "나", 3, amount=500)     # 166.66…
        self.buy("2026-01-05", "다", 2, amount=301)     # 150.5
        rows = {row["name"]: (row["avg_price"], row["cost"]) for row in self.holdings()["items"]}
        self.assertEqual(rows, {"가": (333, 1000), "나": (167, 500), "다": (151, 301)})

    def test_names_follow_the_trade_name_rules(self):
        self.buy("2026-01-05", "NAVER", 1, amount=100)
        self.buy("2026-01-06", "naver", 1, amount=200)
        self.assertEqual(self.normalized(self.holdings()), [
            item("NAVER", 2, 150, 300, 2, 0, "2026-01-05", "2026-01-06"),
        ])

    def test_sell_without_any_buy(self):
        self.sell("2026-01-05", "기아", 3, amount=300, realized_pnl=10)
        self.assertEqual(self.normalized(self.holdings()), [
            item("기아", 0, None, 0, 0, 3, "2026-01-05", "2026-01-05", ["sell_exceeds_buy"]),
        ])

    def test_sell_without_quantity_is_skipped(self):
        self.buy("2026-01-05", "기아", 4, amount=400)
        self.sell("2026-01-06", "기아", None, amount=150, realized_pnl=50)
        self.buy("2026-01-07", "기아", 1, amount=100)
        self.assertEqual(self.normalized(self.holdings()), [
            item("기아", 5, 100, 500, 5, 0, "2026-01-05", "2026-01-07", ["missing_quantity"]),
        ])

    def test_same_day_uses_creation_order(self):
        """같은 날은 만든 순서: 매도가 먼저 만들어졌으면 그 시점엔 보유가 없다."""
        self.sell("2026-01-05", "기아", 1)
        self.buy("2026-01-05", "기아", 2, amount=200)
        self.assertEqual(self.normalized(self.holdings()), [
            item("기아", 2, 100, 200, 2, 1, "2026-01-05", "2026-01-05", ["sell_exceeds_buy"]),
        ])

    def test_missing_price_clears_when_the_position_is_closed(self):
        """계약 101d170: 금액·단가 없는 매수가 지금 보유분에 섞여 있을 때만 원가를 모른다.
        수량이 0이 되면 사유를 지우고 그때부터 다시 계산한다. 수량 0인 종목의 cost는 0."""
        self.buy("2026-01-05", "기아", 5)
        self.sell("2026-01-06", "기아", 5)
        self.assertEqual(self.normalized(self.holdings(as_of="2026-01-05")), [
            item("기아", 5, None, None, 5, 0, "2026-01-05", "2026-01-05", ["missing_price"]),
        ])
        self.assertEqual(self.normalized(self.holdings()), [
            item("기아", 0, None, 0, 5, 5, "2026-01-05", "2026-01-06"),
        ])
        self.buy("2026-01-07", "기아", 2, amount=200)
        self.assertEqual(self.normalized(self.holdings()), [
            item("기아", 2, 100, 200, 7, 5, "2026-01-05", "2026-01-07"),
        ])

    def test_overselling_an_unpriced_position_also_resets_the_cost(self):
        self.buy("2026-01-05", "기아", 3)
        self.sell("2026-01-06", "기아", 5)
        self.assertEqual(self.normalized(self.holdings()), [
            item("기아", 0, None, 0, 3, 5, "2026-01-05", "2026-01-06", ["sell_exceeds_buy"]),
        ])

    def test_zero_amount_buy_is_a_known_cost(self):
        """금액 0은 '없음'이 아니다(null과 0은 다르다)."""
        self.buy("2026-01-05", "기아", 2, amount=0)
        self.assertEqual(self.normalized(self.holdings()), [
            item("기아", 2, 0, 0, 2, 0, "2026-01-05", "2026-01-05"),
        ])

    def test_invalid_query_is_422(self):
        for params in ({"as_of": "2026-02-30"}, {"as_of": "2026/01/01"}, {"scope": "auto"}):
            with self.subTest(str(params)):
                self.assert_error(self.client.get("/api/holdings", params=params), 422, str(params))

    def test_needs_login(self):
        self.forget_cookies()
        self.assert_error(self.client.get("/api/holdings"), 401)


if __name__ == "__main__":
    import unittest

    unittest.main()
