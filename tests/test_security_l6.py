"""보안 수정(L6) 계약 테스트. 기준: docs/api-contract.md "HTTP 공통"(MOA_ALLOWED_HOSTS), "엔드포인트"(첫 계정 설정 코드,
로그인 시도 제한), "내보내기·가져오기"(CSV 줄바꿈, 백업 409), "기기 연결"(쿠키+토큰이면 쿠키 규칙).

설정 코드는 계약대로 서버 로그(표준 오류)에만 찍히므로, 서버를 만드는 동안과 요청 동안의 표준 오류를 받아 읽는다.
"""

import contextlib
import csv
import io
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from moa_testkit import OK, MoaTestCase, read_all_files, session_cookie  # noqa: E402

CODE_RE = re.compile(r"(?<!\d)(\d{8})(?!\d)")
EXTERNAL = "203.0.113.5"
WRONG = "not-the-passphrase"


class SetupCodeCase(MoaTestCase):
    AUTO_LOGIN = False

    def fresh_server(self, host=None):
        """새 데이터 폴더로 서버를 만들고 그동안 찍힌 설정 코드를 돌려준다."""
        captured = io.StringIO()
        with contextlib.redirect_stderr(captured), contextlib.redirect_stdout(captured):
            self.server = self.start_server()
        self.client = self.server.client
        self.data_dir = self.server.data_dir
        self.server.address.host = host
        codes = CODE_RE.findall(captured.getvalue())
        return codes[-1] if codes else None

    def status(self, **kwargs):
        response = self.client.get("/api/auth/status", **kwargs)
        self.assertEqual(response.status_code, 200)
        return response.json()

    def setup(self, code=None, **kwargs):
        body = {"username": self.USERNAME, "password": self.PASSWORD}
        if code is not None:
            body["setup_code"] = code
        return self.client.post("/api/auth/setup", json=body, **kwargs)


class SetupCodeTests(SetupCodeCase):
    def test_external_address_needs_the_logged_code(self):
        code = self.fresh_server(host=EXTERNAL)
        self.assertIsNotNone(code, "계정이 없는 서버는 시작할 때 설정 코드를 로그에 찍어야 합니다.")
        self.assertIs(self.status()["setup_code_required"], True)
        for label, given in (("코드 없음", None), ("틀린 코드", "00000000" if code != "00000000" else "11111111"),
                             ("빈 코드", "")):
            with self.subTest(label):
                response = self.setup(given)
                self.assert_error(response, 403, label)
                self.assertIsNone(session_cookie(response))
        self.assertIs(self.status()["setup_required"], True, "거부된 요청이 계정을 만들었습니다.")
        response = self.setup(code)
        self.assertEqual(response.status_code, OK, response.text[:300])
        status = self.status()
        self.assertEqual((status["setup_required"], status["setup_code_required"], status["authenticated"]),
                         (False, False, True))
        self.assert_error(self.setup(code), 409, "계정이 생긴 뒤에는 코드와 무관하게 409")

    def test_same_machine_needs_no_code(self):
        for host in (None, "127.0.0.1", "::1"):
            with self.subTest(host or "testclient"):
                self.fresh_server(host=host)
                self.assertIs(self.status()["setup_code_required"], False)
                self.assertEqual(self.setup().status_code, OK)

    def test_forwarding_headers_make_a_local_request_remote(self):
        code = self.fresh_server()
        for header in ("X-Forwarded-For", "Forwarded", "X-Real-IP"):
            with self.subTest(header):
                value = "for=198.51.100.7" if header == "Forwarded" else "198.51.100.7"
                self.assertIs(self.status(headers={header: value})["setup_code_required"], True)
                self.assert_error(self.setup(headers={header: value}), 403)
        self.assertEqual(self.setup(code, headers={"X-Forwarded-For": "198.51.100.7"}).status_code, OK)

    def test_five_wrong_codes_make_a_new_code(self):
        first = self.fresh_server(host=EXTERNAL)
        captured = io.StringIO()
        with contextlib.redirect_stderr(captured), contextlib.redirect_stdout(captured):
            for _ in range(5):
                self.assert_error(self.setup("99999999" if first != "99999999" else "88888888"), 403)
        new_codes = CODE_RE.findall(captured.getvalue())
        self.assertTrue(new_codes, "5번 틀린 뒤 새 코드를 로그에 찍어야 합니다.")
        self.assertNotEqual(new_codes[-1], first)
        self.assert_error(self.setup(first), 403, "옛 코드가 계속 통합니다.")
        self.assertEqual(self.setup(new_codes[-1]).status_code, OK)

    def test_code_is_only_in_the_log(self):
        code = self.fresh_server(host=EXTERNAL)
        for path in ("/api/auth/status", "/", "/static/app.js"):
            self.assertNotIn(code, self.client.get(path).text, path)
        self.assertEqual(self.setup(code).status_code, OK)
        self.assertEqual([name for name, data in read_all_files(self.data_dir) if code.encode() in data], [],
                         "설정 코드가 데이터 폴더에 남았습니다.")

    def test_restart_makes_a_new_code_only_while_there_is_no_account(self):
        first = self.fresh_server(host=EXTERNAL)
        data_dir = self.data_dir
        self.server.close()
        captured = io.StringIO()
        with contextlib.redirect_stderr(captured), contextlib.redirect_stdout(captured):
            self.server = self.start_server(data_dir)
        self.client = self.server.client
        self.server.address.host = EXTERNAL
        second = CODE_RE.findall(captured.getvalue())
        self.assertTrue(second)
        self.assert_error(self.setup(first), 403, "재시작하면 새 코드")
        self.assertEqual(self.setup(second[-1]).status_code, OK)
        self.server.close()
        captured = io.StringIO()
        with contextlib.redirect_stderr(captured), contextlib.redirect_stdout(captured):
            self.server = self.start_server(data_dir)
        self.assertEqual(CODE_RE.findall(captured.getvalue()), [], "계정이 있으면 코드를 찍지 않는다")


class LoginLimitTests(MoaTestCase):
    def fail_from(self, host, times):
        self.server.address.host = host
        return [self.login(password=WRONG).status_code for _ in range(times)]

    def test_ipv6_addresses_in_one_64_share_the_count(self):
        """A5와 같이 10번째 응답 자체는 보지 않는다."""
        self.assertEqual(set(self.fail_from("2001:db8:1:2::10", 5)), {401})
        self.assertEqual(set(self.fail_from("2001:db8:1:2::abcd", 4)), {401})
        self.fail_from("2001:db8:1:2:ffff:ffff:ffff:ffff", 1)
        self.server.address.host = "2001:db8:1:2::99"
        self.assert_error(self.login(), 429, "같은 /64 안의 다른 주소")
        self.server.address.host = "2001:db8:1:3::10"
        self.assertEqual(self.login().status_code, OK, "다른 /64는 따로 센다")

    def test_server_wide_limit_after_100_failures(self):
        """서버 전체에서 10분 안에 실패 100회면 로그인·기기 연결·비밀번호 변경 시도를 모두 429. 주소별 제한(10회)에 걸리지
        않게 주소 하나에 9번씩 나눠 친다."""
        failures = 0
        for index in range(12):
            take = min(9, 100 - failures)
            if take <= 0:
                break
            codes = self.fail_from(f"198.51.100.{index + 1}", take)
            self.assertEqual(set(codes), {401}, f"주소 {index + 1}")
            failures += take
        self.assertEqual(failures, 100)
        self.server.address.host = "192.0.2.77"   # 한 번도 틀리지 않은 주소
        blocked = self.login()
        self.assert_error(blocked, 429, "서버 전체 제한")
        self.assertIsNone(session_cookie(blocked))
        self.assert_error(self.client.post("/api/devices/pair", json={"username": self.USERNAME,
                                                                      "password": self.PASSWORD, "name": "폰"}), 429)
        self.server.address.host = None
        self.assert_error(self.client.post("/api/auth/password", json={"current_password": self.PASSWORD,
                                                                       "new_password": "moa-new-passphrase"}), 429)
        self.assertEqual(self.client.get("/api/trades").status_code, 200, "이미 로그인한 세션은 그대로 쓴다")


class AllowedHostsTests(MoaTestCase):
    ENV = {"MOA_ALLOWED_HOSTS": "testserver,moa.example:8774"}

    def test_unknown_host_is_400(self):
        for path in ("/api/auth/status", "/api/assets", "/"):
            with self.subTest(path):
                self.assert_error(self.client.get(path, headers={"Host": "evil.example"}), 400)
        self.assert_error(self.client.post("/api/auth/login", json=self.credentials(), headers={"Host": "evil.example"}),
                          400)
        self.assertEqual(self.client.get("/api/assets", headers={"Host": "moa.example:8774"}).status_code, 200)
        self.assertEqual(self.client.get("/api/assets").status_code, 200)


class AllowedHostsUnsetTests(MoaTestCase):
    def test_any_host_when_unset(self):
        self.assertEqual(self.client.get("/api/assets", headers={"Host": "anything.example"}).status_code, 200)


class CsvLineBreakTests(MoaTestCase):
    def test_cells_starting_with_a_line_break_are_escaped(self):
        notes = ["\r=1+1", "\n=1+1", "\r\n=1+1"]
        for index, note in enumerate(notes):
            response = self.client.post("/api/trades", json={"date": f"2026-01-0{index + 1}", "side": "buy", "note": note})
            self.assertEqual(response.status_code, 200, response.text[:300])
        text = self.client.get("/api/export/trades.csv").content.decode("utf-8-sig")
        memos = [row[-1] for row in list(csv.reader(io.StringIO(text, newline="")))[1:]]
        self.assertEqual(memos, ["'" + note for note in notes])
        for trade in self.client.get("/api/trades").json()["items"]:
            self.client.delete(f"/api/trades/{trade['id']}")
        result = self.client.post("/api/import/trades", files={"file": ("t.csv", text.encode("utf-8"), "text/csv")})
        self.assertEqual(result.status_code, 200, result.text[:300])
        self.assertEqual(result.json()["created"], 3)
        self.assertCountEqual([t["note"] for t in self.client.get("/api/trades").json()["items"]], notes,
                              "가져올 때 붙인 '를 뗀다")


class BackupOneAtATimeTests(MoaTestCase):
    def test_backups_one_after_another_both_succeed(self):
        """진행 중인 백업이 끝나면 다음 백업은 된다(동시 요청 409는 실제 서버로 재현했다: docs/review.md 12절)."""
        self.upload_one()
        for _ in range(2):
            response = self.client.get("/api/export/backup")
            self.assertEqual(response.status_code, 200, response.text[:300])


class CookieWithTokenTests(MoaTestCase):
    def test_cookie_and_token_follow_cookie_rules(self):
        """결함 D5: 쿠키와 올바른 기기 토큰이 함께 오면 쿠키 규칙(Origin 검사)."""
        token = self.client.post("/api/devices/pair", json={"username": self.USERNAME, "password": self.PASSWORD,
                                                            "name": "폰"}).json()["token"]
        response = self.client.post("/api/trades", json={"date": "2026-01-01", "side": "buy"},
                                    headers={"Authorization": f"Bearer {token}", "Origin": "http://evil.example"})
        self.assert_error(response, 403)
        self.assertEqual(self.client.get("/api/trades").json()["total"], 0)


if __name__ == "__main__":
    import unittest

    unittest.main()
