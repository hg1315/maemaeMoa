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
from starlette.responses import Response
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from . import devices, server_move
from .config import MAX_ISSUE_UPLOAD_BYTES, MAX_JSON_BYTES, MAX_UPLOAD_BYTES, SESSION_COOKIE
from .errors import error_response
from .runtime import Runtime
from .security import host_allowed, origin_allowed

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

HOST_REJECTED = "허용하지 않은 주소(Host)로 들어온 요청입니다. 서버의 MOA_ALLOWED_HOSTS를 확인해 주세요."

_WRITE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}
_ISSUE_ATTACHMENT_PATH = re.compile(r"/api/issues/[0-9]+/attachments")
# 인증 없이 부르는 경로. 기기 연결(pair)은 사용자명·비밀번호로 토큰을 받는 곳이라 여기에 든다.
_PUBLIC_API_PATHS = {"/api/auth/status", "/api/auth/setup", "/api/auth/login", "/api/devices/pair"}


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

        async def reply(status_code: int, detail: str | None = None) -> None:
            await error_response(status_code, detail)(scope, receive, guarded_send)

        try:
            # MOA_ALLOWED_HOSTS가 있으면 목록 밖 Host는 무엇보다 먼저 거절한다(DNS 재바인딩, docs/security.md P5).
            if not host_allowed(Headers(scope=scope).get("host", ""), self.runtime.allowed_hosts):
                await reply(400, HOST_REJECTED)
                return
            rejected = await self._reject(scope, method, path, is_api, body_limit)
            if isinstance(rejected, int):
                await reply(rejected)
                return
            if rejected is not None:
                await rejected(scope, receive, guarded_send)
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

    async def _reject(
        self, scope: Scope, method: str, path: str, is_api: bool, body_limit: int
    ) -> int | Response | None:
        """앱으로 넘기기 전에 거절할 요청이면 상태 코드(또는 서버 옮김 409 응답)를 돌려준다.

        인증: 세션 쿠키가 유효하면 그것을 따른다(쿠키와 기기 토큰이 함께 와도). 쿠키가 없거나 유효하지 않으면
        기기 토큰(Authorization: Bearer)을 보고, 토큰은 devices.TOKEN_ROUTES와 자기 사진 경로에만 통한다.
        Origin: 브라우저 요청(쿠키·인증 없음)의 쓰기는 지금처럼 검사한다. 유효한 기기 토큰이 든 요청은 검사하지
        않는다(브라우저는 CORS 없이 다른 출처로 Authorization 헤더를 보낼 수 없다)."""
        headers = Headers(scope=scope)
        protected = is_api and path not in _PUBLIC_API_PATHS
        bearer = devices.bearer_token(headers) if protected else None
        origin = headers.get("origin")
        bad_origin = (
            method in _WRITE_METHODS
            and origin is not None
            and not origin_allowed(origin, headers.get("host", ""), self.runtime.allowed_origins)
        )
        cookie = HTTPConnection(scope).cookies.get(SESSION_COOKIE)
        # 쿠키가 있으면(브라우저 요청) 기기 토큰이 함께 와도 Origin을 검사한다. 쿠키와 토큰이 함께 오면 쿠키를
        # 따르므로 브라우저 요청과 같은 보호를 받아야 한다(결함 D5).
        if bad_origin and (bearer is None or cookie):
            return 403

        if is_api:
            if not self.runtime.ready:
                await run_in_threadpool(self.runtime.ensure_ready)
            if protected:
                session = await run_in_threadpool(self.runtime.auth.resolve, cookie) if cookie else None
                device = await run_in_threadpool(self.runtime.devices.resolve, bearer) if bearer else None
                if session is None and device is None:
                    return 403 if bad_origin else 401
                if bad_origin and device is None:
                    return 403
                if session is None:
                    assert device is not None
                    denied = await run_in_threadpool(
                        self.runtime.devices.authorize, device, method, path, scope.get("query_string", b"")
                    )
                    if denied is not None:
                        return denied
                else:
                    scope[SESSION_SCOPE_KEY] = session
                if device is not None:
                    # 쿠키를 따르는 요청이라도 함께 온 유효한 토큰은 올린 곳 기록(origin.device)에 쓴다.
                    scope[devices.DEVICE_SCOPE_KEY] = device

        # 서버 옮기기(계약 F37): 보호 경로는 인증·Origin 검사를 통과한 쓰기만 409로 막는다(로그인하지 않은 요청은 위에서
        # 401·403). 인증 없는 경로 중 /api/auth/ 밖의 쓰기(기기 짝짓기)는 계약의 예외가 아니라 막는다.
        move_to = self.runtime.move_to
        if move_to is not None and server_move.blocks(method, path):
            return server_move.moved_response(move_to)

        declared = headers.get("content-length", "")
        if declared.isascii() and declared.isdigit() and int(declared) > body_limit:
            return 413
        return None
