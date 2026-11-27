"""전체 백업 zip (계약 "통계·보유·내보내기 › GET /api/export/backup").

zip 안은 데이터 폴더와 같은 모양이다: moa.sqlite3, originals/…, thumbnails/…, issues/…(이슈 첨부).
이슈 자체는 DB 사본에 들어 있다.
복원은 서버를 멈추고 데이터 폴더에 풀어 넣는다(docs/nas-deploy.md 7절).

일관성
- DB는 SQLite 백업 API로 한 번에(pages=-1) 복사한다. WAL 모드든 아니든 한 시점의 사본이 나오고,
  사본은 PRAGMA integrity_check를 통과해야 쓴다.
- 파일 목록은 그 사본의 assets 행에서 만든다. 백업 중에 올라온 사진은 사본에도 파일 목록에도 없고,
  백업 중에 지워진 사진의 파일은 missing-files.txt에 이름을 남긴다.

메모리 (대상 NAS: RAM 2GB, 컨테이너 768MB)
- DB 사본과 zip은 디스크(데이터 폴더의 tmp/)에 쓴다. 메모리에 통째로 올리지 않는다.
- zipfile.ZipFile.write는 원본 파일을 고정 크기 조각(8KB)으로 읽어 쓰고, 응답은 64KB씩 흘려보낸다.
  그래서 메모리 사용은 보관함 크기와 무관하게 조각 몇 개 분량이다.

정리
- 응답할 파일을 연 뒤 바로 지운다(리눅스는 열린 파일을 지울 수 있고, 닫힐 때 공간이 돌아온다).
- Windows처럼 열린 파일을 못 지우면 전송이 끝날 때 지운다. 그래도 남으면 tmp/는 서버 시작 때 비워진다.
"""

from __future__ import annotations

import os
import shutil
import sqlite3
import tempfile
import threading
import zipfile
from collections.abc import AsyncIterator
from contextlib import closing
from datetime import datetime
from pathlib import Path
from typing import IO, TYPE_CHECKING
from zoneinfo import ZoneInfo

from fastapi import FastAPI
from starlette.concurrency import run_in_threadpool
from starlette.responses import StreamingResponse
from starlette.types import Receive, Scope, Send

if TYPE_CHECKING:
    from .runtime import Runtime

ARCHIVE_DB_NAME = "moa.sqlite3"
MISSING_LIST = "missing-files.txt"
_CHUNK = 64 * 1024
_SEOUL = ZoneInfo("Asia/Seoul")
# 백업을 동시에 여러 개 만들면 디스크를 그만큼 더 쓴다. 만드는 동안만 하나씩 한다(전송은 겹쳐도 된다).
_build_lock = threading.Lock()


def _snapshot(database_path: Path, target: Path) -> None:
    with closing(sqlite3.connect(database_path, timeout=15)) as source, closing(sqlite3.connect(target)) as copy:
        source.backup(copy)
        result = copy.execute("PRAGMA integrity_check").fetchone()[0]
    if result != "ok":
        raise RuntimeError("백업한 DB 사본이 무결성 검사를 통과하지 못했습니다.")


def build_archive(runtime: Runtime) -> tuple[Path, Path]:
    """zip을 디스크에 만들고 (zip 경로, 지울 작업 폴더)를 돌려준다."""
    staging = runtime.data_dir / "tmp"
    staging.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix="backup-", dir=staging))
    try:
        with _build_lock:
            db_copy = work / ARCHIVE_DB_NAME
            _snapshot(runtime.database.path, db_copy)
            with closing(sqlite3.connect(db_copy)) as connection:
                assets = connection.execute("SELECT id, format FROM assets ORDER BY seq").fetchall()
                attachments = connection.execute(
                    "SELECT id, format FROM issue_attachments ORDER BY issue_id, created_at"
                ).fetchall()
            files: list[Path] = []
            for asset_id, image_format in assets:
                files.append(runtime.uploads.original_path(asset_id, image_format))
                files.append(runtime.uploads.thumbnail_path(asset_id))
            for attachment_id, image_format in attachments:
                files.append(runtime.issues.attachment_path(attachment_id, image_format))
            archive = work / "backup.zip"
            missing: list[str] = []
            with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED, allowZip64=True) as bundle:
                bundle.write(db_copy, ARCHIVE_DB_NAME)
                for path in files:
                    name = path.relative_to(runtime.data_dir).as_posix()
                    if path.is_file():
                        # 사진은 이미 압축된 형식이라 다시 압축하지 않는다.
                        bundle.write(path, name, compress_type=zipfile.ZIP_STORED)
                    else:
                        missing.append(name)
                if missing:
                    bundle.writestr(MISSING_LIST, "\n".join(missing) + "\n")
            db_copy.unlink()
        return archive, work
    except BaseException:
        shutil.rmtree(work, ignore_errors=True)
        raise


class _ArchiveResponse(StreamingResponse):
    """zip을 64KB씩 보내고, 전송이 끝나든 도중에 끊기든 핸들을 닫고 작업 폴더를 지운다.

    보안 점검(B8)에서 고침: 예전에는 정리를 생성기의 finally와 BackgroundTask에 맡겼는데, 받는 쪽이
    도중에 끊으면 BackgroundTask는 돌지 않고 생성기는 가비지 수집 전까지 닫히지 않아 보관함 크기의 zip이
    tmp/에 남았다(리눅스는 지운 파일의 디스크 공간이 열린 핸들에 묶여 남는다). 응답의 __call__이 끝나는
    자리(정상·예외·취소 모두)에서 정리한다."""

    def __init__(self, handle: IO[bytes], work: Path, headers: dict[str, str]) -> None:
        self._handle = handle
        self._work = work
        super().__init__(self._chunks(), media_type="application/zip", headers=headers)

    async def _chunks(self) -> AsyncIterator[bytes]:
        while chunk := await run_in_threadpool(self._handle.read, _CHUNK):
            yield chunk

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            self._handle.close()
            shutil.rmtree(self._work, ignore_errors=True)


def archive_filename() -> str:
    return f"maemae-moa-backup-{datetime.now(_SEOUL).strftime('%Y%m%d-%H%M')}.zip"


def register(app: FastAPI, runtime: Runtime) -> None:
    @app.get("/api/export/backup")
    def export_backup() -> StreamingResponse:
        archive, work = build_archive(runtime)
        size = archive.stat().st_size
        handle = open(archive, "rb")
        try:
            os.remove(archive)  # 리눅스: 지금 지워도 열린 핸들로 끝까지 읽는다.
            shutil.rmtree(work, ignore_errors=True)
        except OSError:
            pass  # Windows: 응답이 끝나는 자리(_ArchiveResponse.__call__)에서 지운다.
        return _ArchiveResponse(
            handle,
            work,
            {
                "Content-Length": str(size),
                "Content-Disposition": f'attachment; filename="{archive_filename()}"',
                "Cache-Control": "no-store",
            },
        )
