"""이슈(버그 제보·요청)와 버전 계약 테스트. 기준: docs/api-contract.md "이슈 (버그 제보·요청)"(계약 a1bb0f6).

이미지는 Pillow로 만든 것, 제목·내용은 지어낸 글이다. 금액·종목·실제 캡처는 쓰지 않는다.
"""

import io
import json
import logging
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from moa_testkit import (  # noqa: E402
    MALFORMED_ID_STATUSES, PIXEL_LIMIT_STATUS, REPO_ROOT, SESSION_TMP, UNDECODABLE_STATUS, MoaTestCase,
    blank_png, cache_directives, data_files, has_feature, jpeg_bytes, media_type, noise_png, parse_uploaded_at,
    png_bytes, read_all_files, unique_png, webp_bytes,
)

ISSUE_KEYS = {
    "id", "kind", "title", "body", "status", "resolution", "fixed_in", "context", "app_version", "app_commit",
    "asset_id", "attachments", "created_at", "updated_at", "closed_at",
}
ATTACHMENT_KEYS = {"id", "url", "width", "height"}
STATUSES = ("open", "in_progress", "question", "done", "wontfix")
COUNT_KEYS = set(STATUSES)
ATTACHMENT_COUNT_STATUSES = (413, 422)   # A71: 이슈당 3장을 넘는 첨부
SQLITE_MAGIC = b"SQLite format 3\x00"


def repo_version():
    return (REPO_ROOT / "VERSION").read_text(encoding="utf-8").strip()


def git_head_short():
    """비교용 기대값(테스트가 git을 부르는 것은 괜찮다. 앱은 부르면 안 된다)."""
    try:
        out = subprocess.run(["git", "rev-parse", "--short=7", "HEAD"], cwd=REPO_ROOT, capture_output=True,
                             text=True, timeout=30)
    except (OSError, subprocess.SubprocessError):
        return None
    return out.stdout.strip() if out.returncode == 0 else None


class IssueCase(MoaTestCase):
    REQUIRES = ("issues",)

    def new_issue(self, **fields):
        fields.setdefault("kind", "bug")
        fields.setdefault("title", "달력에서 다음 달로 안 넘어가요")
        response = self.client.post("/api/issues", json=fields)
        self.assertEqual(response.status_code, 200, f"이슈 만들기 실패 {fields}: {response.text[:300]}")
        issue = response.json()
        self.assert_issue_shape(issue)
        return issue

    def patch_issue(self, issue_id, body, **kwargs):
        return self.client.patch(f"/api/issues/{issue_id}", json=body, **kwargs)

    def patch_issue_ok(self, issue_id, body):
        response = self.patch_issue(issue_id, body)
        self.assertEqual(response.status_code, 200, response.text[:300])
        self.assert_issue_shape(response.json())
        return response.json()

    def issues(self, **params):
        body = self.get_json("/api/issues", **params)
        self.assertEqual(set(body), {"items", "total", "counts"})
        self.assertEqual(set(body["counts"]), COUNT_KEYS)
        for item in body["items"]:
            self.assert_issue_shape(item)
        return body

    def attach(self, issue_id, data, filename="screen.png", content_type="image/png"):
        return self.client.post(f"/api/issues/{issue_id}/attachments", files={"file": (filename, data, content_type)})

    def attach_ok(self, issue_id, data, **kwargs):
        response = self.attach(issue_id, data, **kwargs)
        self.assertEqual(response.status_code, 200, response.text[:300])
        self.assert_issue_shape(response.json())
        return response.json()

    def assert_issue_shape(self, issue):
        self.assertEqual(set(issue), ISSUE_KEYS)
        self.assertIs(type(issue["id"]), int)
        self.assertGreaterEqual(issue["id"], 1)
        self.assertIn(issue["kind"], ("bug", "request"))
        self.assertIn(issue["status"], STATUSES)
        self.assertIsInstance(issue["context"], dict)
        self.assertLessEqual(set(issue["context"]), {"route", "viewport", "user_agent", "theme"})
        for key in ("created_at", "updated_at"):
            parse_uploaded_at(issue[key])
        self.assertEqual(issue["closed_at"] is not None, issue["status"] in ("done", "wontfix"),
                         "done·wontfix일 때만 closed_at이 있다")
        if issue["closed_at"] is not None:
            parse_uploaded_at(issue["closed_at"])
        for attachment in issue["attachments"]:
            self.assertEqual(set(attachment), ATTACHMENT_KEYS)
            self.assertEqual(attachment["url"], f"/api/issues/{issue['id']}/attachments/{attachment['id']}")
            self.assertIs(type(attachment["width"]), int)
            self.assertIs(type(attachment["height"]), int)


# ---------------------------------------------------------------------------
# 버전
# ---------------------------------------------------------------------------


class VersionTests(MoaTestCase):
    REQUIRES = ("version",)

    def test_version_and_commit_of_this_checkout(self):
        body = self.get_json("/api/version")
        self.assertEqual(set(body), {"version", "commit"})
        self.assertEqual(body["version"], repo_version())
        expected = git_head_short()
        if expected is None:
            self.skipTest("git이 없어 기대값을 만들 수 없습니다.")
        self.assertEqual(body["commit"], expected, "worktree의 .git 파일을 따라가 HEAD를 읽어야 합니다.")

    def test_needs_login(self):
        self.forget_cookies()
        self.assert_error(self.client.get("/api/version"), 401)


class VersionCommitEnvTests(MoaTestCase):
    REQUIRES = ("version",)
    ENV = {"MOA_COMMIT": "abc1234"}

    def test_environment_wins(self):
        self.assertEqual(self.get_json("/api/version")["commit"], "abc1234")


class VersionFromGitFilesTests(MoaTestCase):
    """앱을 임시 폴더에 복사하고 .git을 여러 모양으로 꾸며 하위 프로세스로 띄운다(git 실행 파일 없이 읽어야 한다)."""

    REQUIRES = ("version",)
    AUTO_LOGIN = False
    HASH = "0123456789abcdef0123456789abcdef01234567"
    SCRIPT = (
        "import json\n"
        "import app.main\n"
        "from fastapi.testclient import TestClient\n"
        "with TestClient(app.main.create_app()) as client:\n"
        "    client.post('/api/auth/setup', json={'username': 'ver-owner', 'password': 'ver-passphrase'})\n"
        "    response = client.get('/api/version')\n"
        "print(json.dumps({'file': app.main.__file__, 'status': response.status_code, 'body': response.json()}))\n"
    )

    def make_repo(self):
        root = Path(tempfile.mkdtemp(prefix="ver-", dir=SESSION_TMP))
        self.addCleanup(shutil.rmtree, root, True)
        repo = root / "repo"
        shutil.copytree(REPO_ROOT / "app", repo / "app", ignore=shutil.ignore_patterns("__pycache__"))
        (repo / "VERSION").write_text("9.8.7\n", encoding="utf-8")
        return root, repo

    def run_app(self, repo, commit_env=None):
        env = {key: value for key, value in os.environ.items() if not key.startswith("MOA_")}
        # 실행마다 새 데이터 폴더(같은 폴더를 다시 쓰면 계정 만들기가 409라 로그인되지 않는다)
        data_dir = Path(tempfile.mkdtemp(prefix="data-", dir=repo.parent))
        env.update({"MOA_DATA_DIR": str(data_dir), "MOA_OCR": "off", "PYTHONIOENCODING": "utf-8"})
        env.pop("PYTHONPATH", None)
        if commit_env is not None:
            env["MOA_COMMIT"] = commit_env
        # git을 PATH에서 빼서, 앱이 git을 부르면 값을 얻지 못하게 한다.
        env["PATH"] = os.pathsep.join(p for p in env.get("PATH", "").split(os.pathsep)
                                      if not (Path(p) / "git.exe").exists() and not (Path(p) / "git").exists())
        completed = subprocess.run([sys.executable, "-W", "ignore", "-c", self.SCRIPT], cwd=repo, env=env,
                                   capture_output=True, text=True, encoding="utf-8", timeout=120)
        self.assertEqual(completed.returncode, 0, completed.stderr[-2000:])
        result = json.loads(completed.stdout.strip().splitlines()[-1])
        self.assertTrue(Path(result["file"]).resolve().is_relative_to(repo.resolve()), "복사한 앱이 아닌 것을 불러왔습니다.")
        self.assertEqual(result["status"], 200)
        self.assertEqual(result["body"]["version"], "9.8.7", "VERSION 파일을 읽어야 합니다.")
        return result["body"]["commit"]

    def test_no_git_folder_is_null(self):
        _, repo = self.make_repo()
        self.assertIsNone(self.run_app(repo))

    def test_branch_ref_file(self):
        _, repo = self.make_repo()
        (repo / ".git" / "refs" / "heads").mkdir(parents=True)
        (repo / ".git" / "HEAD").write_text("ref: refs/heads/main\n", encoding="ascii")
        (repo / ".git" / "refs" / "heads" / "main").write_text(self.HASH + "\n", encoding="ascii")
        self.assertEqual(self.run_app(repo), self.HASH[:7])

    def test_packed_refs(self):
        _, repo = self.make_repo()
        (repo / ".git").mkdir()
        (repo / ".git" / "HEAD").write_text("ref: refs/heads/work/review\n", encoding="ascii")
        (repo / ".git" / "packed-refs").write_text(
            "# pack-refs with: peeled fully-peeled sorted\n"
            f"{'f' * 40} refs/heads/other\n{self.HASH} refs/heads/work/review\n", encoding="ascii")
        self.assertEqual(self.run_app(repo), self.HASH[:7])

    def test_detached_head(self):
        _, repo = self.make_repo()
        (repo / ".git").mkdir()
        (repo / ".git" / "HEAD").write_text(self.HASH + "\n", encoding="ascii")
        self.assertEqual(self.run_app(repo), self.HASH[:7])

    def test_worktree_git_file(self):
        """worktree: .git이 'gitdir: …' 파일이고, 브랜치 ref는 commondir 쪽에 있다."""
        root, repo = self.make_repo()
        common = root / "main.git"
        gitdir = common / "worktrees" / "wt"
        gitdir.mkdir(parents=True)
        (common / "refs" / "heads").mkdir(parents=True)
        (common / "refs" / "heads" / "wt").write_text(self.HASH + "\n", encoding="ascii")
        (gitdir / "HEAD").write_text("ref: refs/heads/wt\n", encoding="ascii")
        (gitdir / "commondir").write_text("../..\n", encoding="ascii")
        (repo / ".git").write_text(f"gitdir: {gitdir}\n", encoding="ascii")
        self.assertEqual(self.run_app(repo), self.HASH[:7])

    def test_missing_ref_is_null_not_an_error(self):
        _, repo = self.make_repo()
        (repo / ".git").mkdir()
        (repo / ".git" / "HEAD").write_text("ref: refs/heads/nowhere\n", encoding="ascii")
        self.assertIsNone(self.run_app(repo))

    def test_environment_wins_and_is_shortened(self):
        """계약: commit은 짧은 해시(7자). MOA_COMMIT에 40자를 주면 앞 7자(A69)."""
        _, repo = self.make_repo()
        (repo / ".git").mkdir()
        (repo / ".git" / "HEAD").write_text(self.HASH + "\n", encoding="ascii")
        self.assertEqual(self.run_app(repo, commit_env="fedcba9"), "fedcba9")
        self.assertEqual(self.run_app(repo, commit_env="e" * 40), "e" * 7)


# ---------------------------------------------------------------------------
# 이슈 만들기·고치기·지우기
# ---------------------------------------------------------------------------


class IssueCreateTests(IssueCase):
    def test_new_issue_defaults(self):
        context = {"route": "#/calendar", "viewport": "390x844", "user_agent": "Mozilla/5.0 테스트", "theme": "dark"}
        issue = self.new_issue(kind="bug", title="제목", body="무엇을 했는지", context=context)
        self.assertEqual(issue["id"], 1)
        self.assertEqual(
            {k: issue[k] for k in ("kind", "title", "body", "status", "resolution", "fixed_in", "context",
                                   "asset_id", "attachments", "closed_at")},
            {"kind": "bug", "title": "제목", "body": "무엇을 했는지", "status": "open", "resolution": "",
             "fixed_in": None, "context": context, "asset_id": None, "attachments": [], "closed_at": None},
        )
        self.assertEqual(issue["created_at"], issue["updated_at"])
        self.assertEqual(issue["app_version"], repo_version(), "접수할 때 서버가 버전을 채운다")
        if has_feature("version"):
            self.assertEqual(issue["app_commit"], self.get_json("/api/version")["commit"])
        self.assertEqual(self.get_json(f"/api/issues/{issue['id']}"), issue)

    def test_request_with_only_kind_and_title(self):
        issue = self.new_issue(kind="request", title="월별 보기 추가")
        self.assertEqual((issue["kind"], issue["body"], issue["status"]), ("request", "", "open"))

    def test_ids_count_up_and_are_never_reused(self):
        first, second, third = (self.new_issue(title=f"제보 {n}") for n in range(3))
        self.assertEqual([first["id"], second["id"], third["id"]], [1, 2, 3])
        self.assertEqual(self.client.delete(f"/api/issues/{third['id']}").json(), {"ok": True})
        self.assertEqual(self.new_issue()["id"], 4, "지운 번호 3을 다시 썼습니다.")
        self.client.delete("/api/issues/4")
        self.server.close()
        self.server = self.start_server(self.data_dir)
        self.client = self.server.client
        self.assertTrue(self.login().is_success)
        self.assertEqual(self.new_issue()["id"], 5, "재시작 뒤 지운 번호 4를 다시 썼습니다.")

    def test_validation(self):
        base = {"kind": "bug", "title": "제목"}
        rejected = [
            {"kind": "question"}, {"kind": None}, {"title": ""}, {"title": "   "}, {"title": "가" * 121},
            {"title": None}, {"body": "가" * 5001}, {"body": 1},
            {"context": {"route": "#/home", "screen_text": "금액"}}, {"context": {"route": "가" * 301}},
            {"context": {"route": 1}}, {"context": "route"}, {"context": [1]},
            {"status": "done"}, {"app_version": "9.9.9"}, {"app_commit": "x"}, {"id": 99}, {"unknown": 1},
            {"resolution": "x"}, {"fixed_in": "x"},
        ]
        for extra in rejected:
            with self.subTest(extra):
                self.assert_error(self.client.post("/api/issues", json={**base, **extra}), 422, str(extra))
        for missing in ({"kind": "bug"}, {"title": "제목"}, {}):
            with self.subTest(missing=missing):
                self.assert_error(self.client.post("/api/issues", json=missing), 422)
        self.assert_error(self.client.post("/api/issues", json=[base]), 422)
        self.assertEqual(self.issues()["total"], 0)
        self.assertEqual(self.new_issue(title="가" * 120, body="나" * 5000,
                                        context={"route": "가" * 300})["title"], "가" * 120)

    def test_unknown_asset_is_rejected_and_a_real_one_is_linked(self):
        self.assert_error(self.client.post("/api/issues", json={"kind": "bug", "title": "제목",
                                                                "asset_id": "00000000-0000-0000-0000-000000000000"}),
                          (404, 422))
        asset = self.upload_one()
        issue = self.new_issue(asset_id=asset["id"])
        self.assertEqual(issue["asset_id"], asset["id"])

    def test_deleting_the_capture_unlinks_the_issue(self):
        asset = self.upload_one()
        issue = self.new_issue(asset_id=asset["id"], body="이 캡처가 이상해요")
        self.assertEqual(self.client.delete(f"/api/assets/{asset['id']}").status_code, 200)
        after = self.get_json(f"/api/issues/{issue['id']}")
        self.assertIsNone(after["asset_id"])
        self.assertEqual(after["body"], "이 캡처가 이상해요", "캡처를 지웠더니 이슈가 바뀌었습니다.")

    def test_body_is_not_written_to_the_log(self):
        """B7 지킬 것: 본문에는 금액·종목이 있을 수 있으니 로그에 찍지 않는다."""
        marker = "로그금지표시-7f3a"
        records = []

        class Collect(logging.Handler):
            def emit(self, record):
                records.append(self.format(record))

        handler = Collect(level=logging.DEBUG)
        root = logging.getLogger()
        previous = root.level
        root.addHandler(handler)
        root.setLevel(logging.DEBUG)
        try:
            issue = self.new_issue(title="로그 확인", body=marker)
            self.patch_issue_ok(issue["id"], {"body": marker + " 고침", "resolution": marker})
            self.issues()
        finally:
            root.removeHandler(handler)
            root.setLevel(previous)
        self.assertFalse([line for line in records if marker in line], "로그에 이슈 본문이 찍혔습니다.")

    def test_needs_login_and_same_origin(self):
        issue = self.new_issue()
        evil = {"Origin": "http://evil.example"}
        self.assert_error(self.client.post("/api/issues", json={"kind": "bug", "title": "x"}, headers=evil), 403)
        self.assert_error(self.patch_issue(issue["id"], {"title": "x"}, headers=evil), 403)
        self.assert_error(self.client.delete(f"/api/issues/{issue['id']}", headers=evil), 403)
        self.forget_cookies()
        for method, path, kwargs in (
            ("GET", "/api/issues", {}), ("POST", "/api/issues", {"json": {"kind": "bug", "title": "x"}}),
            ("GET", f"/api/issues/{issue['id']}", {}), ("PATCH", f"/api/issues/{issue['id']}", {"json": {"title": "x"}}),
            ("DELETE", f"/api/issues/{issue['id']}", {}),
            ("POST", f"/api/issues/{issue['id']}/attachments", {"files": {"file": ("a.png", png_bytes(), "image/png")}}),
        ):
            with self.subTest(f"{method} {path}"):
                self.assert_error(self.client.request(method, path, **kwargs), 401)
        self.assertTrue(self.login().is_success)
        self.assertEqual(self.get_json(f"/api/issues/{issue['id']}")["title"], issue["title"])


class IssueEditTests(IssueCase):
    def setUp(self):
        super().setUp()
        self.issue = self.new_issue(kind="bug", title="원래 제목", body="원래 내용",
                                    context={"route": "#/home", "theme": "light"})

    def test_patch_keeps_omitted_fields(self):
        updated = self.patch_issue_ok(self.issue["id"], {"title": "고친 제목", "kind": "request"})
        expected = {**self.issue, "title": "고친 제목", "kind": "request"}
        for key in ISSUE_KEYS - {"updated_at"}:
            self.assertEqual(updated[key], expected[key], key)
        self.assertGreaterEqual(parse_uploaded_at(updated["updated_at"]), parse_uploaded_at(self.issue["updated_at"]))

    def test_close_and_reopen(self):
        done = self.patch_issue_ok(self.issue["id"], {"status": "done", "resolution": "달력 이동을 고쳤습니다.",
                                                      "fixed_in": "abc1234"})
        self.assertEqual((done["status"], done["resolution"], done["fixed_in"]), ("done", "달력 이동을 고쳤습니다.", "abc1234"))
        self.assertIsNotNone(done["closed_at"])
        reopened = self.patch_issue_ok(self.issue["id"], {"status": "open"})
        self.assertIsNone(reopened["closed_at"])
        self.assertEqual(reopened["resolution"], "달력 이동을 고쳤습니다.", "다시 열어도 처리 내용은 남는다")
        self.assertIsNotNone(self.patch_issue_ok(self.issue["id"], {"status": "wontfix"})["closed_at"])
        self.assertIsNone(self.patch_issue_ok(self.issue["id"], {"status": "in_progress"})["closed_at"])
        self.assertIsNone(self.patch_issue_ok(self.issue["id"], {"fixed_in": None})["fixed_in"])

    def test_patch_rejections_change_nothing(self):
        before = self.get_json(f"/api/issues/{self.issue['id']}")
        for body in (
            {"status": "closed"}, {"status": "active"}, {"kind": "idea"}, {"title": ""}, {"title": "가" * 121},
            {"body": "가" * 5001}, {"resolution": "가" * 2001}, {"fixed_in": "가" * 41},
            {"context": {"route": "#/x"}}, {"asset_id": None}, {"app_version": "1"}, {"closed_at": None},
            {"id": 7}, {"unknown": 1}, [], "x",
        ):
            with self.subTest(str(body)):
                self.assert_error(self.patch_issue(self.issue["id"], body), 422, str(body))
        self.assertEqual(self.get_json(f"/api/issues/{self.issue['id']}"), before)
        boundary = self.patch_issue_ok(self.issue["id"], {"resolution": "가" * 2000, "fixed_in": "f" * 40})
        self.assertEqual((len(boundary["resolution"]), boundary["fixed_in"]), (2000, "f" * 40))

    def test_missing_ids(self):
        for path in ("/api/issues/999", "/api/issues/0"):
            with self.subTest(path):
                self.assert_error(self.client.get(path), 404)
                self.assert_error(self.patch_issue(path.rsplit("/", 1)[1], {"title": "x"}), 404)
                self.assert_error(self.client.delete(path), 404)
        self.assert_error(self.client.get("/api/issues/abc"), MALFORMED_ID_STATUSES)
        self.assertEqual(self.client.delete(f"/api/issues/{self.issue['id']}").json(), {"ok": True})
        self.assert_error(self.client.get(f"/api/issues/{self.issue['id']}"), 404)
        self.assert_error(self.client.delete(f"/api/issues/{self.issue['id']}"), 404)


# ---------------------------------------------------------------------------
# 목록·counts·필터
# ---------------------------------------------------------------------------


class IssueListTests(IssueCase):
    """만든 순서: 1 bug open, 2 request in_progress, 3 bug done, 4 request wontfix, 5 bug open."""

    def setUp(self):
        super().setUp()
        self.made = [self.new_issue(kind=kind, title=f"이슈 {n}") for n, kind in
                     enumerate(("bug", "request", "bug", "request", "bug"), start=1)]
        for issue, status in zip(self.made[1:4], ("in_progress", "done", "wontfix")):
            self.patch_issue_ok(issue["id"], {"status": status})

    def ids(self, body):
        return [item["id"] for item in body["items"]]

    def test_newest_first_and_counts(self):
        body = self.issues()
        self.assertEqual(self.ids(body), [5, 4, 3, 2, 1])
        self.assertEqual(body["total"], 5)
        self.assertEqual(body["counts"], {"open": 2, "in_progress": 1, "question": 0, "done": 1, "wontfix": 1})

    def test_filters_and_counts_ignore_filters(self):
        for params, expected in (
            ({"status": "open"}, [5, 1]), ({"status": "in_progress"}, [2]), ({"status": "done"}, [3]),
            ({"status": "wontfix"}, [4]), ({"status": "active"}, [5, 2, 1]), ({"kind": "bug"}, [5, 3, 1]),
            ({"kind": "request", "status": "active"}, [2]), ({"kind": "request", "status": "done"}, []),
        ):
            with self.subTest(str(params)):
                body = self.issues(**params)
                self.assertEqual(self.ids(body), expected)
                self.assertEqual(body["total"], len(expected))
                self.assertEqual(body["counts"], {"open": 2, "in_progress": 1, "question": 0, "done": 1, "wontfix": 1},
                                 "counts는 필터와 무관한 전체 수")

    def test_paging_and_validation(self):
        body = self.issues(limit=2, offset=1)
        self.assertEqual((self.ids(body), body["total"]), ([4, 3], 5))
        for params in ({"limit": 1}, {"limit": 200}):
            self.assertEqual(self.client.get("/api/issues", params=params).status_code, 200)
        for params in ({"limit": 0}, {"limit": 201}, {"offset": -1}, {"status": "closed"}, {"status": "ACTIVE"},
                       {"kind": "idea"}, {"limit": "x"}):
            with self.subTest(str(params)):
                self.assert_error(self.client.get("/api/issues", params=params), 422)

    def test_default_limit_is_50(self):
        for n in range(46):
            self.new_issue(title=f"추가 {n}")
        body = self.issues()
        self.assertEqual((len(body["items"]), body["total"]), (50, 51))
        self.assertEqual(body["items"][0]["id"], 51)

    def test_list_follows_status_changes(self):
        self.patch_issue_ok(5, {"status": "done"})
        self.assertEqual(self.issues()["counts"], {"open": 1, "in_progress": 1, "question": 0, "done": 2, "wontfix": 1})
        self.assertEqual(self.ids(self.issues(status="active")), [2, 1])

    def test_question_status(self):
        """F38: question은 닫힌 상태가 아니고, active에서 빠지며, counts에 따로 센다."""
        asked = self.patch_issue_ok(1, {"status": "question", "resolution": "입력한 날짜가 맞는지 확인해 주세요."})
        self.assertEqual((asked["status"], asked["closed_at"]), ("question", None))
        self.assertEqual(asked["resolution"], "입력한 날짜가 맞는지 확인해 주세요.")
        body = self.issues()
        self.assertEqual(body["counts"], {"open": 1, "in_progress": 1, "question": 1, "done": 1, "wontfix": 1})
        self.assertEqual(self.ids(self.issues(status="question")), [1])
        self.assertEqual(self.ids(self.issues(status="active")), [5, 2], "active는 open+in_progress만")
        # 닫힌 제보를 되물으면 closed_at이 비고, 답과 함께 다시 열 수 있다.
        self.assertIsNone(self.patch_issue_ok(3, {"status": "question"})["closed_at"])
        replied = self.patch_issue_ok(1, {"status": "open", "body": "이슈 1\n\n— 답변 (2026-12-06)\n날짜는 맞아요"})
        self.assertEqual((replied["status"], replied["closed_at"]), ("open", None))
        self.assertTrue(replied["body"].endswith("날짜는 맞아요"))
        self.assertEqual(self.ids(self.issues(status="question")), [3])


# ---------------------------------------------------------------------------
# 첨부
# ---------------------------------------------------------------------------


class IssueAttachmentTests(IssueCase):
    def setUp(self):
        super().setUp()
        self.issue = self.new_issue(title="첨부 확인")

    def test_attach_view_and_remove(self):
        data = unique_png(size=(30, 20))
        issue = self.attach_ok(self.issue["id"], data, filename="../../evil.png")
        self.assertEqual(len(issue["attachments"]), 1)
        attachment = issue["attachments"][0]
        self.assertEqual((attachment["width"], attachment["height"]), (30, 20))
        response = self.client.get(attachment["url"])
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.content, data, "원본 그대로 보관해야 합니다.")
        self.assertEqual(media_type(response), "image/png")
        self.assertEqual(cache_directives(response), {"private", "no-store"})
        self.assert_security_headers(response, "첨부")
        self.assertEqual(self.get_json(f"/api/issues/{self.issue['id']}")["attachments"], issue["attachments"])
        # 데이터 폴더의 issues/ 아래에 있고 파일 이름을 경로로 쓰지 않는다
        stored = [name for name, content in read_all_files(self.data_dir) if content == data]
        self.assertEqual(len(stored), 1)
        self.assertTrue(stored[0].startswith("issues/"), stored)
        self.assertNotIn("evil", stored[0])
        self.assertFalse((self.data_dir.parent / "evil.png").exists())
        # 지우기
        response = self.client.delete(attachment["url"])
        self.assertEqual(response.status_code, 200, response.text[:300])
        self.assertEqual(response.json()["attachments"], [])
        self.assert_error(self.client.get(attachment["url"]), 404)
        self.assertEqual([name for name, content in read_all_files(self.data_dir) if content == data], [])

    def test_formats_are_judged_by_content(self):
        for label, data, filename, ctype in (
            ("JPEG", jpeg_bytes(size=(40, 30)), "a.jpg", "image/jpeg"),
            ("WebP", webp_bytes(size=(20, 10)), "b.webp", "image/webp"),
            ("PNG인데 .jpg", unique_png(), "c.jpg", "image/jpeg"),
        ):
            with self.subTest(label):
                issue = self.new_issue(title=label)
                attached = self.attach_ok(issue["id"], data, filename=filename, content_type=ctype)
                self.assertEqual(len(attached["attachments"]), 1)
        for label, data, filename, ctype in (
            ("글자 파일", "이미지가 아닙니다".encode(), "note.png", "image/png"),
            ("GIF", self.gif(), "a.gif", "image/gif"),
            ("잘린 PNG", png_bytes(size=(64, 64))[:40], "cut.png", "image/png"),
            ("빈 파일", b"", "empty.png", "image/png"),
        ):
            with self.subTest(label):
                self.assert_error(self.attach(self.issue["id"], data, filename, ctype), UNDECODABLE_STATUS, label)
        self.assertEqual(self.get_json(f"/api/issues/{self.issue['id']}")["attachments"], [])

    def gif(self):
        from PIL import Image
        buffer = io.BytesIO()
        Image.new("RGB", (8, 8), (1, 2, 3)).save(buffer, "GIF")
        return buffer.getvalue()

    def test_three_per_issue(self):
        for _ in range(3):
            issue = self.attach_ok(self.issue["id"], unique_png())
        self.assertEqual(len(issue["attachments"]), 3)
        self.assert_error(self.attach(self.issue["id"], unique_png()), ATTACHMENT_COUNT_STATUSES, "4번째 첨부")
        self.assertEqual(len(self.get_json(f"/api/issues/{self.issue['id']}")["attachments"]), 3)
        self.client.delete(issue["attachments"][0]["url"])
        self.assertEqual(len(self.attach_ok(self.issue["id"], unique_png())["attachments"]), 3, "지우면 다시 붙일 수 있다")

    def test_size_and_pixel_limits(self):
        small_enough = noise_png(1150, 1400)       # 10진 5,000,000바이트 미만
        self.assertLess(len(small_enough), 5_000_000)
        self.attach_ok(self.issue["id"], small_enough)
        too_big = noise_png(1400, 1300)            # 5MiB(5,242,880바이트) 초과
        self.assertGreater(len(too_big), 5 * 1024 * 1024)
        self.assert_error(self.attach(self.issue["id"], too_big), 413, "5MB 초과")
        self.assert_error(self.attach(self.issue["id"], blank_png(8001, 5000)), PIXEL_LIMIT_STATUS, "4천만 화소 초과")
        self.assertEqual(len(self.get_json(f"/api/issues/{self.issue['id']}")["attachments"]), 1)

    def test_attachments_need_login_and_are_not_static(self):
        issue = self.attach_ok(self.issue["id"], unique_png())
        url = issue["attachments"][0]["url"]
        stored = [name for name, _ in read_all_files(self.data_dir) if name.startswith("issues/")]
        self.forget_cookies()
        self.assert_error(self.client.get(url), 401)
        self.assert_error(self.client.delete(url), 401)
        for path in stored:
            for prefix in ("/", "/static/", "/data/"):
                with self.subTest(prefix + path):
                    self.assertNotEqual(self.client.get(prefix + path).status_code, 200)

    def test_wrong_issue_or_attachment(self):
        issue = self.attach_ok(self.issue["id"], unique_png())
        aid = issue["attachments"][0]["id"]
        other = self.new_issue(title="다른 이슈")
        self.assert_error(self.client.get(f"/api/issues/{other['id']}/attachments/{aid}"), 404,
                          "다른 이슈의 주소로 첨부를 볼 수 있습니다.")
        self.assert_error(self.attach(999, unique_png()), 404)
        self.assert_error(self.client.get(f"/api/issues/{self.issue['id']}/attachments/00000000-0000-0000-0000-000000000000"),
                          404)

    def test_deleting_the_issue_deletes_its_files(self):
        data = unique_png()
        self.attach_ok(self.issue["id"], data)
        before = data_files(self.data_dir)
        self.assertEqual(self.client.delete(f"/api/issues/{self.issue['id']}").json(), {"ok": True})
        self.assertEqual([name for name, content in read_all_files(self.data_dir) if content == data], [])
        self.assertLess(len(data_files(self.data_dir)), len(before))


# ---------------------------------------------------------------------------
# 백업
# ---------------------------------------------------------------------------


class IssueBackupTests(IssueCase):
    REQUIRES = ("issues", "backup")

    def test_backup_has_issues_and_attachments(self):
        issue = self.new_issue(title="백업이슈제목", body="백업 확인 내용")
        data = unique_png()
        self.attach_ok(issue["id"], data)
        response = self.client.get("/api/export/backup")
        self.assertEqual(response.status_code, 200, response.text[:300])
        archive = zipfile.ZipFile(io.BytesIO(response.content))
        contents = {info.filename: archive.read(info) for info in archive.infolist() if not info.is_dir()}
        self.assertIn(data, [content for name, content in contents.items() if name.startswith("issues/")],
                      "첨부가 백업의 issues/ 아래에 없습니다.")
        self.assertTrue(contents.get("moa.sqlite3", b"").startswith(SQLITE_MAGIC))
        root = Path(tempfile.mkdtemp(prefix="ibk-", dir=SESSION_TMP))
        self.addCleanup(shutil.rmtree, root, True)
        (root / "copy.db").write_bytes(contents["moa.sqlite3"])
        connection = sqlite3.connect(root / "copy.db")
        try:
            found = False
            for (table,) in connection.execute("SELECT name FROM sqlite_master WHERE type='table'"):
                quoted = '"' + table.replace('"', '""') + '"'
                for row in connection.execute(f"SELECT * FROM {quoted}"):
                    found = found or any(isinstance(v, str) and "백업이슈제목" in v for v in row)
        finally:
            connection.close()
        self.assertTrue(found, "백업 DB에 이슈가 없습니다.")


# ---------------------------------------------------------------------------
# F38: 옛 DB(question을 받지 않는 CHECK) 판 올리기
# ---------------------------------------------------------------------------

OLD_ISSUES_SQL = """CREATE TABLE issues (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK (kind IN ('bug', 'request')),
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'done', 'wontfix')),
    resolution TEXT NOT NULL DEFAULT '',
    fixed_in TEXT,
    context TEXT NOT NULL DEFAULT '{}',
    app_version TEXT,
    app_commit TEXT,
    asset_id TEXT REFERENCES assets(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    closed_at TEXT
)"""


class IssueQuestionMigrationTests(IssueCase):
    def make_old_database(self):
        """지금 서버로 제보 1·2·3을 만들고(2에 첨부, 3은 닫음, 4는 지움) 표를 4판 모양으로 되돌린다."""
        for n in range(1, 5):
            self.new_issue(title=f"옛 제보 {n}", body=f"내용 {n}")
        self.attachment = self.attach_ok(2, unique_png())["attachments"][0]
        self.patch_issue_ok(3, {"status": "done", "resolution": "고쳤습니다.", "fixed_in": "0.20.4"})
        self.assertEqual(self.client.delete("/api/issues/4").json(), {"ok": True})
        self.before = {item["id"]: item for item in self.issues()["items"]}
        self.server.close()

        connection = sqlite3.connect(self.data_dir / "moa.sqlite3", isolation_level=None)
        try:
            connection.execute("PRAGMA foreign_keys = OFF")
            connection.execute("BEGIN")
            seq = connection.execute("SELECT seq FROM sqlite_sequence WHERE name = 'issues'").fetchone()[0]
            connection.execute(OLD_ISSUES_SQL.replace("CREATE TABLE issues", "CREATE TABLE issues_old", 1))
            connection.execute("INSERT INTO issues_old SELECT * FROM issues")
            connection.execute("DROP TABLE issues")
            connection.execute("ALTER TABLE issues_old RENAME TO issues")
            connection.execute("CREATE INDEX IF NOT EXISTS issues_by_status ON issues (status, id)")
            connection.execute("CREATE INDEX IF NOT EXISTS issues_by_asset ON issues (asset_id)")
            connection.execute("UPDATE sqlite_sequence SET seq = ? WHERE name = 'issues'", (seq,))
            connection.execute("PRAGMA user_version = 4")
            connection.execute("COMMIT")
            with self.assertRaises(sqlite3.IntegrityError, msg="옛 CHECK는 question을 받지 않아야 시험이 된다"):
                connection.execute("UPDATE issues SET status = 'question' WHERE id = 1")
            self.assertEqual(connection.execute("PRAGMA foreign_key_check").fetchall(), [])
        finally:
            connection.close()

    def restart(self):
        self.server = self.start_server(self.data_dir)
        self.client = self.server.client
        self.assertTrue(self.login().is_success)

    def test_old_database_accepts_question_and_keeps_everything(self):
        self.make_old_database()
        self.restart()
        after = {item["id"]: item for item in self.issues()["items"]}
        self.assertEqual(after, self.before, "판 올리기 뒤 제보가 그대로여야 한다")
        image = self.client.get(f"/api/issues/2/attachments/{self.attachment['id']}")
        self.assertEqual(image.status_code, 200, "첨부가 그대로 이어져야 한다")

        asked = self.patch_issue_ok(1, {"status": "question", "resolution": "확인해 주세요."})
        self.assertEqual((asked["status"], asked["closed_at"]), ("question", None))
        self.assertEqual(self.issues()["counts"], {"open": 1, "in_progress": 0, "question": 1, "done": 1, "wontfix": 0})
        self.assertEqual(self.new_issue()["id"], 5, "판 올리기 뒤 지운 번호 4를 다시 썼습니다.")

        # 첨부 행은 여전히 제보에 묶여 있다(제보를 지우면 함께 지워진다).
        self.assertEqual(self.client.delete("/api/issues/2").json(), {"ok": True})
        connection = sqlite3.connect(self.data_dir / "moa.sqlite3")
        try:
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM issue_attachments").fetchone()[0], 0)
            self.assertEqual(connection.execute("PRAGMA foreign_key_check").fetchall(), [])
            names = {row[0] for row in connection.execute("SELECT name FROM sqlite_master")}
            self.assertLessEqual({"issues", "issues_by_status", "issues_by_asset"}, names)
            self.assertNotIn("issues_v5", names)
        finally:
            connection.close()

    def test_restart_after_upgrade_changes_nothing(self):
        self.make_old_database()
        self.restart()
        self.patch_issue_ok(1, {"status": "question"})
        self.server.close()
        self.restart()
        self.assertEqual(self.get_json("/api/issues/1")["status"], "question")
        self.assertEqual(self.new_issue()["id"], 5)


if __name__ == "__main__":
    import unittest

    unittest.main()
