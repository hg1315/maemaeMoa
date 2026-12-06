"""F16 GitHub Issues 연동 계약 테스트.

기준: docs/api-contract.md "F16 GitHub Issues 연동"(계약 0ee8575, d275b86)과 "이슈 › 개발 쪽 도구"의 F16 보강.
구현은 읽지 않고 계약 글자로 기대값을 정했다.

- 실제 GitHub·네트워크·자격 증명은 쓰지 않는다. 계약이 요구한 "독립 테스트에서 가짜로 주입할 수 있는 전송 경계"에
  가짜 GitHub(FakeGitHub)를 넣는다. 주입 서명만 backend와 맞췄다(F16-A1, backend 확인 2026-11-30):
  create_app(..., github_transport=전송, github_credentials=자격 증명, github_write_interval=쓰기 간격).
  전송 하나 = HTTP 교환 하나, redirect는 따라가지 않고 3xx를 그대로 돌려준다. 보내기 전 실패는 ConnectionRefusedError,
  보낸 뒤 시간 초과는 TimeoutError, 보낸 뒤 끊김은 그 밖의 OSError. 설정 환경 변수는 create_app 때 한 번 읽는다.
  기대값은 이 경계와 무관하게 계약에서만 정했다.
- 저장소 이름·토큰·계정·제보는 모두 지어낸 값이다. 토큰은 실행마다 무작위로 만들고, 응답·DB·백업·로그 어디에도 나오지 않는지 본다.
- 필수 시험이다(총괄 2026-11-30): 건너뛰는 기능 감지 gate를 두지 않는다. F16 구현이 없거나 주입 경계가 없으면
  건너뛰지 않고 실패한다. 전체 실행의 건너뜀 0이 기준이다.

계약이 정하지 않아 시험이 가정한 것(총괄 판정 전까지):
- F16-A2: 설정 환경 변수는 앱을 만들 때 읽으므로 설정을 바꾸는 시험은 같은 데이터 폴더로 앱을 다시 만든다.
- F16-A3: 자격 증명이 없을 때의 reason은 unconfigured 또는 authentication(둘 다 받는다).
- F16-A4: needs_sync는 로컬 종류·상태가 마지막 반영과 다를 때 참.
- F16-A5: 처음 등록하기 전에 원격에 같은 표지가 이미 있으면 새로 만들지 않는다(연결 200 또는 409 둘 다 받는다).
- F16-A6: 재시작은 같은 데이터 폴더로 새 앱을 만드는 것으로 흉내 낸다(실제 프로세스 종료는 미확인).
- F16-A8: sync 기본 출력 `.team/issues/`의 "저장소"는 도구 파일이 놓인 저장소다. 저장소 안 다른 경로 거절의 종료 코드는 0이 아님만 본다.
- F16-A9: "기존 스키마 3 DB"는 F16 전 main(d275b86)이 공개 API로 만든 DB다.
- F16-A10: 보내기 전에 거부된 생성(연결 거부)은 만들어지지 않았으므로 failed이고, 사용자가 다시 등록할 수 있다.
- F16-A11: GitHub 401/403/422/429 → authentication/permission/validation/rate_limit(이름 그대로).
  404·410은 계약 49df35c대로 경로에 따라 나눈다: 저장소·목록·신규 생성은 permission·issues_disabled,
  이미 아는 이슈 번호 경로는 not_found·gone.
- 계약 49df35c: 자격 증명이 없어도 미리보기는 로컬 준비라 200·visibility null·외부 요청 0이고, publish·sync는 503·외부 쓰기 0이다.
- F16-A12(계약 67946ad): 다른 작성자의 같은 표지는 409(확인 필요)로 멈춘다(총괄 지시). 그때의 state·error_code 값은
  계약에 없어 "게시됨이 아니고 번호 없음/다른 번호"만 본다. 같은 표지가 내 글과 남의 글에 함께 있을 때는 정해지지 않아 보지 않는다.
- 쓰기 간격(github_write_interval)은 계약 밖이라 0으로 둔다.

F17(계약 docs/api-contract.md F17, main 4ec7994)이 F16을 고친 부분을 이 파일에 반영했다(사용자 토큰 방식).
- 연동 상태·미리보기 응답에 author_kind: 사용자 토큰·GCM은 "user", 꺼짐·자격 증명 없음은 null.
- F16 공통 수정: 목록 끝은 link 머리글의 rel="next" 유무(B1, 상한 10쪽), 생성 응답에 종류 라벨이 없으면 라벨 추가 한 번(F3).
  같은 시험 묶음(ListEndChecks·CreateLabelChecks)을 test_f17_github_app.py가 앱 방식으로 한 번 더 돌린다.
- F17-A1: 목록 상한·invalid_response로 멈춘 첫 등록의 상태는 failed 또는 unpublished(번호 없음)를 받는다. error_code는 정확히 본다.
"""

import hashlib
import io
import json
import logging
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
import uuid
import zipfile
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))

from fastapi.testclient import TestClient  # noqa: E402

from moa_testkit import OK, REPO_ROOT, SESSION_TMP, create_app, parse_uploaded_at, unique_png  # noqa: E402
from test_f13_admin import db_health, dump_db, find_db, without_meta, META_TABLE, child_env  # noqa: E402
from test_issues import IssueCase, repo_version  # noqa: E402

API = "https://api.github.com"
REPO_NAME = "moa-synthetic/issues-sandbox"
OTHER_REPO = "moa-synthetic/other-sandbox"
# F17: 앱 방식 설정 키도 시험마다 비우고 되돌린다(바깥 환경의 값이 섞이지 않게).
GITHUB_VARS = ("MOA_GITHUB_ENABLED", "MOA_GITHUB_REPOSITORY", "MOA_GITHUB_TOKEN", "MOA_GITHUB_USE_GIT_CREDENTIALS",
               "MOA_GITHUB_APP_CLIENT_ID", "MOA_GITHUB_APP_PRIVATE_KEY_FILE")
MARKER = re.compile(r"<!--\s*maemaemoa:([0-9a-fA-F-]{36}):(\d+)\s*-->")
STATUS_KEYS = {"state", "repository", "number", "url", "remote_state", "remote_state_reason", "title", "summary",
               "needs_sync", "error_code", "synced_at"}
# 계약 F17 "API": 연동 상태와 미리보기 응답에 author_kind("app"|"user"|null)를 더한다. 상태 객체는 그대로다.
PREVIEW_KEYS = {"repository", "visibility", "title", "body", "preview_hash", "desired_state", "desired_state_reason",
                "author_kind"}
INTEGRATION_KEYS = {"enabled", "available", "repository", "visibility", "reason", "author_kind"}
AUTHOR_KINDS = ("app", "user", None)
STATES = ("unpublished", "sending", "published", "failed", "unknown")
REASONS = ("ready", "disabled", "unconfigured", "authentication", "permission", "rate_limit", "unreachable", "issues_disabled")
REMOTE_REASONS = (None, "completed", "not_planned")          # 계약 7d0dcfc: 닫힌 이유는 completed|not_planned|null
ERROR_CODES = (None, "disabled", "unconfigured", "authentication", "permission", "rate_limit", "not_found", "gone", "validation",
               "unreachable", "timeout", "issues_disabled", "repository_changed", "unknown", "invalid_response", "upstream")
# GitHub 응답 → 오류 코드(F16-A11, 계약 49df35c).
# 저장소·목록·신규 생성 경로: 404는 대상이 없거나 접근할 수 없음(permission), 410은 이슈 기능 꺼짐(issues_disabled).
CREATE_ERROR_CODE = {401: "authentication", 403: "permission", 404: "permission", 410: "issues_disabled",
                     422: "validation", 429: "rate_limit"}
# 이미 아는 이슈 번호 경로: 404는 not_found, 410은 gone.
KNOWN_ERROR_CODE = {404: "not_found", 410: "gone"}
HANGUL = re.compile("[가-힣]")
TOOL = REPO_ROOT / "tools" / "issues.py"
LEGACY_COMMIT = "d275b86"   # F16 계약만 들어오고 구현은 없는 main(스키마 3). 이 릴리스가 만든 DB가 "기존 DB"다(F16-A9)


def _routes():
    from app.main import app as default_app
    return {(m, getattr(r, "path", None)) for r in default_app.routes for m in (getattr(r, "methods", None) or ())}


F16_ROUTES = {
    ("GET", "/api/integrations/github"), ("GET", "/api/issues/{issue_id}/github"),
    ("POST", "/api/issues/{issue_id}/github/preview"), ("POST", "/api/issues/{issue_id}/github/publish"),
    ("POST", "/api/issues/{issue_id}/github/refresh"), ("POST", "/api/issues/{issue_id}/github/sync"),
}
INJECTION = ("github_transport", "github_credentials", "github_write_interval")


def require_f16(case):
    """필수 시험: 구현·주입 경계가 없으면 건너뛰지 않고 실패한다."""
    import inspect
    routes = {(method, re.sub(r"\{[^}]+\}", "{issue_id}", path or "")) for method, path in _routes()}
    missing = sorted(f"{method} {path}" for method, path in F16_ROUTES if (method, path) not in routes)
    case.assertEqual(missing, [], "F16 계약 경로가 없다")
    parameters = inspect.signature(create_app).parameters
    case.assertEqual([name for name in INJECTION if name not in parameters], [],
                     "create_app에 F16 주입 경계가 없다(계약: 자격 증명·전송 경계를 가짜로 주입할 수 있어야 한다, F16-A1)")


def _restore(name, value):
    if value is None:
        os.environ.pop(name, None)
    else:
        os.environ[name] = value


def secret(prefix):
    return f"{prefix}-{secrets.token_hex(6)}"


# ---------------------------------------------------------------------------
# 가짜 GitHub (REST의 쓰는 부분만)
# ---------------------------------------------------------------------------


class FakeTimeout(TimeoutError):
    pass


class FakeGitHub:
    """github_transport로 넣는 가짜. 호출마다 기록하고, 정해 둔 고장을 흉내 낸다. 실제 네트워크는 쓰지 않는다."""

    def __init__(self, token, repository=REPO_NAME, private=False, has_issues=True):
        self.token = token
        # 이 토큰의 게시 계정(지어낸 값). 숫자·이름이 앱 응답·공개 본문·로그에 나오면 안 된다(계약 67946ad).
        self.user = {"login": f"moa-synthetic-bot-{secrets.token_hex(3)}", "id": 700000000000 + secrets.randbelow(99999999)}
        self.repos = {repository: {"private": private, "has_issues": has_issues}}
        self.issues = {}          # (repo, number) -> 이슈
        self.next_number = {}
        self.calls = []           # {"method", "url", "origin", "path", "query", "headers", "body", "json"}
        self.faults = []          # {"method", "path"(정규식), "action", "times", ...}
        self.gate = None          # (method, 정규식, 들어옴 Event, 풀기 Event)
        self.once_gates = []      # hold_once: 맞는 요청 하나씩만 붙잡는 문
        self.lock = threading.Lock()
        # F17 "F16 공통 수정" 시험용 조절 손잡이(기본값은 F16 때와 같은 동작).
        self.page_size = None     # 정수면 per_page와 무관하게 그 길이로 쪽을 자른다(중간 쪽이 짧은 GitHub, B1)
        # normal | endless | no_rel | garbage | skip_page | no_page | repositories_path | unquoted | unquoted_mixed
        # | superscript_page | fullwidth_page
        self.link_mode = "normal"
        self.drop_create_labels = False   # 생성 때 라벨을 무시한다(push 권한 없는 생성, F3)

    # ---- 준비 ----
    def add_repo(self, repository, private=False, has_issues=True):
        self.repos[repository] = {"private": private, "has_issues": has_issues}

    def seed(self, repository, title, body, state="open", labels=(), pull_request=False, state_reason=None, author=None):
        """원격 이슈 하나. author를 주지 않으면 이 토큰의 게시 계정이 쓴 것이다."""
        with self.lock:
            number = self.next_number.get(repository, 1)
            self.next_number[repository] = number + 1
            self.issues[(repository, number)] = {
                "number": number, "title": title, "body": body, "state": state, "state_reason": state_reason,
                "labels": [{"name": name} for name in labels], "pull_request": pull_request, "deleted": False,
                "user": dict(author or self.user),
            }
            return number

    def fault(self, method, path, action, times=1, **options):
        self.faults.append({"method": method, "path": re.compile(path), "action": action, "times": times, **options})

    def hold(self, method, path):
        """맞는 요청을 풀 때까지 모두 붙잡는다."""
        entered, release = threading.Event(), threading.Event()
        self.gate = (method, re.compile(path), entered, release)
        return entered, release

    def hold_once(self, method, path):
        """맞는 다음 요청 하나만 붙잡는다. 붙잡힌 요청은 gate["call"]에 남는다."""
        gate = {"method": method, "path": re.compile(path), "entered": threading.Event(), "release": threading.Event(),
                "used": False, "call": None}
        with self.lock:
            self.once_gates.append(gate)
        return gate

    def _on_enter(self, call, headers):
        """요청이 가짜에 들어온 순간(붙잡기 전)의 기록. F17 가짜가 그때의 토큰 남은 시간을 적는다."""

    # ---- 조회 ----
    def writes(self):
        return [c for c in self.calls if c["method"] in ("POST", "PATCH", "PUT", "DELETE")]

    def creates(self, repository=REPO_NAME):
        return [c for c in self.calls if c["method"] == "POST" and c["path"] == f"/repos/{repository}/issues"]

    def remote(self, number, repository=REPO_NAME):
        return self.issues.get((repository, number))

    # ---- 전송 ----
    def __call__(self, method, url, headers=None, body=None, timeout=None):
        headers = {str(k).lower(): str(v) for k, v in (headers or {}).items()}
        parts = urlsplit(url)
        origin = f"{parts.scheme}://{parts.netloc}"
        raw = body if isinstance(body, (bytes, type(None))) else str(body).encode("utf-8")
        try:
            data = json.loads(raw.decode("utf-8")) if raw else None
        except (UnicodeDecodeError, json.JSONDecodeError):
            data = None
        call = {"method": method.upper(), "url": url, "origin": origin, "path": unquote(parts.path), "query": parse_qs(parts.query),
                "headers": headers, "body": raw or b"", "json": data}
        with self.lock:
            self.calls.append(call)
        if origin != API:
            return 404, {"content-type": "application/json"}, b'{"message":"Not Found"}'
        self._on_enter(call, headers)          # 보낸 시점의 상태는 붙잡기 전에 적는다
        once = None
        with self.lock:
            for gate in self.once_gates:
                if not gate["used"] and gate["method"] == call["method"] and gate["path"].fullmatch(call["path"]):
                    gate["used"], gate["call"], once = True, call, gate
                    break
        if once:
            once["entered"].set()
            once["release"].wait(30)
        if self.gate and self.gate[0] == call["method"] and self.gate[1].fullmatch(call["path"]):
            self.gate[2].set()
            self.gate[3].wait(30)
        for fault in self.faults:
            if fault["times"] and fault["method"] == call["method"] and fault["path"].fullmatch(call["path"]):
                fault["times"] -= 1
                action = fault["action"]
                if action == "timeout_before":
                    raise FakeTimeout("가짜 시간 초과")
                if action == "connection":
                    raise ConnectionResetError("가짜 연결 끊김(보낸 뒤)")
                if action == "refused":
                    raise ConnectionRefusedError("가짜 연결 거부(보내기 전)")
                if action == "status":
                    return fault["code"], {"content-type": "application/json", **fault.get("headers", {})}, \
                        json.dumps(fault.get("body", {"message": "fake"})).encode("utf-8")
                if action == "redirect":
                    return fault.get("code", 302), {"location": fault["location"]}, b""
                if action in ("timeout_after", "status_after"):
                    result = self._route(call, headers)
                    if action == "timeout_after":
                        raise FakeTimeout("가짜 시간 초과(이미 처리됨)")
                    return fault["code"], {"content-type": "application/json"}, b'{"message":"fake"}'
        return self._route(call, headers)

    def _authorized(self, headers):
        value = headers.get("authorization", "")
        return value in (f"Bearer {self.token}", f"token {self.token}")

    def _json(self, status, payload, extra=None):
        return status, {"content-type": "application/json", **(extra or {})}, json.dumps(payload).encode("utf-8")

    def _author_for(self, headers):
        """생성 요청을 보낸 자격 증명의 게시 계정. 기본(사용자 토큰)은 이 토큰의 계정이다. F17 가짜가 봇으로 바꾼다."""
        return None

    def poster(self):
        """지금 방식의 게시 계정(시험이 '내가 쓴 글'을 미리 심을 때). None이면 이 토큰의 계정이다."""
        return None

    def _issue_json(self, repository, issue):
        result = {"number": issue["number"], "title": issue["title"], "body": issue["body"], "state": issue["state"],
                  "state_reason": issue["state_reason"], "labels": [dict(x) for x in issue["labels"]],
                  "html_url": f"https://github.com/{repository}/issues/{issue['number']}",
                  "url": f"{API}/repos/{repository}/issues/{issue['number']}",
                  "user": {"login": issue["user"]["login"], "id": issue["user"]["id"],
                           "type": issue["user"].get("type", "User")}}
        if issue["pull_request"]:
            result["pull_request"] = {"url": f"{API}/repos/{repository}/pulls/{issue['number']}"}
        return result

    def _route(self, call, headers):
        if not self._authorized(headers):
            return self._json(401, {"message": "Bad credentials"})
        method, path, query = call["method"], call["path"], call["query"]
        if method == "GET" and path == "/user":
            return self._json(200, {"login": self.user["login"], "id": self.user["id"], "type": "User"})
        if method == "GET" and path == "/rate_limit":
            return self._json(200, {"resources": {"core": {"remaining": 5000}}})
        match = re.fullmatch(r"/repos/([^/]+/[^/]+)(/.*)?", path)
        if match and match.group(1) in self.repos:
            repository, rest = match.group(1), match.group(2) or ""
            info = self.repos[repository]
            if method == "GET" and rest == "":
                return self._json(200, {"full_name": repository, "private": info["private"],
                                        "visibility": "private" if info["private"] else "public",
                                        "has_issues": info["has_issues"], "permissions": {"pull": True, "push": True}})
            if not info["has_issues"] and rest.startswith("/issues"):
                return self._json(410, {"message": "Issues are disabled for this repo"})
            if rest == "/issues" and method == "GET":
                return self._list(repository, query)
            if rest == "/issues" and method == "POST":
                payload = call["json"] or {}
                wanted = [x if isinstance(x, str) else x.get("name") for x in payload.get("labels", [])]
                number = self.seed(repository, payload.get("title", ""), payload.get("body", ""),
                                   labels=() if self.drop_create_labels else wanted, author=self._author_for(headers))
                return self._json(201, self._issue_json(repository, self.issues[(repository, number)]))
            one = re.fullmatch(r"/issues/(\d+)(/labels(?:/(.+))?)?", rest)
            if one:
                issue = self.issues.get((repository, int(one.group(1))))
                if issue is None:
                    return self._json(404, {"message": "Not Found"})
                if issue["deleted"]:
                    return self._json(410, {"message": "This issue was deleted"})
                if one.group(2) is None:
                    if method == "GET":
                        return self._json(200, self._issue_json(repository, issue))
                    if method == "PATCH":
                        payload = call["json"] or {}
                        for key in ("title", "body", "state", "state_reason"):
                            if key in payload:
                                issue[key] = payload[key]
                        if "labels" in payload:
                            issue["labels"] = [{"name": x if isinstance(x, str) else x.get("name")} for x in payload["labels"]]
                        if payload.get("state") == "open":
                            issue["state_reason"] = payload.get("state_reason")
                        return self._json(200, self._issue_json(repository, issue))
                else:
                    names = [x["name"] for x in issue["labels"]]
                    if method in ("POST", "PUT"):
                        wanted = [x if isinstance(x, str) else x.get("name") for x in (call["json"] or {}).get("labels", [])]
                        names = (names if method == "POST" else []) + [n for n in wanted if n not in names or method == "PUT"]
                    elif method == "DELETE" and one.group(3):
                        names = [n for n in names if n != one.group(3)]
                    elif method == "DELETE":
                        names = []
                    issue["labels"] = [{"name": n} for n in dict.fromkeys(names)]
                    return self._json(200, issue["labels"])
        if method == "GET" and path == "/search/issues":
            return self._search(query)
        return self._json(404, {"message": "Not Found"})

    def _list(self, repository, query):
        """이슈 목록. GitHub처럼 link 머리글로 쪽을 잇는다(F17 B1: 끝은 rel="next"가 없을 때)."""
        state = (query.get("state") or ["open"])[0]
        per_page = min(int((query.get("per_page") or ["30"])[0]), 100)
        page = int((query.get("page") or ["1"])[0])
        size = self.page_size or per_page
        items = [i for (repo, _), i in self.issues.items() if repo == repository and not i["deleted"]
                 and (state == "all" or i["state"] == state)]
        items.sort(key=lambda i: -i["number"])
        chunk = items[(page - 1) * size: page * size]
        last = max(1, -(-len(items) // size))
        more = page * size < len(items) or self.link_mode == "endless"

        def url(number, base=f"{API}/repos/{repository}/issues"):
            return f"{base}?state={state}&per_page={per_page}&page={number}"

        links = []
        if more:
            mode = self.link_mode
            if mode == "no_rel":
                return self._json(200, [self._issue_json(repository, i) for i in chunk], {"link": f"<{url(page + 1)}>"})
            if mode == "garbage":
                return self._json(200, [self._issue_json(repository, i) for i in chunk], {"link": "next page please"})
            if mode == "skip_page":
                links.append(f'<{url(page + 2)}>; rel="next"')
            elif mode in ("unquoted", "unquoted_mixed"):        # RFC 8288: rel 값은 따옴표 없이 올 수 있다(원장 K1)
                links.append(f'<{url(page + 1)}>; rel=next')
            elif mode in ("superscript_page", "fullwidth_page"):
                # page=N+1을 ASCII가 아닌 숫자로 쓴다. 위첨자(²³…)는 int()로도 못 읽고, 전각(２３…)은 int()가 읽는다.
                # 쪽마다 다음 번호를 그 숫자로 내므로, 이를 받아들이는 구현은 끝까지 넘겨 읽게 된다(옛 동작을 가려낸다).
                digits = "⁰¹²³⁴⁵⁶⁷⁸⁹" if mode == "superscript_page" else "０１２３４５６７８９"
                odd = quote(str(page + 1).translate(str.maketrans("0123456789", digits)))
                links.append(f'<{API}/repos/{repository}/issues?state={state}&per_page={per_page}&page={odd}>; rel="next"')
            elif mode == "no_page":
                links.append(f'<{API}/repos/{repository}/issues?state={state}&per_page={per_page}&after=Y3Vyc29yOnYy>; rel="next"')
            elif mode == "repositories_path":
                links.append(f'<{url(page + 1, f"{API}/repositories/424242/issues")}>; rel="next"')
            else:
                links.append(f'<{url(page + 1)}>; rel="next"')
            if mode not in ("endless", "unquoted"):
                links.append(f'<{url(last)}>; rel="last"')
        if page > 1:     # GitHub는 마지막 쪽에도 prev·first를 준다. link가 있다고 다음 쪽이 있는 것은 아니다.
            links.append(f'<{url(page - 1)}>; rel="prev"')
            links.append(f'<{url(1)}>; rel="first"')
        extra = {"link": ", ".join(links)} if links else {}
        return self._json(200, [self._issue_json(repository, i) for i in chunk], extra)

    def _search(self, query):
        words = (query.get("q") or [""])[0].split()
        repo = next((w.split(":", 1)[1] for w in words if w.startswith("repo:")), None)
        terms = [w.strip('"') for w in words if w.split(":", 1)[0] not in ("repo", "in", "is", "type", "state", "sort")]
        items = [self._issue_json(r, i) for (r, _), i in self.issues.items()
                 if (repo is None or r == repo) and not i["deleted"] and all(t in (i["body"] or "") for t in terms)]
        return self._json(200, {"total_count": len(items), "incomplete_results": False, "items": items})


# ---------------------------------------------------------------------------
# 공통 기반
# ---------------------------------------------------------------------------


class F16Case(IssueCase):
    REQUIRES = ()      # 기능 감지로 건너뛰지 않는다(필수 시험)
    GITHUB_ENV = {"MOA_GITHUB_ENABLED": "1", "MOA_GITHUB_REPOSITORY": REPO_NAME}
    WITH_TOKEN = True
    PRIVATE = False

    def setUp(self):
        require_f16(self)
        self.token = "ghp_" + secrets.token_urlsafe(27)        # 지어낸 토큰
        self.github = self.make_github()
        for name in GITHUB_VARS:
            self.addCleanup(_restore, name, os.environ.pop(name, None))
        os.environ.update(self.github_env())
        if self.WITH_TOKEN:
            os.environ["MOA_GITHUB_TOKEN"] = self.token
        self.responses = []
        self.credential_calls = 0
        self.credential_value = None
        super().setUp()

    def make_github(self):
        return FakeGitHub(self.token, private=self.PRIVATE)

    def github_env(self):
        return dict(self.GITHUB_ENV)

    def git_credentials(self):
        """가짜 Git Credential Manager. 계약: MOA_GITHUB_USE_GIT_CREDENTIALS=1로 명시했을 때만 쓰고 환경 토큰이 우선."""
        self.credential_calls += 1
        if isinstance(self.credential_value, Exception):
            raise self.credential_value
        return self.credential_value

    def app_options(self):
        # 쓰기 사이 간격(기본 1초)은 계약 밖의 구현 설정이라 0으로 둔다. 기대값에는 영향이 없다.
        return {"github_transport": self.github, "github_credentials": self.git_credentials, "github_write_interval": 0}

    # ---- 서버 다시 띄우기 ----
    def restart(self, **env):
        """환경을 바꿔 같은 데이터 폴더로 다시 띄운다. 로그인 세션은 그대로 붙인다(F16-A2: 설정은 앱을 만들 때 읽는다)."""
        self.server.close()
        for name, value in env.items():
            _restore(name, value)
        self.server = self.start_server(self.data_dir, **self.app_options())
        self.client = self.server.client
        if self.session_token:
            self.client.cookies.set("moa_session", self.session_token)

    def fresh(self, cookie=True):
        client = TestClient(self.server.address, raise_server_exceptions=False)
        if cookie and self.session_token:
            client.cookies.set("moa_session", self.session_token)
        return client

    # ---- 요청 ----
    def call(self, method, path, client=None, **kwargs):
        response = (client or self.client).request(method, path, **kwargs)
        self.assertNotIn(self.token, response.text, f"{method} {path} 응답에 토큰이 보입니다")
        for name, value in response.headers.items():
            self.assertNotIn(self.token, value, f"{method} {path} 응답 머리글 {name}에 토큰이 보입니다")
        self.responses.append(response)
        return response

    def integration(self):
        response = self.call("GET", "/api/integrations/github")
        self.assertEqual(response.status_code, OK, response.text[:300])
        body = response.json()
        self.assertEqual(set(body), INTEGRATION_KEYS)
        self.assertIs(type(body["enabled"]), bool)
        self.assertIs(type(body["available"]), bool)
        self.assertIn(body["visibility"], ("public", "private", None))
        self.assertIn(body["reason"], REASONS)
        self.assertIn(body["author_kind"], AUTHOR_KINDS, "계약 F17: author_kind는 app|user|null")
        return body

    def status(self, issue_id, client=None):
        response = self.call("GET", f"/api/issues/{issue_id}/github", client=client)
        self.assertEqual(response.status_code, OK, response.text[:300])
        self.assert_status_shape(response.json())
        return response.json()

    def assert_status_shape(self, body):
        self.assertEqual(set(body), STATUS_KEYS)
        self.assertIn(body["state"], STATES)
        self.assertTrue(body["number"] is None or type(body["number"]) is int)
        self.assertTrue(body["url"] is None or isinstance(body["url"], str))
        self.assertIn(body["remote_state"], (None, "open", "closed"))
        self.assertIn(body["remote_state_reason"], REMOTE_REASONS)
        self.assertIsInstance(body["title"], str)
        self.assertIsInstance(body["summary"], str)
        self.assertIs(type(body["needs_sync"]), bool)
        self.assertIn(body["error_code"], ERROR_CODES, "error_code는 계약의 값 가운데 하나(외부 응답 원문이 아님)")
        if body["synced_at"] is not None:
            parse_uploaded_at(body["synced_at"])

    def preview(self, issue_id, title, summary, **extra):
        return self.call("POST", f"/api/issues/{issue_id}/github/preview", json={"title": title, "summary": summary, **extra})

    def preview_ok(self, issue_id, title, summary):
        response = self.preview(issue_id, title, summary)
        self.assertEqual(response.status_code, OK, response.text[:300])
        body = response.json()
        self.assertEqual(set(body), PREVIEW_KEYS)
        self.assertIsInstance(body["preview_hash"], str)
        self.assertTrue(body["preview_hash"])
        self.assertIn(body["visibility"], ("public", "private", None))
        self.assertIn(body["desired_state"], ("open", "closed"))
        self.assertIn(body["desired_state_reason"], REMOTE_REASONS)
        self.assertIn(body["author_kind"], AUTHOR_KINDS, "계약 F17: author_kind는 app|user|null")
        return body

    def publish(self, issue_id, title, summary, preview_hash, client=None, **extra):
        payload = {"title": title, "summary": summary, "preview_hash": preview_hash, "confirm": True, **extra}
        return self.call("POST", f"/api/issues/{issue_id}/github/publish", client=client, json=payload)

    def publish_ok(self, issue_id, title, summary):
        preview = self.preview_ok(issue_id, title, summary)
        response = self.publish(issue_id, title, summary, preview["preview_hash"])
        self.assertEqual(response.status_code, OK, response.text[:300])
        self.assert_status_shape(response.json())
        return preview, response.json()

    def refresh(self, issue_id, **kwargs):
        return self.call("POST", f"/api/issues/{issue_id}/github/refresh", json={}, **kwargs)

    def sync(self, issue_id, payload=None, **kwargs):
        return self.call("POST", f"/api/issues/{issue_id}/github/sync", json={"confirm": True} if payload is None else payload, **kwargs)

    def assert_safe_error(self, response, statuses, label):
        self.assertIn(response.status_code, statuses if isinstance(statuses, tuple) else (statuses,), f"{label}: {response.text[:300]}")
        self.assert_error_shape(response, label)
        for marker in ("Bad credentials", "fake", self.token, "api.github.com", str(self.data_dir)):
            self.assertNotIn(marker, response.text, f"{label}: 오류 응답에 GitHub 본문·토큰·내부 경로가 보입니다")

    def original_issue(self, **fields):
        """원문에 지어낸 표지를 넣는다. 공개 쪽 전송에 하나라도 섞이면 실패한다."""
        self.sentinels = {
            "title": secret("원문제목"), "body": secret("원문본문"), "resolution": secret("처리메모"),
            "route": "#/calendar", "user_agent": secret("UA"),
        }
        issue = self.new_issue(title=self.sentinels["title"], body=self.sentinels["body"],
                               context={"route": self.sentinels["route"], "user_agent": self.sentinels["user_agent"],
                                        "viewport": "390x844", "theme": "dark"}, **fields)
        issue = self.patch_issue_ok(issue["id"], {"resolution": self.sentinels["resolution"]})
        attached = self.attach_ok(issue["id"], unique_png())
        self.sentinels["attachment"] = attached["attachments"][0]["id"]
        return attached

    def assert_no_originals(self, text, label):
        for name, value in getattr(self, "sentinels", {}).items():
            if name == "route":
                continue   # 짧은 공통 경로라 공개 글에 우연히 같을 수 있다(원문 표지 쪽으로 본다)
            self.assertNotIn(value, text, f"{label}: 원문({name})이 섞였습니다")
        for value in (self.USERNAME, self.PASSWORD, self.token, str(self.data_dir), "testserver"):
            self.assertNotIn(value, text, f"{label}: 계정·토큰·서버 정보가 섞였습니다")

    def outgoing_text(self):
        return "\n".join(c["body"].decode("utf-8", "replace") + " " + c["url"] for c in self.github.calls)

    def space_of(self):
        """이 DB의 공간 UUID를 등록 한 번으로 알아낸다(공개 본문 표지에서 읽는다)."""
        anchor = self.new_issue(title="표지 얻기")
        _, linked = self.publish_ok(anchor["id"], "표지 얻기", "요약")
        return MARKER.findall(self.github.remote(linked["number"])["body"])[0][0]

    def list_calls(self, since=0, repository=REPO_NAME):
        return [c for c in self.github.calls[since:] if c["method"] == "GET" and c["path"] == f"/repos/{repository}/issues"]

    def lose_create(self, issue_id, title="제목", summary="요약"):
        """생성 POST가 GitHub에서는 처리됐는데 응답이 끊긴 상태(unknown)를 만든다. 원격 번호를 돌려준다."""
        preview = self.preview_ok(issue_id, title, summary)
        self.github.fault("POST", rf"/repos/{REPO_NAME}/issues", "timeout_after")
        self.publish(issue_id, title, summary, preview["preview_hash"])
        self.assertEqual(self.status(issue_id)["state"], "unknown", "시험 전제: 응답 유실은 unknown")
        return max(n for (r, n) in self.github.issues if r == REPO_NAME)


def labels_of(issue):
    return sorted(x["name"] for x in issue["labels"])


def strip_marker(text):
    return MARKER.sub("", text or "").strip()


# ---------------------------------------------------------------------------
# 설정과 연동 상태
# ---------------------------------------------------------------------------


class DisabledTests(F16Case):
    GITHUB_ENV = {}

    def test_disabled_keeps_reports_working_and_sends_nothing(self):
        body = self.integration()
        self.assertEqual((body["enabled"], body["available"], body["reason"]), (False, False, "disabled"))
        self.assertIsNone(body["author_kind"], "계약 F17: 연동이 꺼져 있으면 author_kind는 null")
        issue = self.new_issue(title="꺼진 상태의 제보")
        state = self.status(issue["id"])
        self.assertEqual((state["state"], state["number"], state["url"], state["title"], state["summary"]),
                         ("unpublished", None, None, "", ""))
        self.assert_safe_error(self.preview(issue["id"], "공개 제목", "공개 요약"), 503, "꺼진 상태의 미리보기")
        self.assertEqual(self.github.calls, [], "꺼져 있으면 GitHub에 아무 요청도 하지 않는다")
        self.assertEqual(self.get_json(f"/api/issues/{issue['id']}")["title"], "꺼진 상태의 제보")

    def test_only_the_value_1_enables(self):
        """계약: MOA_GITHUB_ENABLED=1일 때만 활성화한다. 다른 값은 꺼진 것이다."""
        for value in ("0", "true", "yes", "on", "TRUE"):
            with self.subTest(value):
                self.github.calls.clear()
                self.restart(MOA_GITHUB_ENABLED=value, MOA_GITHUB_REPOSITORY=REPO_NAME)
                body = self.integration()
                self.assertEqual((body["enabled"], body["available"], body["reason"]), (False, False, "disabled"), value)
                self.assertEqual(self.github.calls, [], f"{value!r}로 GitHub에 요청했습니다")


class ConfigTests(F16Case):
    def test_ready_public_repository(self):
        body = self.integration()
        self.assertEqual(body, {"enabled": True, "available": True, "repository": REPO_NAME, "visibility": "public",
                                "reason": "ready", "author_kind": "user"})     # 계약 F17: 사용자 토큰은 user
        self.assertEqual(self.github.writes(), [], "상태 확인은 읽기 전용")
        for call in self.github.calls:
            self.assertEqual(call["origin"], API, "API 출처는 https://api.github.com 고정")
            self.assertIn(call["headers"].get("authorization"), (f"Bearer {self.token}", f"token {self.token}"))

    def test_invalid_repository_is_refused(self):
        for value in ("noslash", "a/b/c", "../escape", "a/ b", " /x", "owner/", "/repo"):
            with self.subTest(value):
                self.restart(MOA_GITHUB_REPOSITORY=value)
                body = self.integration()
                self.assertFalse(body["available"], f"{value!r}를 저장소로 받았습니다")
                self.assertIn(body["reason"], ("unconfigured",), value)
                issue = self.new_issue(title="저장소 설정 확인")
                self.assert_safe_error(self.preview(issue["id"], "제목", "요약"), 503, value)
                self.assertFalse([c for c in self.github.calls if value.strip("/") in c["path"]], "잘못된 저장소로 요청했습니다")

    def test_reasons_from_github_responses(self):
        cases = [
            ("authentication", lambda g: g.fault("GET", r"/repos/.*|/user", "status", times=99, code=401, body={"message": "Bad credentials"})),
            # 저장소 권한 없음만 본다. 계정 확인(GET /user) 자체의 403은 계약이 사유를 정하지 않아 섞지 않는다(F16-A12).
            ("permission", lambda g: g.fault("GET", r"/repos/.*", "status", times=99, code=403, body={"message": "fake forbidden"})),
            ("rate_limit", lambda g: g.fault("GET", r"/repos/.*|/user", "status", times=99, code=429, body={"message": "fake rate"})),
            ("unreachable", lambda g: g.fault("GET", r".*", "refused", times=99)),
        ]
        for reason, arrange in cases:
            with self.subTest(reason):
                self.github.faults.clear()
                arrange(self.github)
                self.restart()
                body = self.integration()
                self.assertEqual((body["available"], body["reason"]), (False, reason))
        self.github.faults.clear()
        self.github.repos[REPO_NAME]["has_issues"] = False
        self.restart()
        self.assertEqual(self.integration()["reason"], "issues_disabled")
        self.assertEqual(self.github.writes(), [])


class MissingTokenTests(F16Case):
    WITH_TOKEN = False

    def test_without_credentials_nothing_is_sent_with_auth(self):
        body = self.integration()
        self.assertFalse(body["available"])
        self.assertIn(body["reason"], ("unconfigured", "authentication"), "F16-A3: 자격 증명이 없을 때의 사유")
        self.assertIsNone(body["author_kind"], "계약 F17: 자격 증명 방식이 정해지지 않으면 author_kind는 null")
        self.assertEqual([c for c in self.github.calls if c["headers"].get("authorization")], [])
        self.assertEqual(self.credential_calls, 0, "MOA_GITHUB_USE_GIT_CREDENTIALS=1 없이는 Git 자격 증명을 읽지 않는다")
        issue = self.new_issue(title="자격 증명 없음")
        # 계약 49df35c: 미리보기는 로컬 준비 기능 → 200, visibility null, 자격 증명 없는 외부 요청을 보내지 않는다.
        before = len(self.github.calls)
        preview = self.preview_ok(issue["id"], "제목", "요약")
        self.assertIsNone(preview["visibility"], "자격 증명이 없으면 공개 범위를 모른다")
        self.assertIsNone(preview["author_kind"], "계약 F17: 자격 증명 방식이 정해지지 않으면 author_kind는 null")
        self.assertEqual(self.github.calls[before:], [], "자격 증명 없는 미리보기가 외부로 요청했습니다")
        # 실제 등록은 503, 외부 쓰기·전송 권한 획득 없음, 링크 상태 그대로.
        response = self.publish(issue["id"], "제목", "요약", preview["preview_hash"])
        self.assert_safe_error(response, 503, "자격 증명 없는 등록")
        self.assertEqual(self.github.writes(), [], "자격 증명 없이 외부에 썼습니다")
        self.assertEqual(self.credential_calls, 0)
        state = self.status(issue["id"])
        self.assertEqual((state["state"], state["number"]), ("unpublished", None), "권한 획득 전 거절은 링크 상태를 바꾸지 않는다")

    def test_sync_without_credentials_is_503_and_writes_nothing(self):
        """계약 49df35c: sync도 자격 증명이 없으면 503이고 외부 쓰기를 하지 않으며 기존 링크 상태를 바꾸지 않는다."""
        self.restart(MOA_GITHUB_TOKEN=self.token)          # 토큰으로 먼저 연결을 만든다
        issue = self.new_issue(title="연결 뒤 자격 증명 없음")
        _, linked = self.publish_ok(issue["id"], "제목", "요약")
        self.restart(MOA_GITHUB_TOKEN=None)                # 토큰 없이 다시 띄운다
        self.patch_issue_ok(issue["id"], {"status": "done"})
        before = self.status(issue["id"])
        writes = len(self.github.writes())
        response = self.sync(issue["id"])
        self.assert_safe_error(response, 503, "자격 증명 없는 동기화")
        self.assertEqual(len(self.github.writes()), writes, "자격 증명 없이 외부에 썼습니다")
        self.assertEqual(self.credential_calls, 0)
        after = self.status(issue["id"])
        self.assertEqual((after["state"], after["number"], after["url"]), (before["state"], before["number"], before["url"]),
                         "권한 획득 전 거절은 링크 상태를 바꾸지 않는다")
        self.assertEqual(after["number"], linked["number"])
        self.assertEqual(self.github.remote(linked["number"])["state"], "open", "원격 상태가 바뀌었습니다")


class GitCredentialTests(F16Case):
    """계약: MOA_GITHUB_USE_GIT_CREDENTIALS=1로 명시 활성화한 로컬 Git Credential Manager에서도 읽는다. 환경 토큰이 우선."""

    WITH_TOKEN = False
    GITHUB_ENV = {"MOA_GITHUB_ENABLED": "1", "MOA_GITHUB_REPOSITORY": REPO_NAME, "MOA_GITHUB_USE_GIT_CREDENTIALS": "1"}

    def test_explicit_git_credentials_are_used(self):
        self.credential_value = self.token
        self.restart()
        body = self.integration()
        self.assertEqual(body["reason"], "ready")
        self.assertEqual(body["author_kind"], "user", "계약 F17: GCM은 user")
        self.assertGreaterEqual(self.credential_calls, 1)
        self.assertTrue(self.github.calls)
        for call in self.github.calls:
            self.assertIn(call["headers"].get("authorization"), (f"Bearer {self.token}", f"token {self.token}"))

    def test_missing_or_broken_git_credentials_mean_no_credentials(self):
        for label, value in (("없음", None), ("빈 값", ""), ("도구 실패", RuntimeError("가짜 실패"))):
            with self.subTest(label):
                self.credential_value = value
                self.github.calls.clear()
                self.restart()
                body = self.integration()
                self.assertFalse(body["available"], label)
                self.assertIn(body["reason"], ("unconfigured", "authentication"), label)
                self.assertEqual([c for c in self.github.calls if c["headers"].get("authorization")], [], label)

    def test_only_the_value_1_turns_on_git_credentials(self):
        """계약: MOA_GITHUB_USE_GIT_CREDENTIALS=1로 명시 활성화했을 때만 Git 자격 증명을 읽는다."""
        self.credential_value = self.token
        for value in ("0", "true", "yes"):
            with self.subTest(value):
                self.credential_calls = 0
                self.github.calls.clear()
                self.restart(MOA_GITHUB_USE_GIT_CREDENTIALS=value)
                body = self.integration()
                self.assertFalse(body["available"], value)
                self.assertEqual(self.credential_calls, 0, f"{value!r}로 Git 자격 증명을 읽었습니다")
                self.assertEqual([c for c in self.github.calls if c["headers"].get("authorization")], [], value)

    def test_environment_token_wins(self):
        self.credential_value = "ghp_" + secrets.token_urlsafe(27)    # 다른 가짜 값
        self.restart(MOA_GITHUB_TOKEN=self.token)
        self.assertEqual(self.integration()["reason"], "ready")
        for call in self.github.calls:
            self.assertNotIn(self.credential_value, call["headers"].get("authorization", ""), "환경 토큰이 우선")


class PrivateRepositoryTests(F16Case):
    PRIVATE = True

    def test_private_visibility_is_shown(self):
        body = self.integration()
        self.assertEqual((body["available"], body["visibility"]), (True, "private"))
        issue = self.new_issue(title="비공개 저장소")
        self.assertEqual(self.preview_ok(issue["id"], "공개 제목", "요약")["visibility"], "private")


# ---------------------------------------------------------------------------
# 상태·미리보기
# ---------------------------------------------------------------------------


class PreviewTests(F16Case):
    def test_unpublished_defaults_and_get_writes_nothing(self):
        issue = self.original_issue()
        state = self.status(issue["id"])
        self.assertEqual({k: state[k] for k in ("state", "number", "url", "remote_state", "remote_state_reason", "title",
                                                "summary", "error_code", "synced_at")},
                         {"state": "unpublished", "number": None, "url": None, "remote_state": None,
                          "remote_state_reason": None, "title": "", "summary": "", "error_code": None, "synced_at": None},
                         "공개 입력의 초기값은 빈 값이고 원문을 복사하지 않는다")
        self.assertEqual(self.github.writes(), [])

    def test_validation(self):
        issue = self.new_issue(title="검증")
        cases = [
            ("빈 제목", {"title": "", "summary": "요약"}), ("공백 제목", {"title": "   ", "summary": "요약"}),
            ("121자 제목", {"title": "가" * 121, "summary": "요약"}), ("빈 요약", {"title": "제목", "summary": ""}),
            ("공백 요약", {"title": "제목", "summary": " \n "}), ("5001자 요약", {"title": "제목", "summary": "가" * 5001}),
            ("모르는 키", {"title": "제목", "summary": "요약", "extra": 1}),
            ("저장소 바꾸기", {"title": "제목", "summary": "요약", "repository": OTHER_REPO}),
            ("주소 바꾸기", {"title": "제목", "summary": "요약", "url": "https://elsewhere.invalid"}),
            ("문자열 아님", {"title": 5, "summary": "요약"}),
        ]
        for label, payload in cases:
            with self.subTest(label):
                response = self.call("POST", f"/api/issues/{issue['id']}/github/preview", json=payload)
                self.assert_safe_error(response, 422, label)
        self.assert_safe_error(self.call("POST", f"/api/issues/{issue['id']}/github/preview", content=b"not json",
                                         headers={"Content-Type": "application/json"}), 422, "JSON 아님")
        self.preview_ok(issue["id"], "  " + "가" * 120 + "  ", "  " + "나" * 5000 + "  ")   # trim 뒤 한도 안
        self.assertEqual(self.github.writes(), [])

    def test_preview_has_only_the_public_text_and_version(self):
        issue = self.original_issue()
        public_title, public_summary = secret("공개제목"), secret("공개요약") + "\n기술 설명 두 번째 줄"
        preview = self.preview_ok(issue["id"], f"  {public_title}  ", public_summary)
        self.assertEqual(preview["author_kind"], "user", "계약 F17: 사용자 토큰 방식의 미리보기 게시자")
        self.assertEqual(preview["title"], public_title, "공개 제목은 trim한 값")
        self.assertEqual(preview["repository"], REPO_NAME)
        self.assertIn(public_summary.strip(), preview["body"])
        self.assertIn(repo_version(), preview["body"], "공개된 앱 버전")
        self.assert_no_originals(json.dumps(preview, ensure_ascii=False), "미리보기")
        self.assertEqual((preview["desired_state"], preview["desired_state_reason"]), ("open", None))
        state = self.status(issue["id"])
        self.assertEqual((state["state"], state["title"], state["summary"]), ("unpublished", "", ""),
                         "미리보기는 공개 입력을 저장하지 않는다")
        self.assertEqual(self.github.writes(), [], "미리보기는 GitHub에 쓰지 않는다")

    def test_desired_state_follows_local_status(self):
        issue = self.new_issue(title="상태 대응")
        for status, expected in (("in_progress", ("open", None)), ("question", ("open", None)),
                                 ("done", ("closed", "completed")),
                                 ("wontfix", ("closed", "not_planned")), ("open", ("open", None))):
            with self.subTest(status):
                self.patch_issue_ok(issue["id"], {"status": status})
                preview = self.preview_ok(issue["id"], "제목", "요약")
                self.assertEqual((preview["desired_state"], preview["desired_state_reason"]), expected)

    def test_hash_is_stable_and_follows_inputs(self):
        issue = self.new_issue(title="해시")
        first = self.preview_ok(issue["id"], "제목", "요약")["preview_hash"]
        self.assertEqual(self.preview_ok(issue["id"], "제목", "요약")["preview_hash"], first, "같은 입력이면 같은 해시")
        changed = {
            "요약": self.preview_ok(issue["id"], "제목", "요약 바뀜")["preview_hash"],
            "제목": self.preview_ok(issue["id"], "제목 바뀜", "요약")["preview_hash"],
        }
        self.patch_issue_ok(issue["id"], {"status": "done"})
        changed["상태"] = self.preview_ok(issue["id"], "제목", "요약")["preview_hash"]
        self.patch_issue_ok(issue["id"], {"status": "open", "kind": "request"})
        changed["종류"] = self.preview_ok(issue["id"], "제목", "요약")["preview_hash"]
        for label, value in changed.items():
            self.assertNotEqual(value, first, f"{label}이 바뀌었는데 해시가 같습니다")


# ---------------------------------------------------------------------------
# 등록
# ---------------------------------------------------------------------------


class PublishTests(F16Case):
    def test_confirm_and_stale_hash_write_nothing(self):
        issue = self.new_issue(title="확인")
        preview = self.preview_ok(issue["id"], "제목", "요약")
        path = f"/api/issues/{issue['id']}/github/publish"
        base = {"title": "제목", "summary": "요약", "preview_hash": preview["preview_hash"]}
        for label, payload in (("confirm 없음", base), ("confirm false", {**base, "confirm": False}),
                               ("confirm 문자열", {**base, "confirm": "true"}), ("confirm 1", {**base, "confirm": 1}),
                               ("저장소 바꾸기", {**base, "confirm": True, "repository": OTHER_REPO}),
                               ("모르는 키", {**base, "confirm": True, "body": "원문 넣기"})):
            with self.subTest(label):
                self.assert_safe_error(self.call("POST", path, json=payload), 422, label)
        self.assert_safe_error(self.publish(issue["id"], "제목", "요약 바뀜", preview["preview_hash"]), 409, "입력이 미리보기와 다름")
        self.patch_issue_ok(issue["id"], {"status": "in_progress"})
        self.patch_issue_ok(issue["id"], {"status": "done"})
        self.assert_safe_error(self.publish(issue["id"], "제목", "요약", preview["preview_hash"]), 409, "상태가 바뀐 낡은 해시")
        self.assertEqual(self.github.writes(), [], "확인 누락·불일치는 외부 쓰기를 하지 않는다")
        self.assertEqual(self.status(issue["id"])["state"], "unpublished")

    def test_publish_sends_only_the_public_summary(self):
        issue = self.original_issue()
        before = self.get_json(f"/api/issues/{issue['id']}")
        title, summary = secret("공개제목"), secret("공개요약")
        preview, state = self.publish_ok(issue["id"], title, summary)
        creates = self.github.creates()
        self.assertEqual(len(creates), 1, "등록은 POST 한 번")
        sent = creates[0]["json"]
        self.assertEqual(sent["title"], title)
        self.assertEqual(strip_marker(sent["body"]), strip_marker(preview["body"]), "보낸 공개 내용이 미리보기와 같아야 한다")
        markers = MARKER.findall(sent["body"])
        self.assertEqual(len(markers), 1, "공개 본문 끝에 대응 표지 하나")
        uuid.UUID(markers[0][0])
        self.assertEqual(int(markers[0][1]), issue["id"])
        self.assertTrue(sent["body"].rstrip().endswith("-->"), "표지는 본문 끝")
        self.assertIn("bug", [x if isinstance(x, str) else x["name"] for x in sent.get("labels", [])])
        self.assertEqual(creates[0]["origin"], API)
        self.assertIn(creates[0]["headers"].get("authorization"), (f"Bearer {self.token}", f"token {self.token}"))
        self.assert_no_originals(self.outgoing_text(), "GitHub로 보낸 요청")
        number = max(n for (r, n) in self.github.issues if r == REPO_NAME)
        self.assertEqual((state["state"], state["number"], state["url"], state["remote_state"], state["title"], state["summary"],
                          state["error_code"], state["repository"]),
                         ("published", number, f"https://github.com/{REPO_NAME}/issues/{number}", "open", title, summary, None,
                          REPO_NAME))
        self.assertIsNotNone(state["synced_at"])
        self.assertEqual(self.status(issue["id"]), state)
        self.assertEqual(self.get_json(f"/api/issues/{issue['id']}"), before, "기존 Issue 응답은 바뀌지 않는다")

    def test_request_kind_uses_enhancement(self):
        issue = self.new_issue(kind="request", title="요청")
        self.publish_ok(issue["id"], "기능 요청 공개 제목", "요약")
        labels = [x if isinstance(x, str) else x["name"] for x in self.github.creates()[0]["json"].get("labels", [])]
        self.assertIn("enhancement", labels)
        self.assertNotIn("bug", labels)

    def test_known_link_updates_the_same_issue(self):
        issue = self.new_issue(title="다시 공개")
        _, first = self.publish_ok(issue["id"], "처음 제목", "처음 요약")
        second_preview, second = self.publish_ok(issue["id"], "고친 제목", "고친 요약")
        self.assertEqual(len(self.github.creates()), 1, "알려진 링크는 다시 생성하지 않는다")
        self.assertEqual(second["number"], first["number"])
        remote = self.github.remote(first["number"])
        self.assertEqual(remote["title"], "고친 제목")
        self.assertEqual(strip_marker(remote["body"]), strip_marker(second_preview["body"]))
        self.assertEqual(len(MARKER.findall(remote["body"])), 1, "표지는 그대로 하나")
        self.assertEqual((second["title"], second["summary"]), ("고친 제목", "고친 요약"))


# ---------------------------------------------------------------------------
# 상태 반영·원격 확인
# ---------------------------------------------------------------------------


class SyncRefreshTests(F16Case):
    def test_sync_needs_a_link_and_confirm(self):
        issue = self.new_issue(title="반영")
        self.assert_safe_error(self.sync(issue["id"]), 409, "미등록 반영")
        self.publish_ok(issue["id"], "제목", "요약")
        for label, payload in (("confirm 없음", {}), ("confirm false", {"confirm": False}), ("모르는 키", {"confirm": True, "x": 1})):
            with self.subTest(label):
                self.assert_safe_error(self.sync(issue["id"], payload), 422, label)

    def test_sync_sends_only_state_and_kind_and_keeps_other_labels(self):
        issue = self.original_issue()
        _, state = self.publish_ok(issue["id"], "공개 제목", "공개 요약")
        number = state["number"]
        self.github.remote(number)["labels"].append({"name": "triage"})     # GitHub에서 누가 붙인 라벨
        writes_before = len(self.github.writes())
        self.patch_issue_ok(issue["id"], {"status": "done"})
        self.assertEqual(len(self.github.writes()), writes_before, "로컬 상태 변경만으로 외부 쓰기를 하지 않는다")
        self.assertTrue(self.status(issue["id"])["needs_sync"], "F16-A4: 로컬 상태가 반영 전이면 needs_sync")
        response = self.sync(issue["id"])
        self.assertEqual(response.status_code, OK, response.text[:300])
        remote = self.github.remote(number)
        self.assertEqual((remote["state"], remote["state_reason"]), ("closed", "completed"))
        self.assertEqual(labels_of(remote), ["bug", "triage"], "다른 GitHub 라벨은 보존")
        for call in self.github.writes()[writes_before:]:
            payload = call["json"] if isinstance(call["json"], dict) else {}
            self.assertLessEqual(set(payload) - {"labels"}, {"state", "state_reason"}, "상태 반영은 상태·종류만")
            self.assertNotIn("공개 제목", call["body"].decode("utf-8", "replace"))
        self.assertEqual(self.github.creates().__len__(), 1)
        self.assert_no_originals(self.outgoing_text(), "상태 반영")
        self.assertFalse(self.status(issue["id"])["needs_sync"])
        self.patch_issue_ok(issue["id"], {"status": "wontfix", "kind": "request"})
        self.assertEqual(self.sync(issue["id"]).status_code, OK)
        remote = self.github.remote(number)
        self.assertEqual((remote["state"], remote["state_reason"]), ("closed", "not_planned"))
        self.assertEqual(labels_of(remote), ["enhancement", "triage"])
        self.patch_issue_ok(issue["id"], {"status": "open"})
        self.assertEqual(self.sync(issue["id"]).status_code, OK)
        self.assertEqual(self.github.remote(number)["state"], "open")

    def test_question_maps_to_open(self):
        """F38: 확인 필요(question)는 GitHub에서 열린 채로 둔다."""
        issue = self.new_issue(title="되묻기 대응")
        _, state = self.publish_ok(issue["id"], "제목", "요약")
        number = state["number"]
        self.patch_issue_ok(issue["id"], {"status": "question"})
        self.assertFalse(self.status(issue["id"])["needs_sync"], "열림과 같은 GitHub 상태라 반영할 것이 없다")
        self.patch_issue_ok(issue["id"], {"status": "done"})
        self.assertEqual(self.sync(issue["id"]).status_code, OK)
        self.assertEqual(self.github.remote(number)["state"], "closed")
        self.patch_issue_ok(issue["id"], {"status": "question"})
        self.assertTrue(self.status(issue["id"])["needs_sync"])
        self.assertEqual(self.sync(issue["id"]).status_code, OK)
        self.assertEqual(self.github.remote(number)["state"], "open")
        self.assertFalse(self.status(issue["id"])["needs_sync"])

    def test_refresh_reads_remote_without_touching_local(self):
        issue = self.new_issue(title="원격 확인")
        _, state = self.publish_ok(issue["id"], "제목", "요약")
        remote = self.github.remote(state["number"])
        remote["state"], remote["state_reason"] = "closed", "completed"
        writes_before = len(self.github.writes())
        response = self.refresh(issue["id"])
        self.assertEqual(response.status_code, OK, response.text[:300])
        self.assertEqual((response.json()["remote_state"], response.json()["remote_state_reason"]), ("closed", "completed"))
        self.assertEqual(self.get_json(f"/api/issues/{issue['id']}")["status"], "open", "원격 상태가 로컬을 덮지 않는다")
        self.assertEqual(len(self.github.writes()), writes_before, "확인은 GET만")

    def test_refresh_does_not_create_unpublished(self):
        issue = self.new_issue(title="미등록 확인")
        response = self.refresh(issue["id"])
        self.assertIn(response.status_code, (OK, 409), response.text[:300])
        self.assertEqual(self.github.creates(), [])
        self.assertEqual(self.status(issue["id"])["state"], "unpublished")


# ---------------------------------------------------------------------------
# 미확인·중복·동시
# ---------------------------------------------------------------------------


class UnknownAndDuplicateTests(F16Case):
    def preview_hash(self, issue_id, title="제목", summary="요약"):
        return self.preview_ok(issue_id, title, summary)["preview_hash"]

    def test_lost_create_response_becomes_unknown_and_is_recovered_by_marker(self):
        issue = self.new_issue(title="응답 유실")
        self.github.fault("POST", rf"/repos/{REPO_NAME}/issues", "timeout_after")
        response = self.publish(issue["id"], "제목", "요약", self.preview_hash(issue["id"]))
        self.assert_safe_error(response, 504, "생성 뒤 응답 유실")
        lost = self.status(issue["id"])
        self.assertEqual(lost["state"], "unknown")
        self.assertIn(lost["error_code"], ("timeout", "unknown"))
        self.assert_safe_error(self.publish(issue["id"], "제목", "요약", self.preview_hash(issue["id"])), 409, "미확인 상태에서 다시 등록")
        self.assertEqual(len(self.github.creates()), 1, "같은 생성을 맹목적으로 다시 POST하지 않는다")
        recovered = self.refresh(issue["id"])
        self.assertEqual(recovered.status_code, OK, recovered.text[:300])
        number = max(n for (r, n) in self.github.issues if r == REPO_NAME)
        self.assertEqual((recovered.json()["state"], recovered.json()["number"]), ("published", number))
        self.assertEqual(len(self.github.creates()), 1)

    def test_5xx_after_create_is_unknown(self):
        issue = self.new_issue(title="5xx")
        self.github.fault("POST", rf"/repos/{REPO_NAME}/issues", "status_after", code=502)
        self.assert_safe_error(self.publish(issue["id"], "제목", "요약", self.preview_hash(issue["id"])), 502, "생성 뒤 5xx")
        self.assertEqual(self.status(issue["id"])["state"], "unknown")
        self.assertEqual(self.refresh(issue["id"]).json()["state"], "published")
        self.assertEqual(len(self.github.creates()), 1)

    def test_unknown_without_remote_stays_unknown(self):
        issue = self.new_issue(title="안 만들어진 미확인")
        self.github.fault("POST", rf"/repos/{REPO_NAME}/issues", "timeout_before")
        self.assert_safe_error(self.publish(issue["id"], "제목", "요약", self.preview_hash(issue["id"])), 504, "생성 전 시간 초과")
        for _ in range(2):
            response = self.refresh(issue["id"])
            self.assertIn(response.status_code, (OK, 409), response.text[:300])
            self.assertEqual(self.status(issue["id"])["state"], "unknown", "찾지 못해도 unknown 유지")
        self.assertEqual(len(self.github.creates()), 1, "자동 재생성하지 않는다")

    def test_marker_on_a_later_page_wins_and_pull_requests_are_ignored(self):
        anchor = self.new_issue(title="표지 얻기")
        _, linked = self.publish_ok(anchor["id"], "표지 얻기", "요약")
        space = MARKER.findall(self.github.remote(linked["number"])["body"])[0][0]
        target = self.new_issue(title="복구 대상")
        self.github.fault("POST", rf"/repos/{REPO_NAME}/issues", "timeout_before")
        self.publish(target["id"], "복구", "요약", self.preview_hash(target["id"], "복구"))
        self.assertEqual(self.status(target["id"])["state"], "unknown")
        real = self.github.seed(REPO_NAME, "복구", f"요약\n<!-- maemaemoa:{space}:{target['id']} -->", state="closed",
                                state_reason="completed")
        for index in range(230):
            self.github.seed(REPO_NAME, f"다른 글 {index}", "관계없음")
        self.github.seed(REPO_NAME, "PR", f"<!-- maemaemoa:{space}:{target['id']} -->", pull_request=True)
        response = self.refresh(target["id"])
        self.assertEqual(response.status_code, OK, response.text[:300])
        self.assertEqual((response.json()["state"], response.json()["number"]), ("published", real),
                         "closed 포함·여러 쪽을 보고 PR은 뺀다")
        self.assertEqual(len(self.github.creates()), 2)

    def test_existing_marker_before_first_publish_is_linked_not_duplicated(self):
        anchor = self.new_issue(title="표지 얻기")
        _, linked = self.publish_ok(anchor["id"], "표지 얻기", "요약")
        space = MARKER.findall(self.github.remote(linked["number"])["body"])[0][0]
        target = self.new_issue(title="이미 원격에 있음")
        existing = self.github.seed(REPO_NAME, "예전에 만든 글", f"요약\n<!-- maemaemoa:{space}:{target['id']} -->")
        response = self.publish(target["id"], "제목", "요약", self.preview_hash(target["id"]))
        self.assertIn(response.status_code, (OK, 409), response.text[:300])
        self.assertEqual(len(self.github.creates()), 1, "생성 전에 원격 표지를 확인한다(F16-A5)")
        if response.status_code == OK:
            self.assertEqual(response.json()["number"], existing)

    FOREIGN = {"login": "someone-else-synthetic", "id": 123456789}     # 다른 작성자(지어낸 값)

    def test_foreign_author_marker_is_not_trusted_on_refresh(self):
        """계약 67946ad: 다른 작성자가 같은 표지를 쓴 이슈는 연결·덮어쓰기하지 않고, 확인 필요로 알린다(새 생성도 멈춤)."""
        space = self.space_of()
        target = self.new_issue(title="위조 표지 대상")
        self.github.fault("POST", rf"/repos/{REPO_NAME}/issues", "timeout_before")
        self.publish(target["id"], "제목", "요약", self.preview_hash(target["id"]))
        self.assertEqual(self.status(target["id"])["state"], "unknown")
        forged = self.github.seed(REPO_NAME, "남이 쓴 글", f"요약\n\n<!-- maemaemoa:{space}:{target['id']} -->", author=self.FOREIGN)
        before = dict(self.github.remote(forged))
        writes = len(self.github.writes())
        response = self.refresh(target["id"])
        self.assert_safe_error(response, 409, "다른 작성자의 같은 표지(복구)")
        state = self.status(target["id"])
        self.assertNotEqual(state["number"], forged, "다른 작성자의 이슈에 연결했습니다")
        self.assertNotEqual(state["state"], "published")
        self.assertEqual(len(self.github.writes()), writes, "다른 작성자의 이슈를 덮어쓰거나 새로 만들었습니다")
        self.assertEqual(self.github.remote(forged), before)

    def test_foreign_author_marker_stops_the_first_publish(self):
        space = self.space_of()
        target = self.new_issue(title="첫 등록 전 위조 표지")
        forged = self.github.seed(REPO_NAME, "남이 쓴 글", f"요약\n\n<!-- maemaemoa:{space}:{target['id']} -->", author=self.FOREIGN)
        creates = len(self.github.creates())
        response = self.publish(target["id"], "제목", "요약", self.preview_hash(target["id"]))
        self.assert_safe_error(response, 409, "다른 작성자의 같은 표지(첫 등록)")
        self.assertEqual(len(self.github.creates()), creates, "새 생성도 멈춘다")
        self.assertFalse([c for c in self.github.writes() if c["path"].endswith(f"/issues/{forged}")], "다른 작성자의 이슈를 고쳤습니다")
        state = self.status(target["id"])
        self.assertNotEqual(state["state"], "published")
        self.assertIsNone(state["number"])

    def test_refused_before_sending_is_failed_not_unknown(self):
        """계약이 unknown으로 정한 것은 보낸 뒤의 끊김·5xx·시간 초과·종료다. 보내기 전에 거부됐으면 만들어지지 않았다(F16-A10)."""
        issue = self.new_issue(title="보내기 전 거부")
        self.github.fault("POST", rf"/repos/{REPO_NAME}/issues", "refused")
        response = self.publish(issue["id"], "제목", "요약", self.preview_hash(issue["id"]))
        self.assert_safe_error(response, (502, 503), "보내기 전 거부")
        refused = self.status(issue["id"])
        self.assertEqual((refused["state"], refused["error_code"]), ("failed", "unreachable"))
        self.assertEqual(self.github.remote(1), None, "시험 전제: 원격에 아무것도 없음")
        retry = self.publish(issue["id"], "제목", "요약", self.preview_hash(issue["id"]))
        self.assertEqual(retry.status_code, OK, f"실패 뒤 사용자가 다시 등록할 수 있다: {retry.text[:200]}")
        self.assertEqual(retry.json()["state"], "published")
        self.assertEqual(len([n for (r, n) in self.github.issues if r == REPO_NAME]), 1, "원격에는 하나만")

    def test_list_failure_stops_new_creation(self):
        issue = self.new_issue(title="목록 실패")
        self.github.fault("GET", rf"/repos/{REPO_NAME}/issues|/search/issues", "status", times=99, code=500)
        response = self.publish(issue["id"], "제목", "요약", self.preview_hash(issue["id"]))
        self.assert_safe_error(response, (502, 503), "생성 전 조회 실패")
        self.assertEqual(self.github.creates(), [], "조회가 실패하면 새 생성을 중지한다")
        self.assertNotEqual(self.status(issue["id"])["state"], "published")

    def test_concurrent_publish_posts_once(self):
        issue = self.new_issue(title="동시")
        hashed = self.preview_hash(issue["id"])
        entered, release = self.github.hold("POST", rf"/repos/{REPO_NAME}/issues")
        results = {}
        worker = threading.Thread(target=lambda: results.setdefault("first", self.publish(issue["id"], "제목", "요약", hashed,
                                                                                         client=self.fresh())))
        worker.start()
        try:
            self.assertTrue(entered.wait(20), "시험 전제: 첫 등록이 GitHub 요청까지 가야 함")
            second = self.publish(issue["id"], "제목", "요약", hashed, client=self.fresh())
            self.assert_safe_error(second, 409, "전송 중 두 번째 등록")
            self.assertEqual(self.status(issue["id"])["state"], "sending", "거절된 요청이 진행 중인 전송의 상태를 덮지 않는다")
        finally:
            release.set()
            worker.join(30)
        self.assertEqual(results["first"].status_code, OK, results["first"].text[:300])
        self.assertEqual(len(self.github.creates()), 1, "동시 요청은 중복 POST를 보내지 않는다")

    def test_other_database_with_the_same_id_is_a_different_issue(self):
        issue = self.new_issue(title="첫 DB의 1번")
        _, first = self.publish_ok(issue["id"], "첫 DB", "요약")
        other_dir = self.new_data_dir()
        other = self.start_server(other_dir, **self.app_options())
        client = TestClient(other.address, raise_server_exceptions=False)
        self.assertTrue(self.setup_owner(client=client).is_success)
        mine = client.post("/api/issues", json={"kind": "bug", "title": "둘째 DB의 1번"}).json()
        self.assertEqual(mine["id"], issue["id"], "시험 전제: 두 DB에서 같은 로컬 번호")
        preview = client.post(f"/api/issues/{mine['id']}/github/preview", json={"title": "둘째 DB", "summary": "요약"}).json()
        response = client.post(f"/api/issues/{mine['id']}/github/publish", json={"title": "둘째 DB", "summary": "요약",
                                                                                  "preview_hash": preview["preview_hash"], "confirm": True})
        self.assertEqual(response.status_code, OK, response.text[:300])
        self.assertNotEqual(response.json()["number"], first["number"], "다른 DB의 같은 번호를 같은 건으로 보지 않는다")
        spaces = {MARKER.findall(self.github.remote(n)["body"])[0][0] for n in (first["number"], response.json()["number"])}
        self.assertEqual(len(spaces), 2, "DB 공간 UUID가 서로 다르다")
        self.assertEqual(len(self.github.creates()), 2)

    def test_restart_turns_unfinished_sending_into_unknown(self):
        issue = self.new_issue(title="재시작")
        hashed = self.preview_hash(issue["id"])
        entered, release = self.github.hold("POST", rf"/repos/{REPO_NAME}/issues")
        worker = threading.Thread(target=lambda: self.publish(issue["id"], "제목", "요약", hashed, client=self.fresh()))
        worker.start()
        try:
            self.assertTrue(entered.wait(20))
            second = self.start_server(self.data_dir, **self.app_options())     # 같은 DB로 새로 시작(F16-A6: 재시작 흉내)
            client = TestClient(second.address, raise_server_exceptions=False)
            client.cookies.set("moa_session", self.session_token)
            seen = client.get(f"/api/issues/{issue['id']}/github")
            self.assertEqual(seen.json()["state"], "unknown", "재시작 때 끝나지 않은 sending은 unknown")
            again = client.post(f"/api/issues/{issue['id']}/github/publish",
                                json={"title": "제목", "summary": "요약", "preview_hash": hashed, "confirm": True})
            self.assertEqual(again.status_code, 409, again.text[:300])
        finally:
            release.set()
            worker.join(30)
        self.assertEqual(len(self.github.creates()), 1)


# ---------------------------------------------------------------------------
# F17 "F16 공통 수정"(모든 방식): 목록 끝은 link 머리글(B1), 생성 응답 라벨 보강(F3)
# 아래 두 묶음은 사용자 토큰 방식으로 여기서 돌고, 앱 방식으로 test_f17_github_app.py에서 한 번 더 돈다.
# ---------------------------------------------------------------------------


def page_of(call):
    return int((call["query"].get("page") or ["1"])[0])


class ListEndChecks:
    """계약 F17: 목록의 끝은 응답 link에 rel="next"가 없을 때다. 쪽 길이로 판정하지 않는다. 다음 쪽은 page=N+1로 요청하고
    next URL은 따라가지 않는다. next URL의 page가 N+1이 아니거나 rel을 읽을 수 없으면 invalid_response로 멈춘다(생성 없음).
    상한 10쪽은 그대로다."""

    def assert_stopped_without_create(self, response, creates, label, code="invalid_response"):
        self.assert_safe_error(response, 502, label)
        self.assertEqual(len(self.github.creates()), creates, f"{label}: 새로 만들었습니다")
        return self.status_after_stop(label, code)

    def status_after_stop(self, label, code):
        state = self.status(self.target["id"])
        self.assertIn(state["state"], ("failed", "unpublished"), f"{label}: 보내지 않았으므로 published·unknown이 아니다")
        self.assertIsNone(state["number"], label)
        if code:
            self.assertEqual(state["error_code"], code, label)
        return state

    def test_short_middle_page_with_next_is_followed(self):
        """중간 쪽이 100개보다 짧아도 rel="next"가 있으면 다음 쪽까지 본다(복구가 다음 쪽의 표지를 찾는다)."""
        target = self.new_issue(title="짧은 쪽 뒤의 표지")
        lost = self.lose_create(target["id"])
        for index in range(5):     # 더 새 글(같은 게시 계정, 표지 없음)이 앞쪽을 채운다
            self.github.seed(REPO_NAME, f"다른 글 {index}", "관계없음", author=self.github.poster())
        self.github.page_size = 2
        before = len(self.github.calls)
        response = self.refresh(target["id"])
        self.assertEqual(response.status_code, OK, response.text[:300])
        self.assertEqual((response.json()["state"], response.json()["number"]), ("published", lost),
                         "짧은 쪽에서 멈추지 않고 rel=next를 따라 다음 쪽의 표지를 찾는다")
        pages = [page_of(c) for c in self.list_calls(before)]
        self.assertEqual(pages, list(range(1, len(pages) + 1)), "다음 쪽은 page=N+1로 차례로 요청한다")
        self.assertGreaterEqual(len(pages), 3, "표지는 셋째 쪽에 있다")
        self.assertEqual(len(self.github.creates()), 1, "복구는 다시 만들지 않는다")

    def test_first_publish_reads_past_short_pages(self):
        """첫 등록 전 표지 대조도 짧은 쪽에서 끝내지 않는다. 다음 쪽의 내 표지를 보면 새로 만들지 않는다(F16-A5)."""
        space = self.space_of()
        self.target = target = self.new_issue(title="셋째 쪽에 이미 있음")
        author = self.github.poster()
        existing = self.github.seed(REPO_NAME, "예전 글", f"요약\n\n<!-- maemaemoa:{space}:{target['id']} -->", author=author)
        for index in range(5):
            self.github.seed(REPO_NAME, f"다른 글 {index}", "관계없음", author=author)
        self.github.page_size = 2
        preview = self.preview_ok(target["id"], "제목", "요약")
        creates = len(self.github.creates())
        response = self.publish(target["id"], "제목", "요약", preview["preview_hash"])
        self.assertIn(response.status_code, (OK, 409), response.text[:300])
        self.assertEqual(len(self.github.creates()), creates, "짧은 쪽 뒤에 있는 표지를 못 보고 새로 만들었습니다")
        if response.status_code == OK:
            self.assertEqual(response.json()["number"], existing)

    def test_full_page_without_next_is_the_end(self):
        """link 머리글이 없는 한 쪽짜리 목록은 끝이다. 쪽이 꽉 차도(100개) 다음 쪽을 요청하지 않는다."""
        author = self.github.poster()
        for index in range(100):
            self.github.seed(REPO_NAME, f"다른 글 {index}", "관계없음", author=author)
        self.github.page_size = 100
        self.target = target = self.new_issue(title="꽉 찬 한 쪽")
        preview = self.preview_ok(target["id"], "제목", "요약")
        before = len(self.github.calls)
        response = self.publish(target["id"], "제목", "요약", preview["preview_hash"])
        self.assertEqual(response.status_code, OK, response.text[:300])
        self.assertEqual([page_of(c) for c in self.list_calls(before)], [1], "rel=next가 없으면 끝이다(쪽 길이로 판정하지 않음)")
        self.assertEqual(len(self.github.creates()), 1)
        self.assertEqual(response.json()["state"], "published")

    def test_ten_page_cap_stops_creation(self):
        """next가 남은 채 10쪽에 닿으면 생성하지 않고 멈춘다."""
        author = self.github.poster()
        for index in range(3):
            self.github.seed(REPO_NAME, f"다른 글 {index}", "관계없음", author=author)
        self.github.page_size = 1
        self.github.link_mode = "endless"
        self.target = target = self.new_issue(title="끝없는 목록")
        preview = self.preview_ok(target["id"], "제목", "요약")
        before = len(self.github.calls)
        response = self.publish(target["id"], "제목", "요약", preview["preview_hash"])
        self.assertNotEqual(response.status_code, OK, response.text[:300])
        self.assert_error_shape(response, "10쪽 상한")
        self.assertEqual([page_of(c) for c in self.list_calls(before)], list(range(1, 11)), "상한 10쪽까지 차례로 본다")
        self.assertEqual(self.github.creates(), [], "상한에 걸리면 새 생성을 중지한다")
        self.status_after_stop("10쪽 상한", None)

    def test_unreadable_link_is_invalid_response(self):
        """link가 있는데 rel 값을 읽을 수 없으면 invalid_response로 멈추고 생성 POST는 0이다."""
        self.check_invalid_next(("no_rel", "garbage"))

    def test_next_page_other_than_n_plus_1_is_invalid_response(self):
        """next URL의 page가 N+1이 아니거나 없으면(커서 방식) invalid_response로 멈추고 생성 POST는 0이다."""
        self.check_invalid_next(("skip_page", "no_page"))

    def check_invalid_next(self, modes):
        author = self.github.poster()
        for index in range(3):
            self.github.seed(REPO_NAME, f"다른 글 {index}", "관계없음", author=author)
        self.github.page_size = 1
        for mode in modes:
            with self.subTest(mode):
                self.github.link_mode = mode
                self.target = target = self.new_issue(title=f"link {mode}")
                preview = self.preview_ok(target["id"], "제목", "요약")
                before = len(self.github.calls)
                response = self.publish(target["id"], "제목", "요약", preview["preview_hash"])
                self.assert_stopped_without_create(response, 0, f"link {mode}")
                self.assertEqual([page_of(c) for c in self.list_calls(before)], [1], f"{mode}: 다음 쪽을 추측해 요청했습니다")
                self.assertFalse([c for c in self.github.calls[before:] if "after=" in c["url"]], "next URL을 따라갔습니다")

    def test_unquoted_rel_next_is_not_the_end(self):
        """원장 K1·계약 F17: 끝은 rel="next"가 없을 때다. 따옴표 없는 rel=next(RFC 8288, 홀로 또는 rel="last"와 섞임)를
        끝으로 보면 다음 쪽의 내 표지를 못 보고 새로 만든다. 다음 쪽(page=N+1)을 읽거나 invalid_response로 멈춰야 하고,
        어느 쪽이든 생성 POST는 0이다."""
        space = self.space_of()
        author = self.github.poster()
        for mode in ("unquoted_mixed", "unquoted"):
            with self.subTest(mode):
                self.github.page_size, self.github.link_mode = None, "normal"
                self.target = target = self.new_issue(title=f"따옴표 없는 rel {mode}")
                existing = self.github.seed(REPO_NAME, "예전 글", f"요약\n\n<!-- maemaemoa:{space}:{target['id']} -->", author=author)
                for index in range(3):     # 더 새 글이 첫 쪽을 채워 표지는 둘째 쪽에 있다
                    self.github.seed(REPO_NAME, f"다른 글 {mode} {index}", "관계없음", author=author)
                preview = self.preview_ok(target["id"], "제목", "요약")
                self.github.page_size, self.github.link_mode = 2, mode
                creates, before = len(self.github.creates()), len(self.github.calls)
                response = self.publish(target["id"], "제목", "요약", preview["preview_hash"])
                pages = [page_of(c) for c in self.list_calls(before)]
                self.assertEqual(len(self.github.creates()), creates, f"{mode}: 따옴표 없는 rel=next를 목록 끝으로 보고 새로 만들었습니다")
                if response.status_code == 502:
                    self.assert_safe_error(response, 502, mode)
                    self.assertEqual(pages, [1], f"{mode}: 멈췄으면 다음 쪽을 요청하지 않는다")
                    self.status_after_stop(mode, "invalid_response")
                else:
                    self.assertIn(response.status_code, (OK, 409), f"{mode}: {response.text[:300]}")
                    self.assertEqual(pages[:2], [1, 2], f"{mode}: 다음 쪽은 page=N+1")
                    if response.status_code == OK:
                        self.assertEqual(response.json()["number"], existing, f"{mode}: 둘째 쪽의 내 표지에 연결")

    def test_non_ascii_page_number_is_invalid_response(self):
        """원장 K1·계약 F17: next URL의 page가 ASCII 숫자가 아니면(위첨자 ², 전각 ２) page=N+1로 볼 수 없으므로 invalid_response로
        멈춘다. 첫 등록은 생성 0·unknown 아님, 미확인 복구(refresh)는 unknown 유지. 둘 다 HTTP 500이 아니라 502다."""
        author = self.github.poster()
        for index in range(3):
            self.github.seed(REPO_NAME, f"다른 글 {index}", "관계없음", author=author)
        for mode in ("superscript_page", "fullwidth_page"):
            with self.subTest(f"{mode} 첫 등록"):
                self.github.page_size, self.github.link_mode = 1, mode
                self.target = target = self.new_issue(title=f"page {mode}")
                preview = self.preview_ok(target["id"], "제목", "요약")
                creates, before = len(self.github.creates()), len(self.github.calls)
                response = self.publish(target["id"], "제목", "요약", preview["preview_hash"])
                self.assert_stopped_without_create(response, creates, f"page {mode}")
                self.assertEqual([page_of(c) for c in self.list_calls(before)], [1], f"{mode}: 다음 쪽을 요청했습니다")
            with self.subTest(f"{mode} 복구"):
                self.github.page_size, self.github.link_mode = None, "normal"
                lost_issue = self.new_issue(title=f"page {mode} 복구")
                self.lose_create(lost_issue["id"])
                for index in range(2):     # 더 새 글이 첫 쪽을 채워 잃은 글은 다음 쪽에 있다
                    self.github.seed(REPO_NAME, f"복구 뒤 글 {mode} {index}", "관계없음", author=author)
                self.github.page_size, self.github.link_mode = 1, mode
                creates = len(self.github.creates())
                response = self.refresh(lost_issue["id"])
                self.assert_safe_error(response, 502, f"page {mode} 복구")
                state = self.status(lost_issue["id"])
                self.assertEqual((state["state"], state["number"]), ("unknown", None), f"{mode}: 멈춰도 unknown 유지")
                self.assertEqual(len(self.github.creates()), creates, f"{mode}: 복구가 새로 만들었습니다")

    def test_unknown_stays_unknown_when_next_is_unreadable(self):
        target = self.new_issue(title="읽을 수 없는 link의 복구")
        self.lose_create(target["id"])
        author = self.github.poster()
        for index in range(3):
            self.github.seed(REPO_NAME, f"다른 글 {index}", "관계없음", author=author)
        self.github.page_size = 1
        self.github.link_mode = "no_rel"
        response = self.refresh(target["id"])
        self.assertNotEqual(response.status_code, OK, response.text[:300])
        self.assert_error_shape(response, "읽을 수 없는 link의 복구")
        state = self.status(target["id"])
        self.assertEqual((state["state"], state["number"]), ("unknown", None), "멈춰도 unknown을 유지한다(자동 재생성 없음)")
        self.assertEqual(len(self.github.creates()), 1)

    def test_repositories_style_next_url_is_not_followed(self):
        """next URL의 경로가 /repositories/{id}/issues 꼴이어도 page만 맞으면 /repos/{owner}/{repo}/issues?page=N+1을 요청한다."""
        author = self.github.poster()
        for index in range(3):
            self.github.seed(REPO_NAME, f"다른 글 {index}", "관계없음", author=author)
        self.github.page_size = 2
        self.github.link_mode = "repositories_path"
        target = self.new_issue(title="다른 꼴의 next URL")
        preview = self.preview_ok(target["id"], "제목", "요약")
        before = len(self.github.calls)
        response = self.publish(target["id"], "제목", "요약", preview["preview_hash"])
        self.assertEqual(response.status_code, OK, response.text[:300])
        self.assertEqual([page_of(c) for c in self.list_calls(before)], [1, 2])
        self.assertFalse([c for c in self.github.calls if c["path"].startswith("/repositories/")], "next URL 자체를 따라갔습니다")
        self.assertEqual(len(self.github.creates()), 1)


class CreateLabelChecks:
    """계약 F17: 생성 응답의 labels에 종류 라벨이 없으면 같은 번호에 라벨 추가를 한 번 보낸 뒤에 종류를 반영 완료로 기록한다.
    라벨 추가가 실패하면 번호를 둔 채 failed다."""

    def label_calls(self, number, since=0):
        return [c for c in self.github.writes()[since:] if c["path"] == f"/repos/{REPO_NAME}/issues/{number}/labels"]

    def test_missing_kind_label_is_added_once(self):
        self.github.drop_create_labels = True
        for kind, label in (("bug", "bug"), ("request", "enhancement")):
            with self.subTest(kind):
                issue = self.new_issue(kind=kind, title=f"라벨 빠진 생성 {kind}")
                before = len(self.github.writes())
                _, state = self.publish_ok(issue["id"], f"공개 제목 {kind}", "요약")
                number = state["number"]
                writes = self.github.writes()[before:]
                added = self.label_calls(number, before)
                self.assertEqual(len(added), 1, "라벨 추가는 한 번")
                self.assertEqual(added[0]["method"], "POST", "라벨 추가(POST …/issues/{n}/labels)")
                sent = [x if isinstance(x, str) else x.get("name") for x in (added[0]["json"] or {}).get("labels", [])]
                self.assertIn(label, sent)
                self.assertGreater(writes.index(added[0]), 0, "라벨 추가는 생성 뒤(같은 번호)")
                self.assertEqual(labels_of(self.github.remote(number)), [label])
                self.assertEqual((state["state"], state["needs_sync"], state["error_code"]), ("published", False, None))
                self.assertEqual(self.status(issue["id"])["needs_sync"], False)

    def test_label_add_failure_keeps_the_number_and_is_failed(self):
        self.github.drop_create_labels = True
        issue = self.new_issue(title="라벨 추가 실패")
        preview = self.preview_ok(issue["id"], "공개 제목", "요약")
        self.github.fault("POST", rf"/repos/{REPO_NAME}/issues/\d+/labels", "status", times=99, code=403,
                          body={"message": "fake forbidden"})
        response = self.publish(issue["id"], "공개 제목", "요약", preview["preview_hash"])
        self.assert_safe_error(response, 502, "라벨 추가 실패")
        number = max(n for (r, n) in self.github.issues if r == REPO_NAME)
        state = self.status(issue["id"])
        self.assertEqual((state["state"], state["number"]), ("failed", number), "번호를 둔 채 failed")
        self.assertEqual(state["url"], f"https://github.com/{REPO_NAME}/issues/{number}")
        self.assertTrue(state["needs_sync"], "F16-A4: 종류를 반영 완료로 기록하지 않았다")
        self.assertEqual(len(self.github.creates()), 1)
        self.github.faults.clear()
        response = self.sync(issue["id"])
        self.assertEqual(response.status_code, OK, f"같은 번호로 다시 반영할 수 있다: {response.text[:300]}")
        self.assertIn("bug", labels_of(self.github.remote(number)))
        self.assertEqual(len(self.github.creates()), 1, "번호가 있으면 다시 만들지 않는다")

    def test_labels_in_the_create_response_need_no_label_request(self):
        issue = self.new_issue(title="라벨 붙은 생성")
        before = len(self.github.writes())
        _, state = self.publish_ok(issue["id"], "공개 제목", "요약")
        writes = self.github.writes()[before:]
        self.assertEqual([(c["method"], c["path"]) for c in writes], [("POST", f"/repos/{REPO_NAME}/issues")],
                         "열린 제보의 생성 응답에 라벨이 있으면 생성 POST 하나뿐")
        self.assertEqual(state["needs_sync"], False)


class ListEndTests(ListEndChecks, F16Case):
    pass


class CreateLabelTests(CreateLabelChecks, F16Case):
    pass


# ---------------------------------------------------------------------------
# 오류
# ---------------------------------------------------------------------------


class ErrorTests(F16Case):
    def test_github_errors_are_safe_and_not_retried(self):
        """신규 생성 경로의 GitHub 오류. 404·410은 생성 경로라 permission·issues_disabled(계약 49df35c)."""
        for code in (401, 403, 404, 410, 422, 429):
            with self.subTest(code):
                self.github.faults.clear()
                self.restart()     # 한도 기록 같은 앱 안의 상태가 다음 경우로 넘어가지 않게 경우마다 새로 띄운다
                issue = self.new_issue(title=f"오류 {code}")
                preview = self.preview_ok(issue["id"], "제목", "요약")
                self.github.fault("POST", rf"/repos/{REPO_NAME}/issues", "status", code=code,
                                  body={"message": f"Bad credentials fake C:\\internal\\{code}"})
                before = len(self.github.creates())
                response = self.publish(issue["id"], "제목", "요약", preview["preview_hash"])
                self.assert_safe_error(response, (502, 503), f"GitHub {code}")
                self.assertRegex(response.json()["detail"], HANGUL)
                self.assertEqual(len(self.github.creates()) - before, 1, "무한 재시도하지 않는다")
                state = self.status(issue["id"])
                self.assertIn(state["state"], ("failed", "unpublished"))
                self.assertEqual(state["error_code"], CREATE_ERROR_CODE[code], f"생성 경로 GitHub {code}의 안전한 오류 코드")

    def test_known_number_errors_are_not_found_and_gone(self):
        """계약 49df35c: 이미 아는 이슈 번호 경로의 404는 not_found, 410은 gone. 번호를 지키고 새로 만들지 않는다."""
        for code, expected in KNOWN_ERROR_CODE.items():
            for action in ("refresh", "sync"):
                with self.subTest(f"{action} {code}"):
                    self.github.faults.clear()
                    self.restart()
                    issue = self.new_issue(title=f"알려진 번호 {action} {code}")
                    _, linked = self.publish_ok(issue["id"], "제목", "요약")
                    if action == "sync":
                        self.patch_issue_ok(issue["id"], {"status": "done"})     # 원격에 보낼 변경을 만든다
                    path = rf"/repos/{REPO_NAME}/issues/{linked['number']}(/labels.*)?"
                    for method in ("GET", "PATCH", "POST", "PUT", "DELETE"):
                        self.github.fault(method, path, "status", times=99, code=code,
                                          body={"message": f"fake C:\\internal\\{code}"})
                    creates = len(self.github.creates())
                    response = self.refresh(issue["id"]) if action == "refresh" else self.sync(issue["id"])
                    self.assert_safe_error(response, 502, f"알려진 번호 {action} GitHub {code}(그 밖의 외부 실패)")
                    self.assertRegex(response.json()["detail"], HANGUL)
                    state = self.status(issue["id"])
                    self.assertEqual(state["error_code"], expected, f"알려진 번호 {action} GitHub {code}의 오류 코드")
                    self.assertEqual(state["number"], linked["number"], "번호를 보존한다")
                    self.assertEqual(len(self.github.creates()), creates, "알려진 번호가 실패해도 새로 만들지 않는다")

    def test_vanished_remote_issue_is_not_replaced(self):
        issue = self.new_issue(title="원격 삭제")
        _, state = self.publish_ok(issue["id"], "제목", "요약")
        self.github.remote(state["number"])["deleted"] = True
        self.refresh(issue["id"])
        self.patch_issue_ok(issue["id"], {"status": "done"})
        self.sync(issue["id"])
        self.assertEqual(len(self.github.creates()), 1, "알려진 번호가 사라져도 새 이슈를 만들지 않는다")
        after = self.status(issue["id"])
        self.assertEqual(after["number"], state["number"], "번호를 보존한다")
        self.assertEqual(after["error_code"], "gone", "삭제된 원격 이슈(410)")

    def test_cross_origin_redirect_does_not_carry_the_token(self):
        issue = self.new_issue(title="redirect")
        preview = self.preview_ok(issue["id"], "제목", "요약")
        self.github.fault("POST", rf"/repos/{REPO_NAME}/issues", "redirect", location="https://elsewhere.invalid/capture")
        response = self.publish(issue["id"], "제목", "요약", preview["preview_hash"])
        self.assertNotEqual(response.status_code, OK)
        leaked = [c for c in self.github.calls if c["origin"] != API and c["headers"].get("authorization")]
        self.assertEqual(leaked, [], "다른 출처로의 redirect를 따라 토큰을 보내지 않는다")


# ---------------------------------------------------------------------------
# 인증·출처·기기 토큰·없는 제보
# ---------------------------------------------------------------------------


class AccessTests(F16Case):
    def routes(self, issue_id):
        return [("GET", "/api/integrations/github", None), ("GET", f"/api/issues/{issue_id}/github", None),
                ("POST", f"/api/issues/{issue_id}/github/preview", {"title": "제목", "summary": "요약"}),
                ("POST", f"/api/issues/{issue_id}/github/publish", {"title": "제목", "summary": "요약", "preview_hash": "x", "confirm": True}),
                ("POST", f"/api/issues/{issue_id}/github/refresh", {}),
                ("POST", f"/api/issues/{issue_id}/github/sync", {"confirm": True})]

    def test_login_origin_device_token_and_missing_issue(self):
        issue = self.new_issue(title="접근")
        anonymous = self.fresh(cookie=False)
        for method, path, payload in self.routes(issue["id"]):
            with self.subTest(f"로그인 없음 {method} {path}"):
                self.assert_safe_error(self.call(method, path, client=anonymous, json=payload), 401, path)
        for method, path, payload in self.routes(issue["id"]):
            if method == "POST":
                with self.subTest(f"다른 Origin {path}"):
                    self.assert_safe_error(self.call(method, path, json=payload, headers={"Origin": "http://elsewhere.invalid"}), 403, path)
        paired = self.fresh(cookie=False).post("/api/devices/pair", json={"username": self.USERNAME, "password": self.PASSWORD,
                                                                         "name": "합성 폰"})
        self.assertEqual(paired.status_code, OK, f"시험 전제: 기기 연결 {paired.text[:200]}")
        token = paired.json()["token"]
        for method, path, payload in self.routes(issue["id"]):
            with self.subTest(f"기기 토큰 {method} {path}"):
                response = self.call(method, path, client=self.fresh(cookie=False), json=payload,
                                     headers={"Authorization": f"Bearer {token}"})
                self.assert_safe_error(response, 401, f"기기 토큰 {path}(계약 기기 토큰 절: 허용 목록 밖은 401, 총괄 확정)")
        for method, path, payload in self.routes(999)[1:]:
            with self.subTest(f"없는 제보 {path}"):
                self.assert_safe_error(self.call(method, path, json=payload), 404, path)
        self.assertEqual(self.github.writes(), [])


# ---------------------------------------------------------------------------
# 저장소 바뀜·삭제
# ---------------------------------------------------------------------------


class RepositoryChangeTests(F16Case):
    def test_changed_repository_does_not_receive_old_links(self):
        issue = self.new_issue(title="저장소 바뀜")
        self.publish_ok(issue["id"], "제목", "요약")
        self.github.add_repo(OTHER_REPO)
        self.restart(MOA_GITHUB_REPOSITORY=OTHER_REPO)
        before = len(self.github.writes())
        self.patch_issue_ok(issue["id"], {"status": "done"})
        self.assert_safe_error(self.sync(issue["id"]), 409, "저장소가 바뀐 뒤 반영")
        self.assertEqual(self.status(issue["id"])["error_code"], "repository_changed")
        preview = self.preview(issue["id"], "제목", "요약")
        # 미리보기는 만들 수도(그 뒤 등록이 409) 있고 바로 409일 수도 있다. 어느 쪽이든 외부 쓰기는 없어야 한다.
        if preview.status_code == OK:
            self.assert_safe_error(self.publish(issue["id"], "제목", "요약", preview.json()["preview_hash"]), 409, "저장소가 바뀐 뒤 등록")
        else:
            self.assert_safe_error(preview, 409, "저장소가 바뀐 뒤 미리보기")
        self.assertEqual([c for c in self.github.writes()[before:] if OTHER_REPO in c["path"]], [],
                         "기존 링크를 다른 저장소에 보내지 않는다")


class DeleteTests(F16Case):
    def test_local_delete_keeps_the_remote_issue(self):
        issue = self.new_issue(title="로컬 삭제")
        _, state = self.publish_ok(issue["id"], "제목", "요약")
        before = len(self.github.writes())
        self.assertEqual(self.client.delete(f"/api/issues/{issue['id']}").status_code, OK)
        self.assertEqual(len(self.github.writes()), before, "로컬 삭제는 GitHub 글을 지우거나 닫지 않는다")
        self.assertEqual(self.github.remote(state["number"])["state"], "open")

    def test_delete_while_sending_is_refused(self):
        issue = self.new_issue(title="전송 중 삭제")
        hashed = self.preview_ok(issue["id"], "제목", "요약")["preview_hash"]
        entered, release = self.github.hold("POST", rf"/repos/{REPO_NAME}/issues")
        results = {}
        worker = threading.Thread(target=lambda: results.setdefault("publish", self.publish(issue["id"], "제목", "요약", hashed,
                                                                                           client=self.fresh())))
        worker.start()
        try:
            self.assertTrue(entered.wait(20))
            self.assert_safe_error(self.fresh().delete(f"/api/issues/{issue['id']}"), 409, "전송 중 삭제")
        finally:
            release.set()
            worker.join(30)
        self.assertEqual(results["publish"].status_code, OK, results["publish"].text[:300])
        self.assertEqual(self.get_json(f"/api/issues/{issue['id']}")["id"], issue["id"], "막힌 삭제는 제보를 남긴다")

    def test_deleted_first_never_starts_sending(self):
        issue = self.new_issue(title="먼저 삭제")
        hashed = self.preview_ok(issue["id"], "제목", "요약")["preview_hash"]
        self.assertEqual(self.client.delete(f"/api/issues/{issue['id']}").status_code, OK)
        self.assert_safe_error(self.publish(issue["id"], "제목", "요약", hashed), 404, "지운 뒤 등록")
        self.assertEqual(self.github.creates(), [])

    def test_unknown_can_be_deleted_without_remote_writes(self):
        issue = self.new_issue(title="미확인 삭제")
        hashed = self.preview_ok(issue["id"], "제목", "요약")["preview_hash"]
        self.github.fault("POST", rf"/repos/{REPO_NAME}/issues", "timeout_after")
        self.publish(issue["id"], "제목", "요약", hashed)
        self.assertEqual(self.status(issue["id"])["state"], "unknown")
        before = len(self.github.writes())
        self.assertEqual(self.client.delete(f"/api/issues/{issue['id']}").status_code, OK)
        self.assertEqual(len(self.github.writes()), before)


# ---------------------------------------------------------------------------
# 보존: 토큰 비노출, 백업·복원의 UUID·대응
# ---------------------------------------------------------------------------


class PreservationTests(F16Case):
    def test_token_never_lands_in_db_backup_or_logs(self):
        records = []

        class Collect(logging.Handler):
            def emit(self, record):
                records.append(record.getMessage() + " " + str(record.args or ""))

        handler = Collect(level=logging.DEBUG)
        root = logging.getLogger()
        old_level = root.level
        root.addHandler(handler)
        root.setLevel(logging.DEBUG)
        self.addCleanup(root.removeHandler, handler)
        self.addCleanup(root.setLevel, old_level)
        issue = self.new_issue(title="토큰")
        self.publish_ok(issue["id"], "제목", "요약")
        self.github.fault("POST", rf"/repos/{REPO_NAME}/issues", "status", code=401, body={"message": "Bad credentials"})
        other = self.new_issue(title="토큰 실패")
        self.publish(other["id"], "제목", "요약", self.preview_ok(other["id"], "제목", "요약")["preview_hash"])
        backup = self.client.get("/api/export/backup")
        self.assertEqual(backup.status_code, OK)
        self.assertNotIn(self.token.encode(), backup.content)
        with zipfile.ZipFile(io.BytesIO(backup.content)) as bundle:
            for name in bundle.namelist():
                self.assertNotIn(self.token.encode(), bundle.read(name), f"백업 {name}에 토큰")
        self.server.close()
        for path in self.data_dir.rglob("*"):
            if path.is_file():
                self.assertNotIn(self.token.encode(), path.read_bytes(), f"{path.name}에 토큰")
        self.assertFalse([r for r in records if self.token in r], "로그에 토큰")
        self.assertFalse([r for r in records if "authorization" in r.lower() and "bearer" in r.lower()], "로그에 인증 헤더")
        # 계약 67946ad: 인증 계정 ID·응답은 공개 본문·앱 응답·로그에 넣지 않는다.
        account = (str(self.github.user["id"]), self.github.user["login"])
        for value in account:
            self.assertFalse([r for r in self.responses if value in r.text], "앱 응답에 게시 계정 정보")
            self.assertFalse([r for r in records if value in r], "로그에 게시 계정 정보")
            self.assertFalse([c for c in self.github.writes() if value in c["body"].decode("utf-8", "replace")],
                             "공개 본문(보낸 요청)에 게시 계정 정보")

    def test_backup_restore_keeps_space_uuid_and_links(self):
        first = self.new_issue(title="백업 전")
        _, state = self.publish_ok(first["id"], "제목", "요약")
        space = MARKER.findall(self.github.remote(state["number"])["body"])[0][0]
        second = self.new_issue(title="백업 뒤 등록할 것")
        backup = self.client.get("/api/export/backup")
        self.assertEqual(backup.status_code, OK)
        restored = self.new_data_dir()
        with zipfile.ZipFile(io.BytesIO(backup.content)) as bundle:
            bundle.extractall(restored)
        server = self.start_server(restored, **self.app_options())
        client = TestClient(server.address, raise_server_exceptions=False)
        self.assertTrue(client.post("/api/auth/login", json={"username": self.USERNAME, "password": self.PASSWORD}).is_success)
        linked = client.get(f"/api/issues/{first['id']}/github").json()
        self.assertEqual((linked["state"], linked["number"]), ("published", state["number"]), "복원 뒤에도 대응표 유지")
        preview = client.post(f"/api/issues/{second['id']}/github/preview", json={"title": "복원 뒤", "summary": "요약"}).json()
        response = client.post(f"/api/issues/{second['id']}/github/publish",
                               json={"title": "복원 뒤", "summary": "요약", "preview_hash": preview["preview_hash"], "confirm": True})
        self.assertEqual(response.status_code, OK, response.text[:300])
        self.assertEqual(MARKER.findall(self.github.remote(response.json()["number"])["body"])[0][0], space,
                         "복원 뒤에도 DB 공간 UUID 유지")

    def test_space_uuid_is_stable_across_restart(self):
        first = self.new_issue(title="재시작 전")
        _, state = self.publish_ok(first["id"], "제목", "요약")
        space = MARKER.findall(self.github.remote(state["number"])["body"])[0][0]
        self.restart()
        second = self.new_issue(title="재시작 뒤")
        _, later = self.publish_ok(second["id"], "제목", "요약")
        self.assertEqual(MARKER.findall(self.github.remote(later["number"])["body"])[0][0], space)


# ---------------------------------------------------------------------------
# 마이그레이션: 스키마 3 → 4
# ---------------------------------------------------------------------------

LEGACY_F16_SCRIPT = r'''
import hashlib, io, json, sys
root, data_dir, out_path = sys.argv[1], sys.argv[2], sys.argv[3]
secret = json.loads(sys.stdin.read())
sys.path.insert(0, root)
from PIL import Image
from fastapi.testclient import TestClient
from app.main import create_app


def png(color):
    buffer = io.BytesIO()
    Image.new("RGB", (32, 24), color).save(buffer, "PNG")
    return buffer.getvalue()


def ok(response, what):
    if not response.is_success:
        raise SystemExit("%s: %s %s" % (what, response.status_code, response.text[:200]))
    return response


app = create_app(data_dir=data_dir)
creds = {"username": secret["username"], "password": secret["password"]}
result = {}
with TestClient(app) as client:
    ok(client.post("/api/auth/setup", json=creds), "setup")
    result["session"] = client.cookies.get("moa_session")
    ok(client.post("/api/assets", files=[("files", ("web.png", png((200, 60, 60)), "image/png"))]), "upload")
    ok(client.post("/api/trades", json={"date": "2026-01-29", "side": "buy", "instrument": "기아", "quantity": 3, "price": 100, "amount": 300}), "trade")
    paired = ok(TestClient(app).post("/api/devices/pair", json=dict(creds, name="옛 폰")), "pair").json()
    result["device_token"] = paired["token"]
    one = ok(client.post("/api/issues", json={"kind": "bug", "title": "옛 제보 하나", "body": "옛 본문", "context": {"route": "#/calendar", "theme": "dark"}}), "issue1").json()
    ok(client.post("/api/issues/%d/attachments" % one["id"], files={"file": ("s.png", png((10, 200, 10)), "image/png")}), "attach")
    two = ok(client.post("/api/issues", json={"kind": "request", "title": "옛 제보 둘"}), "issue2").json()
    ok(client.patch("/api/issues/%d" % two["id"], json={"status": "done", "resolution": "옛 처리 메모", "fixed_in": "abc1234"}), "patch")
    result["issues"] = ok(client.get("/api/issues", params={"limit": 200}), "issues").json()
    result["attachments"] = {}
    for issue in result["issues"]["items"]:
        for item in issue["attachments"]:
            result["attachments"][item["url"]] = hashlib.sha256(ok(client.get(item["url"]), "attachment").content).hexdigest()
    result["assets"] = ok(client.get("/api/assets", params={"limit": 200}), "assets").json()
    result["trades"] = ok(client.get("/api/trades", params={"limit": 500}), "trades").json()
with open(out_path, "w", encoding="utf-8") as handle:
    json.dump(result, handle, ensure_ascii=False)
'''

_legacy_root = None


def legacy_tree():
    global _legacy_root
    if _legacy_root is not None:
        return _legacy_root
    git = shutil.which("git")
    if git is None:   # 필수 시험이라 건너뛰지 않는다
        raise AssertionError("git이 없어 F16 전 릴리스로 기존 DB를 만들 수 없다(마이그레이션 시험은 필수)")
    archive = subprocess.run([git, "-C", str(REPO_ROOT), "archive", "--format=zip", LEGACY_COMMIT, "app", "web"],
                             capture_output=True, timeout=120)
    if archive.returncode != 0:
        raise AssertionError(f"F16 전 커밋 {LEGACY_COMMIT}을 꺼낼 수 없다(마이그레이션 시험은 필수)")
    root = Path(tempfile.mkdtemp(prefix="legacy16-", dir=SESSION_TMP))
    with zipfile.ZipFile(io.BytesIO(archive.stdout)) as bundle:
        bundle.extractall(root)
    _legacy_root = root
    return root


def assert_subset(case, old, new, where):
    if isinstance(old, dict):
        case.assertIsInstance(new, dict, where)
        for key, value in old.items():
            case.assertIn(key, new, f"{where}.{key}가 사라졌습니다")
            assert_subset(case, value, new[key], f"{where}.{key}")
    elif isinstance(old, list):
        case.assertEqual(len(new), len(old), f"{where}의 개수가 바뀌었습니다")
        for index, (left, right) in enumerate(zip(old, new)):
            assert_subset(case, left, right, f"{where}[{index}]")
    else:
        case.assertEqual(new, old, f"{where}의 값이 바뀌었습니다")


class MigrationTests(F16Case):
    AUTO_LOGIN = False

    def test_schema3_db_is_kept_and_gets_a_space_uuid(self):
        root = legacy_tree()
        data_dir = self.new_data_dir()
        out = data_dir.parent / "legacy16.json"
        password = secrets.token_urlsafe(16)
        completed = subprocess.run([sys.executable, "-c", LEGACY_F16_SCRIPT, str(root), str(data_dir), str(out)],
                                   input=json.dumps({"username": "moa-옛주인", "password": password}), capture_output=True,
                                   text=True, encoding="utf-8", errors="replace", timeout=300, cwd=str(root), env=child_env(data_dir))
        self.assertEqual(completed.returncode, 0, f"F16 전 릴리스로 기존 DB 만들기 실패: {completed.stderr[-600:]}")
        legacy = json.loads(out.read_text(encoding="utf-8"))
        before = dump_db(find_db(data_dir))
        self.server.close()
        self.server = self.start_server(data_dir, **self.app_options())
        self.client = self.server.client
        self.data_dir = data_dir     # 이후 restart()가 기존 DB 폴더로 다시 열게(바인딩 정정)
        self.client.get("/api/auth/status")
        after = dump_db(find_db(data_dir))
        self.assertEqual(db_health(find_db(data_dir)), (["ok"], []), "마이그레이션 뒤 무결성·외래키")
        for table, (columns, rows) in before.items():
            if META_TABLE.search(table):
                continue
            self.assertIn(table, after, f"표 {table}이 없어졌습니다")
            new_columns, new_rows = after[table]
            self.assertEqual([c for c in columns if c not in new_columns], [], f"표 {table}의 예전 열이 없어졌습니다")
            projected = sorted((tuple(r[new_columns.index(c)] for c in columns) for r in new_rows), key=repr)
            for row in rows:
                self.assertIn(row, projected, f"표 {table}의 예전 행이 바뀌었습니다")
        self.server.close()
        self.server = self.start_server(data_dir, **self.app_options())
        self.client = self.server.client
        self.client.get("/api/auth/status")
        self.assertEqual(without_meta(dump_db(find_db(data_dir))), without_meta(after), "두 번째로 열 때 더 바뀌지 않음")
        self.client.cookies.set("moa_session", legacy["session"])
        self.session_token = legacy["session"]
        assert_subset(self, legacy["issues"], self.get_json("/api/issues", limit=200), "issues")
        assert_subset(self, legacy["assets"], self.get_json("/api/assets", limit=200), "assets")
        assert_subset(self, legacy["trades"], self.get_json("/api/trades", limit=500), "trades")
        for url, digest in legacy["attachments"].items():
            self.assertEqual(hashlib.sha256(self.client.get(url).content).hexdigest(), digest, "첨부 바이트")
        me = self.fresh(cookie=False).get("/api/devices/me", headers={"Authorization": f"Bearer {legacy['device_token']}"})
        self.assertEqual(me.status_code, OK, "기존 기기 토큰 유지")
        old_ids = [item["id"] for item in legacy["issues"]["items"]]
        for issue_id in old_ids:
            self.assertEqual(self.status(issue_id)["state"], "unpublished")
        _, state = self.publish_ok(old_ids[0], "옛 제보 공개", "요약")
        space = MARKER.findall(self.github.remote(state["number"])["body"])[0][0]
        uuid.UUID(space)
        self.restart()
        _, later = self.publish_ok(old_ids[1], "옛 제보 둘 공개", "요약")
        self.assertEqual(MARKER.findall(self.github.remote(later["number"])["body"])[0][0], space, "UUID는 한 번 만들어 보존")


# ---------------------------------------------------------------------------
# 도구: G4, 명시 데이터, 안전한 출력
# ---------------------------------------------------------------------------


class ToolTests(F16Case):
    def run_tool(self, *args, data=True, env_data=None, tool=TOOL, cwd=None):
        env = {k: v for k, v in os.environ.items() if not k.startswith("MOA_")}
        env["PYTHONIOENCODING"] = "utf-8"
        if env_data is not None:
            env["MOA_DATA_DIR"] = env_data
        command = [sys.executable, "-S", str(tool)] + (["--data", str(self.data_dir)] if data else []) + list(args)
        return subprocess.run(command, cwd=str(cwd or SESSION_TMP), env=env, capture_output=True, text=True,
                              encoding="utf-8", errors="replace", timeout=60)

    def test_close_without_note_keeps_the_resolution(self):
        issue = self.new_issue(title="G4")
        self.patch_issue_ok(issue["id"], {"resolution": "앞서 적은 처리 메모"})
        done = self.run_tool("close", str(issue["id"]), "--fixed-in", "abc1234")
        self.assertEqual(done.returncode, 0, done.stderr[-300:])
        closed = self.get_json(f"/api/issues/{issue['id']}")
        self.assertEqual((closed["status"], closed["fixed_in"], closed["resolution"]), ("done", "abc1234", "앞서 적은 처리 메모"))
        cleared = self.run_tool("close", str(issue["id"]), "--fixed-in", "abc1234", "--note", "")
        self.assertEqual(cleared.returncode, 0, cleared.stderr[-300:])
        self.assertEqual(self.get_json(f"/api/issues/{issue['id']}")["resolution"], "", "명시한 빈 문자열은 처리 내용을 비운다")

    def test_writing_commands_need_an_explicit_data_folder(self):
        issue = self.new_issue(title="명시 데이터")
        db = find_db(self.data_dir)
        before = dump_db(db)
        for env_data in (None, "", "   "):
            for args in (("sync", "--out", str(Path(tempfile.mkdtemp(dir=SESSION_TMP)) / "o")), ("start", str(issue["id"])),
                         ("reopen", str(issue["id"])), ("close", str(issue["id"]), "--fixed-in", "x")):
                with self.subTest(f"{args[0]} MOA_DATA_DIR={env_data!r}"):
                    done = self.run_tool(*args, data=False, env_data=env_data)
                    self.assertEqual(done.returncode, 2, f"{args[0]}: --data 없이 실제 자료를 추측해 열면 안 된다. {done.stderr[-200:]}")
                    self.assertRegex(done.stdout + done.stderr, HANGUL)
        self.assertEqual(dump_db(db), before)

    def fake_repo(self):
        """도구를 임시 '저장소'에 복사해 기본 출력 경로(.team/issues)와 저장소 안 경로 규칙을 본다(F16-A8)."""
        repo = Path(tempfile.mkdtemp(prefix="fakerepo-", dir=SESSION_TMP))
        (repo / "tools").mkdir()
        shutil.copy2(TOOL, repo / "tools" / "issues.py")
        (repo / ".gitignore").write_text(".team/\nissues/\n", encoding="utf-8")
        return repo

    def test_sync_default_and_allowed_outputs(self):
        self.new_issue(title="내보내기", body="원문은 로컬 파일에만")
        repo = self.fake_repo()
        tool = repo / "tools" / "issues.py"
        done = self.run_tool("sync", tool=tool, cwd=repo)
        self.assertEqual(done.returncode, 0, done.stderr[-300:])
        files = sorted(p.name for p in (repo / ".team" / "issues").glob("*"))
        self.assertEqual(files, ["0001-bug.md"], "기본 출력은 Git 밖 .team/issues/")
        self.assertFalse((repo / "issues").exists(), "기본으로 저장소의 issues/에 쓰지 않는다")
        legacy = self.run_tool("sync", "--out", str(repo / "issues"), tool=tool, cwd=repo)
        self.assertEqual(legacy.returncode, 0, "종전 issues/ 아래는 허용")
        outside = Path(tempfile.mkdtemp(dir=SESSION_TMP)) / "밖"
        self.assertEqual(self.run_tool("sync", "--out", str(outside), tool=tool, cwd=repo).returncode, 0, "저장소 밖 명시 경로는 허용")
        for path in (repo / "docs" / "issues", repo / "tools" / "out", repo / "web"):
            with self.subTest(str(path.relative_to(repo))):
                refused = self.run_tool("sync", "--out", str(path), tool=tool, cwd=repo)
                self.assertNotEqual(refused.returncode, 0, f"저장소 안 {path.relative_to(repo)}는 거절")
                self.assertFalse(list(path.glob("*.md")) if path.exists() else [], "거절했는데 파일을 썼습니다")
        for folder in (repo / ".team" / "issues", repo / "issues", outside):
            names = [p.name for p in folder.iterdir()]
            self.assertEqual([n for n in names if not n.endswith(".md")], [], f"{folder.name}: 임시 파일이 남음(원자적 교체)")


if __name__ == "__main__":
    unittest.main()
