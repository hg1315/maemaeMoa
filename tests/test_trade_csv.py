"""거래 CSV 내보내기·가져오기 계약 테스트. 기준: docs/api-contract.md "통계·보유·내보내기 › 내보내기·가져오기".

숫자는 지어낸 작은 값이다. 왕복(내보낸 파일을 그대로 가져오기), 수식 주입, CP949, 전부 아니면 전무를 본다.
"""

import csv
import io
import re
import sys
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from moa_testkit import SEOUL, media_type  # noqa: E402
from test_ledger import LedgerCase  # noqa: E402

HEADER = ["날짜", "종목", "구분", "수량", "단가", "금액", "실현손익", "상태", "태그", "메모"]
COMPARED = ("date", "instrument", "side", "quantity", "price", "amount", "realized_pnl", "status", "tags", "note")
BOM = b"\xef\xbb\xbf"
MAX_BYTES = 1_000_000   # 계약 101d170: 1MB = 1,000,000바이트
MAX_ROWS = 5000


def csv_of_size(size):
    """머리글 + 메모로 길이를 맞춘 줄들로 정확히 size바이트인 UTF-8 CSV를 만든다(한 줄 최대 1000바이트)."""
    def row(memo_length):
        return ["2026-02-01", "", "매수", "1", "", "", "", "확인", "", "x" * memo_length]

    base = len(csv_bytes([]))
    unit = len(csv_bytes([row(0)])) - base   # 메모가 빈 줄의 바이트 수
    rows, remaining = [], size - base
    while remaining > 0:
        take = min(1000, remaining)
        if take < unit:
            raise ValueError("남은 바이트가 한 줄보다 작다")
        if 0 < remaining - take < unit:   # 마지막에 너무 짧은 줄이 남지 않게 나눈다
            take = remaining - unit
        rows.append(row(take - unit))
        remaining -= take
    data = csv_bytes(rows)
    assert len(data) == size, (len(data), size)
    return data, len(rows)


def csv_bytes(rows, header=HEADER, encoding="utf-8", bom=False):
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer)
    if header is not None:
        writer.writerow(header)
    writer.writerows(rows)
    data = buffer.getvalue().encode(encoding)
    return (BOM + data) if bom else data


def parse_csv(content):
    text = content.decode("utf-8-sig")
    return list(csv.reader(io.StringIO(text, newline="")))


class CsvCase(LedgerCase):
    def export(self, **params):
        query = {key.rstrip("_"): value for key, value in params.items()}
        response = self.client.get("/api/export/trades.csv", params=query or None)
        self.assertEqual(response.status_code, 200, response.text[:300])
        return response

    def export_rows(self, **params):
        rows = parse_csv(self.export(**params).content)
        self.assertEqual(rows[0], HEADER)
        return rows[1:]

    def import_csv(self, data, dry_run=False, filename="trades.csv", content_type="text/csv"):
        return self.client.post(
            "/api/import/trades", params={"dry_run": "1"} if dry_run else None,
            files={"file": (filename, data, content_type)},
        )

    def import_ok(self, data, dry_run=False, **kwargs):
        response = self.import_csv(data, dry_run=dry_run, **kwargs)
        self.assertEqual(response.status_code, 200, response.text[:500])
        body = response.json()
        self.assertEqual(set(body), {"rows", "valid", "created", "errors"})
        for error in body["errors"]:
            self.assertEqual(set(error), {"row", "field", "message"})
            self.assertIs(type(error["row"]), int)
            self.assertIsInstance(error["message"], str)
            self.assertRegex(error["message"], r"[가-힣]", "오류 문구는 한국어")
        return body

    def comparable(self, trades):
        return sorted(
            (tuple(tuple(t[k]) if k == "tags" else t[k] for k in COMPARED) for t in trades),
            key=repr,
        )

    def delete_all_trades(self):
        for trade in self.trades(limit=500)["items"]:
            self.assertEqual(self.client.delete(f"/api/trades/{trade['id']}").status_code, 200)
        self.assertEqual(self.trades()["total"], 0)


# ---------------------------------------------------------------------------
# 내보내기
# ---------------------------------------------------------------------------


class ExportTests(CsvCase):
    REQUIRES = ("trades_csv", "trade_tags")

    def setUp(self):
        super().setUp()
        self.e1 = self.trade(date="2026-02-03", side="buy", instrument="기아", quantity=10, price=100, amount=1000,
                             tags=["분할매수", "ETF"], note='메모, 쉼표 "따옴표"\n줄바꿈')
        self.e2 = self.trade(date="2026-02-01", side="sell", amount=500, realized_pnl=-30, status="needs_review",
                             note="=SUM(A1)")
        self.e3 = self.trade(date="2026-02-02", side="sell", instrument="현대차", quantity=1, price=0, amount=0,
                             realized_pnl=0, tags=["@태그"], note="+1")
        self.e4 = self.trade(date="2026-02-04", side="buy", instrument="-레버리지", quantity=2, note="-메모")

    def test_headers_and_file_name(self):
        response = self.export()
        self.assertEqual(media_type(response), "text/csv")
        self.assertIn("charset=utf-8", response.headers["content-type"].lower().replace(" ", ""))
        self.assertTrue(response.content.startswith(BOM), "엑셀에서 한글이 깨지지 않게 BOM으로 시작해야 합니다.")
        disposition = response.headers.get("content-disposition", "")
        match = re.fullmatch(r'attachment;\s*filename="maemae-moa-trades-(\d{8})\.csv"', disposition)
        self.assertIsNotNone(match, disposition)
        self.assertEqual(match.group(1), datetime.now(SEOUL).strftime("%Y%m%d"), "A59: 날짜는 Asia/Seoul 오늘")
        self.assertIn("no-store", response.headers.get("cache-control", ""))

    def test_rows_in_date_order_with_blank_for_null(self):
        self.assertEqual(self.export_rows(), [
            ["2026-02-01", "", "매도", "", "", "500", "-30", "확인 전", "", "'=SUM(A1)"],
            ["2026-02-02", "현대차", "매도", "1", "0", "0", "0", "확인", "'@태그", "'+1"],
            ["2026-02-03", "기아", "매수", "10", "100", "1000", "", "확인", "분할매수;ETF", '메모, 쉼표 "따옴표"\n줄바꿈'],
            ["2026-02-04", "'-레버리지", "매수", "2", "", "", "", "확인", "", "'-메모"],
        ])

    def test_tab_at_the_start_of_a_text_column_is_escaped(self):
        trade = self.trade(date="2026-02-05", side="buy", note="\t탭으로 시작")
        if not trade["note"].startswith("\t"):
            self.skipTest("메모의 앞 탭을 저장하지 않는다(계약에 없음). 내보내기 규칙은 확인할 수 없다.")
        self.assertEqual(self.export_rows()[-1][-1], "'\t탭으로 시작")

    def test_same_filters_as_the_trade_list_and_no_paging(self):
        self.assertEqual([row[0] for row in self.export_rows(instrument="기아")], ["2026-02-03"])
        self.assertEqual([row[0] for row in self.export_rows(side="sell")], ["2026-02-01", "2026-02-02"])
        self.assertEqual([row[0] for row in self.export_rows(from_="2026-02-02", to="2026-02-03")],
                         ["2026-02-02", "2026-02-03"])
        self.assertEqual([row[0] for row in self.export_rows(status="needs_review")], ["2026-02-01"])
        self.assertEqual([row[0] for row in self.export_rows(no_instrument="1")], ["2026-02-01"])
        self.assertEqual([row[0] for row in self.export_rows(tag="etf")], ["2026-02-03"])
        for index in range(110):
            self.trade(date="2025-12-01", side="buy", quantity=index + 1)
        self.assertEqual(len(self.export_rows()), 114, "목록의 기본 100건에서 끊겼습니다.")

    def test_invalid_query_and_login(self):
        for params in ({"date": "2026-02-30"}, {"side": "both"}):
            with self.subTest(str(params)):
                self.assert_error(self.client.get("/api/export/trades.csv", params=params), 422)
        self.forget_cookies()
        self.assert_error(self.client.get("/api/export/trades.csv"), 401)


# ---------------------------------------------------------------------------
# 가져오기
# ---------------------------------------------------------------------------


class ImportTests(CsvCase):
    REQUIRES = ("trades_import", "trade_tags")

    def test_valid_file_creates_manual_trades(self):
        data = csv_bytes([
            ["2026-02-01", "기아", "매수", "10", "100", "1000", "", "확인 전", "분할매수;ETF", "메모"],
            ["2026-02-02", "", "매도", "", "", "500", "-30", "확인", "", ""],
        ])
        self.assertEqual(self.import_ok(data), {"rows": 2, "valid": 2, "created": 2, "errors": []})
        items = self.trades()["items"]
        self.assertEqual(self.comparable(items), self.comparable([
            {"date": "2026-02-01", "instrument": "기아", "side": "buy", "quantity": 10, "price": 100,
             "amount": 1000, "realized_pnl": None, "status": "needs_review", "tags": ["분할매수", "ETF"], "note": "메모"},
            {"date": "2026-02-02", "instrument": None, "side": "sell", "quantity": None, "price": None,
             "amount": 500, "realized_pnl": -30, "status": "confirmed", "tags": [], "note": ""},
        ]))
        for trade in items:
            self.assertEqual((trade["source"], trade["asset_id"]), ("manual", None))

    def test_optional_columns_may_be_missing(self):
        data = csv_bytes([["2026-02-01", "기아", "매수", "1", "", "", ""]], header=HEADER[:7])
        self.assertEqual(self.import_ok(data)["created"], 1)
        trade = self.trades()["items"][0]
        self.assertEqual((trade["status"], trade["tags"], trade["note"], trade["source"]),
                         ("confirmed", [], "", "manual"))

    def test_dry_run_checks_without_saving(self):
        data = csv_bytes([["2026-02-01", "기아", "매수", "1", "", "", "", "확인", "", ""]] * 3)
        self.assertEqual(self.import_ok(data, dry_run=True), {"rows": 3, "valid": 3, "created": 0, "errors": []})
        self.assertEqual(self.trades()["total"], 0)

    def test_one_bad_row_saves_nothing(self):
        data = csv_bytes([
            ["2026-02-01", "기아", "매수", "1", "", "", "", "확인", "", ""],
            ["2026-02-30", "기아", "매수", "1", "", "", "", "확인", "", ""],     # 없는 날짜
            ["2026-02-03", "기아", "매수", "1", "", "", "", "확인", "", ""],
        ])
        body = self.import_ok(data)
        self.assertEqual((body["rows"], body["valid"], body["created"]), (3, 2, 0))
        self.assertEqual([(e["row"], e["field"]) for e in body["errors"]], [(2, "날짜")], "field는 CSV 열 이름")
        self.assertEqual(self.trades()["total"], 0, "오류가 있는데 일부를 저장했습니다.")
        self.assertEqual(self.import_ok(data, dry_run=True)["created"], 0)

    def test_same_validation_as_post_trades(self):
        good = ["2026-02-01", "기아", "매수", "1", "", "", "", "확인", "", ""]
        eleven = ";".join(f"t{index}" for index in range(11))
        cases = [
            (["2026-02-01", "기아", "보유", "1", "", "", "", "확인", "", ""], "구분"),
            (["2026-02-01", "기아", "매수", "1", "", "", "10", "확인", "", ""], "실현손익"),   # 매수에 손익
            (["2026-02-01", "기아", "매수", "0", "", "", "", "확인", "", ""], "수량"),
            (["2026-02-01", "기아", "매수", "1.5", "", "", "", "확인", "", ""], "수량"),         # 소수점은 받지 않는다
            (["2026-02-01", "기아", "매수", "1", "-1", "", "", "확인", "", ""], "단가"),
            (["2026-02-01", "기아", "매수", "1", "", "1e3", "", "확인", "", ""], "금액"),
            (["2026-02-01", "기아", "매수", "1", "", "1,200.5", "", "확인", "", ""], "금액"),
            (["2026-02-01", "기아", "매도", "1", "", "", "10,000,000,000,000", "확인", "", ""], "실현손익"),  # 10^13
            (["2026/02/01", "기아", "매수", "1", "", "", "", "확인", "", ""], "날짜"),
            (["", "기아", "매수", "1", "", "", "", "확인", "", ""], "날짜"),
            (["2026-02-01", "기아", "매수", "1", "", "", "", "완료", "", ""], "상태"),
            (["2026-02-01", "기아", "매수", "1", "", "", "", "확인", eleven, ""], "태그"),
            (["2026-02-01", "기아", "매수", "1", "", "", "", "확인", "a,b", ""], "태그"),
            (["2026-02-01", "기아", "매수", "1", "", "", "", "확인", "", "가" * 1001], "메모"),
            (["2026-02-01", "가" * 61, "매수", "1", "", "", "", "확인", "", ""], "종목"),
        ]
        for row, field in cases:
            with self.subTest(field=field, row=row[:7]):
                body = self.import_ok(csv_bytes([good, row]))
                self.assertEqual(body["created"], 0)
                self.assertEqual([(e["row"], e["field"]) for e in body["errors"]], [(2, field)])
        self.assertEqual(self.trades()["total"], 0)

    def test_thousands_separators_are_accepted(self):
        data = csv_bytes([["2026-02-01", "기아", "매도", "1,000", "1,200", "1,200,000", "-3,000", "확인", "", ""]])
        self.assertEqual(self.import_ok(data)["created"], 1)
        trade = self.trades()["items"][0]
        self.assertEqual((trade["quantity"], trade["price"], trade["amount"], trade["realized_pnl"]),
                         (1000, 1200, 1200000, -3000))

    def test_file_level_errors_are_422_and_save_nothing(self):
        row = ["2026-02-01", "기아", "매수", "1", "", "", "", "확인", "", ""]
        cases = {
            "구분 열 없음": csv_bytes([row[:2] + row[3:]], header=HEADER[:2] + HEADER[3:]),
            "날짜 열 없음": csv_bytes([row[1:]], header=HEADER[1:]),
            "알 수 없는 열": csv_bytes([row + ["10"]], header=HEADER + ["수수료"]),
            "머리글 없음(빈 파일)": b"",
            "UTF-8도 CP949도 아님": csv_bytes([row]) + b"2026-02-02,\xff\xff,\xeb\xa7\xa4\xec\x88\x98,1\r\n",
        }
        for label, data in cases.items():
            with self.subTest(label):
                self.assert_error(self.import_csv(data), 422, label)
                self.assert_error(self.import_csv(data, dry_run=True), 422, label)
        self.assertEqual(self.trades()["total"], 0)

    def test_every_bad_row_is_reported(self):
        data = csv_bytes([
            ["2026-02-01", "기아", "보유", "1", "", "", "", "확인", "", ""],
            ["2026-02-02", "기아", "매수", "1", "", "", "", "확인", "", ""],
            ["2026-02-03", "기아", "매수", "1", "", "", "5", "확인", "", ""],
        ])
        body = self.import_ok(data)
        self.assertEqual((body["rows"], body["valid"], body["created"]), (3, 1, 0))
        self.assertEqual([e["row"] for e in body["errors"]], [1, 3], "row는 머리글 다음 줄이 1")

    def test_encodings(self):
        rows = [["2026-02-01", "삼성전자", "매수", "1", "", "", "", "확인", "장기", "한글 메모"]]
        for label, data in (
            ("UTF-8", csv_bytes(rows)),
            ("UTF-8 BOM", csv_bytes(rows, bom=True)),
            ("CP949", csv_bytes(rows, encoding="cp949")),
        ):
            with self.subTest(label):
                self.assertEqual(self.import_ok(data)["created"], 1)
                trade = self.trades()["items"][0]
                self.assertEqual((trade["instrument"], trade["tags"], trade["note"]), ("삼성전자", ["장기"], "한글 메모"))
                self.delete_all_trades()

    def test_escape_quote_is_removed(self):
        data = csv_bytes([["2026-02-01", "'-레버리지", "매수", "1", "", "", "", "확인", "'@태그", "'=1+1"]])
        self.assertEqual(self.import_ok(data)["created"], 1)
        trade = self.trades()["items"][0]
        self.assertEqual((trade["instrument"], trade["tags"], trade["note"]), ("-레버리지", ["@태그"], "=1+1"))

    def test_row_limit(self):
        row = ["2026-02-01", "", "매수", "1", "", "", "", "확인", "", ""]
        body = self.import_ok(csv_bytes([row] * MAX_ROWS), dry_run=True)
        self.assertEqual((body["rows"], body["valid"], body["created"]), (MAX_ROWS, MAX_ROWS, 0))
        self.assert_error(self.import_csv(csv_bytes([row] * (MAX_ROWS + 1))), 413, "5001행")
        self.assert_error(self.import_csv(csv_bytes([row] * (MAX_ROWS + 1)), dry_run=True), 413, "5001행 dry_run")
        self.assertEqual(self.trades()["total"], 0)

    def test_byte_limit(self):
        exact, rows = csv_of_size(MAX_BYTES)
        body = self.import_ok(exact, dry_run=True)
        self.assertEqual((body["rows"], body["valid"]), (rows, rows))
        over, _ = csv_of_size(MAX_BYTES + 1)
        self.assert_error(self.import_csv(over), 413, "1,000,001바이트")
        self.assertEqual(self.trades()["total"], 0)

    def test_needs_login_and_same_origin(self):
        data = csv_bytes([["2026-02-01", "", "매수", "1", "", "", "", "확인", "", ""]])
        self.assert_error(self.client.post("/api/import/trades", files={"file": ("t.csv", data, "text/csv")},
                                           headers={"Origin": "http://evil.example"}), 403)
        self.forget_cookies()
        self.assert_error(self.import_csv(data), 401)
        self.assertTrue(self.login().is_success)
        self.assertEqual(self.trades()["total"], 0)


class RoundTripTests(CsvCase):
    REQUIRES = ("trades_csv", "trades_import", "trade_tags")

    def test_exported_file_imports_as_the_same_trades(self):
        asset = self.upload_one()
        made = [
            self.trade(date="2026-02-03", side="buy", instrument="기아", quantity=10, price=100, amount=1000,
                       tags=["분할매수", "ETF"], note='쉼표, "따옴표"\n둘째 줄', asset_id=asset["id"]),
            self.trade(date="2026-02-01", side="sell", amount=500, realized_pnl=-30, status="needs_review",
                       note="=HYPERLINK(\"http://example.invalid\")"),
            self.trade(date="2026-02-02", side="sell", instrument="현대차", quantity=1, price=0, amount=0,
                       realized_pnl=0, tags=["@태그", "+태그"], note="+1"),
            self.trade(date="2026-02-02", side="buy", instrument="-레버리지", quantity=2, note="-"),
            self.trade(date="2026-02-04", side="sell", instrument="KODEX 200", quantity=3, price=10,
                       realized_pnl=9_999_999_999_999),
        ]
        exported = self.export().content
        self.delete_all_trades()
        body = self.import_ok(exported)
        self.assertEqual(body, {"rows": 5, "valid": 5, "created": 5, "errors": []})
        imported = self.trades()["items"]
        self.assertEqual(self.comparable(imported), self.comparable(made))
        for trade in imported:
            self.assertEqual((trade["source"], trade["asset_id"]), ("manual", None))
            self.assertNotIn(trade["id"], [t["id"] for t in made])
        # 같은 날 거래의 순서는 계약에 없으므로 줄 묶음으로 비교한다
        self.assertEqual(sorted(parse_csv(self.export().content)), sorted(parse_csv(exported)),
                         "다시 내보내도 같아야 합니다.")


if __name__ == "__main__":
    import unittest

    unittest.main()
