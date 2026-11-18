"""인증 계약 테스트: 상태, 최초 설정, 로그인·로그아웃, 시도 제한, Origin 검사, 비밀 보관."""

import sys
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from moa_testkit import (  # noqa: E402
    OK,
    MoaTestCase,
    data_files,
    files_containing,
    media_type,
    protected_requests,
    run_concurrently,
    session_cookie,
    unique_png,
)

FOREIGN = "http://evil.example"


class SetupTests(MoaTestCase):
    AUTO_LOGIN = False

    def test_status_before_setup(self):
        self.assertEqual(
            self.auth_status(), {"setup_required": True, "authenticated": False, "username": None}
        )

    def test_setup_returns_username_and_logs_in(self):
        response = self.setup_owner()
        self.assertEqual(response.status_code, OK, response.text[:300])
        self.assertEqual(response.json(), {"username": self.USERNAME})
        self.assert_session_cookie(response)
        self.assertEqual(
            self.auth_status(),
            {"setup_required": False, "authenticated": True, "username": self.USERNAME},
        )
        self.assertEqual(self.client.get("/api/stats").status_code, 200)

    def test_setup_is_allowed_only_once(self):
        self.create_owner()
        # 로그인한 상태에서 다시 시도
        self.assert_error(self.setup_owner(), 409)
        self.assert_error(self.setup_owner("second-owner", "another-passphrase"), 409)
        # 로그인하지 않은 상태에서 다시 시도
        self.forget_cookies()
        again = self.setup_owner("second-owner", "another-passphrase")
        self.assert_error(again, 409)
        self.assertIsNone(session_cookie(again), "거부된 설정이 세션을 만들었습니다.")
        self.assertEqual(
            self.auth_status(), {"setup_required": False, "authenticated": False, "username": None}
        )
        # 두 번째 계정은 생기지 않았고 첫 계정은 그대로다
        self.assert_error(self.login("second-owner", "another-passphrase"), 401)
        self.assertEqual(self.login().status_code, OK)

    def test_setup_trims_username(self):
        response = self.setup_owner(username="   moa-owner   ")
        self.assertEqual(response.status_code, OK, response.text[:300])
        self.assertEqual(response.json(), {"username": "moa-owner"})
        self.assertEqual(self.auth_status()["username"], "moa-owner")
        self.logout()
        self.assertEqual(self.login("moa-owner").status_code, OK)

    def test_setup_accepts_boundary_lengths(self):
        cases = [
            ("사용자명 2자·비밀번호 10자", "ab", "p" * 10),
            ("사용자명 40자·비밀번호 200자", "u" * 40, "p" * 200),
            ("한글 사용자명 2자", "주인", "p" * 10),
            ("한글 사용자명 40자(바이트가 아니라 글자 수)", "가" * 40, "p" * 10),
            ("공백을 빼면 2자", "  ab  ", "p" * 10),
        ]
        for label, username, password in cases:
            with self.subTest(label):
                server = self.start_server()
                response = self.setup_owner(username, password, client=server.client)
                self.assertEqual(response.status_code, OK, response.text[:300])
                self.assertEqual(response.json(), {"username": username.strip()})
                server.client.cookies.clear()
                relogin = self.login(username.strip(), password, client=server.client)
                self.assertEqual(relogin.status_code, OK, relogin.text[:300])

    def test_setup_rejects_out_of_range_values(self):
        cases = [
            ("사용자명 1자", "a", "p" * 10),
            ("공백을 빼면 1자", "   a   ", "p" * 10),
            ("공백뿐인 사용자명", "     ", "p" * 10),
            ("빈 사용자명", "", "p" * 10),
            ("사용자명 41자", "u" * 41, "p" * 10),
            ("비밀번호 9자", "moa-owner", "p" * 9),
            ("빈 비밀번호", "moa-owner", ""),
            ("비밀번호 201자", "moa-owner", "p" * 201),
        ]
        for label, username, password in cases:
            with self.subTest(label):
                response = self.setup_owner(username, password)
                self.assert_error(response, 422, label)
                self.assertIsNone(session_cookie(response), "거부된 설정이 세션을 만들었습니다.")
                self.assertTrue(self.auth_status()["setup_required"], "거부된 설정이 계정을 만들었습니다.")
        # 거부만 당한 뒤에도 정상 설정은 가능하다
        self.assertEqual(self.setup_owner().status_code, OK)

    def test_setup_rejects_malformed_bodies(self):
        bodies = [
            ("빈 객체", {"json": {}}),
            ("비밀번호 없음", {"json": {"username": "moa-owner"}}),
            ("사용자명 없음", {"json": {"password": "p" * 12}}),
            ("숫자 사용자명", {"json": {"username": 12345, "password": "p" * 12}}),
            ("null 비밀번호", {"json": {"username": "moa-owner", "password": None}}),
            ("배열", {"json": ["moa-owner", "p" * 12]}),
            ("깨진 JSON", {"content": b'{"username": "moa-owner"', "headers": {"Content-Type": "application/json"}}),
            ("본문 없음", {}),
        ]
        for label, kwargs in bodies:
            with self.subTest(label):
                response = self.client.post("/api/auth/setup", **kwargs)
                self.assert_error(response, 422, label)
        self.assertTrue(self.auth_status()["setup_required"])

    def test_concurrent_setup_creates_a_single_owner(self):
        """보안: 최초 계정 생성 요청이 동시에 와도 소유자는 한 명."""
        count = 8
        responses = run_concurrently(
            count,
            lambda index: self.setup_owner(f"owner-{index}", f"{self.PASSWORD}-{index}"),
        )
        winners = [index for index, response in enumerate(responses) if response.is_success]
        self.assertEqual(len(winners), 1, [response.status_code for response in responses])
        for index, response in enumerate(responses):
            if index not in winners:
                self.assert_error(response, 409, f"동시 설정 {index}")
        self.forget_cookies()
        winner = winners[0]
        for index in range(count):
            if index != winner:
                self.assert_error(
                    self.login(f"owner-{index}", f"{self.PASSWORD}-{index}"), 401, f"owner-{index}"
                )
        self.assertEqual(self.login(f"owner-{winner}", f"{self.PASSWORD}-{winner}").status_code, OK)
        self.assertEqual(self.auth_status()["username"], f"owner-{winner}")


class ProtectedRouteTests(MoaTestCase):
    AUTO_LOGIN = False

    def test_public_auth_endpoints_work_without_login(self):
        self.assertEqual(self.client.get("/api/auth/status").status_code, 200)
        # 계정이 없을 때의 로그인 시도는 사용자명이 틀린 로그인과 같다
        self.assert_error(self.login(), 401)
        self.assertTrue(self.auth_status()["setup_required"])

    def test_every_protected_route_is_401_before_setup(self):
        self.auth_status()  # 저장소 초기화가 끝난 뒤의 파일 목록과 비교한다
        before = data_files(self.data_dir)
        for label, method, path, kwargs in protected_requests(uuid.uuid4()):
            with self.subTest(label):
                response = self.client.request(method, path, **kwargs)
                self.assert_error(response, 401, label)
                self.assert_no_store(response, label)
        self.assertTrue(self.auth_status()["setup_required"])
        self.assertEqual(data_files(self.data_dir), before, "미로그인 업로드가 파일을 남겼습니다.")

    def test_every_protected_route_is_401_without_cookie(self):
        self.create_owner()
        asset = self.make_asset(title="지워지면 안 되는 사진")
        self.forget_cookies()
        for label, method, path, kwargs in protected_requests(asset["id"]):
            with self.subTest(label):
                response = self.client.request(method, path, **kwargs)
                self.assert_error(response, 401, label)
                self.assert_no_store(response, label)
                self.assertFalse(media_type(response).startswith("image/"), "미로그인 응답이 이미지입니다.")
        # 미로그인 요청은 아무것도 바꾸지 못했다
        self.assertEqual(self.login().status_code, OK)
        self.assertEqual(self.get_asset(asset["id"]), asset)
        self.assertEqual(self.search()["total"], 1)

    def test_missing_asset_is_401_not_404_without_login(self):
        """미로그인 사용자가 사진 id의 존재 여부를 알 수 없어야 한다."""
        self.create_owner()
        self.forget_cookies()
        for suffix in ("", "/thumbnail", "/original"):
            with self.subTest(suffix):
                self.assert_error(self.client.get(f"/api/assets/{uuid.uuid4()}{suffix}"), 401)

    def test_unknown_api_path_requires_login(self):
        """A6: 계약은 status|setup|login을 뺀 '모든 /api/*'에 인증을 요구한다."""
        self.create_owner()
        self.forget_cookies()
        self.assert_error(self.client.get("/api/does-not-exist"), 401)
        self.assert_error(self.client.get("/api/auth/does-not-exist"), 401)

    def test_made_up_cookie_is_rejected(self):
        self.create_owner()
        self.forget_cookies()
        for value in ("made-up-token", "0" * 64, self.USERNAME, ""):
            with self.subTest(value):
                response = self.client.get(
                    "/api/stats", headers={"Cookie": f"moa_session={value}"}
                )
                self.assert_error(response, 401)


class LoginLogoutTests(MoaTestCase):
    def test_status_when_logged_in(self):
        self.assertEqual(
            self.auth_status(),
            {"setup_required": False, "authenticated": True, "username": self.USERNAME},
        )

    def test_logout_ends_the_session(self):
        response = self.logout()
        self.assertEqual(response.status_code, OK, response.text[:300])
        self.assertEqual(response.json(), {"ok": True})
        self.assert_session_cookie_cleared(response)
        self.assert_error(self.client.get("/api/stats"), 401)
        self.assert_error(self.client.get("/api/assets"), 401)

    def test_status_after_logout_hides_username(self):
        """A4: 미로그인 방문자에게 소유자 사용자명을 알려 주지 않는다."""
        self.logout()
        self.assertEqual(
            self.auth_status(), {"setup_required": False, "authenticated": False, "username": None}
        )

    def test_cookie_cannot_be_reused_after_logout(self):
        token = self.session_token
        self.assertTrue(token, "설정 응답에서 세션 토큰을 얻지 못했습니다.")
        replay = {"Cookie": f"moa_session={token}"}
        self.forget_cookies()
        # 로그아웃 전에는 같은 쿠키로 접근된다(재사용 검사가 의미 있는지 확인)
        self.assertEqual(self.client.get("/api/stats", headers=replay).status_code, 200)
        self.assertEqual(self.client.post("/api/auth/logout", headers=replay).status_code, OK)
        self.forget_cookies()
        self.assert_error(self.client.get("/api/stats", headers=replay), 401)
        self.assert_error(self.client.get("/api/assets", headers=replay), 401)
        status = self.client.get("/api/auth/status", headers=replay).json()
        self.assertFalse(status["authenticated"])

    def test_logout_requires_login(self):
        self.assertEqual(self.logout().status_code, OK)
        self.assert_error(self.logout(), 401)

    def test_login_returns_username_and_session_cookie(self):
        self.logout()
        response = self.login()
        self.assertEqual(response.status_code, OK, response.text[:300])
        self.assertEqual(response.json(), {"username": self.USERNAME})
        token = self.assert_session_cookie(response)
        self.assertEqual(
            self.auth_status(),
            {"setup_required": False, "authenticated": True, "username": self.USERNAME},
        )
        self.assertEqual(self.client.get("/api/stats").status_code, 200)
        # 로그인마다 새 토큰을 준다
        self.logout()
        second = self.assert_session_cookie(self.login())
        self.assertNotEqual(token, second)
        self.assertNotEqual(token, self.session_token)

    def test_wrong_username_and_wrong_password_are_indistinguishable(self):
        self.logout()
        wrong_password = self.login(password="not-the-passphrase")
        wrong_username = self.login(username="someone-else")
        both_wrong = self.login(username="someone-else", password="not-the-passphrase")
        for label, response in (
            ("비밀번호 오류", wrong_password),
            ("사용자명 오류", wrong_username),
            ("둘 다 오류", both_wrong),
        ):
            with self.subTest(label):
                self.assert_error(response, 401, label)
                self.assertIsNone(session_cookie(response), "실패한 로그인이 쿠키를 줬습니다.")
        self.assertEqual(wrong_password.json(), wrong_username.json())
        self.assertEqual(wrong_password.json(), both_wrong.json())
        self.assertFalse(self.auth_status()["authenticated"])

    def test_login_rejects_malformed_bodies(self):
        self.logout()
        bodies = [
            ("빈 객체", {"json": {}}),
            ("비밀번호 없음", {"json": {"username": self.USERNAME}}),
            ("사용자명 없음", {"json": {"password": self.PASSWORD}}),
            ("배열", {"json": [self.USERNAME, self.PASSWORD]}),
            ("숫자 비밀번호", {"json": {"username": self.USERNAME, "password": 1234567890}}),
            ("깨진 JSON", {"content": b"{", "headers": {"Content-Type": "application/json"}}),
            ("폼 인코딩", {"data": {"username": self.USERNAME, "password": self.PASSWORD}}),
        ]
        for label, kwargs in bodies:
            with self.subTest(label):
                response = self.client.post("/api/auth/login", **kwargs)
                self.assert_error(response, 422, label)
                self.assertIsNone(session_cookie(response))
        self.assertFalse(self.auth_status()["authenticated"])


class LoginRateLimitTests(MoaTestCase):
    WRONG = "not-the-passphrase"

    def fail_login(self, times):
        return [self.login(password=self.WRONG) for _ in range(times)]

    def test_ten_failures_lock_out_further_attempts(self):
        """A5: 10번째 실패 응답 자체가 401인지 429인지는 계약이 정하지 않는다."""
        responses = self.fail_login(10)
        for index, response in enumerate(responses[:9], start=1):
            self.assert_error(response, 401, f"{index}번째 실패")
        self.assert_error(responses[9], (401, 429), "10번째 실패")
        # 제한이 걸린 뒤에는 올바른 비밀번호도 통과하면 안 된다(그렇지 않으면 대입 공격을 못 막는다)
        blocked = self.login()
        self.assert_error(blocked, 429, "제한 중 올바른 비밀번호")
        self.assertIsNone(session_cookie(blocked), "429 응답이 세션을 만들었습니다.")
        self.assert_error(self.login(password=self.WRONG), 429, "제한 중 틀린 비밀번호")
        self.assert_error(self.login(username="someone-else"), 429, "제한 중 다른 사용자명")
        self.assert_no_store(blocked)

    def test_success_clears_the_failure_count(self):
        for response in self.fail_login(9):
            self.assert_error(response, 401)
        self.assertEqual(self.login().status_code, OK, "9회 실패 뒤의 올바른 로그인")
        # 성공으로 기록이 지워졌으므로 다시 9회 실패해도(누적 18회) 제한에 걸리지 않는다
        for index, response in enumerate(self.fail_login(9), start=1):
            self.assert_error(response, 401, f"성공 뒤 {index}번째 실패")
        self.assertEqual(self.login().status_code, OK, "두 번째 9회 실패 뒤의 올바른 로그인")

    def test_lockout_is_per_ip(self):
        self.server.address.host = "203.0.113.10"
        self.fail_login(10)
        self.assert_error(self.login(), 429, "실패한 IP")
        # 다른 IP는 영향을 받지 않는다
        self.server.address.host = "203.0.113.20"
        self.assert_error(self.login(password=self.WRONG), 401, "다른 IP의 첫 실패")
        self.assertEqual(self.login().status_code, OK, "다른 IP의 올바른 로그인")
        # 다른 IP의 성공은 "해당 IP"의 기록만 지운다
        self.server.address.host = "203.0.113.10"
        self.assert_error(self.login(), 429, "실패한 IP는 여전히 제한")

    def test_existing_session_keeps_working_during_lockout(self):
        """A21: 제한은 로그인 시도에만 걸린다."""
        self.fail_login(10)
        self.assert_error(self.login(), 429)
        self.assertEqual(self.client.get("/api/stats").status_code, 200)
        self.assertTrue(self.auth_status()["authenticated"])


class OriginCheckTests(MoaTestCase):
    def setUp(self):
        super().setUp()
        self.asset = self.make_asset(title="원래 제목")

    def write_requests(self):
        # 최초 설정(POST /api/auth/setup)은 OriginOnSetupTests에서 본다.
        return [
            ("업로드", "POST", "/api/assets", {"files": [("files", ("new.png", unique_png(), "image/png"))]}),
            ("수정", "PATCH", f"/api/assets/{self.asset['id']}", {"json": {"title": "바뀐 제목"}}),
            ("삭제", "DELETE", f"/api/assets/{self.asset['id']}", {}),
            ("로그인", "POST", "/api/auth/login", {"json": self.credentials()}),
            ("로그아웃", "POST", "/api/auth/logout", {}),
        ]

    def assert_untouched(self):
        self.assertEqual(self.get_asset(self.asset["id"]), self.asset)
        self.assertEqual(self.search()["total"], 1)
        self.assertTrue(self.auth_status()["authenticated"], "거부된 로그아웃이 실행됐습니다.")

    def test_same_host_origin_is_allowed_whatever_the_scheme(self):
        for origin in ("http://testserver", "https://testserver"):
            with self.subTest(origin):
                headers = {"Origin": origin}
                patched = self.patch(self.asset["id"], {"note": origin}, headers=headers)
                self.assertEqual(patched.status_code, 200, patched.text[:300])
                self.assertEqual(patched.json()["note"], origin)
                uploaded = self.upload([("capture.png", unique_png())], headers=headers)
                self.assertEqual(uploaded.status_code, OK, uploaded.text[:300])
                deleted = self.client.delete(
                    f"/api/assets/{uploaded.json()['items'][0]['id']}", headers=headers
                )
                self.assertEqual(deleted.status_code, 200, deleted.text[:300])
        self.assertEqual(self.logout(headers={"Origin": "https://testserver"}).status_code, OK)
        self.assertEqual(self.login(headers={"Origin": "https://testserver"}).status_code, OK)

    def test_foreign_origin_is_403_on_every_write_and_changes_nothing(self):
        for label, method, path, kwargs in self.write_requests():
            with self.subTest(label):
                response = self.client.request(method, path, headers={"Origin": FOREIGN}, **kwargs)
                self.assert_error(response, 403, label)
                self.assertIsNone(session_cookie(response), f"{label}: 거부된 요청이 쿠키를 바꿨습니다.")
                self.assert_no_store(response, label)
        self.assert_untouched()

    def test_lookalike_and_null_origins_are_403(self):
        origins = [
            "null",
            "http://testserver.evil.example",
            "http://evil-testserver",
            "http://evil.example/testserver",
            "http://testserver@evil.example",
            "http://testserver:8765",   # Host에는 포트가 없다
        ]
        for origin in origins:
            with self.subTest(origin):
                response = self.patch(
                    self.asset["id"], {"title": "바뀐 제목"}, headers={"Origin": origin}
                )
                self.assert_error(response, 403, origin)
        self.assert_untouched()

    def test_origin_is_compared_with_host_including_port(self):
        host = {"Host": "localhost:8765"}
        allowed = ["http://localhost:8765", "https://localhost:8765"]
        rejected = ["http://localhost:9999", "http://localhost", "http://testserver", "http://127.0.0.1:8765"]
        for origin in allowed:
            with self.subTest(origin):
                response = self.patch(
                    self.asset["id"], {"note": origin}, headers={**host, "Origin": origin}
                )
                self.assertEqual(response.status_code, 200, response.text[:300])
        current = self.get_asset(self.asset["id"])
        for origin in rejected:
            with self.subTest(origin):
                response = self.patch(
                    self.asset["id"], {"note": "바뀌면 안 됨"}, headers={**host, "Origin": origin}
                )
                self.assert_error(response, 403, origin)
        self.assertEqual(self.get_asset(self.asset["id"]), current)

    def test_allowlisted_origin_is_403_when_env_is_not_set(self):
        """허용 목록이 코드에 박혀 있지 않은지 확인한다(AllowedOriginsTests와 짝)."""
        for origin in ("https://moa.example.com", "http://192.168.0.10:8765"):
            with self.subTest(origin):
                self.assert_error(
                    self.patch(self.asset["id"], {"title": "바뀐 제목"}, headers={"Origin": origin}), 403
                )
        self.assert_untouched()

    def test_no_cors_headers_are_sent(self):
        preflight = {
            "Origin": FOREIGN,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
        }
        responses = [
            ("다른 Origin의 GET", self.client.get("/api/stats", headers={"Origin": FOREIGN})),
            ("같은 Origin의 GET", self.client.get("/api/stats", headers={"Origin": "http://testserver"})),
            ("사전 요청", self.client.options("/api/assets", headers=preflight)),
            ("로그인 사전 요청", self.client.options("/api/auth/login", headers=preflight)),
            ("다른 Origin의 POST", self.login(headers={"Origin": FOREIGN})),
            ("같은 Origin의 POST", self.login(headers={"Origin": "http://testserver"})),
        ]
        for label, response in responses:
            with self.subTest(label):
                cors = sorted(
                    name for name in response.headers if name.lower().startswith("access-control-")
                )
                self.assertEqual(cors, [], label)


class OriginOnSetupTests(MoaTestCase):
    AUTO_LOGIN = False

    def test_setup_from_foreign_origin_creates_nothing(self):
        response = self.setup_owner(headers={"Origin": FOREIGN})
        self.assert_error(response, 403)
        self.assertIsNone(session_cookie(response))
        self.assertEqual(
            self.auth_status(), {"setup_required": True, "authenticated": False, "username": None}
        )
        self.assertEqual(self.setup_owner(headers={"Origin": "http://testserver"}).status_code, OK)

    def test_login_from_foreign_origin_sets_no_session(self):
        self.create_owner()
        self.logout()
        response = self.login(headers={"Origin": FOREIGN})
        self.assert_error(response, 403)
        self.assertIsNone(session_cookie(response))
        self.assertFalse(self.auth_status()["authenticated"])


class AllowedOriginsTests(MoaTestCase):
    ENV = {"MOA_ALLOWED_ORIGINS": "https://moa.example.com,http://192.168.0.10:8765"}

    def setUp(self):
        super().setUp()
        self.asset = self.make_asset(title="원래 제목")

    def test_listed_origins_may_write(self):
        for origin in ("https://moa.example.com", "http://192.168.0.10:8765"):
            with self.subTest(origin):
                headers = {"Origin": origin}
                response = self.patch(self.asset["id"], {"note": origin}, headers=headers)
                self.assertEqual(response.status_code, 200, response.text[:300])
                self.assertEqual(response.json()["note"], origin)
                uploaded = self.upload([("capture.png", unique_png())], headers=headers)
                self.assertEqual(uploaded.status_code, OK, uploaded.text[:300])
        self.assertEqual(self.logout(headers={"Origin": "https://moa.example.com"}).status_code, OK)
        self.assertEqual(self.login(headers={"Origin": "https://moa.example.com"}).status_code, OK)

    def test_unlisted_origins_are_still_403(self):
        origins = [
            FOREIGN,
            "https://other.example.com",
            "https://moa.example.com.evil.example",
            "https://sub.moa.example.com",
            "http://192.168.0.10:9999",
            "http://192.168.0.11:8765",
            "null",
        ]
        for origin in origins:
            with self.subTest(origin):
                response = self.patch(
                    self.asset["id"], {"title": "바뀐 제목"}, headers={"Origin": origin}
                )
                self.assert_error(response, 403, origin)
        self.assertEqual(self.get_asset(self.asset["id"]), self.asset)

    def test_same_host_is_still_allowed(self):
        response = self.patch(
            self.asset["id"], {"note": "같은 출처"}, headers={"Origin": "https://testserver"}
        )
        self.assertEqual(response.status_code, 200, response.text[:300])

    def test_allowlist_adds_no_cors_headers(self):
        response = self.client.get("/api/stats", headers={"Origin": "https://moa.example.com"})
        cors = [name for name in response.headers if name.lower().startswith("access-control-")]
        self.assertEqual(cors, [])


class SecureCookieTests(MoaTestCase):
    ENV = {"MOA_SECURE_COOKIE": "1"}
    AUTO_LOGIN = False

    def test_setup_and_login_cookies_are_secure(self):
        self.assert_session_cookie(self.setup_owner(), secure=True)
        self.assert_session_cookie(self.login(), secure=True)


class SecretStorageTests(MoaTestCase):
    PASSWORD = "plain-probe-PASSWORD-zx81"
    WRONG = "wrong-probe-PASSWORD-qv27"

    def test_password_and_session_token_are_not_stored_in_plaintext(self):
        self.logout()
        self.assert_error(self.login(password=self.WRONG), 401)
        token = self.assert_session_cookie(self.login())
        self.upload_one()  # DB에 한 번 더 쓰게 한다
        secrets = (
            ("비밀번호", self.PASSWORD),
            ("틀리게 입력한 비밀번호", self.WRONG),
            ("세션 토큰", token),
            ("처음 받은 세션 토큰", self.session_token),
        )
        for label, secret in secrets:
            for encoding in ("utf-8", "utf-16-le"):
                with self.subTest(label, encoding=encoding):
                    self.assertEqual(
                        files_containing(self.data_dir, secret.encode(encoding)),
                        [],
                        f"{label}이(가) 데이터 폴더에 평문으로 있습니다.",
                    )
        # 검사가 헛돌지 않았는지: 계정 정보 자체는 이 폴더에 저장되어 있어야 한다
        found = files_containing(self.data_dir, self.USERNAME.encode("utf-8")) or files_containing(
            self.data_dir, self.USERNAME.encode("utf-16-le")
        )
        self.assertTrue(found, "데이터 폴더에서 계정 기록을 찾지 못했습니다(검사 대상이 비어 있음).")


if __name__ == "__main__":
    import unittest

    unittest.main()
