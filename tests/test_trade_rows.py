"""자동 인식으로 거래 만들기 계약 테스트. 기준: docs/api-contract.md "거래와 대시보드 › 자동 인식으로 거래 만들기".

가짜 OCR이 체결 내역 화면처럼 보이는 글자(지어낸 숫자)를 돌려준다. 행 모양은 실제 체결 화면을 따른다(A61).
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from moa_testkit import TRADE_SCREEN_TEXT, has_feature, requires  # noqa: E402
from test_analysis import AnalysisCase  # noqa: E402

BUY = {"date": "2026-01-29", "instrument": "기아", "side": "buy", "quantity": 3, "price": 100, "amount": 300,
       "realized_pnl": None}
SELL = {"date": "2026-01-28", "instrument": "기아", "side": "sell", "quantity": 2, "price": 200, "amount": 400,
        "realized_pnl": 50}
VALUES = ("date", "instrument", "side", "quantity", "price", "amount", "realized_pnl")


def values(trade):
    return {key: trade[key] for key in VALUES}


def screen(*rows):
    head = TRADE_SCREEN_TEXT.split("\n")[:4]
    return "\n".join(head + [line for row in rows for line in row])


class TradeRowCase(AnalysisCase):
    REQUIRES = ("analysis", "trade_rows")

    def asset_trades(self, asset_id):
        return self.get_json("/api/trades", asset_id=asset_id, limit=500)["items"]

    def reanalyze(self, asset_id, text):
        self.ocr.text = text
        response = self.client.post(f"/api/assets/{asset_id}/analyze")
        self.assertEqual(response.status_code, 200, response.text[:300])
        asset = self.get_asset(asset_id)
        self.assertEqual(asset["analysis"]["state"], "done")
        return asset


class TradeRowTests(TradeRowCase):
    def test_rows_become_auto_trades_for_review(self):
        asset = self.analyzed(TRADE_SCREEN_TEXT)
        trades = self.asset_trades(asset["id"])
        self.assertCountEqual([values(t) for t in trades], [BUY, SELL])
        for trade in trades:
            self.assertEqual((trade["source"], trade["status"], trade["asset_id"]), ("auto", "needs_review", asset["id"]))
            self.assertEqual(trade["return_rate"], 0.1429 if trade["side"] == "sell" else None)
        analysis = asset["analysis"]
        self.assertIn("trades", analysis["applied"])
        self.assertCountEqual([{key: row.get(key) for key in VALUES} for row in analysis["suggested"]["trades"]],
                              [BUY, SELL], "suggested.trades에 같은 내용")
        if has_feature("skipped_rows"):
            self.assertEqual(analysis["suggested"]["skipped_rows"], 0)

    def test_inconsistent_or_garbled_rows_are_not_made(self):
        """단가×수량과 금액이 수량 이상 어긋나거나 숫자에 다른 글자가 섞인 행은 만들지 않는다."""
        text = screen(
            ["2026.01.29 100 3 300", "매수 100 3 -"],
            ["2026.01.27 100 3 310", "매수 100 6 -"],     # |300 - 310| = 10 ≥ 3
            ["2026.01.26 1O0 3 300", "매수 100 9 -"],     # 숫자에 영문 O
            ["2026.01.25 100 3 302", "매수 100 12 -"],    # |300 - 302| = 2 < 3 → 만든다
        )
        asset = self.analyzed(text)
        made = sorted(values(t)["date"] for t in self.asset_trades(asset["id"]))
        self.assertEqual(made, ["2026-01-25", "2026-01-29"])
        if has_feature("skipped_rows"):
            self.assertEqual(asset["analysis"]["suggested"]["skipped_rows"], 2)

    def test_pnl_needs_a_matching_rate_and_sign(self):
        text = screen(
            ["2026.01.28 200 2 400", "매도 - 0 50(14.29%)"],      # 맞음
            ["2026.01.27 200 2 400", "매도 - 0 50(3.00%)"],       # 수익률이 어긋남 → 손익 null
            ["2026.01.26 200 2 400", "매도 - 0 50(-14.29%)"],     # 부호가 어긋남 → 손익 null
        )
        asset = self.analyzed(text)
        pnl = {t["date"]: t["realized_pnl"] for t in self.asset_trades(asset["id"])}
        self.assertEqual(pnl, {"2026-01-28": 50, "2026-01-27": None, "2026-01-26": None})

    def test_rows_without_a_year_are_not_made(self):
        text = screen(["1/29 100 3 300", "매수 100 3 -"], ["01.28 200 2 400", "매도 - 0 50(14.29%)"])
        asset = self.analyzed(text)
        self.assertEqual(self.asset_trades(asset["id"]), [])

    def test_reanalysis_replaces_only_untouched_auto_trades(self):
        asset = self.analyzed(TRADE_SCREEN_TEXT)
        before = {t["side"]: t for t in self.asset_trades(asset["id"])}
        self.reanalyze(asset["id"], screen(["2026.01.29 100 4 400", "매수 100 4 -"],
                                           ["2026.01.28 200 2 400", "매도 - 0 50(14.29%)"]))
        after = self.asset_trades(asset["id"])
        self.assertCountEqual([values(t) for t in after],
                              [{**BUY, "quantity": 4, "amount": 400}, SELL], "같은 행이 두 번 생겼거나 바뀌지 않았습니다.")
        # Lead 알림(2026-11-28, B4 확정 규칙): 다시 인식해도 같은 행의 거래 id는 그대로. 계약 문구에는 아직 없다(C-4).
        self.assertEqual({t["side"]: t["id"] for t in after}, {side: t["id"] for side, t in before.items()})

    def test_reanalysis_keeps_edited_and_confirmed_trades(self):
        asset = self.analyzed(TRADE_SCREEN_TEXT)
        trades = {t["side"]: t for t in self.asset_trades(asset["id"])}
        edited = self.client.patch(f"/api/trades/{trades['buy']['id']}", json={"quantity": 30}).json()
        self.assertEqual(self.client.post("/api/trades/confirm", json={"ids": [trades["sell"]["id"]]}).json(),
                         {"updated": 1})
        self.reanalyze(asset["id"], TRADE_SCREEN_TEXT)
        after = {t["id"]: t for t in self.asset_trades(asset["id"])}
        self.assertEqual(len(after), 2, "사용자가 손댄 행을 또 만들었습니다.")
        self.assertEqual(after[edited["id"]]["quantity"], 30)
        self.assertEqual(after[trades["sell"]["id"]]["status"], "confirmed")

    @requires("auto_trade_tombstone")
    def test_deleted_auto_trade_is_not_recreated(self):
        """계약 68037aa: 사용자가 지운 자동 거래도 다시 만들지 않는다."""
        asset = self.analyzed(TRADE_SCREEN_TEXT)
        trades = {t["side"]: t for t in self.asset_trades(asset["id"])}
        self.assertEqual(self.client.delete(f"/api/trades/{trades['buy']['id']}").status_code, 200)
        self.reanalyze(asset["id"], TRADE_SCREEN_TEXT)
        self.assertEqual([values(t) for t in self.asset_trades(asset["id"])], [SELL])
        self.reanalyze(asset["id"], TRADE_SCREEN_TEXT)
        self.assertEqual([values(t) for t in self.asset_trades(asset["id"])], [SELL], "두 번째 재인식에서 되살아났습니다.")


# 갤럭시 전체 화면 캡처에서 함께 읽히는 줄들(지어낸 값). 체결 내역 화면에는 열 머리글 위에
# "2025.11.28 ~ 2026.11.28" 같은 조회기간 줄이 있다. 날짜로 시작하지만 거래 행이 아니다(B10).
STATUS_BAR = ["12:01 LTE 85%", "< 체결내역"]
TABS = ["주문 체결 잔고"]
BOTTOM = ["홈 관심 현재가 주문 잔고 메뉴", "||| O <"]
HEADERS = TRADE_SCREEN_TEXT.split("\n")[2:4]
ROWS = TRADE_SCREEN_TEXT.split("\n")[4:]


def full_screen(period, top=(), bottom=()):
    return "\n".join([*top, "체결 내역", "기아", *TABS, period, *HEADERS, *ROWS, *bottom])


class FullScreenTests(TradeRowCase):
    """계약 "자동 인식으로 거래 만들기": 날짜·매수/매도가 읽히고 단가·수량·금액이 맞는 행은 거래가 된다.
    화면의 다른 줄(조회기간·상태 표시줄·탭)이 있다고 맞는 행을 버리면 안 되고, 그 줄이 거래나 '읽지 못한 행'이 되어도 안 된다.
    """

    def assert_rows_read(self, text):
        asset = self.analyzed(text)
        trades = self.asset_trades(asset["id"])
        self.assertCountEqual([values(t) for t in trades], [BUY, SELL], f"맞는 체결 행을 버렸거나 다른 줄을 거래로 만들었습니다:\n{text}")
        if has_feature("skipped_rows"):
            self.assertEqual(asset["analysis"]["suggested"]["skipped_rows"], 0, "조회기간 줄을 읽지 못한 거래 행으로 셌습니다.")
        return asset

    def test_period_line_above_headers(self):
        self.assert_rows_read(full_screen("2025.11.28 ~ 2026.11.28"))

    def test_period_line_without_spaces(self):
        self.assert_rows_read(full_screen("2025.11.28~2026.11.28"))

    def test_period_line_with_label(self):
        self.assert_rows_read(full_screen("조회기간 2025.11.28 ~ 2026.11.28"))

    def test_period_ending_on_a_trade_date(self):
        """조회기간 끝 날짜가 체결일과 같아도 그 줄은 거래가 아니다."""
        self.assert_rows_read(full_screen("2025.12.29 ~ 2026.01.29"))

    def test_whole_galaxy_screen(self):
        """상태 표시줄(시각·배터리)·앱 머리줄·탭·하단 탭·내비게이션 막대까지 읽힌 전체 화면."""
        self.assert_rows_read(full_screen("2025.11.28 ~ 2026.11.28", top=STATUS_BAR, bottom=BOTTOM))


if __name__ == "__main__":
    import unittest

    unittest.main()
