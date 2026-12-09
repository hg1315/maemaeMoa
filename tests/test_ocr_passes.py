"""계약 F28: 자동 인식 여러 번 읽기와 합치기. 숫자는 모두 지어낸 값이고, 인식기는 가짜다."""

import sys
import unittest
import unittest.mock
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from moa_testkit import TRADE_SCREEN_TEXT  # noqa: E402
from test_analysis import FakeOcr  # noqa: E402
from test_trade_rows import TradeRowCase, screen, values  # noqa: E402

from app import analysis  # noqa: E402
from app.suggest import default_dictionary  # noqa: E402

GOOD = ["2026.01.29 100 3 300", "매수 100 3 -"]
GARBLED = ["2026.01.26 1O0 3 300", "매수 100 6 -"]
FIXED = ["2026.01.26 100 3 300", "매수 100 6 -"]
DOTTED = ["2026.01.26 1.000 3 3.000", "매수 1.000 6 -"]


def read(*texts):
    return analysis.read_rows(
        list(texts), date(2026, 2, 1), screen_instruments=["기아"], dictionary=default_dictionary(), db_names=[]
    )


def made(rows):
    return sorted((t["date"], t["quantity"], t["price"], t["amount"]) for t in rows.trades)


class MergeTests(unittest.TestCase):
    def test_single_read_keeps_old_rules(self):
        rows = read(screen(GOOD, GARBLED))
        self.assertEqual(made(rows), [("2026-01-29", 3, 100, 300)])
        self.assertEqual(rows.skipped, 1, "첫 번째 읽기는 오인식을 고치지 않는다")

    def test_extra_read_fills_skipped_row(self):
        rows = read(screen(GOOD, GARBLED), screen(GOOD, FIXED))
        self.assertEqual(made(rows), [("2026-01-26", 3, 100, 300), ("2026-01-29", 3, 100, 300)])
        self.assertEqual(rows.skipped, 0)
        self.assertEqual(made(read(screen(GOOD, GARBLED), screen(GOOD, FIXED))), made(rows), "같은 입력이면 같은 결과")

    def test_digit_fix_in_extra_read_only_when_check_passes(self):
        fixed = read(screen(GOOD, GARBLED), screen(GOOD, GARBLED))
        self.assertIn(("2026-01-26", 3, 100, 300), made(fixed), "O→0으로 고쳐 검산이 맞으면 쓴다")
        dotted = read(screen(GOOD, ["2026.01.26 1O0 3 900", "매수 100 6 -"]), screen(GOOD, DOTTED))
        self.assertIn(("2026-01-26", 3, 1000, 3000), made(dotted), "쉼표 자리 마침표도 검산이 맞으면 쓴다")
        wrong = read(screen(GOOD, GARBLED), screen(GOOD, ["2026.01.26 1O0 3 900", "매수 100 6 -"]))
        self.assertEqual(made(wrong), [("2026-01-29", 3, 100, 300)], "고쳐도 검산이 안 맞으면 만들지 않는다")
        self.assertEqual(wrong.skipped, 1)

    def test_conflicting_checked_values_skip_the_row(self):
        rows = read(screen(GOOD, FIXED), screen(GOOD, ["2026.01.26 101 3 303", "매수 100 6 -"]))
        self.assertEqual(made(rows), [("2026-01-29", 3, 100, 300)])
        self.assertEqual(rows.skipped, 1)

    def test_extra_read_with_other_row_count_is_not_used_for_that_group(self):
        extra = screen(GOOD, ["2026.01.26 200 1 200", "매수 100 7 -"], FIXED)
        rows = read(screen(GOOD, GARBLED), extra)
        self.assertNotIn("2026-01-26", [t["date"] for t in rows.trades], "순번이 어긋날 수 있는 읽기는 쓰지 않는다")
        self.assertEqual(rows.skipped, 1)

    def test_headerless_screen_uses_default_order_when_balance_agrees(self):
        head = ["체결 내역", "기아"]
        rows = read("\n".join(head + GOOD + ["2026.01.28 200 2 400", "매수 150 5 -"]))
        self.assertEqual(made(rows), [("2026-01-28", 2, 200, 400), ("2026-01-29", 3, 100, 300)])
        guarded = read("\n".join(head + ["2026.01.29 100 3 300", "매수 100 1 -"]))
        self.assertEqual((guarded.trades, guarded.skipped), ([], 1), "잔고가 수량보다 적으면 열 순서를 정하지 않는다")

    def test_contradicting_header_is_not_treated_as_headerless(self):
        head = ["체결 내역", "기아", "체결일 체결수량 일평균체결단가 체결"]
        text = "\n".join(head + ["2026.01.29 9 1,000 9,000", "매수 990 2,000 -"])
        for rows in (read(text), read(text, text)):
            self.assertEqual((rows.trades, rows.skipped), ([], 1), "어긋난 머리글이면 기본 순서로 추측하지 않는다")

    def test_extra_read_cannot_guess_order_when_first_read_saw_a_header(self):
        rows_text = ["2026.01.29 900 1,000 900,000", "매수 1,000 5,000 -"]
        first = "\n".join(["수량 단가"] + rows_text)
        garbled = "\n".join(["체결일 체걸수랑 체결딘가 체결금엑"] + rows_text)
        rows = read(first, garbled)
        self.assertEqual((rows.trades, rows.skipped), ([], 1), "추가 읽기가 머리글을 못 읽어도 기본 순서로 추측하지 않는다")

    def test_extra_read_with_other_column_order_is_not_used(self):
        head = TRADE_SCREEN_TEXT.split("\n")[:2] + ["체결일 체결수량 일평균체결단가 체결금액"]
        extra = "\n".join(head + GOOD + ["2026.01.26 3 100 300", "매수 100 6 -"])
        rows = read(screen(GOOD, GARBLED), extra)
        self.assertEqual(made(rows), [("2026-01-29", 3, 100, 300)])
        self.assertEqual(rows.skipped, 1)


class ExtraOcr(FakeOcr):
    """추가 읽기를 지원하는 가짜 엔진. extras를 차례로 돌려주고 몇 개를 읽었는지 센다."""

    def __init__(self):
        super().__init__()
        self.extras = []
        self.extra_count = 0

    def extra_reads(self, image_path):
        for text in self.extras:
            self.extra_count += 1
            yield text


class ExtraOcrCase(TradeRowCase):
    def app_options(self):
        self.ocr = ExtraOcr()
        return super().app_options()


class PassesTests(ExtraOcrCase):
    ENV = {"MOA_OCR": "auto", "MOA_OCR_PASSES": "4"}

    def test_reads_more_until_rows_are_made(self):
        self.ocr.extras = [screen(GOOD, ["2026.01.26 1O0 3 900", "매수 100 6 -"]), screen(GOOD, FIXED), screen(GOOD)]
        asset = self.analyzed(screen(GOOD, GARBLED))
        suggested = asset["analysis"]["suggested"]
        self.assertEqual((suggested["passes"], suggested["skipped_rows"]), (3, 0))
        self.assertEqual(self.ocr.extra_count, 2, "모든 행을 만들면 더 읽지 않는다")
        self.assertCountEqual([values(t)["date"] for t in self.asset_trades(asset["id"])], ["2026-01-26", "2026-01-29"])

    def test_no_extra_read_when_nothing_is_skipped(self):
        self.ocr.extras = [screen(GOOD)]
        suggested = self.suggested(screen(GOOD))
        self.assertEqual((suggested["passes"], self.ocr.extra_count), (1, 0))

    def test_passes_limit_counts_the_first_read(self):
        self.ocr.extras = [screen(GOOD, ["2026.01.26 1O0 3 900", "매수 100 6 -"])] * 5
        suggested = self.suggested(screen(GOOD, GARBLED))
        self.assertEqual((suggested["passes"], suggested["skipped_rows"]), (4, 1))
        self.assertEqual(self.ocr.extra_count, 3)


class OnePassTests(ExtraOcrCase):
    ENV = {"MOA_OCR": "auto", "MOA_OCR_PASSES": "1"}

    def test_one_pass_keeps_current_behavior(self):
        self.ocr.extras = [screen(GOOD, FIXED)]
        suggested = self.suggested(screen(GOOD, GARBLED))
        self.assertEqual((suggested["passes"], suggested["skipped_rows"], self.ocr.extra_count), (1, 1, 0))


class MarksImageTests(unittest.TestCase):
    """0.23.1: 붉은 손글씨 표시는 지우고 파란 글자는 검게 한다(지어낸 화소)."""

    def test_pixel_mapping(self):
        from PIL import Image

        from app.ocr import marks_image

        colors = {
            "circle": (240, 40, 40),
            "pink_edge": (240, 150, 150),
            "white": (250, 250, 250),
            "red_text": (237, 81, 82),
            "pink_pen": (230, 110, 110),
            "blue_text": (60, 100, 210),
            "black_text": (20, 20, 20),
            "yellow": (255, 240, 0),
        }
        image = Image.new("RGB", (len(colors) * 9, 9), (250, 250, 250))
        for index, color in enumerate(colors.values()):
            image.paste(color, (index * 9, 0, index * 9 + 9, 9))
        # 펜 자국 바로 옆(두 화소 안)의 번진 분홍(x=9, 10)은 펜으로 지운다.
        result = marks_image(image)
        got = {name: result.getpixel((index * 9 + 4, 4)) for index, name in enumerate(colors)}
        self.assertEqual((got["circle"], result.getpixel((10, 4)), got["white"]), (255, 255, 250))
        # 0.23.2(앱 제보 47): 펜에서 떨어진 붉은 앱 글자·분홍은 지우지 않고 검게 한다.
        self.assertEqual((got["red_text"], got["pink_pen"], got["pink_edge"]), (0, 0, 0))
        self.assertEqual((got["blue_text"], got["black_text"]), (0, 20))
        self.assertGreater(got["yellow"], 200, "노란 형광 밑줄은 글자를 덮지 않는다")

    def test_dark_screen_is_inverted(self):
        from PIL import Image

        from app.ocr import marks_image

        image = Image.new("RGB", (8, 8), (20, 20, 20))
        image.paste((240, 40, 40), (0, 0, 4, 8))
        result = marks_image(image)
        self.assertEqual((result.getpixel((6, 4)), result.getpixel((1, 4))), (235, 255))

    def test_dark_screen_red_text_edges_are_not_pen(self):
        # 어두운 화면의 붉은 앱 글자: 가운데 (237, 81, 82), 번진 가장자리 (190, 70, 70)·(225, 76, 77).
        from PIL import Image

        from app.ocr import marks_image

        image = Image.new("RGB", (24, 12), (20, 20, 20))
        image.paste((190, 70, 70), (6, 2, 18, 10))
        image.paste((225, 76, 77), (7, 3, 17, 9))
        image.paste((237, 81, 82), (8, 4, 16, 8))
        result = marks_image(image)
        glyph = [result.getpixel((x, y)) for x in range(6, 18) for y in range(2, 10)]
        self.assertEqual(set(glyph), {0}, "글자는 지우지 않고 모두 검게 한다")
        self.assertEqual(result.getpixel((1, 1)), 235)


class SideBySideTests(unittest.TestCase):
    """0.23.3(앱 제보 48): 나란한 두 시장 카드(지어낸 글자 상자)."""

    def test_paired_line(self):
        from app.ocr import paired_markets_line

        self.assertTrue(paired_markets_line("코스피           코스닥"))
        self.assertTrue(paired_markets_line("KOSDAQ | KOSPI"))
        self.assertFalse(paired_markets_line("코스피 2,345.67"))
        self.assertFalse(paired_markets_line("코스피·코스닥 지수 요약"))

    def test_columns_from_label_boxes(self):
        from app.ocr import market_columns

        words = [("코스피", 100, 500, 120, 40), ("코스닥", 700, 502, 120, 40), ("2,345.67", 100, 580, 260, 50),
                 ("코스피", 50, 2400, 60, 20), ("코스닥", 400, 2400, 60, 20)]
        self.assertEqual(
            market_columns(words, (1300, 2600)), (((0, 460, 680, 980), "kospi"), ((680, 460, 1300, 980), "kosdaq"))
        )
        swapped = [("KOSDAQ", 100, 500, 120, 40), ("KOSPI", 700, 500, 120, 40)]
        self.assertEqual([market for _, market in market_columns(swapped, (1300, 2600))], ["kosdaq", "kospi"])
        self.assertIsNone(market_columns(words[:1] + words[2:3], (1300, 2600)), "라벨이 하나뿐")
        self.assertIsNone(market_columns([("코스피", 100, 500, 120, 40), ("코스닥", 100, 600, 120, 40)], (1300, 2600)), "위아래")

    def test_capture_reads_add_columns_once(self):
        from PIL import Image

        from app import ocr

        class Engine(ocr.TesseractEngine):
            def __init__(self):
                super().__init__("tesseract", None, "kor+eng", "test")
                self.crops = []

            def _read(self, image, psm=6):
                if image.size != (40, 30):
                    self.crops.append(image.size)
                    return f"crop{len(self.crops)}"
                return "코스피    코스닥\n2,345.67  765.43"

            def _words(self, image, psm=6):
                return [("코스피", 2, 10, 8, 4), ("코스닥", 22, 10, 8, 4)]

        engine = Engine()
        with unittest.mock.patch.object(ocr, "prepare_marks_image", lambda path: Image.new("L", (40, 30))), \
                unittest.mock.patch.object(engine, "_prepare", lambda path: Image.new("L", (40, 30))):
            texts = list(engine.capture_reads(Path("unused.png")))
        self.assertEqual(len(texts), len(ocr.CAPTURE_PASSES) + 1)
        self.assertEqual(
            texts[1],
            f"{ocr.COLUMNS_HEADER}\n[moa:column kospi]\ncrop1\n[moa:column kosdaq]\ncrop2",
            "나란한 줄을 본 읽기 바로 다음에 한 번, 카드마다 시장 줄",
        )
        self.assertEqual(engine.crops, [(20, 24), (20, 24)])


if __name__ == "__main__":
    unittest.main()
