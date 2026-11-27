"""비밀번호 해시, 세션 토큰, 로그인 시도 제한, Origin 검사."""

from __future__ import annotations

import base64
import hashlib
import hmac
import ipaddress
import math
import secrets
import threading
import time
from collections import deque
from urllib.parse import urlsplit

from .config import SESSION_COOKIE, normalize_origin

_SCRYPT_N = 2**15
_SCRYPT_R = 8
_SCRYPT_P = 1
_SCRYPT_DKLEN = 32
_SALT_BYTES = 16

# scrypt 한 번이 약 32MB를 쓴다. RAM 2GB 장비에서 로그인 요청이 몰려도
# 동시에 두 번까지만 계산하게 막는다.
_scrypt_gate = threading.BoundedSemaphore(2)


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def _scrypt(password: str, salt: bytes, n: int, r: int, p: int, dklen: int) -> bytes:
    with _scrypt_gate:
        return hashlib.scrypt(
            password.encode("utf-8"), salt=salt, n=n, r=r, p=p, dklen=dklen, maxmem=256 * n * r
        )


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(_SALT_BYTES)
    digest = _scrypt(password, salt, _SCRYPT_N, _SCRYPT_R, _SCRYPT_P, _SCRYPT_DKLEN)
    return f"scrypt${_SCRYPT_N}${_SCRYPT_R}${_SCRYPT_P}${_b64(salt)}${_b64(digest)}"


def verify_password(password: str, encoded: str) -> bool:
    try:
        scheme, n, r, p, salt_text, digest_text = encoded.split("$")
        if scheme != "scrypt":
            return False
        salt = base64.b64decode(salt_text)
        expected = base64.b64decode(digest_text)
        candidate = _scrypt(password, salt, int(n), int(r), int(p), len(expected))
    except (ValueError, UnicodeError):
        return False
    return hmac.compare_digest(candidate, expected)


_decoy_lock = threading.Lock()
_decoy_hash: str | None = None


def burn_password_check(password: str) -> None:
    """사용자명이 틀렸을 때도 비밀번호 검증과 같은 시간을 쓰게 한다."""
    global _decoy_hash
    with _decoy_lock:
        if _decoy_hash is None:
            _decoy_hash = hash_password(secrets.token_urlsafe(16))
        decoy = _decoy_hash
    verify_password(password, decoy)


def new_session_token() -> str:
    return secrets.token_urlsafe(32)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def session_cookie(token: str, max_age: int, secure: bool) -> str:
    """세션 쿠키 헤더 값: HttpOnly, SameSite=Strict, Path=/ (로그인과 기기 세션 교환이 함께 쓴다)."""
    parts = [f"{SESSION_COOKIE}={token}", "HttpOnly", f"Max-Age={max_age}", "Path=/", "SameSite=Strict"]
    if max_age <= 0:
        parts.append("Expires=Thu, 01 Jan 1970 00:00:00 GMT")
    if secure:
        parts.append("Secure")
    return "; ".join(parts)


def limit_key(ip: str) -> str:
    """시도 제한을 셀 열쇠. IPv6는 앞 64비트(한 가입자가 보통 통째로 받는 크기)로 묶고, IPv4에 사상된 주소는 IPv4로."""
    try:
        address = ipaddress.ip_address(ip.split("%", 1)[0])
    except ValueError:
        return ip
    if isinstance(address, ipaddress.IPv6Address):
        if address.ipv4_mapped is not None:
            return str(address.ipv4_mapped)
        return str(ipaddress.ip_network(f"{address}/64", strict=False))
    return str(address)


class LoginLimiter:
    """IP별 실패 기록. 창(window) 안의 실패가 limit에 닿으면 그 뒤 시도를 막는다.

    IPv6는 /64로 묶어 센다. global_limit가 있으면 서버 전체 실패도 세어, 창 안에 그만큼 쌓이면 모든 주소의
    시도를 그 창이 지날 때까지 막는다(성공해도 풀리지 않는다). 로그인·기기 연결·비밀번호 변경이 이 기록 하나를 쓴다."""

    _MAX_TRACKED = 5000

    def __init__(self, limit: int, window: float, global_limit: int | None = None) -> None:
        self._limit = limit
        self._window = window
        self._global_limit = global_limit
        self._lock = threading.Lock()
        self._failures: dict[str, deque[float]] = {}
        self._pending: dict[str, int] = {}
        self._all: deque[float] = deque()  # 서버 전체 실패 시각
        self._pending_total = 0

    def _recent(self, ip: str, now: float) -> deque[float] | None:
        failures = self._failures.get(ip)
        if failures is None:
            return None
        while failures and failures[0] <= now - self._window:
            failures.popleft()
        if not failures:
            del self._failures[ip]
            return None
        return failures

    def begin(self, ip: str) -> int | None:
        """시도를 시작한다. 막혀 있으면 다시 시도할 수 있을 때까지 남은 초를 돌려준다."""
        now = time.time()
        key = limit_key(ip)
        with self._lock:
            if self._global_limit is not None:
                while self._all and self._all[0] <= now - self._window:
                    self._all.popleft()
                if len(self._all) + self._pending_total >= self._global_limit:
                    wait = self._all[0] + self._window - now if self._all else 1
                    return max(1, math.ceil(wait))
            failures = self._recent(key, now)
            count = len(failures) if failures else 0
            # 검증 중인 요청도 세어, 병렬로 보내 제한을 넘기는 것을 막는다.
            if count + self._pending.get(key, 0) >= self._limit:
                wait = failures[0] + self._window - now if failures else 1
                return max(1, math.ceil(wait))
            self._pending[key] = self._pending.get(key, 0) + 1
            self._pending_total += 1
            return None

    def finish(self, ip: str, success: bool | None) -> None:
        """begin으로 시작한 시도를 끝낸다. success가 None이면 실패로 세지 않는다.
        성공하면 그 주소의 기록만 지운다. 서버 전체 기록은 창이 지나야 줄어든다."""
        now = time.time()
        key = limit_key(ip)
        with self._lock:
            pending = self._pending.get(key, 0) - 1
            if pending > 0:
                self._pending[key] = pending
            else:
                self._pending.pop(key, None)
            self._pending_total = max(0, self._pending_total - 1)
            if success:
                self._failures.pop(key, None)
            elif success is False:
                self._failures.setdefault(key, deque()).append(now)
                if self._global_limit is not None:
                    self._all.append(now)
                if len(self._failures) > self._MAX_TRACKED:
                    self._shrink(now)

    def _shrink(self, now: float) -> None:
        for ip in list(self._failures):
            self._recent(ip, now)
        overflow = len(self._failures) - self._MAX_TRACKED
        if overflow > 0:
            oldest = sorted(self._failures, key=lambda ip: self._failures[ip][-1])
            for ip in oldest[:overflow]:
                del self._failures[ip]


_LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "[::1]"}


def host_allowed(host: str, allowed: frozenset[str]) -> bool:
    """MOA_ALLOWED_HOSTS(허용 Host 목록)가 있으면 요청의 Host가 그 안에 있어야 한다(DNS 재바인딩 방지).

    같은 기기의 루프백 표기(127.0.0.1·localhost·[::1], 포트 무관)는 늘 통과한다. 컨테이너 상태 점검이 그 주소로
    부르고, DNS 재바인딩은 공격자의 이름을 Host로 보내므로 이것으로 다시 열리지 않는다."""
    if not allowed:
        return True
    value = host.strip().rstrip(".").lower()
    if value in allowed:
        return True
    name = value.split("]", 1)[0] + "]" if value.startswith("[") else value.rsplit(":", 1)[0]
    return name in _LOOPBACK_HOSTS


def origin_allowed(origin: str, host: str, allowed: frozenset[str]) -> bool:
    """Origin의 host[:port]가 Host와 같거나, 전체 origin이 허용 목록에 있으면 통과."""
    if normalize_origin(origin) in allowed:
        return True
    try:
        netloc = urlsplit(origin.strip()).netloc
    except ValueError:
        return False
    host = host.strip()
    return bool(netloc) and bool(host) and netloc.lower() == host.lower()
