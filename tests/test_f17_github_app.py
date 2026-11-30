"""F17 GitHub App 설치 토큰(로그인 없이 등록) 계약 테스트.

기준: docs/api-contract.md "F17 GitHub App 설치 토큰"(main 4ec7994·5685b1d), 설계 docs/design/github-app-no-login.md 3판
(계약이 상세 근거로 지정, 특히 3절 흐름·9.4 오류 표·10.2 경우), 원장 검토 docs/reviews/f17-github-app-design.md.
구현은 읽지 않고 계약·설계 글자로 기대값을 정했다.

- 실제 GitHub·실제 키는 쓰지 않는다. 가짜 RSA 키는 시험 중 TEMP에서 cryptography로 만들고 끝나면 지운다. 저장소에 PEM을 넣지 않는다.
  %LOCALAPPDATA%\\MaemaeMoa\\ 아래는 열지도 나열하지도 읽지도 않는다.
- 주입 경계(계약 F16·설계 9.2): create_app(..., github_transport=가짜 GitHub, github_clock=가짜 시계, github_credentials, github_write_interval=0).
  github_clock은 인자 없이 clock()으로 부르고 유닉스 epoch 초(float)를 돌려받는다(backend 확인 2026-11-30, 서명만 맞췄다).
- 가짜 GitHub(FakeGitHubApp)
  - 앱 경로 셋(GET /app, GET /repos/{o}/{r}/installation, POST /app/installations/{id}/access_tokens)은 JWT를 공개 키로 검증한다:
    RS256 서명, iss = Client ID, iat ≤ GitHub의 지금, exp > 지금, exp − iat ≤ 10분.
  - 저장소·사용자 경로는 설치 토큰만 받는다. 경로와 인증 종류가 어긋나면 401이다. 설치 토큰으로 GET /user는 403이다.
  - 발급 응답은 합성 토큰(40자 넘는 ghs_ 새 형식), expires_at(1시간), Date(GitHub 시계)를 준다. 설치 토큰으로 만든 이슈의 작성자는 봇이다.
  - 이슈 목록은 link 머리글로 쪽을 잇는다(F16 시험 파일의 가짜를 넓혔다).
- cryptography가 없는 가상환경(메인 .venv)에서는 이 파일의 시험이 이유를 적고 건너뛴다(계약 F17 "의존성·시험·운영").
  F17 검증은 f17-test 가상환경에서 건너뜀 0건인 실행만 인정한다. 그 밖의 이유로는 건너뛰지 않는다: 구현이나 github_clock 경계가
  없으면 실패한다.

계약이 정하지 않아 시험이 가정한 것(총괄 판정 전까지):
- F17-A1: 목록 상한·invalid_response로 멈춘 첫 등록의 상태는 failed 또는 unpublished(번호 없음). error_code는 정확히 본다.
- F17-A2: 묶음 얻기 단계가 실패할 때 미리보기는 200(visibility null) 또는 표의 오류 둘 다 받는다. 200이면 그 해시로 등록해 표의 오류를 본다.
  묶음 얻기 단계의 실패는 링크를 바꾸지 않으므로(계약) 오류 코드는 상태 객체가 아니라 HTTP 상태와 연동 상태 reason으로 본다.
- F17-A3: 자격 증명 설정 오류에서도 미리보기는 200(visibility null) 또는 503 둘 다 받는다. 등록·상태 반영은 503이다.
- F17-A4: author_kind는 키 파일 문제(위치·크기·형식·서명 도구)에서 "app"(방식은 설정으로 정해졌다), 설정 하나만·충돌은 null.
  상대 경로 키는 계약이 어느 쪽인지 정하지 않아 author_kind를 보지 않는다.
- F17-A5: 첫 생성 작성자 자기 확인(R5)의 고정 문장은 정해지지 않아 "일치·불일치 실행의 서버 기록이 서로 다르고, 같은 프로세스의
  두 번째 생성에는 되풀이되지 않으며, id·토큰이 없다"만 본다. 서버 기록은 Python logging으로 남는다고 본다.
  앱에 기록 설정이 없어 실제로 나가는 것은 루트 WARNING 이상이므로 그 수준으로 모은다(원장 K2, 총괄 2026-11-30).
- F17-A6: 잠금 뒤 남은 1분 확인은 "묶음을 쥔 채 다른 흐름의 잠금을 기다리는" 흐름을 붙잡기 두 번으로 만들어 본다.
  그 흐름이 sending(전송 권한)이 되면 묶음을 이미 얻은 것으로 본다(계약: 묶음은 _claim 전). 스레드 순서 때문에 못 만들면
  다시 시도한다(최대 3번). 남은 시간은 요청이 가짜에 들어온 순간(붙잡기 전)으로 잰다.
- F17-A7: 한도 신호는 GitHub 문서대로 403의 x-ratelimit-remaining: 0, 429(retry-after)다(설계 9.4 "403·429 + 한도 신호").
- 설계 3절의 "처음만"(GET /app은 프로세스에서 처음, 설치 조회는 캐시 없을 때, 봇 조회는 slug마다 처음)을 계약이 흐름으로 지정해 본다.
"""

import base64
import contextlib
import email.utils
import hashlib
import io
import json
import logging
import os
import re
import secrets
import shutil
import sys
import tempfile
import threading
import time
import unittest
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from unittest import mock
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))

from fastapi.testclient import TestClient  # noqa: E402

from moa_testkit import OK, REPO_ROOT, SESSION_TMP, create_app  # noqa: E402
from test_f16_github import (API, MARKER, OTHER_REPO, REPO_NAME, CreateLabelChecks, F16Case, FakeGitHub,  # noqa: E402
                             ListEndChecks, labels_of)

try:
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec, padding, rsa
    CRYPTO_MISSING = None
except ImportError:      # 메인 .venv: 계약이 허용한 유일한 건너뜀
    CRYPTO_MISSING = ("F17 시험은 cryptography가 있는 f17-test 가상환경에서 돈다"
                      r"(D:\project\maemae-moa-venvs\f17-test\Scripts\python.exe). 이 환경에는 cryptography가 없다")

CID = "MOA_GITHUB_APP_CLIENT_ID"
KEYFILE = "MOA_GITHUB_APP_PRIVATE_KEY_FILE"
TOKEN = "MOA_GITHUB_TOKEN"
GCM = "MOA_GITHUB_USE_GIT_CREDENTIALS"
START = 1_800_000_000          # 2027-01-15T08:00:00Z. 실제 시계와 달라서, 주입한 시계를 쓰지 않으면 JWT가 거절된다
REPO_SHORT = REPO_NAME.split("/", 1)[1]
APP_PATH = re.compile(r"/app|/app/installations/[^/]+/access_tokens|/repos/[^/]+/[^/]+/installation")
ACCESS_PATH = r"/app/installations/\d+/access_tokens"
INSTALLATION_PATH = rf"/repos/{REPO_NAME}/installation"
ISSUANCE_BODY = {"repositories": [REPO_SHORT], "permissions": {"issues": "write", "metadata": "read"}}
FOREIGN_USER = {"login": "someone-else-synthetic", "id": 123456789, "type": "User"}
OTHER_BOT = {"login": "other-synthetic-app[bot]", "id": 987654321, "type": "Bot"}
EXCEPTION_WORDS = ("Traceback", "FileNotFoundError", "PermissionError", "IsADirectoryError", "ValueError", "TypeError",
                   "UnsupportedAlgorithm", "ImportError", "ModuleNotFoundError", "[Errno", "[WinError", "Could not deserialize")
ANY = object()     # author_kind를 보지 않는 경우(F17-A4)

F17_INJECTION = ("github_transport", "github_clock")


def require_f17(case):
    """필수: 시험 경계가 없으면 건너뛰지 않고 실패한다."""
    import inspect
    parameters = inspect.signature(create_app).parameters
    case.assertEqual([name for name in F17_INJECTION if name not in parameters], [],
                     "create_app에 F17 시험 경계(github_clock)가 없다(계약 F17·설계 9.2)")


# ---------------------------------------------------------------------------
# 가짜 키와 시계
# ---------------------------------------------------------------------------

_KEYS = {}


def keys():
    """시험용 가짜 키(실행마다 새로 만든다. 파일로는 시험이 TEMP에만 쓴다)."""
    if not _KEYS:
        _KEYS["good"] = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        _KEYS["other"] = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        _KEYS["small"] = rsa.generate_private_key(public_exponent=65537, key_size=1024)
        _KEYS["ec"] = ec.generate_private_key(ec.SECP256R1())
        # 누출 검사용 조각은 미리 만든다(서명 도구를 막는 시험 중에도 cryptography를 다시 부르지 않게).
        _KEYS["fragments"] = key_fragments(_KEYS["good"])
    return _KEYS


def pem(key, form="pkcs8", password=None):
    encryption = serialization.BestAvailableEncryption(password) if password else serialization.NoEncryption()
    private_format = serialization.PrivateFormat.PKCS8 if form == "pkcs8" else serialization.PrivateFormat.TraditionalOpenSSL
    return key.private_bytes(serialization.Encoding.PEM, private_format, encryption)


def key_fragments(key):
    """누출 검사용: PEM 본문 몇 줄과 공개 키 지문(16진·base64)."""
    lines = [line for line in pem(key).decode("ascii").splitlines() if line and not line.startswith("-----")]
    digest = hashlib.sha256(key.public_key().public_bytes(serialization.Encoding.DER,
                                                          serialization.PublicFormat.SubjectPublicKeyInfo)).digest()
    return lines[1:4] + [digest.hex(), base64.b64encode(digest).decode("ascii").rstrip("=")]


def b64url_decode(text):
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def iso(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class Timeline:
    """가짜 시계. github는 GitHub 쪽 시각이고, offset은 이 PC 시계가 GitHub보다 빠른 만큼이다. 앱은 clock()으로 PC 시각을 읽는다."""

    def __init__(self):
        self.github = float(START)
        self.offset = 0.0

    def __call__(self):
        return self.github + self.offset

    def advance(self, seconds):
        self.github += seconds

    def date(self):
        return email.utils.formatdate(self.github, usegmt=True)


def bearer(headers):
    value = (headers or {}).get("authorization", "")
    for prefix in ("Bearer ", "bearer ", "token "):
        if value.startswith(prefix):
            return value[len(prefix):]
    return value


# ---------------------------------------------------------------------------
# 가짜 GitHub: F16 가짜 + GitHub App 경로
# ---------------------------------------------------------------------------


class FakeGitHubApp(FakeGitHub):
    def __init__(self, timeline, public_key, client_id, user_token, repository=REPO_NAME, private=False):
        super().__init__(user_token, repository=repository, private=private)
        self.timeline = timeline
        self.public_key = public_key
        self.client_id = client_id
        self.slug = f"moa-synthetic-app-{secrets.token_hex(3)}"
        self.app_id = 3_000_000 + secrets.randbelow(900_000)
        self.installation_id = 41_000_000_000 + secrets.randbelow(10 ** 9)       # 지어낸 값(응답·로그에 나오면 안 된다)
        self.bot = {"login": f"{self.slug}[bot]", "id": 73_000_000_000 + secrets.randbelow(10 ** 9), "type": "Bot"}
        self.repository = repository
        self.installations = {repository: self.installation_id}
        self.granted = {"issues": "write", "metadata": "read"}
        self.tokens = {}            # 설치 토큰 → {"expires", "revoked"}
        self.issued = []            # 발급 성공 [{"token", "body", "at"}]
        self.jwts = []              # 앱 경로가 받은 JWT 원문(검증 결과와 무관)
        self.app_override = None    # GET /app 응답을 바꾸는 함수
        self.bot_override = None    # 봇 조회 응답을 바꾸는 함수
        self.token_override = None  # 발급 응답을 바꾸는 함수
        self.create_author = None   # 설치 토큰으로 만든 이슈의 작성자를 바꾼다(R5 불일치)
        self.send_date = True
        self.revoke_on = None       # (method, 정규식): 그 요청에 쓴 설치 토큰을 GitHub에서 폐기한 것처럼 401
        self._current = threading.local()    # 지금 처리 중인 요청(스레드마다)

    # ---- 시험이 쓰는 조회 ----
    def writes(self):
        """저장소 쓰기만(토큰 발급 POST는 자격 증명 확인이다, 계약 F17 'API')."""
        return [c for c in super().writes() if not APP_PATH.fullmatch(c["path"])]

    def app_calls(self, method=None, path=None, since=0):
        return [c for c in self.calls[since:] if APP_PATH.fullmatch(c["path"]) and (method is None or c["method"] == method)
                and (path is None or re.fullmatch(path, c["path"]))]

    def bot_calls(self):
        return [c for c in self.calls if c["path"] == f"/users/{self.bot['login']}"]

    def poster(self):
        return dict(self.bot)

    def reset(self):
        self.faults.clear()
        self.installations = {self.repository: self.installation_id}
        self.app_override = self.bot_override = self.token_override = self.create_author = self.revoke_on = None
        self.send_date = True

    # ---- 응답 ----
    def _json(self, status, payload, extra=None):
        headers = dict(extra or {})
        if self.send_date:
            headers.setdefault("date", self.timeline.date())
        return super()._json(status, payload, headers)

    def _on_enter(self, call, headers):
        """보낸 시점(가짜에 들어온 순간, 붙잡기 전)의 GitHub 시각과 설치 토큰 남은 시간. 판정은 모두 이 시각으로 한다
        (붙잡힌 동안 시험이 시계를 당겨도 '보낸 때의 남은 시간'이 바뀌지 않게. 1회차 오판 정정)."""
        call["github_at"] = self.timeline.github
        info = self.tokens.get(bearer(headers))
        if info is not None:
            call["remaining"] = info["expires"] - call["github_at"]

    def _authorized(self, headers):
        info = self.tokens.get(bearer(headers))
        if info is not None:
            call = getattr(self._current, "call", None) or {}
            return not info["revoked"] and info["expires"] > call.get("github_at", self.timeline.github)
        return super()._authorized(headers)

    def _author_for(self, headers):
        if bearer(headers) in self.tokens:
            return dict(self.create_author or self.bot)
        return None

    def _route(self, call, headers):
        self._current.call = call
        method, path = call["method"], call["path"]
        credential = bearer(headers)
        if APP_PATH.fullmatch(path):
            return self._app_route(call, credential)
        if credential.startswith("eyJ") and credential.count(".") == 2:       # JWT를 저장소·사용자 경로에
            return self._json(401, {"message": "A JSON web token could not be decoded"})
        info = self.tokens.get(credential)
        if info is not None:
            call.setdefault("remaining", info["expires"] - call.get("github_at", self.timeline.github))
            if info["revoked"] or call["remaining"] <= 0:
                return self._json(401, {"message": "Bad credentials"})
            if self.revoke_on and self.revoke_on[0] == method and re.fullmatch(self.revoke_on[1], path):
                self.revoke_on = None
                info["revoked"] = True
                return self._json(401, {"message": "Bad credentials"})
            if method == "GET" and path == "/user":
                return self._json(403, {"message": "Resource not accessible by integration"})
            user = re.fullmatch(r"/users/(.+)", path)
            if user and method == "GET":
                if user.group(1) != self.bot["login"]:
                    return self._json(404, {"message": "Not Found"})
                payload = dict(self.bot)
                if self.bot_override:
                    payload = self.bot_override(payload)
                return self._json(200, payload)
        return super()._route(call, headers)

    def verify_jwt(self, token, at=None):
        self.jwts.append(token)
        try:
            head, body, signature = token.split(".")
            header, claims = json.loads(b64url_decode(head)), json.loads(b64url_decode(body))
            if not isinstance(header, dict) or header.get("alg") != "RS256" or not isinstance(claims, dict):
                return None
            self.public_key.verify(b64url_decode(signature), f"{head}.{body}".encode("ascii"), padding.PKCS1v15(), hashes.SHA256())
        except (ValueError, TypeError, InvalidSignature):
            return None
        now, iat, exp = self.timeline.github if at is None else at, claims.get("iat"), claims.get("exp")
        if type(iat) is not int or type(exp) is not int or claims.get("iss") != self.client_id:
            return None
        if iat > now or exp <= now or exp - iat > 600:
            return None
        return claims

    def _app_route(self, call, credential):
        method, path = call["method"], call["path"]
        if credential in self.tokens or credential == self.token:     # 설치 토큰·개인 토큰을 앱 경로에
            return self._json(401, {"message": "A JSON web token could not be decoded"})
        claims = self.verify_jwt(credential, call.get("github_at"))
        if claims is None:
            return self._json(401, {"message": "'Issued at' claim ('iat') must be an Integer representing a time in the past."})
        call["claims"] = claims
        if method == "GET" and path == "/app":
            payload = {"id": self.app_id, "slug": self.slug, "client_id": self.client_id, "name": "합성 매매모아 앱",
                       "owner": {"login": "moa-synthetic", "type": "User"}, "permissions": dict(self.granted)}
            return self._json(200, self.app_override(payload) if self.app_override else payload)
        lookup = re.fullmatch(r"/repos/([^/]+/[^/]+)/installation", path)
        if lookup and method == "GET":
            found = next((i for r, i in self.installations.items() if r.lower() == lookup.group(1).lower()), None)
            if found is None:
                return self._json(404, {"message": "Not Found"})
            return self._json(200, {"id": found, "app_id": self.app_id, "app_slug": self.slug, "target_type": "User",
                                    "permissions": dict(self.granted), "repository_selection": "selected",
                                    "suspended_at": None})
        issue = re.fullmatch(r"/app/installations/([^/]+)/access_tokens", path)
        if issue and method == "POST":
            if issue.group(1) != str(self.installation_id) or self.installation_id not in self.installations.values():
                return self._json(404, {"message": "Not Found"})
            return self._issue(call)
        return self._json(404, {"message": "Not Found"})

    def _issue(self, call):
        body = call["json"] if isinstance(call["json"], dict) else {}
        installed = [r for r, i in self.installations.items() if i == self.installation_id]
        names, wanted = body.get("repositories"), body.get("permissions")
        if names is not None:
            short = [r.split("/", 1)[1].lower() for r in installed]
            if not isinstance(names, list) or any(not isinstance(n, str) or n.lower() not in short for n in names):
                return self._json(422, {"message": "There is at least one repository that does not exist or is not accessible"})
        if wanted is not None:
            order = {"read": 1, "write": 2}
            if not isinstance(wanted, dict) or any(k not in self.granted or order.get(v, 9) > order[self.granted[k]]
                                                   for k, v in wanted.items()):
                return self._json(422, {"message": "The permissions requested are not granted to this installation"})
        token = f"ghs_{self.app_id}_{secrets.token_urlsafe(24)}.{secrets.token_urlsafe(18)}"     # 40자 넘는 새 형식
        expires = self.timeline.github + 3600
        with self.lock:
            self.tokens[token] = {"expires": expires, "revoked": False}
            self.issued.append({"token": token, "body": body, "at": self.timeline.github})
        chosen = [r for r in installed if names is None or r.split("/", 1)[1].lower() in [n.lower() for n in names]]
        payload = {"token": token, "expires_at": iso(expires), "permissions": dict(wanted or self.granted),
                   "repository_selection": "selected",
                   "repositories": [{"id": 500 + n, "name": r.split("/", 1)[1], "full_name": r} for n, r in enumerate(chosen)]}
        return self._json(201, self.token_override(payload) if self.token_override else payload)


# ---------------------------------------------------------------------------
# 공통 기반
# ---------------------------------------------------------------------------


def link_dir(link, target):
    """target 폴더를 가리키는 연결(Windows는 junction, POSIX는 심볼릭 링크)."""
    if os.name == "nt":
        import _winapi
        _winapi.CreateJunction(str(target), str(link))
    else:
        os.symlink(target, link, target_is_directory=True)


def unlink_dir(link):
    try:
        if os.name == "nt":
            os.rmdir(link)       # junction만 지운다(대상은 그대로)
        else:
            os.unlink(link)
    except OSError:
        pass


class AppCase(F16Case):
    """앱 방식(MOA_GITHUB_APP_CLIENT_ID + MOA_GITHUB_APP_PRIVATE_KEY_FILE)으로 띄운다. 사용자 토큰·GCM 설정은 없다."""

    WITH_TOKEN = False

    def setUp(self):
        if CRYPTO_MISSING:
            self.skipTest(CRYPTO_MISSING)
        require_f17(self)
        self.timeline = Timeline()
        self.key_dir = Path(tempfile.mkdtemp(prefix="k-", dir=SESSION_TMP))
        self.addCleanup(shutil.rmtree, self.key_dir, True)
        self.key_path = self.key_dir / f"k-{secrets.token_hex(4)}.pem"
        self.key_path.write_bytes(pem(keys()["good"]))
        self.extra_paths = []        # 시험이 만든 다른 키 경로(누출 검사 대상)
        self.client_id = "Iv23" + secrets.token_hex(8)
        super().setUp()

    def make_github(self):
        return FakeGitHubApp(self.timeline, keys()["good"].public_key(), self.client_id, self.token, private=self.PRIVATE)

    def github_env(self):
        return {**self.GITHUB_ENV, CID: self.client_id, KEYFILE: str(self.key_path)}

    def app_options(self):
        return {**super().app_options(), "github_clock": self.timeline}

    def app_env(self, **over):
        return {"MOA_GITHUB_ENABLED": "1", "MOA_GITHUB_REPOSITORY": REPO_NAME, CID: self.client_id,
                KEYFILE: str(self.key_path), TOKEN: None, GCM: None, **over}

    def user_env(self, **over):
        return {"MOA_GITHUB_ENABLED": "1", "MOA_GITHUB_REPOSITORY": REPO_NAME, CID: None, KEYFILE: None,
                TOKEN: self.token, GCM: None, **over}

    # ---- 비밀 값(계약 F17: 키 내용과 지문, JWT, 설치 토큰, 설치 id, 봇 id, 키 파일 경로) ----
    def path_forms(self, path):
        text = str(path)
        return [text, json.dumps(text)[1:-1], Path(text).as_posix(), Path(text).name]

    def secret_values(self):
        github = self.github
        values = [entry["token"] for entry in github.issued] + [jwt for jwt in github.jwts if len(jwt) > 20]
        values += [str(github.installation_id), str(github.bot["id"])]
        for path in [self.key_path, self.key_dir] + self.extra_paths:
            values += self.path_forms(path)
        values += keys()["fragments"]
        return [v for v in values if v]

    def call(self, method, path, client=None, **kwargs):
        response = super().call(method, path, client=client, **kwargs)
        text = response.text + " " + " ".join(response.headers.values())
        for value in self.secret_values() + [self.github.slug]:
            self.assertNotIn(value, text, f"{method} {path} 응답에 비밀 값(키·JWT·설치 토큰·설치 id·봇 id·키 경로·slug)이 보입니다")
        return response

    # ---- 보조 ----
    def collect_logs(self, level=logging.DEBUG):
        """루트 기록기에 수집기를 단다. level=WARNING이면 기록 설정이 없는 서버(uvicorn 기본 설정은 루트를 건드리지 않아
        루트 WARNING)에서 실제로 나가는 것만 모인다(원장 K2)."""
        records = []
        formatter = logging.Formatter("%(levelname)s %(name)s %(message)s")

        class Collect(logging.Handler):
            def emit(self, record):
                try:
                    records.append(formatter.format(record))
                except Exception:     # noqa: BLE001 - 시험 수집기는 형식 오류로 멈추지 않는다
                    records.append(str(record.msg))

        handler = Collect(level=level)
        root = logging.getLogger()
        old_level = root.level
        root.addHandler(handler)
        root.setLevel(level)
        self.addCleanup(root.removeHandler, handler)
        self.addCleanup(root.setLevel, old_level)
        return records

    def assert_auth_split(self, since=0):
        """JWT는 앱 경로에만, 설치 토큰은 저장소·사용자 경로에만. 개인 토큰은 어디에도."""
        tokens = {entry["token"] for entry in self.github.issued}
        for call in self.github.calls[since:]:
            credential = bearer(call["headers"])
            where = f"{call['method']} {call['path']}"
            self.assertEqual(call["origin"], API, where)
            self.assertNotEqual(credential, self.token, f"{where}: 개인 토큰을 보냈습니다")
            if APP_PATH.fullmatch(call["path"]):
                self.assertNotIn(credential, tokens, f"{where}: 설치 토큰을 앱 경로에 보냈습니다")
                self.assertTrue(call.get("claims"), f"{where}: 공개 키로 검증되는 JWT가 아닙니다")
            else:
                self.assertIn(credential, tokens, f"{where}: 저장소·사용자 경로에는 설치 토큰만 보낸다(JWT 아님)")

    def attempt_publish(self, issue_id, expected, label):
        """F17-A2: 미리보기가 200(visibility null)이면 그 해시로 등록해 오류를 보고, 아니면 미리보기의 오류를 본다."""
        preview = self.preview(issue_id, "제목", "요약")
        if preview.status_code == OK:
            self.assertIsNone(preview.json()["visibility"], f"{label}: 원격 확인이 실패한 미리보기의 공개 범위")
            response = self.publish(issue_id, "제목", "요약", preview.json()["preview_hash"])
        else:
            response = preview
        self.assert_safe_error(response, expected, label)
        return response

    def run_parallel(self, jobs, timeout):
        results, errors = {}, {}

        def work(name, job):
            try:
                results[name] = job(self.fresh())
            except BaseException as error:    # noqa: BLE001 - 스레드의 실패를 본 스레드로 옮긴다
                errors[name] = error

        threads = {name: threading.Thread(target=work, args=(name, job), daemon=True) for name, job in jobs.items()}
        for thread in threads.values():
            thread.start()
        deadline = time.monotonic() + timeout
        for thread in threads.values():
            thread.join(max(0.0, deadline - time.monotonic()))
        self.assertEqual(sorted(name for name, thread in threads.items() if thread.is_alive()), [],
                         f"{timeout}초 안에 끝나지 않았습니다(교착)")
        if errors:
            raise next(iter(errors.values()))
        return results


# ---------------------------------------------------------------------------
# 1. 행복 경로 · 18. 새 토큰 형식
# ---------------------------------------------------------------------------


class AppHappyPathTests(AppCase):
    def test_integration_is_ready_with_the_app(self):
        body = self.integration()
        self.assertEqual(body, {"enabled": True, "available": True, "repository": REPO_NAME, "visibility": "public",
                                "reason": "ready", "author_kind": "app"})
        self.assertEqual(self.github.writes(), [], "저장소 내용은 쓰지 않는다(설치 토큰 발급은 자격 증명 확인)")
        self.assertTrue(self.github.issued, "앱 방식의 연동 확인은 설치 토큰 발급으로 한다")
        self.assert_auth_split()
        self.assertFalse([c for c in self.github.calls if c["path"] == "/user"], "앱 방식은 GET /user를 쓰지 않는다(봇 id)")

    def test_publish_uses_the_installation_token(self):
        issue = self.original_issue()
        title, summary = f"공개 제목 {secrets.token_hex(3)}", f"공개 요약 {secrets.token_hex(3)}"
        preview, state = self.publish_ok(issue["id"], title, summary)
        self.assertEqual(preview["author_kind"], "app", "계약 F17: 앱 방식의 미리보기 게시자")
        creates = self.github.creates()
        self.assertEqual(len(creates), 1, "등록하면 생성 POST가 1회")
        issuances = self.github.app_calls("POST", ACCESS_PATH)
        self.assertEqual(len(self.github.issued), 1, "한 시간 안에는 한 번 발급")
        for call in issuances:
            self.assertEqual(call["json"], ISSUANCE_BODY, "발급 본문은 정확히 저장소 이름 부분 하나와 issues:write·metadata:read(F2)")
            self.assertEqual(call["path"], f"/app/installations/{self.github.installation_id}/access_tokens",
                             "설치 id는 저장소로 찾은 값")
        token = self.github.issued[0]["token"]
        self.assertGreater(len(token), 40, "시험 전제: 40자가 넘는 새 형식 설치 토큰(18)")
        self.assertEqual(bearer(creates[0]["headers"]), token, "생성은 설치 토큰으로")
        self.assert_auth_split()
        for call in self.github.app_calls():
            claims = call["claims"]
            self.assertEqual(claims["iss"], self.client_id, "JWT iss = Client ID")
            self.assertEqual(claims["iat"], START - 60, "JWT iat = 지금 - 60초")
            self.assertEqual(claims["exp"], START + 300, "JWT exp = 지금 + 5분")
        lookups = self.github.bot_calls()
        self.assertEqual(len(lookups), 1, "봇 id는 GET /users/{slug}%5Bbot%5D로 한 번 조회")
        self.assertEqual(urlsplit(lookups[0]["url"]).path.lower(), f"/users/{self.github.slug}%5bbot%5d",
                         "봇 조회 경로의 [bot]은 %5Bbot%5D로 보낸다")
        self.assertFalse([c for c in self.github.calls if c["path"] == "/user"], "앱 방식은 GET /user를 쓰지 않는다")
        self.assert_no_originals(self.outgoing_text(), "GitHub로 보낸 요청")
        number = max(n for (r, n) in self.github.issues if r == REPO_NAME)
        self.assertEqual((state["state"], state["number"], state["url"], state["error_code"]),
                         ("published", number, f"https://github.com/{REPO_NAME}/issues/{number}", None))
        self.assertEqual(self.github.remote(number)["user"]["id"], self.github.bot["id"], "시험 전제: 봇이 쓴 이슈")
        for call in self.github.writes():
            text = call["body"].decode("utf-8", "replace")
            for value in (str(self.github.bot["id"]), str(self.github.installation_id), token):
                self.assertNotIn(value, text, "공개 본문에 봇 id·설치 id·토큰")

    def test_full_name_case_is_ignored(self):
        """발급 응답 repositories의 full_name은 설정과 대소문자만 달라도 같은 저장소다(F2)."""
        self.github.token_override = lambda payload: {
            **payload, "repositories": [{**r, "full_name": r["full_name"].upper()} for r in payload["repositories"]]}
        self.assertEqual(self.integration()["reason"], "ready")
        issue = self.new_issue(title="대소문자 다른 full_name")
        _, state = self.publish_ok(issue["id"], "제목", "요약")
        self.assertEqual(state["state"], "published")


# ---------------------------------------------------------------------------
# 2·3. F16 공통 수정을 앱 방식으로
# ---------------------------------------------------------------------------


class AppListEndTests(ListEndChecks, AppCase):
    pass


class AppCreateLabelTests(CreateLabelChecks, AppCase):
    pass


# ---------------------------------------------------------------------------
# 4. 잠금(F1) · 5. 캐시
# ---------------------------------------------------------------------------


class AppLockTests(AppCase):
    def test_no_deadlock_after_the_bundle_is_dropped(self):
        """묶음 캐시를 버린 직후 publish·refresh·연동 상태를 동시에 보내도 10초 안에 모두 끝나고, 새 발급은 1회다."""
        first = self.new_issue(title="먼저 등록")
        _, linked = self.publish_ok(first["id"], "제목", "요약")
        second = self.new_issue(title="동시 등록")
        hashed = self.preview_ok(second["id"], "제목", "요약")["preview_hash"]
        self.github.revoke_on = ("GET", rf"/repos/{REPO_NAME}/issues/{linked['number']}")     # 설치 토큰 401 → 묶음을 버린다
        dropped = self.refresh(first["id"])
        self.assertNotEqual(dropped.status_code, OK, f"시험 전제: 폐기된 설치 토큰의 401 {dropped.text[:200]}")
        issued = len(self.github.issued)
        results = self.run_parallel({
            "publish": lambda client: self.publish(second["id"], "제목", "요약", hashed, client=client),
            "refresh": lambda client: self.refresh(first["id"], client=client),
            "integration": lambda client: self.call("GET", "/api/integrations/github", client=client),
        }, timeout=10)
        self.assertEqual(results["publish"].status_code, OK, results["publish"].text[:300])
        self.assertEqual(results["publish"].json()["state"], "published")
        self.assertEqual(results["refresh"].status_code, OK, results["refresh"].text[:300])
        self.assertEqual(results["integration"].json()["reason"], "ready")
        self.assertEqual(len(self.github.issued) - issued, 1, "버린 뒤 동시에 와도 발급은 한 번")
        self.assertEqual(len(self.github.creates()), 2)

    def test_a_token_with_under_a_minute_left_is_never_sent(self):
        """잠금을 기다리는 동안 남은 시간이 1분 미만이 되면 보내지 않고 failed(unknown 아님).

        이 경로를 실제로 만든다(계약 F17: 묶음은 _claim 전에 얻고, _network 잠금은 그 단계 안에서 잡았다 놓는다).
        1) A의 생성 POST를 붙잡아 A가 잠금을 쥐게 하고, 그동안 B·C 등록을 시작해 잠금 앞에 세운다.
        2) 시계를 49분 당긴다(묶음 남은 11분: 새 흐름이 다시 쓸 수 있다). 다음 생성 POST 하나를 붙잡을 문을 건 뒤 A를 푼다.
        3) B·C 가운데 먼저 생성까지 간 쪽(X)이 붙잡혀 잠금을 쥔다. 다른 쪽(Y)이 sending(전송 권한을 잡았다 = 묶음을 이미 얻었다)이면
           Y는 남은 11분짜리 묶음을 쥔 채 X의 잠금을 기다리는 중이다.
        4) 시계를 10분 30초 더 당겨(남은 30초) X를 푼다. Y는 잠금을 잡은 뒤 남은 시간이 1분 미만이므로 보내지 않고 failed다.
        Y가 3)에서 아직 묶음 단계(잠금 대기)에 있으면 그 시도는 버리고 다시 만든다(최대 3번). 남은 시간은 요청이 가짜에 들어온
        순간(붙잡기 전)으로 잰다(1회차 시험 오판 정정: 붙잡힌 A의 요청을 시계를 당긴 뒤에 재서 30초로 적었다).
        """
        create = rf"/repos/{REPO_NAME}/issues"
        tried = []
        for attempt in range(3):
            issues = [self.new_issue(title=f"잠금 경로 {attempt}-{n}") for n in range(3)]
            hashes = [self.preview_ok(issue["id"], "제목", "요약")["preview_hash"] for issue in issues]
            results, errors, threads = {}, {}, {}

            def start(index):
                def work():
                    try:
                        results[index] = self.publish(issues[index]["id"], "제목", "요약", hashes[index], client=self.fresh())
                    except BaseException as error:     # noqa: BLE001 - 스레드의 실패를 본 스레드로 옮긴다
                        errors[index] = error
                threads[index] = threading.Thread(target=work, daemon=True)
                threads[index].start()

            first_gate = self.github.hold_once("POST", create)
            second_gate = None
            reached = False
            try:
                start(0)
                self.assertTrue(first_gate["entered"].wait(20), "시험 전제: A가 생성 POST에서 잠금을 쥐고 있음")
                start(1)
                start(2)
                time.sleep(1.0)                                  # B·C가 잠금 앞에 설 시간
                self.timeline.advance(49 * 60)                   # 묶음 남은 11분
                second_gate = self.github.hold_once("POST", create)
                first_gate["release"].set()
                self.assertTrue(second_gate["entered"].wait(20), "시험 전제: B·C 중 하나가 생성 POST에서 잠금을 쥠")
                held = int(re.findall(r":(\d+) -->", second_gate["call"]["body"].decode("utf-8", "replace"))[0])
                waiter = next(index for index in (1, 2) if issues[index]["id"] != held)
                deadline = time.monotonic() + 5
                while time.monotonic() < deadline and not reached:
                    reached = self.status(issues[waiter]["id"])["state"] == "sending"
                    if not reached:
                        time.sleep(0.05)
                if reached:
                    self.timeline.advance(10 * 60 + 30)          # 묶음 남은 30초
            finally:
                first_gate["release"].set()
                if second_gate:
                    second_gate["release"].set()
                for thread in threads.values():
                    thread.join(30)
            self.assertFalse([i for i, t in threads.items() if t.is_alive()], "끝나지 않았습니다(교착)")
            if errors:
                raise next(iter(errors.values()))
            tried.append(reached)
            for index, issue in enumerate(issues):
                self.assertNotEqual(self.status(issue["id"])["state"], "unknown", f"{index}: 보내지 않은 요청은 unknown이 아니다")
            if not reached:
                continue
            held_index = 3 - waiter
            for index in (0, held_index):
                self.assertEqual(results[index].status_code, OK, results[index].text[:300])
            response = results[waiter]
            self.assertIn(response.status_code, (409, 502, 503, 504), f"잠금 뒤 1분 미만인데 보냈습니다: {response.text[:300]}")
            self.assert_error_shape(response, "남은 시간 1분 미만")
            self.assertEqual(self.status(issues[waiter]["id"])["state"], "failed", "잠금 뒤 1분 미만이면 보내지 않고 failed")
            mine = [c for c in self.github.creates() if f":{issues[waiter]['id']} -->" in c["body"].decode("utf-8", "replace")]
            self.assertEqual(mine, [], "남은 시간 1분 미만에 생성을 보냈습니다")
            break
        else:
            self.fail(f"시험 전제: 묶음을 쥐고 잠금을 기다리는 흐름을 3번 모두 만들지 못했습니다 {tried}")
        for call in self.github.calls:
            if "remaining" in call:
                self.assertGreaterEqual(call["remaining"], 60, f"{call['method']} {call['path']}: 남은 시간 1분 미만 토큰으로 보냈습니다")


class AppCacheTests(AppCase):
    def test_bundle_is_reused_while_ten_minutes_remain(self):
        """1시간 토큰은 남은 시간 10분 이상일 때만 다시 쓴다: 49분 뒤 재사용, 51분 뒤 새로 발급."""
        a, b, c = (self.new_issue(title=f"캐시 {n}") for n in range(3))
        self.publish_ok(a["id"], "제목", "요약")
        self.assertEqual(len(self.github.issued), 1)
        self.timeline.advance(49 * 60)
        self.publish_ok(b["id"], "제목", "요약")
        self.assertEqual(len(self.github.issued), 1, "남은 11분: 발급하지 않고 다시 쓴다")
        self.timeline.advance(2 * 60)
        self.publish_ok(c["id"], "제목", "요약")
        self.assertEqual(len(self.github.issued), 2, "남은 9분: 새로 발급한다")
        self.assertEqual(bearer(self.github.creates()[-1]["headers"]), self.github.issued[-1]["token"])
        for call in self.github.calls:
            if "remaining" in call:
                self.assertGreaterEqual(call["remaining"], 600, f"{call['path']}: 남은 10분 미만 묶음으로 새 흐름을 시작했습니다")
        # 설계 3절(계약 F17이 흐름으로 지정): GET /app은 프로세스에서 처음만, 설치 조회는 캐시 없을 때만, 봇 조회는 slug마다 처음만.
        self.assertEqual(len(self.github.app_calls("GET", "/app")), 1, "GET /app은 프로세스에서 처음만")
        self.assertEqual(len(self.github.app_calls("GET", INSTALLATION_PATH)), 1, "설치 조회는 캐시가 없을 때만")
        self.assertEqual(len(self.github.bot_calls()), 1, "봇 조회는 slug마다 처음만")


# ---------------------------------------------------------------------------
# 6. 시계 보정
# ---------------------------------------------------------------------------


class AppClockTests(AppCase):
    def test_fast_pc_clock_is_corrected_once(self):
        """PC 시계가 2분 빠르면 첫 JWT가 401(Date 포함)이고, 한 번 보정한 뒤 성공한다."""
        self.timeline.offset = 120
        body = self.integration()
        self.assertEqual(body["reason"], "ready", "Date로 한 번 보정한 뒤 성공")
        calls = self.github.app_calls("GET", "/app")
        self.assertEqual(len(calls), 2, "첫 JWT 401 뒤 한 번만 다시 만든다")
        self.assertIsNone(calls[0].get("claims"), "시험 전제: 첫 JWT는 iat가 GitHub보다 미래")
        for call in self.github.app_calls()[1:]:
            self.assertEqual(call["claims"]["iat"], START - 60, "보정한 JWT의 iat = GitHub 지금 - 60초")
            self.assertEqual(call["claims"]["exp"], START + 300)
        issue = self.new_issue(title="보정 뒤 등록")
        _, state = self.publish_ok(issue["id"], "제목", "요약")
        self.assertEqual(state["state"], "published")

    def test_without_date_there_is_no_correction(self):
        self.timeline.offset = 120
        self.github.send_date = False
        body = self.integration()
        self.assertEqual((body["available"], body["reason"]), (False, "authentication"))
        self.assertEqual(len(self.github.app_calls("GET", "/app")), 1, "Date가 없으면 보정하지 않는다")

    def test_correction_happens_only_once(self):
        self.timeline.offset = 120
        self.github.fault("GET", r"/app", "status", times=99, code=401, body={"message": "fake jwt"},
                          headers={"date": self.timeline.date()})
        body = self.integration()
        self.assertEqual((body["available"], body["reason"]), (False, "authentication"))
        self.assertEqual(len(self.github.app_calls("GET", "/app")), 2, "보정은 한 번뿐")

    def test_small_difference_is_not_corrected(self):
        """Date가 30초 넘게 어긋날 때만 보정한다(20초는 아님)."""
        self.timeline.offset = 20
        self.github.fault("GET", r"/app", "status", times=99, code=401, body={"message": "fake jwt"},
                          headers={"date": self.timeline.date()})
        body = self.integration()
        self.assertEqual(body["reason"], "authentication")
        self.assertEqual(len(self.github.app_calls("GET", "/app")), 1)


# ---------------------------------------------------------------------------
# 7. 표지 대조(봇 id) · 8. 작성자 자기 확인(R5)
# ---------------------------------------------------------------------------


class AppMarkerTests(AppCase):
    def test_lost_create_is_recovered_from_the_bot_marker(self):
        target = self.new_issue(title="응답 유실")
        lost = self.lose_create(target["id"])
        self.assertEqual(self.github.remote(lost)["user"]["id"], self.github.bot["id"], "시험 전제: 봇이 만든 이슈")
        self.assert_safe_error(self.publish(target["id"], "제목", "요약", self.preview_ok(target["id"], "제목", "요약")["preview_hash"]),
                               409, "미확인 상태에서 다시 등록")
        response = self.refresh(target["id"])
        self.assertEqual(response.status_code, OK, response.text[:300])
        self.assertEqual((response.json()["state"], response.json()["number"]), ("published", lost), "봇이 쓴 표지로 복구")
        self.assertEqual(len(self.github.creates()), 1, "다시 만들지 않는다")

    def test_bot_marker_before_the_first_publish_is_not_duplicated(self):
        space = self.space_of()
        target = self.new_issue(title="이미 봇이 올린 글")
        existing = self.github.seed(REPO_NAME, "예전 글", f"요약\n\n<!-- maemaemoa:{space}:{target['id']} -->",
                                    author=self.github.bot)
        creates = len(self.github.creates())
        response = self.publish(target["id"], "제목", "요약", self.preview_ok(target["id"], "제목", "요약")["preview_hash"])
        self.assertIn(response.status_code, (OK, 409), response.text[:300])
        self.assertEqual(len(self.github.creates()), creates, "봇이 쓴 표지가 있으면 새로 만들지 않는다(F16-A5)")
        if response.status_code == OK:
            self.assertEqual(response.json()["number"], existing)

    def test_same_marker_by_a_person_or_another_app_stops(self):
        space = self.space_of()
        for label, author in (("사람", FOREIGN_USER), ("다른 앱 봇", OTHER_BOT)):
            with self.subTest(label):
                target = self.new_issue(title=f"{label}의 위조 표지(첫 등록)")
                forged = self.github.seed(REPO_NAME, "남이 쓴 글", f"요약\n\n<!-- maemaemoa:{space}:{target['id']} -->",
                                          author=author)
                creates, writes = len(self.github.creates()), len(self.github.writes())
                response = self.publish(target["id"], "제목", "요약", self.preview_ok(target["id"], "제목", "요약")["preview_hash"])
                self.assert_safe_error(response, 409, f"{label}: 첫 등록")
                self.assertEqual((len(self.github.creates()), len(self.github.writes())), (creates, writes),
                                 f"{label}: 연결·덮어쓰기·새 생성 모두 멈춘다")
                state = self.status(target["id"])
                self.assertNotEqual(state["state"], "published")
                self.assertIsNone(state["number"])
                # 복구 경로: 만들어지지 않은 unknown에 남의 표지
                other = self.new_issue(title=f"{label}의 위조 표지(복구)")
                preview = self.preview_ok(other["id"], "제목", "요약")
                self.github.fault("POST", rf"/repos/{REPO_NAME}/issues", "timeout_before")
                self.publish(other["id"], "제목", "요약", preview["preview_hash"])
                self.assertEqual(self.status(other["id"])["state"], "unknown")
                forged = self.github.seed(REPO_NAME, "남이 쓴 글", f"요약\n\n<!-- maemaemoa:{space}:{other['id']} -->", author=author)
                writes = len(self.github.writes())
                self.assert_safe_error(self.refresh(other["id"]), 409, f"{label}: 복구")
                state = self.status(other["id"])
                self.assertNotEqual(state["number"], forged, f"{label}: 남의 이슈에 연결했습니다")
                self.assertNotEqual(state["state"], "published")
                self.assertEqual(len(self.github.writes()), writes)


class AppSelfCheckTests(AppCase):
    def test_first_create_author_check_is_logged_without_ids(self):
        """프로세스에서 처음 성공한 생성 응답의 작성자가 봇 id와 같은지 참/거짓만 고정 문장으로 서버 기록에 남긴다(F17-A5).
        원장 K2: 일치·불일치 모두 실제 서버 기록에 나가야 한다. 앱에 기록 설정이 없으므로 루트 WARNING(기본 설정)으로 모은다:
        INFO로 남기면 서버 기록에 나가지 않아 여기서도 모이지 않는다."""
        records = self.collect_logs(level=logging.WARNING)

        def lines(start):
            return {re.sub(r"\d+", "0", line) for line in records[start:]}

        first = self.new_issue(title="자기 확인 일치")
        mark = len(records)
        self.publish_ok(first["id"], "제목", "요약")
        matched = lines(mark)
        second = self.new_issue(title="같은 프로세스의 두 번째")
        mark = len(records)
        self.publish_ok(second["id"], "제목", "요약")
        later = lines(mark)
        self.github.create_author = dict(FOREIGN_USER, type="Bot", login="not-our-bot[bot]")
        self.restart()                                     # 새 프로세스: 처음 성공한 생성의 작성자가 봇이 아님
        third = self.new_issue(title="자기 확인 불일치")
        mark = len(records)
        _, state = self.publish_ok(third["id"], "제목", "요약")
        mismatched = lines(mark)
        number = max(n for (r, n) in self.github.issues if r == REPO_NAME)
        self.assertEqual((state["state"], state["number"]), ("published", number), "불일치여도 번호는 저장된다")
        only_match, only_mismatch = matched - mismatched, mismatched - matched
        self.assertTrue(only_match, "일치일 때의 고정 문장이 서버 기록(WARNING 이상, 기본 기록 설정)에 없습니다")
        self.assertTrue(only_mismatch, "불일치일 때의 고정 문장이 서버 기록(WARNING 이상, 기본 기록 설정)에 없습니다")
        self.assertFalse(only_match & later, "자기 확인은 프로세스에서 처음 성공한 생성 한 번만")
        for value in self.secret_values() + [str(FOREIGN_USER["id"])]:
            self.assertFalse([line for line in records if value in line], "서버 기록에 id·토큰·키 정보")


# ---------------------------------------------------------------------------
# 9. 응답 유실 · 10. 도중의 401 · 17. 재시작
# ---------------------------------------------------------------------------


class AppLossTests(AppCase):
    def steps(self):
        return [("GET /app", "GET", r"/app"), ("설치 조회", "GET", INSTALLATION_PATH), ("발급", "POST", ACCESS_PATH),
                ("봇 조회", "GET", re.escape(f"/users/{self.github.bot['login']}"))]

    def test_lost_create_response_is_unknown_and_not_posted_again(self):
        issue = self.new_issue(title="생성 응답 유실")
        self.lose_create(issue["id"])
        lost = self.status(issue["id"])
        self.assertIn(lost["error_code"], ("timeout", "unknown"))
        self.assert_safe_error(self.publish(issue["id"], "제목", "요약", self.preview_ok(issue["id"], "제목", "요약")["preview_hash"]),
                               409, "미확인 상태에서 다시 등록")
        self.assertEqual(len(self.github.creates()), 1, "같은 생성을 다시 POST하지 않는다")

    def test_bundle_step_failures_never_touch_the_link(self):
        """GET /app·설치 조회·발급·봇 조회의 시간 초과·5xx: 이슈를 보낸 적이 없으므로 링크는 그대로, unknown이 아니다."""
        for label, method, path in self.steps():
            for action, expected in (("timeout_after", 504), ("status_after", 502)):
                with self.subTest(f"{label} {action}"):
                    self.github.reset()
                    self.restart()                          # 빈 묶음 캐시
                    self.github.fault(method, path, action, times=99, code=500)
                    issue = self.new_issue(title=f"묶음 실패 {label} {action}")
                    before = self.status(issue["id"])
                    self.attempt_publish(issue["id"], expected, f"{label} {action}")
                    self.assertEqual(self.status(issue["id"]), before, "묶음 얻기 실패는 링크를 바꾸지 않는다(unknown 아님)")
                    self.assertEqual(self.github.creates(), [], "이슈를 보내지 않았다")
                    self.assertEqual(self.integration()["reason"], "unreachable", "9.4: 연결·시간 초과·5xx의 연동 상태")

    def test_bundle_failure_keeps_a_known_link(self):
        issue = self.new_issue(title="연결 뒤 묶음 실패")
        _, linked = self.publish_ok(issue["id"], "제목", "요약")
        self.patch_issue_ok(issue["id"], {"status": "done"})
        self.restart()
        self.github.fault("POST", ACCESS_PATH, "timeout_after", times=99)
        before, writes = self.status(issue["id"]), len(self.github.writes())
        self.assert_safe_error(self.sync(issue["id"]), 504, "발급 시간 초과 중 상태 반영")
        self.assertEqual(self.status(issue["id"]), before, "링크 상태를 바꾸지 않는다")
        self.assertEqual(len(self.github.writes()), writes)
        self.assertEqual(self.github.remote(linked["number"])["state"], "open")


class AppRevokedTokenTests(AppCase):
    def test_create_401_is_failed_and_the_next_try_gets_a_new_token(self):
        first = self.new_issue(title="먼저 등록")
        self.publish_ok(first["id"], "제목", "요약")
        self.assertEqual(len(self.github.issued), 1)
        issue = self.new_issue(title="생성 POST 401")
        preview = self.preview_ok(issue["id"], "제목", "요약")
        self.github.revoke_on = ("POST", rf"/repos/{REPO_NAME}/issues")      # 캐시한 토큰이 GitHub에서 폐기됨
        response = self.publish(issue["id"], "제목", "요약", preview["preview_hash"])
        self.assert_safe_error(response, (502, 503), "생성 POST 401")
        state = self.status(issue["id"])
        self.assertEqual((state["state"], state["number"], state["error_code"]), ("failed", None, "authentication"),
                         "401은 처리되지 않은 요청이라 failed(unknown 아님)")
        retry = self.publish(issue["id"], "제목", "요약", self.preview_ok(issue["id"], "제목", "요약")["preview_hash"])
        self.assertEqual(retry.status_code, OK, retry.text[:300])
        self.assertEqual(len(self.github.issued), 2, "401 뒤 묶음을 버리고 다음 시도에서 새로 발급한다")
        self.assertEqual(bearer(self.github.creates()[-1]["headers"]), self.github.issued[-1]["token"])
        mine = [i for (r, _), i in self.github.issues.items() if r == REPO_NAME and f":{issue['id']} -->" in i["body"]]
        self.assertEqual(len(mine), 1, "원격에는 하나만")


class AppRestartTests(AppCase):
    def test_restart_turns_sending_into_unknown_and_issues_again(self):
        issue = self.new_issue(title="재시작")
        hashed = self.preview_ok(issue["id"], "제목", "요약")["preview_hash"]
        issued = len(self.github.issued)
        entered, release = self.github.hold("POST", rf"/repos/{REPO_NAME}/issues")
        worker = threading.Thread(target=lambda: self.publish(issue["id"], "제목", "요약", hashed, client=self.fresh()), daemon=True)
        worker.start()
        try:
            self.assertTrue(entered.wait(20))
            second = self.start_server(self.data_dir, **self.app_options())
            client = TestClient(second.address, raise_server_exceptions=False)
            client.cookies.set("moa_session", self.session_token)
            self.assertEqual(client.get(f"/api/issues/{issue['id']}/github").json()["state"], "unknown",
                             "재시작 때 끝나지 않은 sending은 unknown")
            ready = client.get("/api/integrations/github")
            self.assertEqual(ready.json()["reason"], "ready", ready.text[:300])
            self.assertEqual(len(self.github.issued), issued + 1, "새 프로세스는 메모리 캐시가 없어 새로 발급한다")
        finally:
            release.set()
            worker.join(30)
        self.assertEqual(len(self.github.creates()), 1)


# ---------------------------------------------------------------------------
# 11. 설정·키 오류 (R1·R3·R7)
# ---------------------------------------------------------------------------


class AppSettingErrorTests(AppCase):
    def setUp(self):
        super().setUp()
        self.records = self.collect_logs()
        self.linked_issue = self.new_issue(title="설정 오류 전 등록")
        _, self.linked = self.publish_ok(self.linked_issue["id"], "제목", "요약")
        self.patch_issue_ok(self.linked_issue["id"], {"status": "done"})
        self.credential_value = self.token

    def write_key(self, folder, data):
        folder = Path(folder)
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / f"k-{secrets.token_hex(4)}.pem"
        path.write_bytes(data)
        self.extra_paths.append(path)
        return path

    def check(self, label, env, kind, patches=None):
        self.restart(**env)
        calls, credentials, mark, logs = len(self.github.calls), self.credential_calls, len(self.responses), len(self.records)
        with patches or contextlib.nullcontext():
            body = self.integration()
            fresh = self.new_issue(title=f"설정 오류 {label}")
            preview = self.preview(fresh["id"], "제목", "요약")
            if preview.status_code == OK:          # F17-A3
                self.assertIsNone(preview.json()["visibility"], label)
                if kind is not ANY:
                    self.assertEqual(preview.json()["author_kind"], kind, f"{label}: 미리보기 author_kind")
                response = self.publish(fresh["id"], "제목", "요약", preview.json()["preview_hash"])
            else:
                response = preview
            self.assert_safe_error(response, 503, f"{label}: 등록")
            self.assert_safe_error(self.sync(self.linked_issue["id"]), 503, f"{label}: 상태 반영")
        self.assertEqual((body["available"], body["reason"]), (False, "authentication"), label)
        if kind is not ANY:
            self.assertEqual(body["author_kind"], kind, f"{label}: author_kind")
        self.assertEqual(self.github.calls[calls:], [], f"{label}: 외부 요청 0")
        self.assertEqual(self.credential_calls, credentials, f"{label}: github_credentials를 불렀습니다")
        linked = self.status(self.linked_issue["id"])
        self.assertEqual((linked["state"], linked["number"]), ("published", self.linked["number"]), "기존 링크 그대로")
        self.assertEqual(self.status(fresh["id"])["state"], "unpublished")
        words = EXCEPTION_WORDS + tuple(self.secret_values())
        for response in self.responses[mark:]:
            self.assertNotEqual(response.status_code, 500, f"{label}: HTTP 500")
            for word in words:
                self.assertNotIn(word, response.text, f"{label}: 응답에 경로·예외 문구")
        for line in self.records[logs:]:
            for word in words:
                self.assertNotIn(word, line, f"{label}: 서버 기록에 경로·예외 문구")

    def test_incomplete_or_mixed_settings(self):
        cid, key = self.client_id, str(self.key_path)
        cases = [
            ("앱 Client ID만", {CID: cid, KEYFILE: None}),
            ("앱 키 파일만", {CID: None, KEYFILE: key}),
            ("앱 + 토큰", {CID: cid, KEYFILE: key, TOKEN: self.token}),
            ("앱 + 정리하면 사라지는 토큰(줄바꿈)", {CID: cid, KEYFILE: key, TOKEN: "ghp_synthetic\nsecond-line"}),
            ("앱 + 정리하면 사라지는 토큰(비ASCII)", {CID: cid, KEYFILE: key, TOKEN: "합성토큰값"}),
            ("앱 + GCM", {CID: cid, KEYFILE: key, GCM: "1"}),
        ]
        for label, env in cases:
            with self.subTest(label):
                self.check(label, self.app_env(**{CID: None, KEYFILE: None, **env}), None)

    def test_key_file_problems(self):
        good = pem(keys()["good"])
        junction_target = self.data_dir / "keys"
        inside_data = self.write_key(junction_target, good)
        link = SESSION_TMP / f"j-{secrets.token_hex(4)}"
        link_dir(link, junction_target)
        self.addCleanup(unlink_dir, link)
        checkout = REPO_ROOT / f".f17-key-{secrets.token_hex(4)}"      # 시험 동안만 있는 저장소 체크아웃 안 폴더
        self.addCleanup(shutil.rmtree, checkout, True)
        cases = [
            ("키 파일 없음", self.key_dir / "missing.pem", "app"),
            ("폴더", self.key_dir, "app"),
            ("빈 파일", self.write_key(self.key_dir, b""), "app"),
            ("16 KiB 초과", self.write_key(self.key_dir, good + b"\n" * (16385 - len(good))), "app"),
            ("PEM 아님", self.write_key(self.key_dir, b"not a private key\n" * 8), "app"),
            ("RSA 1024", self.write_key(self.key_dir, pem(keys()["small"])), "app"),
            ("암호 걸린 PEM", self.write_key(self.key_dir, pem(keys()["good"], password=b"synthetic-pass")), "app"),
            ("RSA 아님(EC)", self.write_key(self.key_dir, pem(keys()["ec"])), "app"),
            ("데이터 폴더 안", inside_data, "app"),
            ("저장소 체크아웃 안", self.write_key(checkout, good), "app"),
            ("데이터 폴더를 가리키는 연결", link / inside_data.name, "app"),
            ("상대 경로", Path(self.key_path.name), ANY),
        ]
        if os.name == "posix":       # Windows는 코드가 ACL을 보지 않는다(설계 7.2). POSIX만 g·o 비트를 본다
            for label, mode in (("g 비트", 0o640), ("o 비트", 0o604)):
                path = self.write_key(self.key_dir, good)
                os.chmod(path, mode)
                cases.append((label, path, "app"))
        for label, path, kind in cases:
            with self.subTest(label):
                self.extra_paths.append(path)
                self.check(label, self.app_env(**{KEYFILE: str(path)}), kind)

    def test_missing_signing_tool(self):
        blocked = {name: None for name in list(sys.modules) if name == "cryptography" or name.startswith("cryptography.")}
        blocked["cryptography"] = None
        self.check("서명 도구 없음", self.app_env(), "app", patches=mock.patch.dict(sys.modules, blocked))

    def test_accepted_key_forms(self):
        """받는 것: 암호 없는 RSA 2048 이상 PKCS#1·PKCS#8, 16 KiB 이하(경계 16384바이트 포함)."""
        good = pem(keys()["good"])
        for label, data in (("PKCS#1", pem(keys()["good"], form="pkcs1")), ("PKCS#8", good),
                            ("정확히 16 KiB", good + b"\n" * (16384 - len(good)))):
            with self.subTest(label):
                path = self.write_key(self.key_dir, data)
                self.restart(**self.app_env(**{KEYFILE: str(path)}))
                body = self.integration()
                self.assertEqual((body["available"], body["reason"], body["author_kind"]), (True, "ready", "app"), label)


# ---------------------------------------------------------------------------
# 12. 실패 뒤 쉬기(R4) · 13. 발급 실패 분류(9.4)
# ---------------------------------------------------------------------------


class AppCooldownTests(AppCase):
    def test_issuance_refusals_pause_issuing_for_60_seconds(self):
        date = lambda: {"date": self.timeline.date()}      # noqa: E731
        cases = [
            ("발급 401", lambda g: g.fault("POST", ACCESS_PATH, "status", times=99, code=401, body={"message": "fake"},
                                         headers=date()), "authentication"),
            ("설치 조회 404", lambda g: g.installations.clear(), "permission"),
            ("발급 403", lambda g: g.fault("POST", ACCESS_PATH, "status", times=99, code=403, body={"message": "fake suspended"},
                                         headers=date()), "permission"),
            ("발급 422", lambda g: g.fault("POST", ACCESS_PATH, "status", times=99, code=422, body={"message": "fake"},
                                         headers=date()), "permission"),
        ]
        for label, arrange, reason in cases:
            with self.subTest(label):
                self.github.reset()
                self.restart()
                arrange(self.github)
                self.assertEqual(self.integration()["reason"], reason, label)
                mark = len(self.github.calls)
                for step in (0, 30, 29):                       # +0초, +30초, +59초
                    self.timeline.advance(step)
                    body = self.integration()
                    self.assertEqual(body["reason"], reason, f"{label}: 쉬는 동안 직전과 같은 reason")
                issue = self.new_issue(title=f"쉬는 동안 등록 {label}")
                self.attempt_publish(issue["id"], 502, f"{label}: 쉬는 동안 등록")
                self.assertEqual(self.github.calls[mark:], [], f"{label}: 60초 안에는 외부 요청 0")
                self.timeline.advance(2)                       # +61초
                self.integration()
                self.assertTrue(self.github.calls[mark:], f"{label}: 60초 뒤에는 다시 시도한다")


class AppAfterTokenCooldownTests(AppCase):
    """계약 F17 749행(a1f2f2d, 원장 코드 검토 C1): 토큰을 받은 뒤의 실패(응답 permissions·repositories 불일치, 봇 조회 실패·
    응답 이상) 뒤에도 60초는 발급하지 않는다. 계약 문장이 '발급하지 않는다'이므로 발급 POST 수만 본다(다른 요청 수는 보지 않는다)."""

    def cases(self):
        g = self.github
        bot = re.escape(f"/users/{g.bot['login']}")
        other = {"id": 501, "name": "other-sandbox", "full_name": OTHER_REPO}

        def response(field, value):
            return lambda: setattr(g, "token_override", lambda p: {**p, field: value})

        return [
            # (이름, 준비, 연동 상태 reason — 9.4 표에 있는 것만, 없으면 None)
            ("응답 권한 부족", response("permissions", {"issues": "write"}), "permission"),
            ("응답 권한 초과", response("permissions", {"issues": "write", "metadata": "read", "contents": "read"}), "permission"),
            ("응답 저장소 다름", response("repositories", [other]), "permission"),
            ("봇 조회 404", lambda: g.fault("GET", bot, "status", times=999, code=404, body={"message": "fake"}), None),
            ("봇 조회 5xx", lambda: g.fault("GET", bot, "status", times=999, code=500, body={"message": "fake"}), "unreachable"),
            ("봇 조회 시간 초과", lambda: g.fault("GET", bot, "timeout_before", times=999), "unreachable"),
            ("봇 login 다름", lambda: setattr(g, "bot_override", lambda p: {**p, "login": "someone-else[bot]"}), "unreachable"),
            ("봇 type 다름", lambda: setattr(g, "bot_override", lambda p: {**p, "type": "User"}), "unreachable"),
        ]

    def test_failures_after_the_token_pause_issuing_for_60_seconds(self):
        """예: 권한 불일치 뒤 60초 안에 연동 상태를 여러 번 조회하고 등록해도 발급은 1회, 61초 뒤에는 다시 발급한다."""
        for label, arrange, reason in self.cases():
            with self.subTest(label):
                self.github.reset()
                self.restart()                                     # 빈 묶음 캐시·쉬기 없음
                arrange()
                mark = len(self.github.calls)                      # 가짜의 호출 기록은 경우를 넘어 쌓이므로 이 경우부터 센다
                first = self.integration()
                self.assertFalse(first["available"], label)
                if reason:
                    self.assertEqual(first["reason"], reason, label)
                issuing = len(self.github.app_calls("POST", ACCESS_PATH, since=mark))
                self.assertEqual(issuing, 1, f"시험 전제: {label}은 토큰을 받은 뒤의 실패")
                for step in (0, 30, 29):                           # +0초, +30초, +59초
                    self.timeline.advance(step)
                    body = self.integration()
                    self.assertEqual((body["available"], body["reason"]), (False, first["reason"]), f"{label}: 쉬는 동안 같은 reason")
                issue = self.new_issue(title=f"받은 뒤 실패 쉬는 동안 {label}")
                before = self.status(issue["id"])
                self.attempt_publish(issue["id"], (502, 503, 504), f"{label}: 쉬는 동안 등록")
                self.assertEqual(self.status(issue["id"]), before, f"{label}: 링크를 바꾸지 않는다")
                self.assertEqual(self.github.creates(), [], f"{label}: 이슈를 보내지 않는다")
                self.assertEqual(len(self.github.app_calls("POST", ACCESS_PATH, since=mark)), issuing, f"{label}: 60초 안에 다시 발급했습니다")
                self.timeline.advance(2)                           # +61초
                self.integration()
                self.assertGreater(len(self.github.app_calls("POST", ACCESS_PATH, since=mark)), issuing, f"{label}: 61초 뒤에는 다시 발급한다")


class AppIssuanceErrorTests(AppCase):
    def cases(self):
        g = self.github
        date = {"date": self.timeline.date()}

        def permissions(value):
            return lambda: setattr(g, "token_override", lambda p: {**p, "permissions": value})

        def repositories(value):
            return lambda: setattr(g, "token_override", lambda p: {**p, "repositories": value})

        def fault(method, path, code, headers=None, message="fake"):
            return lambda: g.fault(method, path, "status", times=99, code=code, body={"message": message},
                                   headers={**date, **(headers or {})})

        def other_key():
            self.key_path.write_bytes(pem(keys()["other"]))

        other = {"id": 501, "name": "other-sandbox", "full_name": OTHER_REPO}
        mine = {"id": 500, "name": REPO_SHORT, "full_name": REPO_NAME}
        return [
            # (이름, 준비, 등록 HTTP, 연동 reason) — 설계 9.4 표
            ("JWT 거절(다른 키로 서명)", other_key, 502, "authentication"),
            ("JWT 거절(Client ID 다름)", lambda: setattr(g, "client_id", "Iv23-another-app"), 502, "authentication"),
            ("JWT 거절(GET /app 401)", fault("GET", r"/app", 401), 502, "authentication"),
            ("앱 미설치(설치 조회 404)", lambda: g.installations.clear(), 502, "permission"),
            ("설치 일시 중지(발급 403)", fault("POST", ACCESS_PATH, 403, message="This installation has been suspended"), 502, "permission"),
            ("발급 422", fault("POST", ACCESS_PATH, 422), 502, "permission"),
            ("권한 부족", permissions({"issues": "write"}), 502, "permission"),
            ("권한 초과", permissions({"issues": "write", "metadata": "read", "contents": "read"}), 502, "permission"),
            ("이슈 읽기만", permissions({"issues": "read", "metadata": "read"}), 502, "permission"),
            ("다른 저장소", repositories([other]), 502, "permission"),
            ("저장소 둘", repositories([mine, other]), 502, "permission"),
            ("저장소 없음", repositories([]), 502, "permission"),
            ("한도 403(x-ratelimit-remaining 0)", fault("POST", ACCESS_PATH, 403, {"x-ratelimit-remaining": "0",
                                                                                  "x-ratelimit-reset": str(START + 3600)}),
             502, "rate_limit"),
            ("한도 429", fault("POST", ACCESS_PATH, 429, {"retry-after": "60"}), 502, "rate_limit"),
            ("발급 5xx", fault("POST", ACCESS_PATH, 500), 502, "unreachable"),
            ("설치 조회 301", lambda: g.fault("GET", INSTALLATION_PATH, "redirect", times=99, code=301,
                                          location=f"{API}/repositories/424242/installation"), 502, "unreachable"),
            ("slug 없음", lambda: setattr(g, "app_override", lambda p: {k: v for k, v in p.items() if k != "slug"}), 502, "unreachable"),
            ("봇 login 다름", lambda: setattr(g, "bot_override", lambda p: {**p, "login": "someone-else[bot]"}), 502, "unreachable"),
            ("봇 type 다름", lambda: setattr(g, "bot_override", lambda p: {**p, "type": "User"}), 502, "unreachable"),
            ("봇 id 정수 아님", lambda: setattr(g, "bot_override", lambda p: {**p, "id": str(p["id"])}), 502, "unreachable"),
            ("연결 거부", lambda: g.fault("GET", r"/app", "refused", times=99), 503, "unreachable"),
            ("시간 초과", lambda: g.fault("GET", r"/app", "timeout_before", times=99), 504, "unreachable"),
        ]

    def test_issuance_failures_follow_the_table(self):
        """설계 9.4: 모두 이슈를 보내기 전이다. 링크 상태를 바꾸지 않고 unknown도 아니다."""
        good = pem(keys()["good"])
        for label, arrange, http, reason in self.cases():
            with self.subTest(label):
                self.github.reset()
                self.github.client_id = self.client_id
                self.key_path.write_bytes(good)
                self.restart()
                arrange()
                body = self.integration()
                self.assertEqual((body["available"], body["reason"]), (False, reason), label)
                self.assertEqual(body["author_kind"], "app", f"{label}: 원격 실패와 무관하게 app")
                issue = self.new_issue(title=f"발급 실패 {label}")
                before = self.status(issue["id"])
                self.attempt_publish(issue["id"], http, label)
                self.assertEqual(self.status(issue["id"]), before, f"{label}: 링크를 바꾸지 않는다")
                self.assertEqual(self.github.creates(), [], f"{label}: 이슈를 보내지 않는다")


# ---------------------------------------------------------------------------
# 14. 방식 전환 · 15. author_kind
# ---------------------------------------------------------------------------


class AppSwitchTests(AppCase):
    def test_numbered_user_token_link_syncs_in_app_mode(self):
        self.restart(**self.user_env())
        issue = self.new_issue(title="개인 토큰 때 등록")
        _, linked = self.publish_ok(issue["id"], "제목", "요약")
        self.assertEqual(self.github.remote(linked["number"])["user"]["id"], self.github.user["id"], "시험 전제: 개인 계정이 쓴 이슈")
        self.restart(**self.app_env())
        self.patch_issue_ok(issue["id"], {"status": "done"})
        before = len(self.github.calls)
        response = self.sync(issue["id"])
        self.assertEqual(response.status_code, OK, response.text[:300])
        remote = self.github.remote(linked["number"])
        self.assertEqual((remote["state"], remote["state_reason"]), ("closed", "completed"), "같은 번호로 PATCH")
        patched = [c for c in self.github.writes() if c["path"] == f"/repos/{REPO_NAME}/issues/{linked['number']}"]
        self.assertTrue(patched)
        self.assert_auth_split(before)
        self.assertEqual(len(self.github.creates()), 1)

    def test_unnumbered_user_token_unknown_is_409_in_app_mode(self):
        self.restart(**self.user_env())
        issue = self.new_issue(title="개인 토큰 때 미확인")
        lost = self.lose_create(issue["id"])
        self.restart(**self.app_env())
        creates, writes = len(self.github.creates()), len(self.github.writes())
        self.assert_safe_error(self.refresh(issue["id"]), 409, "개인 계정이 쓴 표지는 앱 방식에서 다른 작성자")
        state = self.status(issue["id"])
        self.assertNotEqual(state["number"], lost)
        self.assertNotEqual(state["state"], "published")
        self.assertEqual((len(self.github.creates()), len(self.github.writes())), (creates, writes), "자동으로 다시 만들지 않는다")


class AuthorKindTests(AppCase):
    def test_author_kind_follows_the_setting_only(self):
        """계약 F17: 설정으로 정해진 방식만 보고 정한다(앱 app, 토큰·GCM user, 그 밖 null). 원격 실패와 무관하다."""
        self.github.fault("GET", r"/app", "status", times=999, code=500)
        self.github.fault("GET", rf"/repos/{REPO_NAME}", "status", times=999, code=500)
        self.credential_value = self.token
        cases = [
            ("앱", self.app_env(), "app"),
            ("사용자 토큰", self.user_env(), "user"),
            ("GCM", self.user_env(**{TOKEN: None, GCM: "1"}), "user"),
            ("자격 증명 없음", self.user_env(**{TOKEN: None}), None),
            ("앱 + 토큰 충돌", self.app_env(**{TOKEN: self.token}), None),
            ("연동 꺼짐", self.app_env(MOA_GITHUB_ENABLED="0"), None),
        ]
        for label, env, kind in cases:
            with self.subTest(label):
                self.restart(**env)
                body = self.integration()
                self.assertEqual(body["author_kind"], kind, label)
                self.assertFalse(body["available"], f"시험 전제: 원격이 실패하는 상태 {label}")
                issue = self.new_issue(title=f"게시자 {label}")
                preview = self.preview(issue["id"], "제목", "요약")
                if preview.status_code == OK:
                    self.assertEqual(preview.json()["author_kind"], kind, f"{label}: 미리보기")


# ---------------------------------------------------------------------------
# 16. 누출 없음
# ---------------------------------------------------------------------------


class AppLeakTests(AppCase):
    def test_key_jwt_token_and_ids_never_leave_the_process(self):
        records = self.collect_logs()
        issue = self.original_issue()
        _, linked = self.publish_ok(issue["id"], "공개 제목", "공개 요약")
        self.patch_issue_ok(issue["id"], {"status": "done"})
        self.assertEqual(self.sync(issue["id"]).status_code, OK)
        self.assertEqual(self.refresh(issue["id"]).status_code, OK)
        failing = self.new_issue(title="실패 경로")
        preview = self.preview_ok(failing["id"], "제목", "요약")
        self.github.revoke_on = ("POST", rf"/repos/{REPO_NAME}/issues")
        self.publish(failing["id"], "제목", "요약", preview["preview_hash"])
        self.integration()
        self.github.fault("POST", ACCESS_PATH, "status", times=99, code=500)
        self.integration()
        values = self.secret_values()
        self.assertGreaterEqual(len(self.github.issued), 2, "시험 전제: 설치 토큰 둘 이상")
        backup = self.client.get("/api/export/backup")
        self.assertEqual(backup.status_code, OK)
        blobs = {"백업": backup.content}
        with zipfile.ZipFile(io.BytesIO(backup.content)) as bundle:
            for name in bundle.namelist():
                blobs[f"백업 {name}"] = bundle.read(name)
        state = getattr(self.server.app.state, "_state", {})
        reprs = {f"repr app.state.{name}": repr(value) for name, value in state.items()}
        for call in self.github.writes():
            blobs[f"공개 본문 {call['method']} {call['path']}"] = call["body"]
        self.server.close()
        for path in self.data_dir.rglob("*"):
            if path.is_file():
                blobs[f"자료 {path.name}"] = path.read_bytes()
        for value in values:
            encoded = value.encode("utf-8")
            for where, blob in blobs.items():
                self.assertNotIn(encoded, blob, f"{where}에 비밀 값")
            for where, text in reprs.items():
                self.assertNotIn(value, text, f"{where}에 비밀 값")
            self.assertFalse([line for line in records if value in line], "서버 기록에 비밀 값")
            self.assertFalse([r for r in self.responses if value in r.text], "앱 응답에 비밀 값")
        self.assertFalse([line for line in records if "bearer" in line.lower() and "authorization" in line.lower()],
                         "서버 기록에 인증 머리글")
        self.assertEqual(linked["state"], "published")


if __name__ == "__main__":
    unittest.main()
