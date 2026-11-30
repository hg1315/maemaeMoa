"""F18 앱 업데이트 알림 계약 시험(서버 API).

기준: docs/api-contract.md "F18 앱 업데이트 알림"(main 877ff05)과 그 "해석 확정" 절(main 6b7c9c1), 작업 지시
docs/tasks/F18-app-update.md. 구현은 읽지 않고 계약 글자로 기대값을 정했다.

- APK는 지어낸 바이트(실제 APK 아님)를 TEMP 폴더에 두고, 그 폴더의 latest.json을 시험이 쓴다(임시 파일 → 교체, 계약 "릴리스 때").
  실제 APK·dist·8780·%LOCALAPPDATA%\\MaemaeMoa\\는 쓰지 않는다. 외부 요청 없음.
- 필수 시험이다: 경로가 없으면 건너뛰지 않고 실패한다.

처음 가정 F18-A1~A5는 총괄의 "해석 확정"(6b7c9c1)으로 답이 났다:
- MOA_APK_DIR는 서버 시작 때 한 번 읽는다(상대 경로면 끄고 경고 한 줄). latest.json과 APK는 요청 때 읽는다.
- 서버 기록은 WARNING 한 줄(이유 종류만, 값 없음), 같은 상태는 되풀이하지 않는다. latest.json이 없을 때도 같다.
- 서버도 판 형식(ASCII 숫자 세 칸, 칸마다 1~9자리)을 확인해 다르면 "없음"이다. 필수 키 6개 중 하나라도 빠지거나 형식이 다르면 "없음".
  sha256은 소문자 64자만, version_code·size는 양의 정수(불리언 아님), published_at은 UTC(Z 또는 +00:00), latest.json은 64 KiB 이하
  UTF-8(BOM 허용). file은 영문·숫자·.·_·-만, .apk로 끝나고, 이름 어디에도 ..가 없다.
- 내려받기는 Range를 무시하고 전체를 보내며 HEAD는 405다.
남은 시험 쪽 한계:
- 200 MiB 상한은 실제 큰 파일 대신 latest.json의 size가 상한을 넘는 경우로만 본다(그 경우 크기 불일치와 겹친다).
- "연 파일의 크기·수정 시각이 검증 때와 다르면 404"는 한 요청 안의 경합이라 보지 않는다.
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

    def collect(self):
        """기록 설정이 없는 서버에서 실제로 나가는 것(루트 WARNING 이상)을 모은다(해석 확정: WARNING 한 줄)."""
        records = []
        formatter = logging.Formatter("%(levelname)s %(name)s %(message)s")

        class Collect(logging.Handler):
            def emit(self, record):
                records.append(formatter.format(record))      # 예외 기록(traceback)도 글자에 들어간다

        handler = Collect(level=logging.WARNING)
        root = logging.getLogger()
        old = root.level
        root.addHandler(handler)
        root.setLevel(logging.WARNING)
        self.addCleanup(root.removeHandler, handler)
        self.addCleanup(root.setLevel, old)
        return records

    @staticmethod
    def path_forms(path):
        text = str(path)
        return [text, text.replace("\\", "\\\\"), Path(text).as_posix()]

    def make_loop(self, folder, name):
        """folder 안에 서로를 가리키는 연결 두 개(name ↔ name.loop2)를 만든다. Windows는 관리자 권한 없이 되는 junction,
        POSIX는 심볼릭 링크. resolve하면 Python 3.12는 RuntimeError를 낸다(원장 K1)."""
        a, b = Path(folder) / name, Path(folder) / f"{name}.loop2"
        if os.name == "nt":
            import _winapi
            a.mkdir()
            _winapi.CreateJunction(str(a), str(b))
            os.rmdir(a)
            _winapi.CreateJunction(str(b), str(a))
            self.addCleanup(lambda: [os.rmdir(p) for p in (a, b) if os.path.lexists(p)])
        else:
            os.symlink(b, a)
            os.symlink(a, b)
            self.addCleanup(lambda: [os.unlink(p) for p in (a, b) if os.path.lexists(p)])
        return a, b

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

    def test_range_is_ignored_and_head_is_closed(self):
        """해석 확정: 내려받기는 Range를 무시하고 전체를 보낸다. HEAD는 열지 않는다(405)."""
        response = self.download(headers={"Range": "bytes=0-9"})
        self.assertEqual(response.status_code, OK, f"Range를 무시하고 200: {response.status_code}")
        self.assertEqual(response.content, self.apk_bytes, "Range를 무시하고 전체")
        self.assertEqual(response.headers.get("content-length"), str(len(self.apk_bytes)))
        head = self.client.head("/api/app/android/apk")
        self.assertEqual(head.status_code, 405, f"HEAD는 열지 않는다: {head.status_code}")

    def test_accepted_formats(self):
        """해석 확정에서 받는 꼴: published_at의 +00:00, BOM 있는 UTF-8 latest.json, 칸마다 1~9자리 판, 영문·숫자·.·_·- 이름."""
        cases = [
            ("published_at +00:00", dict(published_at="2026-11-30T12:00:00+00:00"), None),
            ("칸마다 9자리 판", dict(version_name="123456789.0.987654321"), None),
            ("영문·숫자·.·_·- 이름", dict(file="Maemae_Moa-0.12.0.build_7.apk"), None),
            ("BOM 있는 UTF-8", {}, "bom"),
        ]
        for label, override, form in cases:
            with self.subTest(label):
                meta = self.release(**override)
                if form == "bom":
                    temporary = self.apk_dir / "latest.json.tmp"
                    temporary.write_bytes(b"\xef\xbb\xbf" + json.dumps(meta).encode("utf-8"))
                    os.replace(temporary, self.apk_dir / "latest.json")
                self.assert_available(meta, label)
                self.assertEqual(self.download().content, self.apk_bytes, label)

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
        """실제 큰 파일 대신 size가 상한(200 MiB)을 넘는 latest.json."""
        self.release(size=200 * MIB + 1)
        self.assert_absent("200 MiB 초과")

    def test_file_name_rules(self):
        """해석 확정: file은 영문·숫자·.·_·-만 쓰고 .apk로 끝나며 이름 어디에도 ..가 없다. 가리키는 파일의 크기·해시가 맞아도
        이름 규칙이 우선이다(이름마다 맞는 파일을 실제로 둔다)."""
        (self.outside / "outside.apk").write_bytes(self.apk_bytes)       # 폴더 밖의 '맞는' 파일
        sub = self.apk_dir / "sub"
        sub.mkdir()
        (sub / "inner.apk").write_bytes(self.apk_bytes)                     # 폴더 안이지만 이름에 구분자
        for name in ("maemae-moa-0.11.0-debug.bin", "maemae-moa-0.11.0-debug", "maemae..moa.apk", "maemae-moa..apk",
                     "매매모아-0.11.0.apk", "maemae moa.apk", "maemae+moa.apk", "maemae~moa.apk"):
            (self.apk_dir / name).write_bytes(self.apk_bytes)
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
            ("이름 가운데 ..", "maemae..moa.apk"),
            ("확장자 앞 ..", "maemae-moa..apk"),
            ("영문 아닌 글자", "매매모아-0.11.0.apk"),
            ("공백", "maemae moa.apk"),
            ("허용 밖 기호 +", "maemae+moa.apk"),
            ("허용 밖 기호 ~", "maemae~moa.apk"),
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
        """해석 확정: 필수 키 6개 중 하나라도 빠지면 없음. latest.json은 64 KiB 이하 UTF-8."""
        cases = [
            ("latest.json 없음", None),
            ("JSON 아님", "{not json"),
            ("JSON 배열", json.dumps([self.meta])),
            ("빈 객체", "{}"),
        ]
        for key in ("version_name", "version_code", "file", "sha256", "size", "published_at"):
            cases.append((f"{key} 빠짐", json.dumps({k: v for k, v in self.meta.items() if k != key})))
        cases.append(("64 KiB 초과(모르는 키로 늘림)", json.dumps({**self.meta, "padding": "x" * (64 * 1024)})))
        for label, raw in cases:
            with self.subTest(label):
                if raw is None:
                    (self.apk_dir / "latest.json").unlink(missing_ok=True)
                else:
                    self.write_latest(None, raw=raw)
                self.assert_absent(label)
        with self.subTest("UTF-8 아님(UTF-16)"):
            temporary = self.apk_dir / "latest.json.tmp"
            temporary.write_bytes(json.dumps(self.meta).encode("utf-16"))
            os.replace(temporary, self.apk_dir / "latest.json")
            self.assert_absent("UTF-16 latest.json")

    def test_field_formats(self):
        """해석 확정: sha256은 소문자 64자만(대문자는 없음), version_code·size는 양의 정수(불리언 아님), published_at은 UTC(Z·+00:00)."""
        upper = hashlib.sha256(self.apk_bytes).hexdigest().upper()
        cases = [
            ("sha256 대문자(값은 맞음)", dict(sha256=upper)),
            ("sha256 63자", dict(sha256=hashlib.sha256(self.apk_bytes).hexdigest()[:63])),
            ("version_code 불리언", dict(version_code=True)),
            ("version_code 0", dict(version_code=0)),
            ("version_code 음수", dict(version_code=-4)),
            ("version_code 글자", dict(version_code="4")),
            ("version_code 소수", dict(version_code=4.0)),
            ("size 글자", dict(size=str(len(self.apk_bytes)))),
            ("published_at 다른 시간대", dict(published_at="2026-11-30T21:00:00+09:00")),
            ("published_at -00:00(원장 C3)", dict(published_at="2026-11-30T12:00:00-00:00")),
            ("published_at 기본 형식(원장 C3)", dict(published_at="20261130T120000Z")),
            ("published_at 시간대 없음", dict(published_at="2026-11-30T12:00:00")),
            ("published_at 날짜 아님", dict(published_at="어제")),
            ("published_at 숫자", dict(published_at=1795000000)),
        ]
        for label, override in cases:
            with self.subTest(label):
                self.release(**override)
                self.assert_absent(label)
        with self.subTest("size 불리언(1바이트 APK라 true == 1)"):
            self.release(data=b"\x01", file="one-byte.apk", size=True)
            self.assert_absent("size true")
        with self.subTest("size 0(빈 APK, 해시는 맞음)"):
            self.release(data=b"", file="empty.apk", size=0)
            self.assert_absent("size 0")

    def test_version_format_is_checked_by_the_server(self):
        """해석 확정: 서버도 판 형식(ASCII 숫자 세 칸, 칸마다 1~9자리)을 확인해 다르면 없음."""
        for version in ("0.12", "0.12.0-beta", "v0.12.0", "0.12.0.1", "０.12.0", " 0.12.0", "0.12.x", "1234567890.0.0",
                        "0..12", "", "0.12.0 "):
            with self.subTest(repr(version)):
                self.release(version_name=version, file="maemae-moa-format-debug.apk")
                self.assert_absent(f"판 {version!r}")
        with self.subTest("판이 글자가 아님"):
            self.release(version_name=12, file="maemae-moa-format-debug.apk")
            self.assert_absent("판 숫자")


# ---------------------------------------------------------------------------
# 꺼짐: MOA_APK_DIR
# ---------------------------------------------------------------------------


class OffTests(F18Case):
    def test_without_apk_dir_the_feature_is_off_and_the_rest_works(self):
        self.restart(MOA_APK_DIR=None)
        self.assert_absent("MOA_APK_DIR 없음")
        self.assertEqual(self.client.get("/api/auth/status").status_code, OK)
        self.assertEqual(self.client.get("/api/issues").status_code, OK, "다른 동작은 그대로")

    def test_apk_dir_is_read_once_at_startup(self):
        """해석 확정: MOA_APK_DIR는 서버 시작 때 한 번 읽는다. 실행 중 환경 값을 바꿔도 따르지 않고, 다시 시작하면 따른다."""
        other = Path(tempfile.mkdtemp(prefix="apk-other-", dir=SESSION_TMP))
        self.addCleanup(shutil.rmtree, other, True)
        data = b"FAKE-APK-OTHER-" + secrets.token_bytes(3000)
        (other / "maemae-moa-0.12.0-debug.apk").write_bytes(data)
        meta = {"version_name": "0.12.0", "version_code": 5, "file": "maemae-moa-0.12.0-debug.apk",
                "sha256": hashlib.sha256(data).hexdigest(), "size": len(data), "published_at": "2026-11-30T12:00:00Z"}
        (other / "latest.json").write_text(json.dumps(meta), encoding="utf-8")
        os.environ["MOA_APK_DIR"] = str(other)
        self.assert_available(self.meta, "실행 중 바꾼 환경 값은 따르지 않는다")
        self.assertEqual(self.download().content, self.apk_bytes)
        self.restart()
        self.assert_available(meta, "다시 시작하면 새 폴더")
        self.assertEqual(self.download().content, data)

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
    def secrets_of(self, meta):
        return (self.path_forms(self.apk_dir) + self.path_forms(self.outside)
                + [self.apk_dir.name, meta["file"], meta["sha256"], str(meta["size"]), hashlib.sha256(self.apk_bytes).hexdigest()])

    def test_a_failed_state_leaves_one_line_and_is_not_repeated(self):
        """해석 확정: 어긋난 상태는 WARNING 한 줄(이유 종류만, 경로·이름·해시·크기 값 없음), 같은 상태는 되풀이하지 않는다.
        latest.json이 없을 때도 같다."""
        records = self.collect()
        self.info()
        self.download()
        self.assertEqual(records, [], f"맞는 파일의 조회·내려받기는 경고를 남기지 않는다: {records}")
        metas = [self.meta]

        def step(label, expect):
            mark = len(records)
            self.assertFalse(self.info()["available"], label)
            self.assertEqual(self.download().status_code, 404, label)
            self.assertEqual(len(records) - mark, expect, f"{label}: WARNING {expect}줄이어야 한다 {records[mark:]}")

        metas.append(self.release(sha256=hashlib.sha256(b"something else").hexdigest()))
        step("해시 불일치(처음)", 1)
        step("같은 상태로 다시 조회", 0)
        metas.append(self.release(size=len(self.apk_bytes) + 7))
        step("크기 불일치(다른 이유)", 1)
        (self.apk_dir / "latest.json").unlink()
        step("latest.json 없음(처음)", 1)
        step("latest.json 없음(다시)", 0)
        for line in records:
            for meta in metas:
                for value in self.secrets_of(meta):
                    self.assertNotIn(value, line, "서버 기록에 경로·파일 이름·해시·크기 값")

    def test_relative_apk_dir_is_off_with_one_warning(self):
        """해석 확정: 상대 경로면 끄고 경고 한 줄(값 없이). 다른 시작 경고와 섞이지 않게 맞는 폴더로 시작할 때와 비교한다."""
        records = self.collect()
        self.restart(MOA_APK_DIR=str(self.apk_dir))
        baseline = len(records)
        mark = len(records)
        self.restart(MOA_APK_DIR="relative-apk-dir")
        added = records[mark:]
        self.assertEqual(len(added) - baseline, 1, f"상대 경로면 경고 한 줄(맞는 폴더로 시작할 때 {baseline}줄): {added}")
        self.assertFalse([line for line in added if "relative-apk-dir" in line], "경고에 설정 값")
        self.assert_absent("상대 경로")


# ---------------------------------------------------------------------------
# 원장 코드 검토 K1: 연결 고리(심볼릭 링크·junction)도 500 없이 "없음", 기록에 경로 없음
# ---------------------------------------------------------------------------


class LinkLoopTests(F18Case):
    """계약 F18: 어긋나면 "없음"이고 서버 기록은 고정 문장(해석 확정: WARNING 한 줄, 이유 종류만, 경로·이름 값 없음).
    고리는 resolve가 OSError가 아닌 예외(Python 3.12 RuntimeError)를 내는 경우라 따로 본다."""

    def assert_clean_records(self, records, label, *paths):
        forbidden = [value for path in (self.apk_dir, self.outside, *paths) for value in self.path_forms(path)]
        forbidden += [Path(path).name for path in paths if Path(path).name != "latest.json"]   # 고정 이름 latest.json은 문장에 있어도 된다
        for line in records:
            for value in forbidden:
                self.assertNotIn(value, line, f"{label}: 서버 기록에 경로·이름 값")
            for word in ("Traceback", "RuntimeError", "Symlink loop"):
                self.assertNotIn(word, line, f"{label}: 서버 기록에 예외(500 경로) — {line[:200]}")

    def test_loop_as_the_apk_file(self):
        records = self.collect()
        loop, partner = self.make_loop(self.apk_dir, "loop.apk")
        self.release(file="loop.apk", write=False)
        mark = len(records)
        self.assert_absent("file이 연결 고리")                     # 조회 200·없음, 내려받기 404(500 아님)
        self.assertEqual(len(records) - mark, 1, f"어긋난 상태는 WARNING 한 줄: {records[mark:]}")
        self.assert_clean_records(records, "file 고리", loop, partner)

    def test_loop_as_latest_json(self):
        records = self.collect()
        (self.apk_dir / "latest.json").unlink()
        loop, partner = self.make_loop(self.apk_dir, "latest.json")
        mark = len(records)
        self.assert_absent("latest.json이 연결 고리")
        self.assertEqual(len(records) - mark, 1, f"어긋난 상태는 WARNING 한 줄: {records[mark:]}")
        self.assert_clean_records(records, "latest.json 고리", loop, partner)

    def test_loop_as_the_apk_dir(self):
        """MOA_APK_DIR 자체가 고리: 서버는 그대로 떠야 하고(시작 때 한 번 읽음), 기능은 없음, 기록에 경로가 없다."""
        records = self.collect()
        loop, partner = self.make_loop(self.outside, "apk-dir-loop")
        self.restart(MOA_APK_DIR=str(loop))
        self.assert_absent("MOA_APK_DIR가 연결 고리")
        self.assertEqual(self.client.get("/api/auth/status").status_code, OK, "다른 동작은 그대로")
        self.assert_clean_records(records, "MOA_APK_DIR 고리", loop, partner)


# ---------------------------------------------------------------------------
# 원장 코드 검토 C1: 같은 크기·같은 수정 시각으로 바뀐 파일도 알린 sha256과 다른 바이트를 내주지 않는다
# ---------------------------------------------------------------------------


class SameSizeChangeTests(F18Case):
    """해시를 한 번 계산해 둔(있음) 뒤 APK를 같은 크기의 다른 바이트로 바꾸고 수정 시각을 원래 값으로 맞춘다. 어떤 경우에도 알린 sha256과
    다른 바이트를 내주면 안 된다. 시각 보존 os.replace(파일 id가 바뀜)는 "없음"이다. 제자리 덮어쓰기(파일 id 그대로)는 총괄 결정대로
    조회는 잠시 옛 정보여도 되고 내려받기는 404다."""

    def changed_bytes(self):
        data = b"FAKE-APK-SWAPPED-" + secrets.token_bytes(len(self.apk_bytes) - 17)
        self.assertEqual(len(data), len(self.apk_bytes), "시험 전제: 같은 크기")
        self.assertNotEqual(hashlib.sha256(data).hexdigest(), self.meta["sha256"])
        return data

    def assert_never_serves_other_bytes(self, label):
        response = self.download()
        if response.status_code == OK:
            self.assertEqual(hashlib.sha256(response.content).hexdigest(), self.meta["sha256"],
                             f"{label}: 알린 sha256과 다른 바이트를 내줬습니다")
        self.assert_absent(label)

    def test_overwrite_in_place_with_restored_mtime(self):
        """총괄 결정(C1 a): 크기·수정 시각·파일 id가 모두 그대로라 조회는 캐시로 잠시 옛 정보("있음")여도 된다. 내려받기는 매번 연 파일로
        해시를 다시 확인해 다르면 404이고, 알린 sha256과 다른 바이트를 절대 내주지 않는다."""
        self.assert_available(self.meta, "처음(해시 계산)")
        self.assertEqual(self.download().content, self.apk_bytes)
        path = self.apk_dir / self.meta["file"]
        before = path.stat()
        path.write_bytes(self.changed_bytes())
        os.utime(path, ns=(before.st_atime_ns, before.st_mtime_ns))
        after = path.stat()
        self.assertEqual((after.st_size, after.st_mtime_ns), (before.st_size, before.st_mtime_ns), "시험 전제: 같은 크기·같은 수정 시각")
        label = "같은 자리 덮어쓰기 + 수정 시각 되돌림"
        body = self.info()
        if body["available"]:                       # 잠시 옛 정보: latest.json 그대로의 값만 허용
            self.assertEqual(body["latest"], {key: self.meta[key] for key in LATEST_KEYS}, f"{label}: 조회가 옛 정보 말고 다른 값을 알림")
        response = self.download()
        if response.status_code == OK:
            self.assertEqual(hashlib.sha256(response.content).hexdigest(), self.meta["sha256"],
                             f"{label}: 알린 sha256과 다른 바이트를 내줬습니다")
        self.assertEqual(response.status_code, 404, f"{label}: 내려받기는 매번 다시 확인해 다르면 404")
        self.assert_error_shape(response, label)
        self.assertEqual(response.json()["detail"], NO_APK, label)

    def test_replace_preserving_mtime(self):
        self.assert_available(self.meta, "처음(해시 계산)")
        self.assertEqual(self.download().content, self.apk_bytes)
        path = self.apk_dir / self.meta["file"]
        before = path.stat()
        temporary = self.apk_dir / "swap.tmp"
        temporary.write_bytes(self.changed_bytes())
        os.utime(temporary, ns=(before.st_atime_ns, before.st_mtime_ns))
        os.replace(temporary, path)
        after = path.stat()
        self.assertEqual((after.st_size, after.st_mtime_ns), (before.st_size, before.st_mtime_ns), "시험 전제: 같은 크기·같은 수정 시각")
        self.assert_never_serves_other_bytes("시각 보존 os.replace")


if __name__ == "__main__":
    unittest.main()
