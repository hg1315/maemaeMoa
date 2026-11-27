"""모든 요청이 지나는 한 겹의 ASGI 미들웨어.

보안 헤더, /api/ 기본 no-store, 쓰기 요청의 Origin 검사, 로그인 확인, 본문 크기 제한,
처리되지 않은 예외의 JSON 500 응답을 여기서 한다. 로그인 확인이 본문을 읽기 전에 끝나므로
로그인하지 않은 요청의 업로드 본문은 받지 않는다.
"""

from __future__ import annotations

import logging
import re

from starlette.concurrency import run_in_threadpool
from starlette.datastructures import Headers, MutableHeaders
from starlette.requests import ClientDisconnect, HTTPConnection
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from .config import MAX_ISSUE_UPLOAD_BYTES, MAX_JSON_BYTES, MAX_UPLOAD_BYTES, SESSION_COOKIE
from .errors import error_response
from .runtime import Runtime
from .security import origin_allowed

logger = logging.getLogger("moa")

SESSION_SCOPE_KEY = "moa.session"

SECURITY_HEADERS = (
    ("X-Content-Type-Options", "nosniff"),
    ("Referrer-Policy", "same-origin"),
    (
        "Content-Security-Policy",
        "default-src 'self'; img-src 'self' blob: data:; style-src 'self'; script-src 'self'; "
        "object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    ),
)

_WRITE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}
_ISSUE_ATTACHMENT_PATH = re.compile(r"/api/issues/[0-9]+/attachments")
_PUBLIC_API_PATHS = {"/api/auth/status", "/api/auth/setup", "/api/auth/login"}


class _BodyTooLarge(Exception):
    pass


class GuardMiddleware:
    def __init__(self, app: ASGIApp, runtime: Runtime) -> None:
        self.app = app
        self.runtime = runtime

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        path: str = scope["path"]
        method: str = scope["method"].upper()
        is_api = path == "/api" or path.startswith("/api/")
        if (method, path) == ("POST", "/api/assets"):
            body_limit = MAX_UPLOAD_BYTES
        elif method == "POST" and _ISSUE_ATTACHMENT_PATH.fullmatch(path):
            body_limit = MAX_ISSUE_UPLOAD_BYTES
        else:
            body_limit = MAX_JSON_BYTES
        started = False
        received = 0

        async def guarded_send(message: Message) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
                headers = MutableHeaders(scope=message)
                for name, value in SECURITY_HEADERS:
                    headers[name] = value
                if is_api and "cache-control" not in headers:
                    headers["Cache-Control"] = "no-store"
            await send(message)

        async def limited_receive() -> Message:
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > body_limit:
                    raise _BodyTooLarge
            return message

        async def reply(status_code: int) -> None:
            await error_response(status_code)(scope, receive, guarded_send)

        try:
            rejected = await self._reject(scope, method, path, is_api, body_limit)
            if rejected is not None:
                await reply(rejected)
                return
            await self.app(scope, limited_receive, guarded_send)
        except _BodyTooLarge:
            if started:
                raise
            await reply(413)
        except ClientDisconnect:
            return
        except Exception:
            logger.exception("요청을 처리하다 오류가 났습니다: %s %s", method, path)
            if started:
                raise
            await reply(500)

    async def _reject(self, scope: Scope, method: str, path: str, is_api: bool, body_limit: int) -> int | None:
        """앱으로 넘기기 전에 거절할 요청이면 상태 코드를 돌려준다."""
        headers = Headers(scope=scope)

        if method in _WRITE_METHODS:
            origin = headers.get("origin")
            if origin is not None and not origin_allowed(
                origin, headers.get("host", ""), self.runtime.allowed_origins
            ):
                return 403

        if is_api:
            if not self.runtime.ready:
                await run_in_threadpool(self.runtime.ensure_ready)
            if path not in _PUBLIC_API_PATHS:
                token = HTTPConnection(scope).cookies.get(SESSION_COOKIE)
                session = await run_in_threadpool(self.runtime.auth.resolve, token) if token else None
                if session is None:
                    return 401
                scope[SESSION_SCOPE_KEY] = session

        declared = headers.get("content-length", "")
        if declared.isascii() and declared.isdigit() and int(declared) > body_limit:
            return 413
        return None
