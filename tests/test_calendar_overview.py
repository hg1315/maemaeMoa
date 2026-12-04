"""F10 월·년 종합 보기의 고정 fixture/손계산 계약 기대값. 앱 구현 참조 없음."""
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from moa_testkit import MoaTestCase, TRADE_SCREEN_TEXT


EMPTY = {"record_assets": 0, "uploaded_assets": 0, "trades": 0,
         "buy_amount": None, "sell_amount": None, "realized_pnl": None,
         "missing_amount": 0, "missing_pnl": 0}
COUNTS = ("record_assets", "uploaded_assets", "trades", "missing_amount", "missing_pnl")


def summary(**changes):
    return {**EMPTY, **changes}


def period(name, **changes):
    return {"period": name, **summary(**changes)}


class OverviewCase(MoaTestCase):
    def overview(self, **query):
        response = self.client.get("/api/calendar/overview", params=query)
        self.assertEqual(response.status_code, 200, response.text[:300])
        self.assert_no_store(response)
        body = response.json()
        self.assertEqual(set(body), {"unit", "year", "totals", "items"})
        self.assertIn(body["unit"], ("month", "year"))
        if body["unit"] == "month":
            self.assertIs(type(body["year"]), int)
            self.assertEqual(body["year"], int(query["year"]))
        else:
            self.assertIsNone(body["year"])
        self.assert_summary(body["totals"])
        self.assertIsInstance(body["items"], list)
        names = []
        for item in body["items"]:
            extra = {"period", "cumulative_realized_pnl"} if body["unit"] == "year" else {"period"}
            self.assertEqual(set(item), set(EMPTY) | extra)
            self.assertRegex(item["period"], r"^[0-9]{4}-(0[1-9]|1[0-2])$" if body["unit"] == "month" else r"^[0-9]{4}$")
            self.assert_summary({key: item[key] for key in EMPTY})
            self.assertGreater(item["record_assets"] + item["uploaded_assets"] + item["trades"], 0)
            names.append(item["period"])
        self.assertEqual(names, sorted(set(names), reverse=body["unit"] == "year"))
        return body

    def assert_summary(self, body):
        self.assertEqual(set(body), set(EMPTY))
        for key in COUNTS:
            self.assertIs(type(body[key]), int, key)
            self.assertGreaterEqual(body[key], 0, key)
        for key in ("buy_amount", "sell_amount", "realized_pnl"):
            self.assertTrue(body[key] is None or type(body[key]) is int, f"{key}: {body[key]!r}")

    def trade(self, date, side="buy", **fields):
        response = self.client.post("/api/trades", json={"date": date, "side": side, **fields})
        self.assertEqual(response.status_code, 200, response.text[:300])
        return response.json()


class CalendarOverviewTests(OverviewCase):
    def test_empty_database_defaults_and_null_money(self):
        for year in ("1900", "2001", "9999"):
            with self.subTest(year):
                expected = {"unit": "month", "year": int(year), "totals": summary(), "items": []}
                self.assertEqual(self.overview(year=year), expected)
                self.assertEqual(self.overview(unit="month", year=year), expected)
        self.assertEqual(self.overview(unit="year"), {"unit": "year", "year": None, "totals": summary(), "items": []})

    def test_authentication_required(self):
        empty = self.start_server()
        self.assert_error(empty.client.get("/api/calendar/overview", params={"unit": "year"}), 401)
        self.forget_cookies()
        for query in ({"year": "2001"}, {"unit": "year"}):
            self.assert_error(self.client.get("/api/calendar/overview", params=query), 401)

    def test_invalid_unit_or_year_is_422_and_does_not_mutate_records(self):
        asset = self.make_asset(dates=["2001-01-01"])
        trade = self.trade("2001-01-01")
        queries = [{}, {"unit": "month"}] + [{"unit": value, "year": "2001"} for value in ("", "day", "MONTH", "years")]
        bad_years = ("", "1899", "0000", "10000", "200", "02001", "+2001", "2001.0", " 2001", "2001 ", "２００１", "٢٠٠١")
        queries += [{"unit": unit, "year": value} for unit in ("month", "year") for value in bad_years]
        for query in queries:
            with self.subTest(query):
                self.assert_error(self.client.get("/api/calendar/overview", params=query), 422)
        self.assertEqual(self.get_asset(asset["id"]), asset)
        self.assertEqual(self.get_json("/api/trades")["items"], [trade])

    def seed_summary(self):
        # A는 같은 달 여러 날·서로 다른 달·서로 다른 해에 걸친다. B와 C는 별개 사진이다.
        a = self.make_asset(dates=["2000-12-31", "2001-01-01", "2001-01-31", "2001-02-01"])
        b = self.make_asset(dates=["2001-02-02"])
        c = self.make_asset(dates=[])
        self.trade("2001-01-02", amount=100)
        self.trade("2001-01-03", "sell", realized_pnl=-5, status="needs_review")
        self.trade("2001-02-02", "sell", amount=50)
        self.trade("2001-02-03")
        self.trade("2002-01-01", "sell", amount=0, realized_pnl=0)
        return [a, b, c]

    def test_month_periods_money_missing_counts_and_distinct_year_total(self):
        self.seed_summary()
        self.assertEqual(self.overview(year="2001"), {
            "unit": "month", "year": 2001,
            "totals": summary(record_assets=2, trades=4, buy_amount=100, sell_amount=50, realized_pnl=-5,
                              missing_amount=2, missing_pnl=1),
            "items": [period("2001-01", record_assets=1, trades=2, buy_amount=100, realized_pnl=-5, missing_amount=1),
                      period("2001-02", record_assets=2, trades=2, sell_amount=50, missing_amount=1, missing_pnl=1)],
        })

    def test_year_periods_descend_global_totals_deduplicate_same_photo_across_years(self):
        assets = self.seed_summary()
        uploads = Counter(asset["upload_date"][:4] for asset in assets)
        rows = {
            "2000": period("2000", record_assets=1),
            "2001": period("2001", record_assets=2, trades=4, buy_amount=100, sell_amount=50,
                           realized_pnl=-5, missing_amount=2, missing_pnl=1),
            "2002": period("2002", trades=1, sell_amount=0, realized_pnl=0),
        }
        for year, count in uploads.items():
            rows.setdefault(year, period(year))["uploaded_assets"] = count
        # F27: 그해까지(그해 포함) realized_pnl 합, 더할 값이 없으면 null.
        cumulative = None
        for year in sorted(rows):
            if rows[year]["realized_pnl"] is not None:
                cumulative = (cumulative or 0) + rows[year]["realized_pnl"]
            rows[year]["cumulative_realized_pnl"] = cumulative
        self.assertEqual([rows[year]["cumulative_realized_pnl"] for year in ("2000", "2001", "2002")], [None, -5, -5])
        expected = {"unit": "year", "year": None,
                    "totals": summary(record_assets=2, uploaded_assets=3, trades=5, buy_amount=100, sell_amount=50,
                                      realized_pnl=-5, missing_amount=2, missing_pnl=1),
                    "items": [rows[year] for year in sorted(rows, reverse=True)]}
        self.assertEqual(self.overview(unit="year"), expected)
        # year 단위에서 유효한 year를 줘도 전체 기간이고 응답 year는 null이다.
        self.assertEqual(self.overview(unit="year", year="2001"), expected)

    def test_uploaded_counts_use_upload_date_even_when_photo_is_undated(self):
        assets = [self.make_asset(dates=["1900-01-01", "9999-12-31"]), self.make_asset(dates=[])]
        groups = Counter(asset["upload_date"][:7] for asset in assets)
        for year in {month[:4] for month in groups}:
            expected = [period(month, uploaded_assets=count) for month, count in sorted(groups.items()) if month.startswith(year + "-")]
            self.assertEqual(self.overview(year=year), {"unit": "month", "year": int(year),
                             "totals": summary(uploaded_assets=sum(row["uploaded_assets"] for row in expected)), "items": expected})
        self.assertEqual(self.overview(year="1900")["items"], [period("1900-01", record_assets=1)])
        self.assertEqual(self.overview(year="9999")["items"], [period("9999-12", record_assets=1)])

    def test_zero_money_is_not_null_and_null_fields_have_separate_missing_counts(self):
        self.trade("2001-01-01", amount=0)
        self.trade("2001-01-02", "sell", amount=0, realized_pnl=0)
        self.trade("2001-02-01")
        self.trade("2001-02-02", "sell")
        result = self.overview(year="2001")
        self.assertEqual(result["items"], [
            period("2001-01", trades=2, buy_amount=0, sell_amount=0, realized_pnl=0),
            period("2001-02", trades=2, missing_amount=2, missing_pnl=1),
        ])
        self.assertEqual(result["totals"], summary(trades=4, buy_amount=0, sell_amount=0, realized_pnl=0,
                                                   missing_amount=2, missing_pnl=1))

    def test_edits_and_deletes_refresh_periods_without_losing_or_double_counting_trades(self):
        asset = self.make_asset(dates=["2001-01-01", "2001-01-02"])
        trade = self.trade("2001-01-03", asset_id=asset["id"])
        self.assertEqual(self.overview(year="2001")["items"], [period("2001-01", record_assets=1, trades=1, missing_amount=1)])
        self.patch_ok(asset["id"], {"dates": ["2001-02-01"]})
        self.assertEqual(self.overview(year="2001")["items"], [period("2001-01", trades=1, missing_amount=1), period("2001-02", record_assets=1)])
        self.assertEqual(self.client.patch(f"/api/trades/{trade['id']}", json={"date": "2001-02-02"}).status_code, 200)
        self.assertEqual(self.overview(year="2001")["items"], [period("2001-02", record_assets=1, trades=1, missing_amount=1)])
        self.assertEqual(self.client.delete(f"/api/assets/{asset['id']}").status_code, 200)
        self.assertEqual(self.overview(year="2001")["items"], [period("2001-02", trades=1, missing_amount=1)])
        self.assertEqual(self.client.delete(f"/api/trades/{trade['id']}").status_code, 200)
        self.assertEqual(self.overview(year="2001"), {"unit": "month", "year": 2001, "totals": summary(), "items": []})


class CalendarOverviewAutoTradeTests(OverviewCase):
    ENV = {"MOA_OCR": "auto"}

    def app_options(self):
        return {"ocr": lambda _path: TRADE_SCREEN_TEXT, "sync_analysis": True}

    def test_auto_and_manual_trades_use_real_trade_dates_and_stored_values(self):
        self.upload_one(metadata={"dates": ["2001-01-01"]})
        self.trade("2026-02-01", amount=10)
        # 합성 OCR: 매수 300, 매도 400, 실현손익 +50. 사진 날짜는 2001년이다.
        rows = self.overview(year="2026")["items"]
        expected = {"2026-01": period("2026-01", trades=2, buy_amount=300, sell_amount=400, realized_pnl=50),
                    "2026-02": period("2026-02", trades=1, buy_amount=10)}
        # 업로드일은 테스트 실행일이므로 그 달의 업로드 건수만 별도로 반영한다.
        assets = self.search()["items"]
        for asset in assets:
            month = asset["upload_date"][:7]
            if month.startswith("2026-"):
                expected.setdefault(month, period(month))["uploaded_assets"] += 1
        self.assertEqual(rows, [expected[month] for month in sorted(expected)])
        self.assertEqual(self.overview(year="2001")["items"], [period("2001-01", record_assets=1)])
