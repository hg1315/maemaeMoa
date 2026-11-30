"""GitHub App 설치 토큰(계약 F17): 사람의 GitHub 로그인 없이 앱 개인 키로 1시간짜리 설치 토큰을 받아 F16 등록에 쓴다.

자격 증명 방식(create_app 때 한 번 정한다, `choose`)
- 앱: MOA_GITHUB_APP_CLIENT_ID + MOA_GITHUB_APP_PRIVATE_KEY_FILE. 둘 중 하나만 있거나, 앱 설정과 다른 방식 설정
  (MOA_GITHUB_TOKEN이 정리 전 원래 값으로 비어 있지 않음, MOA_GITHUB_USE_GIT_CREDENTIALS=1)이 함께 있으면 설정 오류다
  (authentication 503, 외부 요청 0, Git 자격 증명 도구도 부르지 않는다).
- 앱 설정이 없으면 F16 그대로(환경 토큰 → GCM). 실행 중 다른 방식으로 자동 전환하지 않는다.

묶음 얻기(`GitHubApp.bundle`, 호출하는 쪽이 GitHub 요청 잠금을 잡는다. 전송 권한을 잡기 전에 부른다)
- 남은 시간 10분 이상인 캐시가 있으면 그것을 쓴다. 없으면 키 파일 위치·권한 검사 → 키 읽기·RS256 서명(JWT, iat=지금-60초,
  exp=지금+5분, iss=Client ID) → [처음만] GET /app(slug) → [설치 id 캐시가 없을 때] GET /repos/{owner}/{repo}/installation
  → POST /app/installations/{id}/access_tokens(이름 부분만, issues:write·metadata:read) → 응답의 권한·저장소 확인
  → [처음만] GET /users/{slug}%5Bbot%5D(설치 토큰)로 봇 id.
- JWT는 앱 경로에만, 설치 토큰은 저장소·사용자 경로에만 보낸다. 출처 고정·redirect 불허는 F16 전송 그대로다.
- 이 단계의 실패는 이슈를 보내기 전이므로 링크를 바꾸지 않고 unknown이 되지 않는다.

비밀: 키 내용·지문, JWT, 설치 토큰, 설치 id, 봇 id, 키 파일 경로는 응답·DB·백업·로그·예외 문구·repr에 넣지 않는다.
키 읽기·서명 예외는 모두 authentication으로 바꾸고 원래 예외를 잇지 않는다.
"""

from __future__ import annotations

import base64
import json
import logging
import os
import re
import stat
from collections.abc import Callable, Mapping
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Any

from . import config
from .github import Credential, GitHubError, _clean_token

logger = logging.getLogger("moa")

CLIENT_ID_PATTERN = re.compile(r"[A-Za-z0-9._-]{1,64}")
SLUG_PATTERN = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,99}")
MAX_KEY_BYTES = 16 * 1024
MIN_KEY_BITS = 2048
JWT_BACKDATE_SECONDS = 60
JWT_LIFETIME_SECONDS = 5 * 60
REUSE_MIN_SECONDS = 10 * 60  # 새 흐름에 내주는 최소 남은 시간
SEND_MIN_SECONDS = 60  # 잠금을 잡은 뒤 보내는 데 필요한 최소 남은 시간
FAILURE_PAUSE_SECONDS = 60  # 401·403·404·422 실패와 토큰을 받은 뒤의 실패 뒤 발급을 쉬는 시간(R4·C1)
CLOCK_TOLERANCE_SECONDS = 30
CLOCK_WARN_SECONDS = 10 * 60
TOKEN_MAX_SECONDS = 60 * 60
PERMISSIONS = {"issues": "write", "metadata": "read"}
_PAUSED_STATUSES = frozenset({401, 403, 404, 422})

CONFLICT_MESSAGE = "GitHub 앱 설정과 토큰 설정이 함께 있습니다. 하나만 남겨 주세요."
INCOMPLETE_MESSAGE = "GitHub 앱 설정(Client ID·개인 키 파일 경로)이 빠졌거나 올바르지 않습니다. 서버 설정을 확인해 주세요."
KEY_MESSAGE = "GitHub 앱 개인 키 파일을 쓸 수 없습니다(없음·형식·권한·위치). 서버 설정을 확인해 주세요."
TOOL_MESSAGE = "이 서버 환경에는 GitHub 앱 서명 도구가 없습니다. 서버 설치를 확인해 주세요."
CLOCK_MESSAGE = "서버 시계가 GitHub와 많이 어긋나 GitHub 앱 인증에 실패했습니다. 서버 시간을 맞춰 주세요."
NOT_INSTALLED_MESSAGE = "GitHub 앱이 대상 저장소에 설치되어 있지 않거나 이슈 쓰기 권한이 없습니다."
EXPIRING_MESSAGE = "GitHub 앱 토큰의 남은 시간이 짧아 보내지 않았습니다. 다시 시도해 주세요."
AUTHOR_MATCH_MESSAGE = "GitHub 앱 첫 등록의 작성자 확인: 일치"
AUTHOR_MISMATCH_MESSAGE = "GitHub 앱 첫 등록의 작성자 확인: 불일치(표지 복구가 409로 멈출 수 있습니다)"

# call(인증 값, method, path, payload) -> (status, 소문자 headers, JSON). GitHubService._call과 같다(잠금은 호출하는 쪽).
Call = Callable[[str, str, str, Any], "tuple[int, dict[str, str], Any]"]


# ── 방식 선택 ─────────────────────────────────────────────────────────


class Choice:
    """create_app 때 정한 자격 증명 방식. kind: "app" | "user" | None, problem: 설정 오류 문장(None이면 정상).
    값(토큰·키 경로)은 repr에 내지 않는다."""

    __slots__ = ("kind", "problem", "client_id", "key_path", "token", "use_git")

    def __init__(
        self, kind: str | None, problem: str | None = None, *, client_id: str | None = None,
        key_path: str | None = None, token: str | None = None, use_git: bool = False,
    ) -> None:
        self.kind = kind
        self.problem = problem
        self.client_id = client_id
        self.key_path = key_path
        self.token = token
        self.use_git = use_git

    def __repr__(self) -> str:
        return f"Choice(kind={self.kind!r}, problem={self.problem is not None})"


def choose(environ: Mapping[str, str] | None = None) -> Choice:
    """자격 증명 방식을 정한다. 네트워크·파일을 쓰지 않는다(키 파일 검사는 발급할 때마다 한다).

    충돌·있음 판정은 정리 전 원래 값으로 한다: 비어 있지 않은 MOA_GITHUB_TOKEN은 정리하면 사라지는 값(줄바꿈·비ASCII)이어도
    충돌이다. MOA_GITHUB_USE_GIT_CREDENTIALS는 F16과 같이 "1"일 때만 켜진 것으로 본다."""
    env = os.environ if environ is None else environ

    def raw(name: str) -> str:
        value = env.get(name)
        return value if isinstance(value, str) else ""

    client_raw = raw(config.ENV_GITHUB_APP_CLIENT_ID)
    key_raw = raw(config.ENV_GITHUB_APP_PRIVATE_KEY_FILE)
    token_raw = raw(config.ENV_GITHUB_TOKEN)
    use_git = raw(config.ENV_GITHUB_USE_GIT_CREDENTIALS).strip() == "1"
    if client_raw or key_raw:
        if token_raw or use_git:
            return Choice(None, CONFLICT_MESSAGE)
        client_id, key_path = client_raw.strip(), key_raw.strip()
        if not CLIENT_ID_PATTERN.fullmatch(client_id) or not _absolute(key_path):
            return Choice(None, INCOMPLETE_MESSAGE)
        return Choice("app", client_id=client_id, key_path=key_path)
    token = _clean_token(token_raw)
    if token is not None:
        return Choice("user", token=token)
    if use_git:
        return Choice("user", use_git=True)
    return Choice(None)  # 자격 증명 없음(F16: authentication)


def _absolute(raw: str) -> bool:
    if not raw or "\x00" in raw:
        return False
    try:
        return Path(raw).is_absolute()
    except (TypeError, ValueError):
        return False


# ── 키 파일 ─────────────────────────────────────────────────────────


class KeyRejected(Exception):
    """키 파일을 쓸 수 없다. 이유·경로는 담지 않는다."""

    def __init__(self) -> None:
        super().__init__("키 파일을 쓸 수 없습니다.")


def _inside(path: Path, root: Path) -> bool:
    """path가 root 자신이거나 그 안인가(Windows는 대소문자 무시)."""
    child, parent = os.path.normcase(str(path)), os.path.normcase(str(root))
    if child == parent:
        return True
    return child.startswith(parent.rstrip("\\/") + os.sep)


def check_key_path(raw: str, data_dir: str | os.PathLike[str] | None) -> Path:
    """설정 경로를 검사하고 풀린 경로를 돌려준다. 어긋나면 KeyRejected(이유·경로 없음).

    절대 경로 → resolve(strict=True)(심볼릭 링크·junction을 푼다) → 일반 파일, 16 KiB 이하, 비어 있지 않음,
    저장소 체크아웃(BASE_DIR)과 데이터 폴더 밖. POSIX는 소유자가 실행 UID이고 g·o 비트가 없어야 한다."""
    rejected = False
    resolved: Path | None = None
    try:
        if not _absolute(raw):
            raise KeyRejected
        resolved = Path(raw).resolve(strict=True)
        info = resolved.stat()
        if not stat.S_ISREG(info.st_mode) or info.st_size <= 0 or info.st_size > MAX_KEY_BYTES:
            raise KeyRejected
        forbidden = [config.BASE_DIR.resolve()]
        if data_dir is not None:
            forbidden.append(Path(data_dir).expanduser().absolute().resolve())
        if any(_inside(resolved, root) for root in forbidden):
            raise KeyRejected
        if os.name == "posix":
            geteuid = getattr(os, "geteuid", None)
            if geteuid is None or info.st_uid != geteuid() or info.st_mode & 0o077:
                raise KeyRejected
    except Exception:  # 경로가 든 예외 문구는 잇지 않는다
        rejected = True
    if rejected or resolved is None:
        raise KeyRejected
    return resolved


def _read_key(raw: str, data_dir: str | os.PathLike[str] | None) -> bytes:
    """검사를 통과한 키 파일의 내용. 검사와 읽기 사이에 커져도 상한을 넘겨 읽지 않는다."""
    failed = False
    content = b""
    try:
        path = check_key_path(raw, data_dir)
        with open(path, "rb") as handle:
            content = handle.read(MAX_KEY_BYTES + 1)
        if not content or len(content) > MAX_KEY_BYTES:
            failed = True
    except Exception:
        failed = True
    if failed:
        raise GitHubError("authentication", 503, message=KEY_MESSAGE)
    return content


def local_check(data_dir: str | os.PathLike[str] | None, environ: Mapping[str, str] | None = None) -> dict[str, bool]:
    """기동 전 F17 로컬 확인(설계 11.1 N5). 서버와 같은 함수로 방식과 키 경로·권한만 본다. 네트워크·키 내용은 쓰지 않는다.
    값은 돌려주지 않고 참/거짓만 돌려준다."""
    choice = choose(environ)
    app_mode = choice.kind == "app" and choice.problem is None
    key_ok = False
    if app_mode and choice.key_path is not None:
        try:
            check_key_path(choice.key_path, data_dir)
            key_ok = True
        except KeyRejected:
            key_ok = False
    return {"app_mode": app_mode, "key_ok": key_ok}


# ── 서명과 JWT ───────────────────────────────────────────────────────


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _signer(key_bytes: bytes) -> Callable[[bytes], bytes]:
    """RS256 서명 함수. cryptography는 여기서만 가져온다(없는 환경에서도 앱 전체와 사용자 토큰 방식은 동작한다)."""
    missing = False
    try:
        import cryptography  # noqa: F401  (최상위가 막혀 있으면 하위 모듈이 이미 있어도 여기서 멈춘다)
        from cryptography.hazmat.primitives import hashes, serialization
        from cryptography.hazmat.primitives.asymmetric import padding, rsa
    except Exception:  # ImportError 등. 원래 문구는 쓰지 않는다
        missing = True
    if missing:
        raise GitHubError("authentication", 503, message=TOOL_MESSAGE)
    failed = False
    key: Any = None
    try:
        key = serialization.load_pem_private_key(key_bytes, password=None)
        if not isinstance(key, rsa.RSAPrivateKey) or key.key_size < MIN_KEY_BITS:
            failed = True
    except Exception:  # 형식 오류·암호 걸린 키·지원하지 않는 알고리즘. 원래 문구는 쓰지 않는다
        failed = True
    if failed:
        raise GitHubError("authentication", 503, message=KEY_MESSAGE)

    def sign(message: bytes) -> bytes:
        return key.sign(message, padding.PKCS1v15(), hashes.SHA256())

    return sign


def make_jwt(sign: Callable[[bytes], bytes], client_id: str, now: float) -> str:
    """RS256 JWT(설계 3절). iat = 지금 - 60초, exp = 지금 + 5분, iss = Client ID."""
    issued = int(now)
    header = {"alg": "RS256", "typ": "JWT"}
    payload = {"iat": issued - JWT_BACKDATE_SECONDS, "exp": issued + JWT_LIFETIME_SECONDS, "iss": client_id}
    signing_input = ".".join(
        _b64url(json.dumps(part, separators=(",", ":")).encode("utf-8")) for part in (header, payload)
    )
    failed = False
    signature = b""
    try:
        signature = sign(signing_input.encode("ascii"))
    except Exception:
        failed = True
    if failed:
        raise GitHubError("authentication", 503, message=KEY_MESSAGE)
    return f"{signing_input}.{_b64url(signature)}"


# ── 응답 해석 ─────────────────────────────────────────────────────────


def _positive_int(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


def _epoch(text: Any) -> float | None:
    """ISO 8601(시간대 포함) → epoch 초."""
    if not isinstance(text, str) or not text:
        return None
    try:
        moment = datetime.fromisoformat(text.strip())
    except ValueError:
        return None
    if moment.tzinfo is None:
        return None
    return moment.timestamp()


def _date_header(headers: Mapping[str, str]) -> float | None:
    """응답 Date(RFC 7231) → epoch 초. 없거나 읽을 수 없으면 None."""
    value = headers.get("date", "").strip()
    if not value:
        return None
    try:
        moment = parsedate_to_datetime(value)
    except (TypeError, ValueError, IndexError):
        return None
    if moment is None:
        return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment.timestamp()


def _rejected(status: int, stage: str) -> GitHubError:
    """앱 경로(GET /app·설치 조회·발급·봇 조회)의 기대하지 않은 상태(설계 9.4). 모두 보내기 전 단계라 maybe_sent가 없다."""
    if status == 401:
        return GitHubError("authentication", 502)
    if status in (403, 404, 422):
        installed = stage in ("installation", "token")
        return GitHubError("permission", 502, message=NOT_INSTALLED_MESSAGE if installed else None)
    if status >= 300:
        # 3xx(이동)는 따라가지 않는다. 5xx와 그 밖의 4xx는 처리되지 않은 요청이다(보낸 이슈도 없다).
        return GitHubError("upstream", 502)
    return GitHubError("invalid_response", 502)


# ── 묶음 ─────────────────────────────────────────────────────────────


class GitHubApp:
    """앱 방식의 묶음(설치 토큰 + 봇 id + 유효 시각) 캐시. 모든 메서드는 GitHub 요청 잠금 안에서 불린다."""

    def __init__(
        self,
        client_id: str,
        key_path: str,
        repository: str | None,
        data_dir: Callable[[], Path | None] | None,
        wall: Callable[[], float],
        mono: Callable[[], float],
    ) -> None:
        self._client_id = client_id
        self._key_path = key_path
        self._repository = repository
        self._data_dir = data_dir
        self._wall = wall
        self._mono = mono
        self._offset = 0.0  # GitHub 시계 - 이 PC 시계(JWT 401의 Date로 한 번 보정)
        self._slug: str | None = None
        self._installation: int | None = None
        self._bot: int | None = None
        self._cached: Credential | None = None
        self._paused_until = 0.0
        self._paused: tuple[str, int, str] | None = None
        self._author_checked = False

    def __repr__(self) -> str:  # 키 경로·토큰·id를 내지 않는다
        return "GitHubApp()"

    # 공개

    def bundle(self, call: Call) -> Credential:
        cached = self._cached
        if cached is not None and cached.deadline is not None and cached.deadline - self._mono() >= REUSE_MIN_SECONDS:
            return cached
        self._cached = None
        if self._paused is not None and self._mono() < self._paused_until:
            code, status, message = self._paused
            raise GitHubError(code, status, message=message)
        self._paused = None
        unexpected = False
        try:
            credential = self._mint(call)
        except GitHubError:
            raise
        except Exception:  # 정해진 코드로만 내보낸다(원래 문구·경로를 잇지 않는다)
            unexpected = True
        if unexpected:
            raise GitHubError("authentication", 503)
        self._cached = credential
        return credential

    def forget(self, token: str) -> None:
        """설치 토큰이 401을 받았다(설치 제거·키 삭제·폐기). 그 묶음을 버린다."""
        cached = self._cached
        if cached is not None and cached.token == token:
            self._cached = None

    def remaining(self, credential: Credential) -> float:
        return float("inf") if credential.deadline is None else credential.deadline - self._mono()

    def note_author(self, matches: bool) -> None:
        """프로세스에서 처음 성공한 생성의 작성자 자기 확인(R5). 참/거짓 고정 문장만 남긴다(id 값 없음).
        앱에는 기록 설정이 없어 moa 기록기의 유효 수준이 WARNING이므로, 일치·불일치 모두 WARNING으로 남긴다
        (루트 수준을 INFO로 올리면 httpx의 요청 기록에 설치 id가 든 URL이 남으므로 올리지 않는다)."""
        if self._author_checked:
            return
        self._author_checked = True
        logger.warning(AUTHOR_MATCH_MESSAGE if matches else AUTHOR_MISMATCH_MESSAGE)

    # 발급

    def _pause(self, error: GitHubError) -> GitHubError:
        """60초 동안 발급하지 않고 같은 사유를 요청 없이 돌려준다(R4)."""
        self._paused = (error.code, error.status, error.message)
        self._paused_until = self._mono() + FAILURE_PAUSE_SECONDS
        return error

    def _pause_on(self, status: int, error: GitHubError) -> GitHubError:
        return self._pause(error) if status in _PAUSED_STATUSES else error

    def _mint(self, call: Call) -> Credential:
        if self._repository is None:
            raise GitHubError("unconfigured", 503)
        data_dir = self._data_dir() if self._data_dir is not None else None
        sign = _signer(_read_key(self._key_path, data_dir))
        jwt = make_jwt(sign, self._client_id, self._wall() + self._offset)
        corrected = False
        largest_skew = 0.0

        def app_call(method: str, path: str, payload: Any) -> tuple[int, dict[str, str], Any]:
            """JWT로 앱 경로를 부른다. 401이고 응답 Date가 30초 넘게 어긋나면 이 발급에서 한 번만 보정해 다시 만든다."""
            nonlocal jwt, corrected, largest_skew
            while True:
                status, headers, data = call(jwt, method, path, payload)
                if status != 401:
                    return status, headers, data
                github_now = _date_header(headers)
                if github_now is None:
                    raise self._pause_on(status, GitHubError("authentication", 502))
                skew = github_now - (self._wall() + self._offset)
                largest_skew = max(largest_skew, abs(skew))
                if abs(skew) > CLOCK_TOLERANCE_SECONDS and not corrected:
                    # 앱 경로(GET /app·설치 조회·발급)는 저장소를 쓰지 않으므로 다시 보내도 안전하다.
                    self._offset += skew
                    corrected = True
                    jwt = make_jwt(sign, self._client_id, self._wall() + self._offset)
                    continue
                message = CLOCK_MESSAGE if largest_skew > CLOCK_WARN_SECONDS else None
                raise self._pause_on(status, GitHubError("authentication", 502, message=message))

        if self._slug is None:
            status, _headers, data = app_call("GET", "/app", None)
            if status != 200:
                raise self._pause_on(status, _rejected(status, "app"))
            slug = data.get("slug") if isinstance(data, dict) else None
            if not isinstance(slug, str) or not SLUG_PATTERN.fullmatch(slug):
                raise GitHubError("invalid_response", 502)
            self._slug = slug
        if self._installation is None:
            status, _headers, data = app_call("GET", f"/repos/{self._repository}/installation", None)
            if status != 200:
                raise self._pause_on(status, _rejected(status, "installation"))
            installation = _positive_int(data.get("id")) if isinstance(data, dict) else None
            if installation is None:
                raise GitHubError("invalid_response", 502)
            self._installation = installation
        name = self._repository.split("/", 1)[1]
        body = {"repositories": [name], "permissions": dict(PERMISSIONS)}
        status, headers, data = app_call("POST", f"/app/installations/{self._installation}/access_tokens", body)
        received = self._mono()
        if status not in (200, 201):
            if status == 404:
                self._installation = None  # 설치가 지워졌을 수 있다. 다음에 다시 찾는다
            raise self._pause_on(status, _rejected(status, "token"))
        try:
            token, lifetime = self._accept(data, headers)
            bot = self._bot if self._bot is not None else self._bot_id(call, token)
        except GitHubError as error:
            # 토큰을 받은 뒤의 실패(권한·저장소 불일치, 봇 조회 실패·응답 이상)도 60초 쉰다(C1).
            # 쉬지 않으면 연동 상태를 열 때마다 1시간짜리 설치 토큰을 새로 만들고 버린다.
            raise self._pause(error) from None
        self._bot = bot
        return Credential(token, bot, received + lifetime)

    def _accept(self, data: Any, headers: Mapping[str, str]) -> tuple[str, float]:
        """발급 응답 확인(F2): 토큰, 유효 시간, 권한이 정확히 issues:write·metadata:read, 저장소가 대상 하나."""
        if not isinstance(data, dict):
            raise GitHubError("invalid_response", 502)
        token = _clean_token(data.get("token"))
        expires = _epoch(data.get("expires_at"))
        permissions = data.get("permissions")
        repositories = data.get("repositories")
        if token is None or expires is None or not isinstance(permissions, dict) or not isinstance(repositories, list):
            raise GitHubError("invalid_response", 502)
        if permissions != PERMISSIONS:
            raise GitHubError("permission", 502, message=NOT_INSTALLED_MESSAGE)
        names = [item.get("full_name") if isinstance(item, dict) else None for item in repositories]
        assert self._repository is not None
        if len(names) != 1 or not isinstance(names[0], str) or names[0].casefold() != self._repository.casefold():
            raise GitHubError("permission", 502, message=NOT_INSTALLED_MESSAGE)
        github_now = _date_header(headers)
        if github_now is not None:
            lifetime = expires - github_now  # GitHub 시계 기준(이 PC 시계가 틀려도 맞다)
        else:
            lifetime = expires - (self._wall() + self._offset)
        lifetime = min(lifetime, float(TOKEN_MAX_SECONDS))
        if lifetime <= 0:
            raise GitHubError("invalid_response", 502)
        return token, lifetime

    def _bot_id(self, call: Call, token: str) -> int:
        """GET /users/{slug}[bot](설치 토큰). id 정수, login == slug + "[bot]", type == "Bot"."""
        slug = self._slug
        assert slug is not None
        status, _headers, data = call(token, "GET", f"/users/{slug}%5Bbot%5D", None)
        if status != 200:
            raise _rejected(status, "bot")  # 부르는 쪽(_mint)이 60초 쉬기를 건다
        if not isinstance(data, dict):
            raise GitHubError("invalid_response", 502)
        bot = _positive_int(data.get("id"))
        if bot is None or data.get("login") != f"{slug}[bot]" or data.get("type") != "Bot":
            raise GitHubError("invalid_response", 502)
        return bot
