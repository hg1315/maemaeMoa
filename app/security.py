"""비밀번호 해시, 세션 토큰, 로그인 시도 제한, Origin 검사."""

from __future__ import annotations

import base64
import hashlib
import hmac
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


class LoginLimiter:
    """IP별 실패 기록. 창(window) 안의 실패가 limit에 닿으면 그 뒤 시도를 막는다."""

    _MAX_TRACKED = 5000

    def __init__(self, limit: int, window: float) -> None:
        self._limit = limit
        self._window = window
        self._lock = threading.Lock()
        self._failures: dict[str, deque[float]] = {}
        self._pending: dict[str, int] = {}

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
        with self._lock:
            failures = self._recent(ip, now)
            count = len(failures) if failures else 0
            # 검증 중인 요청도 세어, 병렬로 보내 제한을 넘기는 것을 막는다.
            if count + self._pending.get(ip, 0) >= self._limit:
                wait = failures[0] + self._window - now if failures else 1
                return max(1, math.ceil(wait))
            self._pending[ip] = self._pending.get(ip, 0) + 1
            return None

    def finish(self, ip: str, success: bool | None) -> None:
        """begin으로 시작한 시도를 끝낸다. success가 None이면 실패로 세지 않는다."""
        now = time.time()
        with self._lock:
            pending = self._pending.get(ip, 0) - 1
            if pending > 0:
                self._pending[ip] = pending
            else:
                self._pending.pop(ip, None)
            if success:
                self._failures.pop(ip, None)
            elif success is False:
                self._failures.setdefault(ip, deque()).append(now)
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
