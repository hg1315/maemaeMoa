"""종목 지도 계약 테스트. 기준: docs/api-contract.md "종목 지도 › GET /api/instruments/map".

숫자는 지어낸 작은 값이다. 기대값은 손으로 계산했고, 같은 종목의 대시보드·보유·통계 값과도 맞는지 본다
(계약: "규칙은 대시보드·통계와 같다", "보유 추정과 같은 계산").
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from test_ledger import LedgerCase  # noqa: E402

ITEM_KEYS = {
    "name", "market", "type", "group", "trades", "buy_amount", "sell_amount", "realized_pnl", "return_rate",
    "quantity", "cost", "avg_price", "complete", "last_date", "category", "adjusted_at",
}
GROUP_NAMES = {"KOSPI 주식", "KOSDAQ 주식", "ETF", "기타"}


class MapCase(LedgerCase):
    REQUIRES = ("instrument_map",)

    def instrument_map(self, **params):
        query = {key.rstrip("_"): value for key, value in params.items()}
        body = self.get_json("/api/instruments/map", **query)
        self.assertEqual(set(body), {"range", "items", "groups", "excluded"})
        self.assertEqual(set(body["range"]), {"from", "to"})
        self.assertEqual(set(body["excluded"]), {"no_instrument"})
        for item in body["items"]:
            self.assertEqual(set(item), ITEM_KEYS, item)
            self.assertIn(item["group"], GROUP_NAMES)
        for group in body["groups"]:
            self.assertEqual(set(group), {"name", "instruments"})
        return body

    def by_name(self, body):
        return {item["name"]: item for item in body["items"]}


class InstrumentMapTests(MapCase):
    """지어낸 거래(만든 순서대로).

    현대자동차(사전의 '현대차' 별칭) 01-04 매수 1주 500
    기아(KOSPI)        01-05 매수 10주 1000 / 01-10 매도 4주 500 손익+100    → 6주 원가600 평균100, 수익률 100÷400
    KODEX 200(ETF)    01-06 매수 3주 3000                                   → 3주 원가3000 평균1000
    알테오젠(KOSDAQ)   01-07 매수 2주 400 / 01-08 매도 2주 300 손익-100      → 0주 원가0, 수익률 -100÷400
    미지종목(사전에 없음) 01-09 매수 1주(금액·단가 없음)                    → 원가 모름, complete false
    (종목 없음)        01-03 매도 1주 100 손익+10                            → excluded
    """

    def setUp(self):
        super().setUp()
        self.trade(date="2026-01-04", side="buy", instrument="현대자동차", quantity=1, amount=500)
        self.trade(date="2026-01-05", side="buy", instrument="기아", quantity=10, amount=1000)
        self.kia_sell = self.trade(date="2026-01-10", side="sell", instrument="기아", quantity=4, amount=500,
                                   realized_pnl=100)
        self.trade(date="2026-01-06", side="buy", instrument="KODEX 200", quantity=3, amount=3000)
        self.trade(date="2026-01-07", side="buy", instrument="알테오젠", quantity=2, amount=400)
        self.trade(date="2026-01-08", side="sell", instrument="알테오젠", quantity=2, amount=300, realized_pnl=-100)
        self.trade(date="2026-01-09", side="buy", instrument="미지종목", quantity=1)
        self.trade(date="2026-01-03", side="sell", quantity=1, amount=100, realized_pnl=10)

    def test_items_and_order(self):
        body = self.instrument_map()
        self.assertEqual(body["range"], {"from": None, "to": None})
        self.assertEqual(body["excluded"], {"no_instrument": 1})
        self.assertEqual([item["name"] for item in body["items"]],
                         ["KODEX 200", "기아", "현대자동차", "알테오젠", "미지종목"],
                         "원가 내림차순(null은 맨 뒤)")
        items = self.by_name(body)
        self.assertEqual(
            {k: items["기아"][k] for k in ITEM_KEYS},
            {"name": "기아", "market": "KOSPI", "type": "stock", "group": "KOSPI 주식", "trades": 2,
             "buy_amount": 1000, "sell_amount": 500, "realized_pnl": 100, "return_rate": 0.25,
             "quantity": 6, "cost": 600, "avg_price": 100, "complete": True, "last_date": "2026-01-10",
             "category": "stock", "adjusted_at": None},
        )
        self.assertEqual(
            {k: items["KODEX 200"][k] for k in ("group", "trades", "buy_amount", "sell_amount", "realized_pnl",
                                                 "return_rate", "quantity", "cost", "avg_price", "complete")},
            {"group": "ETF", "trades": 1, "buy_amount": 3000, "sell_amount": None, "realized_pnl": None,
             "return_rate": None, "quantity": 3, "cost": 3000, "avg_price": 1000, "complete": True},
        )
        self.assertEqual(
            {k: items["알테오젠"][k] for k in ("market", "group", "realized_pnl", "return_rate", "quantity", "cost",
                                                "avg_price")},
            {"market": "KOSDAQ", "group": "KOSDAQ 주식", "realized_pnl": -100, "return_rate": -0.25, "quantity": 0,
             "cost": 0, "avg_price": None},
        )
        self.assertEqual(
            {k: items["현대자동차"][k] for k in ("market", "type", "group", "quantity", "cost")},
            {"market": "KOSPI", "type": "stock", "group": "KOSPI 주식", "quantity": 1, "cost": 500},
            "사전의 별칭으로도 찾는다",
        )
        self.assertEqual(
            {k: items["미지종목"][k] for k in ("market", "type", "group", "buy_amount", "quantity", "cost",
                                               "avg_price", "complete")},
            {"market": None, "type": None, "group": "기타", "buy_amount": None, "quantity": 1, "cost": None,
             "avg_price": None, "complete": False},
        )

    def test_groups(self):
        groups = self.instrument_map()["groups"]
        self.assertEqual(groups[0], {"name": "KOSPI 주식", "instruments": 2}, "종목 수 내림차순")
        self.assertCountEqual(groups[1:], [{"name": "ETF", "instruments": 1}, {"name": "KOSDAQ 주식", "instruments": 1},
                                           {"name": "기타", "instruments": 1}])

    def test_same_numbers_as_dashboard_holdings_and_stats(self):
        body = self.instrument_map()
        dashboard = {row["name"]: row for row in self.get_json("/api/dashboard")["by_instrument"]}
        holdings = {row["name"]: row for row in self.get_json("/api/holdings")["items"]}
        stats = {row["name"]: row for row in self.get_json("/api/trades/stats")["by_instrument"]}
        for item in body["items"]:
            with self.subTest(item["name"]):
                row = dashboard[item["name"]]
                for key in ("trades", "buy_amount", "sell_amount", "realized_pnl", "last_date"):
                    self.assertEqual(item[key], row[key], key)
                held = holdings[item["name"]]
                for key in ("quantity", "cost", "avg_price", "complete"):
                    self.assertEqual(item[key], held[key], key)
                expected_rate = stats[item["name"]]["return_rate"] if item["name"] in stats else None
                self.assertEqual(item["return_rate"], expected_rate)

    def test_period_and_as_of_to(self):
        """기간 안 거래로 금액을 세고, 보유는 to 기준."""
        body = self.instrument_map(from_="2026-01-06", to="2026-01-07")
        self.assertEqual(body["range"], {"from": "2026-01-06", "to": "2026-01-07"})
        items = self.by_name(body)
        self.assertEqual({k: items["KODEX 200"][k] for k in ("trades", "buy_amount", "quantity", "cost")},
                         {"trades": 1, "buy_amount": 3000, "quantity": 3, "cost": 3000})
        self.assertEqual({k: items["알테오젠"][k] for k in ("trades", "buy_amount", "sell_amount", "quantity", "cost",
                                                           "avg_price")},
                         {"trades": 1, "buy_amount": 400, "sell_amount": None, "quantity": 2, "cost": 400,
                          "avg_price": 200}, "01-08 매도는 기간 밖이고 보유도 to(01-07) 기준")

    def test_scope_confirmed(self):
        self.assertEqual(self.client.patch(f"/api/trades/{self.kia_sell['id']}",
                                           json={"status": "needs_review"}).status_code, 200)
        kia = self.by_name(self.instrument_map(scope="confirmed"))["기아"]
        self.assertEqual({k: kia[k] for k in ("trades", "sell_amount", "realized_pnl", "return_rate", "quantity", "cost")},
                         {"trades": 1, "sell_amount": None, "realized_pnl": None, "return_rate": None, "quantity": 10,
                          "cost": 1000})
        self.assertEqual(self.by_name(self.instrument_map())["기아"]["quantity"], 6, "기본 scope는 all")

    def test_category_field(self):
        """F23: 사전에 있으면 사전 구분, 없으면 ETF·ETN 글자·운용사 상표 규칙, 그 밖은 stock."""
        self.trade(date="2026-01-11", side="buy", instrument="지어낸테마 ETN", quantity=1, amount=100)
        self.trade(date="2026-01-11", side="buy", instrument="KODEX 지어낸테마", quantity=1, amount=100)
        cats = {item["name"]: item["category"] for item in self.instrument_map()["items"]}
        self.assertEqual(cats, {"KODEX 200": "etf", "기아": "stock", "현대자동차": "stock", "알테오젠": "stock",
                                "미지종목": "stock", "지어낸테마 ETN": "etf", "KODEX 지어낸테마": "etf"})

    def test_category_filter(self):
        everything = self.by_name(self.instrument_map())
        etf = self.instrument_map(category="etf")
        self.assertEqual([item["name"] for item in etf["items"]], ["KODEX 200"])
        self.assertEqual(etf["groups"], [{"name": "ETF", "instruments": 1}], "groups도 거른 종목으로 센다")
        self.assertEqual(etf["items"][0], everything["KODEX 200"], "거른 종목의 값은 전체 보기와 같다")
        stock = self.instrument_map(category="stock")
        self.assertEqual([item["name"] for item in stock["items"]], ["기아", "현대자동차", "알테오젠", "미지종목"],
                         "정렬 규칙은 그대로")
        self.assertNotIn("ETF", [group["name"] for group in stock["groups"]])
        self.assertEqual(sum(group["instruments"] for group in stock["groups"]), 4)
        for item in stock["items"]:
            self.assertEqual(item, everything[item["name"]])
        self.assertEqual(self.instrument_map(category="")["items"], self.instrument_map()["items"], "빈 값은 전체")

    def test_category_with_period_and_scope(self):
        body = self.instrument_map(category="stock", from_="2026-01-06", to="2026-01-07", scope="confirmed")
        names = [item["name"] for item in body["items"]]
        self.assertNotIn("KODEX 200", names)
        unfiltered = self.by_name(self.instrument_map(from_="2026-01-06", to="2026-01-07", scope="confirmed"))
        self.assertEqual(body["items"], [unfiltered[name] for name in names])
        self.assertEqual(set(names), {name for name, item in unfiltered.items() if item["category"] == "stock"})

    def test_invalid_query_and_login(self):
        for params in ({"from": "2026-02-30"}, {"to": "2026/01/01"}, {"scope": "auto"}, {"category": "bond"},
                       {"category": "ETF"}, {"category": "all"}):
            with self.subTest(str(params)):
                self.assert_error(self.client.get("/api/instruments/map", params=params), 422)
        self.forget_cookies()
        self.assert_error(self.client.get("/api/instruments/map"), 401)


class EmptyMapTests(MapCase):
    def test_no_trades(self):
        self.assertEqual(self.instrument_map(), {"range": {"from": None, "to": None}, "items": [], "groups": [],
                                                 "excluded": {"no_instrument": 0}})


if __name__ == "__main__":
    import unittest

    unittest.main()
