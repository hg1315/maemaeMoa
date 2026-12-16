"""거래와 대시보드 계약 테스트. 기준: docs/api-contract.md "거래와 대시보드".

숫자는 모두 지어낸 작은 값이다(실제 캡처의 금액이 아니다). 기대 합계는 계약 규칙대로 손으로 계산해 적었다.
"""

import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from moa_testkit import OK, MoaTestCase, has_feature, parse_uploaded_at, requires  # noqa: E402

TRADE_KEYS = {
    "id", "asset_id", "date", "instrument", "side", "quantity", "price", "amount", "realized_pnl",
    "status", "source", "note", "created_at", "updated_at", "return_rate",
}
SAME_TRADE_KEYS = {"asset_ids", "conflict_with"}
DASHBOARD_KEYS = {"range", "totals", "by_month", "by_date", "by_instrument", "recent", "assets"}
TOTALS_KEYS = {
    "trades", "buy_count", "sell_count", "instruments", "buy_amount", "sell_amount", "realized_pnl",
    "unconfirmed", "missing_amount", "missing_pnl",
}
PERIOD_KEYS = {"trades", "buy_amount", "sell_amount", "realized_pnl", "buy_count", "sell_count", "return_rate"}
INSTRUMENT_KEYS = {
    "name", "trades", "buy_quantity", "buy_amount", "sell_quantity", "sell_amount", "realized_pnl", "last_date", "return_rate",
}
LIMIT = 10**13  # 각 숫자의 절댓값은 이보다 작아야 한다


def totals_of(expected):
    """기대 totals. 같은 거래 기능이 들어오면 conflicts(conflict_with가 있는 거래 수)가 붙는다. 여기 거래는 모두 0이다.

    F24가 들어오면 dividends·dividend_amount가 붙는다. 여기에는 배당금이 없으므로 0과 null이다.
    """
    result = {**expected, "conflicts": 0} if has_feature("same_trade") else dict(expected)
    if has_feature("dividends"):
        result.update(dividends=0, dividend_amount=None, interest=0, interest_amount=None)
    return result


def instrument_rows(rows, first_dates):
    """F25가 들어오면 by_instrument 줄마다 first_date(범위 안 그 종목의 가장 이른 거래 날짜)가 붙는다."""
    if not has_feature("instrument_first_date"):
        return rows
    return [{**row, "first_date": first} for row, first in zip(rows, first_dates, strict=True)]


class LedgerCase(MoaTestCase):
    def trade(self, **fields):
        response = self.client.post("/api/trades", json=fields)
        self.assertEqual(response.status_code, OK, f"거래 만들기 실패 {fields}: {response.text[:300]}")
        body = response.json()
        self.assert_trade_shape(body)
        return body

    def patch_trade(self, trade_id, body, **kwargs):
        return self.client.patch(f"/api/trades/{trade_id}", json=body, **kwargs)

    def trades(self, **params):
        query = {key.rstrip("_"): value for key, value in params.items()}
        return self.get_json("/api/trades", **query)

    def trade_ids(self, **params):
        return [item["id"] for item in self.trades(**params)["items"]]

    def dashboard(self, **params):
        query = {key.rstrip("_"): value for key, value in params.items()}
        body = self.get_json("/api/dashboard", **query)
        self.assert_dashboard_shape(body)
        return body

    def assert_trade_shape(self, trade):
        # "통계·보유·내보내기 › Trade 추가 필드": tags. 그 기능이 들어오면 모든 Trade에 있어야 한다.
        expected = TRADE_KEYS | {"tags"} if has_feature("trade_tags") else TRADE_KEYS
        # "같은 거래를 두 번 세지 않기": 읽기 전용 asset_ids(근거 캡처 전부, 첫 번째가 asset_id)와 conflict_with
        if has_feature("same_trade"):
            expected = expected | SAME_TRADE_KEYS
        self.assertEqual(set(trade), expected)
        if "tags" in expected:
            self.assertIsInstance(trade["tags"], list)
            for tag in trade["tags"]:
                self.assertIsInstance(tag, str)
        if "asset_ids" in expected:
            evidence = trade["asset_ids"]
            self.assertIsInstance(evidence, list)
            for asset_id in evidence:
                uuid.UUID(asset_id)
            self.assertEqual(len(evidence), len(set(evidence)), "근거 캡처가 겹칩니다")
            self.assertEqual(trade["asset_id"], evidence[0] if evidence else None, "asset_id는 asset_ids의 첫 번째")
            if trade["conflict_with"] is not None:
                uuid.UUID(trade["conflict_with"])
                self.assertNotEqual(trade["conflict_with"], trade["id"])
        uuid.UUID(trade["id"])
        self.assertRegex(trade["date"], r"^\d{4}-\d{2}-\d{2}$")
        self.assertIn(trade["side"], ("buy", "sell"))
        self.assertIn(trade["status"], ("needs_review", "confirmed"))
        self.assertIn(trade["source"], ("manual", "auto"))
        for key in ("quantity", "price", "amount", "realized_pnl"):
            self.assertTrue(trade[key] is None or type(trade[key]) is int, f"{key}={trade[key]!r}")
        if trade["side"] == "buy":
            self.assertIsNone(trade["realized_pnl"], "매수 거래의 실현손익은 항상 null")
        parse_uploaded_at(trade["created_at"])
        parse_uploaded_at(trade["updated_at"])

    def assert_dashboard_shape(self, body):
        self.assertEqual(set(body), DASHBOARD_KEYS)
        self.assertEqual(set(body["range"]), {"from", "to", "first_date", "last_date"})
        totals_keys = TOTALS_KEYS | {"conflicts"} if has_feature("same_trade") else TOTALS_KEYS
        if has_feature("dividends"):
            totals_keys = totals_keys | {"dividends", "dividend_amount", "interest", "interest_amount"}
        self.assertEqual(set(body["totals"]), totals_keys)
        if "conflicts" in totals_keys:
            self.assertIs(type(body["totals"]["conflicts"]), int)
            self.assertGreaterEqual(body["totals"]["conflicts"], 0)
        for row in body["by_month"]:
            self.assertEqual(set(row), PERIOD_KEYS | {"month"})
        for row in body["by_date"]:
            self.assertEqual(set(row), PERIOD_KEYS | {"date"})
        instrument_keys = INSTRUMENT_KEYS | {"first_date"} if has_feature("instrument_first_date") else INSTRUMENT_KEYS
        for row in body["by_instrument"]:
            self.assertEqual(set(row), instrument_keys, "종목별에 계약에 없는 값(평균 단가·보유량 등)")
        self.assertEqual(set(body["assets"]), {"total", "undated", "needs_review", "analysis_pending"})
        for row in body["recent"]:
            self.assert_trade_shape(row)


# ---------------------------------------------------------------------------
# Trade 만들기·검증
# ---------------------------------------------------------------------------


class TradeCreateTests(LedgerCase):
    def test_manual_trade_defaults(self):
        before = datetime.now(timezone.utc).replace(microsecond=0)
        trade = self.trade(date="2026-02-02", side="buy", instrument="기아", quantity=3, price=100, amount=300)
        self.assertEqual(
            {k: trade[k] for k in ("asset_id", "date", "instrument", "side", "quantity", "price", "amount",
                                   "realized_pnl", "status", "source", "note")},
            {"asset_id": None, "date": "2026-02-02", "instrument": "기아", "side": "buy", "quantity": 3,
             "price": 100, "amount": 300, "realized_pnl": None, "status": "confirmed", "source": "manual", "note": ""},
        )
        self.assertGreaterEqual(parse_uploaded_at(trade["created_at"]), before)
        self.assertEqual(trade["created_at"], trade["updated_at"])
        self.assertEqual(self.trades()["items"], [trade])

    def test_only_date_and_side_are_required(self):
        trade = self.trade(date="2026-02-02", side="sell")
        self.assertEqual(
            (trade["instrument"], trade["quantity"], trade["price"], trade["amount"], trade["realized_pnl"]),
            (None, None, None, None, None),
        )
        for missing in ({"side": "buy"}, {"date": "2026-02-02"}, {}):
            with self.subTest(missing):
                self.assert_error(self.client.post("/api/trades", json=missing), 422)

    def test_amount_is_never_filled_from_price_and_quantity(self):
        trade = self.trade(date="2026-02-02", side="buy", quantity=3, price=100)
        self.assertIsNone(trade["amount"], "amount를 price×quantity로 채웠습니다.")
        self.assertIsNone(self.trades()["items"][0]["amount"])

    def test_zero_is_kept_as_zero(self):
        trade = self.trade(date="2026-02-02", side="sell", price=0, amount=0, realized_pnl=0)
        self.assertEqual((trade["price"], trade["amount"], trade["realized_pnl"]), (0, 0, 0))

    def test_negative_realized_pnl_on_sell(self):
        self.assertEqual(self.trade(date="2026-02-02", side="sell", realized_pnl=-30)["realized_pnl"], -30)

    def test_realized_pnl_on_buy_is_422(self):
        for value in (0, 10, -10):
            with self.subTest(value):
                self.assert_error(
                    self.client.post("/api/trades", json={"date": "2026-02-02", "side": "buy", "realized_pnl": value}),
                    422,
                )
        self.assertEqual(self.trades()["total"], 0)

    def test_number_rules(self):
        base = {"date": "2026-02-02", "side": "sell"}
        accepted = [
            {"quantity": 1}, {"quantity": LIMIT - 1}, {"price": 0}, {"price": LIMIT - 1}, {"amount": LIMIT - 1},
            {"realized_pnl": LIMIT - 1}, {"realized_pnl": -(LIMIT - 1)}, {"quantity": None},
        ]
        for extra in accepted:
            with self.subTest(extra):
                trade = self.trade(**base, **extra)
                for key, value in extra.items():
                    self.assertEqual(trade[key], value)
        rejected = [
            {"quantity": 0}, {"quantity": -1}, {"quantity": 1.5}, {"quantity": "3"}, {"quantity": True},
            {"quantity": LIMIT}, {"price": -1}, {"price": 2.5}, {"price": "100"}, {"price": LIMIT},
            {"amount": -1}, {"amount": 1e3}, {"amount": LIMIT}, {"realized_pnl": LIMIT},
            {"realized_pnl": -LIMIT}, {"realized_pnl": 0.5}, {"realized_pnl": "10"},
        ]
        count = self.trades()["total"]
        for extra in rejected:
            with self.subTest(extra):
                self.assert_error(self.client.post("/api/trades", json={**base, **extra}), 422, str(extra))
        self.assertEqual(self.trades()["total"], count)

    def test_other_validation(self):
        base = {"date": "2026-02-02", "side": "buy"}
        rejected = [
            {"date": "2026-02-30"}, {"date": "2026/02/02"}, {"date": "26-02-02"}, {"date": None}, {"date": 20260202},
            {"side": "both"}, {"side": "none"}, {"side": "BUY"}, {"side": None},
            {"status": "done"}, {"status": "undated"},
            {"note": "가" * 1001}, {"note": 1},
            {"instrument": "가" * 61}, {"instrument": 1}, {"instrument": ["기아"]},
            {"unknown": 1}, {"source": "manual"}, {"id": str(uuid.uuid4())},
            {"created_at": "2026-01-01T00:00:00Z"},
        ]
        for extra in rejected:
            with self.subTest(extra):
                self.assert_error(self.client.post("/api/trades", json={**base, **extra}), 422, str(extra))
        for body in ([base], "거래", None):
            with self.subTest(body):
                self.assert_error(self.client.post("/api/trades", json=body), 422)
        self.assertEqual(self.trades()["total"], 0)
        self.assertEqual(self.trade(**base, note="가" * 1000)["note"], "가" * 1000)

    def test_instrument_uses_the_photo_name_rules(self):
        self.make_asset(instruments=["NAVER"])
        self.assertEqual(self.trade(date="2026-02-02", side="buy", instrument="naver")["instrument"], "NAVER")
        self.assertEqual(self.trade(date="2026-02-02", side="buy", instrument="  삼성   전자 ")["instrument"], "삼성 전자")
        self.assertEqual(self.trade(date="2026-02-02", side="buy", instrument="삼성 전자")["instrument"], "삼성 전자")

    @requires("spaceless_names")
    def test_instrument_ignores_every_space_like_photos(self):
        """계약 5f50bb0: 사진의 종목과 같은 규칙. 'KODEX 200'이 있으면 'kodex200'은 'KODEX 200'."""
        self.make_asset(instruments=["KODEX 200"])
        self.assertEqual(self.trade(date="2026-02-02", side="buy", instrument="kodex200")["instrument"], "KODEX 200")
        self.assertEqual(self.trade(date="2026-02-02", side="buy", instrument="  삼성   전자 ")["instrument"], "삼성 전자")
        self.assertEqual(self.trade(date="2026-02-02", side="buy", instrument="삼성전자")["instrument"], "삼성 전자")

    def test_needs_login_and_same_origin(self):
        body = {"date": "2026-02-02", "side": "buy"}
        self.assert_error(self.client.post("/api/trades", json=body, headers={"Origin": "http://evil.example"}), 403)
        self.forget_cookies()
        for method, path, kwargs in (
            ("GET", "/api/trades", {}),
            ("POST", "/api/trades", {"json": body}),
            ("PATCH", f"/api/trades/{uuid.uuid4()}", {"json": {"note": "x"}}),
            ("DELETE", f"/api/trades/{uuid.uuid4()}", {}),
            ("POST", "/api/trades/confirm", {"json": {"ids": []}}),
            ("GET", "/api/dashboard", {}),
        ):
            with self.subTest(f"{method} {path}"):
                self.assert_error(self.client.request(method, path, **kwargs), 401)
        self.assertTrue(self.login().is_success)
        self.assertEqual(self.trades()["total"], 0)


# ---------------------------------------------------------------------------
# 수정·삭제·확인
# ---------------------------------------------------------------------------


class TradeEditTests(LedgerCase):
    def setUp(self):
        super().setUp()
        self.sell = self.trade(date="2026-02-02", side="sell", instrument="기아", quantity=2, price=50,
                               amount=100, realized_pnl=10, note="메모")

    def test_patch_keeps_omitted_fields(self):
        response = self.patch_trade(self.sell["id"], {"amount": None, "note": "고침"})
        self.assertEqual(response.status_code, 200, response.text[:300])
        updated = response.json()
        self.assert_trade_shape(updated)
        expected = {**self.sell, "amount": None, "note": "고침", "return_rate": None}
        for key in TRADE_KEYS - {"updated_at"}:
            self.assertEqual(updated[key], expected[key], key)
        self.assertGreaterEqual(parse_uploaded_at(updated["updated_at"]), parse_uploaded_at(self.sell["updated_at"]))
        self.assertEqual(self.trades()["items"], [updated])

    def test_patch_rejections_change_nothing(self):
        for body in (
            {"unknown": 1}, {"source": "auto"}, {"id": str(uuid.uuid4())}, {"note": "바뀌면 안 됨", "source": "auto"},
            {"side": "buy"},                         # 실현손익이 있는 거래를 매수로 바꿀 수 없다
            {"quantity": 0}, {"date": "2026-02-30"}, {"realized_pnl": LIMIT}, [], "x",
        ):
            with self.subTest(str(body)):
                self.assert_error(self.patch_trade(self.sell["id"], body), 422, str(body))
        self.assertEqual(self.trades()["items"], [self.sell])
        buy = self.trade(date="2026-02-03", side="buy")
        self.assert_error(self.patch_trade(buy["id"], {"realized_pnl": 5}), 422)
        # 손익을 비우면 매수로 바꿀 수 있다
        changed = self.patch_trade(self.sell["id"], {"side": "buy", "realized_pnl": None})
        self.assertEqual(changed.status_code, 200, changed.text[:300])
        self.assertEqual((changed.json()["side"], changed.json()["realized_pnl"]), ("buy", None))

    def test_delete_and_missing_ids(self):
        response = self.client.delete(f"/api/trades/{self.sell['id']}")
        self.assertEqual(response.status_code, 200, response.text[:300])
        self.assertEqual(response.json(), {"ok": True})
        self.assertEqual(self.trades(), {"items": [], "total": 0})
        self.assert_error(self.client.delete(f"/api/trades/{self.sell['id']}"), 404)
        self.assert_error(self.patch_trade(self.sell["id"], {"note": "x"}), 404)
        self.assert_error(self.patch_trade(str(uuid.uuid4()), {"note": "x"}), 404)

    def test_confirm_by_ids_and_by_asset(self):
        asset = self.upload_one()
        other = self.upload_one()
        a1 = self.trade(date="2026-02-01", side="buy", status="needs_review", asset_id=asset["id"])
        a2 = self.trade(date="2026-02-02", side="sell", status="needs_review", asset_id=asset["id"])
        b1 = self.trade(date="2026-02-03", side="buy", status="needs_review", asset_id=other["id"])
        c1 = self.trade(date="2026-02-04", side="buy", status="needs_review")
        self.assertEqual((a1["status"], a1["source"]), ("needs_review", "manual"))

        response = self.client.post("/api/trades/confirm", json={"ids": [c1["id"]]})
        self.assertEqual(response.status_code, 200, response.text[:300])
        self.assertEqual(response.json(), {"updated": 1})
        response = self.client.post("/api/trades/confirm", json={"asset_id": asset["id"]})
        self.assertEqual(response.json(), {"updated": 2})
        statuses = {item["id"]: item["status"] for item in self.trades()["items"]}
        self.assertEqual(statuses[a1["id"]], "confirmed")
        self.assertEqual(statuses[a2["id"]], "confirmed")
        self.assertEqual(statuses[c1["id"]], "confirmed")
        self.assertEqual(statuses[b1["id"]], "needs_review", "다른 사진의 거래까지 확인 처리했습니다.")
        for body in ({}, {"ids": "x"}, {"ids": [1]}, {"asset_id": 1}, {"unknown": 1}, []):
            with self.subTest(str(body)):
                self.assert_error(self.client.post("/api/trades/confirm", json=body), 422)

    def test_deleting_the_photo_keeps_the_trade(self):
        asset = self.upload_one()
        linked = self.trade(date="2026-02-05", side="buy", asset_id=asset["id"], quantity=1)
        self.assertEqual(linked["asset_id"], asset["id"])
        self.assertEqual(self.trade_ids(asset_id=asset["id"]), [linked["id"]])
        self.assertEqual(self.client.delete(f"/api/assets/{asset['id']}").status_code, 200)
        after = {item["id"]: item for item in self.trades()["items"]}
        self.assertIn(linked["id"], after, "사진을 지웠더니 거래도 지워졌습니다.")
        self.assertIsNone(after[linked["id"]]["asset_id"])
        self.assertEqual(after[linked["id"]]["quantity"], 1)
        self.assertEqual(self.trade_ids(asset_id=asset["id"]), [])

    def test_unknown_asset_id_is_rejected(self):
        """A42: 없는 사진을 근거로 거래를 만들 수 없다(404 또는 422)."""
        response = self.client.post(
            "/api/trades", json={"date": "2026-02-02", "side": "buy", "asset_id": str(uuid.uuid4())}
        )
        self.assert_error(response, (404, 422))

    def test_trades_survive_restart(self):
        before = self.trades()
        self.server.close()
        self.server = self.start_server(self.data_dir)
        self.client = self.server.client
        self.assertTrue(self.login().is_success)
        self.assertEqual(self.trades(), before)


# ---------------------------------------------------------------------------
# 목록
# ---------------------------------------------------------------------------


class TradeListTests(LedgerCase):
    def setUp(self):
        super().setUp()
        self.asset = self.upload_one()
        self.t1 = self.trade(date="2026-01-31", side="buy", instrument="기아", quantity=1)
        self.t2 = self.trade(date="2026-02-01", side="sell", instrument="KODEX 200", quantity=1)
        self.t3 = self.trade(date="2026-02-01", side="buy", instrument=None, quantity=1, status="needs_review",
                             asset_id=self.asset["id"])
        self.t4 = self.trade(date="2026-02-28", side="buy", instrument="kodex 200", quantity=1)
        self.t5 = self.trade(date="2026-03-01", side="sell", quantity=1)

    def ids(self, *trades):
        return [trade["id"] for trade in trades]

    def test_sorted_by_date_then_creation_desc(self):
        """A47: 같은 날짜는 나중에 만든 것이 먼저(같은 초에 만들어도)."""
        body = self.trades()
        self.assertEqual(body["total"], 5)
        self.assertEqual([item["id"] for item in body["items"]], self.ids(self.t5, self.t4, self.t3, self.t2, self.t1))

    def test_filters(self):
        for params, expected in (
            ({"date": "2026-02-01"}, (self.t3, self.t2)),
            ({"from_": "2026-02-01", "to": "2026-02-28"}, (self.t4, self.t3, self.t2)),
            ({"from_": "2026-02-28"}, (self.t5, self.t4)),
            ({"to": "2026-01-31"}, (self.t1,)),
            ({"instrument": "KODEX 200"}, (self.t4, self.t2)),
            ({"instrument": " kodex  200 "}, (self.t4, self.t2)),
            ({"instrument": "KODEX"}, ()),
            ({"instrument": ""}, (self.t5, self.t4, self.t3, self.t2, self.t1)),
            ({"no_instrument": "1"}, (self.t5, self.t3)),
            ({"side": "sell"}, (self.t5, self.t2)),
            ({"side": "buy", "date": "2026-02-01"}, (self.t3,)),
            ({"status": "needs_review"}, (self.t3,)),
            ({"status": "confirmed", "side": "buy"}, (self.t4, self.t1)),
            ({"asset_id": self.asset["id"]}, (self.t3,)),
        ):
            with self.subTest(str(params)):
                body = self.trades(**params)
                self.assertEqual([item["id"] for item in body["items"]], self.ids(*expected))
                self.assertEqual(body["total"], len(expected))

    def test_case_variant_is_stored_with_the_first_spelling(self):
        self.assertEqual(self.t4["instrument"], "KODEX 200")

    def test_missing_amount_and_pnl_filters(self):
        """0.21.1(앱 제보 27): no_amount=1은 금액 없는 거래, no_pnl=1은 실현손익 없는 매도만. t1~t5는 금액·손익이 없다."""
        paid = self.trade(date="2026-04-01", side="buy", instrument="기아", quantity=1, amount=100)
        closed = self.trade(date="2026-04-02", side="sell", instrument="기아", quantity=1, amount=120, realized_pnl=20)
        open_sell = self.trade(date="2026-04-03", side="sell", instrument="기아", quantity=1, amount=90)
        bare = self.trade(date="2026-04-04", side="sell", quantity=1, status="needs_review")
        for params, expected in (
            ({"no_amount": "1"}, (bare, self.t5, self.t4, self.t3, self.t2, self.t1)),
            ({"no_amount": "true", "from_": "2026-04-01"}, (bare,)),
            ({"no_amount": "0", "from_": "2026-04-01"}, (bare, open_sell, closed, paid)),
            ({"no_amount": "", "from_": "2026-04-01"}, (bare, open_sell, closed, paid)),
            ({"no_pnl": "1"}, (bare, open_sell, self.t5, self.t2)),
            ({"no_pnl": "1", "side": "buy"}, ()),
            ({"no_pnl": "1", "status": "confirmed", "from_": "2026-04-01"}, (open_sell,)),
            ({"no_amount": "1", "no_pnl": "1", "from_": "2026-03-01"}, (bare, self.t5)),
            ({"no_amount": "1", "no_instrument": "1"}, (bare, self.t5, self.t3)),
        ):
            with self.subTest(str(params)):
                body = self.trades(**params)
                self.assertEqual([item["id"] for item in body["items"]], self.ids(*expected))
                self.assertEqual(body["total"], len(expected))
        for params in ({"no_amount": "2"}, {"no_amount": "yes"}, {"no_pnl": "x"}):
            with self.subTest(str(params)):
                self.assert_error(self.client.get("/api/trades", params=params), 422, str(params))
        # 대시보드의 빠진 건수와 같은 기간·범위의 거르기 total이 같다.
        for scope, status in (("all", None), ("confirmed", "confirmed")):
            with self.subTest(scope=scope):
                totals = self.dashboard(from_="2026-02-01", to="2026-04-30", scope=scope)["totals"]
                extra = {"status": status} if status else {}
                self.assertEqual(totals["missing_amount"],
                                 self.trades(no_amount="1", from_="2026-02-01", to="2026-04-30", **extra)["total"])
                self.assertEqual(totals["missing_pnl"],
                                 self.trades(no_pnl="1", from_="2026-02-01", to="2026-04-30", **extra)["total"])

    @requires("spaceless_names")
    def test_instrument_filter_ignores_every_space(self):
        t6 = self.trade(date="2026-03-02", side="buy", instrument="KODEX200", quantity=1)
        self.assertEqual(t6["instrument"], "KODEX 200")
        for params, expected in (
            ({"instrument": "kodex200"}, (t6, self.t4, self.t2)),
            ({"instrument": "기 아"}, (self.t1,)),
        ):
            with self.subTest(str(params)):
                body = self.trades(**params)
                self.assertEqual([item["id"] for item in body["items"]], self.ids(*expected))
                self.assertEqual(body["total"], len(expected))

    def test_paging(self):
        page = self.trades(limit=2, offset=1)
        self.assertEqual([item["id"] for item in page["items"]], self.ids(self.t4, self.t3))
        self.assertEqual(page["total"], 5)
        for params in ({"limit": 1}, {"limit": 500}):
            self.assertEqual(self.client.get("/api/trades", params=params).status_code, 200)
        for params in (
            {"limit": 0}, {"limit": 501}, {"offset": -1}, {"limit": "x"}, {"date": "2026-02-30"}, {"from": "2026/01/01"},
            {"side": "both"}, {"side": "hold"}, {"status": "undated"},
        ):
            with self.subTest(str(params)):
                self.assert_error(self.client.get("/api/trades", params=params), 422, str(params))

    def test_default_limit_is_100(self):
        for index in range(101 - 5):
            self.trade(date="2025-12-01", side="buy", quantity=index + 1)
        body = self.trades()
        self.assertEqual((len(body["items"]), body["total"]), (100, 101))

    def test_order(self):
        """F22: order=desc(기본, 지금 정렬)|asc(날짜 오름차순, 같은 날은 만든 시각 오름차순)."""
        newest = self.ids(self.t5, self.t4, self.t3, self.t2, self.t1)
        self.assertEqual(self.trade_ids(order="desc"), newest)
        self.assertEqual(self.trade_ids(order=""), newest, "빈 값은 보내지 않은 것과 같다")
        self.assertEqual(self.trade_ids(order="asc"), self.ids(self.t1, self.t2, self.t3, self.t4, self.t5))

    def test_order_with_filters_and_paging(self):
        body = self.trades(order="asc", date="2026-02-01")
        self.assertEqual([item["id"] for item in body["items"]], self.ids(self.t2, self.t3))
        self.assertEqual(body["total"], 2)
        body = self.trades(order="asc", side="buy")
        self.assertEqual([item["id"] for item in body["items"]], self.ids(self.t1, self.t3, self.t4))
        pages = [self.trades(order="asc", limit=2, offset=offset) for offset in (0, 2, 4)]
        self.assertEqual([page["total"] for page in pages], [5, 5, 5])
        self.assertEqual([item["id"] for page in pages for item in page["items"]],
                         self.ids(self.t1, self.t2, self.t3, self.t4, self.t5), "이어 불러오기도 같은 순서")

    def test_unknown_order_is_422(self):
        for value in ("ASC", "newest", "date", "1"):
            with self.subTest(value):
                self.assert_error(self.client.get("/api/trades", params={"order": value}), 422, value)

    def test_dashboard_recent_ignores_order(self):
        recent = self.get_json("/api/dashboard", order="asc")["recent"]
        self.assertEqual([t["id"] for t in recent], self.ids(self.t5, self.t4, self.t3, self.t2, self.t1))


# ---------------------------------------------------------------------------
# 대시보드
# ---------------------------------------------------------------------------


class DashboardEmptyTests(LedgerCase):
    def test_no_trades_means_null_sums_not_zero(self):
        body = self.dashboard()
        self.assertEqual(body["range"], {"from": None, "to": None, "first_date": None, "last_date": None})
        self.assertEqual(
            body["totals"],
            totals_of({"trades": 0, "buy_count": 0, "sell_count": 0, "instruments": 0, "buy_amount": None,
             "sell_amount": None, "realized_pnl": None, "unconfirmed": 0, "missing_amount": 0, "missing_pnl": 0}),
        )
        for key in ("by_month", "by_date", "by_instrument", "recent"):
            self.assertEqual(body[key], [], key)
        self.assertEqual(body["assets"], {"total": 0, "undated": 0, "needs_review": 0, "analysis_pending": 0})

    def test_assets_block_matches_photo_stats(self):
        self.make_asset(dates=["2026-02-02"], status="confirmed")
        self.make_asset()
        stats = self.get_json("/api/stats")
        assets = self.dashboard()["assets"]
        self.assertEqual(
            (assets["total"], assets["undated"], assets["needs_review"], assets["analysis_pending"]),
            (stats["assets"], stats["undated"], stats["needs_review"], 0),
        )
        self.assertEqual(self.dashboard()["totals"]["trades"], 0, "사진만으로 거래가 생겼습니다.")


class DashboardPeriodCountsRatesTests(LedgerCase):
    """제보 83·84 요구와 계약의 실현 수익률 규칙. 지어낸 값으로 범위·scope·누락을 확인한다."""

    def test_period_counts_and_weighted_rate_follow_range_and_scope(self):
        self.trade(date="2026-01-31", side="buy", amount=90)
        for side, amount, pnl, status in (
            ("buy", 40, None, "confirmed"), ("buy", 10, None, "needs_review"),
            ("sell", 150, 50, "confirmed"), ("sell", 180, -20, "needs_review"),
            ("sell", None, 30, "confirmed"), ("sell", 200, None, "confirmed"),
            ("sell", 100, 0, "confirmed"),
        ):
            self.trade(date="2026-02-01", side=side, amount=amount, realized_pnl=pnl, status=status)
        self.trade(date="2026-02-02", side="sell", amount=110, realized_pnl=10)
        self.trade(date="2026-02-03", side="buy", amount=20)
        self.trade(date="2026-03-01", side="sell", amount=99, realized_pnl=9)

        for scope, counts, rates, monthly in (
            # 02-01: (50-20+0)/(100+200+100)=0.075. 금액·손익 누락은 수익률에서 빠진다.
            ("all", [(2, 5), (0, 1), (1, 0)], [0.075, 0.1, None], (3, 6, 0.08)),
            # confirmed: (50+0)/(100+100)=0.25, 월 전체는 (50+0+10)/(100+100+100)=0.2.
            ("confirmed", [(1, 4), (0, 1), (1, 0)], [0.25, 0.1, None], (2, 5, 0.2)),
        ):
            with self.subTest(scope=scope):
                body = self.dashboard(from_="2026-02-01", to="2026-02-03", scope=scope)
                days = body["by_date"]
                self.assertEqual([row["date"] for row in days], ["2026-02-01", "2026-02-02", "2026-02-03"])
                self.assertEqual([(row["buy_count"], row["sell_count"]) for row in days], counts)
                self.assertEqual([row["return_rate"] for row in days], rates)
                self.assertTrue(all(row["trades"] == row["buy_count"] + row["sell_count"] for row in days))
                self.assertEqual([(row["month"], row["buy_count"], row["sell_count"], row["return_rate"])
                                  for row in body["by_month"]], [("2026-02", *monthly)])
                self.assertEqual((days[0]["sell_amount"], days[0]["realized_pnl"]),
                                 (630, 60) if scope == "all" else (450, 80),
                                 "기존 금액·손익 합계는 수익률의 누락 제외 규칙으로 바꾸지 않는다")

    def test_period_rate_distinguishes_null_zero_and_rounding(self):
        for day, side, amount, pnl in (
            ("01", "buy", 100, None), ("02", "sell", 10, None),
            ("03", "sell", None, 5), ("04", "sell", 0, 0),
            ("05", "sell", 5, 10), ("06", "sell", 10, 0),
            ("07", "sell", 33, 1), ("08", "sell", 31, -1),
        ):
            self.trade(date=f"2026-02-{day}", side=side, amount=amount, realized_pnl=pnl)
        days = self.dashboard()["by_date"]
        self.assertEqual([row["return_rate"] for row in days],
                         [None, None, None, None, None, 0, 0.0313, -0.0313])
        self.assertEqual([(row["buy_count"], row["sell_count"]) for row in days], [(1, 0)] + [(0, 1)] * 7)
        self.assertEqual([row["date"] for row in days], [f"2026-02-{day:02}" for day in range(1, 9)])


class DashboardTests(LedgerCase):
    """지어낸 거래 6건. 기대값은 계약 규칙으로 손 계산했다.

    T1 01-31 기아   buy  수량2 금액200
    T2 02-01 기아   sell 수량1 금액150 손익+50
    T3 02-01 현대차 buy  수량3 금액null  (needs_review)
    T4 02-15 (없음) sell 수량5 금액500 손익-30
    T5 03-01 현대차 sell 수량1 금액20  손익null
    T6 03-01 기아   buy  수량1 금액0
    """

    def setUp(self):
        super().setUp()
        self.t1 = self.trade(date="2026-01-31", side="buy", instrument="기아", quantity=2, price=100, amount=200)
        self.t2 = self.trade(date="2026-02-01", side="sell", instrument="기아", quantity=1, price=150, amount=150,
                             realized_pnl=50)
        self.t3 = self.trade(date="2026-02-01", side="buy", instrument="현대차", quantity=3, price=10,
                             status="needs_review")
        self.t4 = self.trade(date="2026-02-15", side="sell", quantity=5, price=100, amount=500, realized_pnl=-30)
        self.t5 = self.trade(date="2026-03-01", side="sell", instrument="현대차", quantity=1, amount=20)
        self.t6 = self.trade(date="2026-03-01", side="buy", instrument="기아", quantity=1, amount=0)

    def test_totals_skip_nulls_and_report_missing(self):
        body = self.dashboard()
        self.assertEqual(body["range"], {"from": None, "to": None, "first_date": "2026-01-31", "last_date": "2026-03-01"})
        self.assertEqual(
            body["totals"],
            totals_of({"trades": 6, "buy_count": 3, "sell_count": 3, "instruments": 2, "buy_amount": 200, "sell_amount": 670,
             "realized_pnl": 20, "unconfirmed": 1, "missing_amount": 1, "missing_pnl": 1}),
        )

    def test_by_month_and_by_date(self):
        body = self.dashboard()
        self.assertEqual(body["by_month"], [
            {"month": "2026-01", "trades": 1, "buy_amount": 200, "sell_amount": None, "realized_pnl": None,
             "buy_count": 1, "sell_count": 0, "return_rate": None},
            {"month": "2026-02", "trades": 3, "buy_amount": None, "sell_amount": 650, "realized_pnl": 20,
             "buy_count": 1, "sell_count": 2, "return_rate": 0.0317},
            {"month": "2026-03", "trades": 2, "buy_amount": 0, "sell_amount": 20, "realized_pnl": None,
             "buy_count": 1, "sell_count": 1, "return_rate": None},
        ])
        self.assertEqual(body["by_date"], [
            {"date": "2026-01-31", "trades": 1, "buy_amount": 200, "sell_amount": None, "realized_pnl": None,
             "buy_count": 1, "sell_count": 0, "return_rate": None},
            {"date": "2026-02-01", "trades": 2, "buy_amount": None, "sell_amount": 150, "realized_pnl": 50,
             "buy_count": 1, "sell_count": 1, "return_rate": 0.5},
            {"date": "2026-02-15", "trades": 1, "buy_amount": None, "sell_amount": 500, "realized_pnl": -30,
             "buy_count": 0, "sell_count": 1, "return_rate": -0.0566},
            {"date": "2026-03-01", "trades": 2, "buy_amount": 0, "sell_amount": 20, "realized_pnl": None,
             "buy_count": 1, "sell_count": 1, "return_rate": None},
        ])

    def test_by_instrument_with_null_group_last(self):
        self.assertEqual(self.dashboard()["by_instrument"], instrument_rows([
            {"name": "기아", "trades": 3, "buy_quantity": 3, "buy_amount": 200, "sell_quantity": 1,
             "sell_amount": 150, "realized_pnl": 50, "last_date": "2026-03-01", "return_rate": 0.5},
            {"name": "현대차", "trades": 2, "buy_quantity": 3, "buy_amount": None, "sell_quantity": 1,
             "sell_amount": 20, "realized_pnl": None, "last_date": "2026-03-01", "return_rate": None},
            {"name": None, "trades": 1, "buy_quantity": None, "buy_amount": None, "sell_quantity": 5,
             "sell_amount": 500, "realized_pnl": -30, "last_date": "2026-02-15", "return_rate": -0.0566},
        ], ["2026-01-31", "2026-02-01", "2026-02-15"]))

    def test_by_instrument_first_date(self):
        """F25: 각 줄의 first_date는 범위(그리고 scope) 안 그 종목의 가장 이른 거래 날짜. 정렬과 다른 값은 그대로."""
        rows = self.dashboard()["by_instrument"]
        self.assertEqual([(r["name"], r.get("first_date"), r["last_date"]) for r in rows], [
            ("기아", "2026-01-31", "2026-03-01"), ("현대차", "2026-02-01", "2026-03-01"), (None, "2026-02-15", "2026-02-15"),
        ])
        rows = self.dashboard(from_="2026-02-01", to="2026-02-28")["by_instrument"]
        self.assertEqual([(r["name"], r.get("first_date"), r["last_date"]) for r in rows], [
            ("기아", "2026-02-01", "2026-02-01"), ("현대차", "2026-02-01", "2026-02-01"), (None, "2026-02-15", "2026-02-15"),
        ], "범위 안의 날짜만 본다(기아의 01-31은 범위 밖). 종목 없는 줄은 맨 뒤")
        rows = self.dashboard(scope="confirmed")["by_instrument"]
        self.assertEqual([(r["name"], r.get("first_date")) for r in rows],
                         [("기아", "2026-01-31"), ("현대차", "2026-03-01"), (None, "2026-02-15")],
                         "scope=confirmed면 확인 전 거래(현대차 02-01)는 집계하지 않는다")

    def test_recent_uses_trade_list_order(self):
        recent = self.dashboard()["recent"]
        self.assertEqual([t["id"] for t in recent],
                         [t["id"] for t in (self.t6, self.t5, self.t4, self.t3, self.t2, self.t1)])
        for index in range(6):
            self.trade(date="2025-12-01", side="buy", quantity=index + 1)
        self.assertEqual(len(self.dashboard()["recent"]), 10)

    def test_scope_confirmed(self):
        body = self.dashboard(scope="confirmed")
        totals = body["totals"]
        self.assertEqual(
            totals,
            totals_of({"trades": 5, "buy_count": 2, "sell_count": 3, "instruments": 2, "buy_amount": 200, "sell_amount": 670,
             "realized_pnl": 20, "unconfirmed": 1, "missing_amount": 0, "missing_pnl": 1}),
        )
        self.assertEqual(body["by_month"][1],
                         {"month": "2026-02", "trades": 2, "buy_amount": None, "sell_amount": 650, "realized_pnl": 20,
                          "buy_count": 0, "sell_count": 2, "return_rate": 0.0317})
        self.assertNotIn(self.t3["id"], [t["id"] for t in body["recent"]])
        self.assertEqual(self.dashboard(scope="all")["totals"]["trades"], 6)

    def test_period_includes_both_ends(self):
        body = self.dashboard(from_="2026-02-01", to="2026-02-15")
        self.assertEqual(body["range"],
                         {"from": "2026-02-01", "to": "2026-02-15", "first_date": "2026-01-31", "last_date": "2026-03-01"})
        self.assertEqual(
            body["totals"],
            totals_of({"trades": 3, "buy_count": 1, "sell_count": 2, "instruments": 2, "buy_amount": None, "sell_amount": 650,
             "realized_pnl": 20, "unconfirmed": 1, "missing_amount": 1, "missing_pnl": 0}),
        )
        self.assertEqual([row["date"] for row in body["by_date"]], ["2026-02-01", "2026-02-15"])
        self.assertEqual([t["id"] for t in body["recent"]], [t["id"] for t in (self.t4, self.t3, self.t2)])

    def test_month_boundaries_and_zero_versus_null(self):
        january = self.dashboard(from_="2026-01-31", to="2026-01-31")
        self.assertEqual(january["totals"]["trades"], 1)
        self.assertEqual(january["by_month"], [
            {"month": "2026-01", "trades": 1, "buy_amount": 200, "sell_amount": None, "realized_pnl": None,
             "buy_count": 1, "sell_count": 0, "return_rate": None},
        ])
        march = self.dashboard(from_="2026-03-01")
        self.assertEqual(
            {k: march["totals"][k] for k in ("trades", "buy_amount", "sell_amount", "realized_pnl", "missing_pnl")},
            {"trades": 2, "buy_amount": 0, "sell_amount": 20, "realized_pnl": None, "missing_pnl": 1},
        )
        nothing = self.dashboard(from_="2026-04-01")
        self.assertEqual((nothing["totals"]["trades"], nothing["totals"]["buy_amount"], nothing["by_month"]), (0, None, []))
        self.assertEqual((nothing["range"]["first_date"], nothing["range"]["last_date"]), ("2026-01-31", "2026-03-01"))
        self.assertEqual(self.dashboard(from_="2026-02-02", to="2026-02-28")["totals"]["unconfirmed"], 0)

    def test_dashboard_follows_edits(self):
        self.assertEqual(self.patch_trade(self.t3["id"], {"amount": 30}).status_code, 200)
        totals = self.dashboard()["totals"]
        self.assertEqual((totals["buy_amount"], totals["missing_amount"]), (230, 0))
        self.assertEqual(self.client.post("/api/trades/confirm", json={"ids": [self.t3["id"]]}).json(), {"updated": 1})
        self.assertEqual(self.dashboard()["totals"]["unconfirmed"], 0)
        self.assertEqual(self.client.delete(f"/api/trades/{self.t4['id']}").status_code, 200)
        body = self.dashboard()
        self.assertEqual((body["totals"]["realized_pnl"], body["totals"]["sell_count"]), (50, 2))
        self.assertNotIn(None, [row["name"] for row in body["by_instrument"]])

    def test_profit_summary_photos_are_not_added(self):
        self.make_asset(kind="profit", text="총실현손익 999", dates=["2026-02-01"], status="confirmed")
        self.assertEqual(self.dashboard()["totals"]["realized_pnl"], 20)

    def test_invalid_query_is_422(self):
        for params in ({"from": "2026-02-30"}, {"to": "2026/03/01"}, {"scope": "auto"}, {"scope": "CONFIRMED"}):
            with self.subTest(str(params)):
                self.assert_error(self.client.get("/api/dashboard", params=params), 422, str(params))


if __name__ == "__main__":
    import unittest

    unittest.main()
