"""매매모아 계약 테스트 공통 도구.

기준은 docs/api-contract.md 하나다. 구현(app/)을 보고 기대값을 맞추지 않는다.
계약이 정하지 않아 테스트가 가정한 값은 아래 "가정" 블록에 모았고,
docs/review.md의 가정 표와 같은 번호(A1…)를 쓴다. 계약이 확정되면 여기만 고치면 된다.
"""

import atexit
import functools
import gc
import io
import itertools
import json
import os
import re
import shutil
import struct
import sys
import tempfile
import threading
import unittest
import uuid
import zlib
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from http.cookies import SimpleCookie
from pathlib import Path
from urllib.parse import unquote
from zoneinfo import ZoneInfo

from PIL import Image

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

# 테스트가 만드는 모든 폴더는 이 아래에 두고 프로세스가 끝날 때 한 번 더 지운다.
SESSION_TMP = Path(tempfile.mkdtemp(prefix="moa-tests-"))
atexit.register(shutil.rmtree, SESSION_TMP, True)

# 테스트가 실수로라도 저장소의 data/를 열지 않게, app을 import하기 전에
# 기본 데이터 위치를 임시 경로로 돌리고 동작을 바꾸는 환경 변수를 지운다.
os.environ["MOA_DATA_DIR"] = str(SESSION_TMP / "unused-default" / "data")
os.environ.pop("MOA_ALLOWED_ORIGINS", None)
os.environ.pop("MOA_SECURE_COOKIE", None)
os.environ.pop("MOA_ALLOWED_HOSTS", None)
os.environ.pop("MOA_OCR_PASSES", None)
os.environ.pop("MOA_MOVE_TO", None)
# 자동 인식 작업자가 다른 테스트에 끼어들지 않게 기본은 끈다. 자동 인식 테스트만 켠다(test_analysis.py).
os.environ["MOA_OCR"] = "off"

from fastapi.testclient import TestClient  # noqa: E402

from app.main import create_app  # noqa: E402

# --------------------------------------------------------------------------
# 계약에 적힌 값
# --------------------------------------------------------------------------

SESSION_COOKIE = "moa_session"
SESSION_SECONDS = 14 * 24 * 60 * 60
IMAGE_CACHE = {"private", "max-age=604800", "immutable"}
CSP = (
    "default-src 'self'; img-src 'self' blob: data:; style-src 'self'; script-src 'self'; "
    "object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
)
ASSET_KEYS = {
    "id", "filename", "title", "uploaded_at", "upload_date", "dates", "instruments", "tags",
    "kind", "side", "status", "note", "text", "width", "height", "size",
    "thumbnail_url", "original_url", "analysis",
}
ANALYSIS_KEYS = {"state", "engine", "analyzed_at", "error", "applied", "suggested"}
ANALYSIS_STATES = ("pending", "running", "done", "failed", "skipped")
AUTO_FIELDS = ("dates", "instruments", "kind", "side", "text")
SUGGESTED_KEYS = {"kind", "side", "dates", "date_candidates", "instruments", "text"}
# "자동 인식으로 거래 만들기"(B4)가 들어오면 suggested에 trades가, applied에 "trades"가 더해진다.
TRADE_SUGGESTION_KEY = "trades"
# 계약 81485a2(C-9 결정): suggested.updated_trades = [{trade_id, changes: {필드: {from, to}}}], 없으면 [].
# 같은 거래는 종목·날짜·매수/매도가 같으므로 바뀔 수 있는 필드는 값 넷뿐이다.
UPDATED_TRADE_FIELDS = ("quantity", "price", "amount", "realized_pnl")
EDITABLE_KEYS = ("title", "dates", "instruments", "tags", "kind", "side", "status", "note", "text")
KINDS = ("trade", "holdings", "profit", "memo", "other")
SIDES = ("buy", "sell", "both", "none")
STATUSES = ("needs_review", "confirmed")
MAX_FILES = 20
MAX_FILE_BYTES_UPPER = 15 * 1024 * 1024  # "15MB"를 MiB로 읽어도 이 값을 넘으면 초과다
MAX_FILE_BYTES_LOWER = 15 * 1000 * 1000  # "15MB"를 10진 MB로 읽어도 이 값 미만이면 허용이다
MAX_PIXELS = 40_000_000
THUMB_MAX = 480
SEOUL = ZoneInfo("Asia/Seoul")

# --------------------------------------------------------------------------
# 가정: 계약이 정하지 않아 테스트가 고른 값 (docs/review.md "가정" 표 참조)
# --------------------------------------------------------------------------

OK = 200                               # A1 성공 응답의 상태 코드(setup·upload 포함)
PIXEL_LIMIT_STATUS = 413               # A7 4천만 화소 초과
UNDECODABLE_STATUS = 415               # A8 깨진·잘린·빈 파일
FORGED_SIZE_STATUSES = (413, 415)      # A7 헤더만 거대한 조작 PNG(디코딩도 되지 않는다)
MALFORMED_ID_STATUSES = (404, 422)     # A15 UUID 형식이 아닌 id
UNKNOWN_METHOD_STATUSES = (404, 405)   # A18 계약에 없는 메서드

# --------------------------------------------------------------------------
# 이미지 만들기 (Pillow로 만든 단색·도형 이미지만 쓴다. 실제 캡처·금융 수치 없음)
# --------------------------------------------------------------------------

_counter = itertools.count(1)


def encode_image(image, fmt, **options):
    buffer = io.BytesIO()
    image.save(buffer, fmt, **options)
    return buffer.getvalue()


def png_bytes(size=(48, 32), color=(200, 60, 60), mode="RGB"):
    return encode_image(Image.new(mode, size, color), "PNG")


def jpeg_bytes(size=(48, 32), color=(60, 120, 200), mode="RGB", exif=None, quality=90):
    options = {"quality": quality}
    if exif is not None:
        options["exif"] = exif
    return encode_image(Image.new(mode, size, color), "JPEG", **options)


def webp_bytes(size=(48, 32), color=(60, 200, 120), lossless=True):
    return encode_image(Image.new("RGB", size, color), "WEBP", lossless=lossless)


def unique_png(size=(24, 24)):
    """호출할 때마다 SHA-256이 다른 작은 PNG."""
    n = next(_counter)
    image = Image.new("RGB", size, (n % 251, (n // 251) % 251, 97))
    image.putpixel((0, 0), ((n * 7) % 256, (n * 13) % 256, (n * 29) % 256))
    return encode_image(image, "PNG")


def noise_image(width, height):
    """압축되지 않는 무작위 화소 이미지. 파일 크기 제한과 잘린 파일 확인용."""
    return Image.frombytes("RGB", (width, height), os.urandom(width * height * 3))


def noise_png(width, height):
    """무압축 PNG라 바이트 수가 폭×높이×3보다 조금 크다."""
    return encode_image(noise_image(width, height), "PNG", compress_level=0)


def blank_png(width, height):
    """화소 수 제한 확인용. 단색 8비트 회색이라 파일은 작다."""
    return encode_image(Image.new("L", (width, height)), "PNG", compress_level=1)


def forged_png(width, height):
    """IHDR에만 거대한 크기를 적은 PNG. 화소 데이터는 거의 없다."""

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    header = struct.pack(">IIBBBBB", width, height, 1, 0, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", zlib.compress(b"\x00" * 64))
        + chunk(b"IEND", b"")
    )


# 사분면 색. 원본(가로 600×세로 300)의 왼쪽 위·오른쪽 위·왼쪽 아래·오른쪽 아래.
QUADRANT_COLORS = {"TL": (255, 0, 0), "TR": (0, 255, 0), "BL": (0, 0, 255), "BR": (255, 255, 255)}
# EXIF 방향을 적용해 "보이는" 이미지의 사분면이 원본의 어느 사분면인지.
ORIENTATION_VIEW = {
    3: {"size": (600, 300), "TL": "BR", "TR": "BL", "BL": "TR", "BR": "TL"},
    6: {"size": (300, 600), "TL": "BL", "TR": "TL", "BL": "BR", "BR": "TR"},
    8: {"size": (300, 600), "TL": "TR", "TR": "BR", "BL": "TL", "BR": "BL"},
}


def oriented_jpeg(orientation):
    """네 사분면 색이 다른 600×300 JPEG에 EXIF Orientation만 붙인다(화소는 돌리지 않는다)."""
    image = Image.new("RGB", (600, 300))
    image.paste(QUADRANT_COLORS["TL"], (0, 0, 300, 150))
    image.paste(QUADRANT_COLORS["TR"], (300, 0, 600, 150))
    image.paste(QUADRANT_COLORS["BL"], (0, 150, 300, 300))
    image.paste(QUADRANT_COLORS["BR"], (300, 150, 600, 300))
    exif = Image.Exif()
    exif[0x0112] = orientation
    return encode_image(image, "JPEG", exif=exif, quality=95)


def open_image(data):
    image = Image.open(io.BytesIO(data))
    image.load()
    return image


def content_type_for(filename):
    lowered = filename.lower()
    if lowered.endswith(".png"):
        return "image/png"
    if lowered.endswith((".jpg", ".jpeg")):
        return "image/jpeg"
    if lowered.endswith(".webp"):
        return "image/webp"
    return "application/octet-stream"


# --------------------------------------------------------------------------
# 응답·파일 살펴보기
# --------------------------------------------------------------------------

_UPLOADED_AT = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$")
_HANGUL = re.compile(r"[가-힣]")
# 오류 문구에 나오면 안 되는 내부 정보의 흔적(소문자로 비교).
_LEAK_MARKERS = (
    "traceback", "site-packages", ".py", "sqlite", "select ", "insert into", "constraint",
    "pydantic", "input should", "field required", "errno", "exception", "\\\\", "valueerror",
    "keyerror", "typeerror", "not found", "method not allowed", "unauthorized", "unprocessable",
)
_SQLITE_SIDECARS = ("-wal", "-shm", "-journal")


def parse_uploaded_at(value):
    if not isinstance(value, str) or not _UPLOADED_AT.match(value):
        raise AssertionError(f"uploaded_at이 UTC Z 표기가 아닙니다: {value!r}")
    return datetime.fromisoformat(value[:-1]).replace(tzinfo=timezone.utc)


def media_type(response):
    return response.headers.get("content-type", "").split(";")[0].strip().lower()


def cache_directives(response):
    value = response.headers.get("cache-control", "")
    return {part.strip().lower() for part in value.split(",") if part.strip()}


def csp_directives(value):
    return {" ".join(part.split()) for part in value.split(";") if part.strip()}


def session_cookie(response):
    """응답의 Set-Cookie 가운데 moa_session을 돌려준다. 없으면 None."""
    found = None
    for raw in response.headers.get_list("set-cookie"):
        jar = SimpleCookie()
        try:
            jar.load(raw)
        except Exception:  # 해석할 수 없는 쿠키는 없는 것으로 본다
            continue
        if SESSION_COOKIE in jar:
            found = jar[SESSION_COOKIE]
    return found


def disposition_filename(value):
    """Content-Disposition에서 파일명을 복원한다(RFC 5987 filename* 우선)."""
    extended = re.search(r"filename\*\s*=\s*([^']*)'[^']*'([^;]+)", value, re.IGNORECASE)
    if extended:
        return unquote(extended.group(2).strip(), encoding=extended.group(1).strip() or "utf-8")
    plain = re.search(r'filename\s*=\s*"((?:[^"\\]|\\.)*)"', value, re.IGNORECASE)
    if plain:
        return re.sub(r"\\(.)", r"\1", plain.group(1))
    bare = re.search(r"filename\s*=\s*([^;]+)", value, re.IGNORECASE)
    return bare.group(1).strip() if bare else None


def _is_sqlite(path):
    if path.name.endswith(_SQLITE_SIDECARS):
        return True
    try:
        with path.open("rb") as handle:
            return handle.read(16) == b"SQLite format 3\x00"
    except OSError:
        return True  # 잠겨서 읽을 수 없는 파일은 DB로 본다


def data_files(root):
    """root 아래의 파일 상대 경로 집합. SQLite 본체와 -wal/-shm/-journal은 뺀다."""
    root = Path(root)
    if not root.exists():
        return set()
    return {
        path.relative_to(root).as_posix()
        for path in root.rglob("*")
        if path.is_file() and not _is_sqlite(path)
    }


def read_all_files(root):
    """root 아래 모든 파일의 (상대 경로, 바이트). 읽을 수 없는 파일은 건너뛴다."""
    root = Path(root)
    result = []
    for path in sorted(root.rglob("*")):
        if not path.is_file():
            continue
        try:
            result.append((path.relative_to(root).as_posix(), path.read_bytes()))
        except OSError:
            continue
    return result


def files_containing(root, needle):
    return [name for name, content in read_all_files(root) if needle in content]


def run_concurrently(count, action):
    """action(i)를 count개 스레드에서 동시에 시작해 결과 목록을 돌려준다."""
    barrier = threading.Barrier(count)
    results = [None] * count
    errors = []

    def worker(index):
        try:
            barrier.wait(timeout=30)
            results[index] = action(index)
        except BaseException as error:  # 스레드 안의 실패를 본 스레드에서 다시 알린다
            errors.append(error)

    threads = [threading.Thread(target=worker, args=(index,)) for index in range(count)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=120)
    if errors:
        raise errors[0]
    if any(thread.is_alive() for thread in threads):
        raise AssertionError("동시 요청이 120초 안에 끝나지 않았습니다.")
    return results


def protected_requests(asset_id):
    """로그인이 필요한 모든 계약 경로에 대한 (설명, 메서드, 경로, 요청 인자)."""
    image = png_bytes()
    return [
        ("목록", "GET", "/api/assets", {}),
        ("업로드", "POST", "/api/assets", {"files": [("files", ("capture.png", image, "image/png"))]}),
        ("상세", "GET", f"/api/assets/{asset_id}", {}),
        ("수정", "PATCH", f"/api/assets/{asset_id}", {"json": {"title": "제목"}}),
        ("삭제", "DELETE", f"/api/assets/{asset_id}", {}),
        ("썸네일", "GET", f"/api/assets/{asset_id}/thumbnail", {}),
        ("원본", "GET", f"/api/assets/{asset_id}/original", {}),
        ("원본 내려받기", "GET", f"/api/assets/{asset_id}/original?download=1", {}),
        ("종목", "GET", "/api/instruments", {}),
        ("태그", "GET", "/api/tags", {}),
        ("달력", "GET", "/api/calendar?month=2026-02", {}),
        ("기록 있는 달", "GET", "/api/calendar/months?year=2026", {}),
        ("월·년 종합", "GET", "/api/calendar/overview?unit=year", {}),
        ("통계", "GET", "/api/stats", {}),
        ("로그아웃", "POST", "/api/auth/logout", {}),
        ("제보 확인 요청", "POST", "/api/issues/wake", {}),
    ]


# --------------------------------------------------------------------------
# 서버와 테스트 기반 클래스
# --------------------------------------------------------------------------


class _ClientAddress:
    """요청의 client 주소를 바꿔 끼우는 ASGI 래퍼. 로그인 제한의 IP별 동작 확인에만 쓴다."""

    def __init__(self, app):
        self.app = app
        self.host = None

    async def __call__(self, scope, receive, send):
        if self.host is not None and scope["type"] == "http":
            scope = dict(scope)
            scope["client"] = (self.host, 50000)
        await self.app(scope, receive, send)


class Server:
    """임시 data_dir 하나에 붙은 앱과 TestClient. lifespan을 켠 채로 유지한다."""

    def __init__(self, data_dir, use_argument=True, **app_options):
        self.data_dir = Path(data_dir)
        if use_argument:
            self.app = create_app(data_dir=self.data_dir, **app_options)
        else:
            self.app = create_app(**app_options)
        self.address = _ClientAddress(self.app)
        # 서버 예외를 테스트 예외로 올리지 않고 500 응답으로 받아 상태 코드 비교에서 드러나게 한다.
        self.client = TestClient(self.address, raise_server_exceptions=False)
        self.client.__enter__()
        self._closed = False

    def close(self):
        if self._closed:
            return
        self._closed = True
        try:
            self.client.__exit__(None, None, None)
        finally:
            self.client = None
            self.address = None
            self.app = None
            gc.collect()  # Windows에서 SQLite 파일 핸들이 남아 임시 폴더를 못 지우는 일을 줄인다


def _restore_env(name, value):
    if value is None:
        os.environ.pop(name, None)
    else:
        os.environ[name] = value


# --------------------------------------------------------------------------
# 아직 main에 없는 계약 기능 (R5): 없으면 그 테스트를 건너뛰고, 들어오면 저절로 켠다
# --------------------------------------------------------------------------
#
# 판정은 계약에 적힌 겉모습(경로, create_app 인자, 응답의 키)만 본다. 구현 내부 모듈 이름은 보지 않는다.
# 자동 인식과 함께 계약에 들어온 규칙(공백 무시 이름 비교, side=both)은 계약 수정 5f50bb0에서
# B2에 배정됐으므로 B2(자동 인식 엔드포인트)가 들어온 것을 기준으로 켠다. B2가 들어왔는데
# 이 규칙이 없으면 건너뛰지 않고 실패한다.

FEATURES = {
    "analysis": "자동 인식(B2)이 main에 없다: /api/analysis/status, create_app(ocr=), Asset.analysis",
    "spaceless_names": "공백 무시 이름 비교(계약 5f50bb0)는 B2와 함께 들어온다. B2가 main에 없다",
    "side_both": "side=both(계약 5f50bb0)는 B2와 함께 들어온다. B2가 main에 없다",
    "trade_tags": "거래 태그(L2)가 main에 없다: Trade.tags",
    "trade_tag_list": "거래 태그 목록(L2)이 main에 없다: GET /api/trades/tags",
    "trade_stats": "거래 통계(L2)가 main에 없다: GET /api/trades/stats",
    "holdings": "보유 추정(L2)이 main에 없다: GET /api/holdings",
    "trades_csv": "거래 CSV 내보내기(L2)가 main에 없다: GET /api/export/trades.csv",
    "trades_import": "거래 CSV 가져오기(L2)가 main에 없다: POST /api/import/trades",
    "backup": "전체 백업(B5)이 main에 없다: GET /api/export/backup",
    "password": "비밀번호 변경(B5)이 main에 없다: POST /api/auth/password",
    "trade_error_field": "거래 422 본문의 field(계약 68037aa)가 main에 없다",
    "skipped_rows": "analysis.suggested.skipped_rows(계약 68037aa)가 main에 없다",
    "ocr_passes": "analysis.suggested.passes(계약 F28 여러 번 읽기)가 main에 없다",
    "pwa": "설치 파일이 main에 없다: GET /manifest.webmanifest(B5)와 web/manifest.webmanifest·sw.js(F5)",
    "instrument_map": "종목 지도(M1)가 main에 없다: GET /api/instruments/map",
    "devices": "기기 연결(B9)이 main에 없다: POST /api/devices/pair",
    "gzip": "응답 압축(L5)이 main에 없다: Accept-Encoding: gzip에 Content-Encoding: gzip",
    "version": "버전(B7)이 main에 없다: GET /api/version",
    "issues": "이슈(B7)가 main에 없다: GET·POST /api/issues",
    "issues_tool": "이슈 도구(B7)가 main에 없다: tools/issues.py",
    "collections": "모음 목록(B6)이 main에 없다: GET /api/collections",
    "bulk_edit": "여러 장 한꺼번에 고치기(B6)가 main에 없다: POST /api/assets/bulk",
    "collection_edit": "내 모음 이름 바꾸기·지우기(B6)가 main에 없다: POST /api/collections/rename·delete",
    "trade_rows": "체결 내역 거래 행 인식(B4)이 main에 없다",
    "auto_trade_tombstone": "사용자가 지운 자동 거래를 다시 만들지 않는 규칙(계약 68037aa)이 main에 아직 없다",
    "same_trade": "같은 거래를 두 번 세지 않기(L7)가 main에 없다: Trade.asset_ids·conflict_with, POST /api/trades/{id}/merge",
    "same_trade_rules": "같은 거래 판정 세부(계약 81485a2: 같은 시각은 기존 값 유지, 근거 순서 유지, updated_trades 모양, "
                        "없는 into는 404)의 Ledger 수정이 main에 없다. 판정은 합치기의 없는 into가 404인지로 한다",
    "dividends": "배당금 기록(F24)이 main에 없다: GET /api/dividends, 대시보드 totals.dividends·dividend_amount",
    "instrument_first_date": "종목별 처음 거래 날짜(F25)가 main에 없다: 대시보드 by_instrument[].first_date",
}

# 체결 내역 화면처럼 보이는 인식 글자(지어낸 숫자). 단가 × 수량 = 금액, 매도 수익률 = 50 ÷ (400 − 50) = 14.29%.
# 행 모양은 실제 체결 화면(체결일·일평균 체결단가·체결수량·체결금액 / 구분·평균단가·잔고수량·손익(수익률))을 따른다(A61).
TRADE_SCREEN_TEXT = "\n".join([
    "체결 내역",
    "기아",
    "체결일 일평균체결단가 체결수량 체결금액",
    "구분 평균매수단가 잔고수량 손익금액(수익률)",
    "2026.01.29 100 3 300",
    "매수 100 3 -",
    "2026.01.28 200 2 400",
    "매도 - 0 50(14.29%)",
])
_ROUTE_FEATURES = {
    "trade_tag_list": ("GET", "/api/trades/tags"),
    "trade_stats": ("GET", "/api/trades/stats"),
    "holdings": ("GET", "/api/holdings"),
    "trades_csv": ("GET", "/api/export/trades.csv"),
    "trades_import": ("POST", "/api/import/trades"),
    "backup": ("GET", "/api/export/backup"),
    "password": ("POST", "/api/auth/password"),
    "pwa": ("GET", "/manifest.webmanifest"),
    "collections": ("GET", "/api/collections"),
    "bulk_edit": ("POST", "/api/assets/bulk"),
    "dividends": ("GET", "/api/dividends"),
}
_detected = None


def _route_table():
    from app.main import app as default_app

    table = set()
    for route in default_app.routes:
        for method in getattr(route, "methods", None) or ():
            table.add((method, getattr(route, "path", None)))
    return table


def _probe_features():
    import inspect

    found = set()
    routes = _route_table()
    if ("GET", "/api/analysis/status") in routes and "ocr" in inspect.signature(create_app).parameters:
        found.update(("analysis", "spaceless_names", "side_both"))
    for name, route in _ROUTE_FEATURES.items():
        if route in routes:
            found.add(name)
    # 설치 파일은 서버(B5)가 web/의 파일을 내주는 것이라 화면 쪽(F5) 파일이 있어야 갖춰진다.
    if not all((REPO_ROOT / "web" / name).is_file() for name in ("manifest.webmanifest", "sw.js")):
        found.discard("pwa")
    if ("POST", "/api/collections/rename") in routes and ("POST", "/api/collections/delete") in routes:
        found.add("collection_edit")
    if ("GET", "/api/version") in routes:
        found.add("version")
    if ("GET", "/api/issues") in routes and ("POST", "/api/issues") in routes:
        found.add("issues")
    if (REPO_ROOT / "tools" / "issues.py").is_file():
        found.add("issues_tool")
    if ("GET", "/api/instruments/map") in routes:
        found.add("instrument_map")
    if ("POST", "/api/devices/pair") in routes:
        found.add("devices")
    # 응답에 키가 늘어나는 것(Trade.tags)은 경로로 알 수 없어 빈 임시 서버에 한 번 물어본다.
    root = Path(tempfile.mkdtemp(prefix="probe-", dir=SESSION_TMP))
    server = Server(root / "data")
    try:
        client = server.client
        if client.post("/api/auth/setup", json={"username": "probe-owner", "password": "probe-passphrase"}).is_success:
            trade = client.post("/api/trades", json={"date": "2026-01-02", "side": "buy"})
            if trade.status_code == 200 and "tags" in trade.json():
                found.add("trade_tags")
            # 같은 거래를 두 번 세지 않기: Trade의 읽기 전용 asset_ids와 합치기 경로가 함께 있어야 한다.
            merge_route = any(method == "POST" and re.fullmatch(r"/api/trades/\{\w+\}/merge", path or "")
                              for method, path in routes)
            if trade.status_code == 200 and "asset_ids" in trade.json() and merge_route:
                found.add("same_trade")
                # 계약 81485a2의 Ledger 수정은 한 묶음으로 온다. 겉으로 가장 싸게 보이는 것(없는 into → 404)으로 판정한다.
                # 묶음 중 일부만 들어왔다면 켜진 테스트가 실패로 알려 준다.
                missing = client.post(f"/api/trades/{trade.json()['id']}/merge", json={"into": str(uuid.uuid4())})
                if missing.status_code == 404:
                    found.add("same_trade_rules")
            rows = client.get("/api/dashboard").json().get("by_instrument") or []
            if rows and "first_date" in rows[0]:
                found.add("instrument_first_date")
            invalid = client.post("/api/trades", json={"date": "2026-01-02", "side": "buy", "quantity": 0})
            if invalid.status_code == 422 and "field" in invalid.json():
                found.add("trade_error_field")
        # 압축은 경로가 아니라 응답 머리글로만 보인다. 1KB가 넘는 화면 파일에 gzip을 청해 본다.
        for path in ("/static/styles.css", "/static/app.js", "/"):
            response = client.get(path, headers={"Accept-Encoding": "gzip"})
            if response.status_code == 200 and len(response.content) >= 1024:
                if response.headers.get("content-encoding", "").lower() == "gzip":
                    found.add("gzip")
                break
    finally:
        server.close()
        shutil.rmtree(root, True)
    if "analysis" in found:
        # 제안값의 키는 인식이 끝난 사진에서만 보인다. 가짜 ocr로 한 장 인식해 본다.
        previous = os.environ.get("MOA_OCR")
        os.environ["MOA_OCR"] = "auto"
        root = Path(tempfile.mkdtemp(prefix="probe-", dir=SESSION_TMP))
        server = Server(root / "data", ocr=lambda path: TRADE_SCREEN_TEXT, sync_analysis=True)
        try:
            client = server.client
            client.post("/api/auth/setup", json={"username": "probe-owner", "password": "probe-passphrase"})
            response = client.post("/api/assets", files=[("files", ("p.png", png_bytes(), "image/png"))])
            if response.status_code == 200 and response.json()["items"]:
                asset = response.json()["items"][0]
                suggested = asset.get("analysis", {}).get("suggested") or {}
                if "skipped_rows" in suggested:
                    found.add("skipped_rows")
                if "passes" in suggested:
                    found.add("ocr_passes")
                made = client.get("/api/trades", params={"asset_id": asset["id"]}).json()["items"]
                if made:
                    found.add("trade_rows")
                    # 자동 거래 하나를 지우고 다시 인식했을 때 되살아나지 않으면 그 규칙이 들어온 것이다.
                    client.delete(f"/api/trades/{made[0]['id']}")
                    client.post(f"/api/assets/{asset['id']}/analyze")
                    after = client.get("/api/trades", params={"asset_id": asset["id"]}).json()["items"]
                    if len(after) == len(made) - 1:
                        found.add("auto_trade_tombstone")
        finally:
            server.close()
            shutil.rmtree(root, True)
            _restore_env("MOA_OCR", previous)
    return frozenset(found)


def has_feature(name):
    """MOA_TEST_FEATURES=이름,이름 으로 판정을 덮어쓸 수 있다(판정이 틀렸을 때 강제로 켜 보는 용도)."""
    global _detected
    if name not in FEATURES:
        raise KeyError(name)
    if _detected is None:
        forced = {item.strip() for item in os.environ.get("MOA_TEST_FEATURES", "").split(",") if item.strip()}
        unknown = forced - set(FEATURES)
        if unknown:
            raise KeyError(f"MOA_TEST_FEATURES에 모르는 이름: {sorted(unknown)}")
        _detected = _probe_features() | frozenset(forced)
    return name in _detected


def detected_features():
    has_feature("analysis")
    return sorted(_detected)


_TRADE_PATH = re.compile(r"/api/trades(/[0-9A-Za-z-]+)?")


_TRADE_MERGE_PATH = re.compile(r"/api/trades/[0-9A-Za-z-]+/merge")


def _is_trade_validation(response):
    """POST /api/trades·PATCH /api/trades/{id}·POST /api/trades/{id}/merge의 422(일괄 확인·통계·태그·가져오기는 아니다).

    합치기의 422(into 검증)도 거래 검증 오류로 본다(A79: 계약은 "거래 검증 오류(422)"에 field를 둔다).
    """
    request = response.request
    path = request.url.path
    if response.status_code != 422 or request.method not in ("POST", "PATCH"):
        return False
    if request.method == "POST" and _TRADE_MERGE_PATH.fullmatch(path):
        return True
    if not _TRADE_PATH.fullmatch(path) or path.rsplit("/", 1)[-1] in ("confirm", "stats", "tags"):
        return False
    return (request.method == "POST") == (path == "/api/trades")


def _is_dividend_validation(response):
    """F24: POST /api/dividends·PATCH /api/dividends/{id}의 422도 거래처럼 detail과 field를 둔다."""
    request = response.request
    if response.status_code != 422 or request.method not in ("POST", "PATCH"):
        return False
    path = request.url.path
    return path == "/api/dividends" if request.method == "POST" else bool(_DIVIDEND_ITEM_PATH.fullmatch(path))


_DIVIDEND_ITEM_PATH = re.compile(r"/api/dividends/[^/]+")


def requires(*names):
    """테스트 메서드 장식자. 기능이 없으면 그 테스트만 건너뛴다(판정은 처음 쓸 때 한 번)."""

    def decorate(test):
        @functools.wraps(test)
        def wrapper(self, *args, **kwargs):
            skip_unless_features(self, names)
            return test(self, *args, **kwargs)

        return wrapper

    return decorate


def skip_unless_features(case, names):
    missing = [name for name in names if not has_feature(name)]
    if missing:
        case.skipTest("; ".join(FEATURES[name] for name in missing))


class MoaTestCase(unittest.TestCase):
    """테스트마다 새 임시 data_dir과 앱을 만든다. 기본은 계정을 만들고 로그인한 상태."""

    USERNAME = "moa-owner"
    PASSWORD = "moa-test-passphrase"
    ENV = {}           # 앱을 만들기 전에 넣을 환경 변수(A3: 요청이 끝날 때까지 유지)
    AUTO_LOGIN = True  # False면 계정이 없는 상태로 시작
    REQUIRES = ()      # FEATURES 이름. 하나라도 없으면 이 클래스의 테스트를 모두 건너뛴다
    maxDiff = None

    def setUp(self):
        super().setUp()
        skip_unless_features(self, self.REQUIRES)
        for name in ("MOA_ALLOWED_ORIGINS", "MOA_SECURE_COOKIE", "MOA_OCR", "MOA_TESSDATA_DIR", "MOA_COMMIT",
                     "MOA_ALLOWED_HOSTS"):
            self.addCleanup(_restore_env, name, os.environ.pop(name, None))
        os.environ["MOA_OCR"] = "off"
        os.environ.update(self.ENV)
        self.session_token = None
        self.server = self.start_server(**self.app_options())
        self.client = self.server.client
        self.data_dir = self.server.data_dir
        if self.AUTO_LOGIN:
            self.create_owner()

    # ---- 서버 ----

    def new_data_dir(self):
        """세 단계 안쪽에 있는 빈 데이터 폴더. 바깥으로 새는 파일을 잡아낼 수 있다."""
        root = Path(tempfile.mkdtemp(prefix="t-", dir=SESSION_TMP))
        self.addCleanup(shutil.rmtree, root, True)
        data_dir = root / "n1" / "n2" / "data"
        data_dir.mkdir(parents=True)
        return data_dir

    def app_options(self):
        """create_app에 더 넘길 인자(ocr, sync_analysis). 자동 인식 테스트가 바꾼다."""
        return {}

    def start_server(self, data_dir=None, use_argument=True, **app_options):
        server = Server(data_dir or self.new_data_dir(), use_argument=use_argument, **app_options)
        self.addCleanup(server.close)
        return server

    # ---- 인증 ----

    def credentials(self, username=None, password=None):
        return {
            "username": self.USERNAME if username is None else username,
            "password": self.PASSWORD if password is None else password,
        }

    def setup_owner(self, username=None, password=None, client=None, **kwargs):
        return (client or self.client).post(
            "/api/auth/setup", json=self.credentials(username, password), **kwargs
        )

    def create_owner(self, client=None):
        response = self.setup_owner(client=client)
        self.assertTrue(
            response.is_success, f"계정 생성 실패: {response.status_code} {response.text[:300]}"
        )
        cookie = session_cookie(response)
        if client is None and cookie is not None:
            self.session_token = cookie.value
        return response

    def login(self, username=None, password=None, client=None, **kwargs):
        return (client or self.client).post(
            "/api/auth/login", json=self.credentials(username, password), **kwargs
        )

    def logout(self, client=None, **kwargs):
        return (client or self.client).post("/api/auth/logout", **kwargs)

    def auth_status(self, client=None):
        """GET /api/auth/status. 계약 L6의 setup_code_required는 여기서 검사하고, 비교하기 쉽게 세 키만 돌려준다."""
        response = (client or self.client).get("/api/auth/status")
        self.assertEqual(response.status_code, 200, response.text[:300])
        body = response.json()
        self.assertIn("setup_code_required", body, "계약 L6: setup_code_required")
        code_required = body.pop("setup_code_required")
        self.assertIs(type(code_required), bool)
        same_machine = client is not None or self.server.address.host in (None, "127.0.0.1", "::1")
        self.assertEqual(code_required, body.get("setup_required") is True and not same_machine,
                         "계정이 없고 같은 PC가 아닐 때만 설정 코드가 필요하다")
        return body

    def forget_cookies(self, client=None):
        """클라이언트 쪽 쿠키만 버린다(서버 세션은 그대로). 미로그인 요청을 만들 때 쓴다."""
        (client or self.client).cookies.clear()

    # ---- 사진 ----

    def upload(self, files, metadata=None, client=None, headers=None):
        """files: (파일명, 바이트[, content-type]) 목록. 응답을 그대로 돌려준다."""
        parts = []
        for item in files:
            name, data = item[0], item[1]
            kind = item[2] if len(item) > 2 else content_type_for(name)
            parts.append(("files", (name, data, kind)))
        form = None
        if metadata is not None:
            text = metadata if isinstance(metadata, str) else json.dumps(metadata, ensure_ascii=False)
            form = {"metadata": text}
        return (client or self.client).post("/api/assets", files=parts, data=form, headers=headers)

    def upload_ok(self, files, metadata=None, client=None):
        response = self.upload(files, metadata=metadata, client=client)
        self.assertTrue(
            response.is_success, f"업로드 실패: {response.status_code} {response.text[:300]}"
        )
        return response.json()

    def upload_one(self, data=None, filename="capture.png", metadata=None, client=None):
        body = self.upload_ok(
            [(filename, unique_png() if data is None else data)], metadata=metadata, client=client
        )
        self.assertEqual(len(body["items"]), 1, f"새 사진 1장을 기대했습니다: {body}")
        return body["items"][0]

    def patch(self, asset_id, body, client=None, **kwargs):
        return (client or self.client).patch(f"/api/assets/{asset_id}", json=body, **kwargs)

    def patch_ok(self, asset_id, body, client=None):
        response = self.patch(asset_id, body, client=client)
        self.assertEqual(response.status_code, 200, f"수정 실패: {response.text[:300]}")
        return response.json()

    def make_asset(self, filename="capture.png", data=None, client=None, **fields):
        """새 사진을 올리고 PATCH로 메타데이터를 넣는다(업로드 metadata 기능에 기대지 않는다)."""
        asset = self.upload_one(data, filename, client=client)
        if fields:
            asset = self.patch_ok(asset["id"], fields, client=client)
        return asset

    def get_json(self, url, client=None, **params):
        response = (client or self.client).get(url, params=params or None)
        self.assertEqual(response.status_code, 200, f"GET {url} {params}: {response.text[:300]}")
        return response.json()

    def get_asset(self, asset_id, client=None):
        return self.get_json(f"/api/assets/{asset_id}", client=client)

    def search(self, client=None, **params):
        """GET /api/assets. 예약어와 겹치는 from은 from_으로 넘긴다."""
        query = {key.rstrip("_"): value for key, value in params.items()}
        return self.get_json("/api/assets", client=client, **query)

    def search_ids(self, **params):
        return [item["id"] for item in self.search(**params)["items"]]

    def assert_found(self, expected_assets, **params):
        """검색 결과가 순서와 무관하게 expected_assets와 같고 total도 맞는지 확인한다."""
        body = self.search(**params)
        self.assertCountEqual(
            [item["id"] for item in body["items"]], [asset["id"] for asset in expected_assets], params
        )
        self.assertEqual(body["total"], len(expected_assets), params)

    def fetch_thumbnail(self, asset, client=None):
        response = (client or self.client).get(asset["thumbnail_url"])
        self.assertEqual(response.status_code, 200, response.text[:300])
        self.assertEqual(media_type(response), "image/webp")
        image = open_image(response.content)
        self.assertEqual(image.format, "WEBP")
        return image

    # ---- 확인 ----

    def assert_error(self, response, status, hint=""):
        """상태 코드와 계약의 오류 형태({"detail": 한국어 문자열}, 내부 정보 없음)를 함께 본다."""
        allowed = status if isinstance(status, (tuple, list, set)) else (status,)
        self.assertIn(
            response.status_code, allowed, f"{hint} 응답 본문: {response.text[:300]}"
        )
        self.assert_error_shape(response, hint)

    def assert_error_shape(self, response, hint=""):
        where = f"{hint} [{response.status_code}] {response.text[:300]}"
        self.assertEqual(media_type(response), "application/json", where)
        try:
            body = response.json()
        except ValueError:
            self.fail(f"오류 본문이 JSON이 아닙니다. {where}")
        self.assertIsInstance(body, dict, where)
        if (_is_trade_validation(response) and has_feature("trade_error_field")) or _is_dividend_validation(response):
            # 계약 68037aa: 거래 검증 오류(422)는 detail과 함께 field(필드 이름 또는 null). F24 배당금도 같다.
            self.assertEqual(set(body), {"detail", "field"}, where)
            self.assertTrue(body["field"] is None or isinstance(body["field"], str), where)
        else:
            self.assertEqual(set(body), {"detail"}, where)
        detail = body["detail"]
        self.assertIsInstance(detail, str, where)
        self.assertTrue(detail.strip(), where)
        self.assertRegex(detail, _HANGUL, f"오류 문구가 한국어가 아닙니다. {where}")
        lowered = detail.lower()
        for marker in _LEAK_MARKERS:
            self.assertNotIn(marker, lowered, f"오류 문구에 내부 정보나 기본 영문 문구가 있습니다. {where}")
        for path in (self.data_dir, REPO_ROOT, SESSION_TMP):
            self.assertNotIn(str(path).lower(), lowered, f"오류 문구에 경로가 있습니다. {where}")

    def assert_no_store(self, response, hint=""):
        self.assertEqual(cache_directives(response), {"no-store"}, f"{hint} Cache-Control")

    def assert_image_cache(self, response, hint=""):
        self.assertEqual(cache_directives(response), IMAGE_CACHE, f"{hint} Cache-Control")

    def assert_security_headers(self, response, hint=""):
        headers = response.headers
        self.assertEqual(headers.get("x-content-type-options", "").lower(), "nosniff", hint)
        self.assertEqual(headers.get("referrer-policy", "").lower(), "same-origin", hint)
        self.assertEqual(
            csp_directives(headers.get("content-security-policy", "")), csp_directives(CSP), hint
        )

    def assert_session_cookie(self, response, secure=False):
        """계약의 쿠키 속성을 확인하고 토큰 값을 돌려준다."""
        cookie = session_cookie(response)
        self.assertIsNotNone(cookie, "응답에 moa_session 쿠키가 없습니다.")
        self.assertTrue(cookie.value, "moa_session 값이 비어 있습니다.")
        self.assertTrue(cookie["httponly"], "HttpOnly가 없습니다.")
        self.assertEqual(cookie["samesite"].lower(), "strict")
        self.assertEqual(cookie["path"], "/")
        self.assertEqual(cookie["domain"], "", "같은 출처 쿠키에 Domain 속성이 있습니다.")
        self.assertEqual(bool(cookie["secure"]), secure, "Secure 속성")
        if cookie["max-age"] != "":
            self.assertEqual(int(cookie["max-age"]), SESSION_SECONDS)
        else:
            self.assertTrue(cookie["expires"], "만료가 없는 세션 쿠키입니다(계약은 14일).")
            remaining = parsedate_to_datetime(cookie["expires"]) - datetime.now(timezone.utc)
            self.assertAlmostEqual(remaining.total_seconds(), SESSION_SECONDS, delta=300)
        return cookie.value

    def assert_session_cookie_cleared(self, response):
        cookie = session_cookie(response)
        self.assertIsNotNone(cookie, "쿠키를 지우는 Set-Cookie가 없습니다.")
        expired = cookie.value == ""
        if cookie["max-age"] != "" and int(cookie["max-age"]) <= 0:
            expired = True
        if cookie["expires"] and parsedate_to_datetime(cookie["expires"]) <= datetime.now(timezone.utc):
            expired = True
        self.assertTrue(expired, f"쿠키가 지워지지 않습니다: {cookie.OutputString()}")
        self.assertEqual(cookie["path"], "/", "Path가 다르면 브라우저가 쿠키를 지우지 않습니다.")

    def assert_asset_shape(self, asset):
        self.assertIsInstance(asset, dict)
        expected_keys = ASSET_KEYS if has_feature("analysis") else ASSET_KEYS - {"analysis"}
        if has_feature("devices"):
            expected_keys = expected_keys | {"origin"}   # 계약 "기기 연결 › 올린 곳 기록": 읽기 전용 origin
        self.assertEqual(set(asset), expected_keys)
        if "origin" in expected_keys and asset["origin"] is not None:
            self.assertEqual(set(asset["origin"]), {"device", "app", "captured_at", "path"})
        try:
            uuid.UUID(asset["id"])
        except (ValueError, TypeError, AttributeError):
            self.fail(f"id가 UUID가 아닙니다: {asset['id']!r}")
        for key in ("filename", "title", "note", "text", "upload_date", "uploaded_at"):
            self.assertIsInstance(asset[key], str, key)
        for key in ("dates", "instruments", "tags"):
            self.assertIsInstance(asset[key], list, key)
            for value in asset[key]:
                self.assertIsInstance(value, str, key)
        for key in ("width", "height", "size"):
            self.assertIs(type(asset[key]), int, key)
            self.assertGreater(asset[key], 0, key)
        self.assertIn(asset["kind"], KINDS)
        self.assertIn(asset["side"], SIDES)
        self.assertIn(asset["status"], STATUSES)
        self.assertEqual(asset["dates"], sorted(set(asset["dates"])), "dates는 중복 없이 오름차순")
        self.assertRegex(asset["upload_date"], r"^\d{4}-\d{2}-\d{2}$")
        parse_uploaded_at(asset["uploaded_at"])
        self.assertEqual(asset["thumbnail_url"], f"/api/assets/{asset['id']}/thumbnail")
        self.assertEqual(asset["original_url"], f"/api/assets/{asset['id']}/original")
        if "analysis" in expected_keys:
            self.assert_analysis_shape(asset["analysis"])

    def assert_updated_trade_shape(self, change):
        """계약 81485a2: {trade_id, changes: {필드: {from, to}}}. 바뀐 필드만, from과 to는 다르다."""
        self.assertIsInstance(change, dict)
        self.assertEqual(set(change), {"trade_id", "changes"}, f"updated_trades 항목 모양: {change}")
        uuid.UUID(change["trade_id"])
        self.assertIsInstance(change["changes"], dict)
        self.assertTrue(change["changes"], "바뀐 필드가 없는 항목")
        for name, pair in change["changes"].items():
            self.assertIn(name, UPDATED_TRADE_FIELDS, f"바뀔 수 없는 필드: {name}")
            self.assertEqual(set(pair), {"from", "to"}, f"{name}: {pair}")
            self.assertNotEqual(pair["from"], pair["to"], name)
            for value in pair.values():
                self.assertTrue(value is None or type(value) is int, f"{name}: {pair}")

    def assert_analysis_shape(self, analysis):
        self.assertIsInstance(analysis, dict)
        self.assertEqual(set(analysis), ANALYSIS_KEYS)
        self.assertIn(analysis["state"], ANALYSIS_STATES)
        applied = analysis["applied"]
        self.assertIsInstance(applied, list, "applied는 항상 배열")
        self.assertEqual(len(applied), len(set(applied)), "applied에 중복")
        self.assertLessEqual(set(applied), set(AUTO_FIELDS) | {TRADE_SUGGESTION_KEY})
        if analysis["engine"] is not None:
            self.assertIsInstance(analysis["engine"], str)
        if analysis["analyzed_at"] is not None:
            parse_uploaded_at(analysis["analyzed_at"])
        if analysis["error"] is not None:
            self.assertIsInstance(analysis["error"], str)
            self.assertRegex(analysis["error"], _HANGUL, "error는 한국어 문장")
            for path in (self.data_dir, REPO_ROOT, SESSION_TMP):
                self.assertNotIn(str(path).lower(), analysis["error"].lower(), "error에 내부 경로")
        suggested = analysis["suggested"]
        if suggested is not None:
            self.assertIsInstance(suggested, dict)
            extra = {TRADE_SUGGESTION_KEY, "skipped_rows", "matched_rows", "updated_trades", "passes"}
            self.assertEqual(set(suggested) - extra, SUGGESTED_KEYS, "제안값에 계약에 없는 항목(수량·금액 등)")
            if TRADE_SUGGESTION_KEY in suggested:
                self.assertIsInstance(suggested[TRADE_SUGGESTION_KEY], list, "suggested.trades는 배열")
            if has_feature("same_trade"):
                # 계약 "같은 거래를 두 번 세지 않기": 이미 있는 거래와 같아서 새로 만들지 않은 행 수(정수)
                self.assertIn("matched_rows", suggested)
                self.assertIs(type(suggested["matched_rows"]), int)
                self.assertGreaterEqual(suggested["matched_rows"], 0)
                self.assertIn("updated_trades", suggested)
                self.assertIsInstance(suggested["updated_trades"], list)
                if has_feature("same_trade_rules"):
                    for change in suggested["updated_trades"]:
                        self.assert_updated_trade_shape(change)
            else:
                self.assertNotIn("matched_rows", suggested)
                self.assertNotIn("updated_trades", suggested)
            if has_feature("skipped_rows"):
                # 계약 68037aa: 만들지 못한 행 수, 정수, 없으면 0
                self.assertIn("skipped_rows", suggested)
                self.assertIs(type(suggested["skipped_rows"]), int)
                self.assertGreaterEqual(suggested["skipped_rows"], 0)
            else:
                self.assertNotIn("skipped_rows", suggested)
            if has_feature("ocr_passes"):
                # 계약 F28: 실제로 읽은 횟수, 1 이상의 정수
                self.assertIs(type(suggested["passes"]), int)
                self.assertGreaterEqual(suggested["passes"], 1)
            else:
                self.assertNotIn("passes", suggested)
            self.assertIn(suggested["kind"], KINDS)
            self.assertIn(suggested["side"], SIDES)
            self.assertEqual(suggested["dates"], sorted(set(suggested["dates"])))
            self.assertIsInstance(suggested["instruments"], list)
            self.assertIsInstance(suggested["text"], str)
            self.assertLessEqual(len(suggested["text"]), 20000)
            for candidate in suggested["date_candidates"]:
                self.assertEqual(set(candidate), {"text", "date"})
                self.assertRegex(candidate["date"], r"^\d{4}-\d{2}-\d{2}$")
