"""컨테이너 시작 스크립트.

하는 일은 여섯 가지다.
0. 이미지에 든 앱 버전과 커밋을 로그에 한 줄 남긴다(업데이트 뒤 docker logs로 어느 판이 떴는지 본다).
   root(UID 0)로 실행되면 시작하지 않는다(NAS 전용 계정의 UID로만 돈다).
1. 데이터 폴더가 제대로 연결되었는지 확인한다. 연결이 빠진 채로 뜨면 앱이 빈 DB로
   시작해서 "처음 접속한 사람이 소유자가 되는" 상태가 다시 열린다. 그 상태로는 띄우지 않는다.
2. 업로드 임시 파일과 인식용 임시 이미지가 메모리(tmpfs)가 아니라 데이터 디스크에 쓰이도록 TMPDIR을 정한다.
3. 자동 인식(Tesseract) 설정을 점검해 로그에 한 줄 남긴다. 문제가 있어도 시작은 한다
   (앱이 그 사진들을 skipped로 두고 /api/analysis/status 에 이유를 보여 준다).
4. 같은 프로세스를 uvicorn으로 바꿔 실행한다(워커 1개).

뒤에 붙인 인자는 uvicorn에 그대로 넘긴다.
"""

from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path

DB_NAME = "moa.sqlite3"  # app/runtime.py 가 만드는 DB 파일 이름(DATABASE_NAME)
VERSION_FILE = Path(__file__).resolve().parent.parent / "VERSION"  # 이미지에서는 /opt/moa/VERSION
SPOOL_NAME = ".spool"  # 앱의 tmp/ 와 겹치지 않는 이름. 앱은 시작할 때 tmp/ 를 비운다.
# 중간에 죽은 프로세스가 남기는 임시 파일: tempfile(업로드 조각)은 tmp*, pytesseract는 tess_*
LEFTOVER_PATTERNS = ("tmp*", "tess_*")


def stop(message: str) -> None:
    print(f"[매매모아] 시작하지 않습니다: {message}", file=sys.stderr, flush=True)
    raise SystemExit(1)


def flag(name: str) -> bool:
    return os.environ.get(name, "").strip().lower() in {"1", "true", "yes", "on"}


def check_data_dir(data: Path) -> None:
    if not data.is_dir():
        stop(f"데이터 폴더 {data} 가 없습니다. 볼륨 연결을 확인하세요.")
    probe = data / f".write-probe-{os.getpid()}"
    try:
        probe.write_bytes(b"")
        probe.unlink()
    except OSError as exc:
        stop(f"데이터 폴더 {data} 에 쓸 수 없습니다({exc.strerror}). 실행 UID와 폴더 권한을 확인하세요.")
    if (data / DB_NAME).is_file() or flag("MOA_ALLOW_EMPTY_DATA"):
        return
    stop(
        f"{data} 에 {DB_NAME} 이 없습니다. 볼륨이 빠졌거나 엉뚱한 폴더가 연결된 것일 수 있습니다. "
        "정말 처음 설치하는 것이라면 MOA_ALLOW_EMPTY_DATA=1 로 한 번 시작해 계정을 만든 뒤 0 으로 되돌리세요."
    )


def prepare_spool(data: Path) -> Path:
    spool = Path(os.environ.get("TMPDIR") or data / SPOOL_NAME)
    try:
        spool.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        stop(f"임시 폴더 {spool} 을 만들 수 없습니다({exc.strerror}).")
    # 이전 실행이 중간에 죽으며 남긴 임시 파일을 지운다. 위 이름 규칙의 파일만 건드린다.
    for pattern in LEFTOVER_PATTERNS:
        for leftover in spool.glob(pattern):
            try:
                if leftover.is_file() and not leftover.is_symlink():
                    leftover.unlink()
            except OSError:
                pass
    return spool


def report_version() -> None:
    """앱 버전(VERSION)과 커밋(빌드 때 넣은 MOA_COMMIT)을 알린다. 없어도 시작은 한다."""
    try:
        version = VERSION_FILE.read_text(encoding="utf-8").strip() or "(비어 있음)"
    except OSError:
        version = "(VERSION 파일 없음)"
    commit = os.environ.get("MOA_COMMIT", "").strip() or "(커밋 모름: --build-arg MOA_COMMIT 없이 빌드함)"
    print(f"[매매모아] 버전 {version} · {commit}", flush=True)


def report_ocr() -> None:
    """자동 인식 설정을 점검해 한 줄로 알린다. 시작을 막지는 않는다."""
    # Tesseract는 OpenMP로 여러 스레드를 쓴다. 2코어 NAS에서 앱 응답과 DSM이 밀리지 않게 1개로 묶는다.
    os.environ.setdefault("OMP_THREAD_LIMIT", "1")
    if os.environ.get("MOA_OCR", "auto").strip().lower() == "off":
        print("[매매모아] 자동 인식: 꺼짐(MOA_OCR=off)", flush=True)
        return
    command = os.environ.get("MOA_TESSERACT_CMD", "").strip() or shutil.which("tesseract") or ""
    problems = []
    if not command or not os.access(command, os.X_OK):
        problems.append(f"실행 파일을 찾을 수 없습니다({command or 'tesseract'})")
    data_dir = os.environ.get("MOA_TESSDATA_DIR", "").strip()
    languages = [part for part in os.environ.get("MOA_OCR_LANG", "kor+eng").split("+") if part.strip()]
    if data_dir:
        missing = [lang for lang in languages if not (Path(data_dir) / f"{lang.strip()}.traineddata").is_file()]
        if missing:
            problems.append(f"{data_dir} 에 인식 데이터가 없습니다({', '.join(missing)})")
    if problems:
        print(f"[매매모아] 자동 인식 경고: {'; '.join(problems)}. 업로드는 되지만 자동으로 채워지지 않습니다.",
              file=sys.stderr, flush=True)
    else:
        print(f"[매매모아] 자동 인식: {command}, 데이터 {data_dir or '(기본)'}, 언어 {'+'.join(languages)}, "
              f"스레드 {os.environ['OMP_THREAD_LIMIT']}", flush=True)


def main() -> None:
    report_version()
    geteuid = getattr(os, "geteuid", None)
    if geteuid is not None and geteuid() == 0:
        stop("root(UID 0)로는 실행하지 않습니다. .env 의 MOA_UID·MOA_GID 에 NAS 전용 계정(moa)의 값을 넣으세요.")
    data = Path(os.environ.get("MOA_DATA_DIR") or "/data")
    check_data_dir(data)
    os.environ["MOA_DATA_DIR"] = str(data)
    os.environ["TMPDIR"] = str(prepare_spool(data))
    report_ocr()
    command = [
        sys.executable, "-m", "uvicorn", "app.main:app",
        "--host", "0.0.0.0",
        "--port", "8765",
        "--workers", "1",
        "--no-server-header",
        "--timeout-graceful-shutdown", "20",
        *sys.argv[1:],
    ]
    sys.stdout.flush()
    sys.stderr.flush()
    os.execv(sys.executable, command)


if __name__ == "__main__":
    main()
