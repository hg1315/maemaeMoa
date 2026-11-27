"""첫 계정 보호: 설정 코드(계약 "엔드포인트 › POST /api/auth/setup").

계정이 없는 서버는 한 번용 설정 코드(숫자 8자리)를 만들어 서버 로그(표준 오류)에만 찍는다. 응답·파일·DB에는
남기지 않는다. 같은 PC에서 온 요청은 코드 없이 계정을 만들 수 있고, 그 밖의 주소에서는 코드가 맞아야 한다.
밖에 열린 서버에 가장 먼저 닿은 사람이 주인이 되는 것을 막는다(docs/security.md P2).

"같은 PC" 판정(is_same_machine) — 근거는 docs/security.md "P2"에 적었다:
- 접속 주소(ASGI client)가 루프백(127.0.0.0/8, ::1, IPv4에 사상된 루프백)이어야 한다.
- 그리고 프록시를 거친 흔적(전달 헤더)이 없어야 한다. 같은 기기의 역방향 프록시·터널을 거친 요청은 접속 주소가
  127.0.0.1로 보이지만 보통 X-Forwarded-For 같은 헤더를 붙인다. 프록시 헤더를 믿는 설정이면 uvicorn이 접속
  주소를 최종 클라이언트 주소로 바꿔 주고, 그때도 그 헤더가 남아 있으므로 같은 PC로 보지 않는다.
- Starlette TestClient의 접속 주소 "testclient"는 같은 프로세스 안에서만 생기는 이름이라(소켓에서 올 수 없다)
  같은 PC로 본다. 이 이름도 전달 헤더가 있으면 같은 PC가 아니다.
- 남는 한계: 헤더를 붙이지 않는 TCP 터널(ssh -L, socat 등)을 같은 PC에 두고 밖에 열면 밖의 요청도 같은 PC로
  보인다. 그런 구성에서는 열기 전에 계정을 먼저 만든다(docs/nas-deploy.md 6절).
"""

from __future__ import annotations

import hmac
import ipaddress
import secrets
import sys
import threading
from collections.abc import Mapping
from typing import Any

CODE_DIGITS = 8
MAX_WRONG = 5
# 프록시·터널이 흔히 붙이는 전달 헤더(소문자). 하나라도 있으면 프록시를 거친 요청으로 본다.
FORWARD_HEADERS = (
    "forwarded",
    "x-forwarded-for",
    "x-forwarded-host",
    "x-forwarded-proto",
    "x-real-ip",
    "x-client-ip",
    "true-client-ip",
    "cf-connecting-ip",
    "fly-client-ip",
)
_IN_PROCESS_CLIENT = "testclient"


def is_same_machine(client_host: str | None, headers: Mapping[str, str]) -> bool:
    if not client_host:
        return False
    if any(name in headers for name in FORWARD_HEADERS):
        return False
    if client_host == _IN_PROCESS_CLIENT:
        return True
    try:
        address = ipaddress.ip_address(client_host.split("%", 1)[0])
    except ValueError:
        return False
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped is not None:
        address = address.ipv4_mapped
    return address.is_loopback


def _normalize(value: str) -> str:
    """사람이 옮겨 적다 넣는 공백·하이픈은 뗀다(1234 5678, 1234-5678)."""
    return "".join(ch for ch in value if ch not in " -\t")


class SetupCode:
    """서버 한 번(프로세스)에 하나. 재시작하면 새 코드가 된다."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._code: str | None = None
        self._wrong = 0

    def _new(self, reason: str) -> None:
        self._code = f"{secrets.randbelow(10**CODE_DIGITS):0{CODE_DIGITS}d}"
        self._wrong = 0
        # 로그에만 찍는다(docker logs, start.ps1 창). 응답·파일에는 남기지 않는다.
        print(
            f"[매매모아] 첫 계정 설정 코드: {self._code} ({reason}). "
            "이 PC가 아닌 기기에서 계정을 만들 때 넣습니다. 계정을 만들면 더는 쓰이지 않습니다.",
            file=sys.stderr,
            flush=True,
        )

    def announce(self) -> None:
        """계정이 없을 때 서버가 시작하며 부른다. 이미 코드가 있으면 그대로 둔다."""
        with self._lock:
            if self._code is None:
                self._new("서버 시작")

    def check(self, given: Any) -> bool:
        """코드가 맞는지(상수 시간 비교). 틀리면 세고, 5번째로 틀리면 새 코드를 만들어 다시 찍는다."""
        with self._lock:
            if self._code is None:
                self._new("서버 시작")  # 아직 찍지 않았다면 지금 찍는다(그 전에는 맞힐 수 없다)
            candidate = _normalize(given) if isinstance(given, str) else ""
            if hmac.compare_digest(candidate.encode("ascii", "replace"), self._code.encode("ascii")):
                return True
            self._wrong += 1
            if self._wrong >= MAX_WRONG:
                self._new(f"{MAX_WRONG}번 틀려 새로 만듦")
            return False

    def clear(self) -> None:
        """계정이 생기면 코드는 더는 쓰이지 않는다."""
        with self._lock:
            self._code = None
            self._wrong = 0
