"""컨테이너 시작 스크립트.

하는 일은 세 가지다.
1. 데이터 폴더가 제대로 연결되었는지 확인한다. 연결이 빠진 채로 뜨면 앱이 빈 DB로
   시작해서 "처음 접속한 사람이 소유자가 되는" 상태가 다시 열린다. 그 상태로는 띄우지 않는다.
2. 업로드 임시 파일이 메모리(tmpfs)가 아니라 데이터 디스크에 쓰이도록 TMPDIR을 정한다.
3. 같은 프로세스를 uvicorn으로 바꿔 실행한다(워커 1개).

뒤에 붙인 인자는 uvicorn에 그대로 넘긴다.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

DB_NAME = "moa.sqlite3"  # app/runtime.py 가 만드는 DB 파일 이름
SPOOL_NAME = ".spool"  # 앱의 tmp/ 와 겹치지 않는 이름. 앱은 시작할 때 tmp/ 를 비운다.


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
    # 이전 실행이 중간에 죽으며 남긴 업로드 조각을 지운다. tempfile이 만든 파일(tmp*)만 건드린다.
    for leftover in spool.glob("tmp*"):
        try:
            if leftover.is_file() and not leftover.is_symlink():
                leftover.unlink()
        except OSError:
            pass
    return spool


def main() -> None:
    data = Path(os.environ.get("MOA_DATA_DIR") or "/data")
    check_data_dir(data)
    os.environ["MOA_DATA_DIR"] = str(data)
    os.environ["TMPDIR"] = str(prepare_spool(data))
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
