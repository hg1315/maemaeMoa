"""서버 옮기기(계약 F37): MOA_MOVE_TO가 켜지면 새 서버 주소를 알리고 /api/ 쓰기를 막는다.

- MOA_MOVE_TO는 `https://` + 호스트(+ 선택 포트)만 받는다. 경로·쿼리·조각·사용자 정보가 있거나 https가 아니면 끄고
  경고 한 줄을 남긴다(값은 남기지 않는다). 시작 때(앱을 만들 때) 한 번 읽는다.
- 쓰기 차단의 예외는 /api/auth/ 아래와 기기 토큰으로 웹 세션을 받는 POST /api/devices/session이다.
"""

from __future__ import annotations

import logging
import re
from typing import TYPE_CHECKING
from urllib.parse import urlsplit

from fastapi import FastAPI
from starlette.responses import JSONResponse

from .config import env_text

if TYPE_CHECKING:
    from .runtime import Runtime

logger = logging.getLogger("moa")

ENV_MOVE_TO = "MOA_MOVE_TO"
# 원클릭 전환(maemaemoa://move-server)이 들어간 앱 판.
APP_MIN = "0.20.0"
MOVED_DETAIL = "서버를 옮겼어요. 새 서버에서 이어서 기록해 주세요."
INVALID_WARNING = "MOA_MOVE_TO가 https 출처(호스트와 선택 포트)가 아니어서 서버 옮기기를 껐습니다."

_WRITE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}
_EXEMPT_PREFIX = "/api/auth/"
_EXEMPT_PATHS = {("POST", "/api/devices/session")}
_HOST = re.compile(r"[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*")


def parse_move_to(raw: str | None) -> str | None:
    """올바른 https 출처면 `https://host[:port]`(소문자, 끝 / 없음), 아니면 None."""
    if raw is None:
        return None
    value = raw.strip()
    if not value or any(ch.isspace() or ord(ch) < 0x21 or ch == "\\" for ch in value):
        return None
    try:
        parts = urlsplit(value)
        port = parts.port
    except ValueError:
        return None
    if parts.scheme.lower() != "https" or not parts.netloc:
        return None
    # 경로는 비었거나 "/" 하나만(출처 끝의 /). 쿼리·조각은 빈 "?"·"#"도 받지 않는다.
    if parts.path not in ("", "/") or "?" in value or "#" in value or "@" in parts.netloc:
        return None
    host = (parts.hostname or "").rstrip(".")
    if not host or not _HOST.fullmatch(host):
        return None
    if port is not None and not 1 <= port <= 65535:
        return None
    netloc_port = parts.netloc.rsplit(":", 1)
    if len(netloc_port) == 2 and not netloc_port[1].isdigit():
        return None
    return f"https://{host}" + (f":{port}" if port is not None else "")


def read_move_to() -> str | None:
    raw = env_text(ENV_MOVE_TO)
    if raw is None:
        return None
    origin = parse_move_to(raw)
    if origin is None:
        logger.warning(INVALID_WARNING)
    return origin


def blocks(method: str, path: str) -> bool:
    """켜져 있을 때 막을 요청인가(/api/ 아래 쓰기에서 예외를 뺀 것)."""
    if method not in _WRITE_METHODS or not (path == "/api" or path.startswith("/api/")):
        return False
    if path.startswith(_EXEMPT_PREFIX) or (method, path) in _EXEMPT_PATHS:
        return False
    return True


def moved_response(move_to: str) -> JSONResponse:
    return JSONResponse({"detail": MOVED_DETAIL, "code": "server_moved", "move_to": move_to}, status_code=409)


def register(app: FastAPI, runtime: Runtime) -> None:
    """GET /api/server/move. 세션 또는 기기 토큰(devices.TOKEN_ROUTES)으로 부른다."""

    @app.get("/api/server/move")
    def server_move() -> JSONResponse:
        return JSONResponse({"move_to": runtime.move_to, "app_min": APP_MIN})
