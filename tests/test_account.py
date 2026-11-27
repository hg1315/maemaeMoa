"""전체 백업·비밀번호 변경 계약 테스트. 기준: docs/api-contract.md "통계·보유·내보내기 › 내보내기·가져오기, 계정".

이미지는 Pillow로 만든 단색 이미지다. 실제 캡처·계정 정보는 쓰지 않는다.
"""

import io
import re
import shutil
import sqlite3
import sys
import tempfile
import zipfile
from datetime import datetime
from pathlib import Path, PurePosixPath

sys.path.insert(0, str(Path(__file__).resolve().parent))

from moa_testkit import (  # noqa: E402
    OK, REPO_ROOT, SEOUL, SESSION_TMP, MoaTestCase, data_files, jpeg_bytes, media_type, open_image, session_cookie,
    unique_png,
)

SQLITE_MAGIC = b"SQLite format 3\x00"
NEW_PASSWORD = "moa-changed-passphrase"


class BackupTests(MoaTestCase):
    REQUIRES = ("backup",)

    def setUp(self):
        super().setUp()
        self.png = unique_png()
        self.jpeg = jpeg_bytes(size=(40, 30), color=(10, 200, 90))
        self.assets = self.upload_ok([("a.png", self.png), ("b.jpg", self.jpeg)])["items"]
        self.assertEqual(len(self.assets), 2)
        self.thumbnails = [self.client.get(asset["thumbnail_url"]).content for asset in self.assets]
        response = self.client.post("/api/trades", json={"date": "2026-02-02", "side": "buy", "note": "백업확인메모"})
        self.assertEqual(response.status_code, OK, response.text[:300])
        self.trade = response.json()

    def backup(self):
        response = self.client.get("/api/export/backup")
        self.assertEqual(response.status_code, 200, response.text[:300])
        self.assertEqual(media_type(response), "application/zip")
        self.assertIn("no-store", response.headers.get("cache-control", ""))
        return response

    def test_file_name(self):
        """계약 ee1b4af: maemae-moa-backup-YYYYMMDD-HHMM.zip (A63: Asia/Seoul 시각)."""
        before = datetime.now(SEOUL)
        disposition = self.backup().headers.get("content-disposition", "")
        after = datetime.now(SEOUL)
        match = re.fullmatch(r'attachment;\s*filename="maemae-moa-backup-(\d{8}-\d{4})\.zip"', disposition)
        self.assertIsNotNone(match, disposition)
        allowed = {moment.strftime("%Y%m%d-%H%M") for moment in (before, after)}
        self.assertIn(match.group(1), allowed)

    def test_zip_has_the_data_folder_layout_and_a_consistent_database(self):
        """계약 ee1b4af: 안의 모양은 데이터 폴더와 같다(moa.sqlite3, originals/, thumbnails/, missing-files.txt)."""
        archive = zipfile.ZipFile(io.BytesIO(self.backup().content))
        self.assertIsNone(archive.testzip(), "zip이 깨졌습니다.")
        contents = {info.filename: archive.read(info) for info in archive.infolist() if not info.is_dir()}
        tops = {name.split("/", 1)[0] + ("/" if "/" in name else "") for name in contents}
        self.assertLessEqual(tops, {"moa.sqlite3", "originals/", "thumbnails/", "missing-files.txt"}, sorted(tops))
        self.assertNotIn("missing-files.txt", contents, "빠진 파일이 없는데 missing-files.txt가 있습니다.")
        originals = [data for name, data in contents.items() if name.startswith("originals/")]
        thumbnails = [data for name, data in contents.items() if name.startswith("thumbnails/")]
        self.assertIn(self.png, originals, "PNG 원본이 originals/에 바이트 그대로 들어 있지 않습니다.")
        self.assertIn(self.jpeg, originals, "JPEG 원본이 originals/에 바이트 그대로 들어 있지 않습니다.")
        self.assertEqual(len(originals), 2)
        for thumbnail in self.thumbnails:
            self.assertIn(thumbnail, thumbnails, "썸네일이 thumbnails/에 들어 있지 않습니다.")
        self.assertIn("moa.sqlite3", contents)
        self.assertTrue(contents["moa.sqlite3"].startswith(SQLITE_MAGIC), "moa.sqlite3가 SQLite 파일이 아닙니다.")
        found = set()
        for value in self.database_strings(contents["moa.sqlite3"]):
            for wanted in (self.trade["id"], self.assets[0]["id"], self.assets[1]["id"], "백업확인메모"):
                if wanted in value:
                    found.add(wanted)
        self.assertEqual(len(found), 4, "DB 사본만으로(WAL 없이) 거래·사진 기록을 읽을 수 없습니다.")

    def test_missing_original_is_listed(self):
        """원본 파일이 사라졌으면 백업은 실패하지 않고 missing-files.txt에 적는다(A64: 그 줄에 사진 id나 파일 이름)."""
        removed = [self.data_dir / name for name in data_files(self.data_dir)
                   if (self.data_dir / name).read_bytes() == self.png]
        self.assertEqual(len(removed), 1, "PNG 원본 파일을 찾지 못했습니다.")
        removed[0].unlink()
        archive = zipfile.ZipFile(io.BytesIO(self.backup().content))
        self.assertIn("missing-files.txt", archive.namelist())
        listing = archive.read("missing-files.txt").decode("utf-8")
        self.assertTrue(self.assets[0]["id"] in listing or removed[0].name in listing, listing[:300])
        self.assertIn(self.jpeg, [archive.read(name) for name in archive.namelist()])

    def database_strings(self, data):
        """DB 파일 하나만 따로 풀어 열고 모든 표의 글자 값을 돌려준다(구현의 표 이름에 기대지 않는다)."""
        root = Path(tempfile.mkdtemp(prefix="backup-", dir=SESSION_TMP))
        self.addCleanup(shutil.rmtree, root, True)
        path = root / "copy.db"
        path.write_bytes(data)
        connection = sqlite3.connect(path)
        try:
            self.assertEqual(connection.execute("PRAGMA integrity_check").fetchone()[0], "ok")
            values = []
            tables = [row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")]
            for table in tables:
                quoted = '"' + table.replace('"', '""') + '"'
                for row in connection.execute(f"SELECT * FROM {quoted}"):
                    values.extend(value for value in row if isinstance(value, str))
            return values
        finally:
            connection.close()

    def test_entry_names_are_safe_relative_paths(self):
        """A60: 수동 복원 때 압축을 풀어도 데이터 폴더 밖으로 나가지 않는 이름."""
        archive = zipfile.ZipFile(io.BytesIO(self.backup().content))
        for name in archive.namelist():
            with self.subTest(name):
                path = PurePosixPath(name)
                self.assertFalse(path.is_absolute() or name.startswith("/"), name)
                self.assertNotIn("..", path.parts, name)
                self.assertNotIn("\\", name, name)
                self.assertNotRegex(name, r"^[A-Za-z]:", name)

    def test_no_plaintext_password_or_session_token(self):
        content = self.backup().content
        archive = zipfile.ZipFile(io.BytesIO(content))
        for info in archive.infolist():
            data = archive.read(info)
            self.assertNotIn(self.PASSWORD.encode(), data, info.filename)
            self.assertNotIn(self.session_token.encode(), data, info.filename)

    def test_backup_after_delete_has_no_deleted_original(self):
        self.assertEqual(self.client.delete(f"/api/assets/{self.assets[0]['id']}").status_code, 200)
        archive = zipfile.ZipFile(io.BytesIO(self.backup().content))
        blobs = [archive.read(info) for info in archive.infolist() if not info.is_dir()]
        self.assertNotIn(self.png, blobs)
        self.assertIn(self.jpeg, blobs)

    def test_needs_login(self):
        self.forget_cookies()
        self.assert_error(self.client.get("/api/export/backup"), 401)


class PasswordChangeTests(MoaTestCase):
    REQUIRES = ("password",)

    def change(self, current, new, cookie=None, **kwargs):
        headers = kwargs.pop("headers", {})
        if cookie is not None:
            headers["Cookie"] = f"moa_session={cookie}"
        return self.client.post("/api/auth/password", json={"current_password": current, "new_password": new},
                                headers=headers, **kwargs)

    def authorized(self, token):
        self.forget_cookies()
        return self.client.get("/api/trades", headers={"Cookie": f"moa_session={token}"}).status_code == 200

    def second_session(self):
        self.forget_cookies()
        token = session_cookie(self.login()).value
        self.forget_cookies()
        return token

    def test_change_keeps_this_session_and_ends_the_others(self):
        other = self.session_token
        mine = self.second_session()
        response = self.change(self.PASSWORD, NEW_PASSWORD, cookie=mine)
        self.assertEqual(response.status_code, 200, response.text[:300])
        self.assertEqual(response.json(), {"ok": True})
        rotated = session_cookie(response)
        current = rotated.value if rotated is not None and rotated.value else mine
        self.assertTrue(self.authorized(current), "바꾼 세션이 끊겼습니다.")
        self.assertFalse(self.authorized(other), "다른 세션이 남아 있습니다.")
        self.forget_cookies()
        self.assert_error(self.login(), 401)
        self.assertEqual(self.login(password=NEW_PASSWORD).status_code, OK)

    def test_wrong_current_password_is_401_and_changes_nothing(self):
        other = self.session_token
        mine = self.second_session()
        self.assert_error(self.change("not-the-passphrase", NEW_PASSWORD, cookie=mine), 401)
        self.assertTrue(self.authorized(mine))
        self.assertTrue(self.authorized(other))
        self.forget_cookies()
        self.assertEqual(self.login().status_code, OK)
        self.forget_cookies()
        self.assert_error(self.login(password=NEW_PASSWORD), 401)

    def test_new_password_follows_the_setup_rules(self):
        mine = self.second_session()
        for new in ("가" * 9, "a" * 201, "", None, 1234567890):
            with self.subTest(repr(new)):
                self.assert_error(self.change(self.PASSWORD, new, cookie=mine), 422)
        for body in ({}, {"current_password": self.PASSWORD}, {"new_password": NEW_PASSWORD}):
            with self.subTest(str(body)):
                self.assert_error(self.client.post("/api/auth/password", json=body,
                                                   headers={"Cookie": f"moa_session={mine}"}), 422)
        self.assertTrue(self.authorized(mine))
        self.forget_cookies()
        self.assertEqual(self.login().status_code, OK, "거부된 변경이 비밀번호를 바꿨습니다.")
        self.forget_cookies()
        mine = self.second_session()
        self.assertEqual(self.change(self.PASSWORD, "가" * 10, cookie=mine).status_code, 200)
        self.forget_cookies()
        self.assertEqual(self.login(password="가" * 10).status_code, OK)

    def test_needs_login_and_same_origin(self):
        mine = self.second_session()
        self.assert_error(self.change(self.PASSWORD, NEW_PASSWORD, cookie=mine,
                                      headers={"Origin": "http://evil.example"}), 403)
        self.forget_cookies()
        self.assert_error(self.change(self.PASSWORD, NEW_PASSWORD), 401)
        self.assertEqual(self.login().status_code, OK, "거부된 요청이 비밀번호를 바꿨습니다.")

    def test_failures_count_with_login_failures(self):
        """계약 ee1b4af: 실패 횟수는 로그인 시도와 함께 세고, 넘으면 429와 Retry-After.
        A5와 같이 10번째 실패 응답 자체가 401인지 429인지는 보지 않는다."""
        mine = self.second_session()
        for index in range(6):
            self.assert_error(self.login(password="not-the-passphrase"), 401, f"로그인 실패 {index + 1}")
        self.forget_cookies()
        for index in range(3):
            self.assert_error(self.change("not-the-passphrase", NEW_PASSWORD, cookie=mine), 401, f"변경 실패 {index + 7}")
        self.assert_error(self.change("not-the-passphrase", NEW_PASSWORD, cookie=mine), (401, 429), "10번째 실패")
        blocked = self.change(self.PASSWORD, NEW_PASSWORD, cookie=mine)
        self.assert_error(blocked, 429, "제한 중 올바른 현재 비밀번호")
        retry = blocked.headers.get("retry-after", "")
        self.assertRegex(retry, r"^[1-9][0-9]*$", "Retry-After는 기다릴 초")
        self.forget_cookies()
        self.assert_error(self.login(), 429, "비밀번호 변경 실패도 로그인 제한에 들어간다")
        self.assertTrue(self.authorized(mine), "제한 중에도 기존 세션은 쓸 수 있다(A21)")
        self.forget_cookies()
        self.server.address.host = "203.0.113.30"
        self.assertEqual(self.login().status_code, OK, "비밀번호가 바뀌지 않았어야 합니다(다른 IP의 로그인).")


class PwaTests(MoaTestCase):
    """계약 ee1b4af "설치(PWA)·테마". 서비스 워커가 /api/를 캐시하지 않는지는 브라우저에서 확인해야 한다."""

    REQUIRES = ("pwa",)

    def test_manifest(self):
        self.forget_cookies()   # 앱 껍데기는 로그인 없이 받는다(/api/가 아니다)
        response = self.client.get("/manifest.webmanifest")
        self.assertEqual(response.status_code, 200, response.text[:300])
        self.assertIn(media_type(response), ("application/manifest+json", "application/json"))
        self.assert_security_headers(response, "manifest")
        manifest = response.json()
        self.assertEqual(manifest.get("name"), "매매모아")
        self.assertEqual(manifest.get("display"), "standalone")
        icons = manifest.get("icons", [])
        sizes = {icon.get("sizes") for icon in icons if icon.get("type") == "image/png"}
        self.assertLessEqual({"192x192", "512x512"}, sizes)
        self.assertTrue(any("maskable" in (icon.get("purpose") or "").split() for icon in icons), "maskable 아이콘")
        for icon in icons:
            with self.subTest(icon.get("src")):
                self.assertTrue(icon["src"].startswith("/static/"), "아이콘은 /static/ 아래 경로")
                image_response = self.client.get(icon["src"])
                self.assertEqual(image_response.status_code, 200)
                image = open_image(image_response.content)
                self.assertEqual(image.format, "PNG")
                width, height = (int(part) for part in icon["sizes"].split("x"))
                self.assertEqual(image.size, (width, height), "선언한 크기와 실제 크기")

    def test_service_worker_is_served_from_the_root(self):
        self.forget_cookies()
        response = self.client.get("/sw.js")
        self.assertEqual(response.status_code, 200, response.text[:300])
        self.assertIn(media_type(response), ("text/javascript", "application/javascript"))
        self.assert_security_headers(response, "sw.js")
        self.assertIn("/api/", response.text, "서비스 워커가 /api/를 제외하는 규칙이 보이지 않습니다.")

    def test_optional_root_icons(self):
        for name in ("favicon.ico", "apple-touch-icon.png"):
            with self.subTest(name):
                response = self.client.get(f"/{name}")
                if (REPO_ROOT / "web" / name).is_file():
                    self.assertEqual(response.status_code, 200)
                    self.assertEqual(response.content, (REPO_ROOT / "web" / name).read_bytes())
                else:
                    self.assertEqual(response.status_code, 404)


if __name__ == "__main__":
    import unittest

    unittest.main()
