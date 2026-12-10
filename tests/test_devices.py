"""기기 연결(안드로이드 앱) 계약 테스트. 기준: docs/api-contract.md "기기 연결 (안드로이드 앱)".

핵심 둘: 허용 목록 밖의 경로는 토큰만으로는 전부 401이고, 토큰으로는 자기가 올린 사진만 보인다.
이미지는 Pillow로 만든 단색 이미지, 계정은 테스트용이다.
"""

import json
import re
import sys
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from moa_testkit import OK, MoaTestCase, files_containing, png_bytes, session_cookie, unique_png  # noqa: E402

DEVICE_KEYS = {"id", "name", "created_at", "last_used_at", "uploads"}
TOKEN_RE = re.compile(r"^[A-Za-z0-9_-]{43,}$")   # 32바이트 이상 무작위를 URL-safe로 적으면 43자 이상
# 계약이 토큰에 연 것(메서드, 경로 틀). 그 밖은 전부 401이어야 한다.
TOKEN_ALLOWED = {
    ("GET", "/api/devices/me"), ("POST", "/api/devices/session"), ("POST", "/api/assets"),
    ("GET", "/api/assets/{asset_id}"), ("GET", "/api/trades"), ("GET", "/api/analysis/status"),
    ("GET", "/api/version"), ("GET", "/api/server/move"),
    ("POST", "/api/issues/wake"),
}
NO_AUTH = {("GET", "/api/auth/status"), ("POST", "/api/auth/setup"), ("POST", "/api/auth/login"),
           ("POST", "/api/devices/pair")}
ORIGIN = {"app": "M-STOCK", "captured_at": "2026-11-28T02:15:00+09:00", "path": "DCIM/Screenshots"}


class DeviceCase(MoaTestCase):
    REQUIRES = ("devices",)

    def pair(self, name="갤럭시 S24", password=None, client=None, **kwargs):
        body = {"username": self.USERNAME, "password": self.PASSWORD if password is None else password, "name": name}
        return (client or self.client).post("/api/devices/pair", json=body, **kwargs)

    def pair_ok(self, name="갤럭시 S24"):
        response = self.pair(name)
        self.assertEqual(response.status_code, OK, response.text[:300])
        body = response.json()
        self.assertEqual(set(body), {"device", "token"})
        self.assertEqual(set(body["device"]), DEVICE_KEYS)
        self.assertRegex(body["token"], TOKEN_RE)
        return body["device"], body["token"]

    def with_token(self, token, method, path, **kwargs):
        """쿠키 없이 토큰만 들고 부른다."""
        saved = dict(self.client.cookies)
        self.client.cookies.clear()
        try:
            headers = {"Authorization": f"Bearer {token}", **kwargs.pop("headers", {})}
            return self.client.request(method, path, headers=headers, **kwargs)
        finally:
            for key, value in saved.items():
                self.client.cookies.set(key, value)

    def upload_with_token(self, token, data=None, origin=None, filename="Screenshot_20261128_021500_M-STOCK.jpg"):
        form = None if origin is None else {"origin": origin if isinstance(origin, str) else json.dumps(origin)}
        return self.with_token(token, "POST", "/api/assets",
                               files=[("files", (filename, data or unique_png(), "image/png"))], data=form)


class PairingTests(DeviceCase):
    def test_pair_list_and_unpair(self):
        device, token = self.pair_ok()
        self.assertEqual((device["name"], device["uploads"]), ("갤럭시 S24", 0))
        listed = self.get_json("/api/devices")
        self.assertEqual(listed, {"items": [listed["items"][0]]})
        self.assertEqual(listed["items"][0]["id"], device["id"])
        self.assertNotIn(token, json.dumps(listed), "토큰은 짝짓기 응답에서 한 번만 보인다")
        me = self.with_token(token, "GET", "/api/devices/me")
        self.assertEqual(me.status_code, 200, me.text[:300])
        self.assertEqual(me.json()["id"], device["id"])
        self.assertIsNotNone(self.get_json("/api/devices")["items"][0]["last_used_at"], "쓴 시각이 남아야 한다")
        response = self.client.delete(f"/api/devices/{device['id']}")
        self.assertEqual(response.json(), {"ok": True})
        self.assert_error(self.with_token(token, "GET", "/api/devices/me"), 401)
        self.assertEqual(self.get_json("/api/devices"), {"items": []})
        self.assert_error(self.client.delete(f"/api/devices/{device['id']}"), 404)

    def test_pair_needs_no_session_and_wrong_password_matches_login(self):
        self.forget_cookies()
        wrong = self.pair(password="not-the-passphrase")
        self.assert_error(wrong, 401)
        login_wrong = self.login(password="not-the-passphrase")
        self.assertEqual(wrong.json()["detail"], login_wrong.json()["detail"], "로그인과 같은 401 문구")
        self.assertIsNone(session_cookie(wrong))
        self.assertEqual(self.pair().status_code, OK, "세션 없이 짝지을 수 있다")

    def test_pair_and_login_share_the_attempt_limit(self):
        """A5와 같이 10번째 실패 응답 자체는 보지 않는다. 둘을 번갈아 써서 한도를 두 배로 쓸 수 없다."""
        self.forget_cookies()
        for index in range(5):
            self.assert_error(self.login(password="not-the-passphrase"), 401, f"로그인 {index + 1}")
            if index < 4:
                self.assert_error(self.pair(password="not-the-passphrase"), 401, f"짝짓기 {index + 1}")
        self.assert_error(self.pair(password="not-the-passphrase"), (401, 429), "10번째 실패")
        self.assert_error(self.pair(), 429, "제한 중 올바른 비밀번호로 짝짓기")
        self.assert_error(self.login(), 429, "제한 중 로그인")

    def test_name_rules_and_ten_devices(self):
        for name in ("", "   ", "가" * 41, None, 1):
            with self.subTest(repr(name)):
                self.assert_error(self.pair(name=name), 422)
        self.assertEqual(self.pair_ok(name="가" * 40)[0]["name"], "가" * 40)
        for index in range(9):
            self.pair_ok(name=f"기기 {index}")
        self.assert_error(self.pair(name="열한 번째"), 409)
        self.assertEqual(len(self.get_json("/api/devices")["items"]), 10)

    def test_device_list_needs_a_session(self):
        _, token = self.pair_ok()
        self.assert_error(self.with_token(token, "GET", "/api/devices"), 401)
        self.forget_cookies()
        self.assert_error(self.client.get("/api/devices"), 401)

    def test_token_is_stored_as_a_hash(self):
        _, token = self.pair_ok()
        self.assertEqual(files_containing(self.data_dir, token.encode()), [], "토큰 원문이 데이터 폴더에 있습니다.")

    def test_password_change_revokes_every_token(self):
        _, first = self.pair_ok("하나")
        _, second = self.pair_ok("둘")
        response = self.client.post("/api/auth/password",
                                    json={"current_password": self.PASSWORD, "new_password": "moa-new-passphrase"})
        self.assertEqual(response.status_code, 200, response.text[:300])
        for token in (first, second):
            self.assert_error(self.with_token(token, "GET", "/api/devices/me"), 401)

    def test_tokens_survive_restart(self):
        _, token = self.pair_ok()
        self.server.close()
        self.server = self.start_server(self.data_dir)
        self.client = self.server.client
        self.assertEqual(self.with_token(token, "GET", "/api/devices/me").status_code, 200)


class TokenScopeTests(DeviceCase):
    def setUp(self):
        super().setUp()
        self.device, self.token = self.pair_ok("갤럭시 S24")
        _, self.other_token = self.pair_ok("갤럭시 탭")
        self.web_asset = self.upload_one()

    def test_allowed_paths(self):
        response = self.upload_with_token(self.token)
        self.assertEqual(response.status_code, 200, response.text[:300])
        mine = response.json()["items"][0]
        self.assertEqual(self.with_token(self.token, "GET", f"/api/assets/{mine['id']}").status_code, 200)
        trades = self.with_token(self.token, "GET", "/api/trades", params={"asset_id": mine["id"]})
        self.assertEqual(trades.status_code, 200, trades.text[:300])
        for path in ("/api/analysis/status", "/api/version", "/api/devices/me"):
            with self.subTest(path):
                self.assertEqual(self.with_token(self.token, "GET", path).status_code, 200)
        self.assertEqual(self.get_json("/api/devices")["items"][0]["uploads"] +
                         self.get_json("/api/devices")["items"][1]["uploads"], 1)

    def test_token_sees_only_its_own_captures(self):
        mine = self.upload_with_token(self.token).json()["items"][0]
        theirs = self.upload_with_token(self.other_token).json()["items"][0]
        for asset in (self.web_asset, theirs):
            with self.subTest(asset["filename"]):
                self.assert_error(self.with_token(self.token, "GET", f"/api/assets/{asset['id']}"), 404)
                response = self.with_token(self.token, "GET", "/api/trades", params={"asset_id": asset["id"]})
                if response.status_code == 200:   # A77: 404가 아니면 적어도 아무것도 보이지 않아야 한다
                    self.assertEqual(response.json()["items"], [])
                else:
                    self.assert_error(response, (403, 404))
        self.assertEqual(self.with_token(self.token, "GET", f"/api/assets/{mine['id']}").status_code, 200)
        self.assert_error(self.with_token(self.token, "GET", "/api/trades"), 401, "asset_id 없는 거래 목록은 막힌다")

    def test_every_other_route_is_401_with_only_a_token(self):
        """등록된 모든 /api/ 경로를 돌며, 허용 목록 밖이면 토큰만으로는 401."""
        from app.main import app as default_app

        checked = []
        for route in default_app.routes:
            path = getattr(route, "path", "")
            if not path.startswith("/api/"):
                continue
            for method in sorted(getattr(route, "methods", None) or ()):
                if method in ("HEAD", "OPTIONS") or (method, path) in TOKEN_ALLOWED | NO_AUTH:
                    continue
                url = re.sub(r"\{[^}]+\}", lambda m: "1" if "issue" in m.group(0) else str(uuid.uuid4()), path)
                kwargs = {"json": {}} if method in ("POST", "PATCH", "PUT") else {}
                response = self.with_token(self.token, method, url, **kwargs)
                checked.append(f"{method} {path}")
                with self.subTest(f"{method} {path}"):
                    self.assertEqual(response.status_code, 401, f"{method} {path}: {response.text[:200]}")
        self.assertGreater(len(checked), 30, checked)

    def test_session_exchange_opens_the_web(self):
        self.forget_cookies()
        response = self.with_token(self.token, "POST", "/api/devices/session")
        self.assertEqual(response.status_code, 200, response.text[:300])
        self.assertEqual(response.json(), {"username": self.USERNAME})
        cookie = self.assert_session_cookie(response)
        self.forget_cookies()
        listed = self.client.get("/api/assets", headers={"Cookie": f"moa_session={cookie}"})
        self.assertEqual(listed.status_code, 200, "받은 세션으로 웹 화면 경로를 쓸 수 있다")

    def test_no_origin_check_for_tokens_and_cookie_wins(self):
        evil = {"Origin": "http://evil.example"}
        response = self.upload_with_token(self.token)
        self.assertEqual(response.status_code, 200)
        with_origin = self.with_token(self.token, "POST", "/api/devices/session", headers=evil)
        self.assertEqual(with_origin.status_code, 200, "토큰 요청은 Origin을 검사하지 않는다")
        # 쿠키와 토큰이 함께 오면 쿠키를 따른다: 토큰으로는 막힌 목록도 세션으로는 보인다
        both = self.client.get("/api/assets", headers={"Authorization": f"Bearer {self.token}"})
        self.assertEqual(both.status_code, 200)
        self.assertEqual(self.client.get(f"/api/assets/{self.web_asset['id']}",
                                         headers={"Authorization": f"Bearer {self.token}"}).status_code, 200)
        # 쿠키 요청은 여전히 Origin을 검사한다
        self.assert_error(self.client.post("/api/trades", json={"date": "2026-01-01", "side": "buy"},
                                           headers={"Authorization": f"Bearer {self.token}", **evil}), 403)

    def test_bad_tokens(self):
        for header in ("Bearer ", "Bearer x", f"Bearer {self.token}x", f"Basic {self.token}", self.token):
            with self.subTest(header[:12]):
                saved = dict(self.client.cookies)
                self.client.cookies.clear()
                self.assert_error(self.client.get("/api/devices/me", headers={"Authorization": header}), 401)
                for key, value in saved.items():
                    self.client.cookies.set(key, value)


class UploadOriginTests(DeviceCase):
    def setUp(self):
        super().setUp()
        self.device, self.token = self.pair_ok("갤럭시 S24")

    def test_origin_is_stored_and_device_filled_by_server(self):
        response = self.upload_with_token(self.token, origin=ORIGIN)
        self.assertEqual(response.status_code, 200, response.text[:300])
        asset = response.json()["items"][0]
        self.assert_asset_shape(asset)
        self.assertEqual(asset["origin"], {"device": "갤럭시 S24", **ORIGIN})
        self.assertEqual(asset["dates"], ["2026-11-28"], "F10: 기기 촬영 시각은 사진 기본 날짜 후보다")
        self.assertEqual(self.get_asset(asset["id"])["origin"], asset["origin"])
        self.assertEqual(self.get_json("/api/devices")["items"][0]["uploads"], 1)

    def test_web_upload_has_null_origin(self):
        asset = self.upload_one()
        self.assertIsNone(asset["origin"])

    def test_origin_validation(self):
        for label, origin in (
            ("모르는 키", {**ORIGIN, "user": "x"}),
            ("201자", {**ORIGIN, "path": "가" * 201}),
            ("ISO 아닌 시각", {**ORIGIN, "captured_at": "2026/11/28 02:15"}),
            ("없는 날짜", {**ORIGIN, "captured_at": "2026-02-30T02:15:00+09:00"}),
            ("문자열 아닌 값", {**ORIGIN, "app": 1}),
            ("JSON 아님", "app=M-STOCK"),
            ("배열", "[]"),
        ):
            with self.subTest(label):
                self.assert_error(self.upload_with_token(self.token, origin=origin), 422, label)
        self.assertEqual(self.get_json("/api/devices")["items"][0]["uploads"], 0)
        self.assertEqual(self.search()["total"], 0, "거부된 올리기가 사진을 남겼습니다.")

    def test_duplicate_upload_keeps_the_first_origin(self):
        data = png_bytes((40, 30), (5, 6, 7))
        first = self.upload_with_token(self.token, data=data, origin=ORIGIN).json()["items"][0]
        again = self.upload_with_token(self.token, data=data, origin={**ORIGIN, "app": "다른앱"})
        self.assertEqual(again.status_code, 200)
        body = again.json()
        self.assertEqual(body["items"], [])
        self.assertEqual(body["duplicates"][0]["id"], first["id"])
        self.assertEqual(self.get_asset(first["id"])["origin"]["app"], "M-STOCK")


if __name__ == "__main__":
    import unittest

    unittest.main()
