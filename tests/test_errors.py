"""오류 형태 계약 테스트: 모든 /api 오류는 {"detail": "한국어 문장"} 하나이고 내부 정보가 없다.

상태 코드 자체는 다른 파일에서 영역별로 확인한다. 여기서는 오류를 일으키는 요청을 한자리에 모아
FastAPI·Starlette 기본 응답(영문, 배열, HTML)이 새어 나오지 않는지 본다.
"""

import json
import sys
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from moa_testkit import (  # noqa: E402
    MAX_FILES,
    REPO_ROOT,
    UNKNOWN_METHOD_STATUSES,
    MoaTestCase,
    unique_png,
)

BROKEN_PNG = b"\x89PNG\r\n\x1a\n" + b"broken" * 50


class ErrorShapeSweepTests(MoaTestCase):
    def setUp(self):
        super().setUp()
        self.asset = self.make_asset(title="오류 확인용", dates=["2026-02-02"])

    def requests_while_logged_in(self):
        asset_url = f"/api/assets/{self.asset['id']}"
        missing = f"/api/assets/{uuid.uuid4()}"
        many = [("files", (f"c{index}.png", unique_png(), "image/png")) for index in range(MAX_FILES + 1)]
        json_header = {"Content-Type": "application/json"}
        return [
            # 404
            ("없는 사진", 404, "GET", missing, {}),
            ("없는 사진 수정", 404, "PATCH", missing, {"json": {"title": "제목"}}),
            ("없는 사진 삭제", 404, "DELETE", missing, {}),
            ("없는 썸네일", 404, "GET", missing + "/thumbnail", {}),
            ("없는 원본", 404, "GET", missing + "/original?download=1", {}),
            ("없는 API 경로", 404, "GET", "/api/does-not-exist", {}),
            ("없는 하위 경로", 404, "GET", asset_url + "/exif", {}),
            # 405 또는 404 (A18)
            ("상태에 POST", UNKNOWN_METHOD_STATUSES, "POST", "/api/auth/status", {}),
            ("통계에 POST", UNKNOWN_METHOD_STATUSES, "POST", "/api/stats", {}),
            ("목록 PUT", UNKNOWN_METHOD_STATUSES, "PUT", "/api/assets", {"json": {}}),
            ("태그 DELETE", UNKNOWN_METHOD_STATUSES, "DELETE", "/api/tags", {}),
            # 409
            ("두 번째 계정", 409, "POST", "/api/auth/setup", {"json": self.credentials("second", "another-passphrase")}),
            # 413
            ("21개 업로드", 413, "POST", "/api/assets", {"files": many}),
            # 415
            ("깨진 이미지", 415, "POST", "/api/assets", {"files": [("files", ("b.png", BROKEN_PNG, "image/png"))]}),
            ("텍스트 파일", 415, "POST", "/api/assets", {"files": [("files", ("a.txt", "글".encode(), "text/plain"))]}),
            # 422: 쿼리 (FastAPI 기본 검증 오류가 바뀌어야 한다)
            ("limit 문자", 422, "GET", "/api/assets?limit=abc", {}),
            ("limit 0", 422, "GET", "/api/assets?limit=0", {}),
            ("offset 음수", 422, "GET", "/api/assets?offset=-1", {}),
            ("없는 날짜", 422, "GET", "/api/assets?date=2026-02-30", {}),
            ("기간 형식", 422, "GET", "/api/assets?from=2026/02/01", {}),
            ("열거값", 422, "GET", "/api/assets?kind=stock", {}),
            ("기준값", 422, "GET", "/api/assets?date_basis=created", {}),
            ("달력 월", 422, "GET", "/api/calendar?month=2026-13", {}),
            ("달력 기준", 422, "GET", "/api/calendar?month=2026-02&date_basis=x", {}),
            # 422: 본문
            ("알 수 없는 필드", 422, "PATCH", asset_url, {"json": {"unknown": 1}}),
            ("배열 본문", 422, "PATCH", asset_url, {"json": ["title"]}),
            ("깨진 JSON", 422, "PATCH", asset_url, {"content": b'{"title": ', "headers": json_header}),
            ("본문 없음", 422, "PATCH", asset_url, {}),
            ("문자 아닌 제목", 422, "PATCH", asset_url, {"json": {"title": 1}}),
            ("긴 제목", 422, "PATCH", asset_url, {"json": {"title": "가" * 201}}),
            ("없는 날짜 저장", 422, "PATCH", asset_url, {"json": {"dates": ["2026-02-30"]}}),
            ("종목 31개", 422, "PATCH", asset_url, {"json": {"instruments": [chr(0xAC00 + i) * 2 for i in range(31)]}}),
            ("열거값 저장", 422, "PATCH", asset_url, {"json": {"status": "undated"}}),
            ("파일 없는 업로드", 422, "POST", "/api/assets", {}),
            ("metadata JSON 오류", 422, "POST", "/api/assets",
             {"files": [("files", ("c.png", unique_png(), "image/png"))], "data": {"metadata": "{oops"}}),
            ("metadata 알 수 없는 필드", 422, "POST", "/api/assets",
             {"files": [("files", ("c.png", unique_png(), "image/png"))], "data": {"metadata": '{"sha256": "x"}'}}),
            ("로그인 필드 없음", 422, "POST", "/api/auth/login", {"json": {"username": self.USERNAME}}),
            ("로그인 폼 인코딩", 422, "POST", "/api/auth/login", {"data": self.credentials()}),
            # 403
            ("다른 Origin", 403, "PATCH", asset_url, {"json": {"title": "x"}, "headers": {"Origin": "http://evil.example"}}),
            # 401: 로그인 실패
            ("틀린 비밀번호", 401, "POST", "/api/auth/login", {"json": self.credentials(password="not-the-passphrase")}),
        ]

    def test_every_api_error_has_the_contract_shape(self):
        for label, status, method, path, kwargs in self.requests_while_logged_in():
            with self.subTest(label):
                response = self.client.request(method, path, **kwargs)
                self.assert_error(response, status, label)
                self.assert_no_store(response, label)
                self.assert_security_headers(response, label)

    def test_errors_without_login_have_the_contract_shape(self):
        self.forget_cookies()
        for label, method, path in (
            ("통계", "GET", "/api/stats"),
            ("상세", "GET", f"/api/assets/{self.asset['id']}"),
            ("원본", "GET", self.asset["original_url"]),
            ("수정", "PATCH", f"/api/assets/{self.asset['id']}"),
            ("없는 경로", "GET", "/api/does-not-exist"),
        ):
            with self.subTest(label):
                response = self.client.request(method, path, json={"title": "x"} if method == "PATCH" else None)
                self.assert_error(response, 401, label)

    def test_rate_limit_error_has_the_contract_shape(self):
        self.logout()
        for _ in range(10):
            self.login(password="not-the-passphrase")
        response = self.login()
        self.assert_error(response, 429)
        self.assert_no_store(response)

    def test_deeply_nested_json_is_a_validation_error_not_a_crash(self):
        depth = 100_000
        body = ("[" * depth + "]" * depth).encode()
        for label, method, path in (
            ("수정", "PATCH", f"/api/assets/{self.asset['id']}"),
            ("로그인", "POST", "/api/auth/login"),
        ):
            with self.subTest(label):
                response = self.client.request(
                    method, path, content=body, headers={"Content-Type": "application/json"}
                )
                self.assert_error(response, 422, label)
        self.assertEqual(self.get_asset(self.asset["id"])["title"], "오류 확인용")

    def test_error_messages_do_not_reveal_whether_an_account_exists(self):
        self.logout()
        wrong_user = self.login(username="nobody-here").json()
        wrong_password = self.login(password="not-the-passphrase").json()
        self.assertEqual(wrong_user, wrong_password)
        self.assertNotIn(self.USERNAME, json.dumps(wrong_password, ensure_ascii=False))

    def test_non_api_errors_do_not_leak_internals(self):
        """A20: /api 밖의 없는 경로는 형태를 정하지 않았다. 500이 아니고 내부 정보가 없어야 한다."""
        for path in ("/static/does-not-exist.js", "/static/../app/main.py", "/does-not-exist", "/static/"):
            with self.subTest(path):
                response = self.client.get(path)
                self.assertLess(response.status_code, 500, path)
                text = response.text.lower()
                for marker in ("traceback", "site-packages", str(REPO_ROOT).lower(), str(self.data_dir).lower()):
                    self.assertNotIn(marker, text, path)
                self.assert_security_headers(response, path)


if __name__ == "__main__":
    import unittest

    unittest.main()
