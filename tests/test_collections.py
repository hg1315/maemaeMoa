"""캡처 보관함과 모음 계약 테스트. 기준: docs/api-contract.md "캡처 보관함과 모음 › 모음"(계약 9a0f5a7).

이미지는 Pillow로 만든 단색 이미지, 이름·날짜는 지어낸 것이다. 가장 중요한 불변식은 "모든 모음의 count가 그
query로 GET /api/assets를 불렀을 때의 total과 같다"와 "여러 장 고치기는 전부 아니면 전무"다.
"""

import sys
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from moa_testkit import MALFORMED_ID_STATUSES, MoaTestCase  # noqa: E402
from test_analysis import AnalysisCase  # noqa: E402

GROUPS = [("user", "내 모음"), ("kind", "유형"), ("instrument", "종목"), ("month", "월"), ("state", "정리할 것")]
ITEM_KEYS = {"id", "name", "count", "covers", "latest_date", "query"}
KIND_NAMES = [("trade", "체결 내역"), ("holdings", "보유 현황"), ("profit", "실현손익"), ("memo", "메모"), ("other", "기타")]


class CollectionCase(MoaTestCase):
    REQUIRES = ("collections",)

    def collections(self):
        body = self.get_json("/api/collections")
        self.assert_collections_shape(body)
        return body

    def group(self, body, key):
        return next(group for group in body["groups"] if group["key"] == key)["items"]

    def by_id(self, body):
        return {item["id"]: item for group in body["groups"] for item in group["items"]}

    def assert_collections_shape(self, body):
        self.assertEqual(set(body), {"total", "groups"})
        self.assertEqual([(g["key"], g["title"]) for g in body["groups"]], GROUPS, "그룹은 다섯 개가 이 순서로")
        for group in body["groups"]:
            self.assertEqual(set(group), {"key", "title", "items"})
            for item in group["items"]:
                self.assertEqual(set(item), ITEM_KEYS, item)
                self.assertIsInstance(item["name"], str)
                self.assertTrue(item["name"])
                self.assertIs(type(item["count"]), int)
                self.assertGreaterEqual(item["count"], 1, "빈 모음은 없다")
                self.assertLessEqual(len(item["covers"]), 4)
                self.assertIsInstance(item["query"], dict)

    def assert_counts_match_queries(self, body=None):
        """핵심 불변식: count == GET /api/assets?{query}의 total, covers == 그 목록의 앞 4개, latest_date == 그 캡처들의 최근 날짜."""
        body = body or self.collections()
        self.assertEqual(body["total"], self.search()["total"])
        for group in body["groups"]:
            for item in group["items"]:
                with self.subTest(item["id"]):
                    listed = self.search(limit=200, **{k.rstrip("_"): v for k, v in item["query"].items()})
                    self.assertEqual(item["count"], listed["total"], f"{item['id']} count와 query의 total이 다릅니다.")
                    ids = [asset["id"] for asset in listed["items"]]
                    self.assertEqual(item["covers"], ids[:4], "covers는 record 정렬의 앞 4개")
                    if group["key"] != "month":   # 월 모음의 latest_date는 계약이 모호하다(C-8)
                        dates = [d for asset in listed["items"] for d in asset["dates"]]
                        self.assertEqual(item["latest_date"], max(dates) if dates else None)


class CollectionListTests(CollectionCase):
    """지어낸 캡처 6장.

    a trade    2026-02-02            기아            분할매수       confirmed
    b trade    2026-02-10,03-05      기아·현대차      분할매수·ETF
    c holdings (날짜 없음)            현대차          ETF
    d profit   2024-02-10            —              —              confirmed
    e other    (날짜 없음)            삼성전자         —
    f memo     2026-03-31            NAVER          장기
    """

    def setUp(self):
        super().setUp()
        self.a = self.make_asset(kind="trade", side="buy", dates=["2026-02-02"], instruments=["기아"],
                                 tags=["분할매수"], status="confirmed")
        self.b = self.make_asset(kind="trade", side="sell", dates=["2026-02-10", "2026-03-05"],
                                 instruments=["기아", "현대차"], tags=["분할매수", "ETF"])
        self.c = self.make_asset(kind="holdings", instruments=["현대차"], tags=["ETF"])
        self.d = self.make_asset(kind="profit", dates=["2024-02-10"], status="confirmed")
        self.e = self.make_asset(instruments=["삼성전자"])
        self.f = self.make_asset(kind="memo", dates=["2026-03-31"], instruments=["NAVER"], tags=["장기"])

    def summary(self, body, key):
        return [(item["id"], item["name"], item["count"], item["latest_date"]) for item in self.group(body, key)]

    def test_every_count_matches_its_query(self):
        self.assert_counts_match_queries()

    def test_user_collections_are_tags(self):
        body = self.collections()
        self.assertEqual(body["total"], 6)
        self.assertEqual(self.summary(body, "user"), [
            ("tag:ETF", "ETF", 2, "2026-03-05"),          # 장수 내림차순, 같으면 이름
            ("tag:분할매수", "분할매수", 2, "2026-03-05"),
            ("tag:장기", "장기", 1, "2026-03-31"),
        ])
        self.assertEqual(self.by_id(body)["tag:분할매수"]["query"], {"tag": "분할매수"})

    def test_kind_collections(self):
        body = self.collections()
        self.assertEqual(
            [(item["id"], item["name"], item["count"], item["latest_date"], item["query"]) for item in self.group(body, "kind")],
            [("kind:trade", "체결 내역", 2, "2026-03-05", {"kind": "trade"}),
             ("kind:holdings", "보유 현황", 1, None, {"kind": "holdings"}),
             ("kind:profit", "실현손익", 1, "2024-02-10", {"kind": "profit"}),
             ("kind:memo", "메모", 1, "2026-03-31", {"kind": "memo"}),
             ("kind:other", "기타", 1, None, {"kind": "other"})],
        )

    def test_instrument_collections(self):
        """latest_date 내림차순, 같으면 이름, 날짜 없는 종목은 맨 뒤(A66)."""
        body = self.collections()
        self.assertEqual(self.summary(body, "instrument"), [
            ("instrument:NAVER", "NAVER", 1, "2026-03-31"),
            ("instrument:기아", "기아", 2, "2026-03-05"),
            ("instrument:현대차", "현대차", 2, "2026-03-05"),
            ("instrument:삼성전자", "삼성전자", 1, None),
        ])
        self.assertEqual(self.by_id(body)["instrument:기아"]["query"], {"instrument": "기아"})

    def test_month_collections(self):
        """최신 달부터. query는 그 달 1일~말일(윤년 2월 포함)."""
        body = self.collections()
        months = self.group(body, "month")
        # 이름 '2026년 2월'은 Lead가 계약으로 인정한 해석(2026-11-28)
        self.assertEqual([(item["id"], item["name"], item["count"], item["query"]) for item in months], [
            ("month:2026-03", "2026년 3월", 2, {"from": "2026-03-01", "to": "2026-03-31"}),
            ("month:2026-02", "2026년 2월", 2, {"from": "2026-02-01", "to": "2026-02-28"}),
            ("month:2024-02", "2024년 2월", 1, {"from": "2024-02-01", "to": "2024-02-29"}),
        ])

    def test_state_collections(self):
        body = self.collections()
        self.assertEqual(
            [(item["id"], item["name"], item["count"], item["query"]) for item in self.group(body, "state")],
            [("state:needs_review", "확인 필요", 4, {"status": "needs_review"}),
             ("state:undated", "날짜 없음", 2, {"status": "undated"})],
        )

    def test_empty_collections_disappear(self):
        self.patch_ok(self.f["id"], {"tags": []})
        self.patch_ok(self.d["id"], {"kind": "other"})
        body = self.collections()
        self.assertNotIn("tag:장기", self.by_id(body))
        self.assertNotIn("kind:profit", self.by_id(body))
        self.assertEqual(self.by_id(body)["kind:other"]["count"], 2)
        self.assert_counts_match_queries(body)

    def test_covers_are_the_first_four_in_list_order(self):
        for index in range(5):
            self.make_asset(tags=["분할매수"], dates=[f"2025-0{index + 1}-15"])
        body = self.collections()
        item = self.by_id(body)["tag:분할매수"]
        self.assertEqual(item["count"], 7)
        self.assertEqual(len(item["covers"]), 4)
        self.assertEqual(item["covers"][:2], [self.b["id"], self.a["id"]], "최근 기록 날짜가 앞")
        self.assert_counts_match_queries(body)

    def test_spaceless_variants_are_one_collection(self):
        self.make_asset(instruments=["kodex 200"], tags=["분할 매수"], dates=["2026-01-05"])
        self.make_asset(instruments=["KODEX200"], dates=["2026-01-06"])
        body = self.collections()
        self.assertEqual(self.by_id(body)["tag:분할매수"]["count"], 3, "공백만 다른 태그가 따로 모음이 됐습니다.")
        names = [item["name"] for item in self.group(body, "instrument")]
        self.assertEqual(sum(1 for name in names if name.replace(" ", "").lower() == "kodex200"), 1)
        self.assert_counts_match_queries(body)

    def test_empty_library_and_login(self):
        for asset in (self.a, self.b, self.c, self.d, self.e, self.f):
            self.assertEqual(self.client.delete(f"/api/assets/{asset['id']}").status_code, 200)
        body = self.collections()
        self.assertEqual(body["total"], 0)
        self.assertEqual([group["items"] for group in body["groups"]], [[]] * 5)
        self.forget_cookies()
        self.assert_error(self.client.get("/api/collections"), 401)


# ---------------------------------------------------------------------------
# 여러 장 한꺼번에
# ---------------------------------------------------------------------------


class BulkCase(CollectionCase):
    REQUIRES = ("collections", "bulk_edit")

    def setUp(self):
        super().setUp()
        self.a = self.make_asset(kind="trade", tags=["ETF"], dates=["2026-02-02"])
        self.b = self.make_asset(kind="holdings", tags=["장기"])
        self.c = self.make_asset()

    def bulk(self, body, **kwargs):
        return self.client.post("/api/assets/bulk", json=body, **kwargs)

    def bulk_ok(self, body):
        response = self.bulk(body)
        self.assertEqual(response.status_code, 200, response.text[:300])
        self.assertEqual(set(response.json()), {"updated"})
        return response.json()["updated"]

    def snapshot(self):
        return {asset["id"]: self.get_asset(asset["id"]) for asset in (self.a, self.b, self.c)}


class BulkEditTests(BulkCase):
    def test_add_tags_puts_captures_in_a_collection(self):
        self.assertEqual(self.bulk_ok({"ids": [self.a["id"], self.c["id"]], "add_tags": ["모아보기", " etf "]}), 2)
        self.assertEqual(self.get_asset(self.a["id"])["tags"], ["ETF", "모아보기"])
        self.assertEqual(self.get_asset(self.c["id"])["tags"], ["모아보기", "ETF"], "먼저 저장된 표기 'ETF'로 붙는다")
        body = self.collections()
        self.assertEqual(self.by_id(body)["tag:모아보기"]["count"], 2)
        self.assertEqual(self.by_id(body)["tag:ETF"]["count"], 2)
        self.assert_counts_match_queries(body)

    def test_remove_tags_and_the_last_one_empties_the_collection(self):
        self.assertEqual(self.bulk_ok({"ids": [self.a["id"], self.b["id"]], "remove_tags": ["etf", "장기"]}), 2)
        self.assertEqual(self.get_asset(self.a["id"])["tags"], [])
        self.assertEqual(self.get_asset(self.b["id"])["tags"], [])
        ids = self.by_id(self.collections())
        self.assertNotIn("tag:ETF", ids)
        self.assertNotIn("tag:장기", ids)

    def test_kind_and_status(self):
        self.assertEqual(self.bulk_ok({"ids": [self.b["id"], self.c["id"]], "kind": "memo", "status": "confirmed"}), 2)
        for asset in (self.b, self.c):
            stored = self.get_asset(asset["id"])
            self.assertEqual((stored["kind"], stored["status"]), ("memo", "confirmed"))
        self.assertEqual(self.get_asset(self.a["id"])["kind"], "trade", "고르지 않은 캡처가 바뀌었습니다.")
        self.assert_counts_match_queries()

    def test_combined_change_in_one_request(self):
        self.bulk_ok({"ids": [self.a["id"]], "add_tags": ["새태그"], "remove_tags": ["ETF"], "kind": "profit"})
        stored = self.get_asset(self.a["id"])
        self.assertEqual((stored["tags"], stored["kind"]), (["새태그"], "profit"))

    def test_updated_counts_only_captures_that_changed(self):
        """Lead가 인정한 해석: updated는 실제로 바뀐 사진 수."""
        self.assertEqual(self.bulk_ok({"ids": [self.a["id"], self.b["id"]], "add_tags": ["etf"]}), 1, "a는 이미 ETF")
        self.assertEqual(self.bulk_ok({"ids": [self.a["id"], self.b["id"]], "add_tags": ["ETF"]}), 0)
        self.assertEqual(self.bulk_ok({"ids": [self.a["id"], self.c["id"]], "kind": "trade"}), 1, "a는 이미 trade")
        self.assertEqual(self.bulk_ok({"ids": [self.c["id"]], "remove_tags": ["없는태그"]}), 0)
        self.assertEqual(self.get_asset(self.b["id"])["tags"], ["장기", "ETF"])

    def test_same_tag_added_and_removed_is_422(self):
        """Lead가 인정한 해석: 같은 태그(대소문자·공백 무시)를 넣고 빼는 요청은 422."""
        before = self.snapshot()
        for add, remove in ((["ETF"], ["ETF"]), (["분할 매수"], ["분할매수"]), (["X", "etf"], ["ETF"])):
            with self.subTest(add=add, remove=remove):
                self.assert_error(self.bulk({"ids": [self.a["id"]], "add_tags": add, "remove_tags": remove}), 422)
        self.assertEqual(self.snapshot(), before)

    def test_unknown_id_changes_nothing(self):
        before = self.snapshot()
        for missing in (str(uuid.uuid4()),):
            self.assert_error(self.bulk({"ids": [self.a["id"], missing], "add_tags": ["X"], "kind": "memo"}), 404)
        self.assert_error(self.bulk({"ids": [self.a["id"], "not-a-uuid"], "add_tags": ["X"]}), MALFORMED_ID_STATUSES)
        self.assertEqual(self.snapshot(), before, "없는 id가 섞였는데 일부를 바꿨습니다.")

    def test_tag_limit_on_any_capture_changes_nothing(self):
        """30개를 넘는 사진이 하나라도 생기면 422이고 다른 사진도 바뀌지 않는다."""
        self.patch_ok(self.b["id"], {"tags": [f"태그{index}" for index in range(29)]})
        before = self.snapshot()
        self.assert_error(self.bulk({"ids": [self.a["id"], self.b["id"]], "add_tags": ["추가1", "추가2"]}), 422)
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(self.bulk_ok({"ids": [self.a["id"], self.b["id"]], "add_tags": ["추가1"]}), 2)
        self.assertEqual(len(self.get_asset(self.b["id"])["tags"]), 30)

    def test_validation(self):
        before = self.snapshot()
        a = self.a["id"]
        too_many = [str(uuid.uuid4()) for _ in range(201)]
        for label, body in (
            ("빈 본문", {}),
            ("ids 없음", {"add_tags": ["X"]}),
            ("빈 ids", {"ids": [], "add_tags": ["X"]}),
            ("바꿀 것 없음", {"ids": [a]}),
            ("201개", {"ids": too_many, "add_tags": ["X"]}),
            ("알 수 없는 kind", {"ids": [a], "kind": "stock"}),
            ("status=undated", {"ids": [a], "status": "undated"}),
            ("태그가 배열이 아님", {"ids": [a], "add_tags": "X"}),
            ("61자 태그", {"ids": [a], "add_tags": ["가" * 61]}),
            ("알 수 없는 필드", {"ids": [a], "add_tags": ["X"], "dates": ["2026-01-01"]}),
            ("ids가 배열이 아님", {"ids": a, "add_tags": ["X"]}),
            ("본문이 배열", [a]),
        ):
            with self.subTest(label):
                self.assert_error(self.bulk(body), 422, label)
        self.assertEqual(self.snapshot(), before)
        # 200개까지는 형식 검사를 통과한다(없는 id라서 404)
        self.assert_error(self.bulk({"ids": [str(uuid.uuid4()) for _ in range(200)], "add_tags": ["X"]}), 404)

    def test_login_and_origin(self):
        body = {"ids": [self.a["id"]], "add_tags": ["X"]}
        self.assert_error(self.bulk(body, headers={"Origin": "http://evil.example"}), 403)
        self.forget_cookies()
        self.assert_error(self.bulk(body), 401)
        self.assertTrue(self.login().is_success)
        self.assertEqual(self.get_asset(self.a["id"])["tags"], ["ETF"])


class BulkKindWithRecognitionTests(AnalysisCase):
    """계약: 여러 장 고치기의 kind는 사용자가 정한 것으로 쳐서 analysis.applied에서 kind가 빠진다."""

    REQUIRES = ("analysis", "collections", "bulk_edit")

    def test_bulk_kind_removes_kind_from_applied(self):
        asset = self.analyzed("체결 내역\n매수")
        self.assertIn("kind", asset["analysis"]["applied"])
        response = self.client.post("/api/assets/bulk", json={"ids": [asset["id"]], "kind": "holdings"})
        self.assertEqual(response.status_code, 200, response.text[:300])
        stored = self.get_asset(asset["id"])
        self.assertEqual(stored["kind"], "holdings")
        self.assertNotIn("kind", stored["analysis"]["applied"])
        self.assertIn("side", stored["analysis"]["applied"], "kind만 빠져야 합니다.")


# ---------------------------------------------------------------------------
# 내 모음 이름 바꾸기·지우기
# ---------------------------------------------------------------------------


class CollectionEditTests(CollectionCase):
    REQUIRES = ("collections", "collection_edit")

    def setUp(self):
        super().setUp()
        self.a = self.make_asset(tags=["분할매수"], dates=["2026-02-02"])
        self.b = self.make_asset(tags=["분할매수", "ETF"], dates=["2026-02-03"])
        self.c = self.make_asset(tags=["ETF", "장기"])

    def rename(self, source, target, **kwargs):
        return self.client.post("/api/collections/rename", json={"from": source, "to": target}, **kwargs)

    def delete(self, name, **kwargs):
        return self.client.post("/api/collections/delete", json={"name": name}, **kwargs)

    def tags(self, asset):
        return self.get_asset(asset["id"])["tags"]

    def test_rename(self):
        response = self.rename("장기", "장기 보유")
        self.assertEqual(response.status_code, 200, response.text[:300])
        self.assertEqual(response.json(), {"updated": 1})
        self.assertEqual(sorted(self.tags(self.c)), sorted(["ETF", "장기 보유"]))
        ids = self.by_id(self.collections())
        self.assertNotIn("tag:장기", ids)
        self.assertEqual(ids["tag:장기 보유"]["count"], 1)
        self.assert_counts_match_queries()

    def test_rename_into_an_existing_collection_merges(self):
        response = self.rename("ETF", "분할매수")
        self.assertEqual(response.status_code, 200, response.text[:300])
        self.assertEqual(response.json(), {"updated": 2})
        self.assertEqual(self.tags(self.b), ["분할매수"], "두 태그를 다 가진 사진에 같은 태그가 두 번 생겼습니다.")
        self.assertEqual(sorted(self.tags(self.c)), sorted(["분할매수", "장기"]))
        ids = self.by_id(self.collections())
        self.assertNotIn("tag:ETF", ids)
        self.assertEqual(ids["tag:분할매수"]["count"], 3)
        self.assert_counts_match_queries()

    def test_delete_keeps_the_captures(self):
        response = self.delete("etf")   # 이름은 대소문자·공백을 무시해 같은 것으로 본다
        self.assertEqual(response.status_code, 200, response.text[:300])
        self.assertEqual(response.json(), {"updated": 2})
        self.assertEqual(self.search()["total"], 3, "모음을 지웠더니 캡처가 사라졌습니다.")
        self.assertEqual(self.tags(self.b), ["분할매수"])
        self.assertEqual(self.tags(self.c), ["장기"])
        self.assertNotIn("tag:ETF", self.by_id(self.collections()))

    def test_unknown_or_invalid(self):
        before = [self.tags(asset) for asset in (self.a, self.b, self.c)]
        self.assert_error(self.rename("없는모음", "새이름"), 404)
        self.assert_error(self.delete("없는모음"), 404)
        for label, response in (
            ("빈 새 이름", self.rename("ETF", "  ")),
            ("61자 새 이름", self.rename("ETF", "가" * 61)),
            ("to 없음", self.client.post("/api/collections/rename", json={"from": "ETF"})),
            ("name 없음", self.client.post("/api/collections/delete", json={})),
            ("알 수 없는 필드", self.client.post("/api/collections/delete", json={"name": "ETF", "all": True})),
        ):
            with self.subTest(label):
                self.assert_error(response, 422, label)
        self.assertEqual([self.tags(asset) for asset in (self.a, self.b, self.c)], before)

    def test_login_and_origin(self):
        self.assert_error(self.delete("ETF", headers={"Origin": "http://evil.example"}), 403)
        self.assert_error(self.rename("ETF", "X", headers={"Origin": "http://evil.example"}), 403)
        self.forget_cookies()
        self.assert_error(self.delete("ETF"), 401)
        self.assert_error(self.rename("ETF", "X"), 401)
        self.assertTrue(self.login().is_success)
        self.assertEqual(self.tags(self.c), ["ETF", "장기"])


if __name__ == "__main__":
    import unittest

    unittest.main()
