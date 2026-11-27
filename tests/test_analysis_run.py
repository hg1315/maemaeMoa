"""한 번에 인식 실행 계약 테스트. 기준: docs/api-contract.md "자동 인식 › 엔드포인트 추가"(B8의 POST /api/analysis/run,
status의 unrecognized).

가짜 OCR만 쓴다. 숫자는 지어낸 것이다.
"""

import sys
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from moa_testkit import TRADE_SCREEN_TEXT, MoaTestCase  # noqa: E402
from test_analysis import POLL_SECONDS, TRADE_TEXT, AnalysisCase, FakeOcr  # noqa: E402


class RunCase(AnalysisCase):
    SYNC = False   # 작업자 1개가 백그라운드에서 처리하는 실제 모양으로 본다

    def status(self):
        return self.get_json("/api/analysis/status")

    def run_analysis(self, body=None, **kwargs):
        return self.client.post("/api/analysis/run", json={} if body is None else body, **kwargs)

    def run_ok(self, body=None):
        response = self.run_analysis(body)
        self.assertEqual(response.status_code, 200, response.text[:300])
        self.assertEqual(set(response.json()), {"queued"})
        return response.json()["queued"]

    def wait_idle(self):
        self.wait_until(lambda: self.status()["pending"] == 0, "인식이 끝나지 않았습니다.")

    def states(self):
        return {item["id"]: item["analysis"]["state"] for item in self.search(limit=200)["items"]}


class UnrecognizedCountTests(RunCase):
    def test_failed_captures_are_unrecognized_until_run(self):
        self.ocr.text = TRADE_TEXT
        self.ocr.error = RuntimeError("engine failure")
        failed = [self.upload_one() for _ in range(2)]
        self.wait_idle()
        self.assertEqual({self.states()[a["id"]] for a in failed}, {"failed"})
        self.ocr.error = None
        done = self.upload_one()
        self.wait_idle()
        self.assertEqual(self.states()[done["id"]], "done")
        self.assertEqual(self.status()["unrecognized"], 2, "unrecognized = skipped + failed")

        self.assertEqual(self.run_ok(), 2, "기본 target은 unrecognized")
        self.wait_idle()
        self.assertEqual(set(self.states().values()), {"done"})
        self.assertEqual(self.status()["unrecognized"], 0)
        self.assertEqual(self.run_ok({"target": "unrecognized"}), 0, "남은 게 없으면 0")

    def test_all_requeues_everything_but_not_what_is_already_waiting(self):
        """이미 pending인 사진은 다시 넣지 않는다. 처리 중(running)인 사진을 다시 넣는지는 계약에 없다(A76)."""
        self.ocr.text = TRADE_TEXT
        first, second = self.upload_one(), self.upload_one()
        self.wait_idle()
        self.ocr.gate = threading.Event()
        self.addCleanup(self.ocr.gate.set)
        blocked = self.upload_one()                  # 작업자가 이것을 잡고 멈춘다(running)
        self.wait_until(lambda: len(self.ocr.calls) >= 3, "작업자가 세 번째 사진을 잡지 않았습니다.")
        waiting = self.upload_one()                  # 뒤에서 기다린다(pending)
        self.assertEqual(self.states()[waiting["id"]], "pending")
        calls_before = len(self.ocr.calls)
        queued = self.run_ok({"target": "all"})
        self.assertIn(queued, (2, 3), "pending인 사진까지 다시 넣었습니다(4).")
        self.ocr.gate.set()
        self.wait_idle()
        processed = len(self.ocr.calls) - calls_before
        # 기다리던 사진 1 + 다시 넣은 사진(2 또는 3) = 처리 횟수. pending을 다시 넣었다면 한 번 더 읽는다.
        self.assertEqual(processed, 1 + queued, "pending이던 사진을 두 번 읽었습니다.")
        self.assertEqual(set(self.states().values()), {"done"})
        self.assertEqual(self.ocr.max_active, 1, "작업자는 1개")
        for asset in (first, second, blocked, waiting):
            self.assertEqual(self.states()[asset["id"]], "done")

    def test_validation_and_auth(self):
        for body in ({"target": "skipped"}, {"target": "ALL"}, {"target": 1}, {"target": None}, {"unknown": 1}, []):
            with self.subTest(str(body)):
                self.assert_error(self.run_analysis(body), 422, str(body))
        self.assert_error(self.run_analysis({}, headers={"Origin": "http://evil.example"}), 403)
        self.forget_cookies()
        self.assert_error(self.run_analysis({}), 401)


class RunKeepsUserChangesTests(RunCase):
    """다시 인식의 규칙 그대로: 사용자가 정한 값과 손댄 거래는 유지한다."""

    def test_run_all_keeps_user_values_and_touched_trades(self):
        self.ocr.text = TRADE_SCREEN_TEXT
        asset = self.upload_one()
        self.wait_idle()
        trades = {t["side"]: t for t in self.get_json("/api/trades", asset_id=asset["id"])["items"]}
        self.assertEqual(set(trades), {"buy", "sell"}, "체결 행 두 줄이 거래가 되어야 합니다(B4).")
        self.patch_ok(asset["id"], {"title": "직접 쓴 제목", "dates": ["2025-12-31"]})
        edited = self.client.patch(f"/api/trades/{trades['buy']['id']}", json={"quantity": 30}).json()
        self.assertEqual(self.client.delete(f"/api/trades/{trades['sell']['id']}").status_code, 200)

        self.assertEqual(self.run_ok({"target": "all"}), 1)
        self.wait_idle()
        stored = self.get_asset(asset["id"])
        self.assertEqual((stored["title"], stored["dates"]), ("직접 쓴 제목", ["2025-12-31"]))
        self.assertNotIn("dates", stored["analysis"]["applied"])
        after = self.get_json("/api/trades", asset_id=asset["id"])["items"]
        self.assertEqual([(t["id"], t["quantity"]) for t in after], [(edited["id"], 30)],
                         "고친 거래가 바뀌었거나 지운 거래가 되살아났습니다.")


class RunWhenRecognitionIsOffTests(MoaTestCase):
    """MOA_OCR=off(테스트 기본)에서 올린 사진은 skipped. 실행은 409이고 아무것도 바꾸지 않는다."""

    def test_409_and_unrecognized_counts_skipped(self):
        assets = [self.upload_one() for _ in range(3)]
        status = self.get_json("/api/analysis/status")
        self.assertEqual((status["enabled"], status["pending"], status["unrecognized"]), (False, 0, 3))
        for body in ({}, {"target": "all"}):
            with self.subTest(str(body)):
                self.assert_error(self.client.post("/api/analysis/run", json=body), 409)
        for asset in assets:
            self.assertEqual(self.get_asset(asset["id"])["analysis"]["state"], "skipped")


class RunAfterTurningRecognitionOnTests(MoaTestCase):
    """인식이 꺼져 있을 때 올린 캡처를, 켜고 다시 띄운 서버에서 한 번에 읽힌다(계약이 말하는 쓰임새)."""

    def test_skipped_captures_are_read_after_restart(self):
        assets = [self.upload_one() for _ in range(2)]
        self.assertEqual(self.get_json("/api/analysis/status")["unrecognized"], 2)
        self.server.close()
        import os
        os.environ["MOA_OCR"] = "auto"
        ocr = FakeOcr()
        ocr.text = TRADE_TEXT
        self.server = self.start_server(self.data_dir, ocr=ocr, sync_analysis=False)
        self.client = self.server.client
        self.assertTrue(self.login().is_success)
        status = self.get_json("/api/analysis/status")
        self.assertEqual((status["enabled"], status["unrecognized"]), (True, 2),
                         "재시작만으로 skipped 사진을 다시 읽지는 않는다(pending·running만 이어서 처리)")
        response = self.client.post("/api/analysis/run", json={})
        self.assertEqual(response.status_code, 200, response.text[:300])
        self.assertEqual(response.json(), {"queued": 2})
        deadline = time.monotonic() + POLL_SECONDS
        while time.monotonic() < deadline and self.get_json("/api/analysis/status")["pending"]:
            time.sleep(0.1)
        for asset in assets:
            stored = self.get_asset(asset["id"])
            self.assertEqual(stored["analysis"]["state"], "done")
            self.assertEqual(stored["kind"], "trade", "인식 결과가 반영되지 않았습니다.")
        self.assertEqual(self.get_json("/api/analysis/status")["unrecognized"], 0)


if __name__ == "__main__":
    import unittest

    unittest.main()
