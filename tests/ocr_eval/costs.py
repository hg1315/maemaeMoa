"""설치 크기와 NAS(python:3.12-alpine, x86_64) 휠 여부(F21). 캡처는 쓰지 않는다.

    python -B tests/ocr_eval/costs.py <pip freeze 전 파일> <pip freeze 뒤 파일>

- 새 의존성: 앱 lock 설치 뒤와 비교 엔진 설치 뒤의 pip freeze 차이(psutil은 평가 측정용이라 따로 표시).
- 크기: 배포판마다 RECORD의 파일 크기 합, RapidOCR 모델 파일, Tesseract 설치 폴더와 tessdata_best kor+eng.
- NAS 휠: PyPI JSON(https://pypi.org/pypi/<이름>/<판>/json)의 파일 이름에서 cp312(또는 abi3·py3-none-any)이면서
  musllinux…x86_64인 휠이 있는지. 없으면 alpine에서 소스 빌드가 필요하거나 설치할 수 없다.
"""

from __future__ import annotations

import json
import sys
import urllib.request
from importlib import metadata
from pathlib import Path

from common import TESSDATA, TESSERACT, stdout_utf8

EVAL_ONLY = {"psutil"}


def freeze(path: Path) -> dict[str, str]:
    out = {}
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        if "==" in line:
            name, version = line.strip().split("==", 1)
            out[name.lower()] = version
    return out


def dist_size(name: str) -> int:
    dist = metadata.distribution(name)
    total = 0
    for file in dist.files or ():
        try:
            total += Path(dist.locate_file(file)).stat().st_size
        except OSError:
            pass
    return total


def tree_size(path: Path) -> int:
    return sum(p.stat().st_size for p in path.rglob("*") if p.is_file()) if path.exists() else 0


def musl_wheel(name: str, version: str) -> str:
    try:
        with urllib.request.urlopen(f"https://pypi.org/pypi/{name}/{version}/json", timeout=20) as response:
            files = [u["filename"] for u in json.load(response)["urls"]]
    except Exception as exc:  # noqa: BLE001
        return f"조회 실패({type(exc).__name__})"
    wheels = [f for f in files if f.endswith(".whl")]
    if any(f.endswith("-py3-none-any.whl") or f.endswith("-py2.py3-none-any.whl") for f in wheels):
        return "순수 파이썬 휠"
    musl = [f for f in wheels if "musllinux" in f and "x86_64" in f]
    if any(("cp312" in f) or ("abi3" in f) for f in musl):
        return "있음(musllinux x86_64)"
    if musl:
        return "musllinux 휠은 있으나 cp312·abi3 아님"
    return "없음(" + ("소스만" if any(f.endswith((".tar.gz", ".zip")) for f in files) else "휠·소스 없음") + ")"


def main() -> None:
    stdout_utf8()
    before, after = freeze(Path(sys.argv[1])), freeze(Path(sys.argv[2]))
    new = {name: version for name, version in after.items() if name not in before}
    total = 0
    print("새 의존성(판, 설치 크기 MB, NAS alpine x86_64 휠):")
    for name, version in sorted(new.items()):
        size = dist_size(name)
        if name not in EVAL_ONLY:
            total += size
        tag = " (평가 측정용, 앱에는 불필요)" if name in EVAL_ONLY else ""
        print(f"  {name}=={version}  {size / 2**20:.1f}  {musl_wheel(name, version)}{tag}")
    import rapidocr

    models = Path(rapidocr.__file__).parent / "models"
    model_files = sorted(p for p in models.rglob("*") if p.is_file()) if models.exists() else []
    model_total = sum(p.stat().st_size for p in model_files)
    print(f"패키지 합계(평가용 제외) {total / 2**20:.1f} MB")
    print(f"RapidOCR 모델 폴더 {model_total / 2**20:.1f} MB:", ", ".join(f"{p.name} {p.stat().st_size / 2**20:.1f}MB" for p in model_files))
    tess_dir = TESSERACT.parent
    print(f"Tesseract 설치 폴더 {tree_size(tess_dir) / 2**20:.1f} MB(Windows), tessdata_best kor+eng "
          f"{sum((TESSDATA / f).stat().st_size for f in ('kor.traineddata', 'eng.traineddata') if (TESSDATA / f).exists()) / 2**20:.1f} MB")


if __name__ == "__main__":
    main()
