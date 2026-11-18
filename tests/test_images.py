"""비공개 이미지 계약 테스트: 인증, 원본 보존, 썸네일, 캐시·보안 헤더, data/ 비노출."""

import sys
import uuid
from pathlib import Path
from urllib.parse import quote

sys.path.insert(0, str(Path(__file__).resolve().parent))

from PIL import Image  # noqa: E402

from moa_testkit import (  # noqa: E402
    OK,
    ORIENTATION_VIEW,
    QUADRANT_COLORS,
    REPO_ROOT,
    THUMB_MAX,
    MoaTestCase,
    cache_directives,
    disposition_filename,
    encode_image,
    jpeg_bytes,
    media_type,
    oriented_jpeg,
    png_bytes,
    read_all_files,
    unique_png,
    webp_bytes,
)


class OriginalImageTests(MoaTestCase):
    def test_original_and_thumbnail_require_login(self):
        data = png_bytes((320, 200), (20, 140, 90))
        asset = self.upload_one(data)
        urls = (asset["original_url"], asset["original_url"] + "?download=1", asset["thumbnail_url"])
        for url in urls:
            self.assertEqual(self.client.get(url).status_code, 200, url)
        self.assertEqual(self.logout().status_code, OK)
        for url in urls:
            with self.subTest(url):
                response = self.client.get(url)
                self.assert_error(response, 401, url)
                self.assert_no_store(response, url)
                self.assertNotEqual(response.content, data)

    def test_original_bytes_are_returned_unchanged(self):
        cases = [
            ("capture.png", png_bytes((320, 200), (20, 140, 90)), "image/png"),
            ("capture.jpg", jpeg_bytes((320, 200), (150, 40, 90)), "image/jpeg"),
            ("capture.webp", webp_bytes((320, 200), (40, 90, 150)), "image/webp"),
            ("lossy.webp", webp_bytes((320, 200), (90, 150, 40), lossless=False), "image/webp"),
            ("rotated.jpg", oriented_jpeg(6), "image/jpeg"),
        ]
        for filename, data, expected_type in cases:
            with self.subTest(filename):
                asset = self.upload_one(data, filename)
                response = self.client.get(asset["original_url"])
                self.assertEqual(response.status_code, 200, response.text[:300])
                self.assertEqual(response.content, data, "원본 바이트가 달라졌습니다.")
                self.assertEqual(media_type(response), expected_type)  # A9
                self.assertEqual(asset["size"], len(data))

    def test_download_flag_sets_attachment(self):
        data = png_bytes((320, 200), (20, 140, 90))
        asset = self.upload_one(data, "capture.png")
        inline = self.client.get(asset["original_url"])
        self.assertFalse(
            inline.headers.get("content-disposition", "").lower().startswith("attachment"),
            "download=1이 없는데 첨부로 내려갑니다.",
        )
        download = self.client.get(asset["original_url"], params={"download": "1"})
        self.assertEqual(download.status_code, 200, download.text[:300])
        self.assertEqual(download.content, data)
        disposition = download.headers.get("content-disposition", "")
        self.assertTrue(disposition.lower().startswith("attachment"), disposition)
        self.assertEqual(disposition_filename(disposition), "capture.png")

    def test_download_filename_is_safely_encoded(self):
        """A11: 한글·공백·기호가 있는 파일명도 ASCII 헤더로 내려가고 원래 이름으로 복원된다."""
        names = ["기아 매수 기록.png", "매수;메모 (정리).png", "비중% 확인.png", "it's a capture.png"]
        for name in names:
            with self.subTest(name):
                asset = self.upload_one(filename=name)
                self.assertEqual(asset["filename"], name)
                response = self.client.get(asset["original_url"], params={"download": "1"})
                self.assertEqual(response.status_code, 200, response.text[:300])
                disposition = response.headers.get("content-disposition", "")
                self.assertTrue(disposition.lower().startswith("attachment"), disposition)
                self.assertTrue(
                    all(32 <= ord(char) < 127 for char in disposition),
                    f"헤더에 ASCII가 아닌 문자나 제어 문자가 있습니다: {disposition!r}",
                )
                self.assertEqual(disposition_filename(disposition), name)

    def test_images_of_missing_or_deleted_assets_are_404(self):
        asset = self.upload_one()
        self.assertEqual(self.client.delete(f"/api/assets/{asset['id']}").status_code, 200)
        missing = uuid.uuid4()
        for url in (
            asset["original_url"],
            asset["thumbnail_url"],
            f"/api/assets/{missing}/original",
            f"/api/assets/{missing}/thumbnail",
        ):
            with self.subTest(url):
                response = self.client.get(url)
                self.assert_error(response, 404, url)
                self.assert_no_store(response, url)


class ThumbnailTests(MoaTestCase):
    def assert_fits(self, thumbnail, source_size):
        source_long, source_short = max(source_size), min(source_size)
        thumb_long, thumb_short = max(thumbnail.size), min(thumbnail.size)
        self.assertLessEqual(thumb_long, THUMB_MAX, f"썸네일 {thumbnail.size}")
        if source_long >= THUMB_MAX:
            self.assertEqual(thumb_long, THUMB_MAX, f"A10: 원본 {source_size} → 썸네일 {thumbnail.size}")
        self.assertEqual(
            thumbnail.width >= thumbnail.height, source_size[0] >= source_size[1], "가로·세로가 뒤집혔습니다."
        )
        expected_short = source_short * thumb_long / source_long
        self.assertAlmostEqual(
            thumb_short, expected_short, delta=1.0, msg=f"비율이 달라졌습니다: {source_size} → {thumbnail.size}"
        )

    def test_thumbnail_is_webp_with_long_side_480(self):
        for size in ((1200, 800), (800, 1200), (1008, 1425), (2000, 500), (480, 480), (481, 300)):
            with self.subTest(size=size):
                asset = self.upload_one(png_bytes(size, (size[0] % 250, size[1] % 250, 120)))
                self.assertEqual((asset["width"], asset["height"]), size)
                self.assert_fits(self.fetch_thumbnail(asset), size)

    def test_small_image_thumbnail_stays_within_480(self):
        for size in ((200, 100), (30, 400), (16, 16)):
            with self.subTest(size=size):
                asset = self.upload_one(png_bytes(size, (size[0] % 250, size[1] % 250, 60)))
                self.assert_fits(self.fetch_thumbnail(asset), size)

    def test_thumbnail_applies_exif_orientation(self):
        centers = {"TL": (0.25, 0.25), "TR": (0.75, 0.25), "BL": (0.25, 0.75), "BR": (0.75, 0.75)}
        for orientation, view in ORIENTATION_VIEW.items():
            with self.subTest(orientation=orientation):
                data = oriented_jpeg(orientation)
                asset = self.upload_one(data, f"rotated-{orientation}.jpg")
                thumbnail = self.fetch_thumbnail(asset)
                self.assert_fits(thumbnail, view["size"])
                pixels = thumbnail.convert("RGB")
                for corner, (fx, fy) in centers.items():
                    expected = QUADRANT_COLORS[view[corner]]
                    actual = pixels.getpixel((int(pixels.width * fx), int(pixels.height * fy)))
                    self.assertTrue(
                        all(abs(a - e) <= 60 for a, e in zip(actual, expected)),
                        f"방향 {orientation}의 {corner}: {actual}, 기대 {expected}",
                    )
                self.assertEqual(
                    thumbnail.getexif().get(0x0112, 1), 1, "썸네일에 방향 태그가 남아 한 번 더 회전됩니다."
                )
                self.assertEqual(self.client.get(asset["original_url"]).content, data)

    def test_thumbnail_for_every_supported_format_and_color_mode(self):
        size = (640, 400)
        palette = Image.new("RGB", size, (200, 80, 40)).quantize(8)
        cases = [
            ("rgb.png", encode_image(Image.new("RGB", size, (10, 120, 200)), "PNG")),
            ("rgba.png", encode_image(Image.new("RGBA", size, (10, 120, 200, 128)), "PNG")),
            ("palette.png", encode_image(palette, "PNG")),
            ("palette-transparent.png", encode_image(palette, "PNG", transparency=0)),
            ("gray.png", encode_image(Image.new("L", size, 90), "PNG")),
            ("gray-alpha.png", encode_image(Image.new("LA", size, (90, 128)), "PNG")),
            ("bilevel.png", encode_image(Image.new("1", size, 1), "PNG")),
            ("rgb.jpg", encode_image(Image.new("RGB", size, (200, 120, 10)), "JPEG")),
            ("gray.jpg", encode_image(Image.new("L", size, 90), "JPEG")),
            ("cmyk.jpg", encode_image(Image.new("CMYK", size, (0, 80, 120, 10)), "JPEG")),
            ("progressive.jpg", encode_image(Image.new("RGB", size, (90, 30, 160)), "JPEG", progressive=True)),
            ("rgb.webp", encode_image(Image.new("RGB", size, (10, 200, 120)), "WEBP")),
            ("rgba.webp", encode_image(Image.new("RGBA", size, (10, 200, 120, 128)), "WEBP", lossless=True)),
        ]
        for filename, data in cases:
            with self.subTest(filename):
                response = self.upload([(filename, data)])
                self.assertEqual(response.status_code, OK, response.text[:300])
                asset = response.json()["items"][0]
                self.assertEqual((asset["width"], asset["height"]), size)
                self.assert_fits(self.fetch_thumbnail(asset), size)
                self.assertEqual(self.client.get(asset["original_url"]).content, data)


class ImageCacheTests(MoaTestCase):
    def test_images_are_privately_cacheable(self):
        asset = self.upload_one(png_bytes((640, 400)))
        for url in (asset["thumbnail_url"], asset["original_url"], asset["original_url"] + "?download=1"):
            with self.subTest(url):
                response = self.client.get(url)
                self.assertEqual(response.status_code, 200, response.text[:300])
                self.assert_image_cache(response, url)
                self.assertNotIn("public", cache_directives(response))

    def test_failed_image_requests_are_not_cacheable(self):
        asset = self.upload_one()
        missing = uuid.uuid4()
        for suffix in ("thumbnail", "original"):
            response = self.client.get(f"/api/assets/{missing}/{suffix}")
            self.assert_error(response, 404, suffix)
            self.assert_no_store(response, f"404 {suffix}")
        self.forget_cookies()
        for url in (asset["thumbnail_url"], asset["original_url"]):
            response = self.client.get(url)
            self.assert_error(response, 401, url)
            self.assert_no_store(response, f"401 {url}")


class DataDirExposureTests(MoaTestCase):
    def test_original_is_kept_on_disk_byte_for_byte(self):
        data = jpeg_bytes((320, 200), (150, 40, 90))
        self.upload_one(data, "capture.jpg")
        stored = [name for name, content in read_all_files(self.data_dir) if content == data]
        self.assertEqual(len(stored), 1, f"원본과 바이트가 같은 파일이 정확히 하나여야 합니다: {stored}")

    def test_data_files_are_not_served_statically(self):
        data = png_bytes((320, 200), (20, 140, 90))
        self.upload_one(data, "capture.png")
        files = [(name, content) for name, content in read_all_files(self.data_dir) if content]
        self.assertTrue(files, "데이터 폴더에 파일이 없습니다.")
        prefixes = ("", "data/", "static/", "static/data/", "files/", "uploads/", "media/", "api/", "api/data/")
        for state in ("로그인", "미로그인"):
            if state == "미로그인":
                self.forget_cookies()
            for name, content in files:
                basename = name.rsplit("/", 1)[-1]
                for prefix in prefixes:
                    for url in {f"/{prefix}{quote(name)}", f"/{prefix}{quote(basename)}"}:
                        response = self.client.get(url)
                        self.assertFalse(
                            response.status_code == 200 and response.content == content,
                            f"{state} 상태에서 {url} 로 데이터 파일 {name} 이(가) 그대로 내려옵니다.",
                        )

    def test_upload_filename_is_never_used_as_a_path(self):
        root = self.data_dir.parents[2]
        names = [
            "../../escape-probe-up.png",
            "..\\..\\escape-probe-win.png",
            "sub/dir/escape-probe-nested.png",
            "escape-probe-plain.png",
        ]
        for name in names:
            with self.subTest(name):
                response = self.upload([(name, unique_png(), "image/png")])
                self.assertEqual(response.status_code, OK, response.text[:300])
                asset = response.json()["items"][0]
                self.assertIn("escape-probe", asset["filename"], "표시용 파일명이 보관되지 않았습니다.")
                self.assertEqual(self.client.get(asset["original_url"]).status_code, 200)
        stray = [
            str(path.relative_to(root))
            for path in root.rglob("*")
            if path.is_file() and self.data_dir not in path.parents
        ]
        self.assertEqual(stray, [], "데이터 폴더 밖에 파일이 생겼습니다.")
        named = [str(path.relative_to(root)) for path in root.rglob("*") if "escape-probe" in path.name]
        self.assertEqual(named, [], "업로드 파일명이 저장 경로에 쓰였습니다.")

    def test_static_route_does_not_leak_files_outside_web(self):
        for relative in ("requirements.txt", "CLAUDE.md", "docs/api-contract.md", "app/main.py", ".gitignore"):
            path = REPO_ROOT / relative
            if not path.is_file():
                continue
            content = path.read_bytes()
            urls = (
                f"/static/%2e%2e/{relative}",
                f"/static/..%2f{relative}",
                f"/static/%2e%2e%2f{relative}",
                f"/static/..%5c{relative}",
                f"/static/../{relative}",
                f"/static/{relative}",
                f"/{relative}",
            )
            for url in urls:
                with self.subTest(url):
                    response = self.client.get(url)
                    self.assertFalse(
                        response.status_code == 200 and response.content == content,
                        f"{url} 로 web/ 밖의 파일이 내려옵니다.",
                    )


class ResponseHeaderTests(MoaTestCase):
    def collect(self):
        """(API 응답, 이미지 응답, 화면·기타 응답) 목록. 성공과 오류를 고루 모은다."""
        client = self.client
        asset = self.make_asset(title="헤더 확인")
        spare = self.make_asset()
        missing = uuid.uuid4()
        images = [
            ("썸네일", client.get(asset["thumbnail_url"])),
            ("원본", client.get(asset["original_url"])),
            ("원본 내려받기", client.get(asset["original_url"], params={"download": "1"})),
        ]
        api = [
            ("상태", client.get("/api/auth/status")),
            ("통계", client.get("/api/stats")),
            ("목록", client.get("/api/assets")),
            ("상세", client.get(f"/api/assets/{asset['id']}")),
            ("종목", client.get("/api/instruments")),
            ("태그", client.get("/api/tags")),
            ("달력", client.get("/api/calendar", params={"month": "2026-02"})),
            ("업로드", self.upload([("capture.png", unique_png())])),
            ("수정", self.patch(asset["id"], {"note": "메모"})),
            ("삭제", client.delete(f"/api/assets/{spare['id']}")),
            ("404 상세", client.get(f"/api/assets/{missing}")),
            ("404 썸네일", client.get(f"/api/assets/{missing}/thumbnail")),
            ("404 API 경로", client.get("/api/does-not-exist")),
            ("422 쿼리", client.get("/api/assets", params={"limit": "0"})),
            ("422 본문", self.patch(asset["id"], {"unknown_field": 1})),
            ("415 업로드", self.upload([("broken.png", b"not an image")])),
            ("409 설정", self.setup_owner()),
            ("403 Origin", self.patch(asset["id"], {"note": "x"}, headers={"Origin": "http://evil.example"})),
            ("401 로그인 실패", self.login(password="not-the-passphrase")),
            ("로그인", self.login()),
            ("로그아웃", self.logout()),
            ("401 통계", client.get("/api/stats")),
            ("401 썸네일", client.get(asset["thumbnail_url"])),
            ("401 원본", client.get(asset["original_url"])),
            ("미로그인 상태", client.get("/api/auth/status")),
        ]
        pages = [
            ("첫 화면", client.get("/")),
            ("스크립트", client.get("/static/app.js")),
            ("스타일", client.get("/static/styles.css")),
            ("없는 정적 파일", client.get("/static/does-not-exist.js")),
            ("없는 경로", client.get("/does-not-exist")),
        ]
        return api, images, pages

    def test_api_responses_are_no_store_except_images(self):
        api, images, _ = self.collect()
        for label, response in api:
            with self.subTest(label):
                self.assert_no_store(response, label)
        for label, response in images:
            with self.subTest(label):
                self.assertEqual(response.status_code, 200, label)
                self.assert_image_cache(response, label)

    def test_security_headers_are_on_every_response(self):
        api, images, pages = self.collect()
        for label, response in api + images + pages:
            with self.subTest(label, status=response.status_code):
                self.assert_security_headers(response, label)


if __name__ == "__main__":
    import unittest

    unittest.main()
