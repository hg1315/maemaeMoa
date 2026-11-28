"""자동 인식(로컬 OCR) 계약 테스트. 기준: docs/api-contract.md "자동 인식 (로컬 OCR)".

대부분은 create_app(data_dir, ocr=가짜, sync_analysis=True)로 돌린다. 가짜 OCR이 돌려주는 글자에는
실제 금액·계좌를 쓰지 않는다. 실제 Tesseract 테스트는 엔진과 한국어 데이터가 있을 때만 돈다.
"""

import json
import os
import shutil
import subprocess
import sys
import threading
import time
import uuid
from datetime import date, datetime, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from PIL import Image, ImageDraw, ImageFont  # noqa: E402

from moa_testkit import (  # noqa: E402
    OK,
    REPO_ROOT,
    SEOUL,
    MoaTestCase,
    encode_image,
    png_bytes,
    skip_unless_features,
    unique_png,
)

POLL_SECONDS = 30
# 계약: unrecognized(skipped·failed 사진 수)가 더해졌다(B8 한 번에 인식 실행)
STATUS_KEYS = {"enabled", "engine", "pending", "reason", "unrecognized"}
TRADE_TEXT = "체결 내역\n2024.03.05 매수\n삼성전자"


class FakeOcr:
    """create_app(ocr=...)에 넣는 가짜 엔진. text를 돌려주거나 error를 던진다. gate가 있으면 열릴 때까지 기다린다."""

    def __init__(self):
        self.text = ""
        # 그림 크기(가로, 세로) → 글자. 한 요청에 여러 장을 올릴 때 장마다 다른 화면을 돌려주려고 쓴다.
        self.by_size = {}
        self.error = None
        self.gate = None
        self.calls = []
        self.existed = []
        self.active = 0
        self.max_active = 0
        self._lock = threading.Lock()

    def __call__(self, image_path):
        path = Path(image_path)
        with self._lock:
            self.calls.append(path)
            self.existed.append(path.is_file())
            self.active += 1
            self.max_active = max(self.max_active, self.active)
        try:
            if self.gate is not None:
                self.gate.wait(timeout=60)
            if self.error is not None:
                raise self.error
            if self.by_size:
                with Image.open(path) as image:
                    if image.size in self.by_size:
                        return self.by_size[image.size]
            return self.text
        finally:
            with self._lock:
                self.active -= 1


def seoul_today():
    return datetime.now(SEOUL).date()


def dotted(day):
    return f"{day.year:04d}.{day.month:02d}.{day.day:02d}"


def nearest_past(month, day, today):
    """연도 없는 날짜의 계약상 해석: 업로드일 이전(같은 날 포함)의 가장 가까운 해."""
    candidate = date(today.year, month, day)
    return candidate if candidate <= today else date(today.year - 1, month, day)


def not_feb29(day):
    return day + timedelta(days=1) if (day.month, day.day) == (2, 29) else day


class AnalysisCase(MoaTestCase):
    ENV = {"MOA_OCR": "auto"}
    REQUIRES = ("analysis",)
    SYNC = True

    def setUp(self):
        self.ocr = FakeOcr()
        super().setUp()

    def app_options(self):
        return {"ocr": self.ocr, "sync_analysis": self.SYNC}

    def analyzed(self, text, data=None, filename="capture.png", metadata=None):
        """가짜 OCR이 text를 돌려주게 하고 새 사진을 올린 뒤 GET으로 다시 읽은 Asset."""
        self.ocr.text = text
        uploaded = self.upload_one(data, filename, metadata=metadata)
        asset = self.get_asset(uploaded["id"])
        self.assert_asset_shape(asset)
        self.assertEqual(asset["analysis"]["state"], "done", asset["analysis"])
        return asset

    def suggested(self, text, **kwargs):
        return self.analyzed(text, **kwargs)["analysis"]["suggested"]

    def seed_names(self, *names):
        """종목 사전에 'DB에 이미 있는 종목명'을 넣기 위해 다른 사진에 종목을 연결해 둔다."""
        self.ocr.text = ""
        seed = self.upload_one(filename="seed.png")
        return self.patch_ok(seed["id"], {"instruments": list(names)})

    def wait_until(self, predicate, what):
        deadline = time.monotonic() + POLL_SECONDS
        while time.monotonic() < deadline:
            value = predicate()
            if value:
                return value
            time.sleep(0.1)
        self.fail(f"{POLL_SECONDS}초 안에 {what}")


# ---------------------------------------------------------------------------
# 상태와 자동 반영 규칙
# ---------------------------------------------------------------------------


class StateTests(AnalysisCase):
    def test_done_state_has_contract_shape(self):
        asset = self.analyzed(TRADE_TEXT)
        analysis = asset["analysis"]
        self.assertIsNotNone(analysis["analyzed_at"], "done이면 analyzed_at이 있다")
        self.assertIsNone(analysis["error"])
        self.assertIsNotNone(analysis["suggested"])
        self.assertEqual(len(self.ocr.calls), 1, "사진 한 장에 인식 한 번")
        self.assertTrue(self.ocr.existed[0], "엔진에 넘긴 이미지 경로에 파일이 없었습니다.")
        self.assertEqual(self.search()["items"][0]["analysis"], analysis, "목록과 상세의 analysis가 다릅니다.")

    def test_status_endpoint_when_enabled(self):
        response = self.client.get("/api/analysis/status")
        self.assertEqual(response.status_code, 200, response.text[:300])
        self.assert_no_store(response)
        body = response.json()
        self.assertEqual(set(body), STATUS_KEYS)
        self.assertIs(body["enabled"], True)
        self.assertIsNone(body["reason"])
        self.assertIs(type(body["pending"]), int)
        self.analyzed(TRADE_TEXT)
        self.assertEqual(self.get_json("/api/analysis/status")["pending"], 0)
        self.forget_cookies()
        self.assert_error(self.client.get("/api/analysis/status"), 401)

    def test_failure_keeps_original_and_metadata(self):
        data = png_bytes((320, 200), (10, 90, 160))
        metadata = {"title": "직접 쓴 제목", "dates": ["2023-01-02"], "instruments": ["검증용종목"], "tags": ["직접"]}
        self.ocr.error = RuntimeError(r"C:\secret\tesseract.exe crashed: Traceback")
        uploaded = self.upload_ok([("capture.png", data)], metadata=metadata)["items"][0]
        asset = self.get_asset(uploaded["id"])
        self.assert_asset_shape(asset)
        analysis = asset["analysis"]
        self.assertEqual(analysis["state"], "failed")
        self.assertEqual(analysis["applied"], [])
        self.assertIsInstance(analysis["error"], str)
        for leak in ("secret", "tesseract.exe", "traceback", "crashed"):
            self.assertNotIn(leak, analysis["error"].lower(), "실패 이유에 엔진의 내부 메시지가 그대로 나옵니다.")
        self.assertEqual(
            {key: asset[key] for key in ("title", "dates", "instruments", "tags", "kind", "side", "status", "text")},
            {**metadata, "kind": "other", "side": "none", "status": "needs_review", "text": ""},
        )
        self.assertEqual(self.client.get(asset["original_url"]).content, data)
        self.assertEqual(self.client.get(asset["thumbnail_url"]).status_code, 200)

    def test_failed_reanalysis_keeps_earlier_values(self):
        first = self.analyzed(TRADE_TEXT)
        self.ocr.error = RuntimeError("engine failure")
        response = self.client.post(f"/api/assets/{first['id']}/analyze")
        self.assertEqual(response.status_code, 200, response.text[:300])
        after = self.get_asset(first["id"])
        self.assertEqual(after["analysis"]["state"], "failed")
        for key in ("title", "dates", "instruments", "tags", "kind", "side", "status", "note", "text"):
            self.assertEqual(after[key], first[key], f"실패한 재인식이 {key}를 바꿨습니다.")

    def test_auto_fill_leaves_status_needs_review(self):
        asset = self.analyzed(TRADE_TEXT)
        self.assertTrue(asset["analysis"]["applied"], "아무것도 자동 반영되지 않아 확인할 수 없습니다.")
        self.assertEqual(asset["status"], "needs_review")
        self.assertEqual(self.search(status="needs_review")["total"], 1)
        confirmed = self.analyzed(TRADE_TEXT.replace("2024.03.05", "2024.03.06"), metadata={"status": "confirmed"})
        self.assertEqual(confirmed["status"], "confirmed", "자동 반영이 사용자가 정한 상태를 바꿨습니다.")


class OcrOffTests(MoaTestCase):
    """MOA_OCR=off(테스트 도구 기본)이고 ocr을 넣지 않은 앱."""

    REQUIRES = ("analysis",)

    def test_new_assets_are_skipped(self):
        asset = self.upload_one()
        self.assert_asset_shape(asset)
        self.assertEqual(asset["analysis"]["state"], "skipped")
        self.assertEqual(asset["analysis"]["applied"], [])
        self.assertIsNone(asset["analysis"]["suggested"])
        self.assertIsNone(asset["analysis"]["engine"])
        self.assertEqual((asset["dates"], asset["instruments"], asset["kind"], asset["side"], asset["text"]),
                         ([], [], "other", "none", ""))

    def test_status_endpoint_explains_why(self):
        body = self.get_json("/api/analysis/status")
        self.assertEqual(set(body), STATUS_KEYS)
        self.assertIs(body["enabled"], False)
        self.assertIsNone(body["engine"])
        self.assertEqual(body["pending"], 0)
        self.assertIsInstance(body["reason"], str)
        self.assertRegex(body["reason"], r"[가-힣]", "이유는 한국어")

    def test_reanalyze_is_409_and_changes_nothing(self):
        asset = self.upload_one()
        response = self.client.post(f"/api/assets/{asset['id']}/analyze")
        self.assert_error(response, 409)
        self.assertEqual(self.get_asset(asset["id"]), asset)

    def test_analysis_filter_with_skipped(self):
        asset = self.upload_one()
        self.assert_found([asset], analysis="skipped")
        for state in ("done", "failed", "pending"):
            self.assert_found([], analysis=state)


class ApplyRuleTests(AnalysisCase):
    def test_empty_upload_gets_every_suggestion(self):
        asset = self.analyzed(TRADE_TEXT)
        suggested = asset["analysis"]["suggested"]
        self.assertCountEqual(asset["analysis"]["applied"], ["dates", "instruments", "kind", "side", "text"])
        self.assertEqual(asset["dates"], suggested["dates"])
        self.assertEqual(asset["dates"], ["2024-03-05"])
        self.assertEqual(asset["instruments"], ["삼성전자"])
        self.assertEqual((asset["kind"], asset["side"]), ("trade", "buy"))
        self.assertEqual(asset["text"], suggested["text"])
        # 자동으로 넣은 값도 달력·종목·검색에 나온다
        self.assert_found([asset], date="2024-03-05", instrument="삼성전자", kind="trade", side="buy")

    def test_only_unset_fields_are_filled(self):
        metadata = {"dates": ["2023-01-02"], "instruments": ["검증용종목"], "text": "직접 쓴 본문"}
        asset = self.analyzed(TRADE_TEXT, metadata=metadata)
        self.assertEqual(asset["dates"], ["2023-01-02"])
        self.assertEqual(asset["instruments"], ["검증용종목"])
        self.assertEqual(asset["text"], "직접 쓴 본문")
        self.assertCountEqual(asset["analysis"]["applied"], ["kind", "side"])
        self.assertEqual((asset["kind"], asset["side"]), ("trade", "buy"))
        # 반영하지 않은 필드도 제안값으로는 남는다
        suggested = asset["analysis"]["suggested"]
        self.assertEqual((suggested["dates"], suggested["instruments"]), (["2024-03-05"], ["삼성전자"]))

    def test_user_kind_and_side_are_kept(self):
        asset = self.analyzed(TRADE_TEXT, metadata={"kind": "memo", "side": "sell"})
        self.assertEqual((asset["kind"], asset["side"]), ("memo", "sell"))
        self.assertNotIn("kind", asset["analysis"]["applied"])
        self.assertNotIn("side", asset["analysis"]["applied"])

    def test_patch_removes_field_from_applied(self):
        asset = self.analyzed(TRADE_TEXT)
        patched = self.patch_ok(asset["id"], {"dates": ["2022-02-02"]})
        self.assertNotIn("dates", patched["analysis"]["applied"])
        self.assertCountEqual(patched["analysis"]["applied"], ["instruments", "kind", "side", "text"])
        patched = self.patch_ok(asset["id"], {"kind": "memo", "instruments": ["기아"]})
        self.assertCountEqual(patched["analysis"]["applied"], ["side", "text"])
        self.assertEqual(self.get_asset(asset["id"])["analysis"]["applied"], patched["analysis"]["applied"])

    def test_reanalysis_keeps_user_values_and_replaces_auto_values(self):
        asset = self.analyzed(TRADE_TEXT)
        self.patch_ok(asset["id"], {"dates": ["2022-02-02"]})
        self.ocr.text = "실현손익\n2024.04.06\n기아"
        response = self.client.post(f"/api/assets/{asset['id']}/analyze")
        self.assertEqual(response.status_code, 200, response.text[:300])
        self.assert_asset_shape(response.json())
        self.assertIn(response.json()["analysis"]["state"], ("pending", "running", "done"))  # A32
        after = self.get_asset(asset["id"])
        self.assertEqual(after["analysis"]["state"], "done")
        self.assertEqual(len(self.ocr.calls), 2)
        self.assertEqual(after["dates"], ["2022-02-02"], "사용자가 고친 날짜를 재인식이 덮어썼습니다.")
        self.assertNotIn("dates", after["analysis"]["applied"])
        self.assertEqual(after["instruments"], ["기아"], "자동으로 넣었던 종목이 새 결과로 바뀌지 않았습니다.")
        self.assertEqual(after["kind"], "profit")
        self.assertEqual(after["text"], "실현손익\n2024.04.06\n기아")
        self.assertTrue({"instruments", "kind", "text"} <= set(after["analysis"]["applied"]))
        self.assertEqual(after["status"], "needs_review")

    def test_reanalyze_errors(self):
        asset = self.analyzed(TRADE_TEXT)
        self.assert_error(self.client.post(f"/api/assets/{uuid.uuid4()}/analyze"), 404)
        self.assert_error(
            self.client.post(f"/api/assets/{asset['id']}/analyze", headers={"Origin": "http://evil.example"}), 403
        )
        self.forget_cookies()
        self.assert_error(self.client.post(f"/api/assets/{asset['id']}/analyze"), 401)
        self.assertEqual(len(self.ocr.calls), 1)

    def test_duplicate_upload_is_not_reanalyzed(self):
        data = unique_png()
        asset = self.analyzed(TRADE_TEXT, data=data)
        self.ocr.text = "실현손익\n기아"
        body = self.upload_ok([("again.png", data)])
        self.assertEqual([item["id"] for item in body["duplicates"]], [asset["id"]])
        self.assertEqual(self.get_asset(asset["id"]), asset)
        self.assertEqual(len(self.ocr.calls), 1)

    def test_analysis_filter(self):
        done = self.analyzed(TRADE_TEXT)
        self.ocr.error = RuntimeError("engine failure")
        failed = self.get_asset(self.upload_one()["id"])
        self.assertEqual(failed["analysis"]["state"], "failed")
        self.assert_found([done], analysis="done")
        self.assert_found([failed], analysis="failed")
        self.assert_found([], analysis="pending")
        self.assert_found([], analysis="skipped")
        self.assert_found([done], analysis="done", kind="trade")
        self.assert_found([done, failed], analysis="")
        for bad in ("running", "DONE", "ok"):
            self.assert_error(self.client.get("/api/assets", params={"analysis": bad}), 422, bad)

    def test_empty_recognition_changes_nothing(self):
        asset = self.analyzed("")
        self.assertEqual(asset["analysis"]["applied"], [])
        self.assertEqual((asset["dates"], asset["instruments"], asset["kind"], asset["side"], asset["text"]),
                         ([], [], "other", "none", ""))


# ---------------------------------------------------------------------------
# 제안 규칙
# ---------------------------------------------------------------------------


class DateRuleTests(AnalysisCase):
    def test_dates_with_a_year_in_every_format(self):
        text = "\n".join([
            "2021.03.04", "2021-03-05", "2021/03/06", "2021년 3월 7일", "21.03.08", "21/03/09", "21-03-10",
        ])
        asset = self.analyzed(text)
        expected = [f"2021-03-{day:02d}" for day in range(4, 11)]
        self.assertEqual(asset["analysis"]["suggested"]["dates"], expected)
        self.assertEqual(asset["dates"], expected)
        self.assertIn("dates", asset["analysis"]["applied"])

    def test_out_of_range_and_impossible_dates_are_dropped(self):
        today = seoul_today()
        tomorrow = today + timedelta(days=1)
        text = "\n".join([
            "1999.12.31", "2000.01.02", "2023.02.29", "2023.13.01", "2023.04.31",
            "2099.01.01", dotted(tomorrow), dotted(today),
        ])
        dates = self.suggested(text)["dates"]
        self.assertEqual(dates, ["2000-01-02", today.isoformat()])

    def test_duplicates_are_merged_and_sorted(self):
        dates = self.suggested("2022.05.06\n2021.01.02\n22.05.06\n2022년 5월 6일")["dates"]
        self.assertEqual(dates, ["2021-01-02", "2022-05-06"])

    def test_dates_without_a_year_become_candidates_only(self):
        today = seoul_today()
        first = not_feb29(today - timedelta(days=10))
        second = not_feb29(today - timedelta(days=40))
        third = not_feb29(today + timedelta(days=10))
        text = "\n".join([
            f"{first.month}/{first.day} 매수",
            f"{second.month:02d}.{second.day:02d}",
            f"{third.month}월 {third.day}일",
        ])
        asset = self.analyzed(text)
        suggested = asset["analysis"]["suggested"]
        expected = {nearest_past(day.month, day.day, today).isoformat() for day in (first, second, third)}
        self.assertEqual({candidate["date"] for candidate in suggested["date_candidates"]}, expected)
        for candidate in suggested["date_candidates"]:
            self.assertIsInstance(candidate["text"], str)
            self.assertTrue(candidate["text"].strip())
        self.assertEqual(suggested["dates"], [])
        self.assertEqual(asset["dates"], [], "연도 없는 날짜가 자동으로 들어갔습니다.")
        self.assertNotIn("dates", asset["analysis"]["applied"])

    def test_candidates_already_in_dates_are_removed(self):
        today = seoul_today()
        day = not_feb29(today - timedelta(days=3))
        text = f"{dotted(day)}\n{day.month}/{day.day}"
        suggested = self.suggested(text)
        self.assertEqual(suggested["dates"], [day.isoformat()])
        self.assertEqual(suggested["date_candidates"], [])


class InstrumentRuleTests(AnalysisCase):
    def names(self, text):
        return self.suggested(text)["instruments"]

    def test_names_from_the_listing_dictionary(self):
        asset = self.analyzed("삼성전자\n기아")
        self.assertCountEqual(asset["analysis"]["suggested"]["instruments"], ["삼성전자", "기아"])
        self.assertCountEqual(asset["instruments"], ["삼성전자", "기아"])

    def test_spaces_are_ignored_and_dictionary_spelling_is_used(self):
        self.assertEqual(self.names("삼성 전자 매수"), ["삼성전자"])
        self.assertEqual(self.names("KODEX200"), ["KODEX 200"])

    def test_longest_name_wins(self):
        self.seed_names("검증용종목", "검증용종목우선")
        self.assertEqual(self.names("검증용종목우선 매수"), ["검증용종목우선"])
        self.assertEqual(self.names("검증용종목 매수"), ["검증용종목"])

    def test_two_letter_names_need_a_boundary(self):
        self.seed_names("냥냥")
        for text, expected in (
            ("냥냥 매수", ["냥냥"]),
            ("(냥냥)", ["냥냥"]),
            ("냥냥이", []),
            ("아냥냥", []),
            ("냥냥2", []),
        ):
            with self.subTest(text):
                self.assertEqual(self.names(text), expected)

    def test_names_outside_the_dictionary_are_not_invented(self):
        asset = self.analyzed("가상의없는회사 매수\n체결")
        self.assertEqual(asset["analysis"]["suggested"]["instruments"], [])
        self.assertEqual(asset["instruments"], [])
        self.assertNotIn("instruments", asset["analysis"]["applied"])
        names = [item["name"] for item in self.get_json("/api/instruments")["items"]]
        self.assertNotIn("가상의없는회사", names)

    def test_spelling_already_in_the_database_wins(self):
        self.seed_names("naver", "KODEX200")
        asset = self.analyzed("NAVER 매수")
        self.assertEqual(asset["analysis"]["suggested"]["instruments"], ["naver"])
        self.assertEqual(asset["instruments"], ["naver"])
        # 공백만 다른 표기도 DB의 표기를 쓴다(계약 5f50bb0)
        asset = self.analyzed("KODEX 200 매수")
        self.assertEqual(asset["analysis"]["suggested"]["instruments"], ["KODEX200"])
        self.assertEqual(asset["instruments"], ["KODEX200"])


class KindSideRuleTests(AnalysisCase):
    CASES = [
        ("실현손익 화면", "실현손익\n2021.03.04", "profit", "none"),
        ("매매손익 화면", "매매손익 합계", "profit", "none"),
        ("잔고 화면", "잔고\n평가금액", "holdings", "none"),
        ("보유 화면", "보유 종목", "holdings", "none"),
        # "보유\n매수"처럼 보유 낱말과 매수 낱말이 함께 있을 때의 우선순위는 계약에 없다(R5 C-3). 검사하지 않는다.
        ("체결 매수", "체결 내역\n매수", "trade", "buy"),
        ("거래내역 매도", "거래내역\n매도", "trade", "sell"),
        ("매수·매도가 함께", "체결\n매수\n매도", "trade", "both"),  # 계약 5f50bb0
        ("구분 없는 체결", "체결 내역", "trade", "none"),
        ("판정할 수 없음", "안녕하세요 메모", "other", "none"),
    ]

    def test_kind_and_side_rules(self):
        for label, text, kind, side in self.CASES:
            with self.subTest(label):
                asset = self.analyzed(text)
                suggested = asset["analysis"]["suggested"]
                applied = asset["analysis"]["applied"]
                self.assertEqual((suggested["kind"], suggested["side"]), (kind, side))
                self.assertEqual((asset["kind"], asset["side"]), (kind, side))
                self.assertEqual("kind" in applied, kind != "other", "판정할 수 없을 때는 반영하지 않는다")
                self.assertEqual("side" in applied, side != "none")


class TextRuleTests(AnalysisCase):
    def test_lines_are_trimmed_and_blank_lines_removed(self):
        asset = self.analyzed("   첫 줄   \n\n   \n\t둘째 줄\t\n\n")
        self.assertEqual(asset["analysis"]["suggested"]["text"], "첫 줄\n둘째 줄")
        self.assertEqual(asset["text"], "첫 줄\n둘째 줄")
        self.assertIn("text", asset["analysis"]["applied"])

    def test_long_text_is_cut_at_20000_not_rejected(self):
        line = "가나다라마바사아자차카타파하"
        text = "\n".join([line] * 2000)
        asset = self.analyzed(text)
        self.assertEqual(len(asset["text"]), 20000)
        self.assertTrue(text.startswith(asset["text"]))
        self.assertEqual(asset["analysis"]["suggested"]["text"], asset["text"])


# ---------------------------------------------------------------------------
# 백그라운드 작업자와 재시작
# ---------------------------------------------------------------------------


class BackgroundWorkerTests(AnalysisCase):
    SYNC = False

    def setUp(self):
        super().setUp()
        self.ocr.gate = threading.Event()
        self.addCleanup(self.ocr.gate.set)  # 서버를 닫기 전에 막힌 작업자를 풀어 준다

    def test_upload_returns_pending_and_one_worker_processes(self):
        self.ocr.text = TRADE_TEXT
        body = self.upload_ok([(f"c{index}.png", unique_png()) for index in range(3)])
        # A65: 업로드는 인식을 기다리지 않는다. 응답을 만드는 사이 작업자가 첫 장을 집으면 running일 수 있다.
        states = [item["analysis"]["state"] for item in body["items"]]
        self.assertLessEqual(set(states), {"pending", "running"}, "업로드 응답이 인식을 기다렸습니다.")
        self.assertLessEqual(states.count("running"), 1, "작업자는 1개")
        self.wait_until(lambda: len(self.ocr.calls) >= 1, "작업자가 인식을 시작하지 않았습니다.")
        time.sleep(0.5)
        self.assertEqual(len(self.ocr.calls), 1, "작업자 1개가 한 장씩 처리해야 합니다.")
        self.assertEqual(self.get_json("/api/analysis/status")["pending"], 3, "pending은 pending+running")
        self.assertEqual(self.search(analysis="pending")["total"], 3, "analysis=pending은 running 포함")
        states = {item["analysis"]["state"] for item in self.search()["items"]}
        self.assertLessEqual(states, {"pending", "running"})
        self.ocr.gate.set()
        self.wait_until(lambda: self.get_json("/api/analysis/status")["pending"] == 0, "인식이 끝나지 않았습니다.")
        self.assertEqual(self.search(analysis="done")["total"], 3)
        self.assertEqual(self.ocr.max_active, 1)


_CRASH_DURING_ANALYSIS = """
import io, json, os
from PIL import Image
from fastapi.testclient import TestClient
from app.main import create_app
import threading
hold = threading.Event()
def ocr(path):
    hold.wait()
    return ""
buffer = io.BytesIO()
Image.new("RGB", (40, 30), (11, 22, 33)).save(buffer, "PNG")
client = TestClient(create_app(data_dir=DATA_DIR, ocr=ocr))
client.__enter__()
client.post("/api/auth/setup", json={"username": "crash-owner", "password": "crash-passphrase"})
response = client.post("/api/assets", files=[("files", ("capture.png", buffer.getvalue(), "image/png"))])
item = response.json()["items"][0]
print(json.dumps({"status": response.status_code, "id": item["id"], "state": item["analysis"]["state"]}), flush=True)
os._exit(0)
"""


class RestartTests(AnalysisCase):
    SYNC = False

    def test_pending_assets_are_processed_after_a_crash(self):
        data_dir = self.new_data_dir()
        env = {key: value for key, value in os.environ.items() if not key.startswith("MOA_")}
        env.update({"MOA_OCR": "auto", "MOA_DATA_DIR": str(data_dir), "PYTHONIOENCODING": "utf-8"})
        completed = subprocess.run(
            [sys.executable, "-W", "ignore", "-c", _CRASH_DURING_ANALYSIS.replace("DATA_DIR", repr(str(data_dir)))],
            cwd=REPO_ROOT, env=env, capture_output=True, text=True, encoding="utf-8", timeout=120,
        )
        self.assertEqual(completed.returncode, 0, completed.stderr[-2000:])
        before = json.loads(completed.stdout.strip().splitlines()[-1])
        self.assertEqual(before["status"], OK)
        self.assertIn(before["state"], ("pending", "running"))

        self.ocr.text = TRADE_TEXT
        server = self.start_server(data_dir, **self.app_options())
        client = server.client
        self.assertEqual(self.login("crash-owner", "crash-passphrase", client=client).status_code, OK)
        asset = self.wait_until(
            lambda: (lambda a: a if a["analysis"]["state"] == "done" else None)(
                self.get_asset(before["id"], client=client)
            ),
            "재시작 후 멈춰 있던 사진을 다시 처리하지 않았습니다.",
        )
        self.assertEqual(asset["dates"], ["2024-03-05"])
        self.assertEqual(self.get_json("/api/analysis/status", client=client)["pending"], 0)


# ---------------------------------------------------------------------------
# 실제 Tesseract (엔진과 한국어 데이터가 있을 때만)
# ---------------------------------------------------------------------------


def _find_korean_tessdata():
    candidates = []
    if os.environ.get("MOA_TEST_TESSDATA"):
        candidates.append(Path(os.environ["MOA_TEST_TESSDATA"]))
    candidates.append(REPO_ROOT / ".tools" / "tessdata")
    try:
        common = subprocess.run(
            ["git", "rev-parse", "--path-format=absolute", "--git-common-dir"],
            cwd=REPO_ROOT, capture_output=True, text=True, timeout=10,
        ).stdout.strip()
        if common:
            candidates.append(Path(common).parent / ".tools" / "tessdata")  # worktree면 메인 저장소
    except (OSError, subprocess.SubprocessError):
        pass
    for folder in candidates:
        if (folder / "kor.traineddata").is_file():
            return folder
    return None


def _find_tesseract():
    found = shutil.which("tesseract")
    if found:
        return found
    default = Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Tesseract-OCR" / "tesseract.exe"
    return str(default) if default.is_file() else None


def _korean_font(size):
    for path in (r"C:\Windows\Fonts\malgun.ttf", "/usr/share/fonts/truetype/nanum/NanumGothic.ttf"):
        if Path(path).is_file():
            return ImageFont.truetype(path, size)
    return None


class RealTesseractTests(MoaTestCase):
    REQUIRES = ("analysis",)

    def setUp(self):
        skip_unless_features(self, self.REQUIRES)
        tessdata = _find_korean_tessdata()
        if _find_tesseract() is None or tessdata is None:
            self.skipTest("Tesseract 실행 파일이나 한국어 인식 데이터가 없습니다.")
        self.font = _korean_font(56)
        if self.font is None:
            self.skipTest("한국어 글꼴이 없습니다.")
        self.ENV = {"MOA_OCR": "auto", "MOA_TESSDATA_DIR": str(tessdata)}
        super().setUp()

    def app_options(self):
        return {"sync_analysis": True}

    def test_korean_trade_screen_is_recognized(self):
        status = self.get_json("/api/analysis/status")
        if not status["enabled"]:
            self.skipTest(f"인식을 쓸 수 없습니다: {status['reason']}")
        image = Image.new("RGB", (1200, 420), "white")
        draw = ImageDraw.Draw(image)
        for row, line in enumerate(("체결 내역", "2024.03.05 매수", "삼성전자")):
            draw.text((60, 40 + row * 120), line, fill="black", font=self.font)
        started = time.monotonic()
        uploaded = self.upload_one(encode_image(image, "PNG"), "drawn.png")
        elapsed = time.monotonic() - started
        asset = self.get_asset(uploaded["id"])
        self.assert_asset_shape(asset)
        self.assertEqual(asset["analysis"]["state"], "done", asset["analysis"])
        self.assertIn("tesseract", (asset["analysis"]["engine"] or "").lower())
        self.assertIn("2024-03-05", asset["dates"])
        self.assertIn("삼성전자", asset["instruments"])
        self.assertEqual(asset["kind"], "trade")
        self.assertLess(elapsed, 60, "한 장 인식 제한 시간 60초")


if __name__ == "__main__":
    import unittest

    unittest.main()
