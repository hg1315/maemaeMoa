"""관리자 계정과 세션.

관리자는 여럿일 수 있고(계약 F13) 모두 같은 자료 공간을 같은 권한으로 관리한다. 첫 계정은 처음 설정(`setup`)으로,
추가 관리자는 로컬 도구 `tools/admin_user.py`로만 만든다(공개 가입·계정 추가 API는 없다). 세션과 기기는 그것을 연
관리자의 것이라, 비밀번호를 바꾸면 그 관리자의 다른 세션·기기만 끊는다."""

from __future__ import annotations

import time
import unicodedata
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

from .config import SESSION_SECONDS
from .database import Database
from .errors import ApiError
from .metadata import invalid, is_storable
from .setup_code import SetupCode
from .security import (
    LoginLimiter,
    burn_password_check,
    hash_password,
    hash_token,
    new_session_token,
    verify_password,
)

USERNAME_MIN, USERNAME_MAX = 2, 40
PASSWORD_MIN, PASSWORD_MAX = 10, 200
# 신뢰하는 로컬 운영자가 tools/admin_user.py --allow-short-password로 명시할 때만. 처음 설정·비밀번호 변경은 그대로 10자부터.
SHORT_PASSWORD_MIN = 6
_MAX_TOKEN_LENGTH = 256

LOGIN_FAILED = "사용자명 또는 비밀번호가 올바르지 않습니다."
CURRENT_PASSWORD_WRONG = "현재 비밀번호가 올바르지 않습니다."
TOO_MANY_ATTEMPTS = "로그인 시도가 너무 많습니다. 잠시 후 다시 시도해 주세요."


@dataclass(frozen=True)
class Session:
    username: str
    token_hash: str
    user_id: int


def normalize_username(value: str) -> str:
    """저장·로그인에 쓰는 사용자명 표기(NFC, 앞뒤 공백 제거). 로그인은 이 표기가 정확히 같아야 한다."""
    return unicodedata.normalize("NFC", value).strip()


def username_key(value: str) -> str:
    """관리자를 추가할 때 같은 사용자명인지 보는 키. 대소문자·전각 차이만 다른 이름은 같은 이름으로 보고 거절한다
    (로그인 화면에서 헷갈리는 두 계정을 만들지 않는다). 로그인 자체는 normalize_username이 정확히 같아야 한다."""
    return unicodedata.normalize("NFKC", normalize_username(value)).casefold()


def check_username(username: str) -> None:
    """처음 설정과 관리자 추가에 같은 규칙(정규화한 뒤 길이)."""
    if not is_storable(username):
        raise invalid("사용자명에 쓸 수 없는 문자가 들어 있습니다.")
    if not USERNAME_MIN <= len(username) <= USERNAME_MAX:
        raise invalid(f"사용자명은 {USERNAME_MIN}~{USERNAME_MAX}자로 입력해 주세요.")


def check_admin_password(password: str, allow_short: bool = False) -> None:
    """관리자 추가의 비밀번호 규칙. 기본은 처음 설정과 같은 10~200자, allow_short일 때만 6~200자."""
    if not is_storable(password):
        raise invalid("비밀번호에 쓸 수 없는 문자가 들어 있습니다.")
    low = SHORT_PASSWORD_MIN if allow_short else PASSWORD_MIN
    if not low <= len(password) <= PASSWORD_MAX:
        raise invalid(f"비밀번호는 {low}~{PASSWORD_MAX}자로 입력해 주세요.")


def _credentials(payload: Any) -> tuple[str, str]:
    if not isinstance(payload, dict):
        raise invalid("사용자명과 비밀번호를 JSON 객체로 보내 주세요.")
    username, password = payload.get("username"), payload.get("password")
    if not isinstance(username, str) or not isinstance(password, str):
        raise invalid("사용자명과 비밀번호를 모두 입력해 주세요.")
    if not is_storable(username) or not is_storable(password):
        raise invalid("사용자명이나 비밀번호에 쓸 수 없는 문자가 들어 있습니다.")
    return normalize_username(username), password


def _check_new_password(password: str) -> None:
    """처음 설정과 비밀번호 변경에 같은 규칙을 쓴다(짧은 비밀번호 예외는 여기에 없다)."""
    if not PASSWORD_MIN <= len(password) <= PASSWORD_MAX:
        raise invalid(f"비밀번호는 {PASSWORD_MIN}~{PASSWORD_MAX}자로 입력해 주세요.")


SETUP_CODE_MISSING = "이 기기에서 첫 계정을 만들려면 설정 코드가 필요합니다. 서버 로그에 찍힌 8자리 코드를 넣어 주세요."
SETUP_CODE_WRONG = "설정 코드가 맞지 않습니다. 서버 로그에 찍힌 8자리 코드를 넣어 주세요(5번 틀리면 새 코드가 찍힙니다)."


class AuthService:
    def __init__(self, database: Database, limiter: LoginLimiter, setup_code: SetupCode | None = None) -> None:
        self._database = database
        self._limiter = limiter
        self._setup_code = setup_code or SetupCode()

    def has_owner(self) -> bool:
        with self._database.read() as connection:
            return connection.execute("SELECT 1 FROM users").fetchone() is not None

    def resolve(self, token: str | None) -> Session | None:
        if not token or len(token) > _MAX_TOKEN_LENGTH:
            return None
        token_hash = hash_token(token)
        with self._database.read() as connection:
            row = connection.execute(
                "SELECT s.user_id, u.username FROM sessions s JOIN users u ON u.id = s.user_id "
                "WHERE s.token_hash = ? AND s.expires_at > ?",
                (token_hash, int(time.time())),
            ).fetchone()
        return Session(row["username"], token_hash, row["user_id"]) if row else None

    def status(self, token: str | None, same_machine: bool = True) -> dict[str, Any]:
        has_owner = self.has_owner()
        session = self.resolve(token) if has_owner else None
        return {
            "setup_required": not has_owner,
            # 계정이 없고, 이 요청의 주소에서는 설정 코드가 필요한가(화면이 코드 칸을 보인다).
            "setup_code_required": not has_owner and not same_machine,
            "authenticated": session is not None,
            "username": session.username if session else None,
        }

    def _open_session(self, connection: Any, user_id: int) -> str:
        now = int(time.time())
        token = new_session_token()
        connection.execute("DELETE FROM sessions WHERE expires_at <= ?", (now,))
        connection.execute(
            "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
            (hash_token(token), user_id, now, now + SESSION_SECONDS),
        )
        return token

    def setup(self, payload: Any, same_machine: bool = True) -> tuple[str, str]:
        """첫 계정. same_machine이 아니면(다른 기기) 서버 로그에 찍힌 설정 코드가 맞아야 한다(app/setup_code.py)."""
        username, password = _credentials(payload)
        check_username(username)
        _check_new_password(password)
        code = payload.get("setup_code")
        if code is not None and not isinstance(code, str):
            raise invalid("설정 코드는 숫자 8자리 문자열로 보내 주세요.")

        already = ApiError(409, "이미 계정이 만들어져 있습니다. 로그인해 주세요.")
        # 계정이 있으면 코드도 해시도 보지 않고 끝낸다(계정이 생긴 뒤에는 코드가 무의미하다).
        with self._database.read() as connection:
            if connection.execute("SELECT 1 FROM users").fetchone():
                raise already
        if not same_machine:
            if not code or not code.strip():
                raise ApiError(403, SETUP_CODE_MISSING)
            if not self._setup_code.check(code):
                raise ApiError(403, SETUP_CODE_WRONG)
        password_hash = hash_password(password)
        created_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        with self._database.write() as connection:
            # 동시에 온 요청은 쓰기 잠금 안에서 다시 확인한다. 첫 계정의 id를 1로 고정해 두 번째 삽입은 기본 키에서
            # 막힌다(마지막 방어선). 추가 관리자는 이 API로 만들 수 없다(tools/admin_user.py만).
            if connection.execute("SELECT 1 FROM users").fetchone():
                raise already
            connection.execute(
                "INSERT INTO users (id, username, password_hash, created_at) VALUES (1, ?, ?, ?)",
                (username, password_hash, created_at),
            )
            token = self._open_session(connection, 1)
        self._setup_code.clear()
        return username, token

    def check_credentials(self, payload: Any, ip: str) -> tuple[int, str]:
        """사용자명·비밀번호를 확인한다(로그인과 기기 연결이 함께 쓴다). (사용자 id, 사용자명).

        시도 제한은 IP별로 하나의 기록을 쓴다. 로그인과 기기 연결을 번갈아 쳐도 한도는 늘지 않는다."""
        username, password = _credentials(payload)
        wait = self._limiter.begin(ip)
        if wait is not None:
            raise ApiError(429, TOO_MANY_ATTEMPTS, {"Retry-After": str(wait)})
        outcome: bool | None = None
        try:
            with self._database.read() as connection:
                # 입력한 사용자명의 관리자만 본다. 없는 사용자명도 같은 시간이 걸리게 해시 한 번을 태운다.
                user = connection.execute(
                    "SELECT id, username, password_hash FROM users WHERE username = ?", (username,)
                ).fetchone()
            if user is not None and len(password) <= PASSWORD_MAX:
                outcome = verify_password(password, user["password_hash"])
            else:
                burn_password_check(password[:PASSWORD_MAX])
                outcome = False
        finally:
            self._limiter.finish(ip, outcome)
        if not outcome:
            raise ApiError(401, LOGIN_FAILED)
        return user["id"], user["username"]

    def login(self, payload: Any, ip: str) -> tuple[str, str]:
        user_id, username = self.check_credentials(payload, ip)
        with self._database.write() as connection:
            token = self._open_session(connection, user_id)
        return username, token

    def open_session_for(self, user_id: int) -> tuple[str, str]:
        """기기 토큰으로 받은 요청이 웹 화면용 세션을 얻는다. 세션은 그 기기를 연결한 관리자의 것이다
        (세션 규칙은 로그인과 같다)."""
        with self._database.write() as connection:
            user = connection.execute("SELECT id, username FROM users WHERE id = ?", (user_id,)).fetchone()
            if user is None:
                raise ApiError(401, "로그인이 필요합니다.")
            token = self._open_session(connection, user["id"])
        return user["username"], token

    def change_password(self, session: Session, payload: Any, ip: str) -> None:
        """이 세션의 관리자 비밀번호를 확인하고 바꾼다. 성공하면 그 관리자의 다른 세션과 기기 토큰을 끊고
        이 세션만 남긴다. 다른 관리자의 계정·세션·기기는 그대로 둔다(계약 F13).

        현재 비밀번호 확인은 로그인과 같은 시도 제한(IP별, 같은 기록)을 쓴다. 비밀번호를 맞히려는
        시도라는 점에서 로그인과 같기 때문이다.
        """
        if not isinstance(payload, dict):
            raise invalid("현재 비밀번호와 새 비밀번호를 JSON 객체로 보내 주세요.")
        current, new = payload.get("current_password"), payload.get("new_password")
        if not isinstance(current, str) or not isinstance(new, str):
            raise invalid("현재 비밀번호와 새 비밀번호를 모두 입력해 주세요.")
        if not is_storable(current) or not is_storable(new):
            raise invalid("비밀번호에 쓸 수 없는 문자가 들어 있습니다.")
        # 새 비밀번호 규칙은 현재 비밀번호 확인(시도 횟수에 들어감)보다 먼저 본다.
        _check_new_password(new)

        wait = self._limiter.begin(ip)
        if wait is not None:
            raise ApiError(429, TOO_MANY_ATTEMPTS, {"Retry-After": str(wait)})
        outcome: bool | None = None
        try:
            with self._database.read() as connection:
                user = connection.execute("SELECT id, password_hash FROM users WHERE id = ?", (session.user_id,)).fetchone()
            if user is not None and len(current) <= PASSWORD_MAX:
                outcome = verify_password(current, user["password_hash"])
            else:
                burn_password_check(current[:PASSWORD_MAX])
                outcome = False
        finally:
            self._limiter.finish(ip, outcome)
        if not outcome:
            raise ApiError(401, CURRENT_PASSWORD_WRONG)

        password_hash = hash_password(new)
        with self._database.write() as connection:
            # 확인하는 사이 다른 곳에서 비밀번호가 바뀌어 이 세션이 끊겼으면 바꾸지 않는다.
            alive = connection.execute(
                "SELECT 1 FROM sessions WHERE token_hash = ? AND user_id = ? AND expires_at > ?",
                (session.token_hash, user["id"], int(time.time())),
            ).fetchone()
            if alive is None:
                raise ApiError(401, "로그인이 필요합니다.")
            connection.execute("UPDATE users SET password_hash = ? WHERE id = ?", (password_hash, user["id"]))
            # 이 관리자의 다른 세션만 끊는다. 다른 관리자의 세션은 그대로다.
            connection.execute("DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?", (user["id"], session.token_hash))
            # 이 관리자가 연결한 기기 토큰만 폐기한다(그 앱은 다시 연결해야 한다). 다른 관리자의 기기는 그대로다.
            connection.execute("DELETE FROM devices WHERE user_id = ?", (user["id"],))

    def logout(self, session: Session) -> None:
        with self._database.write() as connection:
            connection.execute("DELETE FROM sessions WHERE token_hash = ?", (session.token_hash,))
