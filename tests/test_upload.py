"""업로드 계약 테스트: 기본값, 여러 장, 중복, 배치 전체 거부, 제한, 형식 판정, metadata."""

import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from PIL import Image  # noqa: E402

from moa_testkit import (  # noqa: E402
    FORGED_SIZE_STATUSES,
    MAX_FILE_BYTES_LOWER,
    MAX_FILE_BYTES_UPPER,
    MAX_FILES,
    MAX_PIXELS,
    OK,
    PIXEL_LIMIT_STATUS,
    SEOUL,
    UNDECODABLE_STATUS,
    MoaTestCase,
    blank_png,
    data_files,
    encode_image,
    forged_png,
    jpeg_bytes,
    media_type,
    noise_image,
    noise_png,
    parse_uploaded_at,
    png_bytes,
    run_concurrently,
    unique_png,
    webp_bytes,
)

# PNG 서명 뒤에 쓰레기 바이트가 붙은 파일(확장자와 서명만 보면 PNG로 보인다).
BROKEN_PNG = b"\x89PNG\r\n\x1a\n" + b"not really a png " * 40


class UploadCase(MoaTestCase):
    def prime(self):
        """저장소 초기화(폴더·DB 생성)가 끝난 상태를 만들고 그때의 사진 1장을 돌려준다."""
        return self.upload_one(filename="already-there.png")

    def assert_rejected(self, response, status, hint=""):
        """배치가 거부됐고 파일·목록·통계에 아무것도 남지 않았는지 확인한다."""
        self.assert_error(response, status, hint)
        self.assertEqual(data_files(self.data_dir), self._files, f"{hint}: 거부된 업로드가 파일을 남겼습니다.")
        self.assertEqual(self.search()["total"], self._total, f"{hint}: 거부된 업로드가 목록에 남았습니다.")
        self.assertEqual(self.get_json("/api/stats"), self._stats, hint)

    def remember(self):
        self._files = data_files(self.data_dir)
        self._total = self.search()["total"]
        self._stats = self.get_json("/api/stats")


class UploadDefaultsTests(UploadCase):
    def test_new_asset_has_contract_shape_and_defaults(self):
        data = png_bytes((320, 200), (30, 120, 200))
        response = self.upload([("capture.png", data)])
        self.assertEqual(response.status_code, OK, response.text[:300])  # A1
        self.assert_no_store(response)
        body = response.json()
        self.assertEqual(set(body), {"items", "duplicates"})
        self.assertEqual(body["duplicates"], [])
        self.assertEqual(len(body["items"]), 1)
        asset = body["items"][0]
        self.assert_asset_shape(asset)
        self.assertEqual(asset["filename"], "capture.png")
        self.assertEqual((asset["width"], asset["height"], asset["size"]), (320, 200, len(data)))
        self.assertEqual(asset["dates"], [])
        self.assertEqual(asset["instruments"], [])
        self.assertEqual(asset["tags"], [])
        self.assertEqual(asset["kind"], "other")
        self.assertEqual(asset["side"], "none")
        self.assertEqual(asset["status"], "needs_review")
        self.assertEqual(asset["note"], "")
        self.assertEqual(asset["text"], "", "text는 사용자가 직접 넣는 값이다. 업로드만으로 채워지면 안 된다.")
        # 같은 사진을 다른 경로로 읽어도 같은 Asset이다
        self.assertEqual(self.get_asset(asset["id"]), asset)
        self.assertEqual(self.search(), {"items": [asset], "total": 1})

    def test_uploaded_at_is_utc_and_upload_date_is_seoul_calendar_date(self):
        before = datetime.now(timezone.utc) - timedelta(seconds=2)
        asset = self.upload_one()
        after = datetime.now(timezone.utc) + timedelta(seconds=2)
        uploaded_at = parse_uploaded_at(asset["uploaded_at"])
        self.assertTrue(
            before <= uploaded_at <= after,
            f"uploaded_at {asset['uploaded_at']} 이 현재 UTC 시각({before:%H:%M:%S}~{after:%H:%M:%S})이 아닙니다.",
        )
        self.assertEqual(asset["upload_date"], uploaded_at.astimezone(SEOUL).date().isoformat())

    def test_record_date_is_not_guessed_from_filename(self):
        names = [
            "2024-02-02 기아 매수.png",
            "Screenshot_20240202-101010.png",
            "20240202_101010.jpg",
            "KakaoTalk_20240202_101010123.png",
            "2024년 2월 2일 매도.webp",
        ]
        for name in names:
            with self.subTest(name):
                data = jpeg_bytes((64, 48)) if name.endswith(".jpg") else None
                data = webp_bytes((64, 48)) if name.endswith(".webp") else data
                asset = self.upload_one(data, name)
                self.assertEqual(asset["filename"], name)
                self.assertEqual(asset["dates"], [])
                self.assertEqual(asset["instruments"], [], "파일명에서 종목을 추측했습니다.")
                self.assertEqual(asset["side"], "none", "파일명에서 매수·매도를 추측했습니다.")
        self.assert_found(self.search()["items"], status="undated")
        self.assertEqual(self.get_json("/api/calendar", month="2024-02"), {"days": []})
        stats = self.get_json("/api/stats")
        self.assertEqual((stats["undated"], stats["latest_date"]), (len(names), None))

    def test_record_date_defaults_to_valid_exif(self):
        """F10은 이전 A19를 대체한다. 유효한 EXIF는 사진 기본 기록 날짜다."""
        exif = Image.Exif()
        exif[0x0132] = "2024:02:02 10:10:10"
        exif.get_ifd(0x8769)[0x9003] = "2024:02:02 10:10:10"
        exif.get_ifd(0x8769)[0x9004] = "2024:02:02 10:10:10"
        asset = self.upload_one(jpeg_bytes((320, 200), exif=exif), "IMG_20240202_101010.jpg")
        self.assertEqual(asset["dates"], ["2024-02-02"])
        self.assertEqual(self.get_json("/api/calendar", month="2024-02"),
                         {"days": [{"date": "2024-02-02", "count": 1}]})


class MultiUploadTests(UploadCase):
    def test_several_files_in_one_request(self):
        files = [
            ("one.png", png_bytes((320, 200), (30, 120, 200))),
            ("two.jpg", jpeg_bytes((200, 320), (200, 120, 30))),
            ("three.webp", webp_bytes((240, 240), (120, 200, 30))),
        ]
        body = self.upload_ok(files)
        self.assertEqual(body["duplicates"], [])
        self.assertEqual(len(body["items"]), 3)
        self.assertCountEqual([item["filename"] for item in body["items"]], [name for name, _ in files])
        self.assertEqual(len({item["id"] for item in body["items"]}), 3)
        by_name = {item["filename"]: item for item in body["items"]}
        for name, data in files:
            with self.subTest(name):
                self.assert_asset_shape(by_name[name])
                self.assertEqual(by_name[name]["size"], len(data))
                self.assertEqual(self.client.get(by_name[name]["original_url"]).content, data)
                self.fetch_thumbnail(by_name[name])
        self.assertEqual(self.search()["total"], 3)

    def test_twenty_files_are_accepted(self):
        files = [(f"capture-{index}.png", unique_png()) for index in range(MAX_FILES)]
        body = self.upload_ok(files)
        self.assertEqual(len(body["items"]), MAX_FILES)
        self.assertEqual(self.search(limit=200)["total"], MAX_FILES)

    def test_twenty_one_files_are_rejected_as_a_whole(self):
        self.prime()
        self.remember()
        files = [(f"capture-{index}.png", unique_png()) for index in range(MAX_FILES + 1)]
        self.assert_rejected(self.upload(files), 413, "21개")
        # 거부된 파일은 흔적이 없으므로 다시 올리면 새 사진이다
        again = self.upload_ok(files[:1])
        self.assertEqual((len(again["items"]), again["duplicates"]), (1, []))

    def test_request_without_files_is_422(self):
        self.prime()
        self.remember()
        requests = [
            ("본문 없음", {}),
            ("metadata만 있음", {"files": {"metadata": (None, "{}")}}),
            ("필드 이름이 files가 아님", {"files": [("file", ("capture.png", unique_png(), "image/png"))]}),
            ("files가 파일이 아니라 문자열", {"files": {"files": (None, "capture.png")}}),
        ]
        for label, kwargs in requests:
            with self.subTest(label):
                self.assert_rejected(self.client.post("/api/assets", **kwargs), 422, label)


class DuplicateTests(UploadCase):
    def test_reupload_returns_existing_asset_untouched(self):
        data = png_bytes((120, 80), (10, 150, 90))
        first = self.upload_one(data, "first-name.png")
        current = self.patch_ok(
            first["id"],
            {
                "title": "기아 매수 기록", "dates": ["2026-02-02"], "instruments": ["기아"],
                "tags": ["분할매수"], "kind": "trade", "side": "buy", "status": "confirmed",
                "note": "직접 적은 메모", "text": "검색용 본문",
            },
        )
        files = data_files(self.data_dir)
        response = self.upload(
            [("second-name.png", data)],
            metadata={"title": "덮어쓰면 안 되는 제목", "dates": ["2026-03-03"], "instruments": ["현대차"],
                      "tags": ["단타"], "status": "needs_review"},
        )
        self.assertEqual(response.status_code, OK, response.text[:300])
        self.assertEqual(response.json(), {"items": [], "duplicates": [current]})
        self.assertEqual(self.get_asset(first["id"]), current)
        self.assertEqual(self.search()["total"], 1)
        self.assertEqual(data_files(self.data_dir), files, "중복 업로드가 파일을 새로 만들었습니다.")
        # metadata의 종목·태그가 딸려 들어오지 않았다
        self.assertEqual([item["name"] for item in self.get_json("/api/instruments")["items"]], ["기아"])
        self.assertEqual([item["name"] for item in self.get_json("/api/tags")["items"]], ["분할매수"])
        # 세 번째도 마찬가지다(재시도에 멱등)
        self.assertEqual(self.upload_ok([("third.png", data)]), {"items": [], "duplicates": [current]})

    def test_duplicate_inside_one_batch_creates_one_asset(self):
        """A25: 같은 배치 안의 중복이 duplicates에 실리는지는 계약이 정하지 않는다."""
        same = unique_png()
        other = unique_png()
        body = self.upload_ok([("a.png", same), ("a-copy.png", same), ("b.png", other), ("a-again.png", same)])
        self.assertEqual(len(body["items"]), 2, body)
        ids = {item["id"] for item in body["items"]}
        self.assertEqual(len(ids), 2)
        self.assertLessEqual({item["id"] for item in body["duplicates"]}, ids)
        self.assertEqual(self.search()["total"], 2)
        originals = sorted(self.client.get(item["original_url"]).content for item in body["items"])
        self.assertEqual(originals, sorted([same, other]))

    def test_batch_with_new_and_existing_files(self):
        existing_data = unique_png()
        existing = self.upload_one(existing_data, "old.png")
        body = self.upload_ok([("old-again.png", existing_data), ("new.png", unique_png())])
        self.assertEqual(len(body["items"]), 1)
        self.assertEqual(body["items"][0]["filename"], "new.png")
        self.assertEqual(body["duplicates"], [existing])
        self.assertEqual(self.search()["total"], 2)

    def test_metadata_applies_to_new_assets_only(self):
        existing_data = unique_png()
        existing = self.make_asset(data=existing_data, title="기존 제목", dates=["2026-01-05"])
        body = self.upload_ok(
            [("old-again.png", existing_data), ("new.png", unique_png())],
            metadata={"title": "새 사진 제목", "dates": ["2026-02-02"], "kind": "trade"},
        )
        self.assertEqual(body["duplicates"], [existing])
        self.assertEqual(self.get_asset(existing["id"]), existing)
        new = body["items"][0]
        self.assertEqual((new["title"], new["dates"], new["kind"]), ("새 사진 제목", ["2026-02-02"], "trade"))

    def test_reencoded_or_cropped_image_is_a_new_asset(self):
        """실자료 시나리오 7: 크롭·재저장본은 SHA-256이 다르므로 별도 원본이다."""
        picture = Image.new("RGB", (400, 300), (40, 90, 160))
        original = encode_image(picture, "PNG")
        as_jpeg = encode_image(picture, "JPEG", quality=95)
        cropped = encode_image(picture.crop((0, 0, 400, 200)), "PNG")
        body = self.upload_ok([("full.png", original), ("full.jpg", as_jpeg), ("cropped.png", cropped)])
        self.assertEqual(len(body["items"]), 3)
        self.assertEqual(body["duplicates"], [])
        self.assertEqual(self.search()["total"], 3)

    def test_reupload_after_delete_creates_a_new_asset(self):
        data = unique_png()
        first = self.upload_one(data)
        self.assertEqual(self.client.delete(f"/api/assets/{first['id']}").status_code, 200)
        body = self.upload_ok([("capture.png", data)])
        self.assertEqual(body["duplicates"], [])
        self.assertEqual(len(body["items"]), 1)
        self.assertNotEqual(body["items"][0]["id"], first["id"])
        self.assertEqual(self.client.get(body["items"][0]["original_url"]).content, data)

    def test_same_file_uploaded_concurrently_creates_one_asset(self):
        """실자료 시나리오 8(재시도·중복 누름), A26."""
        self.prime()
        data = unique_png()
        responses = run_concurrently(4, lambda index: self.upload([(f"retry-{index}.png", data)]))
        for response in responses:
            self.assertEqual(response.status_code, OK, response.text[:300])
        created = [item["id"] for response in responses for item in response.json()["items"]]
        seen = {
            item["id"]
            for response in responses
            for key in ("items", "duplicates")
            for item in response.json()[key]
        }
        self.assertEqual(len(created), 1, "같은 파일이 둘 이상 만들어졌습니다.")
        self.assertEqual(seen, set(created))
        self.assertEqual(self.search()["total"], 2)


class BatchRejectionTests(UploadCase):
    def check_position(self, position):
        self.prime()
        self.remember()
        good = [(f"good-{index}.png", unique_png()) for index in range(2)]
        bad = ("broken.png", BROKEN_PNG)
        files = {"first": [bad] + good, "middle": [good[0], bad, good[1]], "last": good + [bad]}[position]
        self.assert_rejected(self.upload(files), UNDECODABLE_STATUS, position)
        # 거부된 배치의 정상 파일도 DB에 남지 않았다: 다시 올리면 중복이 아니라 새 사진이다
        again = self.upload_ok(good)
        self.assertEqual(len(again["items"]), 2)
        self.assertEqual(again["duplicates"], [])

    def test_broken_first_file_rejects_the_batch(self):
        self.check_position("first")

    def test_broken_middle_file_rejects_the_batch(self):
        self.check_position("middle")

    def test_broken_last_file_rejects_the_batch(self):
        self.check_position("last")

    def test_unsupported_or_fake_images_are_415(self):
        self.prime()
        self.remember()
        picture = Image.new("RGB", (64, 48), (40, 90, 160))
        html = b"<!doctype html><html><body><script>alert(1)</script></body></html>"
        svg = b'<svg xmlns="http://www.w3.org/2000/svg" width="64" height="48"><script>alert(1)</script></svg>'
        cases = [
            ("GIF", "capture.gif", encode_image(picture.convert("P"), "GIF"), "image/gif"),
            ("PNG로 속인 GIF", "capture.png", encode_image(picture.convert("P"), "GIF"), "image/png"),
            ("BMP", "capture.bmp", encode_image(picture, "BMP"), "image/bmp"),
            ("JPG로 속인 BMP", "capture.jpg", encode_image(picture, "BMP"), "image/jpeg"),
            ("TIFF", "capture.tiff", encode_image(picture, "TIFF"), "image/tiff"),
            ("WebP로 속인 ICO", "capture.webp", encode_image(picture, "ICO"), "image/webp"),
            ("텍스트", "memo.txt", "사진이 아닌 글".encode("utf-8"), "text/plain"),
            ("PNG로 속인 텍스트", "capture.png", "사진이 아닌 글".encode("utf-8"), "image/png"),
            ("PNG로 속인 HTML", "capture.png", html, "image/png"),
            ("SVG", "capture.svg", svg, "image/svg+xml"),
            ("PNG로 속인 SVG", "capture.png", svg, "image/png"),
            ("PDF 머리", "capture.jpg", b"%PDF-1.7\n" + b"0" * 200, "image/jpeg"),
            ("서명만 PNG", "capture.png", BROKEN_PNG, "image/png"),
            ("JPEG 시작 표지만", "capture.jpg", b"\xff\xd8\xff\xe0" + b"\x00" * 64, "image/jpeg"),
        ]
        for label, filename, data, content_type in cases:
            with self.subTest(label):
                self.assert_rejected(self.upload([(filename, data, content_type)]), 415, label)

    def test_truncated_images_are_rejected(self):
        """A8: 전송이 끊겨 잘린 파일은 디코딩되지 않으므로 지원하지 않는 이미지다."""
        self.prime()
        self.remember()
        picture = noise_image(400, 300)
        cases = [
            ("잘린 PNG", "capture.png", encode_image(picture, "PNG")),
            ("잘린 JPEG", "capture.jpg", encode_image(picture, "JPEG", quality=90)),
            ("잘린 WebP", "capture.webp", encode_image(picture, "WEBP", quality=90)),
        ]
        for label, filename, data in cases:
            with self.subTest(label):
                self.assert_rejected(
                    self.upload([(filename, data[: len(data) // 2])]), UNDECODABLE_STATUS, label
                )

    def test_empty_file_is_rejected(self):
        """A8: 0바이트 파일."""
        self.prime()
        self.remember()
        self.assert_rejected(self.upload([("empty.png", b"")]), UNDECODABLE_STATUS, "빈 파일")
        self.assert_rejected(
            self.upload([("good.png", unique_png()), ("empty.png", b"")]), UNDECODABLE_STATUS, "빈 파일이 섞인 배치"
        )


class FormatDetectionTests(UploadCase):
    def test_format_is_decided_by_content_not_by_name_or_mime(self):
        cases = [
            ("PNG인데 .jpg", "photo.jpg", png_bytes((320, 200)), "image/jpeg", "image/png"),
            ("JPEG인데 .png", "photo.png", jpeg_bytes((320, 200)), "image/png", "image/jpeg"),
            ("WebP인데 .png", "photo.png", webp_bytes((320, 200)), "image/png", "image/webp"),
            ("확장자 없음", "photo", webp_bytes((300, 200)), "application/octet-stream", "image/webp"),
            ("MIME이 비어 올 때의 대체값", "IMG_0001.JPG", jpeg_bytes((300, 200), (9, 9, 9)), "application/octet-stream", "image/jpeg"),
            ("엉뚱한 MIME", "photo.png", png_bytes((300, 200), (1, 2, 3)), "text/plain", "image/png"),
            ("엉뚱한 확장자", "photo.txt", png_bytes((300, 200), (3, 2, 1)), "image/png", "image/png"),
        ]
        for label, filename, data, sent_type, actual_type in cases:
            with self.subTest(label):
                response = self.upload([(filename, data, sent_type)])
                self.assertEqual(response.status_code, OK, f"{label}: {response.text[:300]}")
                asset = response.json()["items"][0]
                self.assertEqual(asset["filename"], filename)
                original = self.client.get(asset["original_url"])
                self.assertEqual(original.content, data)
                self.assertEqual(media_type(original), actual_type, label)  # A9
                self.fetch_thumbnail(asset)


class LimitTests(UploadCase):
    def test_file_over_15mb_is_413(self):
        self.prime()
        self.remember()
        big = noise_png(2300, 2300)
        self.assertGreater(len(big), MAX_FILE_BYTES_UPPER, "픽스처가 15MB보다 작습니다.")
        self.assertLess(2300 * 2300, MAX_PIXELS)
        self.assert_rejected(self.upload([("big.png", big)]), 413, "15MB 초과")
        # 정상 파일과 섞여도 배치 전체가 거부된다
        good = ("good.png", unique_png())
        self.assert_rejected(self.upload([good, ("big.png", big)]), 413, "15MB 초과가 섞인 배치")
        again = self.upload_ok([good])
        self.assertEqual((len(again["items"]), again["duplicates"]), (1, []))

    def test_file_just_under_15mb_is_accepted(self):
        data = noise_png(2200, 2200)
        self.assertLess(len(data), MAX_FILE_BYTES_LOWER, "픽스처가 15MB보다 큽니다.")
        self.assertGreater(len(data), 14 * 1000 * 1000)
        response = self.upload([("large.png", data)])
        self.assertEqual(response.status_code, OK, response.text[:300])
        asset = response.json()["items"][0]
        self.assertEqual((asset["width"], asset["height"], asset["size"]), (2200, 2200, len(data)))
        self.assertEqual(self.client.get(asset["original_url"]).content, data)
        self.fetch_thumbnail(asset)

    def test_exactly_40_megapixels_is_accepted(self):
        data = blank_png(8000, 5000)
        self.assertEqual(8000 * 5000, MAX_PIXELS)
        response = self.upload([("wide.png", data)])
        self.assertEqual(response.status_code, OK, response.text[:300])
        asset = response.json()["items"][0]
        self.assertEqual((asset["width"], asset["height"]), (8000, 5000))
        thumbnail = self.fetch_thumbnail(asset)
        self.assertEqual(thumbnail.size, (480, 300))

    def test_over_40_megapixels_is_rejected(self):
        """A7: 화소 수 초과는 '크기 초과'로 보고 413을 기대한다."""
        self.prime()
        self.remember()
        data = blank_png(8001, 5000)
        self.assertLess(len(data), MAX_FILE_BYTES_LOWER)
        self.assert_rejected(self.upload([("too-wide.png", data)]), PIXEL_LIMIT_STATUS, "4천만 화소 초과")
        self.assert_rejected(
            self.upload([("good.png", unique_png()), ("too-wide.png", data)]),
            PIXEL_LIMIT_STATUS,
            "4천만 화소 초과가 섞인 배치",
        )

    def test_forged_huge_dimensions_are_rejected_without_decoding(self):
        self.prime()
        self.remember()
        data = forged_png(50000, 50000)
        self.assert_rejected(self.upload([("bomb.png", data)]), FORGED_SIZE_STATUSES, "헤더만 거대한 PNG")


class UploadMetadataTests(UploadCase):
    FULL = {
        "title": "기아 매수 기록",
        "dates": ["2026-02-03", "2026-02-02", "2026-02-03"],
        "instruments": ["  기아  ", "현대차"],
        "tags": ["분할매수"],
        "kind": "trade",
        "side": "buy",
        "status": "confirmed",
        "note": "직접 적은 메모",
        "text": "검색용 본문",
    }

    def test_metadata_is_applied_to_every_new_asset(self):
        files = [(f"capture-{index}.png", unique_png()) for index in range(3)]
        body = self.upload_ok(files, metadata=self.FULL)
        self.assertEqual(len(body["items"]), 3)
        for item in body["items"]:
            with self.subTest(item["filename"]):
                self.assert_asset_shape(item)
                self.assertEqual(item["title"], "기아 매수 기록")
                self.assertEqual(item["dates"], ["2026-02-02", "2026-02-03"])
                self.assertCountEqual(item["instruments"], ["기아", "현대차"])
                self.assertEqual(item["tags"], ["분할매수"])
                self.assertEqual((item["kind"], item["side"], item["status"]), ("trade", "buy", "confirmed"))
                self.assertEqual((item["note"], item["text"]), ("직접 적은 메모", "검색용 본문"))
                self.assertEqual(self.get_asset(item["id"]), item)
        self.assert_found(body["items"], date="2026-02-03", instrument="기아")

    def test_partial_metadata_leaves_other_defaults(self):
        asset = self.upload_one(metadata={"kind": "holdings"})
        self.assertEqual(asset["kind"], "holdings")
        self.assertEqual((asset["side"], asset["status"]), ("none", "needs_review"))
        self.assertEqual((asset["dates"], asset["instruments"], asset["tags"]), ([], [], []))
        self.assertEqual((asset["note"], asset["text"]), ("", ""))
        empty = self.upload_one(metadata={})
        self.assertEqual((empty["kind"], empty["side"], empty["status"]), ("other", "none", "needs_review"))

    def test_invalid_metadata_is_422_and_stores_nothing(self):
        """A12: metadata는 PATCH와 같은 규칙으로 검증한다."""
        self.prime()
        self.remember()
        many = [chr(0xAC00 + index) * 2 for index in range(31)]
        cases = [
            ("JSON이 아님", "{oops"),
            ("배열", "[]"),
            ("문자열", '"기아"'),
            ("숫자", "7"),
            ("알 수 없는 필드", {"title": "제목", "sha256": "abc"}),
            ("읽기 전용 필드", {"filename": "other.png"}),
            ("없는 날짜", {"dates": ["2026-02-30"]}),
            ("형식이 다른 날짜", {"dates": ["2026/02/02"]}),
            ("문자열로 온 dates", {"dates": "2026-02-02"}),
            ("열거값 오류", {"kind": "stock"}),
            ("저장할 수 없는 상태", {"status": "undated"}),
            ("제목 201자", {"title": "가" * 201}),
            ("종목 31개", {"instruments": many}),
            ("태그 이름 61자", {"tags": ["가" * 61]}),
        ]
        data = unique_png()
        for label, metadata in cases:
            with self.subTest(label):
                self.assert_rejected(self.upload([("capture.png", data)], metadata=metadata), 422, label)
        # 여러 번 거부된 같은 파일도 흔적이 없다
        body = self.upload_ok([("capture.png", data)])
        self.assertEqual((len(body["items"]), body["duplicates"]), (1, []))
        self.assertEqual(self.get_json("/api/instruments"), {"items": []})


if __name__ == "__main__":
    import unittest

    unittest.main()
