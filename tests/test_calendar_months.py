"""F10 GET /api/calendar/months 계약. 구현 참조·기능 감지에 따른 skip 없음."""
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from moa_testkit import MoaTestCase, TRADE_SCREEN_TEXT, unique_png


class CalendarMonthsTests(MoaTestCase):
    def months(self, year, **query):
        response = self.client.get("/api/calendar/months", params={"year": str(year), **query})
        self.assertEqual(response.status_code, 200, response.text[:300])
        self.assert_no_store(response)
        body = response.json()
        self.assertEqual(set(body), {"months"})
        self.assertIsInstance(body["months"], list)
        names = []
        for row in body["months"]:
            self.assertEqual(set(row), {"month", "assets", "trades"})
            self.assertRegex(row["month"], rf"^{year}-(0[1-9]|1[0-2])$")
            for key in ("assets", "trades"):
                self.assertIs(type(row[key]), int)
                self.assertGreaterEqual(row[key], 0)
            self.assertGreater(row["assets"] + row["trades"], 0)
            names.append(row["month"])
        self.assertEqual(names, sorted(set(names)))
        return body["months"]

    def trade(self, date, **extra):
        response = self.client.post("/api/trades", json={"date": date, "side": "buy", **extra})
        self.assertEqual(response.status_code, 200, response.text[:300])
        return response.json()

    def test_empty_database_and_valid_year_endpoints(self):
        for year in (1900, 2001, 9999):
            for basis in ("record", "upload"):
                with self.subTest(year=year, basis=basis):
                    self.assertEqual(self.months(year, date_basis=basis), [])

    def test_authentication_required_with_and_without_owner(self):
        empty = self.start_server()
        self.assert_error(empty.client.get("/api/calendar/months", params={"year": "2001"}), 401)
        self.forget_cookies()
        self.assert_error(self.client.get("/api/calendar/months", params={"year": "2001"}), 401)

    def test_required_ascii_four_digit_year_and_date_basis_validation(self):
        queries = [{}, {"year": ""}, {"year": "1899"}, {"year": "0000"}, {"year": "10000"},
                   {"year": "200"}, {"year": "02001"}, {"year": "+2001"}, {"year": "2001.0"},
                   {"year": " 2001"}, {"year": "2001 "}, {"year": "２００１"}, {"year": "٢٠٠١"}]
        queries += [{"year": "2001", "date_basis": value} for value in ("", "UPLOAD", "created", "trade")]
        for query in queries:
            with self.subTest(query):
                self.assert_error(self.client.get("/api/calendar/months", params=query), 422)

    def test_record_month_counts_distinct_photos_and_direct_trades(self):
        self.make_asset(dates=["2001-01-01", "2001-01-31", "2001-02-01"], instruments=["기아", "NAVER"], tags=["합성"])
        self.make_asset(dates=["2001-02-02"])
        self.make_asset(dates=[])
        self.trade("2001-01-05", status="needs_review")
        self.trade("2001-03-01", status="confirmed")
        expected = [{"month": "2001-01", "assets": 1, "trades": 1},
                    {"month": "2001-02", "assets": 2, "trades": 0},
                    {"month": "2001-03", "assets": 0, "trades": 1}]
        self.assertEqual(self.months(2001), expected)
        self.assertEqual(self.months(2001, date_basis="record"), expected)

    def test_adjacent_years_and_1900_9999_boundaries_do_not_leak(self):
        self.make_asset(dates=["1899-12-31", "1900-01-01", "2000-12-31", "2001-01-01", "9999-12-31"])
        self.trade("1900-12-31")
        self.trade("2000-12-31")
        self.trade("9999-01-01")
        self.assertEqual(self.months(1900), [{"month": "1900-01", "assets": 1, "trades": 0},
                                           {"month": "1900-12", "assets": 0, "trades": 1}])
        self.assertEqual(self.months(2000), [{"month": "2000-12", "assets": 1, "trades": 1}])
        self.assertEqual(self.months(2001), [{"month": "2001-01", "assets": 1, "trades": 0}])
        self.assertEqual(self.months(9999), [{"month": "9999-01", "assets": 0, "trades": 1},
                                           {"month": "9999-12", "assets": 1, "trades": 0}])

    def test_upload_basis_moves_only_photos_not_trade_dates(self):
        assets = [self.make_asset(dates=["2001-01-01", "2001-02-01"]), self.make_asset(dates=[])]
        self.trade("2001-03-01")
        upload_counts = Counter(asset["upload_date"][:7] for asset in assets)
        years = {2001} | {int(month[:4]) for month in upload_counts}
        for year in years:
            expected = {month: {"month": month, "assets": count, "trades": 0}
                        for month, count in upload_counts.items() if month.startswith(f"{year}-")}
            if year == 2001:
                row = expected.setdefault("2001-03", {"month": "2001-03", "assets": 0, "trades": 0})
                row["trades"] = 1
            self.assertEqual(self.months(year, date_basis="upload"), [expected[key] for key in sorted(expected)])
        self.assertEqual(self.months(2001), [{"month": "2001-01", "assets": 1, "trades": 0},
                                           {"month": "2001-02", "assets": 1, "trades": 0},
                                           {"month": "2001-03", "assets": 0, "trades": 1}])

    def test_edits_deletes_and_photo_deletion_leave_real_trade_counts(self):
        asset = self.make_asset(dates=["2001-01-01", "2001-01-02"])
        trade = self.trade("2001-01-01", asset_id=asset["id"])
        self.assertEqual(self.months(2001), [{"month": "2001-01", "assets": 1, "trades": 1}])
        self.patch_ok(asset["id"], {"dates": ["2001-02-01"]})
        self.assertEqual(self.months(2001), [{"month": "2001-01", "assets": 0, "trades": 1},
                                           {"month": "2001-02", "assets": 1, "trades": 0}])
        response = self.client.patch(f"/api/trades/{trade['id']}", json={"date": "2001-02-02"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.months(2001), [{"month": "2001-02", "assets": 1, "trades": 1}])
        self.assertEqual(self.client.delete(f"/api/assets/{asset['id']}").status_code, 200)
        self.assertEqual(self.months(2001), [{"month": "2001-02", "assets": 0, "trades": 1}])
        self.assertEqual(self.client.delete(f"/api/trades/{trade['id']}").status_code, 200)
        self.assertEqual(self.months(2001), [])


class CalendarMonthsAutoTradeTests(MoaTestCase):
    ENV = {"MOA_OCR": "auto"}

    def app_options(self):
        return {"ocr": lambda _path: TRADE_SCREEN_TEXT, "sync_analysis": True}

    def test_auto_and_manual_trades_count_by_trade_date_even_with_different_photo_date(self):
        self.upload_one(unique_png(), metadata={"dates": ["2001-02-03"]})
        response = self.client.post("/api/trades", json={"date": "2026-02-01", "side": "buy"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.get_json("/api/calendar/months", year="2026"),
                         {"months": [{"month": "2026-01", "assets": 0, "trades": 2},
                                     {"month": "2026-02", "assets": 0, "trades": 1}]})
        self.assertEqual(self.get_json("/api/calendar/months", year="2001"),
                         {"months": [{"month": "2001-02", "assets": 1, "trades": 0}]})
