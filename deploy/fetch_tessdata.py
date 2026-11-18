"""Tesseract 인식 데이터(한국어·영어)를 받아 해시를 확인하고 정해진 폴더에 둔다.

이미지 빌드 때 한 번 실행한다(deploy/Dockerfile). 실행 중인 앱은 네트워크를 쓰지 않는다.

    python fetch_tessdata.py <대상 폴더> best fast
    python fetch_tessdata.py <대상 폴더> best --source <kor·eng 파일이 있는 폴더>

<대상 폴더>/best/kor.traineddata 처럼 세트마다 하위 폴더를 만든다. 내려받은 파일이든 --source로
가져온 파일이든 아래 SHA-256과 다르면 실패한다. 출처는 Tesseract 공식 저장소이고 커밋을 고정했다.
"""

from __future__ import annotations

import argparse
import hashlib
import shutil
import sys
import urllib.request
from pathlib import Path

SETS = {
    # https://github.com/tesseract-ocr/tessdata_best (2024-03-07 커밋). 이 PC의 .tools/tessdata 와 같은 파일이다.
    "best": (
        "https://raw.githubusercontent.com/tesseract-ocr/tessdata_best/e12c65a915945e4c28e237a9b52bc4a8f39a0cec",
        {
            "kor": ("f888d4038348a0c3d25151e7f452bda0d74ca275b18cab146798bcbb94084fff", 12528128),
            "eng": ("8280aed0782fe27257a68ea10fe7ef324ca0f8d85bd2fd145d1c2b560bcb66ba", 15400601),
        },
    ),
    # https://github.com/tesseract-ocr/tessdata_fast (2024-08-01 커밋)
    "fast": (
        "https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/87416418657359cb625c412a48b6e1d6d41c29bd",
        {
            "kor": ("6b85e11d9bbf07863b97b3523b1b112844c43e713df8b66418a081fd1060b3b2", 1677415),
            "eng": ("7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2", 4113088),
        },
    ),
}


class Failure(Exception):
    pass


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        while chunk := handle.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def fetch(url: str, target: Path, size: int) -> None:
    request = urllib.request.Request(url, headers={"User-Agent": "maemae-moa-build"})
    with urllib.request.urlopen(request, timeout=120) as response, open(target, "wb") as out:
        copied = 0
        while chunk := response.read(1024 * 1024):
            copied += len(chunk)
            if copied > size:
                raise Failure(f"{url} 의 크기가 예상({size}바이트)보다 큽니다.")
            out.write(chunk)


def install(dest: Path, name: str, source: Path | None) -> None:
    base, files = SETS[name]
    folder = dest / name
    folder.mkdir(parents=True, exist_ok=True)
    for lang, (expected, size) in files.items():
        final = folder / f"{lang}.traineddata"
        if final.is_file() and sha256(final) == expected:
            print(f"{name}/{lang}: 이미 있음")
            continue
        partial = folder / f"{lang}.traineddata.part"
        try:
            if source is not None:
                shutil.copyfile(source / f"{lang}.traineddata", partial)
            else:
                fetch(f"{base}/{lang}.traineddata", partial, size)
            actual = sha256(partial)
            if actual != expected:
                raise Failure(f"{name}/{lang} 해시가 다릅니다(받은 값 {actual[:12]}…, 기대 {expected[:12]}…).")
            partial.replace(final)
        finally:
            partial.unlink(missing_ok=True)
        print(f"{name}/{lang}: {size:,}바이트 확인")


def main() -> None:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description="Tesseract 인식 데이터 받기")
    parser.add_argument("dest", type=Path, help="대상 폴더(세트마다 하위 폴더가 생긴다)")
    parser.add_argument("sets", nargs="+", choices=sorted(SETS), help="받을 세트")
    parser.add_argument("--source", type=Path, help="내려받지 않고 이 폴더의 파일을 쓴다(세트 하나만)")
    args = parser.parse_args()
    if args.source is not None and len(args.sets) != 1:
        parser.error("--source 는 세트 하나와만 쓸 수 있습니다.")
    try:
        for name in args.sets:
            install(args.dest, name, args.source)
    except (Failure, OSError) as error:
        print(f"실패: {error}", file=sys.stderr)
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
