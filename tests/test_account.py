"""전체 백업·비밀번호 변경 계약 테스트. 기준: docs/api-contract.md "통계·보유·내보내기 › 내보내기·가져오기, 계정".

이미지는 Pillow로 만든 단색 이미지다. 실제 캡처·계정 정보는 쓰지 않는다.
"""

import io
import shutil
import sqlite3
import sys
import tempfile
import zipfile
from pathlib import Path, PurePosixPath

sys.path.insert(0, str(Path(__file__).resolve().parent))

from moa_testkit import OK, SESSION_TMP, MoaTestCase, jpeg_bytes, media_type, session_cookie, unique_png  # noqa: E402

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

    def test_zip_has_originals_thumbnails_and_a_consistent_database(self):
        archive = zipfile.ZipFile(io.BytesIO(self.backup().content))
        self.assertIsNone(archive.testzip(), "zip이 깨졌습니다.")
        contents = {info.filename: archive.read(info) for info in archive.infolist() if not info.is_dir()}
        blobs = list(contents.values())
        self.assertIn(self.png, blobs, "PNG 원본이 바이트 그대로 들어 있지 않습니다.")
        self.assertIn(self.jpeg, blobs, "JPEG 원본이 바이트 그대로 들어 있지 않습니다.")
        for thumbnail in self.thumbnails:
            self.assertIn(thumbnail, blobs, "썸네일이 들어 있지 않습니다.")
        databases = [name for name, data in contents.items() if data.startswith(SQLITE_MAGIC)]
        self.assertTrue(databases, "SQLite DB 사본이 없습니다.")
        found = set()
        for name in databases:
            for value in self.database_strings(contents[name]):
                for wanted in (self.trade["id"], self.assets[0]["id"], self.assets[1]["id"], "백업확인메모"):
                    if wanted in value:
                        found.add(wanted)
        self.assertEqual(len(found), 4, "DB 사본만으로(WAL 없이) 거래·사진 기록을 읽을 수 없습니다.")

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


if __name__ == "__main__":
    import unittest

    unittest.main()
