"""서버 옮기기 계약 테스트. 기준: docs/api-contract.md "F37 NAS로 서버 옮기기와 새 소식" › 서버.

MOA_MOVE_TO는 시작 때 한 번 읽으므로, 켜진 서버는 같은 데이터 폴더로 새로 만든다(옮기기 전 서버에서 계정·기기·사진을
만들어 둔다). 주소는 지어낸 예시 주소만 쓴다.
"""

import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from moa_testkit import OK, MoaTestCase, _restore_env, session_cookie, unique_png  # noqa: E402

NEW_ORIGIN = "https://maemae-nas.example.ts.net"
APP_MIN = "0.20.0"
MOVED_DETAIL = "서버를 옮겼어요. 새 서버에서 이어서 기록해 주세요."


class MoveCase(MoaTestCase):
    def setUp(self):
        self.addCleanup(_restore_env, "MOA_MOVE_TO", os.environ.pop("MOA_MOVE_TO", None))
        super().setUp()

    def restart(self, move_to):
        """같은 데이터 폴더로 MOA_MOVE_TO를 둔 서버를 새로 띄우고 다시 로그인한다."""
        if move_to is None:
            os.environ.pop("MOA_MOVE_TO", None)
        else:
            os.environ["MOA_MOVE_TO"] = move_to
        self.server.close()
        self.server = self.start_server(data_dir=self.data_dir)
        self.client = self.server.client
        response = self.login()
        self.assertEqual(response.status_code, OK, response.text[:300])
        return self.server

    def pair(self):
        body = {"username": self.USERNAME, "password": self.PASSWORD, "name": "시험 기기"}
        response = self.client.post("/api/devices/pair", json=body)
        self.assertEqual(response.status_code, OK, response.text[:300])
        return response.json()["token"]

    def with_token(self, token, method, path, **kwargs):
        saved = dict(self.client.cookies)
        self.client.cookies.clear()
        try:
            return self.client.request(method, path, headers={"Authorization": f"Bearer {token}"}, **kwargs)
        finally:
            for key, value in saved.items():
                self.client.cookies.set(key, value)

    def assert_moved(self, response, move_to=NEW_ORIGIN, hint=""):
        self.assertEqual(response.status_code, 409, f"{hint} {response.text[:300]}")
        self.assertEqual(response.json(), {"detail": MOVED_DETAIL, "code": "server_moved", "move_to": move_to}, hint)

    def move_info(self):
        return self.get_json("/api/server/move")


class MoveOffTests(MoveCase):
    def test_off_by_default_and_writes_work(self):
        self.assertEqual(self.move_info(), {"move_to": None, "app_min": APP_MIN})
        asset = self.upload_one()
        response = self.client.patch(f"/api/assets/{asset['id']}", json={"note": "메모"})
        self.assertEqual(response.status_code, OK, response.text[:300])

    def test_invalid_values_switch_off_with_one_warning_without_value(self):
        bad_values = [
            "http://maemae-nas.example.ts.net",
            "https://maemae-nas.example.ts.net/moa",
            "https://maemae-nas.example.ts.net/?a=1",
            "https://maemae-nas.example.ts.net?",
            "https://maemae-nas.example.ts.net#top",
            "https://user:pw@maemae-nas.example.ts.net",
            "https://maemae-nas.example.ts.net:abc",
            "https://maemae-nas.example.ts.net:70000",
            "https://",
            "maemae-nas.example.ts.net",
        ]
        for value in bad_values:
            with self.subTest(value):
                with self.assertLogs("moa", level="WARNING") as logs:
                    self.restart(value)
                self.assertEqual(len(logs.output), 1, logs.output)
                self.assertNotIn(value, logs.output[0])
                self.assertNotIn("maemae-nas", logs.output[0])
                self.assertEqual(self.move_info(), {"move_to": None, "app_min": APP_MIN})
                response = self.client.post("/api/assets", files=[("files", ("a.png", unique_png(), "image/png"))])
                self.assertEqual(response.status_code, OK, response.text[:300])

    def test_valid_values(self):
        for value, expected in [
            (NEW_ORIGIN, NEW_ORIGIN),
            (NEW_ORIGIN + "/", NEW_ORIGIN),  # 해석: 출처 끝의 / 하나는 경로로 보지 않는다
            ("https://maemae-nas.example.ts.net:8443", "https://maemae-nas.example.ts.net:8443"),
        ]:
            with self.subTest(value):
                self.restart(value)
                self.assertEqual(self.move_info(), {"move_to": expected, "app_min": APP_MIN})


class MoveOnTests(MoveCase):
    def setUp(self):
        super().setUp()
        self.asset = self.upload_one()
        self.token = self.pair()
        self.restart(NEW_ORIGIN)

    def test_info_with_session_and_device_token(self):
        self.assertEqual(self.move_info(), {"move_to": NEW_ORIGIN, "app_min": APP_MIN})
        response = self.with_token(self.token, "GET", "/api/server/move")
        self.assertEqual(response.status_code, OK, response.text[:300])
        self.assertEqual(response.json(), {"move_to": NEW_ORIGIN, "app_min": APP_MIN})

    def test_info_needs_login(self):
        self.forget_cookies()
        self.assert_error(self.client.get("/api/server/move"), 401)

    def test_writes_are_blocked(self):
        asset_id = self.asset["id"]
        cases = [
            ("PATCH", f"/api/assets/{asset_id}", {"json": {"note": "메모"}}),
            ("DELETE", f"/api/assets/{asset_id}", {}),
            ("POST", "/api/assets", {"files": [("files", ("b.png", unique_png(), "image/png"))]}),
            ("POST", "/api/devices/pair", {"json": {"username": self.USERNAME, "password": self.PASSWORD, "name": "새 기기"}}),
            ("PUT", "/api/anything", {"json": {}}),
        ]
        for method, path, kwargs in cases:
            with self.subTest(f"{method} {path}"):
                self.assert_moved(self.client.request(method, path, **kwargs), hint=f"{method} {path}")
        self.assertEqual(self.get_asset(asset_id)["note"], self.asset["note"], "막힌 쓰기는 아무것도 바꾸지 않는다")
        self.assertEqual(len(self.get_json("/api/devices")["items"]), 1)

    def test_device_upload_is_blocked(self):
        response = self.with_token(
            self.token, "POST", "/api/assets", files=[("files", ("c.png", unique_png(), "image/png"))]
        )
        self.assert_moved(response)

    def test_reads_still_work(self):
        self.assertEqual(self.get_asset(self.asset["id"])["id"], self.asset["id"])
        self.get_json("/api/assets")
        response = self.with_token(self.token, "GET", "/api/devices/me")
        self.assertEqual(response.status_code, OK, response.text[:300])

    def test_auth_and_session_exchange_are_exempt(self):
        response = self.logout()
        self.assertEqual(response.status_code, OK, response.text[:300])
        response = self.login()
        self.assertEqual(response.status_code, OK, response.text[:300])
        self.forget_cookies()
        response = self.with_token(self.token, "POST", "/api/devices/session")
        self.assertEqual(response.status_code, OK, response.text[:300])
        self.assertIsNotNone(session_cookie(response), "기기 토큰으로 웹 세션 쿠키를 받는다")

    def test_logged_out_write_is_401_not_moved(self):
        # 해석: 인증이 필요한 쓰기는 로그인 확인이 먼저다(로그인하지 않은 요청에 새 주소를 알리지 않는다).
        self.forget_cookies()
        self.assert_error(self.client.patch(f"/api/assets/{self.asset['id']}", json={"note": "x"}), 401)
