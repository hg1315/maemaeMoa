"""F11 ETF 고정 OCR 별칭 계약. 구현을 읽지 않고 073b7b6 기준으로 작성.

Pillow 합성 사진·주입 OCR·moa_testkit의 임시 data_dir/TestClient만 사용한다.
별칭은 계약이 지정한 한 문자열이며 일반 유사도 교정이나 실제 OCR을 사용하지 않는다.
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from moa_testkit import MoaTestCase, TRADE_SCREEN_TEXT


BASE = "TIGER 미국S&P500"
HEDGED = "TIGER 미국S&P500(H)"
ALIAS = "TIGER O|2S&P500"
TRADE_FIELDS = ("date", "instrument", "side", "quantity", "price", "amount", "realized_pnl")


class EtfRecognitionCase(MoaTestCase):
    ENV = {"MOA_OCR": "auto"}

    def setUp(self):
        self.ocr_text = ""
        super().setUp()

    def app_options(self):
        return {"ocr": lambda _path: self.ocr_text, "sync_analysis": True}

    def recognize(self, text, metadata=None):
        self.ocr_text = text
        asset = self.upload_one(metadata=metadata)
        stored = self.get_asset(asset["id"])
        self.assertEqual(stored["analysis"]["state"], "done")
        return stored

    def names(self, text):
        asset = self.recognize(text)
        names = asset["analysis"]["suggested"]["instruments"]
        self.assertEqual(asset["instruments"], names)
        return names

    def reanalyze(self, asset_id, text):
        self.ocr_text = text
        response = self.client.post(f"/api/assets/{asset_id}/analyze")
        self.assertEqual(response.status_code, 200, response.text[:300])
        return self.get_asset(asset_id)

    def trades(self, asset_id):
        return self.get_json("/api/trades", asset_id=asset_id, limit=500)["items"]


class EtfNameContractTests(EtfRecognitionCase):
    def test_normal_name_and_exact_alias_identify_the_base_product(self):
        for text in (BASE, ALIAS):
            with self.subTest(text):
                self.assertEqual(self.names(text), [BASE])

    def test_case_and_horizontal_spaces_follow_existing_normalization(self):
        for text in ("tiger o|2s&p500", "TiGeR O|2S&p500", "TIGER  O | 2 S & P 500",
                     "T I G E R O|2S&P500", "TIGER\tO|2 S&P500", "tiger 미국 s&p500"):
            with self.subTest(text):
                self.assertEqual(self.names(text), [BASE])

    def test_known_hedged_product_is_not_collapsed_into_base(self):
        for text in (HEDGED, ALIAS + "(H)", "tiger o|2s&p500(h)", "TIGER O|2S&P500 ( H )"):
            with self.subTest(text):
                self.assertEqual(self.names(text), [HEDGED])

    def test_base_and_hedged_remain_distinct_in_first_occurrence_order(self):
        self.assertEqual(self.names(f"{ALIAS}(H)\n{BASE}\n{ALIAS}\n{HEDGED}"), [HEDGED, BASE])
        self.assertEqual(self.names(f"{ALIAS}\n{HEDGED}\n{BASE}"), [BASE, HEDGED])

    def test_unknown_attached_suffix_parenthesis_or_ellipsis_is_not_base(self):
        for suffix in ("UNKNOWN", "미확인파생", "(UNKNOWN)", "(", "(H", "…", "...", "X", "0"):
            with self.subTest(suffix):
                self.assertEqual(self.names(ALIAS + suffix), [])

    def test_unknown_suffix_after_known_hedged_name_is_not_a_known_product(self):
        for suffix in ("UNKNOWN", "미확인파생", "(UNKNOWN)", "…", "..."):
            with self.subTest(suffix):
                self.assertEqual(self.names(ALIAS + "(H)" + suffix), [])

    def test_nearby_ocr_strings_and_other_brands_do_not_get_fuzzy_correction(self):
        for text in ("TIGER O12S&P500", "TIGER OI2S&P500", "TIGER 0|2S&P500", "TIGER O|ZS&P500",
                     "TIGER O|2S&P5OO", "KODEX O|2S&P500", "TIGER O|2나스닥100", "O|2"):
            with self.subTest(text):
                self.assertEqual(self.names(text), [])

    def test_name_parts_are_not_joined_across_lines(self):
        for text in ("TIGER\nO|2S&P500", "TIGER O|\n2S&P500", "TIGER O|2S&P\n500",
                     "TIGER\r\nO|2S&P500", "TIGER\n미국S&P500", "TIGER 미국S&P\n500"):
            with self.subTest(text):
                self.assertEqual(self.names(text), [])
        self.assertEqual(self.names(ALIAS + "\n(H)"), [BASE], "다음 줄 (H)를 이어 파생형으로 만들면 안 된다")

    def test_alias_normal_and_space_duplicates_are_returned_once_in_text_order(self):
        text = f"NAVER\n{ALIAS}\n{BASE}\nTIGER O | 2S&P500\nNAVER\n{ALIAS}(H)\n{HEDGED}"
        self.assertEqual(self.names(text), ["NAVER", BASE, HEDGED])
        self.assertEqual(self.names(ALIAS + " 매수"), [BASE], "분리된 거래 설명은 붙은 상품 접미사가 아니다")

    def test_existing_database_spelling_wins_without_merging_hedged_product(self):
        seed = self.recognize("")
        self.patch_ok(seed["id"], {"instruments": ["tiger미국s&p500", "TiGeR 미국 S&P500 (H)"]})
        self.assertEqual(self.names(ALIAS), ["tiger미국s&p500"])
        self.assertEqual(self.names(ALIAS + "(H)"), ["TiGeR 미국 S&P500 (H)"])
        names = [item["name"] for item in self.get_json("/api/instruments")["items"]]
        self.assertCountEqual(names, ["tiger미국s&p500", "TiGeR 미국 S&P500 (H)"])


class EtfTextAndProtectionTests(EtfRecognitionCase):
    def test_alias_changes_instrument_only_not_ocr_body(self):
        text = f"체결 내역\n{ALIAS}\n2026.01.29 100 3 300\n매수 100 3 -"
        asset = self.recognize(text)
        self.assertEqual(asset["instruments"], [BASE])
        self.assertEqual(asset["text"], text)
        self.assertEqual(asset["analysis"]["suggested"]["text"], text)
        self.assertEqual(asset["analysis"]["suggested"]["dates"], ["2026-01-29"])

    def test_upload_user_fields_and_later_edits_are_not_overwritten(self):
        fields = {"instruments": ["사용자 지정 합성 종목"], "dates": [], "note": "합성 사용자 메모", "status": "confirmed"}
        asset = self.recognize(ALIAS, metadata=fields)
        self.assertEqual(asset["analysis"]["suggested"]["instruments"], [BASE])
        for key, expected in fields.items():
            self.assertEqual(asset[key], expected)
        edited = {"instruments": ["사용자가 고친 합성 종목"], "note": "수정한 합성 메모"}
        self.patch_ok(asset["id"], edited)
        after = self.reanalyze(asset["id"], ALIAS + "(H)")
        for key, expected in {**fields, **edited}.items():
            self.assertEqual(after[key], expected)
        self.assertEqual(after["analysis"]["suggested"]["instruments"], [HEDGED])
        self.assertNotIn("instruments", after["analysis"]["applied"])

    def test_recognizing_new_photo_does_not_rewrite_existing_user_photo(self):
        old = self.recognize("", metadata={"instruments": ["기존 사용자 합성 종목"], "note": "이전 기록 보존", "status": "confirmed"})
        self.assertEqual(self.names(ALIAS), [BASE])
        self.assertEqual(self.get_asset(old["id"]), old)


class EtfTradeContractTests(EtfRecognitionCase):
    def test_trade_dates_quantities_prices_amounts_and_pnl_are_preserved(self):
        text = TRADE_SCREEN_TEXT.replace("기아", ALIAS)
        asset = self.recognize(text)
        expected = [
            {"date": "2026-01-29", "instrument": BASE, "side": "buy", "quantity": 3, "price": 100, "amount": 300, "realized_pnl": None},
            {"date": "2026-01-28", "instrument": BASE, "side": "sell", "quantity": 2, "price": 200, "amount": 400, "realized_pnl": 50},
        ]
        trades = self.trades(asset["id"])
        self.assertCountEqual([{key: trade[key] for key in TRADE_FIELDS} for trade in trades], expected)
        self.assertTrue(all(trade["source"] == "auto" and trade["status"] == "needs_review" for trade in trades))
        self.assertEqual(asset["dates"], ["2026-01-28", "2026-01-29"])
        self.assertEqual(asset["text"], text)

    def test_alias_like_garbled_quantity_is_not_repaired_as_a_number(self):
        text = TRADE_SCREEN_TEXT.replace("기아", ALIAS).replace("2026.01.29 100 3 300", "2026.01.29 100 O|2 300")
        asset = self.recognize(text)
        trades = self.trades(asset["id"])
        self.assertEqual([{key: trade[key] for key in TRADE_FIELDS} for trade in trades], [
            {"date": "2026-01-28", "instrument": BASE, "side": "sell", "quantity": 2, "price": 200, "amount": 400, "realized_pnl": 50},
        ])
        self.assertEqual(asset["text"], text)

    def test_unknown_product_does_not_get_base_name_on_otherwise_valid_trade_rows(self):
        text = TRADE_SCREEN_TEXT.replace("기아", ALIAS + "미확인파생")
        asset = self.recognize(text)
        self.assertEqual(asset["instruments"], [])
        trades = self.trades(asset["id"])
        self.assertEqual(len(trades), 2)
        self.assertTrue(all(trade["instrument"] is None for trade in trades))
        self.assertCountEqual([(trade["side"], trade["quantity"], trade["amount"]) for trade in trades],
                              [("buy", 3, 300), ("sell", 2, 400)])

    def test_reanalysis_keeps_edited_and_confirmed_trades_when_name_is_corrected(self):
        text = TRADE_SCREEN_TEXT.replace("기아", ALIAS)
        asset = self.recognize(text)
        trades = {trade["side"]: trade for trade in self.trades(asset["id"])}
        response = self.client.patch(f"/api/trades/{trades['buy']['id']}", json={"quantity": 30, "note": "사용자가 고친 합성 거래"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.client.post("/api/trades/confirm", json={"ids": [trades["sell"]["id"]]}).status_code, 200)
        before = {trade["id"]: trade for trade in self.trades(asset["id"])}
        self.reanalyze(asset["id"], text.replace(ALIAS, BASE))
        after = {trade["id"]: trade for trade in self.trades(asset["id"])}
        self.assertEqual(set(after), set(before), "같은 거래가 새로 생기거나 id가 바뀌었습니다.")
        for trade_id in before:
            for key in (*TRADE_FIELDS, "note", "status", "source"):
                self.assertEqual(after[trade_id][key], before[trade_id][key], key)
