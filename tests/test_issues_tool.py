"""개발 쪽 이슈 도구 계약 테스트. 기준: docs/api-contract.md "이슈 › 개발 쪽 도구 tools/issues.py"(계약 a1bb0f6).

테스트 서버(TestClient)가 데이터 폴더를 연 채로 도구를 하위 프로세스로 돌린다. `sync`는 항상 임시 `--out`으로만
쓴다(저장소의 issues/를 건드리지 않는다). 도구는 표준 라이브러리만 써야 하므로 `python -S`(site-packages 없음)로 돌린다.
"""

import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from moa_testkit import REPO_ROOT, SESSION_TMP, unique_png  # noqa: E402
from test_issues import IssueCase, repo_version  # noqa: E402

TOOL = REPO_ROOT / "tools" / "issues.py"
FRONT_KEYS = {"id", "kind", "status", "created", "app_version", "app_commit", "fixed_in"}


def front_matter(text):
    """A72: 앞머리는 첫 줄의 '---'부터 다음 '---'까지의 'key: value' 줄."""
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return None
    values = {}
    for line in lines[1:]:
        if line.strip() == "---":
            return values
        if ":" in line:
            key, value = line.split(":", 1)
            values[key.strip()] = value.strip().strip('"').strip("'")
    return None


class IssueToolCase(IssueCase):
    REQUIRES = ("issues", "issues_tool")

    def setUp(self):
        super().setUp()
        self.work = Path(tempfile.mkdtemp(prefix="tool-", dir=SESSION_TMP))
        self.addCleanup(shutil.rmtree, self.work, True)
        self.out = self.work / "issues"
        self.first = self.new_issue(kind="bug", title="달력이 다음 달로 안 넘어가요", body="무엇을 했는지\n두 번째 줄",
                                    context={"route": "#/calendar", "theme": "dark"})
        self.attach_ok(self.first["id"], unique_png())
        self.attach_ok(self.first["id"], unique_png())
        self.second = self.new_issue(kind="request", title="월별 보기를 더해 주세요")
        gone = self.new_issue(kind="bug", title="지울 이슈")
        self.client.delete(f"/api/issues/{gone['id']}")
        self.fourth = self.new_issue(kind="bug", title="이미 고친 문제")
        self.patch_issue_ok(self.fourth["id"], {"status": "done", "resolution": "고쳤습니다", "fixed_in": "abc1234"})
        self.data_option_first = True

    def tool(self, *args, check=True, use_env=False):
        """--data를 주고 돌린다. A74: --data의 위치(하위 명령 앞·뒤)는 계약에 없으므로 앞에서 안 되면 뒤에 둔다."""
        env = {key: value for key, value in os.environ.items() if not key.startswith("MOA_")}
        env["PYTHONIOENCODING"] = "utf-8"
        base = [sys.executable, "-S", str(TOOL)]
        if use_env:
            env["MOA_DATA_DIR"] = str(self.data_dir)
            commands = [base + list(args)]
        else:
            before = base + ["--data", str(self.data_dir)] + list(args)
            after = base + list(args[:1]) + ["--data", str(self.data_dir)] + list(args[1:])
            commands = [before, after] if self.data_option_first else [after, before]
        for index, command in enumerate(commands):
            completed = subprocess.run(command, cwd=self.work, env=env, capture_output=True, text=True,
                                       encoding="utf-8", errors="replace", timeout=60)
            usage_error = completed.returncode == 2 and "usage" in (completed.stderr or "").lower()
            if usage_error and index + 1 < len(commands):
                self.data_option_first = not self.data_option_first
                continue
            break
        if check:
            self.assertEqual(completed.returncode, 0, f"{' '.join(args)}: {completed.stderr[-1500:]}")
        return completed

    def api_issue(self, issue_id):
        return self.get_json(f"/api/issues/{issue_id}")


class IssueToolReadTests(IssueToolCase):
    def test_list(self):
        out = self.tool("list").stdout
        for title in (self.first["title"], self.second["title"], self.fourth["title"]):
            self.assertIn(title, out)
        self.assertNotIn("지울 이슈", out)
        active = self.tool("list", "--status", "active").stdout
        self.assertIn(self.first["title"], active)
        self.assertIn(self.second["title"], active)
        self.assertNotIn(self.fourth["title"], active, "active는 open+in_progress")

    def test_show(self):
        out = self.tool("show", str(self.first["id"])).stdout
        self.assertIn(self.first["title"], out)
        self.assertIn("두 번째 줄", out)
        out = self.tool("show", str(self.fourth["id"])).stdout
        self.assertIn("고쳤습니다", out)
        self.assertIn("abc1234", out)

    def test_unknown_id_fails(self):
        """A73: 없는 번호는 0이 아닌 종료 코드."""
        for args in (("show", "999"), ("close", "999", "--fixed-in", "x", "--note", "y"), ("start", "999"),
                     ("reopen", "999")):
            with self.subTest(args):
                self.assertNotEqual(self.tool(*args, check=False).returncode, 0)

    def test_data_dir_from_environment(self):
        self.assertIn(self.first["title"], self.tool("list", use_env=True).stdout)

    def test_reading_changes_nothing(self):
        before = self.issues()
        self.tool("list")
        self.tool("show", str(self.first["id"]))
        self.assertEqual(self.issues(), before)


class IssueToolSyncTests(IssueToolCase):
    def files(self):
        return {path.name: path.read_bytes() for path in sorted(self.out.rglob("*")) if path.is_file()}

    def test_sync_writes_one_markdown_file_per_issue(self):
        self.tool("sync", "--out", str(self.out))
        files = self.files()
        self.assertEqual(set(files), {"0001-bug.md", "0002-request.md", "0004-bug.md"},
                         "이슈마다 번호 네 자리-종류.md 하나, 첨부 이미지는 옮기지 않는다")
        first = files["0001-bug.md"].decode("utf-8")
        meta = front_matter(first)
        self.assertIsNotNone(meta, "앞머리(front matter)가 없습니다.")
        self.assertLessEqual(FRONT_KEYS, set(meta), meta)
        self.assertEqual((int(meta["id"]), meta["kind"], meta["status"], meta["app_version"]),
                         (1, "bug", "open", repo_version()))
        self.assertIn(self.first["title"], first)
        self.assertIn("두 번째 줄", first)
        self.assertTrue([line for line in first.splitlines() if "첨부" in line and "2" in line],
                        "첨부 장수가 적혀 있지 않습니다(A75).")
        fourth = files["0004-bug.md"].decode("utf-8")
        meta = front_matter(fourth)
        self.assertEqual((meta["status"], meta["fixed_in"]), ("done", "abc1234"))
        self.assertIn("고쳤습니다", fourth)

    def test_sync_twice_gives_the_same_files(self):
        self.tool("sync", "--out", str(self.out))
        first = self.files()
        self.tool("sync", "--out", str(self.out))
        self.assertEqual(self.files(), first)

    def test_sync_follows_changes(self):
        self.tool("sync", "--out", str(self.out))
        self.patch_issue_ok(self.second["id"], {"title": "월별 보기를 꼭 더해 주세요", "status": "in_progress"})
        self.tool("sync", "--out", str(self.out))
        text = (self.out / "0002-request.md").read_text(encoding="utf-8")
        self.assertIn("월별 보기를 꼭 더해 주세요", text)
        self.assertEqual(front_matter(text)["status"], "in_progress")


class IssueToolWriteTests(IssueToolCase):
    """서버(테스트 클라이언트)가 DB를 연 채로 상태를 바꾼다."""

    def test_start_close_reopen_while_the_server_runs(self):
        issue_id = str(self.first["id"])
        self.tool("start", issue_id)
        self.assertEqual(self.api_issue(issue_id)["status"], "in_progress")
        self.tool("close", issue_id, "--fixed-in", "def5678", "--note", "달력 이동을 고침")
        closed = self.api_issue(issue_id)
        self.assertEqual((closed["status"], closed["fixed_in"], closed["resolution"]),
                         ("done", "def5678", "달력 이동을 고침"))
        self.assertIsNotNone(closed["closed_at"])
        self.assertEqual(self.issues(status="active")["counts"]["done"], 2)
        self.tool("reopen", issue_id)
        reopened = self.api_issue(issue_id)
        self.assertEqual(reopened["status"], "open")
        self.assertIsNone(reopened["closed_at"])
        # 서버는 계속 쓸 수 있고 번호도 이어진다
        self.assertEqual(self.new_issue(title="도구 뒤 새 이슈")["id"], 5)

    def test_close_then_sync(self):
        self.tool("close", str(self.second["id"]), "--fixed-in", "0.7.1", "--note", "추가했습니다")
        self.tool("sync", "--out", str(self.out))
        text = (self.out / "0002-request.md").read_text(encoding="utf-8")
        meta = front_matter(text)
        self.assertEqual((meta["status"], meta["fixed_in"]), ("done", "0.7.1"))
        self.assertIn("추가했습니다", text)

    def test_ask_sets_question_with_note(self):
        """F38: ask N --note는 확인 필요로 바꾸고 물어볼 말을 처리 내용에 남긴다."""
        issue_id = str(self.fourth["id"])
        self.tool("ask", issue_id, "--note", "입력한 날짜가 맞는지 확인해 주세요")
        asked = self.api_issue(issue_id)
        self.assertEqual((asked["status"], asked["resolution"], asked["closed_at"]),
                         ("question", "입력한 날짜가 맞는지 확인해 주세요", None))
        self.assertEqual(self.issues()["counts"]["question"], 1)
        self.assertIn("확인 필요", self.tool("list", "--status", "question").stdout)
        self.assertIn("확인 필요", self.tool("show", issue_id).stdout)
        for args in (("ask", issue_id, "--note", "  "), ("ask", issue_id), ("ask", "999", "--note", "확인")):
            with self.subTest(args):
                self.assertNotEqual(self.tool(*args, check=False).returncode, 0)
        self.assertEqual(self.api_issue(issue_id)["resolution"], "입력한 날짜가 맞는지 확인해 주세요")


if __name__ == "__main__":
    import unittest

    unittest.main()
