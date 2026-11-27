"""검색 계약 테스트: q, 날짜·기간, date_basis, 정확 일치 필터, 열거 필터, 정렬, 쪽 나누기."""

import sys
import unicodedata
from datetime import date, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from moa_testkit import MAX_FILES, MoaTestCase, requires, unique_png  # noqa: E402


class QueryTextTests(MoaTestCase):
    def setUp(self):
        super().setUp()
        self.by_filename = self.make_asset(filename="needleFile-shot.png")
        self.by_title = self.make_asset(title="needleTitle 정리")
        self.by_note = self.make_asset(note="오늘 본 화면, needleNote 포함")
        self.by_text = self.make_asset(text="본문 가운데 needleText 가 들어 있다")
        self.by_instrument = self.make_asset(instruments=["needleStock", "현대차"])
        self.by_tag = self.make_asset(tags=["needleTag", "장기"])
        self.plain = self.make_asset(
            title="관계없는 사진", note="평범한 메모", text="평범한 본문", instruments=["기아"], tags=["분할매수"]
        )
        self.everything = [
            self.by_filename, self.by_title, self.by_note, self.by_text,
            self.by_instrument, self.by_tag, self.plain,
        ]

    def test_q_searches_each_target_field(self):
        for label, query, expected in (
            ("filename", "needleFile", self.by_filename),
            ("title", "needleTitle", self.by_title),
            ("note", "needleNote", self.by_note),
            ("text", "needleText", self.by_text),
            ("종목명", "needleStock", self.by_instrument),
            ("태그", "needleTag", self.by_tag),
        ):
            with self.subTest(label):
                self.assert_found([expected], q=query)

    def test_q_is_a_partial_match(self):
        self.assert_found([self.by_title], q="dleTit")
        self.assert_found([self.plain], q="계없는")
        self.assert_found([self.plain], q="범한 메")
        self.assert_found([self.plain], q="할매")       # 태그의 일부
        self.assert_found([self.by_instrument], q="대차")  # 종목명의 일부
        self.assert_found([self.by_filename], q="shot.png")
        self.assert_found(
            [self.by_filename, self.by_title, self.by_note, self.by_text, self.by_instrument, self.by_tag],
            q="needle",
        )

    def test_q_ignores_case(self):
        for query, expected in (
            ("NEEDLETITLE", self.by_title),
            ("needletitle", self.by_title),
            ("NeEdLeFiLe", self.by_filename),
            ("needlenote", self.by_note),
            ("NEEDLETEXT", self.by_text),
            ("needlestock", self.by_instrument),
            ("NEEDLETAG", self.by_tag),
        ):
            with self.subTest(query):
                self.assert_found([expected], q=query)

    def test_q_without_match_returns_empty_list(self):
        self.assertEqual(self.search(q="어디에도없는말"), {"items": [], "total": 0})

    def test_q_treats_percent_underscore_and_backslash_literally(self):
        percent = self.make_asset(note="비중%확인")
        self.make_asset(note="비중 재확인")
        underscore = self.make_asset(title="매수_메모")
        self.make_asset(title="매수 메모")
        backslash = self.make_asset(text="경로\\표기")
        self.make_asset(text="경로 표기")
        for query, expected in (
            ("%", [percent]),
            ("비중%확인", [percent]),
            ("중%확", [percent]),
            ("_", [underscore]),
            ("매수_메모", [underscore]),
            ("수_메", [underscore]),
            ("\\", [backslash]),
            ("경로\\표기", [backslash]),
            ("%%", []),
            ("__", []),
            ("비%인", []),
            ("매_메", []),
        ):
            with self.subTest(query):
                self.assert_found(expected, q=query)

    def test_empty_filter_strings_are_ignored(self):
        self.assert_found(
            self.everything,
            q="", date="", from_="", to="", instrument="", tag="", kind="", side="", status="",
        )
        self.assert_found([self.by_title], q="needleTitle", date="", instrument="", kind="", status="")

    def test_empty_paging_and_basis_strings_are_ignored(self):
        """A17: '빈 문자열은 무시'를 limit·offset·date_basis에도 적용한다."""
        self.assert_found(self.everything, limit="", offset="", date_basis="")


class DateFilterTests(MoaTestCase):
    def setUp(self):
        super().setUp()
        self.feb2 = self.make_asset(dates=["2026-02-02"])
        self.multi = self.make_asset(dates=["2026-02-02", "2026-02-10"], instruments=["기아", "현대차"], tags=["장기", "분할매수"])
        self.ends = self.make_asset(dates=["2026-02-01", "2026-02-28"])
        self.march = self.make_asset(dates=["2026-03-01"])
        self.old = self.make_asset(dates=["2024-02-29"])
        self.undated = self.make_asset()
        self.everything = [self.feb2, self.multi, self.ends, self.march, self.old, self.undated]

    def test_date_matches_any_linked_record_date(self):
        """실자료 시나리오 2: 여러 거래일이 있는 사진은 각 날짜에서 찾을 수 있다."""
        for day, expected in (
            ("2026-02-02", [self.feb2, self.multi]),
            ("2026-02-10", [self.multi]),
            ("2026-02-01", [self.ends]),
            ("2026-02-28", [self.ends]),
            ("2024-02-29", [self.old]),
            ("2026-02-05", []),
            ("2026-02-03", []),
            ("2026-02-09", []),
        ):
            with self.subTest(day):
                self.assert_found(expected, date=day)
                self.assert_found(expected, date=day, date_basis="record")

    def test_range_includes_both_ends(self):
        for start, end, expected in (
            ("2026-02-10", "2026-02-10", [self.multi]),
            ("2026-02-02", "2026-02-02", [self.feb2, self.multi]),
            ("2026-02-28", "2026-03-01", [self.ends, self.march]),
            ("2026-02-01", "2026-02-28", [self.feb2, self.multi, self.ends]),
            ("2026-02-11", "2026-02-27", []),
            ("2024-02-29", "2026-02-01", [self.old, self.ends]),
        ):
            with self.subTest(start=start, end=end):
                self.assert_found(expected, from_=start, to=end)

    def test_range_needs_a_date_inside_not_just_around(self):
        """양 끝(02-01, 02-28)에만 날짜가 있는 사진은 가운데 기간에 나오면 안 된다."""
        self.assert_found([self.multi], from_="2026-02-05", to="2026-02-20")
        self.assert_found([self.feb2, self.multi], from_="2026-02-02", to="2026-02-27")
        self.assert_found([], from_="2026-02-11", to="2026-02-20")
        self.assert_found([], from_="2024-03-01", to="2026-01-31")

    def test_open_ended_ranges(self):
        self.assert_found([self.multi, self.ends, self.march], from_="2026-02-10")
        self.assert_found([self.march], from_="2026-03-01")
        self.assert_found([], from_="2026-03-02")
        self.assert_found([self.ends, self.old], to="2026-02-01")
        self.assert_found([self.old], to="2024-02-29")
        self.assert_found([], to="2024-02-28")

    def test_undated_assets_never_match_record_date_filters(self):
        for params in ({"date": "2026-02-02"}, {"from_": "1900-01-01"}, {"to": "2999-12-31"},
                       {"from_": "1900-01-01", "to": "2999-12-31"}):
            with self.subTest(str(params)):
                ids = self.search_ids(**params)
                self.assertNotIn(self.undated["id"], ids)

    def test_upload_basis_uses_upload_date_not_record_dates(self):
        """실자료 시나리오 1: 파일을 올린 날과 사진 속 날짜는 별개다."""
        by_day = {}
        for asset in self.everything:
            by_day.setdefault(asset["upload_date"], []).append(asset)
        for day, expected in by_day.items():
            with self.subTest(day):
                self.assert_found(expected, date=day, date_basis="upload")
                self.assert_found(expected, from_=day, to=day, date_basis="upload")
                # 기록일 기준에서는 올린 날짜로 찾히지 않는다(오늘 날짜의 기록이 없으므로)
                self.assert_found([], date=day)
        first = date.fromisoformat(min(by_day))
        last = date.fromisoformat(max(by_day))
        before = (first - timedelta(days=1)).isoformat()
        after = (last + timedelta(days=1)).isoformat()
        self.assert_found(self.everything, from_=first.isoformat(), to=last.isoformat(), date_basis="upload")
        self.assert_found(self.everything, from_=before, date_basis="upload")
        self.assert_found(self.everything, to=after, date_basis="upload")
        self.assert_found([], date=before, date_basis="upload")
        self.assert_found([], date=after, date_basis="upload")
        self.assert_found([], to=before, date_basis="upload")
        self.assert_found([], from_=after, date_basis="upload")
        # 업로드 기준에서는 기록 날짜로 찾히지 않는다
        self.assert_found([], date="2026-02-02", date_basis="upload")

    def test_invalid_dates_and_basis_are_422(self):
        for params in (
            {"date": "2026-02-30"}, {"date": "2026-2-2"}, {"date": "20260202"}, {"date": "어제"},
            {"date": "2026-02-02T00:00:00"}, {"date": "２０２６-０２-０２"},
            {"from": "2026-13-01"}, {"from": "abc"}, {"to": "2026-02-31"}, {"to": "2026/02/01"},
            {"from": "2026-02-01", "to": "2026-02-30"},
            {"date_basis": "created"}, {"date_basis": "RECORD"}, {"date": "2026-02-02", "date_basis": "uploaded"},
        ):
            with self.subTest(str(params)):
                self.assert_error(self.client.get("/api/assets", params=params), 422, str(params))


class ExactFilterTests(MoaTestCase):
    def setUp(self):
        super().setUp()
        self.a = self.make_asset(
            instruments=["삼성전자"], tags=["분할매수"], kind="trade", side="buy",
            dates=["2026-02-02"], status="confirmed",
        )
        self.b = self.make_asset(
            instruments=["삼성전자우"], tags=["분할매수 계획"], kind="trade", side="sell", dates=["2026-02-03"],
        )
        self.c = self.make_asset(instruments=["NAVER", "삼성전자"], tags=["ETF", "장기"], kind="holdings")
        self.d = self.make_asset(kind="profit", status="confirmed")
        self.e = self.make_asset(kind="memo", note="기아 메모", dates=["2026-03-01"])
        self.f = self.make_asset()
        self.everything = [self.a, self.b, self.c, self.d, self.e, self.f]

    def test_instrument_is_an_exact_normalized_case_insensitive_match(self):
        decomposed = unicodedata.normalize("NFD", "삼성전자")
        for value, expected in (
            ("삼성전자", [self.a, self.c]),
            (decomposed, [self.a, self.c]),
            ("  삼성전자  ", [self.a, self.c]),
            ("삼성전자우", [self.b]),
            ("NAVER", [self.c]),
            ("naver", [self.c]),
            ("Naver", [self.c]),
            ("  nAvEr ", [self.c]),
            ("삼성", []),
            ("성전자", []),
            ("NAVE", []),
            ("삼성전자 ETF", []),
            ("없는종목", []),
        ):
            with self.subTest(value):
                self.assert_found(expected, instrument=value)

    @requires("spaceless_names")
    def test_instrument_match_ignores_every_space(self):
        """계약 5f50bb0: 공백을 무시한다."""
        for value, expected in (
            ("삼성 전자", [self.a, self.c]),
            ("삼성전 자", [self.a, self.c]),
            ("N A V E R", [self.c]),
            ("삼성 전자 우", [self.b]),
            ("삼 성", []),
        ):
            with self.subTest(value):
                self.assert_found(expected, instrument=value)

    def test_tag_is_an_exact_normalized_case_insensitive_match(self):
        for value, expected in (
            ("분할매수", [self.a]),
            ("분할매수 계획", [self.b]),
            ("분할매수   계획", [self.b]),
            ("ETF", [self.c]),
            ("etf", [self.c]),
            (" Etf ", [self.c]),
            ("장기", [self.c]),
            ("분할", []),
            ("ET", []),
            ("없는태그", []),
        ):
            with self.subTest(value):
                self.assert_found(expected, tag=value)

    @requires("spaceless_names")
    def test_tag_match_ignores_every_space(self):
        for value, expected in (
            ("분할매수계획", [self.b]),
            ("분할 매수", [self.a]),
            ("E T F", [self.c]),
            ("분 할", []),
        ):
            with self.subTest(value):
                self.assert_found(expected, tag=value)

    def test_instrument_and_tag_filters_do_not_cross(self):
        self.assert_found([], instrument="분할매수")
        self.assert_found([], tag="삼성전자")

    def test_kind_filter(self):
        for value, expected in (
            ("trade", [self.a, self.b]), ("holdings", [self.c]), ("profit", [self.d]),
            ("memo", [self.e]), ("other", [self.f]),
        ):
            with self.subTest(value):
                self.assert_found(expected, kind=value)

    def test_side_filter(self):
        for value, expected in (
            ("buy", [self.a]), ("sell", [self.b]), ("none", [self.c, self.d, self.e, self.f]),
        ):
            with self.subTest(value):
                self.assert_found(expected, side=value)

    def test_status_filter_including_undated(self):
        for value, expected in (
            ("confirmed", [self.a, self.d]),
            ("needs_review", [self.b, self.c, self.e, self.f]),
            ("undated", [self.c, self.d, self.f]),   # 확인 상태와 무관하게 dates가 빈 사진
        ):
            with self.subTest(value):
                self.assert_found(expected, status=value)
        # 날짜를 채우면 undated에서 빠지고, 비우면 다시 들어온다
        self.patch_ok(self.f["id"], {"dates": ["2026-04-01"]})
        self.assert_found([self.c, self.d], status="undated")
        self.patch_ok(self.a["id"], {"dates": []})
        self.assert_found([self.a, self.c, self.d], status="undated")

    def test_filters_are_combined_with_and(self):
        for params, expected in (
            ({"instrument": "삼성전자", "kind": "trade"}, [self.a]),
            ({"instrument": "삼성전자", "tag": "etf"}, [self.c]),
            ({"instrument": "삼성전자", "status": "undated"}, [self.c]),
            ({"status": "undated", "kind": "profit"}, [self.d]),
            ({"status": "needs_review", "side": "none"}, [self.c, self.e, self.f]),
            ({"kind": "trade", "from_": "2026-02-03", "to": "2026-02-28"}, [self.b]),
            ({"q": "기아", "kind": "memo", "from_": "2026-03-01", "to": "2026-03-31"}, [self.e]),
            ({"q": "기아", "kind": "trade"}, []),
            ({"q": "삼성", "side": "buy", "date": "2026-02-02", "status": "confirmed"}, [self.a]),
            ({"q": "삼성", "side": "sell", "date": "2026-02-02"}, []),
            ({"tag": "분할매수", "instrument": "삼성전자우"}, []),
        ):
            with self.subTest(str(params)):
                self.assert_found(expected, **params)

    def test_unknown_enum_values_are_422(self):
        for params in (
            {"kind": "stock"}, {"kind": "trades"}, {"side": "hold"}, {"side": "BOTH"}, {"side": "buy,sell"},
            {"status": "done"}, {"status": "dated"}, {"status": "all"},
        ):
            with self.subTest(str(params)):
                self.assert_error(self.client.get("/api/assets", params=params), 422, str(params))


class SideFilterTests(MoaTestCase):
    """계약 5f50bb0: side=buy는 buy와 both, sell은 sell과 both, both는 both만, none은 none만."""

    REQUIRES = ("side_both", "spaceless_names")

    def setUp(self):
        super().setUp()
        self.buy = self.make_asset(kind="trade", side="buy", dates=["2026-02-02"])
        self.sell = self.make_asset(kind="trade", side="sell", dates=["2026-02-03"])
        self.both = self.make_asset(kind="trade", side="both", dates=["2026-02-04"], instruments=["KODEX 200"])
        self.none = self.make_asset(kind="trade")
        self.memo = self.make_asset(kind="memo")

    def test_side_filter_with_both(self):
        for value, expected in (
            ("buy", [self.buy, self.both]),
            ("sell", [self.sell, self.both]),
            ("both", [self.both]),
            ("none", [self.none, self.memo]),
        ):
            with self.subTest(value):
                self.assert_found(expected, side=value)

    def test_both_combines_with_other_filters(self):
        self.assert_found([self.both], side="sell", instrument="kodex200")
        self.assert_found([self.buy, self.both], side="buy", from_="2026-02-01", to="2026-02-28")
        self.assert_found([self.both], side="buy", date="2026-02-04")
        self.assert_found([], side="both", kind="memo")


class SortTests(MoaTestCase):
    def setUp(self):
        super().setUp()
        # 등록 순서: a, b, c, d, e, f (한 요청에 한 장씩)
        self.a = self.make_asset(dates=["2026-01-10"])
        self.b = self.make_asset(dates=["2025-01-01", "2026-03-01"])
        self.c = self.make_asset()
        self.d = self.make_asset(dates=["2026-03-01"])
        self.e = self.make_asset()
        self.f = self.make_asset(dates=["2024-05-05", "2026-02-15"])

    def ids(self, *assets):
        return [asset["id"] for asset in assets]

    def test_record_basis_sorts_by_latest_record_date_then_recency(self):
        # 최신 기록 날짜: d·b = 03-01(나중에 등록한 d가 먼저), f = 02-15, a = 01-10, 날짜 없는 e·c는 맨 뒤
        expected = self.ids(self.d, self.b, self.f, self.a, self.e, self.c)
        self.assertEqual(self.search_ids(), expected)
        self.assertEqual(self.search_ids(date_basis="record"), expected)

    def test_upload_basis_sorts_by_upload_recency(self):
        expected = self.ids(self.f, self.e, self.d, self.c, self.b, self.a)
        self.assertEqual(self.search_ids(date_basis="upload"), expected)

    def test_sort_follows_metadata_changes(self):
        self.patch_ok(self.c["id"], {"dates": ["2026-12-31"]})
        self.patch_ok(self.d["id"], {"dates": []})
        expected = self.ids(self.c, self.b, self.f, self.a, self.e, self.d)
        self.assertEqual(self.search_ids(), expected)
        # 수정은 올린 순서를 바꾸지 않는다
        self.assertEqual(
            self.search_ids(date_basis="upload"), self.ids(self.f, self.e, self.d, self.c, self.b, self.a)
        )

    def test_undated_filter_keeps_recency_order(self):
        self.assertEqual(self.search_ids(status="undated"), self.ids(self.e, self.c))


class PagingTests(MoaTestCase):
    def upload_many(self, count):
        remaining = count
        while remaining:
            size = min(MAX_FILES, remaining)
            self.upload_ok([(f"capture-{remaining}-{index}.png", unique_png()) for index in range(size)])
            remaining -= size

    def test_default_limit_is_60_and_total_counts_everything(self):
        self.upload_many(61)
        first = self.search()
        self.assertEqual((len(first["items"]), first["total"]), (60, 61))
        rest = self.search(offset=60)
        self.assertEqual((len(rest["items"]), rest["total"]), (1, 61))
        everything = self.search(limit=200)
        self.assertEqual((len(everything["items"]), everything["total"]), (61, 61))
        ids = [item["id"] for item in everything["items"]]
        self.assertEqual(len(set(ids)), 61)
        self.assertEqual([item["id"] for item in first["items"]] + [item["id"] for item in rest["items"]], ids)

    def test_limit_and_offset_walk_the_same_order(self):
        assets = [self.make_asset(kind="trade" if index % 2 else "memo") for index in range(7)]
        full = self.search_ids()
        self.assertEqual(full, [asset["id"] for asset in reversed(assets)])
        pages = []
        for offset in (0, 3, 6):
            page = self.search(limit=3, offset=offset)
            self.assertEqual(page["total"], 7)
            self.assertLessEqual(len(page["items"]), 3)
            pages += [item["id"] for item in page["items"]]
        self.assertEqual(pages, full)
        self.assertEqual(self.search(limit=1)["items"][0]["id"], full[0])
        self.assertEqual(self.search(limit=200, offset=7), {"items": [], "total": 7})
        self.assertEqual(self.search(offset=1000), {"items": [], "total": 7})
        # total은 필터를 통과한 전체 수다
        filtered = self.search(kind="trade", limit=1)
        self.assertEqual((len(filtered["items"]), filtered["total"]), (1, 3))
        self.assertEqual(self.search(kind="trade", limit=1, offset=2)["total"], 3)

    def test_limit_and_offset_bounds(self):
        self.make_asset()
        for params in ({"limit": 1}, {"limit": 200}, {"offset": 0}, {"limit": 200, "offset": 5}):
            with self.subTest(str(params)):
                self.assertEqual(self.client.get("/api/assets", params=params).status_code, 200)
        for params in (
            {"limit": 0}, {"limit": -1}, {"limit": 201}, {"limit": 100000}, {"limit": "abc"}, {"limit": "1.5"},
            {"offset": -1}, {"offset": "abc"}, {"offset": "1.5"},
        ):
            with self.subTest(str(params)):
                self.assert_error(self.client.get("/api/assets", params=params), 422, str(params))

    def test_list_items_are_full_assets(self):
        asset = self.make_asset(
            title="기아 매수 기록", dates=["2026-02-02"], instruments=["기아"], tags=["분할매수"],
            kind="trade", side="buy", status="confirmed", note="메모", text="본문",
        )
        body = self.search()
        self.assertEqual(set(body), {"items", "total"})
        self.assertEqual(body["items"], [asset])
        self.assert_asset_shape(body["items"][0])
        self.assertEqual(self.search(q="기아", date="2026-02-02", instrument="기아", tag="분할매수")["items"], [asset])


if __name__ == "__main__":
    import unittest

    unittest.main()
