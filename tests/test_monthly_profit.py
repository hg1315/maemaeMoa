"""월별 투자수익(앱 제보 44) 테스트. 기준: docs/api-contract.md "0.23.0 … 제보 44".

숫자는 모두 지어낸 작은 값이다(실제 수익이 아니다).
"""

import sqlite3
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fastapi.testclient import TestClient  # noqa: E402

from moa_testkit import OK, MoaTestCase, requires  # noqa: E402

RECORD_KEYS = {"month", "amount", "memo", "asset", "created_at", "updated_at"}

# 지어낸 월별 화면 글자. 탭, 연월, 제목, 큰 금액, 수익률.
MONTH_SCREEN_TEXT = """09:41
일별 월별 연별 누적 직접설정
< 2026.12 >
내 투자수익
시간평잔 기준
-1,234,567원
-0.12%
"""


class MonthlyCase(MoaTestCase):
    def put(self, month, body):
        return self.client.put(f"/api/monthly-profit/{month}", json=body)

    def put_ok(self, month, body):
        response = self.put(month, body)
        self.assertEqual(response.status_code, OK, response.text[:300])
        record = response.json()
        self.assertEqual(set(record), RECORD_KEYS)
        return record

    def assert_field_error(self, response, field=None):
        self.assertEqual(response.status_code, 422, response.text[:300])
        if field is not None:
            self.assertEqual(response.json().get("field"), field)


class MonthlyProfitApiTests(MonthlyCase):
    def test_upsert_get_delete(self):
        first = self.put_ok("2026-11", {"amount": -1234, "memo": "  적자  "})
        self.assertEqual((first["month"], first["amount"], first["memo"], first["asset"]), ("2026-11", -1234, "적자", None))
        # 같은 달은 한 건: 다시 쓰면 바뀌고 만든 시각은 그대로. 빠진 memo는 비운다.
        second = self.put_ok("2026-11", {"amount": 0})
        self.assertEqual((second["amount"], second["memo"]), (0, None))
        self.assertEqual(second["created_at"], first["created_at"])
        self.assertEqual(self.get_json("/api/monthly-profit/2026-11"), second)
        self.assertEqual(self.get_json("/api/monthly-profit")["total"], 1)
        self.assertEqual(self.client.delete("/api/monthly-profit/2026-11").json(), {"ok": True})
        missing = self.client.get("/api/monthly-profit/2026-11")
        self.assertEqual(missing.status_code, 404)
        self.assertEqual(missing.json()["detail"], "월별 투자수익 기록을 찾을 수 없습니다.")
        self.assertEqual(self.client.delete("/api/monthly-profit/2026-11").status_code, 404)

    def test_validation(self):
        cases = [
            ({}, "amount"),
            ({"amount": None}, "amount"),
            ({"amount": 1.5}, "amount"),
            ({"amount": "100"}, "amount"),
            ({"amount": True}, "amount"),
            ({"amount": 10**13}, "amount"),
            ({"amount": 1, "pct": 0.5}, None),
            ({"amount": 1, "memo": 3}, "memo"),
            ({"amount": 1, "asset_id": "00000000-0000-0000-0000-000000000000"}, "asset_id"),
            ({"amount": 1, "asset_id": 5}, "asset_id"),
        ]
        for body, field in cases:
            with self.subTest(body=body):
                self.assert_field_error(self.put("2026-10", body), field)
        for month in ("2026-13", "2026-00", "2026-1", "202612", "1899-12"):
            with self.subTest(month=month):
                self.assert_field_error(self.put(month, {"amount": 1}), "month")
        self.assertEqual(self.get_json("/api/monthly-profit")["total"], 0, "실패한 요청은 아무것도 남기지 않는다")

    def test_list_years_range_and_order(self):
        for month, amount in (("2025-11", 100), ("2025-12", -30), ("2026-01", 5), ("2026-03", -7)):
            self.put_ok(month, {"amount": amount})
        body = self.get_json("/api/monthly-profit")
        self.assertEqual([item["month"] for item in body["items"]], ["2026-03", "2026-01", "2025-12", "2025-11"])
        self.assertEqual(body["years"], [{"year": 2026, "amount": -2, "count": 2}, {"year": 2025, "amount": 70, "count": 2}])
        ranged = self.get_json("/api/monthly-profit", **{"from": "2025-12", "to": "2026-01", "order": "asc"})
        self.assertEqual([item["month"] for item in ranged["items"]], ["2025-12", "2026-01"])
        self.assertEqual(ranged["years"], [{"year": 2025, "amount": -30, "count": 1}, {"year": 2026, "amount": 5, "count": 1}])
        self.assertEqual(self.client.get("/api/monthly-profit", params={"order": "up"}).status_code, 422)
        self.assertEqual(self.client.get("/api/monthly-profit", params={"from": "2026-1"}).status_code, 422)

    def test_asset_link_survives_both_ways(self):
        asset = self.upload_one()
        record = self.put_ok("2026-09", {"amount": 9, "asset_id": asset["id"]})
        self.assertEqual(record["asset"]["thumbnail_url"], f"/api/assets/{asset['id']}/thumbnail")
        self.assertEqual(self.client.delete(f"/api/assets/{asset['id']}").status_code, OK)
        self.assertIsNone(self.get_json("/api/monthly-profit/2026-09")["asset"], "캡처를 지우면 기록은 남고 캡처만 빠진다")

        other = self.upload_one()
        self.put_ok("2026-08", {"amount": 8, "asset_id": other["id"]})
        self.assertEqual(self.client.delete("/api/monthly-profit/2026-08").json(), {"ok": True})
        self.assertEqual(self.get_asset(other["id"])["id"], other["id"], "기록을 지워도 캡처는 남는다")

    def test_requires_login(self):
        self.put_ok("2026-07", {"amount": 1})
        anonymous = TestClient(self.server.address, raise_server_exceptions=False)
        for method, path, kwargs in self.requests():
            with self.subTest(f"{method} {path}"):
                self.assertEqual(anonymous.request(method, path, **kwargs).status_code, 401)

    @requires("devices")
    def test_device_token_is_refused(self):
        self.put_ok("2026-07", {"amount": 1})
        paired = TestClient(self.server.address, raise_server_exceptions=False).post(
            "/api/devices/pair", json={"username": self.USERNAME, "password": self.PASSWORD, "name": "합성 폰"})
        self.assertEqual(paired.status_code, OK, paired.text[:200])
        headers = {"Authorization": f"Bearer {paired.json()['token']}"}
        device = TestClient(self.server.address, raise_server_exceptions=False)
        for method, path, kwargs in self.requests():
            with self.subTest(f"{method} {path}"):
                self.assertEqual(device.request(method, path, headers=headers, **kwargs).status_code, 401)
        self.assertEqual(self.get_json("/api/monthly-profit/2026-07")["amount"], 1)

    def requests(self):
        return [
            ("GET", "/api/monthly-profit", {}),
            ("GET", "/api/monthly-profit/2026-07", {}),
            ("GET", "/api/monthly-profit/suggest?asset_id=x", {}),
            ("PUT", "/api/monthly-profit/2026-07", {"json": {"amount": 2}}),
            ("DELETE", "/api/monthly-profit/2026-07", {}),
        ]

    def test_suggest_without_ocr(self):
        asset = self.upload_one(metadata={"kind": "memo", "tags": ["월별 투자수익"]})
        body = self.get_json("/api/monthly-profit/suggest", asset_id=asset["id"])
        self.assertEqual(body, {"month": None, "amount": None, "state": "skipped"})
        self.assertEqual(self.client.get("/api/monthly-profit/suggest", params={"asset_id": "nope"}).status_code, 404)
        self.assertEqual(self.client.get("/api/monthly-profit/suggest").status_code, 422)


class MonthlyProfitSuggestTests(MonthlyCase):
    ENV = {"MOA_OCR": "auto"}

    def app_options(self):
        return {"ocr": lambda path: MONTH_SCREEN_TEXT, "sync_analysis": True}

    def test_reads_month_screen(self):
        asset = self.upload_one(metadata={"kind": "memo", "tags": ["월별 투자수익"]})
        body = self.get_json("/api/monthly-profit/suggest", asset_id=asset["id"])
        self.assertEqual(body, {"month": "2026-12", "amount": -1234567, "state": "done"})
        self.assertEqual(self.get_json("/api/monthly-profit")["total"], 0, "읽기만 한다")


class MonthScreenReadTests(unittest.TestCase):
    def read(self, text):
        from app.monthly_profit import read_month_screen

        return read_month_screen(text)

    def test_formats_and_ignores(self):
        self.assertEqual(self.read("2026년 3월\n투자수익\n+5,000원\n1.00%"), {"month": "2026-03", "amount": 5000})
        self.assertEqual(self.read("2026-02\n12원")["month"], "2026-02")
        self.assertIsNone(self.read("2026.12.03 기준\n12원")["month"], "날짜(일까지)는 달이 아니다")
        self.assertIsNone(self.read("2026.13\n")["month"])
        # 투자수익 줄 뒤의 금액이 먼저다. %만 있으면 금액이 없다.
        self.assertEqual(self.read("총 9,999원\n내 투자수익\n-77원")["amount"], -77)
        self.assertIsNone(self.read("내 투자수익\n-0.58%")["amount"])

    def test_profit_not_balance(self):
        # 라벨 줄·다음 줄(뒤 수익률 괄호 허용)의 금액이 먼저다. 라벨 앞이나 뒤쪽의 잔고 금액은 쓰지 않는다.
        cases = [
            ("2026.11\n투자수익\n-12,345원 (-0.58%)\n총자산\n1,000,000원", -12345),
            ("2026.11\n투자수익 -12,345원\n평가금액\n1,000,000원", -12345),
            ("총자산\n1,000,000원\n2026.11\n투자수익\n+1,234원(0.1%)", 1234),
        ]
        for text, amount in cases:
            with self.subTest(text=text):
                self.assertEqual(self.read(text), {"month": "2026-11", "amount": amount})
        self.assertEqual(self.read("평가금액\n1,000,000원 (+1.2%)\n평가손익\n-12,345원")["amount"], -12345)
        self.assertEqual(self.read("투자 손익 +321원")["amount"], 321)

    def test_unsure_amount_is_empty(self):
        # 라벨 줄·다음 줄에 금액이 없거나 라벨이 없으면 잔고를 채우지 않고 비운다. 투자수익률은 라벨이 아니다.
        for text in [
            "2026.11\n투자수익\n-0.58%\n총자산\n1,000,000원",
            "2026.11\n총자산\n1,000,000원",
            "투자수익률 -0.58%\n총자산\n1,000,000원",
            "총자산\n1,000,000원\n투자수익\n2026.11\n-55원 (-0.1%)",
            "2026.11\n-55원 (-0.1%)",
            "투자수익\n시간평잔 기준\n-0.12%\n총자산\n1,000,000원",
        ]:
            with self.subTest(text=text):
                self.assertIsNone(self.read(text)["amount"])

    def test_malformed_number_on_label_line(self):
        # 숫자가 있는 라벨 줄은 라벨 뒤가 금액 하나여야 하고, 아니면 다음 줄로 넘어가지 않는다.
        self.assertEqual(self.read("투자수익 : +1,234원 (0.1%)\n9,999원")["amount"], 1234)
        for text in [
            "투자수익 -12.345원",
            "투자수익 -1,234.567원",
            "투자수익 2026.11 원",
            "투자수익 -12.345원\n10,000,000원",
            "투자수익 1,2345원\n9,999원",
            "투자수익 1,234, 567원",
            "투자수익 -12. 345원",
            "11월 투자수익\n-55원",
        ]:
            with self.subTest(text=text):
                self.assertIsNone(self.read(text)["amount"])

    def test_ocr_noise_on_next_line(self):
        # 0.23.1: 실제 인식에서 본 모양(지어낸 값). 금액 앞 잡티, 점 묶음, `원`을 잘못 읽은 꼬리.
        for line, amount in [
            ("© -1,234,567원", -1234567),
            ("대 -1.234.567원 `", -1234567),
            ("_-1.234.567원", -1234567),
            ("< -1,234,56724", -1234567),
            ("+7,654,32174", 7654321),
            ("-12,345!", -12345),
            ("-12,345H!", -12345),
        ]:
            with self.subTest(line=line):
                self.assertEqual(self.read(f"2026.12\n내 투자수익   시간평잔 기준 *\n{line}\n-0.58%")["amount"], amount)
        for line in [
            "-12.345원",  # 점 하나는 소수와 헷갈린다
            "-1,234.567원",  # 콤마·점을 섞었다
            "대-1,234원",  # 붙은 한글은 잡티로 보지 않는다
            "총 -1,234원 잔고",
            "ab -1,234원",
            "-1,234,567",  # 원도 꼬리도 없다
            "-1,234,5674",  # 묶음이 바르지 않다
            "-1234567 24",
            "-1,234,56799",
            "1,000,000원 9,999원",
        ]:
            with self.subTest(line=line):
                self.assertIsNone(self.read(f"내 투자수익\n{line}")["amount"])
        # 라벨 줄에는 잡티·꼬리 허용이 없다.
        self.assertIsNone(self.read("투자수익 -1,234,56724")["amount"])
        self.assertEqual(self.read("투자수익 -1.234.567원")["amount"], -1234567)

    def test_merges_reads(self):
        from app.monthly_profit import read_month_screens

        first = "일별 월별\n내 투자수익   시간평잔 기준 *\n© -1,234,567원\n"
        marks = "< _2026.12ㆍ\n내 투자수익\n-7,654,321원\n"
        self.assertEqual(read_month_screens([first, marks]), {"month": "2026-12", "amount": -1234567})
        self.assertEqual(read_month_screens(["", ""]), {"month": None, "amount": None})


class _CaptureRecognizer:
    """첫 번째 읽기에는 달이 없고, 캡처용 읽기에서야 달이 보이는 인식기(지어낸 글자)."""

    def __init__(self):
        self.capture_calls = 0

    def __call__(self, path):
        return "일별 월별\n내 투자수익\n© -1,234,567원\n"

    def capture_reads(self, path):
        self.capture_calls += 1
        yield "< 2026.12\n"
        yield "내 투자수익\n-9원\n"


class MonthlyProfitCaptureReadTests(MonthlyCase):
    ENV = {"MOA_OCR": "auto"}

    def app_options(self):
        self.recognizer = _CaptureRecognizer()
        return {"ocr": self.recognizer, "sync_analysis": True}

    def test_capture_reads_only_for_tagged_uploads(self):
        asset = self.upload_one(metadata={"kind": "memo", "tags": ["월별 투자수익"]})
        body = self.get_json("/api/monthly-profit/suggest", asset_id=asset["id"])
        self.assertEqual((body["month"], body["amount"]), ("2026-12", -1234567), "첫 번째 읽기의 금액이 먼저다")
        self.assertEqual(self.recognizer.capture_calls, 1)
        plain = self.upload_one(metadata={"kind": "memo"})
        self.assertIsNone(self.get_json("/api/monthly-profit/suggest", asset_id=plain["id"])["month"])
        self.assertEqual(self.recognizer.capture_calls, 1, "꼬리표 없는 사진은 더 읽지 않는다")
    def test_version_6_database_gets_monthly_table(self):
        asset = self.upload_one()
        self.server.close()
        path = self.data_dir / "moa.sqlite3"
        connection = sqlite3.connect(path, isolation_level=None)
        try:
            connection.execute("DROP TABLE monthly_profit")
            connection.execute("PRAGMA user_version = 6")
        finally:
            connection.close()

        self.server = self.start_server(self.data_dir)
        self.client = self.server.client
        self.assertTrue(self.login().is_success)
        connection = sqlite3.connect(path)
        try:
            self.assertGreaterEqual(connection.execute("PRAGMA user_version").fetchone()[0], 7)
            names = {row[0] for row in connection.execute("SELECT name FROM sqlite_master")}
        finally:
            connection.close()
        self.assertIn("monthly_profit", names)
        self.assertEqual(self.get_asset(asset["id"])["id"], asset["id"], "다른 자료는 그대로")
        self.assertEqual(self.put_ok("2026-06", {"amount": -6, "asset_id": asset["id"]})["asset"]["id"], asset["id"])


if __name__ == "__main__":
    unittest.main()
