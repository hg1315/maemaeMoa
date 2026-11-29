"""기기 연결(안드로이드 앱): 기기 토큰과 토큰으로 열리는 경로 (계약 "기기 연결 (안드로이드 앱)").

- 앱은 비밀번호를 보관하지 않는다. 처음 한 번 사용자명·비밀번호로 연결해 토큰을 받고, 그 뒤에는 토큰만 쓴다.
- 서버에는 토큰의 SHA-256만 저장한다(세션 토큰과 같다). 비교는 기기 행(많아야 10대)을 모두 상수 시간으로 본다.
- 토큰으로 열리는 경로는 이 파일의 TOKEN_ROUTES와 자기 사진 경로뿐이다. 새 경로는 여기에 적지 않으면 토큰으로
  열리지 않는다(기본 닫힘). 토큰은 사진 목록·대시보드·백업 같은 전체 데이터를 읽는 길이 아니다. 전체 화면은
  POST /api/devices/session으로 세션을 받아서 본다.
- 토큰은 로그에 찍지 않는다.
- 기기는 연결한 관리자의 것이다(계약 F13). 세션 교환은 그 관리자의 세션을 열고, 기기 목록·해제·10대 한도는 관리자마다
  따로다. 사진 접근 제한(그 기기가 올린 사진만)은 관리자와 무관하게 기기 단위 그대로다.
"""

from __future__ import annotations

import hmac
import json
import re
import sqlite3
import time
import unicodedata
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import TYPE_CHECKING, Any

from fastapi import FastAPI, Request
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import Headers, QueryParams
from starlette.responses import JSONResponse

from .config import SESSION_SECONDS
from .database import Database
from .errors import ApiError
from .metadata import invalid, is_storable
from .security import hash_token, new_session_token, session_cookie

if TYPE_CHECKING:
    from .auth import AuthService
    from .runtime import Runtime

DEVICE_SCOPE_KEY = "moa.device"
MAX_DEVICES = 10
NAME_MAX = 40
_MAX_TOKEN_LENGTH = 256
_TOUCH_SECONDS = 60  # last_used_at은 1분에 한 번만 고친다(요청마다 쓰지 않게)

# 토큰으로 부를 수 있는 경로(메서드, 경로). 여기 없는 경로에 토큰만 들고 오면 401.
TOKEN_ROUTES: frozenset[tuple[str, str]] = frozenset(
    {
        ("GET", "/api/devices/me"),
        ("POST", "/api/devices/session"),
        ("POST", "/api/assets"),
        ("GET", "/api/analysis/status"),
        ("GET", "/api/version"),
    }
)
# 그 기기가 올린 사진에만 열리는 경로. 다른 사진(웹·다른 기기가 올린 것)은 404.
_OWN_ASSET = re.compile(r"/api/assets/(?P<id>[^/]+)")
_TRADES = "/api/trades"

_NOT_FOUND = "연결된 기기를 찾을 수 없습니다."


@dataclass(frozen=True)
class Device:
    id: str
    name: str
    user_id: int


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def bearer_token(headers: Headers) -> str | None:
    """Authorization: Bearer <token>의 토큰. 없거나 다른 방식이면 None."""
    value = headers.get("authorization")
    if not value:
        return None
    scheme, _, token = value.partition(" ")
    token = token.strip()
    return token if scheme.lower() == "bearer" and token else None


class DeviceStore:
    def __init__(self, database: Database) -> None:
        self._database = database

    # 토큰 확인

    def resolve(self, token: str | None) -> Device | None:
        if not token or len(token) > _MAX_TOKEN_LENGTH:
            return None
        digest = hash_token(token)
        with self._database.read() as connection:
            rows = connection.execute("SELECT id, user_id, name, token_hash, last_used_at FROM devices").fetchall()
        found = None
        for row in rows:
            # 관리자마다 많아야 10대. 맞는 것을 찾아도 멈추지 않고 모두 상수 시간으로 비교한다.
            if hmac.compare_digest(row["token_hash"], digest):
                found = row
        if found is None:
            return None
        self._touch(found)
        return Device(found["id"], found["name"], found["user_id"])

    def _touch(self, row: sqlite3.Row) -> None:
        last = row["last_used_at"]
        if last is not None:
            try:
                age = time.time() - datetime.strptime(last, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc).timestamp()
            except ValueError:
                age = _TOUCH_SECONDS
            if age < _TOUCH_SECONDS:
                return
        with self._database.write() as connection:
            connection.execute("UPDATE devices SET last_used_at = ? WHERE id = ?", (_now(), row["id"]))

    def authorize(self, device: Device, method: str, path: str, query_string: bytes) -> int | None:
        """토큰만 든 요청을 통과시킬지. None이면 통과, 401(허용 목록 밖), 404(이 기기가 올린 사진이 아님)."""
        if (method, path) in TOKEN_ROUTES:
            return None
        if method != "GET":
            return 401
        match = _OWN_ASSET.fullmatch(path)
        if match is not None:
            asset_id = match["id"]
        elif path == _TRADES:
            # asset_id가 정확히 하나일 때만. 여러 개를 주면 확인한 값과 쓰이는 값이 다를 수 있다.
            values = QueryParams(query_string.decode("latin-1")).getlist("asset_id")
            if len(values) != 1 or not values[0]:
                return 401
            asset_id = values[0]
        else:
            return 401
        return None if self.owns(device, asset_id) else 404

    def owns(self, device: Device, asset_id: str) -> bool:
        with self._database.read() as connection:
            row = connection.execute(
                "SELECT 1 FROM asset_origins o JOIN assets a ON a.seq = o.asset_seq WHERE a.id = ? AND o.device_id = ?",
                (asset_id, device.id),
            ).fetchone()
        return row is not None

    # 기기 목록

    def _json(self, connection: sqlite3.Connection, row: sqlite3.Row) -> dict[str, Any]:
        uploads = connection.execute("SELECT COUNT(*) FROM asset_origins WHERE device_id = ?", (row["id"],)).fetchone()[0]
        return {
            "id": row["id"],
            "name": row["name"],
            "created_at": row["created_at"],
            "last_used_at": row["last_used_at"],
            "uploads": int(uploads),
        }

    def get(self, device: Device) -> dict[str, Any]:
        with self._database.read() as connection:
            row = connection.execute("SELECT * FROM devices WHERE id = ?", (device.id,)).fetchone()
            if row is None:
                raise ApiError(401, "기기 연결이 해제되었습니다. 앱에서 다시 연결해 주세요.")
            return self._json(connection, row)

    def list(self, user_id: int) -> list[dict[str, Any]]:
        """이 관리자가 연결한 기기(연결한 순서)."""
        with self._database.read() as connection:
            rows = connection.execute(
                "SELECT * FROM devices WHERE user_id = ? ORDER BY created_at, rowid", (user_id,)
            ).fetchall()
            return [self._json(connection, row) for row in rows]

    def delete(self, user_id: int, device_id: str) -> None:
        """이 관리자의 기기만 해제한다. 다른 관리자의 기기는 없는 것과 같이 404."""
        with self._database.write() as connection:
            if connection.execute("DELETE FROM devices WHERE id = ? AND user_id = ?", (device_id, user_id)).rowcount == 0:
                raise ApiError(404, _NOT_FOUND)

    # 연결

    def pair(self, auth: AuthService, payload: Any, ip: str) -> dict[str, Any]:
        if not isinstance(payload, dict):
            raise invalid("사용자명, 비밀번호, 기기 이름을 JSON 객체로 보내 주세요.")
        if any(key not in ("username", "password", "name") for key in payload):
            raise invalid("기기 연결에 넣을 수 없거나 알 수 없는 항목이 들어 있습니다.")
        name = payload.get("name")
        if not isinstance(name, str) or not is_storable(name):
            raise invalid("기기 이름을 입력해 주세요.")
        name = " ".join(unicodedata.normalize("NFC", name).split())
        if not 1 <= len(name) <= NAME_MAX:
            raise invalid(f"기기 이름은 1~{NAME_MAX}자로 입력해 주세요.")
        # 비밀번호 확인은 로그인과 같은 함수·같은 시도 제한 기록(IP별)을 쓴다. 이름 검사는 그 앞에 한다.
        user_id, _username = auth.check_credentials(
            {"username": payload.get("username"), "password": payload.get("password")}, ip
        )
        token = new_session_token()
        now = _now()
        with self._database.write() as connection:
            count = connection.execute("SELECT COUNT(*) FROM devices WHERE user_id = ?", (user_id,)).fetchone()[0]
            if count >= MAX_DEVICES:
                raise ApiError(409, f"기기는 {MAX_DEVICES}대까지 연결할 수 있습니다. 쓰지 않는 기기를 해제해 주세요.")
            device_id = str(uuid.uuid4())
            connection.execute(
                "INSERT INTO devices (id, user_id, name, token_hash, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, NULL)",
                (device_id, user_id, name, hash_token(token), now),
            )
            row = connection.execute("SELECT * FROM devices WHERE id = ?", (device_id,)).fetchone()
            device = self._json(connection, row)
        return {"device": device, "token": token}


# ── 경로 ─────────────────────────────────────────────────────────────


async def _read_json(request: Request) -> Any:
    body = await request.body()
    try:
        return json.loads(body)
    except (ValueError, RecursionError):
        raise invalid("요청 본문이 올바른 JSON이 아닙니다.") from None


def _device_of(request: Request) -> Device:
    device = request.scope.get(DEVICE_SCOPE_KEY)
    if device is None:
        raise ApiError(401, "기기 토큰(Authorization: Bearer)이 필요합니다.")
    return device


def register(app: FastAPI, runtime: Runtime) -> None:
    """기기 경로. 인증·Origin·본문 크기와 토큰 허용 목록은 GuardMiddleware가 먼저 본다."""
    # guard가 이 모듈을 가져오므로 순환을 피해 여기서 가져온다(앱을 만들 때 한 번).
    from .guard import SESSION_SCOPE_KEY

    def session_user(request: Request) -> int:
        session = request.scope.get(SESSION_SCOPE_KEY)
        if session is None:
            raise ApiError(401, "로그인이 필요합니다.")
        return session.user_id

    @app.post("/api/devices/pair")
    async def pair_device(request: Request) -> JSONResponse:
        payload = await _read_json(request)
        ip = request.client.host if request.client else "unknown"
        return JSONResponse(await run_in_threadpool(runtime.devices.pair, runtime.auth, payload, ip))

    @app.get("/api/devices")
    def list_devices(request: Request) -> JSONResponse:
        return JSONResponse({"items": runtime.devices.list(session_user(request))})

    @app.delete("/api/devices/{device_id}")
    def delete_device(request: Request, device_id: str) -> JSONResponse:
        runtime.devices.delete(session_user(request), device_id)
        return JSONResponse({"ok": True})

    @app.get("/api/devices/me")
    def device_me(request: Request) -> JSONResponse:
        return JSONResponse(runtime.devices.get(_device_of(request)))

    @app.post("/api/devices/session")
    def device_session(request: Request) -> JSONResponse:
        device = _device_of(request)
        runtime.devices.get(device)  # 그사이 해제됐으면 401
        username, token = runtime.auth.open_session_for(device.user_id)
        response = JSONResponse({"username": username})
        response.headers.append("Set-Cookie", session_cookie(token, SESSION_SECONDS, runtime.secure_cookie))
        return response
