"""응답 압축 계약 테스트. 기준: docs/api-contract.md "HTTP 공통 › 응답 압축".

`Accept-Encoding: gzip`이면 1KB 이상인 JSON·CSV·HTML·CSS·JS·SVG·manifest를 gzip으로 보내고(`Vary: Accept-Encoding`),
이미지·글꼴·zip은 압축하지 않는다. httpx는 gzip을 저절로 풀어 주므로 본문은 그대로 비교하고 머리글로 판정한다.
"""

import io
import json
import sys
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from moa_testkit import REPO_ROOT, MoaTestCase, unique_png  # noqa: E402

GZIP = {"Accept-Encoding": "gzip"}
IDENTITY = {"Accept-Encoding": "identity"}


def encoding(response):
    return response.headers.get("content-encoding", "").lower()


def varies_on_encoding(response):
    return "accept-encoding" in [part.strip().lower() for part in response.headers.get("vary", "").split(",")]


class CompressionTests(MoaTestCase):
    REQUIRES = ("gzip",)

    def setUp(self):
        super().setUp()
        for _ in range(4):
            self.make_asset(title="압축 확인용 제목 " * 5, note="메모 " * 40, dates=["2026-02-02"])
        for index in range(30):
            self.client.post("/api/trades", json={"date": "2026-02-02", "side": "buy", "quantity": index + 1,
                                                  "note": "거래 메모 " * 5})

    def assert_gzip(self, path, **kwargs):
        plain = self.client.get(path, headers=IDENTITY, **kwargs)
        packed = self.client.get(path, headers=GZIP, **kwargs)
        self.assertEqual(plain.status_code, 200, path)
        self.assertEqual(packed.status_code, 200, path)
        self.assertGreaterEqual(len(plain.content), 1024, f"{path}가 1KB보다 작아 이 검사에 맞지 않습니다.")
        self.assertEqual(encoding(plain), "", f"{path}: gzip을 청하지 않았는데 압축했습니다.")
        self.assertEqual(encoding(packed), "gzip", f"{path}: gzip을 청했는데 압축하지 않았습니다.")
        self.assertTrue(varies_on_encoding(packed), f"{path}: Vary: Accept-Encoding이 없습니다.")
        self.assertEqual(packed.content, plain.content, f"{path}: 압축을 푼 내용이 다릅니다.")
        self.assertEqual(packed.headers.get("cache-control"), plain.headers.get("cache-control"))
        self.assert_security_headers(packed, path)
        return packed

    def test_large_json_csv_and_page_files(self):
        for path in ("/api/assets", "/api/trades", "/api/dashboard", "/api/export/trades.csv", "/",
                     "/static/styles.css", "/static/app.js"):
            with self.subTest(path):
                self.assert_gzip(path)
        self.assertEqual(json.loads(self.client.get("/api/assets", headers=GZIP).content)["total"], 4)

    def test_svg_and_manifest(self):
        candidates = [p for p in (REPO_ROOT / "web").rglob("*.svg") if p.stat().st_size >= 1024]
        if candidates:
            rel = candidates[0].relative_to(REPO_ROOT / "web").as_posix()
            self.assert_gzip(f"/static/{rel}")
        manifest = self.client.get("/manifest.webmanifest", headers=GZIP)
        if manifest.status_code == 200 and len(manifest.content) >= 1024:
            self.assertEqual(encoding(manifest), "gzip")

    def test_small_responses_are_not_compressed(self):
        response = self.client.get("/api/auth/status", headers=GZIP)
        self.assertLess(len(response.content), 1024)
        self.assertEqual(encoding(response), "")

    def test_images_fonts_and_zip_are_not_compressed(self):
        asset = self.upload_one(unique_png(size=(400, 300)))
        for path in (asset["thumbnail_url"], asset["original_url"]):
            with self.subTest(path):
                response = self.client.get(path, headers=GZIP)
                self.assertEqual(response.status_code, 200)
                self.assertEqual(encoding(response), "", f"{path}: 이미지를 압축했습니다.")
        for font in (REPO_ROOT / "web").rglob("*.woff2"):
            rel = font.relative_to(REPO_ROOT / "web").as_posix()
            with self.subTest(rel):
                response = self.client.get(f"/static/{rel}", headers=GZIP)
                self.assertEqual(response.status_code, 200)
                self.assertEqual(encoding(response), "", f"{rel}: 글꼴을 압축했습니다.")
        backup = self.client.get("/api/export/backup", headers=GZIP)
        self.assertEqual(backup.status_code, 200)
        self.assertEqual(encoding(backup), "", "백업 zip을 다시 압축했습니다.")
        self.assertIsNone(zipfile.ZipFile(io.BytesIO(backup.content)).testzip())

    def test_errors_keep_their_shape(self):
        response = self.client.get("/api/assets", params={"limit": 0}, headers=GZIP)
        self.assert_error(response, 422)


if __name__ == "__main__":
    import unittest

    unittest.main()
