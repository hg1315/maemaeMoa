"""메타데이터 계약 테스트: PATCH 규칙, 날짜 검증, 종목·태그 정규화, 길이·개수 상한, 삭제."""

import sys
import unicodedata
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from moa_testkit import (  # noqa: E402
    MALFORMED_ID_STATUSES,
    UNKNOWN_METHOD_STATUSES,
    MoaTestCase,
    data_files,
    media_type,
    png_bytes,
    read_all_files,
    requires,
    unique_png,
)

FULL = {
    "title": "기아 매수 기록",
    "dates": ["2026-02-02", "2026-02-10"],
    "instruments": ["기아", "현대차"],
    "tags": ["분할매수", "장기"],
    "kind": "trade",
    "side": "buy",
    "status": "confirmed",
    "note": "직접 적은 메모",
    "text": "검색용 본문",
}


def distinct_names(count):
    """숫자를 쓰지 않는 서로 다른 이름 count개."""
    return [chr(0xAC00 + index * 28) * 2 for index in range(count)]


class PatchRulesTests(MoaTestCase):
    def setUp(self):
        super().setUp()
        self.asset = self.upload_one(png_bytes((320, 200), (30, 120, 200)), "capture.png")
        self.id = self.asset["id"]

    def assert_unchanged(self, expected):
        self.assertEqual(self.get_asset(self.id), expected)

    def test_patch_returns_the_updated_asset(self):
        response = self.patch(self.id, FULL)
        self.assertEqual(response.status_code, 200, response.text[:300])
        self.assertEqual(media_type(response), "application/json")
        self.assert_no_store(response)
        updated = response.json()
        self.assert_asset_shape(updated)
        for key, value in FULL.items():
            if key in ("instruments", "tags"):
                self.assertCountEqual(updated[key], value, key)
            else:
                self.assertEqual(updated[key], value, key)
        self.assertEqual(self.get_asset(self.id), updated)
        self.assertEqual(self.search()["items"], [updated])

    def test_patch_does_not_touch_file_facts(self):
        updated = self.patch_ok(self.id, FULL)
        for key in ("id", "filename", "uploaded_at", "upload_date", "width", "height", "size",
                    "thumbnail_url", "original_url"):
            self.assertEqual(updated[key], self.asset[key], key)

    def test_omitted_fields_are_kept(self):
        full = self.patch_ok(self.id, FULL)
        single_changes = {
            "note": "고친 메모",
            "title": "고친 제목",
            "status": "needs_review",
            "side": "sell",
            "kind": "profit",
            "text": "고친 본문",
            "dates": ["2026-03-01"],
            "instruments": ["삼성전자"],
            "tags": ["단타"],
        }
        expected = dict(full)
        for key, value in single_changes.items():
            with self.subTest(key):
                updated = self.patch_ok(self.id, {key: value})
                expected[key] = value
                self.assertEqual(updated, expected)
        self.assert_unchanged(expected)

    def test_arrays_are_replaced_as_a_whole(self):
        self.patch_ok(self.id, FULL)
        updated = self.patch_ok(self.id, {"dates": ["2026-03-01"], "instruments": ["기아"], "tags": ["단타"]})
        self.assertEqual(updated["dates"], ["2026-03-01"])
        self.assertEqual(updated["instruments"], ["기아"])
        self.assertEqual(updated["tags"], ["단타"])
        cleared = self.patch_ok(self.id, {"dates": [], "instruments": [], "tags": []})
        self.assertEqual((cleared["dates"], cleared["instruments"], cleared["tags"]), ([], [], []))
        self.assert_found([cleared], status="undated")

    def test_empty_patch_changes_nothing(self):
        """A16"""
        full = self.patch_ok(self.id, FULL)
        self.assertEqual(self.patch_ok(self.id, {}), full)
        self.assert_unchanged(full)

    def test_unknown_or_read_only_field_is_422_without_partial_update(self):
        full = self.patch_ok(self.id, FULL)
        bodies = [
            {"unknown_field": 1},
            {"title": "바뀌면 안 되는 제목", "unknown_field": 1},
            {"id": str(uuid.uuid4())},
            {"filename": "other.png"},
            {"uploaded_at": "2020-01-01T00:00:00Z"},
            {"upload_date": "2020-01-01"},
            {"width": 1}, {"height": 1}, {"size": 1},
            {"thumbnail_url": "/x"}, {"original_url": "/x"},
            {"sha256": "abc"},
            {"date": "2026-02-02"},
            {"instrument": "기아"},
            {"note": "바뀌면 안 되는 메모", "Title": "대소문자가 다른 키"},
        ]
        for body in bodies:
            with self.subTest(sorted(body)):
                self.assert_error(self.patch(self.id, body), 422, str(body))
                self.assert_unchanged(full)

    def test_non_object_or_broken_body_is_422(self):
        full = self.patch_ok(self.id, FULL)
        url = f"/api/assets/{self.id}"
        requests = [
            ("배열", {"json": ["title"]}),
            ("문자열", {"json": "title"}),
            ("숫자", {"json": 7}),
            ("null", {"json": None}),
            ("깨진 JSON", {"content": b'{"title": ', "headers": {"Content-Type": "application/json"}}),
            ("본문 없음", {}),
        ]
        for label, kwargs in requests:
            with self.subTest(label):
                self.assert_error(self.client.patch(url, **kwargs), 422, label)
                self.assert_unchanged(full)

    def test_every_enum_value_is_accepted(self):
        for field, values in (
            ("kind", ("trade", "holdings", "profit", "memo", "other")),
            ("side", ("buy", "sell", "none")),
            ("status", ("confirmed", "needs_review")),
        ):
            for value in values:
                with self.subTest(field=field, value=value):
                    self.assertEqual(self.patch_ok(self.id, {field: value})[field], value)

    @requires("side_both")
    def test_side_both_is_accepted(self):
        self.assertEqual(self.patch_ok(self.id, {"side": "both"})["side"], "both")
        self.assertEqual(self.get_asset(self.id)["side"], "both")

    def test_invalid_enum_or_type_is_422(self):
        full = self.patch_ok(self.id, FULL)
        bodies = [
            {"kind": "stock"}, {"kind": ""}, {"kind": 1}, {"kind": ["trade"]},
            {"side": "hold"}, {"side": ""}, {"side": True},
            {"status": "done"}, {"status": "undated"}, {"status": ""},
            {"title": 123}, {"title": ["제목"]}, {"note": 1.5}, {"text": {"body": "본문"}},
            {"dates": "2026-02-02"}, {"dates": {"0": "2026-02-02"}}, {"dates": [20260202]},
            {"dates": [None]}, {"dates": [["2026-02-02"]]},
            {"instruments": "기아"}, {"instruments": [1]}, {"instruments": [None]},
            {"instruments": [["기아"]]}, {"instruments": {"name": "기아"}},
            {"tags": "분할매수"}, {"tags": [1]}, {"tags": [{"name": "분할매수"}]},
        ]
        for body in bodies:
            with self.subTest(str(body)):
                self.assert_error(self.patch(self.id, body), 422, str(body))
                self.assert_unchanged(full)

    def test_user_text_is_stored_verbatim(self):
        """사용자 문자열은 서버가 바꾸지 않고 JSON으로만 돌려준다(화면은 textContent로 넣는다)."""
        risky = {
            "title": "<img src=x onerror=alert(1)>",
            "note": "\"><script>alert('메모')</script>\n둘째 줄\t탭 &amp; &lt;b&gt;",
            "text": "{{constructor.constructor('alert(1)')()}} <!-- 주석 --> javascript:alert(1)",
            "instruments": ["<b>기아</b>", "기아&현대차"],
            "tags": ["<script>alert(1)</script>", "'; DROP TABLE assets; --"],
        }
        response = self.patch(self.id, risky)
        self.assertEqual(response.status_code, 200, response.text[:300])
        self.assertEqual(media_type(response), "application/json")
        updated = response.json()
        for key in ("title", "note", "text"):
            self.assertEqual(updated[key], risky[key], key)
        self.assertCountEqual(updated["instruments"], risky["instruments"])
        self.assertCountEqual(updated["tags"], risky["tags"])
        self.assert_unchanged(updated)
        for endpoint, names in (("/api/instruments", risky["instruments"]), ("/api/tags", risky["tags"])):
            listing = self.client.get(endpoint)
            self.assertEqual(media_type(listing), "application/json")
            self.assertCountEqual([item["name"] for item in listing.json()["items"]], names)
        self.assert_found([updated], q="<img src=x")
        self.assert_found([updated], tag="'; DROP TABLE assets; --")

    def test_missing_asset_is_404(self):
        missing = uuid.uuid4()
        self.assert_error(self.client.get(f"/api/assets/{missing}"), 404)
        self.assert_error(self.patch(missing, {"title": "제목"}), 404)
        self.assert_error(self.client.delete(f"/api/assets/{missing}"), 404)
        self.assertEqual(self.search()["total"], 1)

    def test_malformed_id_is_an_error_not_a_crash(self):
        """A15"""
        for bad in ("not-a-uuid", "0", "%20", "..%2f..%2fdata", "1 OR 1=1"):
            with self.subTest(bad):
                self.assert_error(self.client.get(f"/api/assets/{bad}"), MALFORMED_ID_STATUSES, bad)
                self.assert_error(self.patch(bad, {"title": "제목"}), MALFORMED_ID_STATUSES, bad)
                self.assert_error(self.client.get(f"/api/assets/{bad}/original"), MALFORMED_ID_STATUSES, bad)
        self.assert_unchanged(self.asset)

    def test_methods_outside_the_contract_do_not_change_anything(self):
        """A18"""
        full = self.patch_ok(self.id, FULL)
        for method in ("PUT", "POST"):
            with self.subTest(method):
                response = self.client.request(method, f"/api/assets/{self.id}", json={"title": "바뀐 제목"})
                self.assert_error(response, UNKNOWN_METHOD_STATUSES, method)
        self.assert_error(self.client.delete("/api/assets"), UNKNOWN_METHOD_STATUSES, "DELETE 목록")
        self.assert_unchanged(full)
        self.assertEqual(self.search()["total"], 1)


class DateValidationTests(MoaTestCase):
    def setUp(self):
        super().setUp()
        self.asset = self.make_asset(dates=["2026-01-15"])
        self.id = self.asset["id"]

    def test_real_calendar_dates_are_accepted_as_written(self):
        """달력 날짜는 시각·시간대 변환 없이 그대로 돌아온다(하루 밀림 없음)."""
        dates = ["2024-02-29", "2025-12-31", "2026-01-01", "2026-02-28", "2026-03-01", "2000-02-29", "2026-11-30"]
        updated = self.patch_ok(self.id, {"dates": dates})
        self.assertEqual(updated["dates"], sorted(dates))
        self.assertEqual(self.get_asset(self.id)["dates"], sorted(dates))
        for day in dates:
            with self.subTest(day):
                self.assert_found([updated], date=day)
                month = self.get_json("/api/calendar", month=day[:7])
                self.assertIn({"date": day, "count": 1}, month["days"])

    def test_invalid_dates_are_422(self):
        invalid = [
            "2026-02-30", "2026-02-29", "2023-02-29", "1900-02-29", "2026-04-31", "2026-13-01",
            "2026-00-10", "2026-01-00", "2026-01-32", "0000-01-01",
            "2026-1-5", "2026-01-5", "26-01-05", "20260105", "2026/01/05", "2026.01.05",
            "05-01-2026", "2026-01-05T00:00:00", "2026-01-05T00:00:00Z", "2026-01-05Z",
            "2026-01-05 ", " 2026-01-05", "2026-01-05\n", "+2026-01-05", "2026-W01-1", "2026-005",
            "２０２６-０１-０５", "٢٠٢٦-٠١-٠٥", "2026-01-0５", "2026‑01‑05",
            "", "오늘", "2026-01",
        ]
        for value in invalid:
            with self.subTest(repr(value)):
                self.assert_error(self.patch(self.id, {"dates": [value]}), 422, repr(value))
                # 올바른 날짜와 섞여 있어도 전체가 거부된다
                self.assert_error(self.patch(self.id, {"dates": ["2026-03-03", value]}), 422, repr(value))
        self.assertEqual(self.get_asset(self.id), self.asset)

    def test_dates_are_deduplicated_and_sorted_ascending(self):
        sent = ["2026-03-01", "2026-02-02", "2026-03-01", "2025-12-31", "2026-02-02", "2026-02-10"]
        expected = ["2025-12-31", "2026-02-02", "2026-02-10", "2026-03-01"]
        self.assertEqual(self.patch_ok(self.id, {"dates": sent})["dates"], expected)
        self.assertEqual(self.get_asset(self.id)["dates"], expected)
        self.assertEqual(self.search()["items"][0]["dates"], expected)
        # 날짜별 사진 수에도 한 번만 잡힌다
        self.assertEqual(
            self.get_json("/api/calendar", month="2026-02"),
            {"days": [{"date": "2026-02-02", "count": 1}, {"date": "2026-02-10", "count": 1}]},
        )

    def test_fifty_dates_are_allowed_and_fifty_one_are_not(self):
        fifty = [f"2026-{month:02d}-{day:02d}" for month in (1, 2) for day in range(1, 26)]
        self.assertEqual(len(set(fifty)), 50)
        self.assertEqual(self.patch_ok(self.id, {"dates": list(reversed(fifty))})["dates"], fifty)
        current = self.get_asset(self.id)
        self.assert_error(self.patch(self.id, {"dates": fifty + ["2026-03-01"]}), 422, "51개")
        self.assertEqual(self.get_asset(self.id), current)


class NameNormalizationTests(MoaTestCase):
    FIELDS = (("instruments", "/api/instruments"), ("tags", "/api/tags"))

    def names(self, endpoint):
        return [(item["name"], item["count"]) for item in self.get_json(endpoint)["items"]]

    def test_names_are_trimmed_and_inner_spaces_collapsed(self):
        for field, endpoint in self.FIELDS:
            with self.subTest(field):
                asset = self.make_asset(**{field: ["  삼성   전자  ", "KODEX    레버리지", "기아 "]})
                self.assertCountEqual(asset[field], ["삼성 전자", "KODEX 레버리지", "기아"])
                self.assertEqual(self.get_asset(asset["id"])[field], asset[field])
                self.assertCountEqual(
                    self.names(endpoint), [("삼성 전자", 1), ("KODEX 레버리지", 1), ("기아", 1)]
                )

    def test_names_are_nfc_normalized(self):
        composed = "삼성전자"
        decomposed = unicodedata.normalize("NFD", composed)
        self.assertNotEqual(composed, decomposed)
        for field, endpoint in self.FIELDS:
            with self.subTest(field):
                first = self.make_asset(**{field: [decomposed]})
                self.assertEqual(first[field], [composed])
                second = self.make_asset(**{field: [composed]})
                self.assertEqual(second[field], [composed])
                self.assertEqual(self.names(endpoint), [(composed, 2)])

    def test_empty_names_are_dropped(self):
        for field, endpoint in self.FIELDS:
            with self.subTest(field):
                asset = self.make_asset(**{field: ["", "   ", "기아", " "]})
                self.assertEqual(asset[field], ["기아"])
                only_blank = self.make_asset(**{field: ["", "  "]})
                self.assertEqual(only_blank[field], [])
                self.assertEqual(self.names(endpoint), [("기아", 1)])

    def test_case_variants_link_to_the_first_stored_spelling(self):
        for field, endpoint, first, variants in (
            ("instruments", "/api/instruments", "NAVER", ["naver", "Naver", "  nAvEr  "]),
            ("tags", "/api/tags", "ETF", ["etf", "Etf", " eTf "]),
        ):
            with self.subTest(field):
                self.assertEqual(self.make_asset(**{field: [first]})[field], [first])
                for variant in variants:
                    self.assertEqual(self.make_asset(**{field: [variant]})[field], [first], variant)
                # 업로드 metadata로 들어와도 같다
                uploaded = self.upload_one(metadata={field: [variants[0]]})
                self.assertEqual(uploaded[field], [first])
                self.assertEqual(self.names(endpoint), [(first, len(variants) + 2)])

    def test_variants_inside_one_request_become_one_name(self):
        """A14: 같은 요청 안에서는 먼저 나온 표기를 쓴다."""
        for field, endpoint in self.FIELDS:
            with self.subTest(field):
                asset = self.make_asset(**{field: ["Kodex", "KODEX", " kodex ", "기아", "기아"]})
                self.assertCountEqual(asset[field], ["Kodex", "기아"])
                self.assertCountEqual(self.names(endpoint), [("Kodex", 1), ("기아", 1)])

    @requires("spaceless_names")
    def test_space_variants_inside_one_request_become_one_name(self):
        for field, endpoint in self.FIELDS:
            with self.subTest(field):
                asset = self.make_asset(**{field: ["Kodex", "Ko dex", "기아", " 기 아 "]})
                self.assertCountEqual(asset[field], ["Kodex", "기아"])
                self.assertCountEqual(self.names(endpoint), [("Kodex", 1), ("기아", 1)])

    @requires("spaceless_names")
    def test_space_variants_link_to_the_first_stored_spelling(self):
        """계약 5f50bb0: 같은 이름인지 비교할 때 대소문자와 모든 공백을 무시한다(실자료 D-1)."""
        for field, endpoint, first, variants in (
            ("instruments", "/api/instruments", "KODEX 200", ["KODEX200", "kodex  200", "K O D E X 2 0 0"]),
            ("instruments", "/api/instruments", "삼성전자", ["삼성 전자", " 삼 성 전 자 "]),
            ("tags", "/api/tags", "분할 매수", ["분할매수", "분할   매수"]),
        ):
            with self.subTest(first):
                self.assertEqual(self.make_asset(**{field: [first]})[field], [first])
                for variant in variants:
                    self.assertEqual(self.make_asset(**{field: [variant]})[field], [first], variant)
                uploaded = self.upload_one(metadata={field: [variants[0]]})
                self.assertEqual(uploaded[field], [first])
                self.assertIn((first, len(variants) + 2), self.names(endpoint))
                names = [name for name, _ in self.names(endpoint)]
                self.assertEqual(names.count(first), 1)
                for variant in variants:
                    collapsed = " ".join(variant.split())   # 연속 공백만 줄인 표기
                    if collapsed != first:
                        self.assertNotIn(collapsed, names, "공백만 다른 이름이 따로 생겼습니다.")

    def test_thirty_names_are_allowed_and_thirty_one_are_not(self):
        names = distinct_names(31)
        self.assertEqual(len({name.lower() for name in names}), 31)
        for field, _ in self.FIELDS:
            with self.subTest(field):
                asset = self.make_asset(**{field: names[:30]})
                self.assertCountEqual(asset[field], names[:30])
                self.assert_error(self.patch(asset["id"], {field: names}), 422, "31개")
                self.assertEqual(self.get_asset(asset["id"]), asset)

    def test_name_of_sixty_chars_is_allowed_and_sixty_one_is_not(self):
        for field, _ in self.FIELDS:
            with self.subTest(field):
                asset = self.make_asset(**{field: ["가" * 60, "a" * 60]})
                self.assertCountEqual(asset[field], ["가" * 60, "a" * 60])
                for too_long in ("가" * 61, "a" * 61):
                    self.assert_error(self.patch(asset["id"], {field: ["기아", too_long]}), 422, "61자")
                self.assertEqual(self.get_asset(asset["id"]), asset)

    def test_names_with_no_assets_left_disappear_from_lists(self):
        """A13: 오타로 만든 종목·태그를 고친 뒤에 0건짜리 이름이 남지 않는다(실자료 시나리오 9)."""
        asset = self.make_asset(instruments=["삼성전지"], tags=["분할메수"])
        other = self.make_asset(instruments=["기아"], tags=["장기"])
        self.patch_ok(asset["id"], {"instruments": ["삼성전자"], "tags": ["분할매수"]})
        self.assertCountEqual(self.names("/api/instruments"), [("삼성전자", 1), ("기아", 1)])
        self.assertCountEqual(self.names("/api/tags"), [("분할매수", 1), ("장기", 1)])
        self.assertEqual(self.get_json("/api/stats")["instruments"], 2)
        self.assertEqual(self.client.delete(f"/api/assets/{other['id']}").status_code, 200)
        self.assertEqual(self.names("/api/instruments"), [("삼성전자", 1)])
        self.assertEqual(self.names("/api/tags"), [("분할매수", 1)])
        self.assertEqual(self.get_json("/api/stats")["instruments"], 1)


class LengthLimitTests(MoaTestCase):
    def test_text_fields_accept_the_limit_and_reject_one_more(self):
        asset = self.upload_one()
        for field, limit in (("title", 200), ("note", 5000), ("text", 20000)):
            with self.subTest(field):
                exact = "가" * limit
                updated = self.patch_ok(asset["id"], {field: exact})
                self.assertEqual(updated[field], exact)
                self.assertEqual(len(self.get_asset(asset["id"])[field]), limit)
                response = self.patch(asset["id"], {field: "나" * (limit + 1)})
                self.assert_error(response, 422, f"{field} {limit + 1}자")
                self.assertEqual(self.get_asset(asset["id"])[field], exact, "넘친 값을 잘라서 저장했습니다.")

    def test_upload_metadata_has_the_same_limits(self):
        for field, limit in (("title", 200), ("note", 5000), ("text", 20000)):
            with self.subTest(field):
                data = unique_png()
                self.assert_error(
                    self.upload([("capture.png", data)], metadata={field: "가" * (limit + 1)}), 422, field
                )
                accepted = self.upload_ok([("capture.png", data)], metadata={field: "가" * limit})
                self.assertEqual(accepted["duplicates"], [])
                self.assertEqual(accepted["items"][0][field], "가" * limit)


class DeleteTests(MoaTestCase):
    def test_delete_removes_only_that_asset(self):
        keep_data = png_bytes((320, 200), (30, 120, 200))
        gone_data = png_bytes((200, 320), (200, 120, 30))
        keep = self.make_asset(data=keep_data, dates=["2026-02-02"], instruments=["기아"], tags=["장기"])
        files_with_keep = data_files(self.data_dir)
        gone = self.make_asset(data=gone_data, dates=["2026-02-02", "2026-03-01"], instruments=["기아", "현대차"], tags=["단타"])
        new_files = data_files(self.data_dir) - files_with_keep
        self.assertTrue(new_files, "업로드가 원본·썸네일 파일을 만들지 않았습니다.")
        keep_thumbnail = self.client.get(keep["thumbnail_url"]).content

        response = self.client.delete(f"/api/assets/{gone['id']}")
        self.assertEqual(response.status_code, 200, response.text[:300])
        self.assertEqual(response.json(), {"ok": True})
        self.assert_no_store(response)

        # 지운 사진: 행·원본·썸네일이 모두 없다
        self.assert_error(self.client.get(f"/api/assets/{gone['id']}"), 404)
        self.assert_error(self.client.get(gone["original_url"]), 404)
        self.assert_error(self.client.get(gone["thumbnail_url"]), 404)
        self.assert_error(self.patch(gone["id"], {"title": "제목"}), 404)
        self.assert_error(self.client.delete(f"/api/assets/{gone['id']}"), 404, "두 번째 삭제")
        self.assertEqual(data_files(self.data_dir), files_with_keep, "지운 사진의 파일이 남았거나 다른 파일이 지워졌습니다.")
        self.assertFalse(
            [name for name, content in read_all_files(self.data_dir) if content == gone_data],
            "지운 원본의 바이트가 디스크에 남아 있습니다.",
        )

        # 남은 사진: 그대로다
        self.assertEqual(self.get_asset(keep["id"]), keep)
        self.assertEqual(self.client.get(keep["original_url"]).content, keep_data)
        self.assertEqual(self.client.get(keep["thumbnail_url"]).content, keep_thumbnail)
        self.assertEqual(self.search(), {"items": [keep], "total": 1})
        self.assertEqual(
            self.get_json("/api/calendar", month="2026-02"), {"days": [{"date": "2026-02-02", "count": 1}]}
        )
        self.assertEqual(self.get_json("/api/calendar", month="2026-03"), {"days": []})
        stats = self.get_json("/api/stats")
        self.assertEqual((stats["assets"], stats["latest_date"]), (1, "2026-02-02"))
        instruments = self.get_json("/api/instruments")["items"]
        self.assertIn({"name": "기아", "count": 1, "latest_date": "2026-02-02", "category": "stock"}, instruments)

    def test_delete_everything_returns_to_empty_state(self):
        assets = [self.make_asset(dates=["2026-02-02"], status="confirmed"), self.make_asset()]
        for asset in assets:
            self.assertEqual(self.client.delete(f"/api/assets/{asset['id']}").status_code, 200)
        self.assertEqual(self.search(), {"items": [], "total": 0})
        stats = self.get_json("/api/stats")
        self.assertEqual(
            (stats["assets"], stats["undated"], stats["needs_review"], stats["latest_date"]), (0, 0, 0, None)
        )
        self.assertEqual(self.get_json("/api/calendar", month="2026-02"), {"days": []})


if __name__ == "__main__":
    import unittest

    unittest.main()
