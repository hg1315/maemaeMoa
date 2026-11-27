"""거래 태그 계약 테스트. 기준: docs/api-contract.md "통계·보유·내보내기 › Trade 추가 필드".

계약 충돌(docs/review.md R5 C-2): `GET /api/tags`는 사진 태그(`{name, count}`, count 내림차순)로도 정의돼 있다.
거래 태그 조항은 `{name, trades}`(trades 내림차순)다. 사진이 없는 상태에서만 확인하고, 항목에 사진 쪽
`count` 키가 함께 있는 것은 허용한다.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from test_ledger import LedgerCase  # noqa: E402


class TradeTagCase(LedgerCase):
    REQUIRES = ("trade_tags",)

    def tagged(self, tags, **fields):
        fields.setdefault("date", "2026-02-02")
        fields.setdefault("side", "buy")
        return self.trade(tags=tags, **fields)


class TradeTagRuleTests(TradeTagCase):
    def test_default_is_empty_list(self):
        trade = self.trade(date="2026-02-02", side="buy")
        self.assertEqual(trade["tags"], [])
        self.assertEqual(self.trades()["items"][0]["tags"], [])

    def test_trim_and_keep_the_first_of_case_or_space_variants_in_order(self):
        trade = self.tagged([" 분할매수 ", "ETF", "분할 매수", "etf", "손절", "  E T F", "분할매수"])
        self.assertEqual(trade["tags"], ["분할매수", "ETF", "손절"])
        self.assertEqual(self.trades()["items"][0]["tags"], ["분할매수", "ETF", "손절"])

    def test_limits(self):
        ten = [f"태그{index}" for index in range(10)]
        self.assertEqual(self.tagged(ten)["tags"], ten)
        self.assertEqual(self.tagged(["가" * 20, "a"])["tags"], ["가" * 20, "a"])
        count = self.trades()["total"]
        for tags in (
            ten + ["태그10"],                # 11개
            ["가" * 21],                     # 21자
            ["가" * 19 + " 나"],             # 공백 포함 21자
            ["a,b"], ["가\n나"], ["가\r\n나"],   # 쉼표·줄바꿈
            [""], ["   "],                   # A54: 1자 미만
            "ETF", [1], [None], [["ETF"]], None,
        ):
            with self.subTest(repr(tags)):
                self.assert_error(
                    self.client.post("/api/trades", json={"date": "2026-02-02", "side": "buy", "tags": tags}), 422,
                    repr(tags),
                )
        self.assertEqual(self.trades()["total"], count)

    def test_patch_replaces_and_omitting_keeps(self):
        trade = self.tagged(["ETF", "장기"])
        response = self.patch_trade(trade["id"], {"note": "메모"})
        self.assertEqual(response.json()["tags"], ["ETF", "장기"])
        response = self.patch_trade(trade["id"], {"tags": ["단타"]})
        self.assertEqual(response.status_code, 200, response.text[:300])
        self.assertEqual(response.json()["tags"], ["단타"])
        self.assertEqual(self.patch_trade(trade["id"], {"tags": []}).json()["tags"], [])
        self.assert_error(self.patch_trade(trade["id"], {"tags": ["a,b"]}), 422)
        self.assertEqual(self.trades()["items"][0]["tags"], [])

    def test_tags_survive_restart(self):
        trade = self.tagged(["ETF"])
        self.server.close()
        self.server = self.start_server(self.data_dir)
        self.client = self.server.client
        self.assertTrue(self.login().is_success)
        self.assertEqual(self.trades()["items"][0]["tags"], ["ETF"])
        self.assertEqual(self.trades()["items"][0]["id"], trade["id"])


class TradeTagFilterTests(TradeTagCase):
    def setUp(self):
        super().setUp()
        self.a = self.tagged(["분할 매수", "ETF"], date="2026-02-01")
        self.b = self.tagged(["ETF"], date="2026-02-02", side="sell")
        self.c = self.tagged(["분할매수 계획"], date="2026-02-03")
        self.d = self.tagged([], date="2026-02-04")

    def test_tag_filter_is_exact_ignoring_case_and_spaces(self):
        for value, expected in (
            ("ETF", [self.b, self.a]),
            ("etf", [self.b, self.a]),
            (" E T F ", [self.b, self.a]),
            ("분할매수", [self.a]),
            ("분할 매수 계획", [self.c]),
            ("분할", []),
            ("TF", []),
            ("없는태그", []),
        ):
            with self.subTest(value):
                body = self.trades(tag=value)
                self.assertEqual([item["id"] for item in body["items"]], [item["id"] for item in expected])
                self.assertEqual(body["total"], len(expected))

    def test_tag_filter_combines_with_others(self):
        self.assertEqual(self.trade_ids(tag="etf", side="buy"), [self.a["id"]])
        self.assertEqual(self.trade_ids(tag="etf", from_="2026-02-02"), [self.b["id"]])

    def test_tag_list_counts_trades(self):
        """많이 쓴 순, 그다음 이름. 사진이 없으므로 사진 쪽 count가 있어도 0이다."""
        response = self.client.get("/api/tags")
        self.assertEqual(response.status_code, 200, response.text[:300])
        items = response.json()["items"]
        for row in items:
            self.assertLessEqual({"name", "trades"}, set(row))
            self.assertLessEqual(set(row), {"name", "trades", "count"}, "계약에 없는 키")
        self.assertEqual([(row["name"], row["trades"]) for row in items],
                         [("ETF", 2), ("분할 매수", 1), ("분할매수 계획", 1)])
        self.patch_trade(self.a["id"], {"tags": []})
        self.client.delete(f"/api/trades/{self.b['id']}")
        self.assertEqual([(row["name"], row["trades"]) for row in self.client.get("/api/tags").json()["items"]],
                         [("분할매수 계획", 1)])


if __name__ == "__main__":
    import unittest

    unittest.main()
