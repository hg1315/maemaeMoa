"""F18 앱 업데이트 알림 계약 시험(서버 API).

기준: docs/api-contract.md "F18 앱 업데이트 알림"(main 877ff05), 작업 지시 docs/tasks/F18-app-update.md. 구현은 읽지 않고 계약 글자로
기대값을 정했다.

- APK는 지어낸 바이트(실제 APK 아님)를 TEMP 폴더에 두고, 그 폴더의 latest.json을 시험이 쓴다(임시 파일 → 교체, 계약 "릴리스 때").
  실제 APK·dist·8780·%LOCALAPPDATA%\\MaemaeMoa\\는 쓰지 않는다. 외부 요청 없음.
- 필수 시험이다: 경로가 없으면 건너뛰지 않고 실패한다.

계약이 정하지 않아 시험이 가정한 것(총괄 판정 전까지):
- F18-A1: MOA_APK_DIR는 다른 서버 설정처럼 앱을 만들 때 읽는다. 설정을 바꾸는 시험은 같은 자료 폴더로 앱을 다시 만든다.
  latest.json과 APK는 요청 때 읽는다(계약: 재시작 필요 없음).
- F18-A2: "서버 기록에 고정 문장 한 줄"은 기록 설정이 없는 서버에서 실제로 나가는 WARNING 이상으로 본다(F17 원장 K2 판정과 같은 기준).
  한 번의 어긋난 조회에 한 줄, 경로·파일 이름·해시·크기 값은 없다.
- F18-A3: 판 형식(version_name이 major.minor.patch ASCII가 아님)은 계약이 화면의 비교 규칙으로 정했다. 서버가 그런 latest.json을
  "없음"으로 볼지 그대로 알릴지는 정하지 않아, 시험은 둘 다 받되 알릴 때는 파일의 글자를 바꾸지 않는지만 본다(계약 의문 1).
- F18-A4: 200 MiB 상한은 실제 큰 파일 대신 latest.json의 size가 상한을 넘는 경우로만 본다(그 경우 크기 불일치와 겹친다).
- F18-A5: latest.json에서 file·sha256·size가 빠지면 검증할 수 없으므로 "없음"이다. version_name·version_code·published_at이 빠진
  경우는 계약이 정하지 않아 보지 않는다.
- Windows에서는 파일 심볼릭 링크를 만들 권한이 없어(1314), "폴더 밖 파일"은 `..`·절대 경로·하위 폴더 이름과, 폴더 밖을 가리키는
  junction(디렉터리)으로 본다. POSIX에서는 폴더 밖 파일을 가리키는 심볼릭 링크도 본다.
"""

import hashlib
import json
import logging
import os
import secrets
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from fastapi.testclient import TestClient  # noqa: E402

from moa_testkit import OK, SESSION_TMP, MoaTestCase  # noqa: E402

INFO_KEYS = {"available", "latest"}
LATEST_KEYS = {"version_name", "version_code", "size", "sha256", "published_at"}
APK_TYPE = "application/vnd.android.package-archive"
NO_APK = "받을 수 있는 앱 파일이 없습니다."
MIB = 1024 * 1024
F18_ROUTES = {("GET", "/api/app/android"), ("GET", "/api/app/android/apk")}


def require_f18(case):
    """필수 시험: 계약 경로가 없으면 건너뛰지 않고 실패한다."""
    from app.main import app as default_app
    routes = {(m, getattr(r, "path", None)) for r in default_app.routes for m in (getattr(r, "methods", None) or ())}
    case.assertEqual(sorted(f"{m} {p}" for m, p in F18_ROUTES - routes), [], "F18 계약 경로가 없다")


def _restore(name, value):
    if value is None:
        os.environ.pop(name, None)
    else:
        os.environ[name] = value


def link_dir(link, target):
    if os.name == "nt":
        import _winapi
        _winapi.CreateJunction(str(target), str(link))
    else:
        os.symlink(target, link, target_is_directory=True)


class F18Case(MoaTestCase):
    def setUp(self):
        require_f18(self)
        self.addCleanup(_restore, "MOA_APK_DIR", os.environ.pop("MOA_APK_DIR", None))
        self.apk_dir = Path(tempfile.mkdtemp(prefix="apk-", dir=SESSION_TMP))
        self.addCleanup(shutil.rmtree, self.apk_dir, True)
        self.outside = Path(tempfile.mkdtemp(prefix="apk-outside-", dir=SESSION_TMP))
        self.addCleanup(shutil.rmtree, self.outside, True)
        self.apk_bytes = b"FAKE-APK-" + secrets.token_bytes(6000)          # 지어낸 바이트(실제 APK가 아니다)
        self.meta = self.release()
        os.environ["MOA_APK_DIR"] = str(self.apk_dir)
        super().setUp()

    # ---- 시험 자료 ----
    def write_latest(self, meta, raw=None):
        """원장 절차처럼 임시 파일 → 교체로 쓴다."""
        temporary = self.apk_dir / "latest.json.tmp"
        temporary.write_text(raw if raw is not None else json.dumps(meta), encoding="utf-8")
        os.replace(temporary, self.apk_dir / "latest.json")

    def release(self, version_name="0.11.0", version_code=4, data=None, file=None, write=True, **override):
        data = self.apk_bytes if data is None else data
        if file is None:
            file = f"maemae-moa-{version_name}-debug.apk"
        if write:
            (self.apk_dir / file).write_bytes(data)
        meta = {"version_name": version_name, "version_code": version_code, "file": file,
                "sha256": hashlib.sha256(data).hexdigest(), "size": len(data), "published_at": "2026-11-30T12:00:00Z"}
        meta.update(override)
        self.write_latest(meta)
        return meta

    def restart(self, **env):
        self.server.close()
        for name, value in env.items():
            _restore(name, value)
        self.server = self.start_server(self.data_dir)
        self.client = self.server.client
        if self.session_token:
            self.client.cookies.set("moa_session", self.session_token)

    # ---- 요청 ----
    def info(self, client=None):
        response = (client or self.client).get("/api/app/android")
        self.assertEqual(response.status_code, OK, response.text[:300])
        self.assertIn("no-store", response.headers.get("cache-control", ""), "/api/ 응답은 no-store(HTTP 공통)")
        body = response.json()
        self.assertEqual(set(body), INFO_KEYS)
        self.assertIs(type(body["available"]), bool)
        for value in (str(self.apk_dir), self.apk_dir.name, str(self.outside), json.dumps(str(self.apk_dir))[1:-1]):
            self.assertNotIn(value, response.text, "응답에 경로·폴더가 보입니다")
        if body["available"]:
            latest = body["latest"]
            self.assertEqual(set(latest), LATEST_KEYS, "latest 키는 정확히 다섯(경로·파일 이름 없음)")
            self.assertIs(type(latest["version_code"]), int)
            self.assertIs(type(latest["size"]), int)
            self.assertRegex(latest["sha256"], r"^[0-9a-f]{64}$")
        else:
            self.assertIsNone(body["latest"], "꺼져 있거나 없음이면 latest는 null")
        return body

    def download(self, path="/api/app/android/apk", client=None, **kwargs):
        return (client or self.client).get(path, **kwargs)

    def assert_available(self, meta, label=""):
        body = self.info()
        self.assertTrue(body["available"], f"{label}: 맞는 파일인데 없음으로 봤습니다")
        self.assertEqual(body["latest"], {key: meta[key] for key in LATEST_KEYS}, label)
        return body

    def assert_absent(self, label):
        body = self.info()
        self.assertEqual(body, {"available": False, "latest": None}, f"{label}: 알리면 안 됩니다")
        response = self.download()
        self.assertEqual(response.status_code, 404, f"{label}: 내려주면 안 됩니다 {response.status_code}")
        self.assert_error_shape(response, label)
        self.assertEqual(response.json()["detail"], NO_APK, label)
        self.assertNotEqual(response.headers.get("content-type", "").split(";")[0], APK_TYPE, label)
        return body


# ---------------------------------------------------------------------------
# 있음: 알림 정보와 내려받기
# ---------------------------------------------------------------------------


class AvailableTests(F18Case):
    def test_latest_is_reported_without_paths(self):
        body = self.assert_available(self.meta, "정상")
        self.assertEqual(body["latest"]["version_name"], "0.11.0")
        self.assertEqual(body["latest"]["sha256"], hashlib.sha256(self.apk_bytes).hexdigest())

    def test_apk_download_headers_and_bytes(self):
        response = self.download()
        self.assertEqual(response.status_code, OK, response.text[:200])
        self.assertEqual(response.content, self.apk_bytes, "APK 본문")
        headers = response.headers
        self.assertEqual(headers.get("content-type", "").split(";")[0].strip(), APK_TYPE)
        self.assertEqual(headers.get("content-disposition"), f'attachment; filename="{self.meta["file"]}"')
        self.assertEqual(headers.get("content-length"), str(len(self.apk_bytes)))
        self.assertEqual(headers.get("cache-control"), "no-store")
        self.assertEqual(headers.get("x-content-type-options"), "nosniff")

    def test_unknown_keys_are_ignored(self):
        meta = self.release(channel="beta", notes="합성 메모", min_android=26)
        self.assert_available(meta, "모르는 키")
        self.assertEqual(self.download().content, self.apk_bytes)

    def test_client_cannot_choose_the_file_or_version(self):
        other = b"OTHER-FAKE-" + secrets.token_bytes(100)
        (self.apk_dir / "other.apk").write_bytes(other)
        response = self.download(params={"file": "other.apk", "version": "0.10.0", "name": "../latest.json", "filename": "other.apk"})
        self.assertEqual(response.status_code, OK, response.text[:200])
        self.assertEqual(response.content, self.apk_bytes, "쿼리로 다른 파일을 고를 수 없다")
        for path in ("/api/app/android/apk/other.apk", "/api/app/android/other.apk", "/api/app/android/apk/..%2Flatest.json"):
            with self.subTest(path):
                response = self.download(path)
                self.assertNotEqual(response.status_code, OK, f"{path}가 파일을 내줬습니다")
                self.assertNotIn(other, response.content)

    def test_replaced_latest_is_used_without_restart(self):
        self.assert_available(self.meta, "처음")
        newer = b"FAKE-APK-NEWER-" + secrets.token_bytes(7000)
        meta = self.release(version_name="0.12.0", version_code=5, data=newer)
        self.assert_available(meta, "교체 뒤(재시작 없음)")
        response = self.download()
        self.assertEqual(response.content, newer)
        self.assertEqual(response.headers.get("content-disposition"), 'attachment; filename="maemae-moa-0.12.0-debug.apk"')

    def test_a_changed_apk_is_checked_again(self):
        """해시는 크기·수정 시각이 같을 때만 다시 쓴다(계약). 같은 크기라도 수정 시각이 바뀐 파일은 다시 대조해 어긋나면 없음이다."""
        self.assert_available(self.meta, "처음")
        path = self.apk_dir / self.meta["file"]
        before = path.stat().st_mtime
        path.write_bytes(b"FAKE-APK-" + secrets.token_bytes(len(self.apk_bytes) - 9))     # 같은 크기, 다른 내용
        os.utime(path, (before + 10, before + 10))
        self.assertEqual(path.stat().st_size, self.meta["size"], "시험 전제: 같은 크기")
        self.assert_absent("내용이 바뀐 APK")


# ---------------------------------------------------------------------------
# 없음: 검증이 하나라도 어긋나면 알리지도 내려주지도 않는다
# ---------------------------------------------------------------------------


class MismatchTests(F18Case):
    def test_size_mismatch(self):
        self.release(size=len(self.apk_bytes) + 1)
        self.assert_absent("크기 불일치")

    def test_hash_mismatch(self):
        self.release(sha256=hashlib.sha256(b"something else").hexdigest())
        self.assert_absent("해시 불일치")

    def test_size_over_200_mib_is_refused(self):
        """F18-A4: 실제 큰 파일 대신 size가 상한(200 MiB)을 넘는 latest.json."""
        self.release(size=200 * MIB + 1)
        self.assert_absent("200 MiB 초과")

    def test_file_name_rules(self):
        """file은 경로 구분자·.. 없는 파일 이름이고 .apk로 끝난다. 가리키는 파일의 크기·해시가 맞아도 이름 규칙이 우선이다."""
        (self.outside / "outside.apk").write_bytes(self.apk_bytes)       # 폴더 밖의 '맞는' 파일
        sub = self.apk_dir / "sub"
        sub.mkdir()
        (sub / "inner.apk").write_bytes(self.apk_bytes)                     # 폴더 안이지만 이름에 구분자
        (self.apk_dir / "maemae-moa-0.11.0-debug.bin").write_bytes(self.apk_bytes)
        (self.apk_dir / "maemae-moa-0.11.0-debug").write_bytes(self.apk_bytes)
        relative_out = os.path.relpath(self.outside / "outside.apk", self.apk_dir)
        cases = [
            ("..로 폴더 밖", relative_out.replace("\\", "/")),
            ("..로 폴더 밖(역슬래시)", relative_out.replace("/", "\\")),
            ("절대 경로", str(self.outside / "outside.apk")),
            ("하위 폴더(/)", "sub/inner.apk"),
            ("하위 폴더(\\)", "sub\\inner.apk"),
            ("..만", ".."),
            ("현재 폴더 표기", "./" + self.meta["file"]),
            (".apk로 끝나지 않음", "maemae-moa-0.11.0-debug.bin"),
            ("확장자 없음", "maemae-moa-0.11.0-debug"),
            ("빈 이름", ""),
        ]
        for label, name in cases:
            with self.subTest(label):
                self.release(file=name, write=False)
                self.assert_absent(f"file={name!r}({label})")

    def test_only_regular_files_inside_the_folder(self):
        """폴더 안 일반 파일만(resolve 뒤 포함 관계). .apk 이름의 폴더, 폴더 밖을 가리키는 연결은 없음이다."""
        (self.apk_dir / "folder.apk").mkdir()
        (self.outside / "x").mkdir()
        (self.outside / "x" / "y.apk").write_bytes(self.apk_bytes)
        link_dir(self.apk_dir / "linked.apk", self.outside / "x")
        self.addCleanup(lambda: os.rmdir(self.apk_dir / "linked.apk") if os.name == "nt" else os.unlink(self.apk_dir / "linked.apk"))
        cases = [("이름이 .apk인 폴더", "folder.apk"), ("폴더 밖을 가리키는 연결(디렉터리)", "linked.apk")]
        if os.name == "posix":
            os.symlink(self.outside / "x" / "y.apk", self.apk_dir / "symlink.apk")
            cases.append(("폴더 밖 파일을 가리키는 심볼릭 링크", "symlink.apk"))
        for label, name in cases:
            with self.subTest(label):
                self.release(file=name, write=False)
                self.assert_absent(label)

    def test_latest_json_missing_or_broken(self):
        cases = [
            ("latest.json 없음", None),
            ("JSON 아님", "{not json"),
            ("JSON 배열", json.dumps([self.meta])),
            ("빈 객체", "{}"),
        ]
        for key in ("file", "sha256", "size"):           # F18-A5
            cases.append((f"{key} 빠짐", json.dumps({k: v for k, v in self.meta.items() if k != key})))
        for label, raw in cases:
            with self.subTest(label):
                if raw is None:
                    (self.apk_dir / "latest.json").unlink(missing_ok=True)
                else:
                    self.write_latest(None, raw=raw)
                self.assert_absent(label)

    def test_version_format_is_not_normalized(self):
        """F18-A3(계약 의문 1): 형식이 다른 판을 서버가 없음으로 보든 그대로 알리든, 500이 아니고 글자를 바꾸지 않는다."""
        for version in ("0.12", "0.12.0-beta", "v0.12.0", "0.12.0.1", "０.12.0", " 0.12.0", "0.12.x"):
            with self.subTest(version):
                self.release(version_name=version, file="maemae-moa-format-debug.apk")
                body = self.info()
                if body["available"]:
                    self.assertEqual(body["latest"]["version_name"], version, "판 글자를 바꾸지 않는다")
                else:
                    self.assertIsNone(body["latest"])


# ---------------------------------------------------------------------------
# 꺼짐: MOA_APK_DIR
# ---------------------------------------------------------------------------


class OffTests(F18Case):
    def test_without_apk_dir_the_feature_is_off_and_the_rest_works(self):
        self.restart(MOA_APK_DIR=None)
        self.assert_absent("MOA_APK_DIR 없음")
        self.assertEqual(self.client.get("/api/auth/status").status_code, OK)
        self.assertEqual(self.client.get("/api/issues").status_code, OK, "다른 동작은 그대로")

    def test_relative_or_missing_folder_is_off(self):
        missing = SESSION_TMP / f"no-such-apk-dir-{secrets.token_hex(4)}"
        for label, value in (("상대 경로", "relative-apk-dir"), ("없는 폴더", str(missing)), ("빈 값", "")):
            with self.subTest(label):
                self.restart(MOA_APK_DIR=value)
                self.assert_absent(f"MOA_APK_DIR {label}")


# ---------------------------------------------------------------------------
# 접근: 세션 인증, 기기 토큰 불가
# ---------------------------------------------------------------------------


class AccessTests(F18Case):
    def test_needs_a_session_and_refuses_device_tokens(self):
        anonymous = TestClient(self.server.address, raise_server_exceptions=False)
        for path in ("/api/app/android", "/api/app/android/apk"):
            with self.subTest(f"로그인 없음 {path}"):
                response = anonymous.get(path)
                self.assertEqual(response.status_code, 401, response.text[:200])
                self.assert_error_shape(response, path)
                self.assertNotIn(self.apk_bytes[:32], response.content)
        paired = TestClient(self.server.address, raise_server_exceptions=False).post(
            "/api/devices/pair", json={"username": self.USERNAME, "password": self.PASSWORD, "name": "합성 폰"})
        self.assertEqual(paired.status_code, OK, f"시험 전제: 기기 연결 {paired.text[:200]}")
        token = paired.json()["token"]
        device = TestClient(self.server.address, raise_server_exceptions=False)
        for path in ("/api/app/android", "/api/app/android/apk"):
            with self.subTest(f"기기 토큰 {path}"):
                response = device.get(path, headers={"Authorization": f"Bearer {token}"})
                self.assertEqual(response.status_code, 401, f"기기 토큰에는 열지 않는다(계약 기기 토큰 절: 허용 목록 밖은 401) {response.text[:200]}")
                self.assert_error_shape(response, path)
                self.assertNotIn(self.apk_bytes[:32], response.content)


# ---------------------------------------------------------------------------
# 서버 기록: 어긋나면 고정 문장 한 줄(경로·값 없이)
# ---------------------------------------------------------------------------


class LogTests(F18Case):
    def collect(self):
        """F18-A2: 기록 설정이 없는 서버에서 실제로 나가는 것(루트 WARNING 이상)."""
        records = []
        formatter = logging.Formatter("%(levelname)s %(name)s %(message)s")

        class Collect(logging.Handler):
            def emit(self, record):
                records.append(formatter.format(record))

        handler = Collect(level=logging.WARNING)
        root = logging.getLogger()
        old = root.level
        root.addHandler(handler)
        root.setLevel(logging.WARNING)
        self.addCleanup(root.removeHandler, handler)
        self.addCleanup(root.setLevel, old)
        return records

    def secrets_of(self, meta):
        return [str(self.apk_dir), self.apk_dir.name, str(self.outside), meta["file"], meta["sha256"], str(meta["size"]),
                hashlib.sha256(self.apk_bytes).hexdigest()]

    def test_a_failed_check_leaves_one_fixed_line_without_paths_or_values(self):
        records = self.collect()
        self.info()
        self.download()
        normal = list(records)
        meta = self.release(sha256=hashlib.sha256(b"something else").hexdigest())
        mark = len(records)
        self.assertFalse(self.info()["available"])
        failed = records[mark:]
        self.assertEqual(len(failed), 1, f"어긋난 조회 한 번에 서버 기록 한 줄(WARNING 이상, F18-A2): {failed}")
        meta_size = self.release(size=len(self.apk_bytes) + 7)
        mark = len(records)
        self.assertFalse(self.info()["available"])
        other = records[mark:]
        self.assertEqual(len(other), 1, f"다른 이유로 어긋나도 한 줄: {other}")
        self.assertEqual(normal, [], f"맞는 파일의 조회·내려받기는 경고를 남기지 않는다: {normal}")
        for line in records:
            for value in self.secrets_of(meta) + self.secrets_of(meta_size):
                self.assertNotIn(value, line, "서버 기록에 경로·파일 이름·해시·크기 값")


if __name__ == "__main__":
    unittest.main()
