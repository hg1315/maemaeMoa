"""F13 로컬 관리자 계정 추가 계약 테스트.

기준: docs/api-contract.md "F13 로컬 관리자 계정 추가"와, 그 절이 그대로 유지하라고 한 기존 규칙
("엔드포인트"의 최초 설정·로그인·로그아웃, "설정·백업"의 비밀번호 변경, "기기 연결"의 기기 토큰).

이 파일은 구현(app/, tools/admin_user.py)을 읽지 않고 계약만 보고 썼다(F13 교차 검증 지시).
- 계정 이름은 모두 지어낸 것이고, 비밀번호는 실행할 때마다 무작위로 만든다. 실제 요청 ID·비밀번호는 쓰지 않는다.
- "기존 단일 계정 DB"는 F13 전 릴리스(main 9082614)의 app/·web/을 git에서 꺼내 임시 폴더에서 돌려 만든다.
  그 DB를 새 코드로 열어 마이그레이션을 본다. 스키마를 몰라도 되게 DB의 표·행은 실행할 때 읽어 비교한다.
- 관리자 추가 도구는 하위 프로세스로 돌리고 비밀번호는 표준 입력으로만 넘긴다. 도구를 돌리는 동안 서버는 닫아 둔다(F13-A3).
- 구현(tools/admin_user.py)이 이 브랜치에 없으면 모두 건너뛴다.

보완(계약 2c5f490): 사용자명 규칙(NFC·앞뒤 공백 제거·대소문자 구별, NFKC·casefold로 합치지 않음), 기기 목록·연결 해제·
10대 한도의 전체 공유, 비노출 입력(터미널 아님·echo 제어 실패는 거절, 표준 입력은 --password-stdin일 때만), 일반 완료 문구.
"""

import hashlib
import io
import json
import os
import re
import secrets
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unicodedata
import unittest
import zipfile
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from fastapi.testclient import TestClient  # noqa: E402

from moa_testkit import (  # noqa: E402
    OK,
    REPO_ROOT,
    SESSION_TMP,
    MoaTestCase,
    files_containing,
    unique_png,
)

TOOL = REPO_ROOT / "tools" / "admin_user.py"
LEGACY_COMMIT = "9082614"          # F13 전 main(계약만 들어온 커밋). 이 릴리스가 만든 DB가 "기존 단일 계정 DB"다
HANGUL = re.compile("[가-힣]")
SQLITE_HEADER = b"SQLite format 3\x00"
# 마이그레이션이 값을 바꿔도 되는 표(스키마 버전 기록 등). 그 밖의 표는 예전 행이 그대로 남아야 한다(F13-A6).
META_TABLE = re.compile(r"(version|meta|migration|schema)", re.IGNORECASE)
# 계정을 만들거나 바꾸는 공개 경로로 보이는 이름. F13은 그런 API를 열지 않는다.
ACCOUNT_ROUTE = re.compile(r"(user|admin|account|signup|sign-up|register|member|invite)", re.IGNORECASE)
TRADE = {"date": "2026-01-29", "side": "buy", "instrument": "기아", "quantity": 3, "price": 100, "amount": 300}
TOOL_TIMEOUT = 120
# 비노출 입력을 거절해야 하는 경우. 거절하지 않고 입력을 기다리면 이 시간 뒤에 실패로 끝낸다.
HIDDEN_INPUT_TIMEOUT = 30
DEVICE_KEYS = {"id", "name", "created_at", "last_used_at", "uploads"}   # 계약 "기기 토큰"의 Device


def new_secret(length=None):
    """지어낸 비밀번호. length가 없으면 24자 안팎, 있으면 그 길이(영문·숫자)."""
    if length is None:
        return "p" + secrets.token_urlsafe(18)
    alphabet = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    return "".join(secrets.choice(alphabet) for _ in range(length))


def skip_without_tool(case):
    if not TOOL.is_file():
        case.skipTest("F13 구현(tools/admin_user.py)이 아직 이 브랜치에 없다")


# ---------------------------------------------------------------------------
# DB를 스키마 없이 읽기
# ---------------------------------------------------------------------------


def find_db(data_dir):
    """데이터 폴더의 SQLite 본체. 계약의 백업 설명대로 moa.sqlite3를 먼저 찾고, 없으면 머리글로 찾는다."""
    data_dir = Path(data_dir)
    preferred = data_dir / "moa.sqlite3"
    if preferred.is_file():
        return preferred
    for path in sorted(data_dir.rglob("*")):
        if not path.is_file() or path.name.endswith(("-wal", "-shm", "-journal")):
            continue
        with path.open("rb") as handle:
            if handle.read(16) == SQLITE_HEADER:
                return path
    return None


def dump_db(path):
    """{표 이름: (열 이름들, 행들)}. 행은 정렬해 둔다(순서는 비교하지 않는다)."""
    connection = sqlite3.connect(str(path))
    try:
        tables = [row[0] for row in connection.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")]
        result = {}
        for table in tables:
            cursor = connection.execute('SELECT * FROM "{}"'.format(table.replace('"', '""')))
            columns = tuple(item[0] for item in cursor.description)
            rows = sorted((tuple(row) for row in cursor.fetchall()), key=repr)
            result[table] = (columns, rows)
        return result
    finally:
        connection.close()


def without_meta(dump):
    return {table: content for table, content in dump.items() if not META_TABLE.search(table)}


def db_health(path):
    """(integrity_check 결과, foreign_key_check 결과)."""
    connection = sqlite3.connect(str(path))
    try:
        integrity = [row[0] for row in connection.execute("PRAGMA integrity_check").fetchall()]
        foreign = connection.execute("PRAGMA foreign_key_check").fetchall()
        return integrity, foreign
    finally:
        connection.close()


def assert_subset(case, old, new, where):
    """old의 키·값이 new에 그대로 있다(new에 키가 더 있어도 된다). 목록은 길이와 차례가 같아야 한다."""
    if isinstance(old, dict):
        case.assertIsInstance(new, dict, where)
        for key, value in old.items():
            case.assertIn(key, new, f"{where}.{key}가 사라졌습니다")
            assert_subset(case, value, new[key], f"{where}.{key}")
    elif isinstance(old, list):
        case.assertIsInstance(new, list, where)
        case.assertEqual(len(new), len(old), f"{where}의 개수가 바뀌었습니다")
        for index, (left, right) in enumerate(zip(old, new)):
            assert_subset(case, left, right, f"{where}[{index}]")
    else:
        case.assertEqual(new, old, f"{where}의 값이 바뀌었습니다")


# ---------------------------------------------------------------------------
# F13 전 릴리스로 "기존 단일 계정 DB" 만들기
# ---------------------------------------------------------------------------

# 옛 코드 안에서 돈다. 계정 하나, 세션 둘, 기기 하나, 웹 사진·기기 사진·거래를 만들고 그때의 응답을 남긴다.
LEGACY_SCRIPT = r'''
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
with TestClient(app) as first:
    ok(first.post("/api/auth/setup", json=creds), "setup")
    result["session_a"] = first.cookies.get("moa_session")
    second = TestClient(app)
    ok(second.post("/api/auth/login", json=creds), "login")
    result["session_b"] = second.cookies.get("moa_session")
    web = ok(first.post("/api/assets", files=[("files", ("web.png", png((200, 60, 60)), "image/png"))]), "upload").json()["items"][0]
    ok(first.patch("/api/assets/" + web["id"], json={"note": "옛 메모", "tags": ["옛모음"], "dates": ["2026-01-29"]}), "patch")
    ok(first.post("/api/trades", json=secret["trade"]), "trade")
    paired = ok(TestClient(app).post("/api/devices/pair", json=dict(creds, name="옛 폰")), "pair").json()
    result["device_token"] = paired["token"]
    result["device_id"] = paired["device"]["id"]
    shot = ok(TestClient(app).post(
        "/api/assets",
        files=[("files", ("Screenshot_20260129_100000_M-STOCK.png", png((60, 60, 200)), "image/png"))],
        headers={"Authorization": "Bearer " + paired["token"]},
    ), "token upload").json()["items"][0]
    result["web_asset"] = web["id"]
    result["device_asset"] = shot["id"]
    result["assets"] = ok(first.get("/api/assets", params={"limit": 200}), "assets").json()
    result["trades"] = ok(first.get("/api/trades", params={"limit": 500}), "trades").json()
    result["devices"] = ok(first.get("/api/devices"), "devices").json()
    result["dashboard"] = ok(first.get("/api/dashboard"), "dashboard").json()
    result["originals"] = {
        item["id"]: hashlib.sha256(ok(first.get("/api/assets/%s/original" % item["id"]), "original").content).hexdigest()
        for item in result["assets"]["items"]
    }
with open(out_path, "w", encoding="utf-8") as handle:
    json.dump(result, handle, ensure_ascii=False)
'''

_legacy_root = None


def legacy_tree():
    """F13 전 릴리스의 app/·web/을 임시 폴더에 한 번만 꺼낸다. git이나 그 커밋이 없으면 건너뛴다."""
    global _legacy_root
    if _legacy_root is not None:
        return _legacy_root
    git = shutil.which("git")
    if git is None:
        raise unittest.SkipTest("git이 없어 F13 전 릴리스로 기존 DB를 만들 수 없다")
    probe = subprocess.run([git, "-C", str(REPO_ROOT), "cat-file", "-e", LEGACY_COMMIT + "^{commit}"],
                           capture_output=True, timeout=60)
    if probe.returncode != 0:
        raise unittest.SkipTest(f"F13 전 커밋 {LEGACY_COMMIT}이 이 저장소에 없다")
    archive = subprocess.run([git, "-C", str(REPO_ROOT), "archive", "--format=zip", LEGACY_COMMIT, "app", "web"],
                             capture_output=True, timeout=120)
    if archive.returncode != 0:
        raise unittest.SkipTest(f"git archive {LEGACY_COMMIT} 실패")
    root = Path(tempfile.mkdtemp(prefix="legacy-", dir=SESSION_TMP))
    with zipfile.ZipFile(io.BytesIO(archive.stdout)) as bundle:
        bundle.extractall(root)
    _legacy_root = root
    return root


def child_env(data_dir=None):
    """하위 프로세스 환경. 동작을 바꾸는 MOA_* 값을 지우고, 기본 데이터 위치는 빈 미끼 폴더로 둔다."""
    env = {key: value for key, value in os.environ.items() if not key.startswith("MOA_")}
    env["MOA_OCR"] = "off"
    env["PYTHONIOENCODING"] = "utf-8"
    if data_dir is not None:
        env["MOA_DATA_DIR"] = str(data_dir)
    return env


# ---------------------------------------------------------------------------
# 공통 기반
# ---------------------------------------------------------------------------


class F13Case(MoaTestCase):
    """기본은 새 코드로 만든 소유자 한 명(moa_testkit의 지어낸 계정)과 그 세션."""

    def setUp(self):
        skip_without_tool(self)
        super().setUp()

    # ---- 클라이언트 ----

    def fresh_client(self):
        """쿠키 없는 새 클라이언트(같은 앱). 세션마다 따로 쓴다."""
        return TestClient(self.server.address, raise_server_exceptions=False)

    def client_with_session(self, token):
        client = self.fresh_client()
        client.cookies.set("moa_session", token)
        return client

    def logged_in(self, username, password):
        client = self.fresh_client()
        response = self.login(username, password, client=client)
        self.assertEqual(response.status_code, OK, f"{username} 로그인 실패: {response.text[:200]}")
        self.assertEqual(response.json(), {"username": username})
        return client

    def bearer(self, token, method, path, **kwargs):
        headers = {"Authorization": f"Bearer {token}", **kwargs.pop("headers", {})}
        return self.fresh_client().request(method, path, headers=headers, **kwargs)

    def pair(self, username, password, name):
        response = self.fresh_client().post("/api/devices/pair", json={"username": username, "password": password, "name": name})
        self.assertEqual(response.status_code, OK, f"{name} 연결 실패: {response.text[:200]}")
        body = response.json()
        return body["device"], body["token"]

    def identity(self, client):
        """그 클라이언트의 세션이 누구인지(로그인 안 됐으면 None)."""
        status = self.auth_status(client)
        self.assertEqual(status["setup_required"], False)
        return status["username"] if status["authenticated"] else None

    def change_password(self, client, current, new):
        return client.post("/api/auth/password", json={"current_password": current, "new_password": new})

    # ---- 서버 닫고 열기 ----

    def stop_server(self):
        self.server.close()

    def reopen(self, data_dir=None):
        """같은 데이터 폴더로 앱을 다시 띄운다. self.client에는 처음 소유자 세션을 다시 붙인다."""
        self.server = self.start_server(data_dir or self.data_dir)
        self.data_dir = self.server.data_dir
        self.client = self.server.client
        if self.session_token:
            self.client.cookies.set("moa_session", self.session_token)
        return self.server

    # ---- 도구 ----

    def run_tool(self, username, password, *extra, data_dir=None, stdin=None, use_stdin_flag=True,
                 timeout=TOOL_TIMEOUT, prefix=()):
        """tools/admin_user.py. 비밀번호는 표준 입력으로만 준다(끝 줄바꿈 없이, F13-A4).

        기본 데이터 위치(MOA_DATA_DIR)는 빈 미끼 폴더로 둔다. 도구가 --data를 무시하면 미끼에 무엇이 생긴다.
        prefix가 있으면 도구 앞에 끼운다(비노출 입력 실패를 흉내 내는 감싸개, HiddenInputTests).
        """
        decoy = Path(tempfile.mkdtemp(prefix="decoy-", dir=SESSION_TMP))
        self.addCleanup(shutil.rmtree, decoy, True)
        args = [sys.executable, *prefix, str(TOOL), "--data", str(data_dir or self.data_dir), "--username", username]
        if use_stdin_flag:
            args.append("--password-stdin")
        args.extend(extra)
        try:
            completed = subprocess.run(
                args, input=password if stdin is None else stdin, capture_output=True, text=True,
                encoding="utf-8", errors="replace", timeout=timeout, cwd=str(REPO_ROOT), env=child_env(decoy),
            )
        except subprocess.TimeoutExpired:
            self.fail(f"도구가 {timeout}초 안에 끝나지 않았습니다(거절하지 않고 입력을 기다렸을 수 있습니다)")
        output = completed.stdout + completed.stderr
        if password:
            self.assertNotIn(password, output, "도구가 비밀번호를 출력했습니다")
        self.assertEqual(list(decoy.rglob("*")), [], "도구가 --data가 아닌 기본 데이터 위치에 무엇을 만들었습니다")
        return completed, output

    def add_admin(self, username, password, *extra):
        """서버를 닫고 도구로 관리자를 더한 뒤 다시 연다."""
        self.stop_server()
        completed, output = self.run_tool(username, password, *extra)
        self.assertEqual(completed.returncode, 0, f"관리자 추가 실패(종료 코드 {completed.returncode}): {output[-400:]}")
        self.reopen()

    def assert_refused(self, completed, output, what):
        self.assertEqual(completed.returncode, 2, f"{what}: 종료 코드 2로 거절해야 합니다. 출력: {output[-300:]}")
        self.assertRegex(output, HANGUL, f"{what}: 한국어 오류 문구가 없습니다")

    def assert_db_sound(self, data_dir=None):
        path = find_db(data_dir or self.data_dir)
        self.assertIsNotNone(path, "데이터 폴더에 DB가 없습니다")
        integrity, foreign = db_health(path)
        self.assertEqual(integrity, ["ok"], "PRAGMA integrity_check")
        self.assertEqual(foreign, [], "외래키를 어긴 행이 있습니다(PRAGMA foreign_key_check)")

    def assert_rows_kept(self, old, new):
        """old(마이그레이션 전 덤프)의 행이 new에 그대로 있다. 표가 남아 있으면 같은 열의 값으로,
        표가 없어졌으면 그 행의 값들이 새 DB의 어느 한 행에 함께 들어 있는지로 본다(F13-A6)."""
        everything = [set(value for value in row if value is not None)
                      for _, (_, rows) in new.items() for row in rows]
        for table, (columns, rows) in old.items():
            if META_TABLE.search(table):
                continue
            if table in new:
                new_columns, new_rows = new[table]
                dropped = [column for column in columns if column not in new_columns]
                self.assertEqual(dropped, [], f"표 {table}의 예전 열이 없어졌습니다")
                before = Counter(rows)
                after = Counter(tuple(row[new_columns.index(column)] for column in columns) for row in new_rows)
                missing = before - after
                self.assertFalse(missing, f"표 {table}: 예전 행 {sum(missing.values())}개가 바뀌거나 없어졌습니다")
            else:
                for row in rows:
                    values = set(value for value in row if value is not None)
                    self.assertTrue(any(values <= candidate for candidate in everything),
                                    f"없어진 표 {table}의 행이 새 DB 어디에도 없습니다")


class TwoAdminCase(F13Case):
    """소유자(새 코드로 최초 설정) + 도구로 더한 관리자 한 명."""

    ADMIN = "moa-관리자둘"

    def setUp(self):
        super().setUp()
        self.admin_password = new_secret()
        self.add_admin(self.ADMIN, self.admin_password)

    def admin_client(self):
        return self.logged_in(self.ADMIN, self.admin_password)

    def owner_client(self):
        return self.logged_in(self.USERNAME, self.PASSWORD)


# ---------------------------------------------------------------------------
# 기존 단일 계정 DB의 마이그레이션
# ---------------------------------------------------------------------------


class LegacyMigrationTests(F13Case):
    """계약: 기존 사용자 ID/표기/비밀번호 해시와 세션·기기 연결을 보존하고 외래키 무결성을 검사한다."""

    AUTO_LOGIN = False
    LEGACY_OWNER = "Moa기존주인"

    def build_legacy(self):
        root = legacy_tree()
        data_dir = self.new_data_dir()
        out = data_dir.parent / "legacy.json"
        password = new_secret()
        completed = subprocess.run(
            [sys.executable, "-c", LEGACY_SCRIPT, str(root), str(data_dir), str(out)],
            input=json.dumps({"username": self.LEGACY_OWNER, "password": password, "trade": TRADE}),
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=300,
            cwd=str(root), env=child_env(data_dir),
        )
        self.assertEqual(completed.returncode, 0, f"F13 전 릴리스로 기존 DB 만들기 실패: {completed.stderr[-800:]}")
        legacy = json.loads(out.read_text(encoding="utf-8"))
        legacy["password"] = password
        legacy["data_dir"] = data_dir
        db = find_db(data_dir)
        self.assertIsNotNone(db, "옛 릴리스가 DB를 만들지 않았습니다")
        self.assertEqual(db_health(db), (["ok"], []), "시험 전제: 옛 DB가 온전하다")
        legacy["dump"] = dump_db(db)
        return legacy

    def open_migrated(self, legacy):
        """새 코드로 연다. 마이그레이션이 첫 요청에 일어나도 되게 쿠키 없는 상태 조회를 한 번 한다."""
        self.stop_server()
        self.reopen(legacy["data_dir"])
        self.assertEqual(self.auth_status(self.fresh_client()),
                         {"setup_required": False, "authenticated": False, "username": None},
                         "기존 소유자가 있으므로 최초 설정이 필요 없어야 합니다")
        return dump_db(find_db(self.data_dir))

    def test_existing_db_is_kept_whole(self):
        legacy = self.build_legacy()
        first = self.open_migrated(legacy)
        self.assert_db_sound()
        self.assert_rows_kept(legacy["dump"], first)
        # 다시 열어도 마이그레이션이 또 무엇을 바꾸지 않는다(같은 결과. 스키마 기록 표는 빼고 본다, F13-A6).
        second = self.open_migrated(legacy)
        self.assertEqual(without_meta(second), without_meta(first), "두 번째로 열 때 DB가 또 바뀌었습니다")

        owner = self.LEGACY_OWNER
        # 기존 세션 둘은 그대로 그 소유자다(표기 그대로).
        sessions = [self.client_with_session(legacy[key]) for key in ("session_a", "session_b")]
        for client in sessions:
            self.assertEqual(self.identity(client), owner)
        # 자료는 그대로(기기 목록은 토큰을 쓰기 전에 본다: last_used_at이 바뀌므로).
        reader = sessions[0]
        assert_subset(self, legacy["devices"], reader.get("/api/devices").json(), "devices")
        assert_subset(self, legacy["assets"], reader.get("/api/assets", params={"limit": 200}).json(), "assets")
        assert_subset(self, legacy["trades"], reader.get("/api/trades", params={"limit": 500}).json(), "trades")
        assert_subset(self, legacy["dashboard"], reader.get("/api/dashboard").json(), "dashboard")
        for asset_id, digest in legacy["originals"].items():
            original = reader.get(f"/api/assets/{asset_id}/original")
            self.assertEqual(original.status_code, OK)
            self.assertEqual(hashlib.sha256(original.content).hexdigest(), digest, "원본 바이트가 바뀌었습니다")
        # 기존 기기 토큰은 그대로 그 소유자의 기기다.
        token = legacy["device_token"]
        me = self.bearer(token, "GET", "/api/devices/me")
        self.assertEqual(me.status_code, OK, me.text[:200])
        self.assertEqual(me.json()["id"], legacy["device_id"])
        session = self.bearer(token, "POST", "/api/devices/session")
        self.assertEqual(session.status_code, OK, session.text[:200])
        self.assertEqual(session.json(), {"username": owner})
        self.assertEqual(self.bearer(token, "GET", f"/api/assets/{legacy['device_asset']}").status_code, OK)
        self.assertEqual(self.bearer(token, "GET", f"/api/assets/{legacy['web_asset']}").status_code, 404,
                         "기기 토큰은 그 기기가 올린 사진만 본다")
        # 기존 비밀번호(해시)로 그대로 로그인되고, 최초 설정은 닫혀 있다.
        self.logged_in(owner, legacy["password"])
        self.assert_error(self.fresh_client().post("/api/auth/setup", json={"username": "moa-새주인", "password": new_secret()}), 409)
        self.assertEqual(self.identity(sessions[1]), owner)
        self.assert_db_sound()
        self.assertEqual(files_containing(self.data_dir, legacy["password"].encode()), [], "비밀번호가 평문으로 남았습니다")

    def test_new_admin_joins_without_disturbing_the_owner(self):
        legacy = self.build_legacy()
        self.open_migrated(legacy)
        self.stop_server()
        admin_password = new_secret()
        completed, output = self.run_tool("moa-새관리자", admin_password)
        self.assertEqual(completed.returncode, 0, f"기존 DB에 관리자 추가 실패: {output[-400:]}")
        self.reopen(legacy["data_dir"])
        self.assert_db_sound()
        owner = self.LEGACY_OWNER
        for key in ("session_a", "session_b"):
            self.assertEqual(self.identity(self.client_with_session(legacy[key])), owner, "도구가 기존 세션을 끊었습니다")
        self.assertEqual(self.bearer(legacy["device_token"], "GET", "/api/devices/me").status_code, OK,
                         "도구가 기존 기기 토큰을 끊었습니다")
        admin = self.logged_in("moa-새관리자", admin_password)
        self.assertEqual(self.identity(admin), "moa-새관리자")
        self.logged_in(owner, legacy["password"])
        # 같은 자료 공간: 새 관리자에게도 기존 사진·거래가 그대로 보인다.
        assert_subset(self, legacy["assets"], admin.get("/api/assets", params={"limit": 200}).json(), "assets(새 관리자)")
        assert_subset(self, legacy["trades"], admin.get("/api/trades", params={"limit": 500}).json(), "trades(새 관리자)")
        self.assertEqual(files_containing(self.data_dir, admin_password.encode()), [], "비밀번호가 평문으로 남았습니다")


# ---------------------------------------------------------------------------
# 두 관리자: 신원·같은 자료·세션과 기기
# ---------------------------------------------------------------------------


class TwoAdminTests(TwoAdminCase):
    def test_tool_keeps_the_owner_session(self):
        self.assertEqual(self.identity(self.client), self.USERNAME, "관리자를 더한 뒤 소유자 세션이 끊겼습니다")
        self.assert_db_sound()

    def test_each_login_keeps_its_own_identity(self):
        owner = self.owner_client()
        admin = self.admin_client()
        self.assertEqual(self.identity(owner), self.USERNAME)
        self.assertEqual(self.identity(admin), self.ADMIN)
        # 남의 비밀번호, 없는 사용자, 틀린 비밀번호는 모두 같은 401 문구다.
        details = set()
        for username, password in (
            (self.USERNAME, self.admin_password), (self.ADMIN, self.PASSWORD),
            ("moa-없는사람", self.admin_password), (self.ADMIN, self.admin_password + "x"),
        ):
            response = self.login(username, password, client=self.fresh_client())
            self.assert_error(response, 401, username)
            details.add(response.json()["detail"])
        self.assertEqual(len(details), 1, "사용자명이 틀린 것과 비밀번호가 틀린 것이 구별됩니다")
        self.assertEqual((self.identity(owner), self.identity(admin)), (self.USERNAME, self.ADMIN))

    def test_both_manage_the_same_records(self):
        owner, admin = self.owner_client(), self.admin_client()
        asset = self.upload_one(client=owner)
        trade = owner.post("/api/trades", json=TRADE)
        self.assertEqual(trade.status_code, OK, trade.text[:200])
        self.assertEqual(admin.get("/api/assets").json(), owner.get("/api/assets").json(), "사진 목록이 계정마다 다릅니다")
        self.assertEqual(admin.get("/api/trades").json(), owner.get("/api/trades").json(), "거래 목록이 계정마다 다릅니다")
        # 관리자가 고치고 더하고 지운 것이 소유자에게 그대로 보인다(같은 권한).
        patched = admin.patch(f"/api/assets/{asset['id']}", json={"note": "관리자가 고침"})
        self.assertEqual(patched.status_code, OK, patched.text[:200])
        self.assertEqual(owner.get(f"/api/assets/{asset['id']}").json()["note"], "관리자가 고침")
        added = admin.post("/api/trades", json={**TRADE, "date": "2026-01-30", "quantity": 1, "amount": 100})
        self.assertEqual(added.status_code, OK, added.text[:200])
        self.assertEqual(admin.delete(f"/api/trades/{trade.json()['id']}").status_code, OK)
        self.assertEqual([item["id"] for item in owner.get("/api/trades").json()["items"]], [added.json()["id"]])
        self.assertEqual(admin.get("/api/dashboard").json(), owner.get("/api/dashboard").json())
        self.assertEqual(owner.delete(f"/api/assets/{asset['id']}").status_code, OK)
        self.assertEqual(admin.get(f"/api/assets/{asset['id']}").status_code, 404)
        backup = admin.get("/api/export/backup")
        self.assertEqual(backup.status_code, OK, "관리자도 전체 백업을 받을 수 있다")
        self.assertEqual(backup.headers["content-type"].split(";")[0], "application/zip")

    def test_devices_keep_the_pairing_admin(self):
        admin_device, admin_token = self.pair(self.ADMIN, self.admin_password, "관리자 폰")
        owner_device, owner_token = self.pair(self.USERNAME, self.PASSWORD, "소유자 폰")
        me = self.bearer(admin_token, "GET", "/api/devices/me")
        self.assertEqual((me.status_code, me.json()["id"]), (OK, admin_device["id"]))
        for token, username in ((admin_token, self.ADMIN), (owner_token, self.USERNAME)):
            client = self.fresh_client()
            response = client.post("/api/devices/session", headers={"Authorization": f"Bearer {token}"})
            self.assertEqual(response.status_code, OK, response.text[:200])
            self.assertEqual(response.json(), {"username": username}, "기기 토큰의 세션은 연결한 관리자의 것")
            self.assertEqual(self.identity(client), username)
        # 사진 접근은 기기마다(관리자가 같아도, 달라도) 자기가 올린 것만.
        web_asset = self.upload_one(client=self.client)
        uploaded = self.bearer(admin_token, "POST", "/api/assets",
                               files=[("files", ("Screenshot_20260129_100000_M-STOCK.png", unique_png(), "image/png"))])
        self.assertEqual(uploaded.status_code, OK, uploaded.text[:200])
        shot = uploaded.json()["items"][0]
        self.assertEqual(self.client.get(f"/api/assets/{shot['id']}").json()["origin"]["device"], "관리자 폰")
        self.assertEqual(self.bearer(admin_token, "GET", f"/api/assets/{shot['id']}").status_code, OK)
        self.assertEqual(self.bearer(admin_token, "GET", f"/api/assets/{web_asset['id']}").status_code, 404)
        self.assertEqual(self.bearer(owner_token, "GET", f"/api/assets/{shot['id']}").status_code, 404)
        # 토큰 허용 경로는 그대로(목록·비밀번호 변경은 토큰으로 안 된다).
        self.assert_error(self.bearer(admin_token, "GET", "/api/devices"), 401)
        self.assert_error(self.bearer(admin_token, "POST", "/api/auth/password",
                                      json={"current_password": self.admin_password, "new_password": new_secret()}), 401)
        self.logged_in(self.ADMIN, self.admin_password)   # 위 시도로 비밀번호가 바뀌지 않았다

    def test_password_change_touches_only_that_account(self):
        admin_main, admin_other = self.admin_client(), self.admin_client()
        _, admin_token = self.pair(self.ADMIN, self.admin_password, "관리자 폰")
        owner_other = self.owner_client()
        _, owner_token = self.pair(self.USERNAME, self.PASSWORD, "소유자 폰")
        new_password = new_secret()
        response = self.change_password(admin_main, self.admin_password, new_password)
        self.assertEqual(response.status_code, OK, response.text[:200])
        self.assertEqual(response.json(), {"ok": True})
        # 그 계정: 지금 세션만 남고 다른 세션·기기 토큰은 끊긴다.
        self.assertEqual(self.identity(admin_main), self.ADMIN)
        self.assertIsNone(self.identity(admin_other), "같은 계정의 다른 세션이 남았습니다")
        self.assert_error(self.bearer(admin_token, "GET", "/api/devices/me"), 401, "같은 계정의 기기 토큰이 남았습니다")
        # 다른 관리자: 계정·세션·기기 그대로.
        self.assertEqual(self.identity(self.client), self.USERNAME)
        self.assertEqual(self.identity(owner_other), self.USERNAME)
        self.assertEqual(self.bearer(owner_token, "GET", "/api/devices/me").status_code, OK)
        self.logged_in(self.USERNAME, self.PASSWORD)
        self.assert_error(self.login(self.ADMIN, self.admin_password, client=self.fresh_client()), 401)
        self.logged_in(self.ADMIN, new_password)
        self.assert_db_sound()

    def test_owner_password_change_keeps_the_other_admin(self):
        admin = self.admin_client()
        _, admin_token = self.pair(self.ADMIN, self.admin_password, "관리자 폰")
        owner_other = self.owner_client()
        new_password = new_secret()
        response = self.change_password(self.client, self.PASSWORD, new_password)
        self.assertEqual(response.status_code, OK, response.text[:200])
        self.assertEqual(self.identity(self.client), self.USERNAME)
        self.assertIsNone(self.identity(owner_other))
        self.assertEqual(self.identity(admin), self.ADMIN, "다른 관리자의 세션이 끊겼습니다")
        self.assertEqual(self.bearer(admin_token, "GET", "/api/devices/me").status_code, OK, "다른 관리자의 기기가 끊겼습니다")
        self.logged_in(self.ADMIN, self.admin_password)
        self.logged_in(self.USERNAME, new_password)

    def test_logout_ends_only_that_session(self):
        admin, admin_other, owner = self.admin_client(), self.admin_client(), self.owner_client()
        response = self.logout(client=admin)
        self.assertEqual((response.status_code, response.json()), (OK, {"ok": True}))
        self.assertIsNone(self.identity(admin))
        self.assertEqual(self.identity(admin_other), self.ADMIN)
        self.assertEqual(self.identity(owner), self.USERNAME)

    def test_setup_stays_closed_and_no_account_api(self):
        for client in (self.fresh_client(), self.admin_client()):
            response = client.post("/api/auth/setup", json={"username": "moa-셋째", "password": new_secret()})
            self.assert_error(response, 409, "계정이 있으면 최초 설정은 409")
        self.assert_error(self.login("moa-셋째", new_secret(), client=self.fresh_client()), 401)
        self.logged_in(self.USERNAME, self.PASSWORD)
        self.logged_in(self.ADMIN, self.admin_password)
        opened = []
        for route in self.server.app.routes:
            path = getattr(route, "path", "") or ""
            methods = set(getattr(route, "methods", None) or ())
            if methods & {"POST", "PUT", "PATCH"} and ACCOUNT_ROUTE.search(path):
                opened.append(f"{sorted(methods)} {path}")
        self.assertEqual(opened, [], "계정을 더하는 공개 API로 보이는 경로가 있습니다")


# ---------------------------------------------------------------------------
# 도구: tools/admin_user.py
# ---------------------------------------------------------------------------


class ToolTests(F13Case):
    def test_success_adds_a_login_and_keeps_everything_else(self):
        self.stop_server()
        before = dump_db(find_db(self.data_dir))
        password = new_secret()
        completed, output = self.run_tool("moa-추가관리자", password)
        self.assertEqual(completed.returncode, 0, output[-400:])
        self.assert_rows_kept(before, dump_db(find_db(self.data_dir)))
        self.assert_db_sound()
        self.assertEqual(files_containing(self.data_dir, password.encode()), [], "비밀번호가 평문으로 남았습니다")
        self.reopen()
        self.assertEqual(self.identity(self.client), self.USERNAME)
        self.assertEqual(self.identity(self.logged_in("moa-추가관리자", password)), "moa-추가관리자")
        self.logged_in(self.USERNAME, self.PASSWORD)

    def test_missing_owner_is_refused(self):
        password = new_secret()
        empty = self.new_data_dir()
        missing = self.new_data_dir() / "없는폴더"
        no_account = self.new_data_dir()
        self.start_server(no_account).close()   # DB만 만들고 계정은 만들지 않는다
        for label, path in (("빈 폴더", empty), ("없는 경로", missing), ("계정 없는 DB", no_account)):
            with self.subTest(label):
                completed, output = self.run_tool("moa-추가관리자", password, data_dir=path)
                self.assert_refused(completed, output, label)
        self.assertFalse(missing.exists() and find_db(missing) is not None, "없는 경로에 DB를 만들었습니다")
        for label, path in (("빈 폴더", empty), ("계정 없는 DB", no_account)):
            server = self.start_server(path)
            status = self.auth_status(TestClient(server.address, raise_server_exceptions=False))
            self.assertEqual(status["setup_required"], True, f"{label}: 도구가 계정을 만들었습니다")
            server.close()

    def test_bad_input_is_refused_and_changes_nothing(self):
        self.stop_server()
        db = find_db(self.data_dir)
        cases = [
            ("빈 사용자명", "", new_secret(), ()),
            ("공백뿐인 사용자명", "   ", new_secret(), ()),
            ("한 글자 사용자명", "a", new_secret(), ()),
            ("앞뒤 공백을 빼면 한 글자", "  a  ", new_secret(), ()),
            ("41자 사용자명", "가" * 41, new_secret(), ()),
            ("빈 비밀번호", "moa-빈암호", "", ()),
            ("9자 비밀번호", "moa-아홉", new_secret(9), ()),
            ("201자 비밀번호", "moa-긴암호", new_secret(201), ()),
            ("예외 표시로도 5자", "moa-다섯", new_secret(5), ("--allow-short-password",)),
            ("예외 표시로도 201자", "moa-긴예외", new_secret(201), ("--allow-short-password",)),
        ]
        for label, username, password, extra in cases:
            with self.subTest(label):
                before = dump_db(db)
                completed, output = self.run_tool(username, password, *extra)
                self.assert_refused(completed, output, label)
                self.assertEqual(dump_db(db), before, f"{label}: 거절했는데 DB가 바뀌었습니다")
        self.reopen()
        self.assertEqual(self.identity(self.client), self.USERNAME)
        for label, username, password, _ in cases:
            if username.strip() and password:
                self.assert_error(self.login(username.strip(), password, client=self.fresh_client()), 401, label)
        self.logged_in(self.USERNAME, self.PASSWORD)

    def test_duplicate_username_is_refused_without_reset(self):
        self.stop_server()
        db = find_db(self.data_dir)
        admin_password = new_secret()
        completed, output = self.run_tool("moa-먼저온관리자", admin_password)
        self.assertEqual(completed.returncode, 0, output[-400:])
        attempts = [
            ("소유자 이름", self.USERNAME),
            ("앞뒤 공백만 다른 소유자 이름", f"  {self.USERNAME}  "),     # F13-A5: 사용자명은 최초 설정처럼 앞뒤 공백을 뺀다
            ("이미 있는 관리자 이름", "moa-먼저온관리자"),
        ]
        tried = []
        for label, username in attempts:
            with self.subTest(label):
                before = dump_db(db)
                password = new_secret()
                tried.append((username.strip(), password))
                completed, output = self.run_tool(username, password)
                self.assert_refused(completed, output, label)
                self.assertEqual(dump_db(db), before, f"{label}: 거절했는데 DB가 바뀌었습니다(기존 계정 재설정)")
        self.reopen()
        self.assertEqual(self.identity(self.client), self.USERNAME, "기존 세션이 끊겼습니다")
        self.logged_in(self.USERNAME, self.PASSWORD)
        self.logged_in("moa-먼저온관리자", admin_password)
        for username, password in tried:
            self.assert_error(self.login(username, password, client=self.fresh_client()), 401,
                              f"{username}의 비밀번호가 새 값으로 바뀌었습니다")

    def test_password_is_never_taken_from_arguments(self):
        self.stop_server()
        db = find_db(self.data_dir)
        before = dump_db(db)
        password = new_secret()
        completed, output = self.run_tool("moa-인수암호", "", "--password", password, stdin="", use_stdin_flag=False)
        self.assertEqual(completed.returncode, 2, f"명령행 비밀번호는 받지 않는다. 출력: {output[-300:]}")
        self.assertEqual(dump_db(db), before)
        self.reopen()
        self.assert_error(self.login("moa-인수암호", password, client=self.fresh_client()), 401)

    def test_short_password_needs_the_local_flag(self):
        self.stop_server()
        short = new_secret(6)
        for label, username, password, extra, code in (
            ("6자, 표시 없음", "moa-짧은암호", short, (), 2),
            ("9자, 표시 없음", "moa-아홉자", new_secret(9), (), 2),
            ("6자, 로컬 예외 표시", "moa-짧은암호", short, ("--allow-short-password",), 0),
            ("10자, 표시 없음", "moa-열자", new_secret(10), (), 0),
            ("200자, 표시 없음", "moa-이백자", new_secret(200), (), 0),
            ("200자, 로컬 예외 표시", "moa-이백예외", new_secret(200), ("--allow-short-password",), 0),
        ):
            with self.subTest(label):
                completed, output = self.run_tool(username, password, *extra)
                if code == 2:
                    self.assert_refused(completed, output, label)
                else:
                    self.assertEqual(completed.returncode, 0, f"{label}: {output[-300:]}")
        self.reopen()
        self.logged_in("moa-짧은암호", short)
        self.assert_db_sound()


class ShortPasswordAdminTests(F13Case):
    """로컬 예외로 만든 짧은 비밀번호 관리자. 공개 API의 10자 규칙은 그대로다."""

    def test_short_password_admin_works_but_public_rules_stay_min10(self):
        short = new_secret(6)
        self.add_admin("moa-짧은관리자", short, "--allow-short-password")
        admin = self.logged_in("moa-짧은관리자", short)
        self.pair("moa-짧은관리자", short, "짧은 암호 폰")
        for label, new_password in (("9자", new_secret(9)), ("6자", new_secret(6)), ("201자", new_secret(201))):
            with self.subTest(label):
                self.assert_error(self.change_password(admin, short, new_password), 422, f"비밀번호 변경 {label}")
                self.assertEqual(self.identity(admin), "moa-짧은관리자")
        self.logged_in("moa-짧은관리자", short)
        self.assert_error(self.change_password(self.client, self.PASSWORD, new_secret(9)), 422, "소유자 변경 9자")
        self.logged_in(self.USERNAME, self.PASSWORD)
        longer = new_secret(10)
        self.assertEqual(self.change_password(admin, short, longer).status_code, OK)
        self.logged_in("moa-짧은관리자", longer)

    def test_public_setup_still_needs_ten(self):
        server = self.start_server()
        client = TestClient(server.address, raise_server_exceptions=False)
        self.assert_error(client.post("/api/auth/setup", json={"username": "moa-새소유자", "password": new_secret(9)}), 422)
        self.assertEqual(self.auth_status(client)["setup_required"], True, "거절한 설정이 계정을 만들었습니다")
        response = client.post("/api/auth/setup", json={"username": "moa-새소유자", "password": new_secret(10)})
        self.assertEqual(response.status_code, OK, response.text[:200])


# ---------------------------------------------------------------------------
# 오류는 아무것도 바꾸지 않는다
# ---------------------------------------------------------------------------


class FailureAtomicityTests(TwoAdminCase):
    def test_failed_password_changes_leave_both_accounts(self):
        admin_main, admin_other = self.admin_client(), self.admin_client()
        _, admin_token = self.pair(self.ADMIN, self.admin_password, "관리자 폰")
        _, owner_token = self.pair(self.USERNAME, self.PASSWORD, "소유자 폰")
        for label, current, new_password, status in (
            ("현재 비밀번호 틀림", self.admin_password + "x", new_secret(), 401),
            ("남의 현재 비밀번호", self.PASSWORD, new_secret(), 401),
            ("새 비밀번호 9자", self.admin_password, new_secret(9), 422),
            ("새 비밀번호 201자", self.admin_password, new_secret(201), 422),
        ):
            with self.subTest(label):
                self.assert_error(self.change_password(admin_main, current, new_password), status, label)
                self.assertEqual(self.identity(admin_main), self.ADMIN, f"{label}: 지금 세션이 끊겼습니다")
                self.assertEqual(self.identity(admin_other), self.ADMIN, f"{label}: 다른 세션이 끊겼습니다")
                self.assertEqual(self.bearer(admin_token, "GET", "/api/devices/me").status_code, OK, f"{label}: 기기가 끊겼습니다")
                self.assertEqual(self.bearer(owner_token, "GET", "/api/devices/me").status_code, OK)
                self.assertEqual(self.identity(self.client), self.USERNAME)
        self.logged_in(self.ADMIN, self.admin_password)
        self.logged_in(self.USERNAME, self.PASSWORD)
        self.assert_db_sound()

    def test_refused_tool_run_keeps_sessions_and_devices(self):
        admin = self.admin_client()
        _, admin_token = self.pair(self.ADMIN, self.admin_password, "관리자 폰")
        admin_session = admin.cookies.get("moa_session")
        self.stop_server()
        db = find_db(self.data_dir)
        before = dump_db(db)
        completed, output = self.run_tool(self.ADMIN, new_secret())          # 같은 이름
        self.assert_refused(completed, output, "같은 이름")
        completed, output = self.run_tool("moa-셋째", new_secret(9))         # 짧은 비밀번호
        self.assert_refused(completed, output, "짧은 비밀번호")
        self.assertEqual(dump_db(db), before)
        self.reopen()
        self.assertEqual(self.identity(self.client_with_session(admin_session)), self.ADMIN)
        self.assertEqual(self.bearer(admin_token, "GET", "/api/devices/me").status_code, OK)
        self.assertEqual(self.identity(self.client), self.USERNAME)


# ---------------------------------------------------------------------------
# 보완(계약 2c5f490): 사용자명 규칙
# ---------------------------------------------------------------------------


class UsernameRuleTests(F13Case):
    """계약: NFC 정규화·앞뒤 공백 제거·대소문자 구별. NFKC나 casefold로 서로 다른 이름을 합치지 않는다.
    같은 정규화 결과의 이름만 중복으로 거절한다."""

    def test_case_and_compatibility_variants_are_separate_accounts(self):
        self.stop_server()
        names = [
            "MOA-OWNER",          # 소유자 moa-owner와 대소문자만 다르다
            "ｍｏａ-owner",        # 전각 글자: NFKC로는 moa-owner가 되지만 NFC로는 다르다
            "moa-straße",         # casefold하면 moa-strasse와 같다
            "moa-strasse",
        ]
        passwords = {}
        for name in names:
            with self.subTest(name):
                password = new_secret()
                completed, output = self.run_tool(name, password)
                self.assertEqual(completed.returncode, 0,
                                 f"{name!r}: 대소문자·NFKC·casefold로 다른 이름과 합치면 안 됩니다. 출력: {output[-300:]}")
                passwords[name] = password
        self.reopen()
        self.assertEqual(self.identity(self.client), self.USERNAME)
        # 로그인 실패는 같은 IP에서 10번이면 막히므로, 실패 사이에 성공 로그인을 끼워 기록을 지운다.
        for name, password in passwords.items():
            with self.subTest(name):
                self.assertEqual(self.identity(self.logged_in(name, password)), name, "로그인한 표기 그대로")
                self.assert_error(self.login(self.USERNAME, password, client=self.fresh_client()), 401,
                                  f"{name}의 비밀번호로 소유자가 로그인됩니다")
                self.assert_error(self.login(name, self.PASSWORD, client=self.fresh_client()), 401,
                                  f"소유자 비밀번호로 {name}이 로그인됩니다")
                self.logged_in(self.USERNAME, self.PASSWORD)
        self.assert_error(self.login("moa-straße", passwords["moa-strasse"], client=self.fresh_client()), 401,
                          "casefold로 같은 두 계정이 섞였습니다")
        self.logged_in(self.USERNAME, self.PASSWORD)

    def test_same_name_after_nfc_and_trim_is_a_duplicate(self):
        self.stop_server()
        db = find_db(self.data_dir)
        nfc = unicodedata.normalize("NFC", "관리자셋")
        nfd = unicodedata.normalize("NFD", nfc)
        self.assertNotEqual(nfc, nfd, "시험 전제: NFC와 NFD가 다른 글자열")
        password = new_secret()
        completed, output = self.run_tool(nfd, password)       # NFD로 줘도 NFC로 정규화해 저장한다
        self.assertEqual(completed.returncode, 0, output[-300:])
        for label, name in (("NFC 표기", nfc), ("NFD 표기", nfd), ("앞뒤 공백 + NFC", f"  {nfc}  "),
                            ("앞뒤 공백 + NFD", f" {nfd} ")):
            with self.subTest(label):
                before = dump_db(db)
                completed, output = self.run_tool(name, new_secret())
                self.assert_refused(completed, output, label)
                self.assertEqual(dump_db(db), before, f"{label}: 거절했는데 DB가 바뀌었습니다")
        self.reopen()
        response = self.login(nfc, password, client=self.fresh_client())
        self.assertEqual(response.status_code, OK, response.text[:200])
        self.assertEqual(response.json(), {"username": nfc}, "저장된 표기는 NFC")

    def test_login_follows_the_same_name_rule(self):
        """F13-A11: 로그인도 같은 사용자명 규칙(NFC·앞뒤 공백 제거·대소문자 구별)으로 찾는다."""
        nfc = unicodedata.normalize("NFC", "관리자넷")
        password = new_secret()
        self.add_admin(nfc, password)
        for label, typed in (("NFD로 입력", unicodedata.normalize("NFD", nfc)), ("앞뒤 공백", f"  {nfc}  ")):
            with self.subTest(label):
                response = self.login(typed, password, client=self.fresh_client())
                self.assertEqual(response.status_code, OK, f"{label}: {response.text[:200]}")
                self.assertEqual(response.json(), {"username": nfc})
        self.assert_error(self.login(self.USERNAME.upper(), self.PASSWORD, client=self.fresh_client()), 401,
                          "대소문자는 구별한다")
        self.logged_in(self.USERNAME, self.PASSWORD)


# ---------------------------------------------------------------------------
# 보완(계약 2c5f490): 기기 목록·연결 해제·한도는 전체 공유
# ---------------------------------------------------------------------------


class SharedDeviceTests(TwoAdminCase):
    def devices(self, client):
        response = client.get("/api/devices")
        self.assertEqual(response.status_code, OK, response.text[:200])
        items = response.json()["items"]
        for item in items:
            self.assertEqual(set(item), DEVICE_KEYS)
        return items

    def device_ids(self, client):
        return sorted(item["id"] for item in self.devices(client))

    def test_device_list_and_unpair_are_shared(self):
        owner, admin = self.owner_client(), self.admin_client()
        owner_device, owner_token = self.pair(self.USERNAME, self.PASSWORD, "소유자 폰")
        admin_device, admin_token = self.pair(self.ADMIN, self.admin_password, "관리자 폰")
        both = sorted([owner_device["id"], admin_device["id"]])
        self.assertEqual(self.device_ids(owner), both, "소유자 목록에 다른 관리자의 기기가 없습니다")
        self.assertEqual(self.device_ids(admin), both, "관리자 목록에 소유자의 기기가 없습니다")
        self.assertEqual(self.devices(owner), self.devices(admin), "관리자마다 기기 목록이 다릅니다")
        # 다른 관리자가 연결한 기기도 해제할 수 있고, 해제한 토큰은 바로 401.
        response = admin.delete(f"/api/devices/{owner_device['id']}")
        self.assertEqual((response.status_code, response.json()), (OK, {"ok": True}), response.text[:200])
        self.assert_error(self.bearer(owner_token, "GET", "/api/devices/me"), 401)
        self.assertEqual(self.device_ids(owner), [admin_device["id"]])
        self.assertEqual(self.bearer(admin_token, "GET", "/api/devices/me").status_code, OK)
        response = owner.delete(f"/api/devices/{admin_device['id']}")
        self.assertEqual((response.status_code, response.json()), (OK, {"ok": True}), response.text[:200])
        self.assert_error(self.bearer(admin_token, "GET", "/api/devices/me"), 401)
        self.assertEqual((self.device_ids(owner), self.device_ids(admin)), ([], []))
        self.assert_error(admin.delete(f"/api/devices/{admin_device['id']}"), 404)

    def test_device_limit_counts_every_admin(self):
        owner, admin = self.owner_client(), self.admin_client()
        owner_devices = [self.pair(self.USERNAME, self.PASSWORD, f"소유자 폰 {index}")[0] for index in range(1, 7)]
        for index in range(1, 5):
            self.pair(self.ADMIN, self.admin_password, f"관리자 폰 {index}")
        self.assertEqual(len(self.devices(owner)), 10, "시험 전제: 두 관리자 합쳐 10대")
        for username, password in ((self.USERNAME, self.PASSWORD), (self.ADMIN, self.admin_password)):
            with self.subTest(username):
                response = self.fresh_client().post("/api/devices/pair",
                                                    json={"username": username, "password": password, "name": "열한째 폰"})
                self.assert_error(response, 409, "기기 한도는 전체 10대")
        self.assertEqual(len(self.devices(admin)), 10)
        self.assertEqual(admin.delete(f"/api/devices/{owner_devices[0]['id']}").status_code, OK)
        self.pair(self.ADMIN, self.admin_password, "관리자 폰 5")
        self.assert_error(self.fresh_client().post("/api/devices/pair", json={
            "username": self.USERNAME, "password": self.PASSWORD, "name": "또 한 대"}), 409)
        self.assertEqual(len(self.devices(owner)), 10)

    def test_password_change_revokes_only_own_devices_in_the_shared_list(self):
        owner, admin = self.owner_client(), self.admin_client()
        owner_device, owner_token = self.pair(self.USERNAME, self.PASSWORD, "소유자 폰")
        _, admin_token = self.pair(self.ADMIN, self.admin_password, "관리자 폰")
        response = self.change_password(admin, self.admin_password, new_secret())
        self.assertEqual(response.status_code, OK, response.text[:200])
        self.assert_error(self.bearer(admin_token, "GET", "/api/devices/me"), 401, "바꾼 사람의 기기는 끊긴다")
        self.assertEqual(self.bearer(owner_token, "GET", "/api/devices/me").status_code, OK, "다른 관리자의 기기는 남는다")
        for client in (owner, admin):
            self.assertIn(owner_device["id"], self.device_ids(client), "남은 기기가 공유 목록에서 사라졌습니다")
        # 공유 목록에서 그 기기를 다른 관리자가 해제할 수 있다(비밀번호를 바꾼 관리자도).
        self.assertEqual(admin.delete(f"/api/devices/{owner_device['id']}").status_code, OK)
        self.assert_error(self.bearer(owner_token, "GET", "/api/devices/me"), 401)


# ---------------------------------------------------------------------------
# 보완(계약 2c5f490): 비노출 입력과 일반 완료 문구
# ---------------------------------------------------------------------------

# 터미널처럼 보이게 하고 getpass가 echo를 끄지 못한 것처럼 흉내 낸 뒤 도구를 그대로 돌린다(F13-A12).
# getpass가 echo를 못 끄면 표준 라이브러리는 GetPassWarning을 내고 보이는 입력으로 읽는다. 도구는 그때 거절해야 한다.
ECHO_FAILURE_WRAPPER = r'''
import getpass, io, os, runpy, sys, warnings
tool = sys.argv[1]
secret = sys.stdin.read()


class FakeTerminal(io.TextIOWrapper):
    def isatty(self):
        return True

    def fileno(self):
        return 0


def echoing_getpass(prompt="Password: ", stream=None):
    warnings.warn("Can not control echo on the terminal.", getpass.GetPassWarning, stacklevel=2)
    (stream or sys.stderr).write(prompt)
    return secret


sys.stdin = FakeTerminal(io.BytesIO(b""), encoding="utf-8")
os.isatty = lambda fd: True
getpass.getpass = echoing_getpass
sys.argv = [tool] + sys.argv[2:]
runpy.run_path(tool, run_name="__main__")
'''


class HiddenInputTests(F13Case):
    """계약: 비노출 터미널 입력은 비TTY·echo 제어 실패 때 일반 입력으로 대신하지 않고 한국어 오류·종료 코드 2.
    표준 입력의 비밀번호는 --password-stdin일 때만. 성공 출력은 계정 정보 없는 일반 완료 문구."""

    def assert_nothing_added(self, db, before, username, password, what):
        self.assertEqual(dump_db(db), before, f"{what}: 거절했는데 DB가 바뀌었습니다")
        self.reopen()
        self.assert_error(self.login(username, password, client=self.fresh_client()), 401, f"{what}: 계정이 생겼습니다")
        self.logged_in(self.USERNAME, self.PASSWORD)

    def test_piped_password_without_the_flag_is_refused(self):
        self.stop_server()
        db = find_db(self.data_dir)
        before = dump_db(db)
        password = new_secret()
        completed, output = self.run_tool("moa-파이프입력", password, stdin=password + "\n", use_stdin_flag=False,
                                          timeout=HIDDEN_INPUT_TIMEOUT)
        self.assert_refused(completed, output, "터미널이 아닌 곳의 비노출 입력")
        self.assert_nothing_added(db, before, "moa-파이프입력", password, "터미널 아님")

    def test_echo_control_failure_is_refused(self):
        self.stop_server()
        db = find_db(self.data_dir)
        before = dump_db(db)
        password = new_secret()
        completed, output = self.run_tool("moa-보이는입력", password, use_stdin_flag=False,
                                          timeout=HIDDEN_INPUT_TIMEOUT, prefix=("-c", ECHO_FAILURE_WRAPPER))
        self.assert_refused(completed, output, "echo를 끄지 못한 입력(GetPassWarning)")
        self.assert_nothing_added(db, before, "moa-보이는입력", password, "echo 제어 실패")

    def test_success_output_is_a_generic_message(self):
        """두 데이터 폴더에 서로 다른 이름을 더해도 출력이 같다(계정 정보가 들어 있지 않은 일반 문구)."""
        self.stop_server()
        other_dir = self.new_data_dir()
        other = self.start_server(other_dir)
        response = self.setup_owner(client=TestClient(other.address, raise_server_exceptions=False))
        self.assertTrue(response.is_success, response.text[:200])
        other.close()
        outputs = []
        for username, data_dir in (("moa-문구하나", self.data_dir), ("moa-문구둘", other_dir)):
            password = new_secret()
            completed, output = self.run_tool(username, password, data_dir=data_dir)
            self.assertEqual(completed.returncode, 0, output[-300:])
            self.assertNotIn(username, output, "성공 출력에 사용자명이 있습니다")
            self.assertRegex(output, HANGUL, "성공 출력은 한국어 완료 문구")
            outputs.append(output.strip())
        self.assertEqual(outputs[0], outputs[1], "성공 출력이 계정·폴더마다 다릅니다(일반 완료 문구가 아님)")


if __name__ == "__main__":
    unittest.main()
