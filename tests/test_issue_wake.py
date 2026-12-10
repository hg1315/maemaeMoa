"""계약 '0.25.0 / Android 0.21.0 일시키기': 인증·60초 제한·최소 파일 기록."""

import json
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))

from moa_testkit import MoaTestCase  # noqa: E402


class IssueWakeTest(MoaTestCase):
    PATH = "/api/issues/wake"

    def record(self):
        return json.loads((self.data_dir / "wake.json").read_text(encoding="utf-8"))

    def pair_token(self):
        response = self.client.post("/api/devices/pair", json={**self.credentials(), "name": "시험 기기"})
        self.assertEqual(response.status_code, 200)
        return response.json()["token"]

    def test_session_request_records_only_sequence_and_utc_time(self):
        before = datetime.now(timezone.utc)
        response = self.client.post(self.PATH)
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(set(body), {"accepted", "requested_at"})
        self.assertIs(body["accepted"], True)
        requested = datetime.fromisoformat(body["requested_at"])
        self.assertEqual(requested.utcoffset(), timedelta(0))
        self.assertLessEqual(before, requested)
        self.assertLessEqual(requested, datetime.now(timezone.utc))
        self.assertEqual(self.record(), {"seq": 1, "requested_at": body["requested_at"]})
        self.assertIs(type(self.record()["seq"]), int)
        self.assertEqual(list(self.data_dir.glob(".wake-*.tmp")), [])

    def test_unauthenticated_and_invalid_token_do_not_create_a_file(self):
        self.forget_cookies()
        self.assert_error(self.client.post(self.PATH), 401)
        self.assert_error(self.client.post(self.PATH, headers={"Authorization": "Bearer invalid-test-token"}), 401)
        self.assertFalse((self.data_dir / "wake.json").exists())

    def test_device_token_works_without_cookies_and_shares_session_cooldown(self):
        token = self.pair_token()
        first = self.client.post(self.PATH).json()
        path = self.data_dir / "wake.json"
        original, modified = path.read_bytes(), path.stat().st_mtime_ns
        self.forget_cookies()
        response = self.client.post(self.PATH, headers={"Authorization": f"Bearer {token}"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"accepted": False, "requested_at": first["requested_at"]})
        self.assertEqual(path.read_bytes(), original)
        self.assertEqual(path.stat().st_mtime_ns, modified)

    def test_device_token_can_make_the_first_request(self):
        token = self.pair_token()
        self.forget_cookies()
        response = self.client.post(self.PATH, headers={"Authorization": f"Bearer {token}"})
        self.assertEqual(response.status_code, 200)
        self.assertIs(response.json()["accepted"], True)
        self.assertEqual(self.record()["seq"], 1)

    def test_session_origin_rejection_does_not_write(self):
        token = self.pair_token()
        for headers in ({"Origin": "https://other.example"},
                        {"Origin": "https://other.example", "Authorization": f"Bearer {token}"}):
            with self.subTest(headers=list(headers)):
                self.assert_error(self.client.post(self.PATH, headers=headers), 403)
        self.assertFalse((self.data_dir / "wake.json").exists())
        self.assertEqual(self.client.post(self.PATH, headers={"Origin": "http://testserver"}).status_code, 200)

    def test_exactly_sixty_seconds_accepts_and_increments_sequence(self):
        first_time = datetime(2026, 12, 11, 0, 0, tzinfo=timezone.utc)
        previous = {"seq": 7, "requested_at": first_time.isoformat()}
        (self.data_dir / "wake.json").write_text(json.dumps(previous), encoding="utf-8")
        with patch("app.issues.datetime", wraps=datetime) as clock:
            clock.now.return_value = first_time + timedelta(seconds=60, microseconds=-1)
            self.assertEqual(self.client.post(self.PATH).json(),
                             {"accepted": False, "requested_at": previous["requested_at"]})
            self.assertEqual(self.record(), previous)
            clock.now.return_value = first_time + timedelta(seconds=60)
            response = self.client.post(self.PATH)
        self.assertEqual(response.status_code, 200)
        self.assertIs(response.json()["accepted"], True)
        self.assertEqual(self.record(), {"seq": 8, "requested_at": response.json()["requested_at"]})

    def test_cooldown_survives_server_restart(self):
        first = self.client.post(self.PATH).json()
        data_dir = self.data_dir
        self.server.close()
        self.server = self.start_server(data_dir=data_dir)
        self.client = self.server.client
        self.assertEqual(self.login().status_code, 200)
        self.assertEqual(self.client.post(self.PATH).json(),
                         {"accepted": False, "requested_at": first["requested_at"]})
        self.assertEqual(self.record()["seq"], 1)

    def test_concurrent_requests_accept_only_once(self):
        with ThreadPoolExecutor(max_workers=6) as pool:
            responses = list(pool.map(lambda _: self.client.post(self.PATH), range(6)))
        self.assertTrue(all(response.status_code == 200 for response in responses))
        bodies = [response.json() for response in responses]
        self.assertEqual(sum(body["accepted"] for body in bodies), 1)
        self.assertEqual(len({body["requested_at"] for body in bodies}), 1)
        self.assertEqual(self.record()["seq"], 1)

    def test_failed_atomic_replace_preserves_previous_file(self):
        path = self.data_dir / "wake.json"
        previous = {"seq": 4, "requested_at": "2020-01-01T00:00:00Z"}
        path.write_text(json.dumps(previous), encoding="utf-8")
        original = path.read_bytes()
        with patch("app.issues.os.replace", side_effect=OSError("시험 교체 실패")):
            response = self.client.post(self.PATH)
        self.assert_error(response, 500)
        self.assertEqual(path.read_bytes(), original)
        self.assertEqual(list(self.data_dir.glob(".wake-*.tmp")), [])
