"""F21 글자 인식 엔진 비교(평가만) 공통 부분. 작업 지시 docs/tasks/F21-ocr-eval.md.

- 실제 캡처 폴더는 읽기만 한다. 장은 파일 이름의 SHA-256 앞 8자로만 가리킨다(파일 이름·경로를 출력하지 않는다).
- 인식 글자 같은 중간 결과는 TEMP 아래(WORK)에만 두고, 화면 출력과 보고에는 숫자 지표만 낸다.
- 예외는 종류 이름만 남긴다(메시지에 경로·글자가 섞일 수 있다).
- unittest가 모으지 않는 이름이다(test_로 시작하지 않고 패키지도 아니다). 평가용 가상환경에서 `python -B`로 돌린다.
"""

from __future__ import annotations

import hashlib
import json
import os
import socket
import sys
from datetime import date
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
CAPTURES = Path(os.environ.get("MOA_F21_CAPTURES", r"D:\Downloads\주식캡처"))
WORK = Path(os.environ.get("MOA_F21_WORK", str(Path(os.environ.get("TEMP", ".")) / "moa-f21")))
# 앱이 쓰는 tessdata_best(kor+eng). 메인 폴더의 .tools는 읽기만 한다.
TESSDATA = Path(os.environ.get("MOA_F21_TESSDATA", r"D:\project\maemae-moa-claude\.tools\tessdata"))
TESSERACT = Path(os.environ.get("MOA_F21_TESSERACT", str(Path(os.environ.get("ProgramFiles", "")) / "Tesseract-OCR" / "tesseract.exe")))
IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp"}
# 모든 엔진에 같은 업로드 날짜를 준다(미래 날짜 거르기·연도 없는 날짜 해석이 엔진마다 같게).
UPLOAD_DATE = date(2026, 12, 1)


def image_id(path: Path) -> str:
    return hashlib.sha256(path.name.encode("utf-8")).hexdigest()[:8]


def captures() -> list[tuple[str, Path]]:
    found = [(image_id(p), p) for p in CAPTURES.iterdir() if p.is_file() and p.suffix.lower() in IMAGE_SUFFIXES]
    return sorted(found)


def use_app() -> None:
    """앱 모듈(app.ocr·app.suggest·app.trade_rows)을 이 저장소에서 불러온다. 앱 코드는 바꾸지 않는다."""
    sys.dont_write_bytecode = True
    if str(REPO) not in sys.path:
        sys.path.insert(0, str(REPO))


def block_network(counter: dict[str, int]) -> None:
    """인식 중 네트워크를 쓰지 않는지 본다: 소켓 연결·이름 풀이를 막고 시도 수를 센다."""

    def deny(*_args, **_kwargs):
        counter["attempts"] = counter.get("attempts", 0) + 1
        raise OSError("F21 평가: 인식 중 네트워크 차단")

    socket.socket.connect = deny  # type: ignore[method-assign]
    socket.socket.connect_ex = deny  # type: ignore[method-assign]
    socket.create_connection = deny  # type: ignore[assignment]
    socket.getaddrinfo = deny  # type: ignore[assignment]


def write_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def stdout_utf8() -> None:
    import io

    if getattr(sys.stdout, "encoding", "").lower() != "utf-8":
        sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8")
