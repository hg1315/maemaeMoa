"""F24 배당금 기록 계약 테스트. 기준: docs/api-contract.md "F24 배당금 기록"(main 066a692).
F33 배당금 요약, F34 CMA 이자 기록(Dividend.kind, 계약 3184c93)도 여기에 둔다.

구현은 읽지 않고 계약 글자로 기대값을 정했다. 숫자는 모두 지어낸 작은 값이다(실제 금액이 아니다).
기능이 없으면 건너뛰지 않고 실패한다(0.16.0 필수 기능).
F25(대시보드 by_instrument의 first_date)는 test_ledger.py DashboardTests.test_by_instrument_first_date에 있다.
"""

import io
import re
import sqlite3
import sys
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from fastapi.testclient import TestClient  # noqa: E402

from moa_testkit import OK, MoaTestCase, parse_uploaded_at, requires  # noqa: E402

DIVIDEND_KEYS = {"id", "date", "instrument", "quantity", "amount", "kind", "note", "created_at", "updated_at"}
LIST_KEYS = {"items", "total", "total_amount"}
LIMIT = 10**13
NOT_FOUND = "배당금 기록을 찾을 수 없습니다."
HANGUL = re.compile(r"[가-힣]")


class DividendCase(MoaTestCase):
    def dividend(self, **fields):
        response = self.client.post("/api/dividends", json=fields)
        self.assertEqual(response.status_code, OK, f"배당금 만들기 실패 {fields}: {response.text[:300]}")
        body = response.json()
        self.assert_dividend_shape(body)
        return body

    def dividends(self, **params):
        query = {key.rstrip("_"): value for key, value in params.items()}
        body = self.get_json("/api/dividends", **query)
        self.assertEqual(set(body), LIST_KEYS)
        self.assertIs(type(body["total"]), int)
        self.assertTrue(body["total_amount"] is None or type(body["total_amount"]) is int, body["total_amount"])
        for item in body["items"]:
            self.assert_dividend_shape(item)
        return body

    def ids(self, *items):
        return [item["id"] for item in items]

    def listed_ids(self, **params):
        return [item["id"] for item in self.dividends(**params)["items"]]

    def patch_dividend(self, dividend_id, body):
        return self.client.patch(f"/api/dividends/{dividend_id}", json=body)

    def trade(self, **fields):
        response = self.client.post("/api/trades", json=fields)
        self.assertEqual(response.status_code, OK, f"시험 전제: 거래 만들기 {response.text[:300]}")
        return response.json()

    def totals(self, **params):
        query = {key.rstrip("_"): value for key, value in params.items()}
        return self.get_json("/api/dashboard", **query)["totals"]

    def assert_dividend_shape(self, item):
        self.assertEqual(set(item), DIVIDEND_KEYS, "주당 배당금·수익률 같은 계산값은 넣지 않는다")
        uuid.UUID(item["id"])
        self.assertRegex(item["date"], r"^\d{4}-\d{2}-\d{2}$")
        self.assertIsInstance(item["instrument"], str)
        self.assertTrue(item["quantity"] is None or type(item["quantity"]) is int, item["quantity"])
        self.assertIs(type(item["amount"]), int)
        self.assertIn(item["kind"], ("dividend", "interest"))
        if item["kind"] == "interest":
            self.assertIsNone(item["quantity"], "이자에는 수량이 없다(F34)")
        self.assertIsInstance(item["note"], str)
        parse_uploaded_at(item["created_at"])
        parse_uploaded_at(item["updated_at"])

    def assert_invalid(self, response, field, hint=""):
        """422 본문은 거래와 같이 detail과 field. field가 ...이면 이름 또는 null 중 무엇이든 받는다."""
        self.assert_error(response, 422, hint)
        body = response.json()
        self.assertEqual(set(body), {"detail", "field"}, f"{hint} {body}")
        if field is not ...:
            self.assertEqual(body["field"], field, f"{hint} {body}")

    def assert_query_invalid(self, response, hint=""):
        """GET 쿼리 오류 422. 계약은 field를 POST·PATCH에만 말하므로 field는 있어도 없어도 된다."""
        where = f"{hint} [{response.status_code}] {response.text[:300]}"
        self.assertEqual(response.status_code, 422, where)
        body = response.json()
        self.assertIsInstance(body, dict, where)
        self.assertIn("detail", body, where)
        self.assertLessEqual(set(body), {"detail", "field"}, where)
        self.assertIsInstance(body["detail"], str, where)
        self.assertRegex(body["detail"], HANGUL, where)


# ---------------------------------------------------------------------------
# 만들기·검증
# ---------------------------------------------------------------------------


class DividendCreateTests(DividendCase):
    def test_create_keeps_only_what_the_user_wrote(self):
        before = datetime.now(timezone.utc).replace(microsecond=0)
        item = self.dividend(date="2026-04-20", instrument="기아", quantity=10, amount=300, note="합성 메모")
        self.assertEqual({k: item[k] for k in ("date", "instrument", "quantity", "amount", "note")},
                         {"date": "2026-04-20", "instrument": "기아", "quantity": 10, "amount": 300, "note": "합성 메모"})
        self.assertGreaterEqual(parse_uploaded_at(item["created_at"]), before)
        self.assertEqual(item["created_at"], item["updated_at"])
        self.assertEqual(self.dividends(), {"items": [item], "total": 1, "total_amount": 300})

    def test_only_date_instrument_amount_are_required(self):
        item = self.dividend(date="2026-04-20", instrument="기아", amount=7)
        self.assertEqual((item["quantity"], item["note"]), (None, ""))
        self.assertIsNone(self.dividend(date="2026-04-20", instrument="기아", amount=7, quantity=None)["quantity"])
        zero = self.dividend(date="2026-04-21", instrument="기아", amount=0)
        self.assertEqual(zero["amount"], 0, "0은 0으로 남는다")
        for missing, field in (({"instrument": "기아", "amount": 1}, "date"),
                               ({"date": "2026-04-20", "amount": 1}, "instrument"),
                               ({"date": "2026-04-20", "instrument": "기아"}, "amount")):
            with self.subTest(missing):
                self.assert_invalid(self.client.post("/api/dividends", json=missing), field, str(missing))
        self.assertEqual(self.dividends()["total"], 3)

    def test_validation_names_the_field(self):
        base = {"date": "2026-04-20", "instrument": "기아", "amount": 100}
        rejected = [
            ({"date": "2026-02-30"}, "date"), ({"date": "2026/04/20"}, "date"), ({"date": "26-04-20"}, "date"),
            ({"date": None}, "date"), ({"date": 20260420}, "date"),
            ({"instrument": ""}, "instrument"), ({"instrument": "   "}, "instrument"), ({"instrument": None}, "instrument"),
            ({"instrument": 1}, "instrument"), ({"instrument": ["기아"]}, "instrument"), ({"instrument": "가" * 61}, "instrument"),
            ({"quantity": 0}, "quantity"), ({"quantity": -1}, "quantity"), ({"quantity": 1.5}, "quantity"),
            ({"quantity": "3"}, "quantity"), ({"quantity": True}, "quantity"), ({"quantity": LIMIT}, "quantity"),
            ({"amount": None}, "amount"), ({"amount": -1}, "amount"), ({"amount": 2.5}, "amount"), ({"amount": 1e3}, "amount"),
            ({"amount": "100"}, "amount"), ({"amount": True}, "amount"), ({"amount": LIMIT}, "amount"),
            ({"note": "가" * 1001}, "note"), ({"note": 1}, "note"),
        ]
        for extra, field in rejected:
            with self.subTest(extra):
                self.assert_invalid(self.client.post("/api/dividends", json={**base, **extra}), field, str(extra))
        for extra in ({"unknown": 1}, {"id": str(uuid.uuid4())}, {"per_share": 10}, {"yield": 1},
                      {"created_at": "2026-01-01T00:00:00Z"}):
            with self.subTest(extra):
                self.assert_invalid(self.client.post("/api/dividends", json={**base, **extra}), ..., str(extra))
        for body in ([base], "배당", None):
            with self.subTest(body):
                self.assert_invalid(self.client.post("/api/dividends", json=body), ..., str(body))
        self.assertEqual(self.dividends(), {"items": [], "total": 0, "total_amount": None})
        accepted = self.dividend(**base, quantity=LIMIT - 1, note="가" * 1000)
        self.assertEqual((accepted["quantity"], accepted["note"]), (LIMIT - 1, "가" * 1000))
        self.assertEqual(self.dividend(**{**base, "amount": LIMIT - 1})["amount"], LIMIT - 1)
        self.assertEqual(self.dividend(**{**base, "instrument": "가" * 60})["instrument"], "가" * 60)

    def test_instrument_uses_the_trade_name_rules(self):
        self.trade(date="2026-01-02", side="buy", instrument="KODEX 200")
        self.make_asset(instruments=["NAVER"])
        self.assertEqual(self.dividend(date="2026-04-20", instrument=" kodex   200 ", amount=1)["instrument"], "KODEX 200")
        self.assertEqual(self.dividend(date="2026-04-20", instrument="naver", amount=1)["instrument"], "NAVER")
        self.assertEqual(self.dividend(date="2026-04-20", instrument="  삼성   전자 ", amount=1)["instrument"], "삼성 전자")
        self.assertEqual(self.dividend(date="2026-04-20", instrument="삼성 전자", amount=1)["instrument"], "삼성 전자")

    @requires("spaceless_names")
    def test_instrument_ignores_every_space_like_trades(self):
        self.trade(date="2026-01-02", side="buy", instrument="KODEX 200")
        self.assertEqual(self.dividend(date="2026-04-20", instrument="kodex200", amount=1)["instrument"], "KODEX 200")

    def test_dividends_are_not_trades(self):
        trade = self.trade(date="2026-04-20", side="sell", instrument="기아", quantity=1, amount=50, realized_pnl=5)
        self.dividend(date="2026-04-20", instrument="기아", quantity=10, amount=300)
        listed = self.get_json("/api/trades")
        self.assertEqual((listed["total"], [t["id"] for t in listed["items"]]), (1, [trade["id"]]))


# ---------------------------------------------------------------------------
# 고치기·지우기
# ---------------------------------------------------------------------------


class DividendEditTests(DividendCase):
    def setUp(self):
        super().setUp()
        self.item = self.dividend(date="2026-04-20", instrument="기아", quantity=10, amount=300, note="메모")

    def test_patch_keeps_omitted_fields(self):
        response = self.patch_dividend(self.item["id"], {"amount": 310, "quantity": None})
        self.assertEqual(response.status_code, OK, response.text[:300])
        updated = response.json()
        self.assert_dividend_shape(updated)
        expected = {**self.item, "amount": 310, "quantity": None}
        for key in DIVIDEND_KEYS - {"updated_at"}:
            self.assertEqual(updated[key], expected[key], key)
        self.assertGreaterEqual(parse_uploaded_at(updated["updated_at"]), parse_uploaded_at(self.item["updated_at"]))
        self.assertEqual(self.dividends()["items"], [updated])
        again = self.patch_dividend(self.item["id"], {"date": "2026-04-21", "instrument": "현대차", "note": ""})
        self.assertEqual(again.status_code, OK, again.text[:300])
        self.assertEqual({k: again.json()[k] for k in ("date", "instrument", "quantity", "amount", "note")},
                         {"date": "2026-04-21", "instrument": "현대차", "quantity": None, "amount": 310, "note": ""})

    def test_patch_rejections_change_nothing(self):
        for body, field in (
            ({"date": None}, "date"), ({"instrument": None}, "instrument"), ({"amount": None}, "amount"),
            ({"instrument": ""}, "instrument"), ({"date": "2026-02-30"}, "date"), ({"quantity": 0}, "quantity"),
            ({"amount": -1}, "amount"), ({"amount": LIMIT}, "amount"), ({"note": "가" * 1001}, "note"),
            ({"unknown": 1}, ...), ({"id": str(uuid.uuid4())}, ...), ({"note": "바뀌면 안 됨", "id": str(uuid.uuid4())}, ...),
            ({"created_at": "2026-01-01T00:00:00Z"}, ...), ([], ...), ("x", ...),
        ):
            with self.subTest(str(body)):
                self.assert_invalid(self.patch_dividend(self.item["id"], body), field, str(body))
        self.assertEqual(self.dividends()["items"], [self.item])

    def test_delete_and_missing_ids(self):
        response = self.client.delete(f"/api/dividends/{self.item['id']}")
        self.assertEqual(response.status_code, OK, response.text[:300])
        self.assertEqual(response.json(), {"ok": True})
        self.assertEqual(self.dividends(), {"items": [], "total": 0, "total_amount": None})
        for response in (self.client.delete(f"/api/dividends/{self.item['id']}"),
                         self.patch_dividend(self.item["id"], {"note": "x"}),
                         self.patch_dividend(str(uuid.uuid4()), {"note": "x"}),
                         self.client.delete(f"/api/dividends/{uuid.uuid4()}")):
            with self.subTest(f"{response.request.method} {response.request.url.path}"):
                self.assert_error(response, 404)
                self.assertEqual(response.json(), {"detail": NOT_FOUND})


# ---------------------------------------------------------------------------
# 목록: 정렬·조건·합계
# ---------------------------------------------------------------------------


class DividendListTests(DividendCase):
    """지어낸 배당금 4건(만든 순서대로).

    D1 2026-01-10 기아       수량10 300
    D2 2026-03-05 KODEX 200  수량null 0
    D3 2026-03-05 기아       수량5  150
    D4 2026-02-01 현대차     수량2  80
    """

    def setUp(self):
        super().setUp()
        self.d1 = self.dividend(date="2026-01-10", instrument="기아", quantity=10, amount=300)
        self.d2 = self.dividend(date="2026-03-05", instrument="KODEX 200", amount=0)
        self.d3 = self.dividend(date="2026-03-05", instrument="기아", quantity=5, amount=150)
        self.d4 = self.dividend(date="2026-02-01", instrument="현대차", quantity=2, amount=80)

    def test_default_order_is_newest_first(self):
        body = self.dividends()
        self.assertEqual([i["id"] for i in body["items"]], self.ids(self.d3, self.d2, self.d4, self.d1),
                         "날짜 내림차순, 같은 날은 만든 시각 내림차순")
        self.assertEqual((body["total"], body["total_amount"]), (4, 530))
        self.assertEqual(self.listed_ids(order="desc"), self.ids(self.d3, self.d2, self.d4, self.d1))
        self.assertEqual(self.listed_ids(order="asc"), self.ids(self.d1, self.d4, self.d2, self.d3),
                         "asc는 날짜도 만든 시각도 오름차순")

    def test_unknown_order_is_422(self):
        for value in ("ASC", "newest", "date", "1"):
            with self.subTest(value):
                self.assert_query_invalid(self.client.get("/api/dividends", params={"order": value}), value)

    def test_period_includes_both_ends(self):
        for params, expected, amount in (
            ({"from_": "2026-02-01", "to": "2026-03-05"}, (self.d3, self.d2, self.d4), 230),
            ({"from_": "2026-03-05"}, (self.d3, self.d2), 150),
            ({"to": "2026-02-01"}, (self.d4, self.d1), 380),
            ({"from_": "2026-01-11", "to": "2026-01-31"}, (), None),
        ):
            with self.subTest(params):
                body = self.dividends(**params)
                self.assertEqual([i["id"] for i in body["items"]], self.ids(*expected))
                self.assertEqual((body["total"], body["total_amount"]), (len(expected), amount))

    def test_instrument_filter_is_exact_ignoring_case_and_spaces(self):
        for value, expected, amount in (
            ("기아", (self.d3, self.d1), 450),
            (" kodex   200 ", (self.d2,), 0),
            ("KODEX", (), None),
            ("기", (), None),
            ("", (self.d3, self.d2, self.d4, self.d1), 530),
        ):
            with self.subTest(value):
                body = self.dividends(instrument=value)
                self.assertEqual([i["id"] for i in body["items"]], self.ids(*expected))
                self.assertEqual((body["total"], body["total_amount"]), (len(expected), amount),
                                 "한 건도 없으면 null, 0원뿐이면 0")
        body = self.dividends(instrument="기아", order="asc", from_="2026-01-01", to="2026-12-31")
        self.assertEqual([i["id"] for i in body["items"]], self.ids(self.d1, self.d3))

    @requires("spaceless_names")
    def test_instrument_filter_ignores_every_space(self):
        self.assertEqual(self.listed_ids(instrument="kodex200"), self.ids(self.d2))

    def test_paging_keeps_whole_total_and_amount(self):
        body = self.dividends(limit=1, offset=1)
        self.assertEqual([i["id"] for i in body["items"]], self.ids(self.d2))
        self.assertEqual((body["total"], body["total_amount"]), (4, 530), "합계는 페이지가 아니라 조건에 맞는 전체")
        body = self.dividends(limit=2, offset=2, order="asc")
        self.assertEqual([i["id"] for i in body["items"]], self.ids(self.d2, self.d3))
        body = self.dividends(offset=10)
        self.assertEqual((body["items"], body["total"], body["total_amount"]), ([], 4, 530))
        self.assertEqual(len(self.dividends(limit=500)["items"]), 4)

    def test_default_limit_is_100(self):
        for index in range(101):
            self.dividend(date="2025-06-01", instrument="기아", amount=1)
        body = self.dividends()
        self.assertEqual((len(body["items"]), body["total"], body["total_amount"]), (100, 105, 530 + 101))

    def test_bad_queries_are_422(self):
        for params in ({"limit": 0}, {"limit": 501}, {"limit": "x"}, {"offset": -1}, {"from": "2026-02-30"},
                       {"to": "2026/03/05"}, {"from": "x"}):
            with self.subTest(params):
                self.assert_query_invalid(self.client.get("/api/dividends", params=params), str(params))


# ---------------------------------------------------------------------------
# F33 요약(GET /api/dividends/summary). 숫자는 모두 지어낸 작은 값이다.
# ---------------------------------------------------------------------------


class DividendSummaryTests(DividendCase):
    SUMMARY_KEYS = {"total_amount", "count", "dividend_amount", "interest_amount", "by_instrument", "by_month", "by_year"}

    def summary(self, **params):
        query = {key.rstrip("_"): value for key, value in params.items()}
        body = self.get_json("/api/dividends/summary", **query)
        self.assertEqual(set(body), self.SUMMARY_KEYS)
        for item in body["by_instrument"]:
            self.assertEqual(set(item), {"kind", "instrument", "amount", "count"})
        for item in body["by_month"]:
            self.assertEqual(set(item), {"month", "amount", "count", "dividend_amount", "interest_amount"})
        for item in body["by_year"]:
            self.assertEqual(set(item), {"year", "amount", "count", "dividend_amount", "interest_amount"})
        return body

    @staticmethod
    def inst(instrument, amount, count, kind="dividend"):
        return {"kind": kind, "instrument": instrument, "amount": amount, "count": count}

    @staticmethod
    def period(name, value, amount, count, dividend=None, interest=0):
        return {name: value, "amount": amount, "count": count,
                "dividend_amount": amount if dividend is None else dividend, "interest_amount": interest}

    def seed(self):
        self.dividend(date="2025-12-20", instrument="현대차", amount=40)
        self.dividend(date="2026-01-10", instrument="기아", amount=30)
        self.dividend(date="2026-01-31", instrument="KODEX 200", amount=0)
        self.dividend(date="2026-03-05", instrument="기아", amount=20)
        self.dividend(date="2026-03-06", instrument="삼성전자", amount=50)

    def test_empty_is_null_zero_and_empty_lists(self):
        empty = {"total_amount": None, "count": 0, "dividend_amount": None, "interest_amount": None,
                 "by_instrument": [], "by_month": [], "by_year": []}
        self.assertEqual(self.summary(), empty)
        self.seed()
        self.assertEqual(self.summary(from_="2026-02-01", to="2026-02-28"), empty)

    def test_groups_and_ordering(self):
        self.seed()
        self.assertEqual(self.summary(), {
            "total_amount": 140,
            "count": 5,
            "dividend_amount": 140,
            "interest_amount": None,
            "by_instrument": [
                self.inst("기아", 50, 2),
                self.inst("삼성전자", 50, 1),
                self.inst("현대차", 40, 1),
                self.inst("KODEX 200", 0, 1),
            ],
            "by_month": [
                self.period("month", "2025-12", 40, 1),
                self.period("month", "2026-01", 30, 2),
                self.period("month", "2026-03", 70, 2),
            ],
            "by_year": [
                self.period("year", "2025", 40, 1),
                self.period("year", "2026", 140 - 40, 4),
            ],
        })

    def test_same_instrument_rule_and_stored_name(self):
        self.dividend(date="2026-01-10", instrument="KODEX 200", amount=3)
        self.dividend(date="2026-02-10", instrument=" kodex   200 ", amount=4)
        self.assertEqual(self.summary()["by_instrument"], [self.inst("KODEX 200", 7, 2)])

    def test_period_includes_both_ends(self):
        self.seed()
        body = self.summary(from_="2026-01-31", to="2026-03-05")
        self.assertEqual((body["total_amount"], body["count"]), (20, 2))
        self.assertEqual(body["by_instrument"], [self.inst("기아", 20, 1), self.inst("KODEX 200", 0, 1)])
        self.assertEqual([m["month"] for m in body["by_month"]], ["2026-01", "2026-03"])
        self.assertEqual(body["by_year"], [self.period("year", "2026", 20, 2)])
        self.assertEqual(self.summary(to="2025-12-20")["count"], 1)
        self.assertEqual(self.summary(from_="2026-03-06")["by_instrument"], [self.inst("삼성전자", 50, 1)])

    def test_bad_period_is_422(self):
        for params in ({"from": "2026-02-30"}, {"to": "2026/03/05"}, {"from": "x"}):
            with self.subTest(params):
                self.assert_query_invalid(self.client.get("/api/dividends/summary", params=params), str(params))


# ---------------------------------------------------------------------------
# 대시보드
# ---------------------------------------------------------------------------


class DividendDashboardTests(DividendCase):
    def test_empty_dashboard_has_zero_count_and_null_amount(self):
        totals = self.totals()
        self.assertEqual((totals["dividends"], totals["dividend_amount"]), (0, None))
        self.trade(date="2026-02-02", side="buy", instrument="기아", amount=100)
        totals = self.totals()
        self.assertEqual((totals["dividends"], totals["dividend_amount"]), (0, None))

    def test_totals_count_dividends_in_range(self):
        self.dividend(date="2026-01-10", instrument="기아", amount=300)
        self.dividend(date="2026-02-01", instrument="현대차", quantity=2, amount=80)
        self.dividend(date="2026-03-05", instrument="KODEX 200", amount=0)
        for params, expected in (
            ({}, (3, 380)),
            ({"from_": "2026-02-01", "to": "2026-03-05"}, (2, 80)),
            ({"from_": "2026-03-05"}, (1, 0)),
            ({"to": "2026-01-10"}, (1, 300)),
            ({"from_": "2026-01-11", "to": "2026-01-31"}, (0, None)),
        ):
            with self.subTest(params):
                totals = self.totals(**params)
                self.assertEqual((totals["dividends"], totals["dividend_amount"]), expected)

    def test_scope_does_not_change_dividends(self):
        self.trade(date="2026-02-02", side="buy", instrument="기아", amount=100, status="needs_review")
        self.dividend(date="2026-02-03", instrument="기아", amount=40)
        for scope in ("all", "confirmed"):
            with self.subTest(scope):
                totals = self.totals(scope=scope)
                self.assertEqual((totals["dividends"], totals["dividend_amount"]), (1, 40))

    def test_other_dashboard_values_are_unchanged(self):
        self.trade(date="2026-02-01", side="buy", instrument="기아", quantity=2, amount=200)
        self.trade(date="2026-02-10", side="sell", instrument="기아", quantity=1, amount=150, realized_pnl=50)
        self.trade(date="2026-02-10", side="sell", instrument="현대차", quantity=1, amount=20)
        before = {str(p): self.get_json("/api/dashboard", **p) for p in ({}, {"from": "2026-02-05"}, {"scope": "confirmed"})}
        # 거래가 없는 날·종목·기간 밖에도 배당금을 둔다. 실현손익·매수·매도 합계와 날짜·종목 줄에 섞이면 안 된다.
        self.dividend(date="2026-02-10", instrument="기아", quantity=1, amount=70)
        self.dividend(date="2026-01-05", instrument="NAVER", amount=30)
        self.dividend(date="2026-03-01", instrument="기아", amount=10)
        for params in ({}, {"from": "2026-02-05"}, {"scope": "confirmed"}):
            with self.subTest(params):
                after = self.get_json("/api/dashboard", **params)
                old = before[str(params)]
                strip = lambda body: {**body, "totals": {k: v for k, v in body["totals"].items()  # noqa: E731
                                                         if k not in ("dividends", "dividend_amount",
                                                                      "interest", "interest_amount")}}
                self.assertEqual(strip(after), strip(old), "배당금이 다른 합계·줄·범위를 바꿨습니다")
        totals = self.totals()
        self.assertEqual((totals["dividends"], totals["dividend_amount"], totals["realized_pnl"], totals["trades"]),
                         (3, 110, 50, 3))
        self.assertEqual(self.totals(from_="2026-02-05")["dividend_amount"], 80)

    def test_dividends_only(self):
        self.dividend(date="2026-04-20", instrument="기아", amount=25)
        body = self.get_json("/api/dashboard")
        self.assertEqual((body["totals"]["trades"], body["totals"]["realized_pnl"], body["totals"]["buy_amount"],
                          body["totals"]["sell_amount"], body["totals"]["instruments"]), (0, None, None, None, 0))
        self.assertEqual((body["totals"]["dividends"], body["totals"]["dividend_amount"]), (1, 25))
        self.assertEqual(body["range"], {"from": None, "to": None, "first_date": None, "last_date": None},
                         "range.first_date·last_date는 거래의 날짜다")
        for key in ("by_month", "by_date", "by_instrument", "recent"):
            self.assertEqual(body[key], [], key)

    def test_edit_and_delete_move_the_totals(self):
        item = self.dividend(date="2026-04-20", instrument="기아", amount=25)
        self.assertEqual(self.patch_dividend(item["id"], {"amount": 40}).status_code, OK)
        self.assertEqual(self.totals()["dividend_amount"], 40)
        self.assertEqual(self.patch_dividend(item["id"], {"date": "2026-05-01"}).status_code, OK)
        self.assertEqual(self.totals(to="2026-04-30")["dividends"], 0)
        self.assertEqual(self.client.delete(f"/api/dividends/{item['id']}").status_code, OK)
        self.assertEqual((self.totals()["dividends"], self.totals()["dividend_amount"]), (0, None))

    @requires("trades_csv")
    def test_trade_csv_export_does_not_include_dividends(self):
        self.trade(date="2026-02-01", side="buy", instrument="기아", quantity=2, amount=200)
        before = self.client.get("/api/export/trades.csv")
        self.assertEqual(before.status_code, OK)
        self.dividend(date="2026-02-02", instrument="기아", quantity=2, amount=12345, note="배당표지")
        after = self.client.get("/api/export/trades.csv")
        self.assertEqual(after.status_code, OK)
        self.assertEqual(after.content, before.content)

    @requires("trade_stats")
    def test_trade_stats_ignore_dividends(self):
        self.trade(date="2026-02-01", side="sell", instrument="기아", quantity=1, amount=150, realized_pnl=50)
        before = self.get_json("/api/trades/stats")
        self.dividend(date="2026-02-01", instrument="기아", amount=70)
        self.assertEqual(self.get_json("/api/trades/stats"), before)

    @requires("backup")
    def test_backup_still_downloads_with_dividends(self):
        """계약: 백업 zip은 DB 사본이라 배당금도 들어간다. 여기서는 내려받기가 깨지지 않는지만 본다."""
        self.dividend(date="2026-02-01", instrument="기아", amount=70)
        response = self.client.get("/api/export/backup")
        self.assertEqual(response.status_code, OK, response.text[:300])
        with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
            self.assertIsNone(archive.testzip())


# ---------------------------------------------------------------------------
# F34: 이자 기록(kind)
# ---------------------------------------------------------------------------


class InterestTests(DividendCase):
    def summary(self, **params):
        query = {key.rstrip("_"): value for key, value in params.items()}
        return self.get_json("/api/dividends/summary", **query)

    def test_kind_defaults_to_dividend_and_is_validated(self):
        self.assertEqual(self.dividend(date="2026-04-20", instrument="기아", amount=5)["kind"], "dividend")
        self.assertEqual(self.dividend(date="2026-04-20", instrument="기아", amount=5, kind="dividend")["kind"],
                         "dividend")
        interest = self.dividend(date="2026-04-21", instrument="CMA", amount=3, kind="interest")
        self.assertEqual((interest["kind"], interest["instrument"], interest["quantity"]), ("interest", "CMA", None))
        self.assertIsNone(self.dividend(date="2026-04-21", instrument="CMA", amount=1, kind="interest",
                                        quantity=None)["quantity"])
        base = {"date": "2026-04-20", "instrument": "CMA", "amount": 1}
        for kind in ("bonus", "", "Interest", None, 1, ["interest"]):
            with self.subTest(kind=kind):
                self.assert_invalid(self.client.post("/api/dividends", json={**base, "kind": kind}), "kind", str(kind))
        self.assert_invalid(self.client.post("/api/dividends", json={**base, "kind": "interest", "quantity": 2}),
                            "quantity", "이자에 수량")
        self.assertEqual(self.dividends()["total"], 4)

    def test_patch_kind(self):
        item = self.dividend(date="2026-04-20", instrument="기아", quantity=10, amount=30)
        for body, field in (({"kind": None}, "kind"), ({"kind": "x"}, "kind"),
                            ({"kind": "interest", "quantity": 3}, "quantity")):
            with self.subTest(body):
                self.assert_invalid(self.patch_dividend(item["id"], body), field, str(body))
        self.assertEqual(self.dividends()["items"], [item])
        response = self.patch_dividend(item["id"], {"kind": "interest"})
        self.assertEqual(response.status_code, OK, response.text[:300])
        self.assertEqual((response.json()["kind"], response.json()["quantity"], response.json()["amount"]),
                         ("interest", None, 30), "이자로 바꾸면 기존 수량을 비운다")
        self.assert_invalid(self.patch_dividend(item["id"], {"quantity": 2}), "quantity", "이자 기록에 수량")
        back = self.patch_dividend(item["id"], {"kind": "dividend", "quantity": 4})
        self.assertEqual(back.status_code, OK, back.text[:300])
        self.assertEqual((back.json()["kind"], back.json()["quantity"]), ("dividend", 4))

    def test_kind_query_on_list(self):
        a = self.dividend(date="2026-01-10", instrument="기아", amount=30)
        b = self.dividend(date="2026-01-20", instrument="CMA", amount=2, kind="interest")
        c = self.dividend(date="2026-02-20", instrument="CMA", amount=3, kind="interest")
        body = self.dividends(kind="interest")
        self.assertEqual(([i["id"] for i in body["items"]], body["total"], body["total_amount"]),
                         ([c["id"], b["id"]], 2, 5))
        body = self.dividends(kind="dividend")
        self.assertEqual(([i["id"] for i in body["items"]], body["total"], body["total_amount"]), ([a["id"]], 1, 30))
        for params in ({}, {"kind": ""}):
            with self.subTest(params):
                self.assertEqual((self.dividends(**params)["total"], self.dividends(**params)["total_amount"]), (3, 35))
        self.assertEqual(self.dividends(kind="interest", instrument="cma", to="2026-01-31")["total_amount"], 2)
        for path in ("/api/dividends", "/api/dividends/summary"):
            for kind in ("x", "INTEREST", "dividends"):
                with self.subTest(path=path, kind=kind):
                    self.assert_query_invalid(self.client.get(path, params={"kind": kind}), f"{path} {kind}")

    def test_summary_splits_dividend_and_interest(self):
        self.dividend(date="2025-12-20", instrument="기아", amount=40)
        self.dividend(date="2026-01-10", instrument="기아", amount=30)
        self.dividend(date="2026-01-15", instrument="CMA", amount=5, kind="interest")
        self.dividend(date="2026-02-15", instrument="CMA", amount=6, kind="interest")
        self.dividend(date="2026-02-15", instrument="기아", amount=7, kind="interest")
        self.assertEqual(self.summary(), {
            "total_amount": 88,
            "count": 5,
            "dividend_amount": 70,
            "interest_amount": 18,
            "by_instrument": [
                {"kind": "dividend", "instrument": "기아", "amount": 70, "count": 2},
                {"kind": "interest", "instrument": "CMA", "amount": 11, "count": 2},
                {"kind": "interest", "instrument": "기아", "amount": 7, "count": 1},
            ],
            "by_month": [
                {"month": "2025-12", "amount": 40, "count": 1, "dividend_amount": 40, "interest_amount": 0},
                {"month": "2026-01", "amount": 35, "count": 2, "dividend_amount": 30, "interest_amount": 5},
                {"month": "2026-02", "amount": 13, "count": 2, "dividend_amount": 0, "interest_amount": 13},
            ],
            "by_year": [
                {"year": "2025", "amount": 40, "count": 1, "dividend_amount": 40, "interest_amount": 0},
                {"year": "2026", "amount": 48, "count": 4, "dividend_amount": 30, "interest_amount": 18},
            ],
        })
        interest = self.summary(kind="interest")
        self.assertEqual((interest["total_amount"], interest["count"], interest["dividend_amount"],
                          interest["interest_amount"]), (18, 3, None, 18))
        self.assertEqual([i["kind"] for i in interest["by_instrument"]], ["interest", "interest"])
        self.assertEqual(interest["by_year"], [{"year": "2026", "amount": 18, "count": 3,
                                                "dividend_amount": 0, "interest_amount": 18}])
        dividend = self.summary(kind="dividend", from_="2026-01-01")
        self.assertEqual((dividend["total_amount"], dividend["dividend_amount"], dividend["interest_amount"]),
                         (30, 30, None))

    def test_dashboard_keeps_dividends_and_adds_interest(self):
        totals = self.totals()
        self.assertEqual((totals["dividends"], totals["dividend_amount"], totals["interest"], totals["interest_amount"]),
                         (0, None, 0, None))
        self.dividend(date="2026-01-10", instrument="기아", amount=30)
        totals = self.totals()
        self.assertEqual((totals["interest"], totals["interest_amount"]), (0, None))
        self.dividend(date="2026-01-20", instrument="CMA", amount=2, kind="interest")
        self.dividend(date="2026-02-20", instrument="CMA", amount=0, kind="interest")
        totals = self.totals()
        self.assertEqual((totals["dividends"], totals["dividend_amount"], totals["interest"], totals["interest_amount"]),
                         (1, 30, 2, 2))
        totals = self.totals(from_="2026-02-01")
        self.assertEqual((totals["dividends"], totals["dividend_amount"], totals["interest"], totals["interest_amount"]),
                         (0, None, 1, 0))

    def test_existing_rows_become_dividends(self):
        """F34 전에 만든 DB(kind 열 없음)를 열면 기존 기록은 모두 배당금이다."""
        item = self.dividend(date="2026-04-20", instrument="기아", quantity=3, amount=9)
        data_dir = self.data_dir
        self.server.close()
        with sqlite3.connect(data_dir / "moa.sqlite3") as connection:
            connection.execute("ALTER TABLE dividends DROP COLUMN kind")
        connection.close()
        self.server = self.start_server(data_dir=data_dir)
        self.client = self.server.client
        self.assertTrue(self.login().is_success)
        listed = self.dividends()["items"]
        self.assertEqual(listed, [{**item, "kind": "dividend"}])
        self.assertEqual(self.dividend(date="2026-04-21", instrument="CMA", amount=1, kind="interest")["kind"],
                         "interest")


# ---------------------------------------------------------------------------
# 인증: 세션만, 기기 토큰에는 열지 않는다
# ---------------------------------------------------------------------------


class DividendAccessTests(DividendCase):
    def requests(self, item_id):
        body = {"date": "2026-04-20", "instrument": "기아", "amount": 1}
        return (
            ("GET", "/api/dividends", {}),
            ("GET", "/api/dividends/summary", {}),
            ("POST", "/api/dividends", {"json": body}),
            ("PATCH", f"/api/dividends/{item_id}", {"json": {"note": "x"}}),
            ("DELETE", f"/api/dividends/{item_id}", {}),
        )

    def test_needs_login_and_same_origin(self):
        item = self.dividend(date="2026-04-20", instrument="기아", amount=5)
        response = self.client.post("/api/dividends", json={"date": "2026-04-20", "instrument": "기아", "amount": 1},
                                    headers={"Origin": "http://evil.example"})
        self.assert_error(response, 403)
        anonymous = TestClient(self.server.address, raise_server_exceptions=False)
        for method, path, kwargs in self.requests(item["id"]):
            with self.subTest(f"로그인 없음 {method} {path}"):
                self.assert_error(anonymous.request(method, path, **kwargs), 401)
        self.assertEqual(self.dividends()["items"], [item])

    @requires("devices")
    def test_device_token_is_refused(self):
        item = self.dividend(date="2026-04-20", instrument="기아", amount=5)
        paired = TestClient(self.server.address, raise_server_exceptions=False).post(
            "/api/devices/pair", json={"username": self.USERNAME, "password": self.PASSWORD, "name": "합성 폰"})
        self.assertEqual(paired.status_code, OK, f"시험 전제: 기기 연결 {paired.text[:200]}")
        token = paired.json()["token"]
        device = TestClient(self.server.address, raise_server_exceptions=False)
        self.assertEqual(device.get("/api/devices/me", headers={"Authorization": f"Bearer {token}"}).status_code, OK,
                         "시험 전제: 토큰이 살아 있다")
        for method, path, kwargs in self.requests(item["id"]):
            with self.subTest(f"기기 토큰 {method} {path}"):
                response = device.request(method, path, headers={"Authorization": f"Bearer {token}"}, **kwargs)
                self.assert_error(response, 401, "기기 토큰에는 열지 않는다(허용 목록 밖은 401)")
        self.assertEqual(self.dividends()["items"], [item], "기기 토큰 요청이 아무것도 바꾸지 않았다")
