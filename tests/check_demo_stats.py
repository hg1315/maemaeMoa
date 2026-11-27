"""실자료 통계 대조 도구 (R5 4번). unittest가 모으지 않는 이름이다(test_로 시작하지 않는다).

정답표(`.demo/trades_truth.json`, Git 밖, 실제 금액이 들어 있다)에서 계약 "GET /api/trades/stats" 규칙으로 기대값을
직접 계산하고, 데모 서버의 `/api/trades/stats`와 대조한다. **출력에는 건수·날짜·종목·일치 여부만 쓰고 금액은 쓰지
않는다.** 이 파일에도 실제 값은 없다.

    # 기대값의 건수만 보기
    .\\.venv\\Scripts\\python.exe tests\\check_demo_stats.py
    # 데모 서버와 대조(계정은 환경 변수로만 받는다. 출력·파일에 남기지 않는다)
    $env:MOA_DEMO_USER='...'; $env:MOA_DEMO_PASSWORD='...'
    .\\.venv\\Scripts\\python.exe tests\\check_demo_stats.py --server http://127.0.0.1:8780
"""

import argparse
import json
import os
import sys
from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from fractions import Fraction
from pathlib import Path

DEFAULT_TRUTH = Path(r"D:\project\maemae-moa-claude\.demo\trades_truth.json")
MONEY_KEYS = ("gross_profit", "gross_loss", "avg_win", "avg_loss", "max_drawdown")
RATIO_KEYS = ("win_rate", "profit_factor", "payoff_ratio", "return_rate")
COUNT_KEYS = ("closed", "wins", "losses", "even")


def _round_half_away(value, places):
    """계약 101d170: 반올림은 모두 0.5를 0에서 먼 쪽으로. value는 Fraction."""
    exponent = Decimal(1).scaleb(-places)
    magnitude = (Decimal(abs(value.numerator)) / Decimal(value.denominator)).quantize(exponent, ROUND_HALF_UP)
    return magnitude * (-1 if value < 0 else 1)


def _ratio(numerator, denominator):
    if denominator == 0:
        return None
    return float(_round_half_away(Fraction(numerator) / Fraction(denominator), 4))


def _average(values):
    return None if not values else int(_round_half_away(Fraction(sum(values), len(values)), 0))


def expected_stats(trades):
    """trades: 정답표 행(같은 날은 파일 순서를 만든 순서로 본다). 계약 문장대로 계산한다."""
    rows = [dict(row, _order=index) for index, row in enumerate(trades)]
    closed = sorted((r for r in rows if r["side"] == "sell" and r["realized_pnl"] is not None),
                    key=lambda r: (r["date"], r["_order"]))
    pnl = [r["realized_pnl"] for r in closed]
    wins = [p for p in pnl if p > 0]
    losses = [p for p in pnl if p < 0]
    result = {"closed": len(closed), "wins": len(wins), "losses": len(losses), "even": pnl.count(0)}
    result["win_rate"] = _ratio(len(wins), len(wins) + len(losses))
    result["gross_profit"] = sum(wins) if wins else None
    result["gross_loss"] = sum(losses) if losses else None
    result["profit_factor"] = (None if result["gross_profit"] is None or result["gross_loss"] is None
                               else _ratio(result["gross_profit"], -result["gross_loss"]))
    result["avg_win"], result["avg_loss"] = _average(wins), _average(losses)
    result["payoff_ratio"] = (None if not wins or not losses   # 반올림 전 평균끼리(계약 101d170)
                              else _ratio(Fraction(sum(wins), len(wins)), Fraction(-sum(losses), len(losses))))
    with_amount = [r for r in closed if r["amount"] is not None]
    base = sum(r["amount"] - r["realized_pnl"] for r in with_amount)
    result["return_rate"] = None if base <= 0 else _ratio(sum(r["realized_pnl"] for r in with_amount), base)
    result["best_date"] = result["worst_date"] = None
    if closed:
        result["best_date"] = next(r["date"] for r in closed if r["realized_pnl"] == max(pnl))
        result["worst_date"] = next(r["date"] for r in closed if r["realized_pnl"] == min(pnl))
    kinds = ["win" if p > 0 else "loss" for p in pnl if p != 0]
    current_kind, length, max_win, max_loss = None, 0, 0, 0
    for kind in kinds:
        length = length + 1 if kind == current_kind else 1
        current_kind = kind
        if kind == "win":
            max_win = max(max_win, length)
        else:
            max_loss = max(max_loss, length)
    result["streak"] = {"current_kind": current_kind, "current_length": length if current_kind else 0,
                        "max_win": max_win, "max_loss": max_loss}
    per_day = {}
    for r in closed:
        per_day[r["date"]] = per_day.get(r["date"], 0) + r["realized_pnl"]
    cumulative = peak = drawdown = 0
    for day in sorted(per_day):
        cumulative += per_day[day]
        peak = max(peak, cumulative)
        drawdown = min(drawdown, cumulative - peak)
    result["equity_days"] = sorted(per_day)
    result["max_drawdown"] = drawdown if per_day else None
    result["by_weekday"] = []
    for weekday in range(7):
        day_rows = [r for r in rows if date.fromisoformat(r["date"]).weekday() == weekday]
        day_closed = [r for r in closed if date.fromisoformat(r["date"]).weekday() == weekday]
        result["by_weekday"].append({
            "weekday": weekday, "trades": len(day_rows), "closed": len(day_closed),
            "wins": sum(1 for r in day_closed if r["realized_pnl"] > 0),
            "losses": sum(1 for r in day_closed if r["realized_pnl"] < 0),
        })
    groups = {}
    for r in closed:
        groups.setdefault(r["instrument"], []).append(r)
    result["by_instrument"] = []
    for name, group in groups.items():
        w = sum(1 for r in group if r["realized_pnl"] > 0)
        l = sum(1 for r in group if r["realized_pnl"] < 0)
        result["by_instrument"].append({"name": name, "closed": len(group), "wins": w, "losses": l,
                                        "win_rate": _ratio(w, w + l)})
    return result


def print_counts(expected):
    print("청산 거래", expected["closed"], "| 승", expected["wins"], "패", expected["losses"], "무", expected["even"],
          "| 승률", expected["win_rate"])
    print("연속", expected["streak"])
    print("손익 곡선 날 수", len(expected["equity_days"]), expected["equity_days"])
    print("최고·최저 거래 날짜", expected["best_date"], expected["worst_date"])
    print("요일별(거래·청산·승·패)", [(w["weekday"], w["trades"], w["closed"], w["wins"], w["losses"])
                                 for w in expected["by_weekday"]])
    print("종목별(이름·청산·승·패·승률)", [(i["name"], i["closed"], i["wins"], i["losses"], i["win_rate"])
                                   for i in expected["by_instrument"]])
    print("금액이 있는 값(값은 출력하지 않음):", [k for k in MONEY_KEYS if expected[k] is not None])


def compare(expected, server):
    import httpx

    user, password = os.environ.get("MOA_DEMO_USER"), os.environ.get("MOA_DEMO_PASSWORD")
    if not user or not password:
        sys.exit("MOA_DEMO_USER·MOA_DEMO_PASSWORD 환경 변수가 필요합니다.")
    with httpx.Client(base_url=server, timeout=30) as client:
        login = client.post("/api/auth/login", json={"username": user, "password": password})
        if login.status_code != 200:
            sys.exit(f"로그인 실패: {login.status_code}")
        actual = client.get("/api/trades/stats").json()
    if "closed" not in actual:
        sys.exit("서버에 /api/trades/stats가 없습니다(L2 미병합).")
    rows = []
    for key in COUNT_KEYS + RATIO_KEYS + MONEY_KEYS:
        rows.append((key, actual.get(key) == expected[key]))
    rows.append(("streak", actual.get("streak") == expected["streak"]))
    rows.append(("equity 날짜", [e["date"] for e in actual.get("equity", [])] == expected["equity_days"]))
    rows.append(("best 날짜", (actual.get("best") or {}).get("date") == expected["best_date"]))
    rows.append(("worst 날짜", (actual.get("worst") or {}).get("date") == expected["worst_date"]))
    weekday = [{k: w[k] for k in ("weekday", "trades", "closed", "wins", "losses")} for w in actual.get("by_weekday", [])]
    rows.append(("by_weekday 건수", weekday == expected["by_weekday"]))
    by_instrument = sorted(((i["name"] or ""), i["closed"], i["wins"], i["losses"], i["win_rate"])
                           for i in actual.get("by_instrument", []))
    wanted = sorted(((i["name"] or ""), i["closed"], i["wins"], i["losses"], i["win_rate"])
                    for i in expected["by_instrument"])
    rows.append(("by_instrument 건수·승률", by_instrument == wanted))
    for label, ok in rows:
        print(f"{label}: {'일치' if ok else '불일치'}")
    return all(ok for _, ok in rows)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--truth", type=Path, default=DEFAULT_TRUTH)
    parser.add_argument("--server")
    args = parser.parse_args()
    trades = json.loads(args.truth.read_text(encoding="utf-8"))
    expected = expected_stats(trades)
    print("정답표 거래", len(trades), "건")
    print_counts(expected)
    if args.server:
        sys.exit(0 if compare(expected, args.server) else 1)


if __name__ == "__main__":
    main()
