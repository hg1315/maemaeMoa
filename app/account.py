"""계정 설정 경로: POST /api/auth/password (계약 "통계·보유·내보내기 › 계정")."""

from __future__ import annotations

import json
from typing import TYPE_CHECKING, Any

from fastapi import FastAPI, Request
from starlette.concurrency import run_in_threadpool
from starlette.responses import JSONResponse

from .guard import SESSION_SCOPE_KEY
from .metadata import invalid

if TYPE_CHECKING:
    from .runtime import Runtime


async def _read_json(request: Request) -> Any:
    body = await request.body()
    try:
        return json.loads(body)
    except (ValueError, RecursionError):
        raise invalid("요청 본문이 올바른 JSON이 아닙니다.") from None


def register(app: FastAPI, runtime: Runtime) -> None:
    @app.post("/api/auth/password")
    async def change_password(request: Request) -> JSONResponse:
        payload = await _read_json(request)
        ip = request.client.host if request.client else "unknown"
        # 세션은 GuardMiddleware가 확인해 넣어 둔다(로그인하지 않았으면 여기 오기 전에 401).
        await run_in_threadpool(runtime.auth.change_password, request.scope[SESSION_SCOPE_KEY], payload, ip)
        return JSONResponse({"ok": True})
