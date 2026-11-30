"""엔진 하나로 캡처 전부를 읽는다(F21). 한 번에 엔진 하나, 프로세스 하나.

    python -B tests/ocr_eval/run_engine.py <엔진>            (평가용 가상환경 D:\\project\\maemae-moa-venvs\\ocr-eval)
    python -B tests/ocr_eval/run_engine.py rapid_v5 --download   → 모델만 내려받는다(캡처를 쓰지 않음)

엔진:
- tess_app   : 앱 그대로(app.ocr.probe → TesseractEngine: prepare_image, kor+eng tessdata_best, --oem 1 --psm 6)
- tess_x2    : 앱 prepare_image 뒤 2배 확대(LANCZOS), psm 6
- tess_psm4  : 앱 prepare_image, psm 4(한 열의 여러 크기 글자)
- tess_psm11 : 앱 prepare_image, psm 11(흩어진 글자)
- tess_color : 색 글자 대비 — 밝은 화면은 RGB 중 가장 어두운 채널, 어두운 화면은 가장 밝은 채널을 뒤집어 회색조로(빨강·파랑 숫자가
               흰 바탕에서 옅어지지 않게), autocontrast, 긴 변 2600px, psm 6
- rapid_v5   : RapidOCR(ONNX Runtime, CPU) 검출 ch_PP-OCRv5_det_mobile + 인식 korean_PP-OCRv5_rec_mobile, 방향 분류 끔.
               원본 색 이미지(EXIF 방향 적용)를 그대로 준다. 상자·글자·점수를 저장하고 줄 묶기는 score.py가 한다.

결과(WORK/<엔진>/): 장마다 <id>.txt(또는 rapid는 <id>.json) — 인식 글자이므로 TEMP에만 두고 끝나면 지운다.
metrics.json: 장별 시간, 최대 메모리(자기 프로세스 peak working set, Tesseract 자식 프로세스 RSS 최댓값), 네트워크 시도 수, 실패 수(종류만).
화면에는 숫자만 낸다.
"""

from __future__ import annotations

import logging
import statistics
import sys
import threading
import time

import psutil
from PIL import Image, ImageOps, ImageStat

from common import TESSDATA, TESSERACT, WORK, block_network, captures, stdout_utf8, use_app, write_json

TESS_ENGINES = {"tess_app", "tess_x2", "tess_psm4", "tess_psm11", "tess_color"}
# MOA_F21_THREADS=1: NAS 조건(2코어 중 1스레드, deploy/docker-compose.yml OMP_THREAD_LIMIT=1)으로 시간만 다시 잰다. 결과는 <엔진>_1t에.
import os as _os

ONE_THREAD = _os.environ.get("MOA_F21_THREADS") == "1"
if ONE_THREAD:
    _os.environ["OMP_THREAD_LIMIT"] = "1"


class ChildPeak:
    """Tesseract는 자식 프로세스로 돈다. 25ms마다 자식들의 RSS를 보고 최댓값을 남긴다."""

    def __init__(self) -> None:
        self.peak = 0
        self._stop = threading.Event()
        self._me = psutil.Process()
        self._thread = threading.Thread(target=self._run, daemon=True)

    def _run(self) -> None:
        while not self._stop.is_set():
            try:
                total = sum(child.memory_info().rss for child in self._me.children(recursive=True))
                self.peak = max(self.peak, total)
            except psutil.Error:
                pass
            time.sleep(0.025)

    def __enter__(self):
        self._thread.start()
        return self

    def __exit__(self, *exc) -> None:
        self._stop.set()
        self._thread.join()


def _upright(path):
    with Image.open(path) as image:
        return ImageOps.exif_transpose(image).convert("RGB")


def tesseract_reader(name: str):
    use_app()
    import os

    os.environ["MOA_TESSDATA_DIR"] = str(TESSDATA)
    os.environ["MOA_TESSERACT_CMD"] = str(TESSERACT)
    import pytesseract
    from app import ocr

    engine, status = ocr.probe("kor+eng")
    if engine is None:
        raise SystemExit("Tesseract를 쓸 수 없다(설치·인식 데이터 확인)")
    if name == "tess_app":
        return engine, status.label

    def run(image, config: str) -> str:
        with ocr._tesseract(engine.command, engine.tessdata):
            return pytesseract.image_to_string(image, lang="kor+eng", config=config, timeout=120)

    def read(path) -> str:
        if name == "tess_color":
            rgb = _upright(path)
            gray = rgb.convert("L")
            dark = ImageStat.Stat(gray).mean[0] < ocr._DARK_MEAN
            r, g, b = rgb.split()
            from PIL import ImageChops

            if dark:
                work = ImageOps.invert(ImageChops.lighter(ImageChops.lighter(r, g), b))
            else:
                work = ImageChops.darker(ImageChops.darker(r, g), b)
            work = ImageOps.autocontrast(work)
            if max(work.size) > 2600:
                work.thumbnail((2600, 2600), Image.Resampling.LANCZOS)
            return run(work, "--oem 1 --psm 6")
        image = ocr.prepare_image(path)
        if name == "tess_x2":
            image = image.resize((image.width * 2, image.height * 2), Image.Resampling.LANCZOS)
            return run(image, "--oem 1 --psm 6")
        if name == "tess_psm4":
            return run(image, "--oem 1 --psm 4")
        if name == "tess_psm11":
            return run(image, "--oem 1 --psm 11")
        raise SystemExit(f"모르는 엔진 {name}")

    return read, status.label


def rapid_engine():
    logging.getLogger("RapidOCR").setLevel(logging.WARNING)
    from rapidocr import EngineType, LangDet, LangRec, ModelType, OCRVersion, RapidOCR

    params = {
        "Global.use_cls": False,
        "Global.log_level": "warning",
        "Det.engine_type": EngineType.ONNXRUNTIME, "Det.lang_type": LangDet.CH, "Det.model_type": ModelType.MOBILE,
        "Det.ocr_version": OCRVersion.PPOCRV5,
        "Rec.engine_type": EngineType.ONNXRUNTIME, "Rec.lang_type": LangRec.KOREAN, "Rec.model_type": ModelType.MOBILE,
        "Rec.ocr_version": OCRVersion.PPOCRV5,
    }
    if ONE_THREAD:
        params["EngineConfig.onnxruntime.intra_op_num_threads"] = 1
        params["EngineConfig.onnxruntime.inter_op_num_threads"] = 1
    return RapidOCR(params=params)


def rapid_reader():
    import numpy as np

    engine = rapid_engine()

    def read(path) -> list[dict]:
        result = engine(np.asarray(_upright(path)))
        boxes = [] if result.boxes is None else result.boxes.tolist()
        return [{"box": box, "text": text, "score": float(score)} for box, text, score in zip(boxes, result.txts or (), result.scores or ())]

    import rapidocr

    return read, f"rapidocr {rapidocr.__version__ if hasattr(rapidocr, '__version__') else ''} det ch_PP-OCRv5_det_mobile + rec korean_PP-OCRv5_rec_mobile".strip()


def main() -> None:
    stdout_utf8()
    name = sys.argv[1]
    if name == "rapid_v5" and "--download" in sys.argv:
        # RapidOCR는 모델을 첫 인식 때 불러온다. 여기서 검출·인식 모델을 미리 불러 없으면 내려받게 한다(캡처는 쓰지 않는다).
        engine = rapid_engine()
        engine._load_det_model()
        engine._load_rec_model()
        print("모델 준비 끝:", type(engine.text_det).__name__, type(engine.text_rec).__name__)
        return
    me = psutil.Process()
    base_rss = me.memory_info().rss
    out = WORK / (name + ("_1t" if ONE_THREAD else ""))
    out.mkdir(parents=True, exist_ok=True)
    if name in TESS_ENGINES:
        read, label = tesseract_reader(name)
    elif name == "rapid_v5":
        read, label = rapid_reader()
    else:
        raise SystemExit(f"모르는 엔진 {name}")
    loaded_rss = me.memory_info().rss
    net: dict[str, int] = {"attempts": 0}
    block_network(net)  # 엔진·모델 준비가 끝난 뒤부터 인식 끝까지
    times, failures = {}, {}
    with ChildPeak() as child:
        for key, path in captures():
            started = time.perf_counter()
            try:
                result = read(path)
            except Exception as exc:  # noqa: BLE001 — 종류만 남긴다
                failures[key] = type(exc).__name__
                continue
            finally:
                times[key] = round(time.perf_counter() - started, 3)
            if isinstance(result, str):
                (out / f"{key}.txt").write_text(result, encoding="utf-8")
            else:
                write_json(out / f"{key}.json", result)
    info = me.memory_info()
    peak_self = getattr(info, "peak_wset", info.rss)
    ordered = [times[k] for k, _ in captures() if k in times]
    rest = ordered[1:] if len(ordered) > 1 else ordered
    metrics = {
        "engine": name, "label": label, "images": len(ordered), "failures": failures,
        "seconds": times, "median_s_excl_first": round(statistics.median(rest), 3) if rest else None,
        "first_s": ordered[0] if ordered else None, "total_s": round(sum(ordered), 1),
        "rss_base_mb": round(base_rss / 2**20, 1), "rss_after_load_mb": round(loaded_rss / 2**20, 1),
        "peak_self_mb": round(peak_self / 2**20, 1), "peak_child_mb": round(child.peak / 2**20, 1),
        "network_attempts": net["attempts"], "cpu_count": psutil.cpu_count(), "one_thread": ONE_THREAD,
    }
    write_json(out / "metrics.json", metrics)
    print(f"{name}: {len(ordered)}장, 실패 {len(failures)}({sorted(set(failures.values()))}), 중앙 {metrics['median_s_excl_first']}s/장(첫 장 {metrics['first_s']}s), "
          f"합계 {metrics['total_s']}s, 최대 메모리 자기 {metrics['peak_self_mb']}MB·자식 {metrics['peak_child_mb']}MB, 네트워크 시도 {net['attempts']}")


if __name__ == "__main__":
    main()
