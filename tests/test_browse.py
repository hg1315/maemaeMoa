"""달력·통계·종목·태그 계약 테스트."""

import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from moa_testkit import MoaTestCase, requires  # noqa: E402


class EmptyStateTests(MoaTestCase):
    def test_empty_database_reports_zero_and_null(self):
        self.assertEqual(
            self.get_json("/api/stats"),
            {"assets": 0, "instruments": 0, "undated": 0, "needs_review": 0, "latest_date": None},
        )
        self.assertEqual(self.get_json("/api/assets"), {"items": [], "total": 0})
        self.assertEqual(self.get_json("/api/instruments"), {"items": []})
        self.assertEqual(self.get_json("/api/tags"), {"items": []})
        for basis in (None, "record", "upload"):
            params = {"month": "2026-02"}
            if basis:
                params["date_basis"] = basis
            self.assertEqual(self.get_json("/api/calendar", **params), {"days": []}, basis)


class CalendarTests(MoaTestCase):
    def setUp(self):
        super().setUp()
        # 종목·태그·날짜가 여러 개여도 날짜별로 사진 한 장은 한 번만 센다.
        many = {"instruments": ["기아", "현대차", "삼성전자"], "tags": ["장기", "분할매수"]}
        self.a = self.make_asset(dates=["2026-02-02"], **many)
        self.b = self.make_asset(dates=["2026-02-02", "2026-02-03"], **many)
        self.c = self.make_asset(dates=["2026-01-31", "2026-02-01", "2026-03-01"], **many)
        self.d = self.make_asset(**many)
        self.e = self.make_asset(dates=["2026-02-28"])
        self.f = self.make_asset(dates=["2024-02-29"])
        self.g = self.make_asset(dates=["2025-12-31", "2026-01-01"], **many)
        self.everything = [self.a, self.b, self.c, self.d, self.e, self.f, self.g]

    def days(self, month, **params):
        body = self.get_json("/api/calendar", month=month, **params)
        self.assertEqual(set(body), {"days"})
        for day in body["days"]:
            self.assertEqual(set(day), {"date", "count"})
            self.assertIs(type(day["count"]), int)
            self.assertGreater(day["count"], 0, "0건인 날은 생략해야 합니다.")
            self.assertTrue(day["date"].startswith(month + "-"), f"{month} 밖의 날짜: {day['date']}")
        return [(day["date"], day["count"]) for day in body["days"]]

    def test_record_basis_counts_distinct_assets_per_day(self):
        expected = [("2026-02-01", 1), ("2026-02-02", 2), ("2026-02-03", 1), ("2026-02-28", 1)]
        self.assertEqual(self.days("2026-02"), expected)
        self.assertEqual(self.days("2026-02", date_basis="record"), expected)

    def test_month_boundaries_do_not_leak(self):
        """날짜 하루 밀림 확인: 월말·월초·연말·윤일이 제 달에만 나온다."""
        self.assertEqual(self.days("2026-01"), [("2026-01-01", 1), ("2026-01-31", 1)])
        self.assertEqual(self.days("2026-03"), [("2026-03-01", 1)])
        self.assertEqual(self.days("2025-12"), [("2025-12-31", 1)])
        self.assertEqual(self.days("2024-02"), [("2024-02-29", 1)])
        for empty in ("2026-04", "2025-11", "2024-03", "2024-01", "2025-02", "2027-02"):
            with self.subTest(empty):
                self.assertEqual(self.days(empty), [])

    def test_calendar_day_count_matches_date_search(self):
        for month in ("2026-01", "2026-02", "2026-03", "2025-12", "2024-02"):
            for day, count in self.days(month):
                with self.subTest(day):
                    self.assertEqual(self.search(date=day)["total"], count)

    def test_upload_basis_counts_each_asset_once_on_its_upload_date(self):
        per_day = Counter(asset["upload_date"] for asset in self.everything)
        months = sorted({day[:7] for day in per_day})
        for month in months:
            with self.subTest(month):
                expected = sorted((day, count) for day, count in per_day.items() if day.startswith(month))
                self.assertEqual(self.days(month, date_basis="upload"), expected)
        # 기록 날짜가 있는 달이어도 업로드 기준으로는 비어 있다
        for month in ("2026-02", "2024-02", "2025-12"):
            if month not in months:
                self.assertEqual(self.days(month, date_basis="upload"), [])
        # 반대로 올린 달은 기록 기준으로 비어 있다
        for month in months:
            if month not in ("2026-01", "2026-02", "2026-03", "2025-12", "2024-02"):
                self.assertEqual(self.days(month), [])

    def test_calendar_follows_edits_and_deletes(self):
        self.patch_ok(self.a["id"], {"dates": ["2026-02-03", "2026-02-14"]})
        self.assertEqual(
            self.days("2026-02"),
            [("2026-02-01", 1), ("2026-02-02", 1), ("2026-02-03", 2), ("2026-02-14", 1), ("2026-02-28", 1)],
        )
        self.assertEqual(self.client.delete(f"/api/assets/{self.b['id']}").status_code, 200)
        self.assertEqual(
            self.days("2026-02"),
            [("2026-02-01", 1), ("2026-02-03", 1), ("2026-02-14", 1), ("2026-02-28", 1)],
        )

    def test_invalid_month_or_basis_is_422(self):
        for params in (
            {"month": "2026-13"}, {"month": "2026-00"}, {"month": "2026-2"}, {"month": "202602"},
            {"month": "2026-02-01"}, {"month": "2026/02"}, {"month": "26-02"}, {"month": "abcd-ef"},
            {"month": "2월"}, {"month": "２０２６-０２"}, {"month": "2026-02 "}, {"month": "0000-01"},
            {"month": "2026-02", "date_basis": "created"}, {"month": "2026-02", "date_basis": "UPLOAD"},
        ):
            with self.subTest(str(params)):
                self.assert_error(self.client.get("/api/calendar", params=params), 422, str(params))


class StatsTests(MoaTestCase):
    def setUp(self):
        super().setUp()
        self.a = self.make_asset(dates=["2026-02-02"], instruments=["기아", "현대차"], tags=["장기"], status="confirmed")
        self.b = self.make_asset(dates=["2026-03-05", "2026-01-01"], instruments=["기아"], tags=["장기", "단타"])
        self.c = self.make_asset(instruments=["NAVER"])
        self.d = self.make_asset()

    def stats(self):
        body = self.get_json("/api/stats")
        self.assertEqual(set(body), {"assets", "instruments", "undated", "needs_review", "latest_date"})
        for key in ("assets", "instruments", "undated", "needs_review"):
            self.assertIs(type(body[key]), int, key)
        return body

    def test_stats_count_assets_not_links(self):
        self.assertEqual(
            self.stats(),
            {"assets": 4, "instruments": 3, "undated": 2, "needs_review": 3, "latest_date": "2026-03-05"},
        )

    def test_stats_agree_with_filtered_lists(self):
        stats = self.stats()
        self.assertEqual(stats["assets"], self.search()["total"])
        self.assertEqual(stats["undated"], self.search(status="undated")["total"])
        self.assertEqual(stats["needs_review"], self.search(status="needs_review")["total"])
        self.assertEqual(stats["instruments"], len(self.get_json("/api/instruments")["items"]))

    def test_stats_follow_confirmation_and_date_edits(self):
        self.patch_ok(self.d["id"], {"status": "confirmed"})
        stats = self.stats()
        self.assertEqual((stats["needs_review"], stats["undated"]), (2, 2), "확인 처리는 날짜 없음과 별개다.")
        self.patch_ok(self.c["id"], {"dates": ["2026-04-01"]})
        stats = self.stats()
        self.assertEqual((stats["undated"], stats["latest_date"]), (1, "2026-04-01"))
        self.patch_ok(self.c["id"], {"dates": []})
        stats = self.stats()
        self.assertEqual((stats["undated"], stats["latest_date"]), (2, "2026-03-05"))

    def test_stats_follow_deletes(self):
        self.assertEqual(self.client.delete(f"/api/assets/{self.b['id']}").status_code, 200)
        stats = self.stats()
        self.assertEqual(
            (stats["assets"], stats["undated"], stats["needs_review"], stats["latest_date"]),
            (3, 2, 2, "2026-02-02"),
        )
        self.assertEqual(self.client.delete(f"/api/assets/{self.a['id']}").status_code, 200)
        stats = self.stats()
        self.assertEqual((stats["assets"], stats["latest_date"]), (2, None))


class InstrumentListTests(MoaTestCase):
    def setUp(self):
        super().setUp()
        self.a = self.make_asset(dates=["2026-02-02"], instruments=["기아", "현대차"])
        self.b = self.make_asset(dates=["2026-03-05", "2026-01-01"], instruments=["기아"])
        self.c = self.make_asset(instruments=["NAVER"])
        self.d = self.make_asset(dates=["2026-02-02"], instruments=["삼성전자"])
        self.e = self.make_asset(instruments=["KODEX 레버리지"])
        self.f = self.make_asset(dates=["2026-06-01"])   # 종목 없는 사진은 어느 종목에도 잡히지 않는다

    def items(self):
        body = self.get_json("/api/instruments")
        self.assertEqual(set(body), {"items"})
        for item in body["items"]:
            self.assertEqual(set(item), {"name", "count", "latest_date", "category"})   # category: F23
            self.assertIs(type(item["count"]), int)
        return [(item["name"], item["count"], item["latest_date"]) for item in body["items"]]

    def test_instruments_list_counts_and_latest_dates_in_order(self):
        """정렬: latest_date 내림차순(null 맨 뒤), 그다음 이름."""
        self.assertEqual(
            self.items(),
            [
                ("기아", 2, "2026-03-05"),
                ("삼성전자", 1, "2026-02-02"),
                ("현대차", 1, "2026-02-02"),
                ("KODEX 레버리지", 1, None),
                ("NAVER", 1, None),
            ],
        )

    def test_category_field_and_filter(self):
        """F23: 종목마다 category(stock|etf), category=stock|etf로 거르기, 모르는 값 422."""
        body = self.get_json("/api/instruments")
        cats = {item["name"]: item["category"] for item in body["items"]}
        self.assertEqual(cats["KODEX 레버리지"], "etf")
        self.assertEqual(cats["기아"], "stock")
        self.assertEqual(cats["NAVER"], "stock")
        etf = self.get_json("/api/instruments?category=etf")["items"]
        self.assertEqual([item["name"] for item in etf], ["KODEX 레버리지"])
        stock = self.get_json("/api/instruments?category=stock")["items"]
        self.assertEqual(len(stock), len(body["items"]) - 1)
        self.assertTrue(all(item["category"] == "stock" for item in stock))
        self.assertEqual(self.client.get("/api/instruments?category=bond").status_code, 422)

    def test_count_matches_instrument_search(self):
        """실자료 시나리오 3: 같은 종목이 여러 사진에 반복된다."""
        for name, count, _ in self.items():
            with self.subTest(name):
                self.assertEqual(self.search(instrument=name)["total"], count)

    def test_same_instrument_twice_on_one_asset_counts_once(self):
        asset = self.make_asset(dates=["2026-07-01"], instruments=["NAVER", "naver", " Naver "])
        self.assertEqual(asset["instruments"], ["NAVER"])
        self.assertIn(("NAVER", 2, "2026-07-01"), self.items())

    @requires("spaceless_names")
    def test_space_variant_on_one_asset_counts_once(self):
        asset = self.make_asset(dates=["2026-07-01"], instruments=["NAVER", "NA VER"])
        self.assertEqual(asset["instruments"], ["NAVER"])
        self.assertIn(("NAVER", 2, "2026-07-01"), self.items())

    def test_list_follows_edits_and_deletes(self):
        # 날짜 보완: null이던 종목이 맨 앞으로 온다
        self.patch_ok(self.c["id"], {"dates": ["2026-05-05"]})
        self.assertEqual(self.items()[0], ("NAVER", 1, "2026-05-05"))
        # 종목 교체: 통째로 바뀐다
        self.patch_ok(self.a["id"], {"instruments": ["삼성전자"]})
        items = self.items()
        self.assertIn(("삼성전자", 2, "2026-02-02"), items)
        self.assertIn(("기아", 1, "2026-03-05"), items)
        # 삭제: 그 사진의 날짜가 latest_date에서 빠진다
        self.assertEqual(self.client.delete(f"/api/assets/{self.b['id']}").status_code, 200)
        self.assertNotIn("2026-03-05", [latest for _, _, latest in self.items()])


class TagListTests(MoaTestCase):
    def setUp(self):
        super().setUp()
        self.a = self.make_asset(tags=["분할매수", "장기"], dates=["2026-02-02"])
        self.b = self.make_asset(tags=["분할매수"])
        self.c = self.make_asset(tags=["분할매수", "단타", "손절"])
        self.d = self.make_asset(tags=["장기"])
        self.e = self.make_asset()

    def items(self):
        body = self.get_json("/api/tags")
        self.assertEqual(set(body), {"items"})
        for item in body["items"]:
            self.assertEqual(set(item), {"name", "count"})
            self.assertIs(type(item["count"]), int)
        return [(item["name"], item["count"]) for item in body["items"]]

    def test_tags_are_sorted_by_count_then_name(self):
        self.assertEqual(self.items(), [("분할매수", 3), ("장기", 2), ("단타", 1), ("손절", 1)])

    def test_count_matches_tag_search(self):
        for name, count in self.items():
            with self.subTest(name):
                self.assertEqual(self.search(tag=name)["total"], count)

    def test_list_follows_edits_and_deletes(self):
        self.patch_ok(self.e["id"], {"tags": ["장기", "장기 ", "손절"]})
        self.assertEqual(self.items(), [("분할매수", 3), ("장기", 3), ("손절", 2), ("단타", 1)])
        self.assertEqual(self.client.delete(f"/api/assets/{self.c['id']}").status_code, 200)
        self.assertEqual(self.items()[:2], [("장기", 3), ("분할매수", 2)])

    def test_tags_and_instruments_are_separate_namespaces(self):
        asset = self.make_asset(tags=["기아"], instruments=["장기"])
        self.assertIn(("기아", 1), self.items())
        self.assertEqual(
            [item["name"] for item in self.get_json("/api/instruments")["items"]], ["장기"]
        )
        self.assert_found([asset], instrument="장기")
        self.assert_found([asset], tag="기아")


if __name__ == "__main__":
    import unittest

    unittest.main()
