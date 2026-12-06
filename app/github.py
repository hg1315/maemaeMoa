"""GitHub Issues 연동(계약 F16·F17): 사용자가 따로 쓰고 미리 확인한 공개 제목·기술 요약만 고정 저장소에 올린다.

보내는 것과 보내지 않는 것
- 보내는 것: 공개 제목, 공개 요약 + 제보 당시 앱 버전·커밋 한 줄, 종류 라벨(bug|enhancement),
  대응 표지 `<!-- maemaemoa:<space_uuid>:<issue_id> -->`(본문 끝).
- 보내지 않는 것: 원래 제보 제목·본문·처리 메모·context·asset_id·첨부·계정·서버 주소. 어떤 요청 본문에도 넣지 않는다.
- 출처는 https://api.github.com 고정, 대상은 서버 설정 MOA_GITHUB_REPOSITORY 하나다. redirect는 따라가지 않는다
  (다른 출처로 토큰이 가지 않게).

자격 증명(create_app 때 한 번 정한다, app/github_app.py `choose`)
- 앱(F17): MOA_GITHUB_APP_CLIENT_ID + MOA_GITHUB_APP_PRIVATE_KEY_FILE. 앱 개인 키로 설치 토큰을 받는다. 다른 방식과 함께
  설정하거나 하나만 있으면 설정 오류(authentication 503, 외부 요청 0)다.
- 앱 설정이 없으면 F16 그대로: MOA_GITHUB_TOKEN이 우선이고, 없을 때 MOA_GITHUB_USE_GIT_CREDENTIALS=1이면
  `git credential fill`을 비대화형·시간 제한으로 부른다(GCM_INTERACTIVE=never, GIT_TERMINAL_PROMPT=0, 로그인 창 없음).
- 실행 중 다른 방식으로 자동 전환하지 않는다. 자격 증명(앱은 설치 토큰·봇 id·유효 시각 묶음)은 전송 권한을 잡기 전에 얻고,
  GitHub 요청 잠금 안에서는 발급하지 않는다(잠금은 재진입하지 않는다).
- 토큰·인증 헤더·도구 출력·GitHub 오류 본문(앱은 키·JWT·설치 id·봇 id·키 경로도)은 응답·DB·백업·로그에 쓰지 않는다.
  오류는 정해진 코드와 한국어 문장만 낸다.

중복 방지(계약 "중복·오류·재시작")
- 짧은 쓰기 트랜잭션에서 한 건의 전송 권한(state = sending, attempt)을 잡은 뒤 네트워크를 쓴다. 다른 요청은 409로
  거절하고, 진행 중인 행을 건드리지 않는다. 네트워크를 기다리는 동안 DB 잠금을 잡지 않는다.
- 만들기 전에 closed 포함 전체 이슈를 쪽마다 읽어 표지를 찾는다(PR 제외, 안전 상한 10쪽). 끝까지 확인하지 못하면 만들지 않는다.
  목록의 끝은 응답 link 헤더에 rel="next"가 없을 때다(쪽 길이로 판정하지 않는다, F17 B1). 다음 쪽은 page=N+1로 직접
  요청하고 next URL은 따라가지 않되, 그 URL의 page가 N+1이 아니거나 rel을 읽을 수 없으면 invalid_response로 멈춘다.
  표지는 게시 계정(사용자 토큰·GCM은 GET /user의 id, 앱은 봇 id)이 쓴 이슈만 믿는다. 같은 표지가 다른 작성자에게만
  있으면 연결·덮어쓰기·새 생성을 모두 멈춘다(계약 67946ad). 계정 id는 지역 값으로만 쓰고 저장·응답·로그에 넣지 않는다.
- 결과를 모르는 생성(보낸 뒤 시간 초과·끊김·5xx·이해 못 한 응답)은 unknown으로 두고 다시 POST하지 않는다.
  받은 번호는 상태·라벨 반영보다 먼저 저장한다. 생성 응답에 종류 라벨이 없으면 라벨 추가를 한 번 보낸 뒤에 반영 완료로
  기록한다(F17 F3). 알려진 번호는 같은 번호로만 PATCH하고, 사라져도 새로 만들지 않는다.

GitHub 쪽 규칙(공식 문서 "REST API endpoints for issues", "Best practices for using the REST API",
"Rate limits for the REST API", "API Versions")
- 요청은 한 번에 하나(프로세스 잠금)이고, 쓰기(POST·PATCH·DELETE) 사이는 최소 1초를 둔다.
- 403·429가 한도 초과면 retry-after 또는 x-ratelimit-reset까지(신호가 없으면 60초) 이 프로세스에서 보내지 않는다.
- X-GitHub-Api-Version은 2026-03-10으로 고정한다.
- 닫힌 이유(state_reason)는 상태가 바뀔 때만 적용되므로, 닫힌 채 이유만 바꿀 때는 다시 열었다 닫는다.
- PATCH의 labels는 전체를 바꾸므로 쓰지 않는다. 라벨 추가·제거 경로로 bug/enhancement만 고치고 다른 라벨은 둔다.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import threading
import time
import uuid
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import TYPE_CHECKING, Any
from urllib.parse import parse_qs, urlsplit

from fastapi import FastAPI, Request
from starlette.concurrency import run_in_threadpool
from starlette.responses import JSONResponse

from . import config
from .database import Database
from .errors import ApiError
from .issues import _issue_id, _read_json
from .metadata import invalid, is_storable

if TYPE_CHECKING:
    from .runtime import Runtime

API_ORIGIN = "https://api.github.com"
WEB_ORIGIN = "https://github.com"
API_VERSION = "2026-03-10"
USER_AGENT = "maemae-moa"
TIMEOUT_SECONDS = 10.0
CREDENTIAL_TIMEOUT_SECONDS = 10.0
DEFAULT_WRITE_INTERVAL = 1.0
LIST_PAGE_SIZE = 100
LIST_PAGE_LIMIT = 10
RATE_LIMIT_DEFAULT_WAIT = 60
RATE_LIMIT_MAX_WAIT = 3600
TITLE_MAX, SUMMARY_MAX = 120, 5000
KIND_LABELS = {"bug": "bug", "request": "enhancement"}
LABEL_KINDS = {label: kind for kind, label in KIND_LABELS.items()}
# 로컬 상태 → (GitHub 상태, 닫힌 이유)
DESIRED: dict[str, tuple[str, str | None]] = {
    "open": ("open", None),
    "in_progress": ("open", None),
    # F38 확인 필요: 사용자 답을 기다리는 동안 GitHub에서는 열린 채로 둔다(라벨은 바꾸지 않는다).
    "question": ("open", None),
    "done": ("closed", "completed"),
    "wontfix": ("closed", "not_planned"),
}
REASONS = frozenset({"completed", "not_planned"})
MARKER_PREFIX = "<!-- maemaemoa:"

# transport(method, url, headers, body, timeout) -> (status, headers, body). 한 번 = HTTP 교환 한 번, redirect를 따르지 않는다.
# 보내기 전 실패는 ConnectionRefusedError, 보낸 뒤 시간 초과는 TimeoutError, 그 밖의 예외는 보낸 뒤 끊김으로 본다.
Transport = Callable[[str, str, dict[str, str], "bytes | None", float], tuple[int, Mapping[str, str], bytes]]
# credentials() -> 토큰 또는 None. 앱 설정이 없고 MOA_GITHUB_TOKEN도 없으며 MOA_GITHUB_USE_GIT_CREDENTIALS=1일 때만 부른다.
Credentials = Callable[[], "str | None"]
# clock() -> 유닉스 epoch 초(벽시계). 시험 경계(F17): 주입하면 JWT 시각·응답 Date 비교·묶음 남은 시간·실패 뒤 쉬기·한도 대기가
# 모두 이 시계 하나를 본다. 주입하지 않으면 벽시계는 time.time, 남은 시간·쉬기는 time.monotonic이다.
Clock = Callable[[], float]

_OWNER = re.compile(r"[A-Za-z0-9][A-Za-z0-9-]{0,38}")
_REPO = re.compile(r"[A-Za-z0-9._-]{1,100}")

MESSAGES = {
    "disabled": "GitHub 연동이 꺼져 있습니다. 서버 설정(MOA_GITHUB_ENABLED)을 확인해 주세요.",
    "unconfigured": "GitHub 저장소 설정(MOA_GITHUB_REPOSITORY)이 없거나 올바르지 않습니다.",
    "authentication": "GitHub 자격 증명이 없거나 받아들여지지 않았습니다. 서버의 GitHub 앱 키·토큰 설정을 확인해 주세요.",
    "permission": "GitHub 저장소에 접근하거나 쓸 권한이 없습니다(저장소가 없을 수도 있습니다).",
    "rate_limit": "GitHub 요청 한도에 걸렸습니다. 잠시 뒤에 다시 시도해 주세요.",
    "not_found": "GitHub에서 이 이슈를 찾을 수 없습니다. 대신 새 이슈를 만들지 않았습니다.",
    "gone": "GitHub에서 이 이슈가 삭제되었습니다. 대신 새 이슈를 만들지 않았습니다.",
    "validation": "GitHub가 보낸 내용을 받아들이지 않았습니다. 공개 제목·요약을 확인해 주세요.",
    "unreachable": "GitHub에 연결할 수 없습니다. 잠시 뒤에 다시 시도해 주세요.",
    "timeout": "GitHub 응답이 늦어 시간이 초과되었습니다.",
    "issues_disabled": "대상 저장소의 이슈 기능이 꺼져 있습니다.",
    "repository_changed": "이 제보는 다른 저장소의 이슈와 연결되어 있어, 바뀐 설정 저장소로 보내지 않았습니다.",
    "unknown": "GitHub에 등록됐는지 확인하지 못했습니다. 다시 만들지 않으니 '원격 상태 확인'으로 확인해 주세요.",
    "invalid_response": "GitHub 응답을 이해하지 못했습니다.",
    "upstream": "GitHub가 요청을 처리하지 못했습니다. 잠시 뒤에 다시 시도해 주세요.",
}
LOOKUP_LIMIT_MESSAGE = "GitHub 이슈가 너무 많아 이미 등록됐는지 끝까지 확인하지 못했습니다. 새로 만들지 않았습니다."
FOREIGN_MARKER_MESSAGE = (
    "같은 대응 표지를 가진, 다른 작성자의 GitHub 이슈가 있습니다. 연결·덮어쓰기·새 등록을 모두 멈췄습니다. 저장소에서 확인해 주세요."
)
UNSUPPORTED_CREDENTIAL_MESSAGE = (
    "이 자격 증명으로는 게시 계정을 확인할 수 없습니다. GitHub 앱 설정이나 사용자 토큰을 써 주세요."
)
SENDING_MESSAGE = "이 제보는 지금 GitHub에 보내는 중입니다. 끝난 뒤에 다시 시도해 주세요."
NOT_LINKED_MESSAGE = "아직 GitHub에 등록하지 않은 제보입니다. 먼저 등록해 주세요."
PREVIEW_CHANGED_MESSAGE = "미리보기 뒤에 공개 내용이나 제보 종류·상태, 저장소가 바뀌었습니다. 다시 미리 확인해 주세요."
CONFIRM_MESSAGE = "GitHub에 보내려면 미리보기를 확인했다는 표시(confirm: true)가 필요합니다."
_ISSUE_NOT_FOUND = "이슈를 찾을 수 없습니다."
# GET /api/integrations/github의 reason(계약의 여덟 값)
_REASONS = {
    "authentication": "authentication",
    "permission": "permission",
    "not_found": "permission",
    "rate_limit": "rate_limit",
    "issues_disabled": "issues_disabled",
    "gone": "issues_disabled",
}


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_repository(raw: str | None) -> str | None:
    """`owner/repo`만 받는다(GitHub 이름 규칙 안의 글자). 아니면 None."""
    if not raw:
        return None
    owner, slash, name = raw.strip().partition("/")
    if not slash or not _OWNER.fullmatch(owner) or not _REPO.fullmatch(name) or name in {".", ".."}:
        return None
    return f"{owner}/{name}"


class GitHubError(Exception):
    """안전한 실패. code는 계약의 error_code, status는 이 서버가 돌려줄 HTTP 상태.

    maybe_sent: 요청이 GitHub에 닿았을 수 있다(보낸 뒤 시간 초과·끊김, 5xx, 이해 못 한 응답).
    unknown: 생성(POST) 결과를 알 수 없다. 이때만 상태를 unknown으로 둔다."""

    def __init__(self, code: str, status: int, *, maybe_sent: bool = False, message: str | None = None) -> None:
        super().__init__(code)
        self.code = code
        self.status = status
        self.maybe_sent = maybe_sent
        self.unknown = False
        self.message = message or MESSAGES[code]

    def api_error(self) -> ApiError:
        return ApiError(self.status, self.message)


def _failure(status: int, subject: str) -> GitHubError:
    """기대하지 않은 HTTP 상태. subject: repository·create·list(저장소 단위) 또는 issue(번호 단위). 한도 초과는 미리 걸러진다."""
    on_repository = subject != "issue"
    if status == 401:
        return GitHubError("authentication", 502)
    if status in (403, 429):
        return GitHubError("permission", 502)
    if status == 404:
        return GitHubError("permission" if on_repository else "not_found", 502)
    if status == 410:
        return GitHubError("issues_disabled" if on_repository else "gone", 502)
    if status == 422:
        return GitHubError("validation", 502)
    if status >= 500:
        return GitHubError("upstream", 502, maybe_sent=True)
    if 300 <= status < 500:
        # 3xx(저장소·이슈 이동)는 따라가지 않는다. 그 밖의 4xx는 처리되지 않은 요청이다.
        return GitHubError("upstream", 502)
    return GitHubError("invalid_response", 502, maybe_sent=True)


def _rate_wait(status: int, headers: Mapping[str, str], data: Any, now: float) -> float | None:
    """403·429가 한도 초과면 기다릴 초, 아니면 None(GitHub 문서 "Exceeding the rate limit"). now는 epoch 초."""
    if status not in (403, 429):
        return None
    retry = headers.get("retry-after", "").strip()
    if retry.isdigit():
        return _clamp(int(retry))
    if headers.get("x-ratelimit-remaining", "").strip() == "0":
        reset = headers.get("x-ratelimit-reset", "").strip()
        return _clamp(int(reset) - now) if reset.isdigit() else float(RATE_LIMIT_DEFAULT_WAIT)
    message = data.get("message") if isinstance(data, dict) else None
    if status == 429 or (isinstance(message, str) and "rate limit" in message.lower()):
        return float(RATE_LIMIT_DEFAULT_WAIT)
    return None


def _clamp(seconds: float) -> float:
    return float(min(max(seconds, 1), RATE_LIMIT_MAX_WAIT))


_LINK_ENTRY = re.compile(r"<([^>]*)>([^<]*)")
_LINK_REL = re.compile(r';\s*rel\s*=\s*(?:"([^"]*)"|([^\s;,"]+))', re.IGNORECASE)
_PAGE_NUMBER = re.compile(r"[0-9]{1,6}")  # ASCII 숫자만('²' 같은 문자는 int()가 실패하므로 받지 않는다)


def _has_next(link: str | None, page: int) -> bool:
    """이슈 목록 응답의 link 헤더로 다음 쪽이 있는지 본다(F17 B1·N6). 쪽 길이로 판정하지 않는다.

    - link가 없거나 비었으면 끝이다.
    - 항목이 하나도 없거나, rel 값을 읽을 수 없는 항목이 하나라도 있으면 invalid_response다(따옴표 없는 rel=next도 읽는다).
    - rel="next"의 URL은 따라가지 않는다. 그 쿼리 page가 정확히 page+1이 아니면(없음·ASCII 숫자 아님·커서 방식 등)
      invalid_response다. 경로(예: /repositories/{id}/issues)는 보지 않는다. 다음 쪽은 부르는 쪽이 같은 경로에 page=N+1로 요청한다."""
    if link is None or not link.strip():
        return False
    entries = 0
    following: list[str] = []
    for match in _LINK_ENTRY.finditer(link):
        entries += 1
        url, params = match.group(1), match.group(2)
        # findall은 잡지 않은 쪽 묶음을 None이 아니라 빈 문자열로 돌려주므로 둘 중 값이 있는 쪽을 고른다.
        rels = [quoted or bare for quoted, bare in _LINK_REL.findall(params)]
        tokens = {token.lower() for value in rels for token in value.split()}
        if not tokens:
            raise GitHubError("invalid_response", 502)
        if "next" in tokens:
            following.append(url)
    if entries == 0:
        raise GitHubError("invalid_response", 502)
    for url in following:
        try:
            values = parse_qs(urlsplit(url.strip()).query).get("page")
        except ValueError:
            values = None
        if not values or len(values) != 1 or not _PAGE_NUMBER.fullmatch(values[0]) or int(values[0]) != page + 1:
            raise GitHubError("invalid_response", 502)
    return bool(following)


class Credential:
    """한 흐름이 쓰는 자격 증명. token은 Authorization에 넣는 값, account는 게시 계정 id(앱은 봇 id, 사용자 토큰·GCM은
    None이고 GET /user로 확인한다), deadline은 앱 설치 토큰의 유효 시각(단조 시계, 사용자 토큰은 None).
    값은 repr·예외·로그에 내지 않는다."""

    __slots__ = ("token", "account", "deadline")

    def __init__(self, token: str, account: int | None = None, deadline: float | None = None) -> None:
        self.token = token
        self.account = account
        self.deadline = deadline

    def __repr__(self) -> str:
        return "Credential()"


@dataclass(frozen=True)
class Remote:
    """GitHub 이슈 응답에서 쓰는 것만."""

    number: int
    state: str | None
    reason: str | None
    labels: frozenset[str]
    body: str
    is_pull_request: bool
    author_id: int | None  # 표지 대조에만 쓴다. 저장·응답·로그에 넣지 않는다.


def _remote(data: Any) -> Remote | None:
    if not isinstance(data, dict):
        return None
    number = data.get("number")
    if not isinstance(number, int) or isinstance(number, bool) or number <= 0:
        return None
    state = data.get("state") if data.get("state") in ("open", "closed") else None
    # 계약의 닫힌 이유는 completed|not_planned|null이다. reopened·duplicate 등은 null로 둔다.
    reason = data.get("state_reason") if state == "closed" and data.get("state_reason") in REASONS else None
    labels: set[str] = set()
    raw_labels = data.get("labels")
    if isinstance(raw_labels, list):
        for item in raw_labels:
            name = item.get("name") if isinstance(item, dict) else item
            if isinstance(name, str):
                labels.add(name)
    body = data.get("body") if isinstance(data.get("body"), str) else ""
    return Remote(number, state, reason, frozenset(labels), body, "pull_request" in data, _account_id(data.get("user")))


def _account_id(user: Any) -> int | None:
    """GitHub 계정 객체의 숫자 id. 없거나 이상하면 None(그 작성자는 신뢰하지 않는다)."""
    value = user.get("id") if isinstance(user, dict) else None
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


def _label_names(data: Any, fallback: frozenset[str]) -> frozenset[str]:
    if not isinstance(data, list):
        return fallback
    names = {item.get("name") if isinstance(item, dict) else item for item in data}
    return frozenset(name for name in names if isinstance(name, str))


def marker(space: str, issue_id: int) -> str:
    return f"{MARKER_PREFIX}{space}:{issue_id} -->"


def has_marker(body: str, expected: str) -> bool:
    """본문에서 마지막 표지 줄이 정확히 expected인가. 공개 요약 중간에 표지처럼 보이는 줄이 있어도 끝의 것이 이긴다."""
    found = [line.strip() for line in body.splitlines() if line.strip().startswith(MARKER_PREFIX)]
    return bool(found) and found[-1] == expected


def public_body(summary: str, version: str | None, commit: str | None) -> str:
    """미리보기·등록 본문(표지 제외). 제보 당시 서버가 적은 앱 버전·커밋만 덧붙인다."""
    line = "매매모아"
    if version:
        line += f" {version}"
    if commit:
        line += f" · 커밋 {commit}"
    return f"{summary}\n\n---\n{line}"


@dataclass(frozen=True)
class Draft:
    title: str
    body: str
    label: str
    state: str
    reason: str | None
    preview_hash: str


def make_draft(repository: str, issue: Mapping[str, Any], title: str, summary: str) -> Draft:
    state, reason = DESIRED[issue["status"]]
    label = KIND_LABELS[issue["kind"]]
    body = public_body(summary, issue["app_version"], issue["app_commit"])
    canonical = json.dumps(
        {
            "v": 1,
            "repository": repository,
            "issue": issue["id"],
            "title": title,
            "body": body,
            "label": label,
            "state": state,
            "state_reason": reason,
        },
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    )
    return Draft(title, body, label, state, reason, hashlib.sha256(canonical.encode("utf-8")).hexdigest())


# ── 입력 ─────────────────────────────────────────────────────────────


def _only(payload: Any, allowed: tuple[str, ...], required: tuple[str, ...]) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise invalid("요청 내용은 JSON 객체로 보내 주세요.")
    if any(key not in allowed for key in payload):
        raise invalid("넣을 수 없거나 알 수 없는 항목이 들어 있습니다.")
    if any(key not in payload for key in required):
        raise invalid("필요한 항목이 빠졌습니다: " + ", ".join(key for key in required if key not in payload))
    return payload


def _public_text(value: Any, label: str, limit: int) -> str:
    if not isinstance(value, str) or not is_storable(value):
        raise invalid(f"{label}은 문자열이어야 합니다.")
    text = value.strip()
    if not text:
        raise invalid(f"{label}을 입력해 주세요.")
    if len(text) > limit:
        raise invalid(f"{label}은 {limit}자까지 입력할 수 있습니다.")
    return text


def _public_inputs(values: Mapping[str, Any]) -> tuple[str, str]:
    return _public_text(values["title"], "공개 제목", TITLE_MAX), _public_text(values["summary"], "공개 요약", SUMMARY_MAX)


def _confirmed(values: Mapping[str, Any]) -> None:
    if values.get("confirm") is not True:
        raise invalid(CONFIRM_MESSAGE)


# ── 실제 전송과 자격 증명 ───────────────────────────────────────────


def https_transport(
    method: str, url: str, headers: dict[str, str], body: bytes | None, timeout: float
) -> tuple[int, dict[str, str], bytes]:
    """실제 HTTPS 교환 한 번. redirect를 따르지 않고, 프록시·.netrc 같은 환경 설정을 읽지 않는다."""
    if not url.startswith(API_ORIGIN + "/"):
        raise ValueError("GitHub API 출처가 아닙니다.")
    import httpx

    try:
        with httpx.Client(follow_redirects=False, trust_env=False, timeout=timeout) as client:
            response = client.request(method, url, headers=headers, content=body)
            return response.status_code, {key.lower(): value for key, value in response.headers.items()}, response.content
    except (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout):
        # 연결을 맺지 못했다(요청을 보내지 않았다). 원인 문구는 쓰지 않는다.
        raise ConnectionRefusedError("GitHub에 연결하지 못했습니다.") from None
    except httpx.TimeoutException:
        raise TimeoutError("GitHub 응답 시간이 초과되었습니다.") from None
    except httpx.HTTPError:
        raise ConnectionResetError("GitHub와 통신하다 연결이 끊겼습니다.") from None


def git_credentials() -> str | None:
    """git credential fill(github.com)의 password. 창·터미널 질문 없이, 시간 제한 안에서만. 출력은 어디에도 쓰지 않는다."""
    git = shutil.which("git")
    if git is None:
        return None
    # 추적·자세한 로그가 켜진 환경이면 자격 증명이 추적 파일에 남을 수 있으므로 자식 환경에서 지운다.
    env = {
        name: value
        for name, value in os.environ.items()
        if not name.upper().startswith(("GIT_TRACE", "GCM_TRACE")) and name.upper() not in {"GIT_CURL_VERBOSE", "GIT_ASKPASS", "SSH_ASKPASS"}
    }
    env.update({"GCM_INTERACTIVE": "never", "GIT_TERMINAL_PROMPT": "0", "GCM_GUI_PROMPT": "false"})
    try:
        result = subprocess.run(
            [git, "-c", "core.askPass=", "credential", "fill"],
            input=b"protocol=https\nhost=github.com\n\n",
            capture_output=True,
            timeout=CREDENTIAL_TIMEOUT_SECONDS,
            env=env,
            check=False,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if result.returncode != 0:
        return None
    for line in result.stdout.decode("utf-8", "replace").splitlines():
        if line.startswith("password="):
            return line[len("password="):].strip() or None
    return None


def _clean_token(value: Any) -> str | None:
    """헤더에 넣을 수 있는 한 줄 토큰만. 아니면 None(값은 어디에도 쓰지 않는다)."""
    if not isinstance(value, str):
        return None
    value = value.strip()
    if not value or any(ch in value for ch in "\r\n\x00") or not value.isascii():
        return None
    return value


# ── 서비스 ───────────────────────────────────────────────────────────


@dataclass
class Claim:
    """한 건의 전송 권한. number는 진행 중에 받은 번호로 바뀐다."""

    issue_id: int
    attempt: str
    repository: str
    space: str
    issue: dict[str, Any]
    number: int | None
    draft: Draft | None
    remote: Remote | None = field(default=None)


class GitHubService:
    """설정은 만들 때(create_app) 한 번 읽는다. DB는 Runtime.ensure_ready가 bind로 넘긴다."""

    def __init__(
        self,
        transport: Transport | None = None,
        credentials: Credentials | None = None,
        write_interval: float = DEFAULT_WRITE_INTERVAL,
        clock: Clock | None = None,
        data_dir: Callable[[], Path | None] | None = None,
    ) -> None:
        from . import github_app  # github_app이 이 모듈을 가져오므로 여기서 가져온다

        # 계약: MOA_GITHUB_ENABLED=1, MOA_GITHUB_USE_GIT_CREDENTIALS=1일 때만 켠다(true·yes 같은 다른 값은 꺼짐).
        self.enabled = config.env_text(config.ENV_GITHUB_ENABLED) == "1"
        self.repository = parse_repository(config.env_text(config.ENV_GITHUB_REPOSITORY))
        # 자격 증명 방식(F17): 앱·사용자 토큰·GCM 가운데 하나. 충돌·불완전 설정은 problem에 문장만 남는다.
        self._choice = github_app.choose()
        self._env_token = self._choice.token
        self._use_git = self._choice.use_git
        self._transport: Transport = transport or https_transport
        self._credentials: Credentials = credentials or git_credentials
        self._write_interval = max(0.0, float(write_interval))
        self._wall: Clock = clock or time.time
        self._mono: Clock = clock or time.monotonic
        self._network = threading.Lock()  # GitHub 요청은 한 번에 하나. 재진입하지 않는다(안에서 발급하지 않는다)
        self._last_write: float | None = None
        self._blocked_until = 0.0
        self._database: Database | None = None
        self._app: github_app.GitHubApp | None = None
        if self._choice.kind == "app" and self._choice.problem is None:
            assert self._choice.client_id is not None and self._choice.key_path is not None
            self._app = github_app.GitHubApp(
                self._choice.client_id, self._choice.key_path, self.repository, data_dir, self._wall, self._mono
            )

    def __repr__(self) -> str:  # 토큰을 담은 속성이 어디에도 찍히지 않게
        return f"GitHubService(enabled={self.enabled}, repository={self.repository!r})"

    def bind(self, database: Database) -> None:
        self._database = database

    @property
    def database(self) -> Database:
        assert self._database is not None, "Runtime.ensure_ready 전에 불렸다"
        return self._database

    def recover(self) -> None:
        """재시작: 끝나지 않은 sending은 결과를 알 수 없으므로 unknown으로 둔다(번호가 있으면 그대로 둔다)."""
        with self.database.write() as connection:
            connection.execute(
                "UPDATE github_links SET state = 'unknown', attempt = NULL, error_code = 'unknown', updated_at = ? "
                "WHERE state = 'sending'",
                (_now(),),
            )

    # 설정·자격 증명

    def _target(self) -> str:
        if not self.enabled:
            raise GitHubError("disabled", 503)
        if self.repository is None:
            raise GitHubError("unconfigured", 503)
        return self.repository

    @property
    def author_kind(self) -> str | None:
        """게시자 종류(F17): 설정으로 정해진 방식만 본다(네트워크와 무관). 앱 "app", 사용자 토큰·GCM "user",
        연동 꺼짐·저장소 미설정·자격 증명 없음·불완전·충돌은 None. 계정 이름·id·slug는 내지 않는다."""
        if not self.enabled or self.repository is None or self._choice.problem is not None:
            return None
        return self._choice.kind

    def _token(self) -> str | None:
        """사용자 토큰·GCM 방식의 토큰. 앱 방식·설정 오류면 None이고 Git 자격 증명 도구도 부르지 않는다."""
        if self._env_token is not None:
            return self._env_token
        if not self._use_git:
            return None
        try:
            return _clean_token(self._credentials())
        except Exception:  # 도구 실패의 내용은 쓰지 않는다
            return None

    def _credential(self) -> Credential:
        """한 흐름의 자격 증명. 전송 권한(_claim)을 잡기 전에, GitHub 요청 잠금 밖에서 부른다.

        앱 방식은 묶음 얻기 단계 안에서만 잠금을 잡았다 놓는다. 이 단계의 실패는 이슈를 보내기 전이므로 링크를 바꾸지 않고
        unknown이 되지 않는다(시간 초과도 504 timeout으로만 알린다)."""
        if self._choice.problem is not None:
            raise GitHubError("authentication", 503, message=self._choice.problem)
        if self._app is not None:
            with self._network:
                return self._app.bundle(self._call)
        token = self._token()
        if token is None:
            raise GitHubError("authentication", 503)
        return Credential(token)

    def _fresh(self, credential: Credential) -> None:
        """잠금을 잡은 뒤 앱 설치 토큰의 남은 시간을 다시 본다. 1분 미만이면 보내지 않는다(failed, unknown 아님)."""
        from .github_app import EXPIRING_MESSAGE, SEND_MIN_SECONDS

        if credential.deadline is not None and credential.deadline - self._mono() < SEND_MIN_SECONDS:
            raise GitHubError("unreachable", 503, message=EXPIRING_MESSAGE)

    # GitHub 요청(호출하는 쪽이 self._network를 잡는다)

    def _call(self, token: str, method: str, path: str, payload: Any = None) -> tuple[int, dict[str, str], Any]:
        if self._wall() < self._blocked_until:
            raise GitHubError("rate_limit", 502)
        write = method != "GET"
        if write and self._last_write is not None and self._write_interval > 0:
            wait = self._last_write + self._write_interval - time.monotonic()
            if wait > 0:
                time.sleep(wait)
        headers = {
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {token}",
            "X-GitHub-Api-Version": API_VERSION,
            "User-Agent": USER_AGENT,
        }
        body = None
        if payload is not None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json"
        try:
            status, raw_headers, raw = self._transport(method, API_ORIGIN + path, headers, body, TIMEOUT_SECONDS)
            status = int(status)
        except ConnectionRefusedError:
            raise GitHubError("unreachable", 503) from None
        except TimeoutError:
            raise GitHubError("timeout", 504, maybe_sent=True) from None
        except Exception:  # 보낸 뒤 끊김 등. 예외 문구에 무엇이 있을지 모르므로 쓰지 않는다
            raise GitHubError("unreachable", 503, maybe_sent=True) from None
        finally:
            if write:
                self._last_write = time.monotonic()
        lowered = {str(key).lower(): str(value) for key, value in (raw_headers or {}).items()}
        try:
            data = json.loads(raw) if raw else None
        except (ValueError, TypeError):
            data = None
        now = self._wall()
        wait = _rate_wait(status, lowered, data, now)
        if wait is not None:
            self._blocked_until = now + wait
            raise GitHubError("rate_limit", 502)
        if status == 401 and self._app is not None:
            self._app.forget(token)  # 설치 토큰이 거절됐다(설치 제거·키 삭제·폐기). 다음 흐름에서 새로 발급한다
        return status, lowered, data

    def _repository_info(self, token: str, repository: str) -> dict[str, Any]:
        status, _headers, data = self._call(token, "GET", f"/repos/{repository}")
        if status != 200:
            raise _failure(status, "repository")
        if not isinstance(data, dict):
            raise GitHubError("invalid_response", 502)
        return data

    @staticmethod
    def _visibility(data: Mapping[str, Any]) -> str | None:
        value = data.get("visibility")
        if value == "public" and data.get("private") is not True:
            return "public"
        if value in ("private", "internal") or data.get("private") is True:
            return "private"
        return None

    def _account(self, credential: Credential) -> int:
        """게시 계정의 숫자 id. 지역 값으로만 쓰고 저장·응답·로그에 넣지 않는다.
        앱 방식은 묶음의 봇 id를 돌려줄 뿐 네트워크를 쓰지 않는다(잠금 안에서 발급하지 않는다, F17 F1).
        사용자 토큰·GCM은 GET /user(읽기 전용)로 확인하고, 확인할 수 없는 자격 증명은 지원하지 않는다(계약 F16)."""
        if credential.account is not None:
            return credential.account
        status, _headers, data = self._call(credential.token, "GET", "/user")
        if status == 401:
            raise GitHubError("authentication", 502)
        if status != 200:
            error = _failure(status, "user")
            if error.code in ("permission", "not_found"):
                raise GitHubError("authentication", 502, message=UNSUPPORTED_CREDENTIAL_MESSAGE)
            raise error
        account = _account_id(data)
        if account is None:
            raise GitHubError("invalid_response", 502)
        return account

    def _find(self, token: str, repository: str, expected: str, account: int) -> Remote | None:
        """closed 포함 전체 이슈에서 이 게시 계정(account)이 쓴 표지 이슈를 찾는다(PR 제외).

        - 같은 계정이 쓴 표지가 있으면 그것을 돌려준다(앞선 시도가 만든 것).
        - 같은 표지가 다른 작성자에게만 있으면 연결·덮어쓰기·새 생성을 모두 멈춘다(409, 확인 필요).
        - 끝은 link 헤더에 rel="next"가 없을 때다(쪽 길이로 판정하지 않는다). next URL은 따라가지 않고 page=N+1로 요청하되,
          그 page가 N+1이 아니거나 rel을 읽을 수 없으면 invalid_response로 멈춘다(F17 B1·N6).
        - 상한 10쪽에서 next가 남아 끝을 보지 못하면 '모름'으로 실패한다(새로 만들지 않게)."""
        foreign = False
        for page in range(1, LIST_PAGE_LIMIT + 1):
            status, headers, data = self._call(
                token, "GET", f"/repos/{repository}/issues?state=all&per_page={LIST_PAGE_SIZE}&page={page}"
            )
            if status != 200:
                raise _failure(status, "list")
            if not isinstance(data, list):
                raise GitHubError("invalid_response", 502)
            for item in data:
                remote = _remote(item)
                if remote is None:
                    raise GitHubError("invalid_response", 502)
                if remote.is_pull_request or not has_marker(remote.body, expected):
                    continue
                if remote.author_id == account:
                    return remote
                foreign = True  # 남이 쓴 같은 표지: 믿지 않는다. 우리 것이 뒤에 있을 수 있으니 끝까지 본다.
            if not _has_next(headers.get("link"), page):
                if foreign:
                    raise GitHubError("unknown", 409, message=FOREIGN_MARKER_MESSAGE)
                return None
        raise GitHubError("unknown", 502, message=LOOKUP_LIMIT_MESSAGE)

    # DB

    def _space(self) -> str:
        with self.database.read() as connection:
            row = connection.execute("SELECT value FROM moa_instance WHERE key = 'space_uuid'").fetchone()
        if row is not None:
            return row["value"]
        with self.database.write() as connection:
            connection.execute(
                "INSERT OR IGNORE INTO moa_instance (key, value) VALUES ('space_uuid', ?)", (str(uuid.uuid4()),)
            )
            return connection.execute("SELECT value FROM moa_instance WHERE key = 'space_uuid'").fetchone()["value"]

    @staticmethod
    def _issue_row(connection: Any, issue_id: int) -> Any:
        row = connection.execute(
            "SELECT id, kind, status, app_version, app_commit FROM issues WHERE id = ?", (issue_id,)
        ).fetchone()
        if row is None:
            raise ApiError(404, _ISSUE_NOT_FOUND)
        return row

    def _read(self, issue_id: int) -> tuple[dict[str, Any], dict[str, Any] | None]:
        with self.database.read() as connection:
            issue = dict(self._issue_row(connection, issue_id))
            link = connection.execute("SELECT * FROM github_links WHERE issue_id = ?", (issue_id,)).fetchone()
        return issue, (dict(link) if link is not None else None)

    def _state_object(self, issue: Mapping[str, Any], link: Mapping[str, Any] | None) -> dict[str, Any]:
        if link is None:
            return {
                "state": "unpublished", "repository": self.repository, "number": None, "url": None,
                "remote_state": None, "remote_state_reason": None, "title": "", "summary": "",
                "needs_sync": False, "error_code": None, "synced_at": None,
            }
        number = link["number"]
        error_code = link["error_code"]
        if number is not None and self.repository is not None and link["repository"] != self.repository:
            error_code = "repository_changed"
        desired = DESIRED[issue["status"]]
        needs_sync = False
        if number is not None and link["state"] != "sending":
            if link["synced_kind"] != issue["kind"]:
                needs_sync = True
            elif link["synced_status"] in DESIRED and DESIRED[link["synced_status"]] != desired:
                needs_sync = True
            elif link["remote_state"] is not None and (
                link["remote_state"] != desired[0] or (desired[0] == "closed" and link["remote_state_reason"] != desired[1])
            ):
                needs_sync = True
        return {
            "state": link["state"], "repository": link["repository"], "number": number, "url": link["url"],
            "remote_state": link["remote_state"], "remote_state_reason": link["remote_state_reason"],
            "title": link["title"], "summary": link["summary"], "needs_sync": needs_sync,
            "error_code": error_code, "synced_at": link["synced_at"],
        }

    def state(self, issue_id: int) -> dict[str, Any]:
        issue, link = self._read(issue_id)
        return self._state_object(issue, link)

    def _claim(
        self, issue_id: int, repository: str, space: str, *, title: str | None = None, summary: str | None = None,
        preview_hash: str | None = None,
    ) -> Claim:
        """한 건의 전송 권한을 원자적으로 잡는다. title이 None이면 상태 반영(sync)이다.
        거절(404·409)할 때는 아무 행도 바꾸지 않는다(진행 중인 원래 전송의 상태를 덮지 않는다)."""
        attempt = str(uuid.uuid4())
        now = _now()
        with self.database.write() as connection:
            issue = dict(self._issue_row(connection, issue_id))
            link = connection.execute("SELECT * FROM github_links WHERE issue_id = ?", (issue_id,)).fetchone()
            if link is not None and link["state"] == "sending":
                raise ApiError(409, SENDING_MESSAGE)
            if link is not None and link["state"] == "unknown":
                raise ApiError(409, MESSAGES["unknown"])
            known = link is not None and link["number"] is not None
            if known and link["repository"] != repository:
                raise ApiError(409, MESSAGES["repository_changed"])
            draft = None
            if title is None:
                if not known:
                    raise ApiError(409, NOT_LINKED_MESSAGE)
            else:
                assert summary is not None
                draft = make_draft(repository, issue, title, summary)
                if draft.preview_hash != preview_hash:
                    raise ApiError(409, PREVIEW_CHANGED_MESSAGE)
            if link is None:
                connection.execute(
                    "INSERT INTO github_links (issue_id, repository, state, attempt, title, summary, updated_at) "
                    "VALUES (?, ?, 'sending', ?, ?, ?, ?)",
                    (issue_id, repository, attempt, title, summary, now),
                )
            else:
                columns: dict[str, Any] = {"state": "sending", "attempt": attempt, "error_code": None, "updated_at": now}
                if not known:
                    # 만들지 못한(failed, 번호 없음) 기록은 지금 설정 저장소로 다시 시도한다.
                    columns["repository"] = repository
                if draft is not None:
                    columns["title"] = title
                    columns["summary"] = summary
                assignments = ", ".join(f"{name} = ?" for name in columns)
                connection.execute(
                    f"UPDATE github_links SET {assignments} WHERE issue_id = ?", [*columns.values(), issue_id]
                )
        return Claim(issue_id, attempt, repository, space, issue, link["number"] if known else None, draft)

    def _save(self, claim: Claim, **columns: Any) -> None:
        """이 전송 권한을 가진 행만 고친다."""
        columns["updated_at"] = _now()
        assignments = ", ".join(f"{name} = ?" for name in columns)
        with self.database.write() as connection:
            connection.execute(
                f"UPDATE github_links SET {assignments} WHERE issue_id = ? AND attempt = ?",
                [*columns.values(), claim.issue_id, claim.attempt],
            )

    def _keep_remote(self, claim: Claim, remote: Remote) -> None:
        """받은 번호와 원격 상태를 바로 저장한다(뒤의 상태·라벨 반영이 실패해도 번호는 남는다)."""
        claim.number = remote.number
        claim.remote = remote
        self._save(
            claim,
            number=remote.number,
            url=f"{WEB_ORIGIN}/{claim.repository}/issues/{remote.number}",
            remote_state=remote.state,
            remote_state_reason=remote.reason,
        )

    def _finish(self, claim: Claim) -> None:
        remote = claim.remote
        self._save(
            claim,
            state="published",
            attempt=None,
            error_code=None,
            remote_state=remote.state if remote else None,
            remote_state_reason=remote.reason if remote else None,
            synced_kind=claim.issue["kind"],
            synced_status=claim.issue["status"],
            synced_at=_now(),
        )

    def _fail(self, claim: Claim, error: GitHubError) -> None:
        if claim.number is not None:
            state = "failed"  # 번호는 그대로 두고 같은 번호로만 다시 반영한다
        else:
            state = "unknown" if error.unknown else "failed"
        self._save(claim, state=state, attempt=None, error_code=error.code)

    def _run(self, claim: Claim, credential: Credential) -> dict[str, Any]:
        try:
            with self._network:
                self._fresh(credential)  # 앞선 흐름을 기다린 만큼 줄었을 수 있다(보내기 전이라 failed)
                if claim.draft is not None and claim.number is None:
                    self._create(claim, credential)
                else:
                    self._update(claim, credential.token, content=claim.draft is not None)
                self._finish(claim)
        except GitHubError as error:
            self._fail(claim, error)
            raise error.api_error() from None
        except BaseException:
            # 예상하지 못한 실패: 보냈는지 모르므로 생성이면 unknown으로 둔다.
            unexpected = GitHubError("unknown", 502)
            unexpected.unknown = True
            self._fail(claim, unexpected)
            raise
        return self.state(claim.issue_id)

    def _create(self, claim: Claim, credential: Credential) -> None:
        draft = claim.draft
        assert draft is not None
        token = credential.token
        expected = marker(claim.space, claim.issue_id)
        account = self._account(credential)
        found = self._find(token, claim.repository, expected, account)
        if found is not None:
            # 앞선 시도가 이미 만들었다. 그 번호에 이번 내용을 반영한다(새로 만들지 않는다).
            self._keep_remote(claim, found)
            self._update(claim, token, content=True)
            return
        payload = {"title": draft.title, "body": f"{draft.body}\n\n{expected}", "labels": [draft.label]}
        try:
            status, _headers, data = self._call(token, "POST", f"/repos/{claim.repository}/issues", payload)
        except GitHubError as error:
            error.unknown = error.maybe_sent
            raise
        if status not in (200, 201):
            error = _failure(status, "create")
            error.unknown = error.maybe_sent
            raise error
        remote = _remote(data)
        if remote is None:
            error = GitHubError("invalid_response", 502, maybe_sent=True)
            error.unknown = True
            raise error
        self._keep_remote(claim, remote)  # 번호를 먼저 저장한다. 아래 반영이 실패해도 failed(번호 유지)다
        if self._app is not None:
            self._app.note_author(remote.author_id == account)  # 처음 한 번, 참/거짓만 서버 기록에(R5)
        if draft.label not in remote.labels:
            # 생성 응답에 종류 라벨이 없다(F17 F3). 같은 번호에 라벨 추가를 한 번 보낸 뒤에 반영 완료로 기록한다.
            status, _headers, labels = self._call(
                token, "POST", f"/repos/{claim.repository}/issues/{remote.number}/labels", {"labels": [draft.label]}
            )
            if status != 200:
                raise _failure(status, "issue")
            claim.remote = Remote(
                remote.number, remote.state, remote.reason, _label_names(labels, remote.labels | {draft.label}),
                remote.body, remote.is_pull_request, remote.author_id,
            )
        if draft.state == "closed":
            self._apply_state(claim, token)

    def _patch(self, claim: Claim, token: str, payload: dict[str, Any]) -> Remote:
        status, _headers, data = self._call(token, "PATCH", f"/repos/{claim.repository}/issues/{claim.number}", payload)
        if status != 200:
            raise _failure(status, "issue")
        remote = _remote(data)
        if remote is None:
            raise GitHubError("invalid_response", 502)
        self._keep_remote(claim, remote)
        return remote

    def _apply_state(self, claim: Claim, token: str, content: dict[str, Any] | None = None) -> Remote:
        state, reason = DESIRED[claim.issue["status"]]
        payload = dict(content or {})
        payload["state"] = state
        if state == "closed":
            payload["state_reason"] = reason  # 상태가 바뀔 때만 적용된다(GitHub 문서)
        remote = self._patch(claim, token, payload)
        if state == "closed" and remote.state == "closed" and remote.reason != reason:
            # 닫힌 채 이유만 바꾸려면 다시 열었다 닫는다.
            self._patch(claim, token, {"state": "open"})
            remote = self._patch(claim, token, {"state": "closed", "state_reason": reason})
        return remote

    def _update(self, claim: Claim, token: str, *, content: bool) -> None:
        """알려진 번호에 반영한다. content면 공개 제목·본문(+표지)도, 아니면 상태·종류만."""
        body = None
        if content:
            assert claim.draft is not None
            body = {
                "title": claim.draft.title,
                "body": f"{claim.draft.body}\n\n{marker(claim.space, claim.issue_id)}",
            }
        remote = self._apply_state(claim, token, body)
        self._labels(claim, token, remote)

    def _labels(self, claim: Claim, token: str, remote: Remote) -> None:
        """bug/enhancement만 맞춘다. 다른 라벨은 그대로 둔다."""
        want = KIND_LABELS[claim.issue["kind"]]
        other = KIND_LABELS["request" if claim.issue["kind"] == "bug" else "bug"]
        labels = remote.labels
        base = f"/repos/{claim.repository}/issues/{claim.number}/labels"
        if want not in labels:
            status, _headers, data = self._call(token, "POST", base, {"labels": [want]})
            if status != 200:
                raise _failure(status, "issue")
            labels = _label_names(data, labels | {want})
        if other in labels:
            status, _headers, _data = self._call(token, "DELETE", f"{base}/{other}")
            if status not in (200, 404):
                raise _failure(status, "issue")

    # 공개 동작

    def integration_status(self) -> dict[str, Any]:
        """저장소 내용은 쓰지 않는다. 앱 방식의 설치 토큰 발급은 자격 증명 확인으로 본다(F17, 707행)."""
        result: dict[str, Any] = {
            "enabled": self.enabled, "available": False, "repository": self.repository, "visibility": None,
            "reason": "ready", "author_kind": self.author_kind,
        }
        if not self.enabled:
            result["reason"] = "disabled"
            return result
        if self.repository is None:
            result["reason"] = "unconfigured"
            return result
        try:
            credential = self._credential()
            with self._network:
                self._fresh(credential)
                # 게시 계정을 확인할 수 있는 자격 증명인지 먼저 본다(값은 버린다). 그다음 저장소.
                self._account(credential)
                data = self._repository_info(credential.token, self.repository)
        except GitHubError as error:
            result["reason"] = _REASONS.get(error.code, "unreachable")
            return result
        result["visibility"] = self._visibility(data)
        if data.get("has_issues") is False:
            result["reason"] = "issues_disabled"
            return result
        result["available"] = True
        return result

    def preview(self, issue_id: int, payload: Any) -> dict[str, Any]:
        title, summary = _public_inputs(_only(payload, ("title", "summary"), ("title", "summary")))
        issue, _link = self._read(issue_id)
        repository = self._target()
        draft = make_draft(repository, issue, title, summary)
        visibility = None
        # 자격 증명이 없거나 설정 오류면 외부 요청 없이 로컬 준비만 한다. 앱은 키 설정이 맞으면 발급할 수 있다(F17).
        try:
            credential = self._credential()
            with self._network:
                self._fresh(credential)
                visibility = self._visibility(self._repository_info(credential.token, repository))
        except GitHubError:
            visibility = None  # 미리보기는 쓰지 않으므로 공개 여부를 모르면 null로 둔다
        return {
            "repository": repository, "visibility": visibility, "title": draft.title, "body": draft.body,
            "preview_hash": draft.preview_hash, "desired_state": draft.state, "desired_state_reason": draft.reason,
            "author_kind": self.author_kind,
        }

    def publish(self, issue_id: int, payload: Any) -> dict[str, Any]:
        values = _only(payload, ("title", "summary", "preview_hash", "confirm"), ("title", "summary", "preview_hash"))
        _confirmed(values)
        title, summary = _public_inputs(values)
        if not isinstance(values["preview_hash"], str):
            raise invalid("preview_hash는 미리보기가 돌려준 문자열이어야 합니다.")
        self._read(issue_id)
        repository = self._target()
        credential = self._credential()  # 전송 권한을 잡기 전에 얻는다(실패해도 링크는 그대로)
        space = self._space()
        claim = self._claim(issue_id, repository, space, title=title, summary=summary, preview_hash=values["preview_hash"])
        return self._run(claim, credential)

    def sync(self, issue_id: int, payload: Any) -> dict[str, Any]:
        _confirmed(_only(payload, ("confirm",), ()))
        self._read(issue_id)
        repository = self._target()
        credential = self._credential()
        claim = self._claim(issue_id, repository, self._space())
        return self._run(claim, credential)

    def refresh(self, issue_id: int, payload: Any) -> dict[str, Any]:
        """알려진 번호는 GET으로, 번호 없는 unknown은 표지로 대조한다. 새로 만들지 않는다."""
        _only(payload, (), ())
        _issue, link = self._read(issue_id)
        repository = self._target()
        if link is None or (link["number"] is None and link["state"] != "unknown"):
            return self.state(issue_id)  # 미등록·만들지 못한 기록: 확인할 원격이 없다
        if link["state"] == "sending":
            raise ApiError(409, SENDING_MESSAGE)
        if link["repository"] != repository:
            raise ApiError(409, MESSAGES["repository_changed"])
        credential = self._credential()  # 묶음 얻기 실패는 링크를 바꾸지 않는다
        token = credential.token
        try:
            with self._network:
                self._fresh(credential)
                if link["number"] is not None:
                    self._refresh_known(issue_id, token, repository, link["number"])
                else:
                    found = self._find(token, repository, marker(self._space(), issue_id), self._account(credential))
                    if found is not None:
                        self._refresh_save(
                            issue_id, number=found.number, url=f"{WEB_ORIGIN}/{repository}/issues/{found.number}",
                            state="published", remote_state=found.state, remote_state_reason=found.reason,
                            synced_kind=next((LABEL_KINDS[name] for name in sorted(found.labels) if name in LABEL_KINDS), None),
                            error_code=None,
                        )
                    # 찾지 못하면 unknown 그대로 둔다(자동으로 다시 만들지 않는다).
        except GitHubError as error:
            # 조회 실패는 보낸 것이 없으므로 상태를 바꾸지 않고 사유만 남긴다(사라진 번호는 _refresh_known이 남긴다).
            self._refresh_save(issue_id, error_code=error.code)
            raise error.api_error() from None
        return self.state(issue_id)

    def _refresh_known(self, issue_id: int, token: str, repository: str, number: int) -> None:
        status, _headers, data = self._call(token, "GET", f"/repos/{repository}/issues/{number}")
        if status != 200:
            error = _failure(status, "issue")
            if error.code in ("not_found", "gone"):
                # 번호는 그대로 두고 실패로 남긴다. 대신 새 이슈를 만들지 않는다.
                self._refresh_save(issue_id, state="failed", error_code=error.code)
            raise error
        remote = _remote(data)
        if remote is None:
            raise GitHubError("invalid_response", 502)
        self._refresh_save(
            issue_id, state="published", remote_state=remote.state, remote_state_reason=remote.reason, error_code=None
        )

    def _refresh_save(self, issue_id: int, **columns: Any) -> None:
        """새로 확인한 값만 고친다. 그사이 다른 요청이 전송 권한을 잡았으면(sending) 건드리지 않는다."""
        columns["updated_at"] = _now()
        assignments = ", ".join(f"{name} = ?" for name in columns)
        with self.database.write() as connection:
            connection.execute(
                f"UPDATE github_links SET {assignments} WHERE issue_id = ? AND state != 'sending'",
                [*columns.values(), issue_id],
            )


# ── 경로 ─────────────────────────────────────────────────────────────


def _guarded(function: Callable[..., dict[str, Any]], *args: Any) -> dict[str, Any]:
    try:
        return function(*args)
    except GitHubError as error:
        raise error.api_error() from None


def register(app: FastAPI, runtime: Runtime) -> None:
    """F16 경로. 세션·Host/Origin·본문 크기는 GuardMiddleware가 먼저 본다(기기 토큰 허용 목록에는 없다)."""

    @app.get("/api/integrations/github")
    def github_integration() -> JSONResponse:
        return JSONResponse(runtime.github.integration_status())

    @app.get("/api/issues/{issue_id}/github")
    def github_state(issue_id: str) -> JSONResponse:
        return JSONResponse(runtime.github.state(_issue_id(issue_id)))

    @app.post("/api/issues/{issue_id}/github/preview")
    async def github_preview(issue_id: str, request: Request) -> JSONResponse:
        number = _issue_id(issue_id)
        payload = await _read_json(request)
        return JSONResponse(await run_in_threadpool(_guarded, runtime.github.preview, number, payload))

    @app.post("/api/issues/{issue_id}/github/publish")
    async def github_publish(issue_id: str, request: Request) -> JSONResponse:
        number = _issue_id(issue_id)
        payload = await _read_json(request)
        return JSONResponse(await run_in_threadpool(_guarded, runtime.github.publish, number, payload))

    @app.post("/api/issues/{issue_id}/github/refresh")
    async def github_refresh(issue_id: str, request: Request) -> JSONResponse:
        number = _issue_id(issue_id)
        payload = await _read_json(request)
        return JSONResponse(await run_in_threadpool(_guarded, runtime.github.refresh, number, payload))

    @app.post("/api/issues/{issue_id}/github/sync")
    async def github_sync(issue_id: str, request: Request) -> JSONResponse:
        number = _issue_id(issue_id)
        payload = await _read_json(request)
        return JSONResponse(await run_in_threadpool(_guarded, runtime.github.sync, number, payload))
