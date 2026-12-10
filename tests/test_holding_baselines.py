"""증권사 기준으로 맞추기(보유 기준점) 계약 테스트. 기준: docs/api-contract.md "0.24.0 증권사 기준으로 맞추기".

숫자는 지어낸 작은 값이다. 기대값은 이동평균법으로 손 계산했다.
"""

import sqlite3
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from test_holdings import HoldingsCase, item  # noqa: E402

PATH = "/api/holdings/baselines"
BASELINE_KEYS = {"instrument", "date", "quantity", "avg_price", "cost", "created_at", "updated_at"}


class BaselineCase(HoldingsCase):
    def put_baseline(self, instrument, date, quantity, avg_price):
        response = self.client.put(PATH, json={"instrument": instrument, "date": date, "quantity": quantity,
                                               "avg_price": avg_price})
        self.assertEqual(response.status_code, 200, response.text[:300])
        self.assertEqual(set(response.json()), BASELINE_KEYS)
        return response.json()

    def holding(self, name, **params):
        return {row["name"]: {**row, "issues": sorted(row["issues"])}
                for row in self.holdings(**params)["items"]}[name]


class BaselineCalculationTests(BaselineCase):
    """기아 01-05 매수 10주 1000 / 01-06 매수 5주(금액·단가 없음 → 원가 모름) / 01-06 매도 5주
    → 01-06 기준점 15주 평균 120(원가 1800) / 01-07 매수 5주 1000 → 20주 2800 평균 140 / 01-08 매도 10주 → 10주 1400.
    """

    def setUp(self):
        super().setUp()
        self.buy("2026-01-05", "기아", 10, amount=1000)
        self.buy("2026-01-06", "기아", 5)
        self.sell("2026-01-06", "기아", 5)
        self.buy("2026-01-07", "기아", 5, amount=1000)
        self.sell("2026-01-08", "기아", 10)

    def test_without_baseline_issue_stays(self):
        row = self.holding("기아")
        self.assertEqual((row["quantity"], row["cost"], row["adjusted_at"]), (5, None, None))
        self.assertIn("missing_price", row["issues"])

    def test_baseline_overrides_after_same_day_trades_and_continues(self):
        self.put_baseline("기아", "2026-01-06", 15, 120)
        self.assertEqual(self.holding("기아"),
                         item("기아", 10, 140, 1400, 20, 15, "2026-01-05", "2026-01-08", adjusted_at="2026-01-06"))
        # 기준점 날짜의 거래(01-06 매도 5)는 기준점 앞에 반영되므로 수량은 기준점 그대로다.
        self.assertEqual(self.holding("기아", as_of="2026-01-06")["quantity"], 15)
        self.assertEqual(self.holding("기아", as_of="2026-01-06")["avg_price"], 120)

    def test_as_of_before_baseline_ignores_it(self):
        self.put_baseline("기아", "2026-01-06", 15, 120)
        row = self.holding("기아", as_of="2026-01-05")
        self.assertEqual((row["quantity"], row["cost"], row["adjusted_at"], row["issues"]), (10, 1000, None, []))

    def test_later_baseline_wins_and_decimals(self):
        self.put_baseline("기아", "2026-01-06", 15, 120)
        self.put_baseline("기아", "2026-01-09", 10, 150.5)
        row = self.holding("기아")
        self.assertEqual((row["quantity"], row["cost"], row["avg_price"], row["adjusted_at"]),
                         (10, 1505, 151, "2026-01-09"))

    def test_issue_after_baseline_is_kept(self):
        self.put_baseline("기아", "2026-01-06", 15, 120)
        self.sell("2026-01-09", "기아", 30)
        row = self.holding("기아")
        self.assertEqual((row["quantity"], row["issues"]), (0, ["sell_exceeds_buy"]))

    def test_baseline_only_instrument_and_scope(self):
        self.put_baseline("셀트리온", "2026-01-04", 3, 50)
        expected = item("셀트리온", 3, 50, 150, 0, 0, "2026-01-04", "2026-01-04", adjusted_at="2026-01-04")
        self.assertEqual(self.holding("셀트리온"), expected)
        self.assertEqual(self.holding("셀트리온", scope="confirmed"), expected)
        names = [row["name"] for row in self.holdings(as_of="2026-01-03")["items"]]
        self.assertNotIn("셀트리온", names)

    def test_zero_quantity_baseline(self):
        self.put_baseline("기아", "2026-01-08", 0, 0)
        row = self.holding("기아")
        self.assertEqual((row["quantity"], row["cost"], row["avg_price"], row["issues"]), (0, 0, None, []))

    def test_delete_restores_estimate_and_trades_untouched(self):
        before = self.trades()
        self.put_baseline("기아", "2026-01-06", 15, 120)
        self.assertEqual(self.trades(), before, "지난 거래는 바뀌지 않는다")
        self.assertEqual(self.client.delete(PATH, params={"instrument": "기아", "date": "2026-01-06"}).json(),
                         {"ok": True})
        self.assertIsNone(self.holding("기아")["adjusted_at"])
        self.assertIsNone(self.holding("기아")["cost"])

    def test_map_item_has_adjusted_at(self):
        self.put_baseline("기아", "2026-01-06", 15, 120)
        items = {row["name"]: row for row in self.get_json("/api/instruments/map")["items"]}
        self.assertEqual((items["기아"]["adjusted_at"], items["기아"]["cost"], items["기아"]["avg_price"]),
                         ("2026-01-06", 1400, 140))
        early = {row["name"]: row for row in self.get_json("/api/instruments/map", to="2026-01-05")["items"]}
        self.assertIsNone(early["기아"]["adjusted_at"])


class BaselineApiTests(BaselineCase):
    def test_upsert_list_delete(self):
        self.buy("2026-01-05", "TIGER 200", 1, amount=100)
        first = self.put_baseline("tiger200", "2026-01-06", 4, 25.25)
        self.assertEqual((first["instrument"], first["quantity"], first["avg_price"], first["cost"]),
                         ("TIGER 200", 4, 25.25, 101), "표시 이름은 거래의 표기를 따른다")
        second = self.put_baseline("TIGER 200", "2026-01-06", 5, 30)
        self.assertEqual((second["quantity"], second["avg_price"], second["cost"]), (5, 30, 150))
        self.assertEqual(second["created_at"], first["created_at"])
        self.put_baseline("기아", "2026-01-02", 1, 10)
        self.put_baseline("TIGER 200", "2026-01-01", 1, 10)
        listed = self.get_json(PATH)["items"]
        self.assertEqual([(row["instrument"], row["date"]) for row in listed],
                         [("TIGER 200", "2026-01-01"), ("TIGER 200", "2026-01-06"), ("기아", "2026-01-02")])
        only = self.get_json(PATH, instrument="TIGER 200")["items"]
        self.assertEqual([row["date"] for row in only], ["2026-01-01", "2026-01-06"])
        self.assertEqual(self.client.delete(PATH, params={"instrument": "TIGER 200", "date": "2026-01-06"}).json(),
                         {"ok": True})
        missing = self.client.delete(PATH, params={"instrument": "TIGER 200", "date": "2026-01-06"})
        self.assert_error(missing, 404)
        self.assertEqual(missing.json()["detail"], "보유 기준점을 찾을 수 없습니다.")
        self.assertEqual(self.client.delete(PATH, params={"instrument": "기아"}).status_code, 422)

    def test_validation(self):
        good = {"instrument": "기아", "date": "2026-01-06", "quantity": 1, "avg_price": 10}
        cases = [
            ({**good, "instrument": " "}, "instrument"),
            ({**good, "instrument": None}, "instrument"),
            ({**good, "date": "2026-13-01"}, "date"),
            ({**good, "quantity": -1}, "quantity"),
            ({**good, "quantity": 1.5}, "quantity"),
            ({**good, "quantity": True}, "quantity"),
            ({**good, "quantity": "3"}, "quantity"),
            ({**good, "avg_price": -1}, "avg_price"),
            ({**good, "avg_price": 1.234}, "avg_price"),
            ({**good, "avg_price": 1e30}, "avg_price"),
            ({**good, "avg_price": 10**40}, "avg_price"),
            ({**good, "avg_price": 0}, "avg_price"),
            ({**good, "avg_price": None}, "avg_price"),
            ({**good, "note": "x"}, None),
        ]
        for body, field in cases:
            with self.subTest(body=body):
                response = self.client.put(PATH, json=body)
                self.assertEqual(response.status_code, 422, response.text[:300])
                self.assertEqual(response.json().get("field"), field)
        self.assertEqual(self.get_json(PATH)["items"], [])

    def test_needs_login(self):
        self.forget_cookies()
        for method, kwargs in (
            ("GET", {}),
            ("PUT", {"json": {"instrument": "기아", "date": "2026-01-06", "quantity": 1, "avg_price": 10}}),
            ("DELETE", {"params": {"instrument": "기아", "date": "2026-01-06"}}),
        ):
            with self.subTest(method):
                self.assert_error(self.client.request(method, PATH, **kwargs), 401)

    def test_version_7_database_gets_baseline_table(self):
        self.buy("2026-01-05", "기아", 10, amount=1000)
        self.server.close()
        path = self.data_dir / "moa.sqlite3"
        connection = sqlite3.connect(path, isolation_level=None)
        try:
            connection.execute("DROP TABLE holding_baselines")
            connection.execute("PRAGMA user_version = 7")
        finally:
            connection.close()
        self.server = self.start_server(self.data_dir)
        self.client = self.server.client
        self.assertTrue(self.login().is_success)
        connection = sqlite3.connect(path)
        try:
            self.assertEqual(connection.execute("PRAGMA user_version").fetchone()[0], 8)
        finally:
            connection.close()
        self.assertEqual(self.holding("기아")["cost"], 1000, "거래는 그대로")
        self.assertEqual(self.put_baseline("기아", "2026-01-06", 10, 90)["cost"], 900)
