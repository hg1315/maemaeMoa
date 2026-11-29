"""F10 사진 기본 날짜 계약. 구현을 읽지 않고 작성, 실행은 총괄 별도 배정.

모든 사진은 Pillow 합성, 모든 앱은 moa_testkit의 임시 data_dir/TestClient다.
EXIF 태그 번호·epoch 변환은 공개 파일 형식이며 app 내부 함수를 참조하지 않는다.
"""
import json
import re
import sys
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from PIL import Image
from moa_testkit import MoaTestCase, SEOUL, TRADE_SCREEN_TEXT, data_files, jpeg_bytes, unique_png


ABSENT = object()
OCR_DATES = "메모\n2022.03.04\n2022.03.05"


def millis(iso):
    delta = datetime.fromisoformat(iso.replace("Z", "+00:00")) - datetime(1970, 1, 1, tzinfo=timezone.utc)
    return delta // timedelta(milliseconds=1)


def exif_photo(original=None, digitized=None, modified=None):
    exif = Image.Exif()
    if original is not None:
        exif.get_ifd(0x8769)[0x9003] = original
    if digitized is not None:
        exif.get_ifd(0x8769)[0x9004] = digitized
    if modified is not None:
        exif[0x0132] = modified
    return jpeg_bytes((72, 48), exif=exif)


class PhotoDatesCase(MoaTestCase):
    ENV = {"MOA_OCR": "auto"}
    SYNC = True

    def setUp(self):
        self.ocr_text = ""
        self.ocr_calls = 0
        self.ocr_gate = None
        self.ocr_started = threading.Event()
        super().setUp()

    def fake_ocr(self, _path):
        self.ocr_calls += 1
        self.ocr_started.set()
        if self.ocr_gate is not None:
            if not self.ocr_gate.wait(15):
                raise RuntimeError("합성 OCR 대기 시간 초과")
        return self.ocr_text

    def app_options(self):
        return {"ocr": self.fake_ocr, "sync_analysis": self.SYNC}

    def send_photos(self, files, *, metadata=ABSENT, file_metadata=ABSENT, raw_file_metadata=ABSENT,
                    origin=ABSENT, token=None):
        form = {}
        for key, value in (("metadata", metadata), ("file_metadata", file_metadata), ("origin", origin)):
            if value is not ABSENT:
                form[key] = json.dumps(value, ensure_ascii=False)
        if raw_file_metadata is not ABSENT:
            form["file_metadata"] = raw_file_metadata
        parts = [("files", (name, data, "application/octet-stream")) for name, data in files]
        cookies = dict(self.client.cookies)
        try:
            if token:
                self.client.cookies.clear()
            return self.client.post("/api/assets", data=form, files=parts,
                                    headers={"Authorization": f"Bearer {token}"} if token else None)
        finally:
            if token:
                for key, value in cookies.items():
                    self.client.cookies.set(key, value)

    def photo(self, data=None, **kwargs):
        response = self.send_photos([("synthetic.png", unique_png() if data is None else data)], **kwargs)
        self.assertEqual(response.status_code, 200, response.text[:300])
        self.assertEqual(len(response.json()["items"]), 1)
        return response.json()["items"][0]

    def token(self):
        response = self.client.post("/api/devices/pair", json={**self.credentials(), "name": "합성 시험 기기"})
        self.assertEqual(response.status_code, 200, response.text[:300])
        return response.json()["token"]

    def reanalyze(self, asset_id):
        response = self.client.post(f"/api/assets/{asset_id}/analyze")
        self.assertEqual(response.status_code, 200, response.text[:300])
        return self.get_asset(asset_id)

    def restart(self):
        self.server.close()
        self.server = self.start_server(self.data_dir, **self.app_options())
        self.client = self.server.client
        self.assertEqual(self.login().status_code, 200)

    def library_snapshot(self):
        paths = data_files(self.data_dir)
        return (self.search(limit=200), self.get_json("/api/stats"),
                {path: (self.data_dir / path).read_bytes() for path in paths})


class PhotoDatePriorityTests(PhotoDatesCase):
    def test_explicit_dates_override_exif_device_file_and_ocr(self):
        self.ocr_text = OCR_DATES
        asset = self.photo(exif_photo("2020:02:03 23:59:59"), metadata={"dates": ["1999-12-31"]},
                           origin={"captured_at": "2021-01-01T00:00:00+09:00"}, token=self.token(),
                           file_metadata=[{"last_modified": millis("2023-01-01T00:00:00Z")}])
        self.assertEqual(asset["dates"], ["1999-12-31"])
        self.assertEqual(asset["analysis"]["suggested"]["dates"], ["2022-03-04", "2022-03-05"])
        self.assertEqual(self.reanalyze(asset["id"])["dates"], ["1999-12-31"])

    def test_explicit_empty_dates_override_every_candidate_and_survive_restart(self):
        self.ocr_text = OCR_DATES
        asset = self.photo(exif_photo("2020:02:03 23:59:59"), metadata={"dates": []},
                           origin={"captured_at": "2021-01-01T00:00:00Z"}, token=self.token(),
                           file_metadata=[{"last_modified": millis("2023-01-01T00:00:00Z")}])
        self.assertEqual(asset["dates"], [])
        self.assertEqual(self.reanalyze(asset["id"])["dates"], [])
        self.restart()
        self.assertEqual(self.get_asset(asset["id"])["dates"], [])
        self.assertEqual(self.reanalyze(asset["id"])["dates"], [])

    def test_exif_tag_priority_and_offsetless_calendar_date(self):
        cases = [
            ({"original": "2001:12:31 23:59:59", "digitized": "2002:01:01 00:00:00", "modified": "2003:01:01 00:00:00"}, "2001-12-31"),
            ({"digitized": "2002:01:01 00:00:00", "modified": "2003:01:01 00:00:00"}, "2002-01-01"),
            ({"modified": "2003:01:01 00:00:00"}, "2003-01-01"),
        ]
        for tags, expected in cases:
            with self.subTest(tags):
                self.assertEqual(self.photo(exif_photo(**tags))["dates"], [expected])

    def test_exif_wins_over_device_file_and_ocr(self):
        self.ocr_text = OCR_DATES
        asset = self.photo(exif_photo("2001:12:31 23:59:59"), token=self.token(),
                           origin={"captured_at": "2021-01-01T00:00:00Z"},
                           file_metadata=[{"last_modified": millis("2023-01-01T00:00:00Z")}])
        self.assertEqual(asset["dates"], ["2001-12-31"])
        self.assertEqual(asset["analysis"]["suggested"]["dates"], ["2022-03-04", "2022-03-05"])

    def test_invalid_or_out_of_range_exif_falls_back_and_preserves_bytes(self):
        for value in ("broken", "2023:02:29 12:00:00", "2024:01:01 24:00:00", "2024:01:01 12:00:60",
                      "2024-01-01 12:00:00", "1899:12:31 12:00:00", "9999:12:31 12:00:00"):
            with self.subTest(value):
                data = exif_photo(value)
                asset = self.photo(data, file_metadata=[{"last_modified": millis("2020-05-06T00:00:00Z")}])
                self.assertEqual(asset["dates"], ["2020-05-06"])
                self.assertEqual(self.client.get(asset["original_url"]).content, data)

    def test_exif_1900_and_upload_day_are_valid(self):
        today = datetime.now(SEOUL).date()
        for value, expected in (("1900:01:01 00:00:00", "1900-01-01"),
                                (today.strftime("%Y:%m:%d") + " 00:00:00", today.isoformat())):
            with self.subTest(value):
                self.assertEqual(self.photo(exif_photo(value))["dates"], [expected])

    def test_damaged_exif_container_uses_file_time_without_changing_original(self):
        # JPEG은 디코딩 가능하게 유지하고 APP1의 EXIF 내용만 손상시킨 합성 파일이다.
        jpeg = jpeg_bytes()
        payload = b"Exif\x00\x00not-a-tiff-header"
        data = jpeg[:2] + b"\xff\xe1" + (len(payload) + 2).to_bytes(2, "big") + payload + jpeg[2:]
        asset = self.photo(data, file_metadata=[{"last_modified": millis("2001-01-01T00:00:00Z")}])
        self.assertEqual(asset["dates"], ["2001-01-01"])
        self.assertEqual(self.client.get(asset["original_url"]).content, data)

    def test_device_capture_uses_seoul_and_wins_over_file_and_ocr(self):
        self.ocr_text = OCR_DATES
        asset = self.photo(token=self.token(), origin={"captured_at": "2024-12-31T16:00:00Z"},
                           file_metadata=[{"last_modified": millis("2023-01-01T00:00:00Z")}])
        self.assertEqual(asset["dates"], ["2025-01-01"])
        self.assertEqual(asset["origin"]["captured_at"], "2024-12-31T16:00:00Z")

    def test_device_dates_before_1900_or_after_upload_day_use_next_candidate(self):
        token = self.token()
        for captured in ("1899-12-31T00:00:00+09:00", "9998-01-01T00:00:00+09:00"):
            with self.subTest(captured):
                asset = self.photo(token=token, origin={"captured_at": captured},
                                   file_metadata=[{"last_modified": millis("2020-01-02T00:00:00Z")}])
                self.assertEqual(asset["dates"], ["2020-01-02"])

    def test_file_milliseconds_use_seoul_and_win_over_ocr(self):
        self.ocr_text = OCR_DATES
        asset = self.photo(file_metadata=[{"last_modified": millis("2024-12-31T15:00:00Z")}])
        self.assertEqual(asset["dates"], ["2025-01-01"])

    def test_absent_null_zero_and_future_file_time_use_ocr(self):
        self.ocr_text = OCR_DATES
        for value in (ABSENT, [None], [{"last_modified": None}], [{"last_modified": 0}],
                      [{"last_modified": millis("2100-01-01T00:00:00Z")}],
                      [{"last_modified": 253402268399999}]):
            with self.subTest(repr(value)):
                asset = self.photo(file_metadata=value)
                self.assertEqual(asset["dates"], ["2022-03-04", "2022-03-05"])

    def test_no_source_does_not_invent_filename_or_upload_date(self):
        response = self.send_photos([("Screenshot_20240102_121212.png", unique_png())], file_metadata=[None])
        self.assertEqual(response.status_code, 200)
        asset = response.json()["items"][0]
        self.assertEqual(asset["dates"], [])
        self.assertEqual(asset["status"], "needs_review")
        self.assertEqual(self.get_json("/api/stats")["undated"], 1)

    def test_file_metadata_stays_aligned_with_batch_file_order(self):
        response = self.send_photos([
            ("a.png", unique_png()), ("b.png", unique_png()),
            ("c.jpg", exif_photo("2003:04:05 12:00:00")),
        ], file_metadata=[{"last_modified": millis("2001-02-03T00:00:00Z")}, None,
                          {"last_modified": millis("2002-02-03T00:00:00Z")}])
        self.assertEqual(response.status_code, 200, response.text[:300])
        actual = {item["filename"]: item["dates"] for item in response.json()["items"]}
        self.assertEqual(actual, {"a.png": ["2001-02-03"], "b.png": [], "c.jpg": ["2003-04-05"]})


class PhotoDateAtomicityTests(PhotoDatesCase):
    def test_invalid_file_metadata_rejects_whole_batch_even_with_valid_exif(self):
        self.photo(metadata={"note": "보존할 합성 메모"})
        before = self.library_snapshot()
        bad = ["{", "null", "{}", "[]", "[null]", "[null,null,null]", '[null,"bad"]', '[null,[]]',
               '[null,{"unknown":1}]', '[null,{"last_modified":-1}]', '[null,{"last_modified":true}]',
               '[null,{"last_modified":false}]', '[null,{"last_modified":0.0}]',
               '[null,{"last_modified":1.5}]', '[null,{"last_modified":"1700000000000"}]',
               '[null,{"last_modified":253402300800000}]', '[null,{"last_modified":253402300799999}]']
        for raw in bad:
            with self.subTest(raw):
                response = self.send_photos([("valid.jpg", exif_photo("2001:01:01 00:00:00")),
                                             ("valid.png", unique_png())], raw_file_metadata=raw)
                self.assert_error(response, 422)
                self.assertEqual(self.library_snapshot(), before)

    def test_bad_file_metadata_on_duplicate_rejects_other_new_photo(self):
        data = unique_png()
        self.photo(data)
        before = self.library_snapshot()
        response = self.send_photos([("duplicate.png", data), ("new.png", unique_png())],
                                    file_metadata=[{"last_modified": -1}, None])
        self.assert_error(response, 422)
        self.assertEqual(self.library_snapshot(), before)

    def test_bad_image_rejects_valid_date_batch_without_partial_files_or_rows(self):
        self.photo()
        before = self.library_snapshot()
        response = self.send_photos([("valid.jpg", exif_photo("2001:01:01 00:00:00")), ("broken.png", b"not an image")],
                                    file_metadata=[None, {"last_modified": millis("2001-01-01T00:00:00Z")}])
        self.assert_error(response, 415)
        self.assertEqual(self.library_snapshot(), before)

    def test_duplicate_preserves_dates_origin_metadata_original_and_sha_identity(self):
        token = self.token()
        data = exif_photo("2001:02:03 00:00:00")
        asset = self.photo(data, token=token, origin={"captured_at": "2002-01-01T00:00:00Z"},
                           metadata={"note": "처음 합성 메모", "tags": ["보존"]})
        before = self.get_asset(asset["id"])
        calls = self.ocr_calls
        response = self.send_photos([("renamed.jpg", data)], token=token, metadata={"dates": [], "note": "덮어쓰면 안 됨"},
                                    origin={"captured_at": "2003-01-01T00:00:00Z"},
                                    file_metadata=[{"last_modified": millis("2004-01-01T00:00:00Z")}])
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"items": [], "duplicates": [before]})
        self.assertEqual(self.get_asset(asset["id"]), before)
        self.assertEqual(self.client.get(asset["original_url"]).content, data)
        self.assertEqual(self.ocr_calls, calls)


class PhotoDateProtectionTests(PhotoDatesCase):
    def test_edited_and_cleared_dates_survive_reanalysis_and_restart(self):
        self.ocr_text = OCR_DATES
        for index, desired in enumerate((["1999-12-31"], [])):
            with self.subTest(desired):
                # EXIF를 달리해 각각 별도 합성 사진으로 검사한다(SHA 중복 방지).
                asset = self.photo(exif_photo(f"2001:02:{index + 3:02d} 00:00:00"))
                self.patch_ok(asset["id"], {"dates": desired})
                self.assertEqual(self.reanalyze(asset["id"])["dates"], desired)
                self.restart()
                self.assertEqual(self.get_asset(asset["id"])["dates"], desired)
                self.assertEqual(self.reanalyze(asset["id"])["dates"], desired)
                self.assertNotIn("dates", self.get_asset(asset["id"])["analysis"]["applied"])

    def test_existing_undated_photo_is_not_backfilled_on_restart(self):
        asset = self.photo()
        self.assertEqual(asset["dates"], [])
        self.ocr_text = OCR_DATES
        self.restart()
        self.assertEqual(self.get_asset(asset["id"])["dates"], [])

    def test_photo_default_is_not_a_trade_row_date(self):
        self.ocr_text = TRADE_SCREEN_TEXT
        asset = self.photo(exif_photo("2001:02:03 00:00:00"))
        self.assertEqual(asset["dates"], ["2001-02-03"])
        trades = self.get_json("/api/trades", asset_id=asset["id"])["items"]
        self.assertEqual(sorted(trade["date"] for trade in trades), ["2026-01-28", "2026-01-29"])
        self.assertTrue(all(trade["source"] == "auto" for trade in trades))

    def test_photo_metadata_does_not_invent_a_year_for_trade_rows(self):
        self.ocr_text = re.sub(r"2026\.(\d{2})\.(\d{2})", r"\1/\2", TRADE_SCREEN_TEXT)
        asset = self.photo(exif_photo("2001:02:03 00:00:00"))
        self.assertEqual(asset["dates"], ["2001-02-03"])
        self.assertEqual(self.get_json("/api/trades", asset_id=asset["id"])["items"], [])


class PhotoDatePendingEditTests(PhotoDatesCase):
    SYNC = False

    def test_clearing_dates_while_ocr_runs_is_protected(self):
        self.ocr_text = OCR_DATES
        self.ocr_gate = threading.Event()
        self.addCleanup(self.ocr_gate.set)
        asset = self.photo(exif_photo("2001:02:03 00:00:00"))
        self.assertTrue(self.ocr_started.wait(10), "가짜 OCR이 시작하지 않았습니다.")
        self.patch_ok(asset["id"], {"dates": []})
        self.ocr_gate.set()
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            after = self.get_asset(asset["id"])
            if after["analysis"]["state"] == "done":
                self.assertEqual(after["dates"], [])
                self.assertNotIn("dates", after["analysis"]["applied"])
                return
            time.sleep(0.02)
        self.fail("가짜 OCR이 끝나지 않았습니다.")
