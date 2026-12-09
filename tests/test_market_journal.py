"""F39 시장 일지(앱 제보 34) 테스트. 기준: docs/api-contract.md "F39 / 0.22.0 시장 일지".

숫자는 모두 지어낸 작은 값이다(실제 지수·수익이 아니다).
"""

import io
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
import zipfile
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fastapi.testclient import TestClient  # noqa: E402

from moa_testkit import OK, SESSION_TMP, MoaTestCase, requires  # noqa: E402

ENTRY_KEYS = {"date", "kospi", "kosdaq", "today_profit", "total_profit", "memo", "assets", "created_at", "updated_at"}
INDEX_KEYS = {"close", "change", "change_pct", "individual", "foreign", "institution"}
EMPTY_INDEX = dict.fromkeys(INDEX_KEYS)

SAMPLE = {
    "kospi": {"close": 1234.56, "change": 12.34, "change_pct": 1.01, "individual": -111, "foreign": 222, "institution": -33},
    "kosdaq": {"close": 456.78, "change": -4.5, "change_pct": -0.98, "individual": 44, "foreign": -55, "institution": 6},
    "today_profit": -12345,
    "total_profit": 678900,
    "memo": "  반도체 강세  ",
}

# 지어낸 지수 화면 글자(인식 결과 모양). ▲·▼, 콤마, 억원 순매수, 원 금액.
SCREEN_TEXT = """09:41
코스피
1,111.11
▲ 11.11 +1.01%
개인 -1,212 외국인 +343 기관 -56
코스닥
333.33
▼ 2.22 -0.99%
개인 +77
외국인 -88
기관 9
오늘의 투자수익
-54,321원
누적 수익 1,098,765원
"""


class JournalCase(MoaTestCase):
    def put(self, day, body, client=None):
        return (client or self.client).put(f"/api/market-journal/{day}", json=body)

    def put_ok(self, day, body):
        response = self.put(day, body)
        self.assertEqual(response.status_code, OK, response.text[:300])
        entry = response.json()
        self.assertEqual(set(entry), ENTRY_KEYS)
        self.assertEqual(set(entry["kospi"]), INDEX_KEYS)
        self.assertEqual(set(entry["kosdaq"]), INDEX_KEYS)
        return entry

    def assert_field_error(self, response, field=None):
        self.assertEqual(response.status_code, 422, response.text[:300])
        body = response.json()
        self.assertIsInstance(body.get("detail"), str)
        if field is not None:
            self.assertEqual(body.get("field"), field)


class MarketJournalApiTests(JournalCase):
    def test_put_get_and_replace(self):
        entry = self.put_ok("2026-03-02", {**SAMPLE, "asset_ids": []})
        self.assertEqual(entry["date"], "2026-03-02")
        self.assertEqual(entry["kospi"], SAMPLE["kospi"])
        self.assertEqual(entry["kosdaq"], SAMPLE["kosdaq"])
        self.assertEqual((entry["today_profit"], entry["total_profit"]), (-12345, 678900))
        self.assertEqual(entry["memo"], "반도체 강세")
        self.assertEqual(entry["assets"], [])
        self.assertEqual(self.get_json("/api/market-journal/2026-03-02"), entry)

        # 통째로 바꾼다: 빠진 키는 비운다. 만든 시각은 그대로.
        replaced = self.put_ok("2026-03-02", {"total_profit": 5})
        self.assertEqual(replaced["kospi"], EMPTY_INDEX)
        self.assertEqual(replaced["kosdaq"], EMPTY_INDEX)
        self.assertEqual((replaced["today_profit"], replaced["total_profit"], replaced["memo"]), (None, 5, None))
        self.assertEqual(replaced["created_at"], entry["created_at"])

    def test_rounds_and_accepts_partial_index(self):
        entry = self.put_ok("2026-03-03", {"kospi": {"close": 100.456, "change_pct": 0}})
        self.assertEqual(entry["kospi"], {**EMPTY_INDEX, "close": 100.46, "change_pct": 0})

    def test_validation(self):
        cases = [
            ({}, None),
            ({"memo": "   "}, None),
            ({"kospi": {}, "kosdaq": None}, None),
            ({"profit": 1}, None),
            ({"kospi": {"open": 1}}, "kospi"),
            ({"kospi": [1]}, "kospi"),
            ({"kospi": {"close": 0}}, "kospi.close"),
            ({"kospi": {"close": "1,000"}}, "kospi.close"),
            ({"kosdaq": {"change": True}}, "kosdaq.change"),
            ({"kosdaq": {"change_pct": 1000}}, "kosdaq.change_pct"),
            ({"kosdaq": {"individual": 1.5}}, "kosdaq.individual"),
            ({"kospi": {"foreign": 10**7}}, "kospi.foreign"),
            ({"today_profit": 1.5}, "today_profit"),
            ({"total_profit": 10**13}, "total_profit"),
            ({"today_profit": "100"}, "today_profit"),
            ({"memo": 3}, "memo"),
            ({"memo": "가" * 1001}, "memo"),
            ({"asset_ids": "x"}, "asset_ids"),
            ({"asset_ids": ["00000000-0000-0000-0000-000000000000"]}, "asset_ids"),
        ]
        for body, field in cases:
            with self.subTest(body=body):
                self.assert_field_error(self.put("2026-03-04", body), field)
        self.assert_field_error(self.put("2026-02-30", {"total_profit": 1}), "date")
        self.assertEqual(self.client.get("/api/market-journal/2026-13-01").status_code, 422)
        self.assertEqual(self.get_json("/api/market-journal")["total"], 0, "실패한 요청은 아무것도 남기지 않는다")

    def test_not_found_and_delete(self):
        missing = self.client.get("/api/market-journal/2026-03-05")
        self.assertEqual(missing.status_code, 404)
        self.assertEqual(missing.json()["detail"], "시장 일지를 찾을 수 없습니다.")
        self.assertEqual(self.client.delete("/api/market-journal/2026-03-05").status_code, 404)
        self.put_ok("2026-03-05", {"memo": "메모만"})
        self.assertEqual(self.client.delete("/api/market-journal/2026-03-05").json(), {"ok": True})
        self.assertEqual(self.client.get("/api/market-journal/2026-03-05").status_code, 404)

    def test_list_range_and_order(self):
        for day in ("2026-01-05", "2026-02-10", "2026-02-11", "2026-03-01"):
            self.put_ok(day, {"memo": day})
        body = self.get_json("/api/market-journal")
        self.assertEqual(body["total"], 4)
        self.assertEqual([item["date"] for item in body["items"]], ["2026-03-01", "2026-02-11", "2026-02-10", "2026-01-05"])
        ranged = self.get_json("/api/market-journal", **{"from": "2026-02-01", "to": "2026-02-28", "order": "asc"})
        self.assertEqual([item["date"] for item in ranged["items"]], ["2026-02-10", "2026-02-11"])
        self.assertEqual(ranged["total"], 2)
        page = self.get_json("/api/market-journal", limit=1, offset=1)
        self.assertEqual(([item["date"] for item in page["items"]], page["total"]), (["2026-02-11"], 4))
        self.assertEqual(self.client.get("/api/market-journal", params={"order": "up"}).status_code, 422)

    def test_years_lists_every_year_once(self):
        self.assertEqual(self.get_json("/api/market-journal/years"), {"years": []})
        for day in ("2026-01-05", "2024-07-01", "2026-03-01", "2926-02-03", "0026-02-03"):
            self.put_ok(day, {"memo": "합성"})
        # 잘못 적은 해(2926·0026)도 칩으로 보여야 찾아 고칠 수 있다. 빈 해(2025)는 없다.
        self.assertEqual(self.get_json("/api/market-journal/years"), {"years": ["0026", "2024", "2026", "2926"]})
        typo = self.get_json("/api/market-journal", **{"from": "0026-01-01", "to": "0026-12-31"})
        self.assertEqual([item["date"] for item in typo["items"]], ["0026-02-03"])

    def test_assets_link_and_follow_deletes(self):
        first = self.upload_one()
        second = self.upload_one()
        entry = self.put_ok("2026-03-06", {"asset_ids": [second["id"], first["id"], second["id"]]})
        self.assertEqual([asset["id"] for asset in entry["assets"]], [second["id"], first["id"]], "순서를 지키고 겹침은 하나로")
        self.assertEqual(entry["assets"][0]["thumbnail_url"], f"/api/assets/{second['id']}/thumbnail")
        self.assertEqual(self.client.get(entry["assets"][0]["thumbnail_url"]).status_code, OK)
        self.assert_field_error(self.put("2026-03-07", {"asset_ids": [self.upload_one()["id"] for _ in range(11)]}), "asset_ids")

        # 사진을 지우면 일지에서도 빠진다.
        self.assertEqual(self.client.delete(f"/api/assets/{second['id']}").status_code, OK)
        self.assertEqual([a["id"] for a in self.get_json("/api/market-journal/2026-03-06")["assets"]], [first["id"]])
        # 일지를 지워도 사진은 남는다.
        self.assertEqual(self.client.delete("/api/market-journal/2026-03-06").json(), {"ok": True})
        self.assertEqual(self.get_asset(first["id"])["id"], first["id"])

    def test_requires_login(self):
        self.put_ok("2026-03-08", {"memo": "x"})
        anonymous = TestClient(self.server.address, raise_server_exceptions=False)
        for method, path, kwargs in self.requests():
            with self.subTest(f"{method} {path}"):
                self.assertEqual(anonymous.request(method, path, **kwargs).status_code, 401)

    @requires("devices")
    def test_device_token_is_refused(self):
        self.put_ok("2026-03-08", {"memo": "x"})
        paired = TestClient(self.server.address, raise_server_exceptions=False).post(
            "/api/devices/pair", json={"username": self.USERNAME, "password": self.PASSWORD, "name": "합성 폰"})
        self.assertEqual(paired.status_code, OK, paired.text[:200])
        headers = {"Authorization": f"Bearer {paired.json()['token']}"}
        device = TestClient(self.server.address, raise_server_exceptions=False)
        for method, path, kwargs in self.requests():
            with self.subTest(f"{method} {path}"):
                self.assertEqual(device.request(method, path, headers=headers, **kwargs).status_code, 401)
        self.assertEqual(self.get_json("/api/market-journal/2026-03-08")["memo"], "x")

    def requests(self):
        return [
            ("GET", "/api/market-journal", {}),
            ("GET", "/api/market-journal/2026-03-08", {}),
            ("GET", "/api/market-journal/suggest?asset_id=x", {}),
            ("PUT", "/api/market-journal/2026-03-08", {"json": {"memo": "y"}}),
            ("DELETE", "/api/market-journal/2026-03-08", {}),
        ]

    def test_backup_contains_journal(self):
        self.put_ok("2026-03-09", {"memo": "백업일지메모"})
        response = self.client.get("/api/export/backup")
        self.assertEqual(response.status_code, OK)
        archive = zipfile.ZipFile(io.BytesIO(response.content))
        root = Path(tempfile.mkdtemp(prefix="mj-", dir=SESSION_TMP))
        self.addCleanup(shutil.rmtree, root, True)
        (root / "copy.db").write_bytes(archive.read("moa.sqlite3"))
        connection = sqlite3.connect(root / "copy.db")
        try:
            rows = connection.execute("SELECT date, memo FROM market_journal").fetchall()
        finally:
            connection.close()
        self.assertEqual(rows, [("2026-03-09", "백업일지메모")])

    def test_suggest_without_ocr(self):
        asset = self.upload_one(metadata={"kind": "memo", "dates": ["2026-03-10"], "tags": ["시장 일지"]})
        body = self.get_json("/api/market-journal/suggest", asset_id=asset["id"])
        self.assertEqual(body["kospi"], EMPTY_INDEX)
        self.assertEqual((body["today_profit"], body["total_profit"]), (None, None))
        self.assertIsNone(body["date"])
        self.assertEqual(body["state"], "skipped")
        self.assertEqual(self.client.get("/api/market-journal/suggest", params={"asset_id": "nope"}).status_code, 404)
        self.assertEqual(self.client.get("/api/market-journal/suggest").status_code, 422)


class MarketJournalSuggestTests(JournalCase):
    ENV = {"MOA_OCR": "auto"}

    def app_options(self):
        return {"ocr": lambda path: SCREEN_TEXT, "sync_analysis": True}

    def test_reads_index_screen(self):
        asset = self.upload_one(metadata={"kind": "memo", "dates": ["2026-03-11"], "tags": ["시장 일지"]})
        body = self.get_json("/api/market-journal/suggest", asset_id=asset["id"])
        self.assertEqual(body["state"], "done")
        self.assertEqual(body["kospi"], {"close": 1111.11, "change": 11.11, "change_pct": 1.01,
                                         "individual": -1212, "foreign": 343, "institution": -56})
        self.assertEqual(body["kosdaq"], {"close": 333.33, "change": -2.22, "change_pct": -0.99,
                                          "individual": 77, "foreign": -88, "institution": 9})
        self.assertEqual((body["today_profit"], body["total_profit"]), (-54321, 1098765))
        # 읽기만 한다: 일지도 거래도 만들지 않는다.
        self.assertEqual(self.get_json("/api/market-journal")["total"], 0)
        self.assertEqual(self.get_json("/api/trades", asset_id=asset["id"])["items"], [])
        self.assertEqual(self.get_asset(asset["id"])["kind"], "memo")


# 0.22.2(앱 제보 36): 부호 없이 `하락`·`상승` 낱말로만 방향을 적은 화면. 상승·하락 종목 수 줄은 방향이 아니다.
WORD_SCREEN_TEXT = """코스피
1,111.11
11.11 1.01% 하락
상승 333 하락 444
코스닥
333.33
2.22 0.99% 상승
"""


class MarketJournalWordDirectionTests(JournalCase):
    ENV = {"MOA_OCR": "auto"}

    def app_options(self):
        return {"ocr": lambda path: WORD_SCREEN_TEXT, "sync_analysis": True}

    def test_reads_fall_word(self):
        asset = self.upload_one(metadata={"kind": "memo", "dates": ["2026-03-12"], "tags": ["시장 일지"]})
        body = self.get_json("/api/market-journal/suggest", asset_id=asset["id"])
        self.assertEqual((body["kospi"]["change"], body["kospi"]["change_pct"]), (-11.11, -1.01))
        self.assertEqual((body["kosdaq"]["change"], body["kosdaq"]["change_pct"]), (2.22, 0.99))


# 0.23.0(앱 제보 42): 투자 현황 요약 화면 모양(지어낸 값). 지수 값 뒤 ▼, 다음 줄 전일 대비, 등락률 줄, 순매수 한 줄,
# 오늘의 투자수익(다음 줄 금액), 큰 잔고, 오늘의 수익(보조), 날짜, 총 입금액, 누적 수익.
SUMMARY_SCREEN_TEXT = """KOSPI 장마감
1,111.11 ▼
11.11
-1.01%
개인 +12 외국인 -34 기관 +5
KOSDAQ 장마감
333.33 ▲
2.22
+0.99%
개인 -6 외국인 +7 기관 -8
오늘의 투자수익은
-4,321원
9,876,543원
ⓘ 오늘의 수익 -1,111원 (4.14%)
📅 12월 30일 투자 현황 요약
💰 총 입금액 : 5,555,555원
🏆 누적 수익 : -76,543원
"""


class MarketJournalSummaryReadTests(unittest.TestCase):
    """read_screen만 부른다(서버 없음)."""

    def read(self, text, today=date(2026, 12, 31)):
        from app.market_journal import read_screen

        return read_screen(text, today=today)

    def test_reads_summary_screen(self):
        body = self.read(SUMMARY_SCREEN_TEXT)
        self.assertEqual((body["kospi"]["close"], body["kospi"]["change_pct"]), (1111.11, -1.01))
        self.assertEqual((body["kosdaq"]["close"], body["kosdaq"]["change_pct"]), (333.33, 0.99))
        self.assertEqual(body["today_profit"], -4321, "오늘의 투자수익 줄이 먼저다(오늘의 수익 줄·큰 잔고가 아니라)")
        self.assertEqual(body["total_profit"], -76543, "총 입금액이 아니라 누적 수익")
        self.assertEqual(body["date"], "2026-12-30")

    def test_trailing_down_mark(self):
        body = self.read("KOSPI\n1,111.11 ▼\n11.11\n1.01%\n")
        self.assertEqual((body["kospi"]["change"], body["kospi"]["change_pct"]), (-11.11, -1.01))

    def test_today_profit_fallback_only_when_missing(self):
        text = SUMMARY_SCREEN_TEXT.replace("오늘의 투자수익은\n-4,321원\n", "")
        self.assertEqual(self.read(text)["today_profit"], -1111)
        text = "ⓘ 오늘의 수익 +2,222원 (0.10%)\n오늘의 투자수익은 -3,333원\n"
        self.assertEqual(self.read(text)["today_profit"], -3333)

    def test_next_line_must_be_amount_only(self):
        body = self.read("오늘의 투자수익은\n총 입금액 : 5,555원\n누적 수익\n잔고 8,888원\n")
        self.assertEqual((body["today_profit"], body["total_profit"]), (None, None))
        # 다음 줄 금액 뒤의 수익률 괄호는 받는다.
        body = self.read("오늘의 투자수익은\n+1,234원 (0.5%)\n누적 수익 :\n-2,345원(-1.25%)\n")
        self.assertEqual((body["today_profit"], body["total_profit"]), (1234, -2345))
        body = self.read("오늘의 투자수익은\n총 입금액 : 5,555원 (0.5%)\n")
        self.assertIsNone(body["today_profit"])

    def test_year_inference(self):
        line = "12월 30일 투자 현황 요약"
        self.assertEqual(self.read(line, date(2027, 1, 5))["date"], "2026-12-30", "앞날이면 지난해")
        self.assertEqual(self.read(line, date(2026, 12, 30))["date"], "2026-12-30", "오늘은 그해")
        self.assertEqual(self.read("2월 29일 투자 현황", date(2027, 3, 1))["date"], "2024-02-29", "없는 날은 그 전 해")
        self.assertIsNone(self.read("2월 30일 투자 현황")["date"])
        self.assertEqual(self.read("2025년 3월 4일 투자 현황", date(2026, 1, 1))["date"], "2025-03-04")
        self.assertIsNone(self.read("12월 30일 매매 요약")["date"], "현황 줄만 읽는다")


# 0.23.1: 실제 인식 결과를 흉내 낸 지어낸 글자. 첫 번째 읽기는 동그라미 때문에 지수 값을 놓치고
# 전일 대비 값만 `(` 와 함께 남는다. 표시 지운 읽기는 지수 값을 읽지만 ▼은 `ㅋ`·`v`로, 소수점은 빠지기도 한다.
FIRST_READ_TEXT = """KOSPI 111.11 ( -1.11%
+1,212 -343 +56
KOSDAQ   22.22 (-2.22%
오늘의 투자수익은 ©
-4,321원
9,876,543원
0) 오늘의 수익 -4,321원 (4.14%)
oT 12월 30일 투자 현황 요약
¥ 누적 수익 : 76,543원
"""
MARKS_READ_TEXT = """KOSPI           2345.67 ㅋ 111.11  -1.11%
KOSDAQ          65432 v 2222 -2.22%
오늘의 투자수익은 @
4,321
(2) 오늘의 수익 -4,321원 (4.14%)
"""


class MarketJournalCaptureReadTests(unittest.TestCase):
    def read(self, texts):
        from app.market_journal import read_screens

        return read_screens(texts, today=date(2026, 12, 31))

    def test_lone_number_before_percent_is_change(self):
        body = self.read([FIRST_READ_TEXT])
        self.assertEqual(body["kospi"]["close"], None, "전일 대비 값을 지수로 받지 않는다")
        self.assertEqual((body["kospi"]["change"], body["kospi"]["change_pct"]), (-111.11, -1.11))
        self.assertEqual(body["kosdaq"]["close"], None)

    def test_merges_reads(self):
        body = self.read([FIRST_READ_TEXT, MARKS_READ_TEXT])
        self.assertEqual((body["kospi"]["close"], body["kospi"]["change_pct"]), (2345.67, -1.11))
        self.assertEqual((body["kosdaq"]["close"], body["kosdaq"]["change_pct"]), (654.32, -2.22), "빠진 소수점")
        self.assertEqual((body["today_profit"], body["total_profit"], body["date"]), (-4321, 76543, "2026-12-30"))

    def test_fallback_only_when_no_read_has_today(self):
        first = FIRST_READ_TEXT.replace("오늘의 투자수익은 ©\n-4,321원\n", "")
        later = "오늘의 투자수익은\n-1,234원\n"
        self.assertEqual(self.read([first, later])["today_profit"], -1234)
        self.assertEqual(self.read([first])["today_profit"], -4321)

    def test_implausible_close(self):
        self.assertIsNone(self.read(["KOSPI\n999.99\n"])["kospi"]["close"])
        self.assertIsNone(self.read(["KOSDAQ\n299.99\n"])["kosdaq"]["close"])
        self.assertEqual(self.read(["KOSDAQ\n300.00\n"])["kosdaq"]["close"], 300.0)
        self.assertIsNone(self.read(["KOSPI\n1,234,567\n"])["kospi"]["close"], "콤마 있는 큰 수는 소수점을 넣어 보지 않는다")
        self.assertIsNone(self.read(["KOSDAQ\n9876\n"])["kosdaq"]["close"], "네 자리는 소수점을 넣어 보지 않는다")
        self.assertEqual(self.read(["KOSPI\n234567\n"])["kospi"]["close"], 2345.67)
        self.assertIsNone(self.read(["KOSPI\n+1,234\n"])["kospi"]["close"], "부호 붙은 수는 지수가 아니다")

    def test_lone_plausible_number_before_percent_is_close(self):
        body = self.read(["코스피 2,345.67 +0.47%\n코스닥 765.43 -1.20%"])
        self.assertEqual((body["kospi"]["close"], body["kospi"]["change"], body["kospi"]["change_pct"]), (2345.67, None, 0.47))
        self.assertEqual((body["kosdaq"]["close"], body["kosdaq"]["change"], body["kosdaq"]["change_pct"]), (765.43, None, -1.2))
        body = self.read(["KOSPI\n2,345.67 (0.47%)"])
        self.assertEqual((body["kospi"]["close"], body["kospi"]["change"]), (2345.67, None))
        # 지수 값을 이미 읽었으면 다음 줄의 숫자 하나는 전일 대비다.
        body = self.read(["KOSPI 2,345.67\n12.34 (+0.53%)"])
        self.assertEqual((body["kospi"]["close"], body["kospi"]["change"]), (2345.67, 12.34))

    def test_change_range(self):
        self.assertIsNone(self.read(["KOSPI 2,345.67 1,234.56"])["kospi"]["change"], "지수 값 크기의 수는 전일 대비가 아니다")
        self.assertIsNone(self.read(["KOSDAQ 400.00 140.00"])["kosdaq"]["change"], "지수 값의 30% 이상")
        self.assertEqual(self.read(["KOSDAQ 400.00 110.00"])["kosdaq"]["change"], 110.0)
        self.assertIsNone(self.read(["KOSDAQ 765.43 2222 -2.22%"])["kosdaq"]["change"], "소수점 빠진 전일 대비")
        self.assertEqual(self.read(["KOSDAQ 22.22 (-2.22%)"])["kosdaq"]["change"], -22.22)

    def test_merged_change_follows_percent_sign(self):
        body = self.read(["KOSDAQ 765.43 22.22\n", "KOSDAQ 22.22 -2.22%\n"])
        self.assertEqual((body["kosdaq"]["change"], body["kosdaq"]["change_pct"]), (-22.22, -2.22))

    def test_early_out_of_range_number_is_not_change(self):
        cases = [
            (["코스닥 76.54 ▼5.20 -0.72%", "코스닥 765.43 ▼5.20 -0.72%"], "kosdaq", (765.43, -5.2)),
            (["코스피 234.56 ▲12.30 +0.47%", "코스피 2,345.60 ▲12.30 +0.47%"], "kospi", (2345.6, 12.3)),
            (["코스피 12.09 15:30\n2,345.60\n▲12.30 +0.47%"], "kospi", (2345.6, 12.3)),
            (["코스피 15:30 2,345.60 ▲12.30 +0.47%"], "kospi", (2345.6, 12.3)),
        ]
        for texts, market, expected in cases:
            with self.subTest(texts=texts):
                body = self.read(texts)[market]
                self.assertEqual((body["close"], body["change"]), expected)

    def test_merged_change_checked_against_merged_close(self):
        body = self.read(["KOSDAQ 140.00 (+1.00%)", "KOSDAQ 400.00"])
        self.assertEqual((body["kosdaq"]["close"], body["kosdaq"]["change"]), (400.0, None))

    def test_unlabeled_investor_line_is_skipped(self):
        body = self.read(["KOSPI 1,234.56 11.11 +1.01%\n+1,212 -343 +56 2\n"])
        self.assertEqual((body["kospi"]["close"], body["kospi"]["change"]), (1234.56, 11.11), "순매수 -로 내림이 되지 않는다")

    def test_today_profit_next_line_needs_sign(self):
        # 0.23.2(앱 제보 47): 펜 표시에 손익 글자가 가려지면 다음 줄은 부호 없는 큰 잔고다.
        covered = "오늘의 투자수익은 ®\n123,456,789원\n오늘의 수익 +2,345원 (1.23%)\n"
        self.assertEqual(self.read([covered])["today_profit"], 2345, "잔고 대신 보조 줄을 쓴다")
        self.assertEqual(self.read(["오늘의 투자수익은\n+2,345원\n123,456,789원"])["today_profit"], 2345)
        self.assertEqual(self.read(["오늘의 투자수익은\n0원\n"])["today_profit"], 0)
        self.assertEqual(self.read(["오늘의 투자수익은 +2,345원\n"])["today_profit"], 2345)
        self.assertEqual(self.read(["누적 수익\n76,543원\n"])["total_profit"], 76543, "누적 수익은 부호 없이도 받는다")
        merged = self.read([covered.replace("오늘의 수익 +2,345원 (1.23%)\n", ""), "오늘의 투자수익은\n+3,456원\n"])
        self.assertEqual(merged["today_profit"], 3456, "앞선 읽기의 잔고가 다른 읽기의 손익을 막지 않는다")

    def test_today_profit_skips_noise_line(self):
        self.assertEqual(self.read(["오늘의 투자수익은 ©\no\n+2,345원\n"])["today_profit"], 2345)
        self.assertEqual(self.read(["오늘의 투자수익은 ©\n@\n-2,345원\n"])["today_profit"], -2345)
        self.assertIsNone(self.read(["오늘의 투자수익은 ©\no\n123,456,789원\n"])["today_profit"], "잡티 뒤 부호 없는 잔고")
        self.assertIsNone(self.read(["오늘의 투자수익은 ©\no\nx\n+2,345원\n"])["today_profit"], "잡티는 한 줄만 건너뛴다")

    def test_broken_amount_is_not_cut(self):
        body = self.read(["오늘의 수익 +12.345,678원 (1.23%)\n", "오늘의 수익 +12,345,678원 (1.23%)\n"])
        self.assertEqual(body["today_profit"], 12345678, "앞이 깨진 금액의 뒷부분을 읽지 않는다")
        self.assertIsNone(self.read(["누적 수익 : 1.234,567원\n"])["total_profit"])

    def test_up_day_red_text_reads(self):
        body = self.read(["KOSPI 2,345.67 ▲12.34 +0.53%\nKOSDAQ 765.43 ▲5.67 +0.75%\n"])
        self.assertEqual((body["kospi"]["close"], body["kospi"]["change"], body["kospi"]["change_pct"]), (2345.67, 12.34, 0.53))
        self.assertEqual((body["kosdaq"]["close"], body["kosdaq"]["change"], body["kosdaq"]["change_pct"]), (765.43, 5.67, 0.75))

    def test_zero_change_with_percent_is_dropped(self):
        body = self.read(["KOSDAQ 765.43 0.00 -2.22%"])
        self.assertEqual((body["kosdaq"]["change"], body["kosdaq"]["change_pct"]), (None, -2.22))

    # 0.23.3(앱 제보 48): 두 시장 카드가 나란한 노트 앱 화면(지어낸 값).
    SIDE_MERGED = (
        "< 2026년 3월 > 4/9\n코스피           코스닥\n2,345.67                      765.43\n"
        "A 1234 +0.53%     A 567 +0.75%\n오늘의 투자수익은 ©\n+2,345원\n뿐 3월 9일 투자 현황 요약\n¥ 누적 수익 : 76,543원\n"
    )
    SIDE_FIRST = "코스피\n2,345.67_\nA ED  2 5.67 Er 75%\n오늘의 투자수익은 ©\n+2,345원\n"
    SIDE_COLUMNS = (
        "[moa:columns]\n[moa:column kospi]\n코스피\n2,345.67\nA 12.34 +0.53%\n"
        "[moa:column kosdaq]\n코스닥\n765.43\nA 567 +0.75%\n"
    )

    def test_side_by_side_merged_lines_give_no_index(self):
        body = self.read([self.SIDE_MERGED])
        for market in ("kospi", "kosdaq"):
            self.assertEqual(set(body[market].values()), {None}, "섞인 줄에서 다른 카드의 값을 받지 않는다")
        self.assertEqual((body["today_profit"], body["total_profit"], body["date"]), (2345, 76543, "2026-03-09"))
        body = self.read([self.SIDE_FIRST, self.SIDE_MERGED])
        self.assertEqual(body["kospi"]["change_pct"], None, "나란한 화면이면 다른 읽기의 섞인 줄도 쓰지 않는다")

    def test_side_by_side_reads_columns(self):
        body = self.read([self.SIDE_FIRST, self.SIDE_MERGED, self.SIDE_COLUMNS])
        self.assertEqual((body["kospi"]["close"], body["kospi"]["change"], body["kospi"]["change_pct"]), (2345.67, 12.34, 0.53))
        self.assertEqual((body["kosdaq"]["close"], body["kosdaq"]["change"], body["kosdaq"]["change_pct"]), (765.43, 5.67, 0.75))
        self.assertEqual((body["today_profit"], body["total_profit"], body["date"]), (2345, 76543, "2026-03-09"))

    def test_column_values_stay_in_their_market(self):
        # 오른쪽 카드 라벨을 잘못 읽어도(`코스닉`) 그 값이 비어 있는 코스피 칸으로 가지 않는다.
        garbled = "[moa:columns]\n[moa:column kospi]\n코스피\n2,345.67\n\n[moa:column kosdaq]\n코스닉\n765.43\n▼ 5.67 -0.75%"
        body = self.read(["코스피   코스닥", garbled])
        self.assertEqual((body["kospi"]["close"], body["kospi"]["change"], body["kospi"]["change_pct"]), (2345.67, None, None))
        self.assertEqual((body["kosdaq"]["close"], body["kosdaq"]["change"], body["kosdaq"]["change_pct"]), (765.43, -5.67, -0.75))
        # 시장 줄이 없으면 어느 시장인지 모르므로 쓰지 않는다.
        unmarked = "[moa:columns]\n코스피\n2,345.67\n\n코스닉\n765.43\n▼ 5.67 -0.75%"
        body = self.read(["코스피   코스닥", unmarked])
        self.assertEqual((body["kospi"]["change"], body["kospi"]["change_pct"]), (None, None))
        # 잘못 읽은 다른 시장 라벨도 시장을 바꾸지 않는다.
        stray = "[moa:columns]\n[moa:column kosdaq]\n765.43\n코스피\n▲ 5.67 +0.75%"
        body = self.read(["코스피   코스닥", stray])
        self.assertEqual((body["kosdaq"]["change"], body["kospi"]["change"]), (5.67, None))

    def test_dotless_change_needs_matching_percent(self):
        self.assertEqual(self.read(["KOSDAQ 765.43 ▼1690 -2.16%"])["kosdaq"]["change"], -16.9)
        self.assertIsNone(self.read(["KOSDAQ 765.43 1234 -2.16%"])["kosdaq"]["change"], "등락률과 맞지 않으면 고치지 않는다")
        self.assertIsNone(self.read(["KOSDAQ 765.43 1690"])["kosdaq"]["change"], "등락률이 없으면 고치지 않는다")
        self.assertIsNone(self.read(["KOSDAQ 1690 -2.16%"])["kosdaq"]["change"], "지수 값을 모르면 고치지 않는다")

    def test_header_with_both_labels_is_not_side_by_side(self):
        body = self.read(["코스피·코스닥 지수 요약\nKOSPI 2,345.67 ▲12.34 +0.53%\n"])
        self.assertEqual(body["kospi"]["close"], 2345.67)


class MarketJournalMigrationTests(JournalCase):
    def test_version_5_database_gets_journal_tables(self):
        asset = self.upload_one()
        self.server.close()
        path = self.data_dir / "moa.sqlite3"
        connection = sqlite3.connect(path, isolation_level=None)
        try:
            connection.execute("DROP TABLE market_journal_assets")
            connection.execute("DROP TABLE market_journal")
            connection.execute("PRAGMA user_version = 5")
        finally:
            connection.close()

        self.server = self.start_server(self.data_dir)
        self.client = self.server.client
        self.assertTrue(self.login().is_success)
        connection = sqlite3.connect(path)
        try:
            self.assertGreaterEqual(connection.execute("PRAGMA user_version").fetchone()[0], 6)
            names = {row[0] for row in connection.execute("SELECT name FROM sqlite_master")}
        finally:
            connection.close()
        self.assertLessEqual({"market_journal", "market_journal_assets"}, names)
        self.assertEqual(self.get_asset(asset["id"])["id"], asset["id"], "다른 자료는 그대로")
        entry = self.put_ok("2026-03-12", {"asset_ids": [asset["id"]], "today_profit": 1})
        self.assertEqual([a["id"] for a in entry["assets"]], [asset["id"]])


class JournalWebNumberTests(unittest.TestCase):
    """웹 입력 칸의 단위 읽기(수익 칸 억·만, 순매수 칸 억원). node가 없으면 건너뛴다."""

    def test_parse_signed_units(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("node 없음")
        script = Path(__file__).resolve().parent / "check_journal_numbers.mjs"
        result = subprocess.run([node, str(script)], capture_output=True, text=True, encoding="utf-8", timeout=60)
        self.assertEqual(result.returncode, 0, result.stderr[-2000:])
        self.assertIn("OK", result.stdout)


if __name__ == "__main__":
    unittest.main()
