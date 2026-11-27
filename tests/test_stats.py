"""거래 통계 계약 테스트. 기준: docs/api-contract.md "통계·보유·내보내기 › GET /api/trades/stats"(계약 101d170).

숫자는 모두 지어낸 작은 값이다(실제 캡처의 금액이 아니다). 기대값은 계약 규칙으로 손 계산해 상수로 적었다.
구현을 불러 기대값을 만들지 않는다. 사진 통계(`GET /api/stats`)는 그대로여야 한다.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from moa_testkit import MoaTestCase  # noqa: E402
from test_ledger import LedgerCase  # noqa: E402

STATS_KEYS = {
    "range", "closed", "wins", "losses", "even", "win_rate", "gross_profit", "gross_loss", "profit_factor",
    "avg_win", "avg_loss", "payoff_ratio", "return_rate", "best", "worst", "streak", "equity", "max_drawdown",
    "by_weekday", "by_instrument",
}
PHOTO_STATS_KEYS = {"assets", "instruments", "undated", "needs_review", "latest_date"}
STATS_PATH = "/api/trades/stats"
WEEKDAY_KEYS = {"weekday", "trades", "closed", "wins", "losses", "realized_pnl"}
INSTRUMENT_KEYS = {"name", "closed", "wins", "losses", "win_rate", "realized_pnl", "return_rate"}
PICK_KEYS = {"trade_id", "date", "instrument", "realized_pnl"}
EMPTY_STREAK = {"current_kind": None, "current_length": 0, "max_win": 0, "max_loss": 0}


def weekdays(**rows):
    """요일별 7줄. rows: mon=(trades, closed, wins, losses, pnl) 처럼 준 요일만 채우고 나머지는 0·null."""
    names = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
    result = []
    for index, name in enumerate(names):
        trades, closed, wins, losses, pnl = rows.get(name, (0, 0, 0, 0, None))
        result.append({"weekday": index, "trades": trades, "closed": closed, "wins": wins, "losses": losses,
                       "realized_pnl": pnl})
    return result


class StatsCase(LedgerCase):
    REQUIRES = ("trade_stats",)

    def stats(self, **params):
        query = {key.rstrip("_"): value for key, value in params.items()}
        body = self.get_json(STATS_PATH, **query)
        self.assert_stats_shape(body)
        return body

    def assert_stats_shape(self, body):
        self.assertIsInstance(body, dict)
        self.assertEqual(set(body), STATS_KEYS)
        self.assertEqual(set(body["range"]), {"from", "to", "first_date", "last_date"})
        for key in ("closed", "wins", "losses", "even"):
            self.assertIs(type(body[key]), int, key)
        for key in ("gross_profit", "gross_loss", "avg_win", "avg_loss", "max_drawdown"):
            self.assertTrue(body[key] is None or type(body[key]) is int, f"{key}={body[key]!r}는 원 단위 정수")
        for key in ("win_rate", "profit_factor", "payoff_ratio", "return_rate"):
            value = body[key]
            self.assertTrue(value is None or (type(value) in (int, float) and round(value, 4) == value),
                            f"{key}={value!r}는 소수 넷째 자리까지")
        self.assertEqual(set(body["streak"]), set(EMPTY_STREAK))
        self.assertIn(body["streak"]["current_kind"], ("win", "loss", None))
        for row in body["equity"]:
            self.assertEqual(set(row), {"date", "realized_pnl", "cumulative"})
        self.assertEqual(len(body["by_weekday"]), 7, "by_weekday는 항상 7줄")
        for row in body["by_weekday"]:
            self.assertEqual(set(row), WEEKDAY_KEYS)
        for row in body["by_instrument"]:
            self.assertEqual(set(row), INSTRUMENT_KEYS, "종목별에 계약에 없는 값")
        for key in ("best", "worst"):
            if body[key] is not None:
                self.assertEqual(set(body[key]), PICK_KEYS)

    def pick(self, trade):
        return {"trade_id": trade["id"], "date": trade["date"], "instrument": trade["instrument"],
                "realized_pnl": trade["realized_pnl"]}

    def sell(self, date, pnl, amount=None, instrument=None, **extra):
        return self.trade(date=date, side="sell", instrument=instrument, quantity=1, amount=amount,
                          realized_pnl=pnl, **extra)


# ---------------------------------------------------------------------------
# 청산 거래가 없을 때
# ---------------------------------------------------------------------------


class StatsEmptyTests(StatsCase):
    def assert_nothing_closed(self, body):
        self.assertEqual(
            {k: body[k] for k in STATS_KEYS - {"range", "by_weekday"}},
            {"closed": 0, "wins": 0, "losses": 0, "even": 0, "win_rate": None, "gross_profit": None,
             "gross_loss": None, "profit_factor": None, "avg_win": None, "avg_loss": None, "payoff_ratio": None,
             "return_rate": None, "best": None, "worst": None, "streak": EMPTY_STREAK, "equity": [],
             "max_drawdown": None, "by_instrument": []},
        )

    def test_no_trades(self):
        body = self.stats()
        self.assert_nothing_closed(body)
        self.assertEqual(body["range"], {"from": None, "to": None, "first_date": None, "last_date": None})
        self.assertEqual(body["by_weekday"], weekdays())

    def test_buys_and_sells_without_pnl_are_not_closed_trades(self):
        """청산 거래 = 실현손익이 적힌 매도. 0을 늘어놓지 않고 null."""
        self.trade(date="2026-02-02", side="buy", instrument="기아", quantity=2, amount=200)
        self.trade(date="2026-02-03", side="sell", instrument="기아", quantity=1, amount=150)
        body = self.stats()
        self.assert_nothing_closed(body)
        self.assertEqual(body["range"], {"from": None, "to": None, "first_date": "2026-02-02",
                                         "last_date": "2026-02-03"})
        self.assertEqual(body["by_weekday"], weekdays(mon=(1, 0, 0, 0, None), tue=(1, 0, 0, 0, None)))

    def test_profit_summary_photos_are_not_trades(self):
        self.make_asset(kind="profit", text="총실현손익 999", dates=["2026-02-02"], status="confirmed")
        self.assert_nothing_closed(self.stats())


# ---------------------------------------------------------------------------
# 기본 묶음: 손 계산
# ---------------------------------------------------------------------------


class StatsTests(StatsCase):
    """지어낸 거래 10건(만든 순서대로). 요일: 02-02·02-09 월, 02-03·02-10 화, 02-04 수, 02-05 목, 02-06 금.

    B1 02-02 기아   buy  수량10 금액1000
    C1 02-03 기아   sell 금액600  손익+100
    C2 02-04 현대차 sell 금액300  손익-50
    C3 02-04 기아   sell 금액450  손익-50          (같은 날 두 번째 손실)
    C4 02-05 현대차 sell 금액null 손익+200         (금액 없음 → 수익률에서 빠짐)
    C5 02-06 (없음) sell 금액100  손익0            (even)
    C6 02-09 기아   sell 금액500  손익+200
    N1 02-09 현대차 sell 금액null 손익null         (청산 거래 아님)
    B2 02-10 기아   buy  금액100                   (확인 전)
    C7 02-10 현대차 sell 금액270  손익+20          (확인 전)
    """

    def setUp(self):
        super().setUp()
        self.b1 = self.trade(date="2026-02-02", side="buy", instrument="기아", quantity=10, amount=1000)
        self.c1 = self.sell("2026-02-03", 100, 600, "기아")
        self.c2 = self.sell("2026-02-04", -50, 300, "현대차")
        self.c3 = self.sell("2026-02-04", -50, 450, "기아")
        self.c4 = self.sell("2026-02-05", 200, None, "현대차")
        self.c5 = self.sell("2026-02-06", 0, 100, None)
        self.c6 = self.sell("2026-02-09", 200, 500, "기아")
        self.n1 = self.trade(date="2026-02-09", side="sell", instrument="현대차", quantity=1)
        self.b2 = self.trade(date="2026-02-10", side="buy", instrument="기아", quantity=1, amount=100,
                             status="needs_review")
        self.c7 = self.sell("2026-02-10", 20, 270, "현대차", status="needs_review")

    def test_counts_and_ratios(self):
        body = self.stats()
        self.assertEqual(body["range"], {"from": None, "to": None, "first_date": "2026-02-02",
                                         "last_date": "2026-02-10"})
        self.assertEqual(
            {k: body[k] for k in ("closed", "wins", "losses", "even", "win_rate", "gross_profit", "gross_loss",
                                  "profit_factor", "avg_win", "avg_loss", "payoff_ratio", "return_rate")},
            {"closed": 7, "wins": 4, "losses": 2, "even": 1,
             "win_rate": 0.6667,          # 4 ÷ (4+2), even은 분모에서 빠진다
             "gross_profit": 520,         # 100+200+200+20
             "gross_loss": -100,          # 부호 유지
             "profit_factor": 5.2,        # 520 ÷ 100
             "avg_win": 130, "avg_loss": -50,
             "payoff_ratio": 2.6,         # 130 ÷ 50
             "return_rate": 0.11},        # 220 ÷ 2000 (C4는 금액이 없어 빠짐)
        )

    def test_best_and_worst_take_the_earlier_on_ties(self):
        body = self.stats()
        self.assertEqual(body["best"], self.pick(self.c4), "+200이 둘이면 앞선 C4")
        self.assertEqual(body["worst"], self.pick(self.c2), "같은 날 -50이 둘이면 먼저 만든 C2")

    def test_streak_skips_even(self):
        """순서: W L L W (E) W W. even은 연속을 끊지 않는다."""
        self.assertEqual(self.stats()["streak"],
                         {"current_kind": "win", "current_length": 3, "max_win": 3, "max_loss": 2})

    def test_equity_and_drawdown(self):
        body = self.stats()
        self.assertEqual(body["equity"], [
            {"date": "2026-02-03", "realized_pnl": 100, "cumulative": 100},
            {"date": "2026-02-04", "realized_pnl": -100, "cumulative": 0},
            {"date": "2026-02-05", "realized_pnl": 200, "cumulative": 200},
            {"date": "2026-02-06", "realized_pnl": 0, "cumulative": 200},
            {"date": "2026-02-09", "realized_pnl": 200, "cumulative": 400},
            {"date": "2026-02-10", "realized_pnl": 20, "cumulative": 420},
        ])
        self.assertEqual(body["max_drawdown"], -100, "최고점 100에서 0으로")

    def test_by_weekday(self):
        self.assertEqual(self.stats()["by_weekday"], weekdays(
            mon=(3, 1, 1, 0, 200),       # B1, C6, N1
            tue=(3, 2, 2, 0, 120),       # C1, B2, C7
            wed=(2, 2, 0, 2, -100),
            thu=(1, 1, 1, 0, 200),
            fri=(1, 1, 0, 0, 0),         # even만 있으면 합계는 null이 아니라 0
        ))

    def test_by_instrument(self):
        self.assertEqual(self.stats()["by_instrument"], [
            # 기아: +100 -50 +200. 수익률 250 ÷ (500+500+300)
            {"name": "기아", "closed": 3, "wins": 2, "losses": 1, "win_rate": 0.6667, "realized_pnl": 250,
             "return_rate": 0.1923},
            # 현대차: -50 +200(금액 없음) +20. 수익률 (-50+20) ÷ (350+250)
            {"name": "현대차", "closed": 3, "wins": 2, "losses": 1, "win_rate": 0.6667, "realized_pnl": 170,
             "return_rate": -0.05},
            # 종목 없음은 맨 뒤 한 줄. even만 있으면 승률 null, 수익률 0 ÷ 100
            {"name": None, "closed": 1, "wins": 0, "losses": 0, "win_rate": None, "realized_pnl": 0,
             "return_rate": 0},
        ])

    def test_scope_confirmed(self):
        """B2·C7(확인 전)을 뺀다. 순서: W L L W (E) W."""
        body = self.stats(scope="confirmed")
        self.assertEqual(body["range"]["last_date"], "2026-02-10", "first/last_date는 scope와 무관")
        self.assertEqual(
            {k: body[k] for k in ("closed", "wins", "losses", "even", "win_rate", "gross_profit", "gross_loss",
                                  "profit_factor", "avg_win", "avg_loss", "payoff_ratio", "return_rate", "streak",
                                  "max_drawdown")},
            {"closed": 6, "wins": 3, "losses": 2, "even": 1, "win_rate": 0.6,
             "gross_profit": 500, "gross_loss": -100, "profit_factor": 5.0,
             "avg_win": 167,              # 500 ÷ 3 = 166.67
             "avg_loss": -50,
             "payoff_ratio": 3.3333,      # 반올림 전 평균끼리: 166.67 ÷ 50 (167 ÷ 50 = 3.34가 아니다)
             "return_rate": 0.1143,       # 200 ÷ 1750
             "streak": {"current_kind": "win", "current_length": 2, "max_win": 2, "max_loss": 2},
             "max_drawdown": -100},
        )
        self.assertEqual([row["date"] for row in body["equity"]],
                         ["2026-02-03", "2026-02-04", "2026-02-05", "2026-02-06", "2026-02-09"])
        self.assertEqual(body["by_weekday"][1], {"weekday": 1, "trades": 1, "closed": 1, "wins": 1, "losses": 0,
                                                 "realized_pnl": 100})
        self.assertEqual(body["by_instrument"][1], {"name": "현대차", "closed": 2, "wins": 1, "losses": 1,
                                                    "win_rate": 0.5, "realized_pnl": 150, "return_rate": -0.1429})
        self.assertEqual(self.stats(scope="all")["closed"], 7)

    def test_period_includes_both_ends_and_cumulative_starts_at_the_first_day(self):
        """02-04~02-06: L L W (E). 범위 첫날부터 손실이라 낙폭이 시작값 0에서 잡힌다."""
        body = self.stats(from_="2026-02-04", to="2026-02-06")
        self.assertEqual(body["range"], {"from": "2026-02-04", "to": "2026-02-06", "first_date": "2026-02-02",
                                         "last_date": "2026-02-10"})
        self.assertEqual(
            {k: body[k] for k in ("closed", "wins", "losses", "even", "win_rate", "gross_profit", "gross_loss",
                                  "profit_factor", "avg_win", "avg_loss", "payoff_ratio", "return_rate")},
            {"closed": 4, "wins": 1, "losses": 2, "even": 1, "win_rate": 0.3333, "gross_profit": 200,
             "gross_loss": -100, "profit_factor": 2.0, "avg_win": 200, "avg_loss": -50, "payoff_ratio": 4.0,
             "return_rate": -0.1053},     # -100 ÷ (350+500+100)
        )
        self.assertEqual(body["equity"], [
            {"date": "2026-02-04", "realized_pnl": -100, "cumulative": -100},
            {"date": "2026-02-05", "realized_pnl": 200, "cumulative": 100},
            {"date": "2026-02-06", "realized_pnl": 0, "cumulative": 100},
        ])
        self.assertEqual(body["max_drawdown"], -100)
        self.assertEqual(body["streak"], {"current_kind": "win", "current_length": 1, "max_win": 1, "max_loss": 2})
        self.assertEqual((body["best"], body["worst"]), (self.pick(self.c4), self.pick(self.c2)))
        self.assertEqual(body["by_weekday"], weekdays(
            wed=(2, 2, 0, 2, -100), thu=(1, 1, 1, 0, 200), fri=(1, 1, 0, 0, 0)))
        single = self.stats(from_="2026-02-05", to="2026-02-05")
        self.assertEqual((single["closed"], single["best"], single["worst"]),
                         (1, self.pick(self.c4), self.pick(self.c4)))
        self.assertEqual(self.stats(from_="2026-02-11")["closed"], 0)

    def test_stats_follow_edits(self):
        self.assertEqual(self.patch_trade(self.c4["id"], {"amount": 400}).status_code, 200)
        # C4가 수익률에 들어온다: Σ손익 220+200 = 420, Σ(금액-손익) 2000+(400-200) = 2200
        self.assertEqual(self.stats()["return_rate"], 0.1909)
        self.assertEqual(self.client.delete(f"/api/trades/{self.c2['id']}").status_code, 200)
        body = self.stats()
        self.assertEqual((body["losses"], body["gross_loss"], body["worst"]), (1, -50, self.pick(self.c3)))
        self.assertEqual(self.patch_trade(self.c3["id"], {"realized_pnl": None}).status_code, 200)
        body = self.stats()
        self.assertEqual((body["closed"], body["losses"], body["gross_loss"], body["avg_loss"]), (5, 0, None, None))
        self.assertIsNone(body["profit_factor"])


# ---------------------------------------------------------------------------
# 경계
# ---------------------------------------------------------------------------


class StatsBoundaryTests(StatsCase):
    def test_only_wins(self):
        a = self.sell("2026-02-02", 30, 130, "기아")
        b = self.sell("2026-02-03", 10, 60, "기아")
        body = self.stats()
        self.assertEqual(
            {k: body[k] for k in STATS_KEYS - {"range", "by_weekday", "by_instrument", "equity"}},
            {"closed": 2, "wins": 2, "losses": 0, "even": 0, "win_rate": 1.0, "gross_profit": 40,
             "gross_loss": None, "profit_factor": None, "avg_win": 20, "avg_loss": None, "payoff_ratio": None,
             "return_rate": 0.2667,       # 40 ÷ (100+50)
             "best": self.pick(a), "worst": self.pick(b),
             "streak": {"current_kind": "win", "current_length": 2, "max_win": 2, "max_loss": 0},
             "max_drawdown": 0},          # 내려간 적이 없으면 0(null 아님)
        )
        self.assertEqual(body["equity"], [{"date": "2026-02-02", "realized_pnl": 30, "cumulative": 30},
                                          {"date": "2026-02-03", "realized_pnl": 10, "cumulative": 40}])

    def test_only_losses(self):
        a = self.sell("2026-02-02", -30, 70, "기아")
        b = self.sell("2026-02-03", -20, 80, "기아")
        body = self.stats()
        self.assertEqual(
            {k: body[k] for k in STATS_KEYS - {"range", "by_weekday", "by_instrument", "equity"}},
            {"closed": 2, "wins": 0, "losses": 2, "even": 0, "win_rate": 0.0, "gross_profit": None,
             "gross_loss": -50, "profit_factor": None, "avg_win": None, "avg_loss": -25, "payoff_ratio": None,
             "return_rate": -0.25,        # -50 ÷ (100+100)
             "best": self.pick(b), "worst": self.pick(a),
             "streak": {"current_kind": "loss", "current_length": 2, "max_win": 0, "max_loss": 2},
             "max_drawdown": -50},        # 첫 거래부터 손실: 시작값 0에서 -50까지
        )
        self.assertEqual(body["by_instrument"], [
            {"name": "기아", "closed": 2, "wins": 0, "losses": 2, "win_rate": 0.0, "realized_pnl": -50,
             "return_rate": -0.25},
        ])

    def test_only_even(self):
        a = self.sell("2026-02-02", 0, 100, "기아")
        self.sell("2026-02-03", 0, 50, "기아")
        body = self.stats()
        self.assertEqual(
            {k: body[k] for k in STATS_KEYS - {"range", "by_weekday", "by_instrument", "equity"}},
            {"closed": 2, "wins": 0, "losses": 0, "even": 2, "win_rate": None, "gross_profit": None,
             "gross_loss": None, "profit_factor": None, "avg_win": None, "avg_loss": None, "payoff_ratio": None,
             "return_rate": 0, "best": self.pick(a), "worst": self.pick(a), "streak": EMPTY_STREAK,
             "max_drawdown": 0},
        )
        self.assertEqual(body["equity"], [{"date": "2026-02-02", "realized_pnl": 0, "cumulative": 0},
                                          {"date": "2026-02-03", "realized_pnl": 0, "cumulative": 0}])

    def test_averages_round_half_away_from_zero(self):
        """평균은 원 단위 정수, 0.5는 0에서 먼 쪽(2.5 → 3, -2.5 → -3). 손익비는 반올림 전 평균끼리(2.5 ÷ 2.5).
        금액 있는 매도가 없으면 수익률 null."""
        self.sell("2026-02-02", 2)
        self.sell("2026-02-03", -2)
        self.sell("2026-02-04", 3)
        last = self.sell("2026-02-05", -3)
        body = self.stats()
        self.assertEqual(
            {k: body[k] for k in ("avg_win", "avg_loss", "payoff_ratio", "profit_factor", "return_rate",
                                  "max_drawdown", "streak", "worst")},
            {"avg_win": 3, "avg_loss": -3, "payoff_ratio": 1.0, "profit_factor": 1.0, "return_rate": None,
             "max_drawdown": -3,          # 누적 2, 0, 3, 0: 최고점 3에서 0
             "streak": {"current_kind": "loss", "current_length": 1, "max_win": 1, "max_loss": 1},
             "worst": self.pick(last)},
        )

    def test_return_rate_is_null_when_the_base_is_not_positive(self):
        self.sell("2026-02-02", 50, 50, "기아")    # 금액 - 손익 = 0
        self.sell("2026-02-03", 50, 30, "기아")    # 금액 - 손익 = -20
        body = self.stats()
        self.assertIsNone(body["return_rate"])
        self.assertIsNone(body["by_instrument"][0]["return_rate"])
        self.assertEqual(body["gross_profit"], 100)

    def test_unconfirmed_only_with_scope_confirmed(self):
        self.sell("2026-02-02", 10, 20, "기아", status="needs_review")
        self.assertEqual(self.stats()["closed"], 1)
        body = self.stats(scope="confirmed")
        self.assertEqual((body["closed"], body["win_rate"], body["equity"], body["max_drawdown"]), (0, None, [], None))
        self.assertEqual(body["range"]["first_date"], "2026-02-02")

    def test_drawdown_is_measured_per_day(self):
        """계약 101d170: 낙폭은 날짜 단위. 같은 날 +100 뒤 -150이면 그날 -50으로 본다(거래 단위면 -150)."""
        self.sell("2026-02-02", 100)
        self.sell("2026-02-02", -150)
        self.sell("2026-02-03", 80)
        body = self.stats()
        self.assertEqual(body["equity"], [{"date": "2026-02-02", "realized_pnl": -50, "cumulative": -50},
                                          {"date": "2026-02-03", "realized_pnl": 80, "cumulative": 30}])
        self.assertEqual(body["max_drawdown"], -50)

    def test_ratios_round_half_away_from_zero(self):
        """계약 101d170: 비율도 0.5를 0에서 먼 쪽으로. 1 ÷ 32 = 0.03125는 정확히 반이다
        (은행가 반올림이면 0.0312, 계약은 0.0313)."""
        self.sell("2026-02-02", 1, 33, "기아")      # 1 ÷ (33-1)
        self.sell("2026-02-03", -1, 31, "현대차")   # -1 ÷ (31+1)
        body = self.stats(to="2026-02-02")
        self.assertEqual((body["return_rate"], body["by_instrument"][0]["return_rate"]), (0.0313, 0.0313))
        body = self.stats(from_="2026-02-03")
        self.assertEqual((body["return_rate"], body["by_instrument"][0]["return_rate"]), (-0.0313, -0.0313))

    def test_invalid_query_is_422(self):
        for params in ({"from": "2026-02-30"}, {"to": "2026/03/01"}, {"scope": "auto"}, {"scope": "CONFIRMED"}):
            with self.subTest(str(params)):
                self.assert_error(self.client.get(STATS_PATH, params=params), 422, str(params))

    def test_needs_login(self):
        self.forget_cookies()
        self.assert_error(self.client.get(STATS_PATH), 401)


class PhotoStatsUnchangedTests(MoaTestCase):
    """계약 101d170: 사진 통계 GET /api/stats는 거래 통계와 다른 경로이고 그대로다."""

    REQUIRES = ("trade_stats",)

    def test_photo_stats_keep_their_shape_with_trades(self):
        self.make_asset(dates=["2026-02-02"], instruments=["기아"])
        response = self.client.post("/api/trades", json={"date": "2026-03-01", "side": "sell", "instrument": "현대차",
                                                         "realized_pnl": 10})
        self.assertEqual(response.status_code, 200, response.text[:300])
        body = self.get_json("/api/stats")
        self.assertEqual(set(body), PHOTO_STATS_KEYS)
        self.assertEqual((body["assets"], body["instruments"], body["latest_date"]), (1, 1, "2026-02-02"),
                         "사진 통계에 거래가 섞였습니다.")


if __name__ == "__main__":
    import unittest

    unittest.main()
