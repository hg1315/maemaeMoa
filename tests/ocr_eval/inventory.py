"""캡처 폴더 목록과 읽기 전용 확인(F21).

    python -B tests/ocr_eval/inventory.py snapshot   → WORK/snapshot.json(파일별 크기·수정 시각·내용 SHA-256, 해시 id로만)
    python -B tests/ocr_eval/inventory.py verify     → 지금 상태가 snapshot과 같은지(같음/다름 수만 출력)

출력은 장수·해상도 분포·어두운 테마 장수(앱 prepare_image와 같은 기준: 회색조 평균 < 110) 같은 숫자뿐이다.
"""

from __future__ import annotations

import hashlib
import statistics
import sys

from PIL import Image, ImageStat

from common import WORK, captures, read_json, stdout_utf8, write_json

DARK_MEAN = 110  # app/ocr.py _DARK_MEAN과 같은 값


def state() -> dict[str, dict]:
    out = {}
    for key, path in captures():
        stat = path.stat()
        out[key] = {"size": stat.st_size, "mtime_ns": stat.st_mtime_ns, "sha256": hashlib.sha256(path.read_bytes()).hexdigest()}
    return out


def main() -> None:
    stdout_utf8()
    mode = sys.argv[1] if len(sys.argv) > 1 else "snapshot"
    if mode == "snapshot":
        now = state()
        info = {}
        for key, path in captures():
            with Image.open(path) as image:
                gray = image.convert("L")
                info[key] = {"w": image.width, "h": image.height, "format": image.format, "dark": ImageStat.Stat(gray).mean[0] < DARK_MEAN}
        write_json(WORK / "snapshot.json", {"files": now, "info": info})
        widths = [v["w"] for v in info.values()]
        heights = [v["h"] for v in info.values()]
        formats = {}
        for v in info.values():
            formats[v["format"]] = formats.get(v["format"], 0) + 1
        print(f"장수 {len(now)}, 어두운 테마 {sum(v['dark'] for v in info.values())}장, 형식 {formats}")
        print(f"가로 {min(widths)}~{max(widths)}(중앙 {statistics.median(widths)}), 세로 {min(heights)}~{max(heights)}(중앙 {statistics.median(heights)})")
        print("장 id:", " ".join(sorted(now)))
    else:
        before = read_json(WORK / "snapshot.json")["files"]
        now = state()
        same = sum(1 for k in before if now.get(k) == before[k])
        print(f"읽기 전용 확인: 전 {len(before)}장, 지금 {len(now)}장, 같음 {same}, 바뀜·없어짐 {len(before) - same}, 새로 생김 {len(set(now) - set(before))}")


if __name__ == "__main__":
    main()
