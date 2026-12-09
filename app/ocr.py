"""이 PC·NAS 안의 Tesseract로 글자를 읽는다. 캡처를 밖으로 보내지 않는다."""

from __future__ import annotations

import logging
import os
import re
import shutil
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

from PIL import Image, ImageChops, ImageFilter, ImageOps, ImageStat

from . import config

logger = logging.getLogger("moa")

# 프로세스 전체에서 Tesseract는 한 번에 하나만 돈다(RAM 2GB 장비, 앱을 여러 개 만든 테스트 포함).
# pytesseract는 실행 파일 경로를 모듈 전역으로, 인식 데이터 위치를 환경 변수로 받으므로 이 잠금 안에서만 바꾼다.
_TESSERACT_LOCK = threading.Lock()

# 표·목록 화면은 한 덩어리 블록(psm 6)으로 읽어야 열이 흩어지지 않는다(실제 캡처로 비교해 정했다). 첫 번째 읽기는 늘 이것이다.
_FIRST_PSM = 6
# 이보다 어두우면 어두운 테마 화면으로 보고 밝기를 뒤집는다.
_DARK_MEAN = 110


class RecognitionError(Exception):
    """사용자에게 보여 줄 한국어 문장. 내부 경로·명령을 담지 않는다."""


@dataclass(frozen=True)
class EngineStatus:
    enabled: bool
    label: str | None
    reason: str | None


def _windows_default() -> Path | None:
    root = os.environ.get("ProgramFiles")
    return Path(root) / "Tesseract-OCR" / "tesseract.exe" if root else None


def find_command() -> tuple[str | None, str | None]:
    """(실행 파일, 못 찾았을 때 이유). MOA_TESSERACT_CMD → PATH → Windows 기본 설치 경로."""
    configured = config.env_text(config.ENV_TESSERACT_CMD)
    if configured is not None:
        if Path(configured).is_file():
            return configured, None
        return None, "MOA_TESSERACT_CMD에 지정한 Tesseract 실행 파일을 찾을 수 없습니다."
    found = shutil.which("tesseract")
    if found:
        return found, None
    default = _windows_default()
    if default is not None and default.is_file():
        return str(default), None
    return None, "Tesseract를 찾을 수 없습니다. 설치하거나 MOA_TESSERACT_CMD로 위치를 알려 주세요."


def find_tessdata() -> tuple[Path | None, str | None]:
    """(인식 데이터 폴더 또는 None=Tesseract 기본값, 이유). MOA_TESSDATA_DIR → 저장소 .tools/tessdata → 기본값."""
    configured = config.env_text(config.ENV_TESSDATA_DIR)
    if configured is not None:
        path = Path(configured).expanduser()
        if path.is_dir():
            return path, None
        return None, "MOA_TESSDATA_DIR에 지정한 인식 데이터 폴더를 찾을 수 없습니다."
    if config.REPO_TESSDATA_DIR.is_dir():
        return config.REPO_TESSDATA_DIR, None
    return None, None


@contextmanager
def _tesseract(command: str, tessdata: Path | None) -> Iterator[None]:
    import pytesseract

    with _TESSERACT_LOCK:
        previous_command = pytesseract.pytesseract.tesseract_cmd
        previous_prefix = os.environ.get("TESSDATA_PREFIX")
        pytesseract.pytesseract.tesseract_cmd = command
        # --tessdata-dir "…"는 Windows에서 따옴표가 그대로 넘어가 실패한다. 환경 변수로 넘긴다.
        if tessdata is not None:
            os.environ["TESSDATA_PREFIX"] = str(tessdata)
        try:
            yield
        finally:
            pytesseract.pytesseract.tesseract_cmd = previous_command
            if tessdata is not None:
                if previous_prefix is None:
                    os.environ.pop("TESSDATA_PREFIX", None)
                else:
                    os.environ["TESSDATA_PREFIX"] = previous_prefix


_ORIENTATION_TAG = 0x0112
_TRANSPOSE = {
    2: Image.Transpose.FLIP_LEFT_RIGHT,
    3: Image.Transpose.ROTATE_180,
    4: Image.Transpose.FLIP_TOP_BOTTOM,
    5: Image.Transpose.TRANSPOSE,
    6: Image.Transpose.ROTATE_270,
    7: Image.Transpose.TRANSVERSE,
    8: Image.Transpose.ROTATE_90,
}


def prepare_image(path: Path) -> Image.Image:
    """인식용 회색조 이미지. 긴 변 2600px 이하로 줄이고 EXIF 방향을 적용한다. 원본 파일은 건드리지 않는다.

    메모리(NAS 컨테이너 768MB): 회색조로 먼저 바꾸고 원본 디코딩 결과를 닫은 뒤에 줄이고 돌린다.
    4천만 화소 PNG(RGB)라도 동시에 들고 있는 것은 원본 1장 + 회색조 1장뿐이다. JPEG는 줄여서 디코딩한다."""
    edge = config.OCR_MAX_EDGE
    with Image.open(path) as image:
        try:
            orientation = image.getexif().get(_ORIENTATION_TAG)
        except Exception:  # EXIF만 깨진 사진: 방향 정보가 없는 것으로 본다
            orientation = None
        if image.format in {"JPEG", "MPO"}:
            image.draft("L", (edge, edge))
        work = image.convert("L")
    if max(work.size) > edge:
        work.thumbnail((edge, edge), Image.Resampling.LANCZOS)
    method = _TRANSPOSE.get(orientation)
    if method is not None:
        work = work.transpose(method)
    if ImageStat.Stat(work).mean[0] < _DARK_MEAN:
        work = ImageOps.invert(work)
    return work


# 0.23.1(캡처 표시 지우기): 붉은 손글씨 동그라미·밑줄을 흰색으로 지우고, 파란 앱 글자는 검게 한다.
# 0.23.2(앱 제보 47): 오른 날의 앱 글자도 붉어서(대략 (237, 81, 82)) 붉은 기운만 보고 지우면 글자까지 사라졌다.
# 펜 자국은 G·B가 훨씬 낮은 진한 빨강(대략 (240, 40, 40)~(250, 56, 56))이라, 그 "펜 심" 화소와 둘레
# 두 화소 안의 붉은 화소만 지우고, 나머지 붉은 화소(앱 글자, 분홍 펜)는 파란 글자처럼 검게 한다.
# 펜 심은 뒤집기 전 원래 색으로 정한다. 밝은 화면에서 붉은 글자의 가장자리는 흰 배경과 섞여 G·B가 오르므로
# 펜 심이 되지 않는다. 어두운 화면에서는 가장자리가 검은 배경과 섞여 (190, 70, 70)쯤이 되어 G·B가 낮으므로,
# 어두운 화면에서만 R이 220 이상으로 밝아야 펜 심으로 본다(그 글자색이 섞여 R이 220을 넘으면 G·B는 76 이상이다).
_MARK_RED = 40
_PEN_RED = 120
_PEN_MIN_R = 220
_PEN_MAX_GB = 72
_PEN_REACH = 5
_INK_BLUE = 60


def marks_image(rgb: Image.Image) -> Image.Image:
    """RGB 이미지 → 붉은 펜 자국을 지우고 붉은·파란 글자를 검게 한 회색조(어두운 화면이면 뒤집는다)."""
    red, green, blue = rgb.split()
    gray = rgb.convert("L")
    dark = ImageStat.Stat(gray).mean[0] < _DARK_MEAN
    if dark:
        gray = ImageOps.invert(gray)
    reddish = ImageChops.darker(ImageChops.subtract(red, green), ImageChops.subtract(red, blue))
    red_mask = reddish.point(lambda value: 255 if value >= _MARK_RED else 0)
    green_blue = ImageChops.lighter(green, blue)
    core = ImageChops.darker(
        reddish.point(lambda value: 255 if value >= _PEN_RED else 0),
        green_blue.point(lambda value: 255 if value < _PEN_MAX_GB else 0),
    )
    if dark:
        core = ImageChops.darker(core, red.point(lambda value: 255 if value >= _PEN_MIN_R else 0))
    pen = ImageChops.darker(core.filter(ImageFilter.MaxFilter(_PEN_REACH)), red_mask)
    blue_mask = ImageChops.subtract(blue, red).point(lambda value: 255 if value >= _INK_BLUE else 0)
    ink = ImageChops.lighter(blue_mask, red_mask)
    for band in (red, green, blue, reddish, red_mask, green_blue, core, blue_mask):
        band.close()
    work = Image.composite(Image.new("L", gray.size, 0), gray, ink)
    return Image.composite(Image.new("L", gray.size, 255), work, pen)


def prepare_marks_image(path: Path) -> Image.Image:
    """prepare_image와 같은 크기·방향의 표시 지운 회색조. 색이 필요해 RGB로 디코딩하지만 먼저 줄인다."""
    edge = config.OCR_MAX_EDGE
    with Image.open(path) as image:
        try:
            orientation = image.getexif().get(_ORIENTATION_TAG)
        except Exception:
            orientation = None
        if image.format in {"JPEG", "MPO"}:
            image.draft("RGB", (edge, edge))
        if max(image.size) > edge:
            image.thumbnail((edge, edge), Image.Resampling.LANCZOS)
        rgb = image.convert("RGB")
    method = _TRANSPOSE.get(orientation)
    if method is not None:
        rgb = rgb.transpose(method)
    try:
        return marks_image(rgb)
    finally:
        rgb.close()


@dataclass(frozen=True)
class _Variant:
    scale: float = 1.0
    binarize: bool = False
    psm: int = 6


# 추가 읽기 변형(계약 F28). 첫 번째 읽기에서 거래 행을 다 읽지 못했을 때 EXTRA_PASSES 순서대로 읽는다.
# 순서는 tools/ocr_eval.py로 실제 캡처를 재서 골랐다(무작위 없음).
VARIANTS: dict[str, _Variant] = {
    "upscale2": _Variant(scale=2.0),
    "upscale15": _Variant(scale=1.5),
    "binarize": _Variant(binarize=True),
    "upscale2_binarize": _Variant(scale=2.0, binarize=True),
    "psm4": _Variant(psm=4),
    "upscale2_psm4": _Variant(scale=2.0, psm=4),
}
# binarize가 가장 빠르면서 남은 행을 다 읽었고, 나머지는 다른 방식의 예비 읽기다.
EXTRA_PASSES: tuple[str, ...] = ("binarize", "upscale15", "psm4")
_BINARY_THRESHOLD = 160
# 0.23.1: 시장 일지·월별 투자수익 캡처(꼬리표로 안다)에 첫 번째 읽기 다음으로 하는 읽기. (원본, psm).
# 표시 지운 이미지(marks)를 두 방식으로 읽고, 원본을 줄 단위(psm 4)로 한 번 더 읽는다.
CAPTURE_PASSES: tuple[tuple[str, int], ...] = (("marks", 6), ("marks", 4), ("plain", 4))
# 0.23.3(앱 제보 48): 코스피·코스닥 카드가 나란히 놓인 캡처(노트 앱 화면)는 두 카드 글자가 한 줄로 섞여 읽힌다.
# 그런 읽기가 나오면 카드 띠를 왼쪽·오른쪽으로 잘라 따로 읽은 글자를 이 머리줄을 앞에 붙여 한 번의 읽기로 낸다.
# 잘라 읽은 글자마다 앞에 그 카드의 시장 줄(`[moa:column kospi]`)을 붙여, 라벨을 잘못 읽어도 다른 시장 칸에 들어가지 않게 한다.
COLUMNS_HEADER = "[moa:columns]"
COLUMN_MARK = "[moa:column {market}]"
_MARKET_LABEL = re.compile(r"(?i)코스피|코스닥|kospi|kosdaq")
# 라벨 높이의 몇 배까지를 카드 띠로 자를지(위로 1배, 아래로 12배: 지수 값·전일 대비·순매수 줄까지).
_BAND_ABOVE = 1
_BAND_BELOW = 12


def paired_markets_line(line: str) -> bool:
    """코스피·코스닥 라벨이 한 줄에 함께 있고 그 밖의 글자는 거의 없는 줄(나란한 카드의 라벨 줄)."""
    labels = {label.lower() for label in _MARKET_LABEL.findall(line)}
    markets = {"kospi" if label in ("코스피", "kospi") else "kosdaq" for label in labels}
    if markets != {"kospi", "kosdaq"}:
        return False
    rest = re.sub(r"\s", "", _MARKET_LABEL.sub("", line))
    return len(rest) <= 2


def side_by_side(text: str) -> bool:
    return any(paired_markets_line(line) for line in text.splitlines())


def market_columns(
    words: list[tuple[str, int, int, int, int]], size: tuple[int, int]
) -> tuple[tuple[tuple[int, int, int, int], str], ...] | None:
    """글자 상자(글자, 왼쪽, 위, 너비, 높이)에서 같은 높이에 나란한 두 시장 라벨을 찾아 왼쪽·오른쪽 카드 띠의
    (자르기 상자, 시장)을 낸다. 맨 위의 한 쌍만 본다. 없으면 None."""
    labels = []
    for text, left, top, width, height in words:
        found = _MARKET_LABEL.search(text)
        if found is None or height <= 0:
            continue
        market = "kosdaq" if found.group(0).lower() in ("코스닥", "kosdaq") else "kospi"
        labels.append((top, left, width, height, market))
    labels.sort()
    for index, (top, left, width, height, market) in enumerate(labels):
        for other_top, other_left, other_width, other_height, other_market in labels[index + 1:]:
            if other_market == market or abs(other_top - top) > max(height, other_height) / 2:
                continue
            if abs(other_left - left) < 2 * max(width, other_width):
                continue
            label_height = max(height, other_height)
            split = max(left, other_left) - label_height // 2
            band_top = max(0, min(top, other_top) - _BAND_ABOVE * label_height)
            band_bottom = min(size[1], min(top, other_top) + _BAND_BELOW * label_height)
            if band_bottom <= band_top or split <= 0 or split >= size[0]:
                return None
            left_market, right_market = (market, other_market) if left < other_left else (other_market, market)
            return ((0, band_top, split, band_bottom), left_market), ((split, band_top, size[0], band_bottom), right_market)
    return None


def variant_image(base: Image.Image, name: str) -> Image.Image:
    variant = VARIANTS[name]
    work = base
    if variant.scale != 1.0:
        size = (round(base.width * variant.scale), round(base.height * variant.scale))
        work = base.resize(size, Image.Resampling.LANCZOS)
    if variant.binarize:
        stretched = ImageOps.autocontrast(work)
        if work is not base:
            work.close()
        work = stretched.point(lambda value: 255 if value >= _BINARY_THRESHOLD else 0)
        stretched.close()
    return work


class TesseractEngine:
    def __init__(self, command: str, tessdata: Path | None, lang: str, label: str) -> None:
        self.command = command
        self.tessdata = tessdata
        self.lang = lang
        self.label = label
        self.variants = EXTRA_PASSES

    def _prepare(self, path: Path) -> Image.Image:
        try:
            return prepare_image(path)
        except (OSError, ValueError, Image.DecompressionBombError) as exc:
            raise RecognitionError("사진을 읽지 못했습니다.") from exc

    def _read(self, image: Image.Image, psm: int = _FIRST_PSM) -> str:
        import pytesseract

        return self._run(pytesseract.image_to_string, image, psm)

    def _words(self, image: Image.Image, psm: int = _FIRST_PSM) -> list[tuple[str, int, int, int, int]]:
        import pytesseract

        data = self._run(pytesseract.image_to_data, image, psm, output_type=pytesseract.Output.DICT)
        return [
            (text, data["left"][index], data["top"][index], data["width"][index], data["height"][index])
            for index, text in enumerate(data["text"])
            if text and text.strip()
        ]

    def _run(self, function, image: Image.Image, psm: int, **options):
        import pytesseract

        try:
            with _tesseract(self.command, self.tessdata):
                return function(
                    image, lang=self.lang, config=f"--oem 1 --psm {psm}", timeout=config.OCR_TIMEOUT_SECONDS, **options
                )
        except RuntimeError as exc:
            if "timeout" in str(exc).lower():
                raise RecognitionError(
                    f"인식 시간이 {config.OCR_TIMEOUT_SECONDS}초를 넘어 중단했습니다."
                ) from exc
            raise RecognitionError("글자 인식 중 오류가 났습니다.") from exc
        except (pytesseract.TesseractError, pytesseract.TesseractNotFoundError, OSError) as exc:
            raise RecognitionError("글자 인식 중 오류가 났습니다.") from exc

    def columns_read(self, image: Image.Image) -> str | None:
        """0.23.3(앱 제보 48): 나란한 두 시장 카드를 왼쪽·오른쪽으로 잘라 따로 읽는다. 라벨 쌍을 못 찾으면 None."""
        boxes = market_columns(self._words(image), image.size)
        if boxes is None:
            return None
        parts = [COLUMNS_HEADER]
        for box, market in boxes:
            crop = image.crop(box)
            try:
                parts.append(COLUMN_MARK.format(market=market))
                parts.append(self._read(crop))
            finally:
                crop.close()
        return "\n".join(parts)

    def __call__(self, path: Path) -> str:
        image = self._prepare(path)
        try:
            return self._read(image)
        finally:
            image.close()

    def extra_reads(self, path: Path) -> Iterator[str]:
        """추가 읽기(계약 F28): self.variants 순서대로 한 번씩 읽은 글자. 읽기마다 한 장 제한 시간이 따로 걸린다.
        잠금은 읽기 한 번 동안만 잡는다(필요한 만큼만 꺼내 쓰고 멈춰도 된다)."""
        base = self._prepare(path)
        try:
            for name in self.variants:
                image = variant_image(base, name)
                try:
                    yield self._read(image, VARIANTS[name].psm)
                finally:
                    if image is not base:
                        image.close()
        finally:
            base.close()

    def capture_reads(self, path: Path) -> Iterator[str]:
        """0.23.1: 시장 일지·월별 투자수익 캡처용 읽기. CAPTURE_PASSES 순서대로 한 번씩 읽은 글자.
        0.23.3(앱 제보 48): 어느 읽기에 나란한 시장 라벨 줄이 보이면 바로 다음 읽기로 카드 띠를 나눠 읽은 글자(한 번만)."""
        marked: Image.Image | None = None
        base: Image.Image | None = None
        columns_done = False
        try:
            for source, psm in CAPTURE_PASSES:
                if source == "marks":
                    if marked is None:
                        try:
                            marked = prepare_marks_image(path)
                        except (OSError, ValueError, Image.DecompressionBombError) as exc:
                            raise RecognitionError("사진을 읽지 못했습니다.") from exc
                    image = marked
                else:
                    if base is None:
                        base = self._prepare(path)
                    image = base
                text = self._read(image, psm)
                yield text
                if not columns_done and side_by_side(text):
                    columns_done = True
                    columns = self.columns_read(image)
                    if columns is not None:
                        yield columns
        finally:
            for image in (marked, base):
                if image is not None:
                    image.close()


_probe_lock = threading.Lock()
_probe_cache: dict[tuple[str, str, str], tuple[TesseractEngine | None, EngineStatus]] = {}


def probe(lang: str | None = None) -> tuple[TesseractEngine | None, EngineStatus]:
    """Tesseract와 인식 데이터를 찾고 버전·언어를 확인한다. 같은 설정이면 프로세스 안에서 한 번만 묻는다."""
    lang = lang or config.env_text(config.ENV_OCR_LANG) or config.DEFAULT_OCR_LANG
    command, reason = find_command()
    if command is None:
        return None, EngineStatus(False, None, reason)
    tessdata, reason = find_tessdata()
    if reason is not None:
        return None, EngineStatus(False, None, reason)
    key = (command, str(tessdata or ""), lang)
    with _probe_lock:
        if key not in _probe_cache:
            _probe_cache[key] = _probe(command, tessdata, lang)
        return _probe_cache[key]


def _probe(command: str, tessdata: Path | None, lang: str) -> tuple[TesseractEngine | None, EngineStatus]:
    import pytesseract

    try:
        with _tesseract(command, tessdata):
            version = pytesseract.get_tesseract_version()
            available = set(pytesseract.get_languages(config=""))
    except Exception:
        logger.warning("Tesseract를 실행하지 못했습니다.", exc_info=True)
        return None, EngineStatus(False, None, "Tesseract를 실행할 수 없습니다.")
    missing = [part for part in lang.split("+") if part and part not in available]
    if missing:
        return None, EngineStatus(
            False, None, f"인식 데이터({', '.join(missing)})를 찾을 수 없습니다. MOA_TESSDATA_DIR을 확인해 주세요."
        )
    shown = f"{version.major}.{version.minor}.{version.micro}" if hasattr(version, "major") else str(version)
    label = f"tesseract {shown} ({lang})"
    return TesseractEngine(command, tessdata, lang, label), EngineStatus(True, label, None)
