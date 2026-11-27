"""지속성·격리 계약 테스트: 같은 data_dir로 앱을 다시 만들었을 때 유지되는 것, data_dir끼리 섞이지 않는 것,
import만으로 데이터 폴더를 만들지 않는 것, MOA_DATA_DIR 사용."""

import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from moa_testkit import (  # noqa: E402
    OK,
    REPO_ROOT,
    SESSION_TMP,
    MoaTestCase,
    data_files,
    png_bytes,
    read_all_files,
    session_cookie,
    unique_png,
)


class RestartTests(MoaTestCase):
    def restart(self):
        """같은 data_dir로 앱을 새로 만든다. 새 클라이언트라 쿠키는 없다."""
        self.server.close()
        self.server = self.start_server(self.data_dir)
        self.client = self.server.client

    def snapshot(self):
        return {
            "list": self.search(limit=200),
            "upload_list": self.search(limit=200, date_basis="upload"),
            "stats": self.get_json("/api/stats"),
            "instruments": self.get_json("/api/instruments"),
            "tags": self.get_json("/api/tags"),
            "calendar": self.get_json("/api/calendar", month="2026-02"),
            "upload_calendar": {
                month: self.get_json("/api/calendar", month=month, date_basis="upload")
                for month in sorted({item["upload_date"][:7] for item in self.search(limit=200)["items"]})
            },
        }

    def test_account_survives_restart(self):
        self.restart()
        self.assertEqual(
            self.auth_status(), {"setup_required": False, "authenticated": False, "username": None}
        )
        self.assert_error(self.client.get("/api/stats"), 401)
        self.assert_error(self.setup_owner("second-owner", "another-passphrase"), 409)
        self.assert_error(self.login(password="not-the-passphrase"), 401)
        self.assertEqual(self.login().status_code, OK)
        self.assertEqual(self.auth_status()["username"], self.USERNAME)

    def test_session_survives_restart(self):
        """A27: 서버에 토큰 해시를 저장하고 쿠키가 14일이므로 재시작으로 로그인이 풀리지 않는다고 본다."""
        token = self.session_token
        self.assertTrue(token)
        self.restart()
        replay = {"Cookie": f"moa_session={token}"}
        self.assertEqual(self.client.get("/api/stats", headers=replay).status_code, 200)
        # 재시작 전에 로그아웃한 토큰은 재시작 뒤에도 쓸 수 없다
        self.assertEqual(self.client.post("/api/auth/logout", headers=replay).status_code, OK)
        self.forget_cookies()
        self.restart()
        self.assert_error(self.client.get("/api/stats", headers=replay), 401)

    def test_assets_metadata_and_files_survive_restart(self):
        first = self.make_asset(
            data=png_bytes((640, 400), (30, 120, 200)), filename="기아 매수.png",
            title="기아 매수 기록", dates=["2026-02-02", "2026-02-10"], instruments=["기아", "NAVER"],
            tags=["분할매수"], kind="trade", side="buy", status="confirmed", note="메모", text="본문",
        )
        second = self.make_asset(dates=["2026-02-10"], instruments=["현대차"], tags=["장기"])
        third = self.make_asset()
        originals = {a["id"]: self.client.get(a["original_url"]).content for a in (first, second, third)}
        thumbnails = {a["id"]: self.client.get(a["thumbnail_url"]).content for a in (first, second, third)}
        before = self.snapshot()
        files_before = data_files(self.data_dir)

        self.restart()
        self.assertEqual(self.login().status_code, OK)
        self.assertEqual(self.snapshot(), before)
        for asset in (first, second, third):
            with self.subTest(asset["id"]):
                self.assertEqual(self.get_asset(asset["id"]), asset)
                self.assertEqual(self.client.get(asset["original_url"]).content, originals[asset["id"]])
                self.assertEqual(self.client.get(asset["thumbnail_url"]).content, thumbnails[asset["id"]])
        self.assertEqual(data_files(self.data_dir), files_before)

    def test_duplicate_detection_survives_restart(self):
        data = unique_png()
        asset = self.make_asset(data=data, title="재시작 전 사진", dates=["2026-02-02"])
        self.restart()
        self.assertEqual(self.login().status_code, OK)
        body = self.upload_ok([("again.png", data)], metadata={"title": "덮어쓰면 안 됨"})
        self.assertEqual(body, {"items": [], "duplicates": [asset]})
        self.assertEqual(self.search()["total"], 1)

    def test_first_stored_spelling_survives_restart(self):
        self.make_asset(instruments=["NAVER"], tags=["ETF"])
        self.restart()
        self.assertEqual(self.login().status_code, OK)
        later = self.make_asset(instruments=["naver"], tags=["etf"])
        self.assertEqual((later["instruments"], later["tags"]), (["NAVER"], ["ETF"]))
        self.assertEqual(self.get_json("/api/instruments")["items"][0]["count"], 2)

    def test_delete_survives_restart(self):
        data = unique_png()
        keep = self.make_asset(dates=["2026-02-02"])
        gone = self.make_asset(data=data, dates=["2026-02-03"])
        self.assertEqual(self.client.delete(f"/api/assets/{gone['id']}").status_code, 200)
        self.restart()
        self.assertEqual(self.login().status_code, OK)
        self.assert_error(self.client.get(f"/api/assets/{gone['id']}"), 404)
        self.assert_error(self.client.get(gone["original_url"]), 404)
        self.assertEqual(self.search(), {"items": [keep], "total": 1})
        again = self.upload_ok([("again.png", data)])
        self.assertEqual((len(again["items"]), again["duplicates"]), (1, []))

    def test_uploads_after_restart_keep_order(self):
        older = self.upload_one()
        self.restart()
        self.assertEqual(self.login().status_code, OK)
        newer = self.upload_one()
        self.assertEqual(self.search_ids(), [newer["id"], older["id"]])
        self.assertEqual(self.search_ids(date_basis="upload"), [newer["id"], older["id"]])


class DataDirIsolationTests(MoaTestCase):
    def test_two_data_dirs_do_not_share_anything(self):
        data = unique_png()
        asset_a = self.make_asset(data=data, title="A의 사진", dates=["2026-02-02"], instruments=["기아"])
        token_a = self.session_token
        files_a = data_files(self.data_dir)

        other = self.start_server()
        b = other.client
        self.assertEqual(
            self.auth_status(client=b), {"setup_required": True, "authenticated": False, "username": None}
        )
        # 같은 사용자명으로 만들어도 A의 쿠키는 B에서 통하지 않는다
        setup_b = self.setup_owner(client=b, password="b-only-passphrase")
        self.assertEqual(setup_b.status_code, OK, setup_b.text[:300])
        token_b = session_cookie(setup_b).value
        self.assertNotEqual(token_a, token_b)
        b.cookies.clear()
        self.assert_error(b.get("/api/stats", headers={"Cookie": f"moa_session={token_a}"}), 401, "A의 쿠키로 B")
        self.forget_cookies()
        self.assert_error(
            self.client.get("/api/stats", headers={"Cookie": f"moa_session={token_b}"}), 401, "B의 쿠키로 A"
        )
        self.assert_error(self.login(password="b-only-passphrase"), 401, "B의 비밀번호로 A")
        self.assertEqual(self.login().status_code, OK)
        self.assertEqual(self.login(client=b, password="b-only-passphrase").status_code, OK)

        # B에는 A의 사진·종목·통계가 없다
        self.assertEqual(self.search(client=b), {"items": [], "total": 0})
        self.assert_error(b.get(f"/api/assets/{asset_a['id']}"), 404)
        self.assert_error(b.get(asset_a["original_url"]), 404)
        self.assertEqual(self.get_json("/api/instruments", client=b), {"items": []})
        self.assertEqual(self.get_json("/api/stats", client=b)["assets"], 0)
        # 같은 파일이어도 B에서는 새 사진이다(다른 저장소 사이에 중복을 알려 주지 않는다)
        body_b = self.upload_ok([("same.png", data)], client=b)
        self.assertEqual((len(body_b["items"]), body_b["duplicates"]), (1, []))
        self.assertNotEqual(body_b["items"][0]["id"], asset_a["id"])
        # B의 변경은 A에 닿지 않는다
        self.assertEqual(self.client.delete(f"/api/assets/{body_b['items'][0]['id']}").status_code, 404)
        self.assertEqual(self.search(), {"items": [self.get_asset(asset_a["id"])], "total": 1})
        self.assertEqual(data_files(self.data_dir), files_a)

    def test_everything_is_written_inside_data_dir(self):
        root = self.data_dir.parents[2]
        self.make_asset(data=png_bytes((640, 400)), dates=["2026-02-02"], instruments=["기아"], tags=["장기"])
        self.logout()
        self.login(password="not-the-passphrase")
        self.login()
        outside = [
            str(path.relative_to(root)) for path in root.rglob("*")
            if path.is_file() and self.data_dir not in path.parents
        ]
        self.assertEqual(outside, [], "data_dir 밖에 파일이 생겼습니다.")
        self.assertTrue(read_all_files(self.data_dir), "data_dir에 아무것도 저장되지 않았습니다.")


_SUBPROCESS_TIMEOUT = 120


def _run_isolated(script, env_data_dir):
    """새 파이썬 프로세스에서 저장소 루트를 기준으로 script를 실행하고 마지막 줄의 JSON을 돌려준다."""
    env = {key: value for key, value in os.environ.items() if not key.startswith("MOA_")}
    env["MOA_DATA_DIR"] = str(env_data_dir)
    env["MOA_OCR"] = "off"
    env["PYTHONIOENCODING"] = "utf-8"
    completed = subprocess.run(
        [sys.executable, "-W", "ignore", "-c", script],
        cwd=REPO_ROOT, env=env, capture_output=True, text=True, encoding="utf-8",
        timeout=_SUBPROCESS_TIMEOUT,
    )
    if completed.returncode != 0:
        raise AssertionError(f"하위 프로세스 실패:\n{completed.stderr[-2000:]}")
    return json.loads(completed.stdout.strip().splitlines()[-1])


_IMPORT_ONLY = """
import json
import app.main
from app.main import app, create_app
print(json.dumps({"ok": True}))
"""

_DEFAULT_DIR = """
import io, json, os
from pathlib import Path
from PIL import Image
from fastapi.testclient import TestClient
from app.main import create_app
buffer = io.BytesIO()
Image.new("RGB", (32, 24), (12, 34, 56)).save(buffer, "PNG")
with TestClient(create_app()) as client:
    setup = client.post("/api/auth/setup", json={"username": "env-owner", "password": "env-passphrase"})
    upload = client.post("/api/assets", files=[("files", ("capture.png", buffer.getvalue(), "image/png"))])
print(json.dumps({"setup": setup.status_code, "upload": upload.status_code}))
"""

_EXPLICIT_DIR = """
import io, json
from PIL import Image
from fastapi.testclient import TestClient
from app.main import create_app
buffer = io.BytesIO()
Image.new("RGB", (32, 24), (65, 43, 21)).save(buffer, "PNG")
with TestClient(create_app(data_dir=DATA_DIR)) as client:
    setup = client.post("/api/auth/setup", json={"username": "arg-owner", "password": "arg-passphrase"})
    upload = client.post("/api/assets", files=[("files", ("capture.png", buffer.getvalue(), "image/png"))])
print(json.dumps({"setup": setup.status_code, "upload": upload.status_code}))
"""


class DataDirLocationTests(MoaTestCase):
    AUTO_LOGIN = False

    def fresh_path(self):
        base = Path(tempfile.mkdtemp(prefix="loc-", dir=SESSION_TMP))
        return base / "never" / "created" / "data"

    def test_import_does_not_create_the_data_dir(self):
        target = self.fresh_path()
        repo_data = REPO_ROOT / "data"
        repo_data_existed = repo_data.exists()
        _run_isolated(_IMPORT_ONLY, target)
        self.assertFalse(target.exists(), "import만으로 MOA_DATA_DIR 폴더가 생겼습니다.")
        self.assertFalse(target.parent.exists(), "import만으로 MOA_DATA_DIR의 상위 폴더가 생겼습니다.")
        if not repo_data_existed:
            self.assertFalse(repo_data.exists(), "import만으로 저장소의 data/가 생겼습니다.")

    def test_create_app_without_argument_uses_moa_data_dir(self):
        target = self.fresh_path()
        repo_data = REPO_ROOT / "data"
        repo_data_existed = repo_data.exists()
        result = _run_isolated(_DEFAULT_DIR, target)
        self.assertEqual(result, {"setup": 200, "upload": 200})
        self.assertTrue(target.is_dir(), "MOA_DATA_DIR에 저장하지 않았습니다.")
        self.assertTrue(data_files(target), "MOA_DATA_DIR에 사진 파일이 없습니다.")
        if not repo_data_existed:
            self.assertFalse(repo_data.exists(), "MOA_DATA_DIR이 있는데 저장소의 data/를 만들었습니다.")

    def test_explicit_data_dir_wins_over_moa_data_dir(self):
        env_target = self.fresh_path()
        self.assertFalse(env_target.exists())
        explicit = self.new_data_dir()
        script = _EXPLICIT_DIR.replace("DATA_DIR", repr(str(explicit)))
        result = _run_isolated(script, env_target)
        self.assertEqual(result, {"setup": 200, "upload": 200})
        self.assertFalse(env_target.exists(), "data_dir을 넘겼는데 MOA_DATA_DIR 폴더도 만들었습니다.")
        self.assertTrue(data_files(explicit), "넘긴 data_dir에 사진 파일이 없습니다.")


if __name__ == "__main__":
    import unittest

    unittest.main()
