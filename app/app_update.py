"""앱 업데이트 알림(계약 F18): MOA_APK_DIR의 latest.json과 APK를 검증해 최신 판을 알리고 같은 출처에서 내려준다.

- MOA_APK_DIR(절대 경로)이 있을 때만 켠다. 상대 경로면 끈다. 앱을 만들 때 한 번 읽는다.
- latest.json은 요청 때마다 읽는다(릴리스가 임시 파일 → 교체로 쓰므로 재시작이 필요 없다).
- "있음"의 조건: latest.json이 형식에 맞고, file이 경로 구분자·`..` 없는 `.apk` 이름이며, 그 파일이 폴더 안 일반 파일이고
  (resolve 뒤 포함 관계), 크기가 size와 같고 200 MiB 이하이며, SHA-256이 sha256과 같다.
  해시는 (경로, 크기, 수정 시각)이 같으면 다시 계산하지 않는다.
- 어긋나면 "없음"이고, 서버 기록에 고정 문장 한 줄(경로·값 없이, 이유 종류만)을 남긴다. 같은 상태로는 다시 남기지 않는다.
- 내려주기는 세션 인증만이다. 기기 토큰 허용 목록(devices.TOKEN_ROUTES)에 넣지 않으므로 토큰만으로는 401이다.
  클라이언트는 파일 이름·판을 고를 수 없다(인자 없음).
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import stat
import threading
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import IO, TYPE_CHECKING, Any

from fastapi import FastAPI
from starlette.concurrency import run_in_threadpool
from starlette.responses import JSONResponse, StreamingResponse
from starlette.types import Receive, Scope, Send

from .errors import ApiError

if TYPE_CHECKING:
    from .runtime import Runtime

logger = logging.getLogger("moa")

LATEST_NAME = "latest.json"
LATEST_MAX_BYTES = 64 * 1024
APK_MAX_BYTES = 200 * 1024 * 1024
APK_MEDIA_TYPE = "application/vnd.android.package-archive"
NO_APK_MESSAGE = "받을 수 있는 앱 파일이 없습니다."
_CHUNK = 1024 * 1024

_VERSION_NAME = re.compile(r"[0-9]{1,9}\.[0-9]{1,9}\.[0-9]{1,9}")  # major.minor.patch, ASCII 숫자 칸마다 1~9자리
_SHA256 = re.compile(r"[0-9a-f]{64}")  # 소문자 hex
# 영문·숫자·`.`·`_`·`-`만, `.apk`로 끝남(계약 F18 해석 확정). 경로 구분자·드라이브·제어 문자가 없어 머리글
# (Content-Disposition)에 그대로 넣을 수 있다. 이름 어디에도 `..`가 있으면 안 된다(아래에서 따로 본다).
_FILE_NAME = re.compile(r"[A-Za-z0-9._-]+\.apk")

RELATIVE_DIR_MESSAGE = "MOA_APK_DIR가 절대 경로가 아니어서 앱 업데이트 알림을 껐습니다."
REJECTED_MESSAGE = "앱 업데이트 파일을 알리지 않습니다: {reason}."
# 이유는 고정 문장 가운데 하나다(경로·값을 넣지 않는다).
FOLDER = "MOA_APK_DIR 폴더를 열 수 없음"
MANIFEST_MISSING = "latest.json 없음"
MANIFEST_FILE = "latest.json이 폴더 안 일반 파일이 아니거나 너무 큼"
MANIFEST_FORMAT = "latest.json 형식이 맞지 않음"
FILE_NAME = "file 이름이 맞지 않음"
APK_MISSING = "APK 파일 없음"
APK_FILE = "APK가 폴더 안 일반 파일이 아님"
APK_SIZE = "APK 크기가 size와 다르거나 200 MiB를 넘음"
APK_HASH = "APK SHA-256이 sha256과 다름"
APK_READ = "APK를 읽지 못함"


class _Rejected(Exception):
    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


@dataclass(frozen=True)
class Release:
    version_name: str
    version_code: int
    file: str
    sha256: str
    size: int
    published_at: str
    path: Path = field(repr=False)
    mtime_ns: int = field(repr=False)

    def public(self) -> dict[str, Any]:
        """API로 내보내는 값. 경로·폴더·파일 이름은 내지 않는다."""
        return {
            "version_name": self.version_name,
            "version_code": self.version_code,
            "size": self.size,
            "sha256": self.sha256,
            "published_at": self.published_at,
        }


def _positive_int(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


def _utc_timestamp(value: Any) -> str | None:
    """ISO 8601 UTC(Z 또는 +00:00) 문자열이면 그대로 돌려준다."""
    if not isinstance(value, str) or not value or len(value) > 64 or not value.isascii():
        return None
    try:
        moment = datetime.fromisoformat(value)
    except ValueError:
        return None
    offset = moment.utcoffset()
    if offset is None or offset.total_seconds() != 0:
        return None
    return value


def _manifest(data: Any) -> dict[str, Any]:
    """latest.json의 필요한 키만 검증해 꺼낸다. 모르는 키는 무시한다."""
    if not isinstance(data, dict):
        raise _Rejected(MANIFEST_FORMAT)
    version_name = data.get("version_name")
    version_code = _positive_int(data.get("version_code"))
    sha256 = data.get("sha256")
    size = _positive_int(data.get("size"))
    published_at = _utc_timestamp(data.get("published_at"))
    if (
        not isinstance(version_name, str)
        or not _VERSION_NAME.fullmatch(version_name)
        or version_code is None
        or not isinstance(sha256, str)
        or not _SHA256.fullmatch(sha256)
        or size is None
        or published_at is None
    ):
        raise _Rejected(MANIFEST_FORMAT)
    name = data.get("file")
    if not isinstance(name, str) or not _FILE_NAME.fullmatch(name) or ".." in name:
        raise _Rejected(FILE_NAME)
    if size > APK_MAX_BYTES:
        raise _Rejected(APK_SIZE)
    return {
        "version_name": version_name, "version_code": version_code, "file": name, "sha256": sha256, "size": size,
        "published_at": published_at,
    }


def _inside(path: Path, folder: Path) -> bool:
    return path != folder and path.is_relative_to(folder)


class AndroidReleases:
    """MOA_APK_DIR의 최신 APK 정보. 판정은 한 번에 하나(같은 큰 파일을 동시에 해시하지 않게)."""

    def __init__(self, raw_dir: str | None) -> None:
        folder: Path | None = None
        if raw_dir:
            candidate = Path(raw_dir)
            if candidate.is_absolute():
                folder = candidate
            else:
                logger.warning(RELATIVE_DIR_MESSAGE)
        self._folder = folder
        self._lock = threading.Lock()
        self._digest: tuple[Path, int, int, str] | None = None  # (경로, 크기, 수정 시각 ns, SHA-256)
        self._logged: tuple[Any, ...] | None = None  # 마지막으로 기록한 "없음" 상태

    def __repr__(self) -> str:  # 폴더 경로를 내지 않는다
        return f"AndroidReleases(enabled={self.enabled})"

    @property
    def enabled(self) -> bool:
        return self._folder is not None

    def latest(self) -> Release | None:
        """검증을 모두 통과한 최신 판, 아니면 None."""
        if self._folder is None:
            return None
        with self._lock:
            state: list[Any] = []
            try:
                release = self._check(self._folder, state)
            except _Rejected as rejected:
                key = (rejected.reason, *state)
                if key != self._logged:
                    self._logged = key
                    logger.warning(REJECTED_MESSAGE.format(reason=rejected.reason))
                return None
            self._logged = None
            return release

    def _check(self, configured: Path, state: list[Any]) -> Release:
        """state에는 기록 중복을 막는 데 쓰는 파일 상태(크기·수정 시각)를 쌓는다."""
        try:
            folder = configured.resolve(strict=True)
            if not folder.is_dir():
                raise _Rejected(FOLDER)
        except OSError:
            raise _Rejected(FOLDER) from None
        manifest, info = self._regular(folder, folder / LATEST_NAME, MANIFEST_MISSING, MANIFEST_FILE)
        state.append((info.st_size, info.st_mtime_ns))
        if info.st_size > LATEST_MAX_BYTES:
            raise _Rejected(MANIFEST_FILE)
        try:
            with open(manifest, "rb") as handle:
                raw = handle.read(LATEST_MAX_BYTES + 1)
        except OSError:
            raise _Rejected(MANIFEST_MISSING) from None
        if len(raw) > LATEST_MAX_BYTES:
            raise _Rejected(MANIFEST_FILE)
        try:
            data = json.loads(raw.decode("utf-8-sig"))
        except (UnicodeDecodeError, ValueError, RecursionError):
            raise _Rejected(MANIFEST_FORMAT) from None
        values = _manifest(data)
        resolved, apk = self._regular(folder, folder / values["file"], APK_MISSING, APK_FILE)
        state.append((values["file"], apk.st_size, apk.st_mtime_ns))
        if apk.st_size != values["size"] or apk.st_size > APK_MAX_BYTES:
            raise _Rejected(APK_SIZE)
        if self._sha256(resolved, apk.st_size, apk.st_mtime_ns) != values["sha256"]:
            raise _Rejected(APK_HASH)
        return Release(**values, path=resolved, mtime_ns=apk.st_mtime_ns)

    @staticmethod
    def _regular(folder: Path, path: Path, missing: str, wrong: str) -> tuple[Path, os.stat_result]:
        """resolve 뒤 폴더 안의 일반 파일인지 보고 풀린 경로와 그 상태를 돌려준다."""
        try:
            resolved = path.resolve(strict=True)
        except OSError:
            raise _Rejected(missing) from None
        if not _inside(resolved, folder):
            raise _Rejected(wrong)
        try:
            info = resolved.stat()
        except OSError:
            raise _Rejected(missing) from None
        if not stat.S_ISREG(info.st_mode):
            raise _Rejected(wrong)
        return resolved, info

    def _sha256(self, path: Path, size: int, mtime_ns: int) -> str:
        cached = self._digest
        if cached is not None and cached[:3] == (path, size, mtime_ns):
            return cached[3]
        digest = hashlib.sha256()
        try:
            with open(path, "rb") as handle:
                while chunk := handle.read(_CHUNK):
                    digest.update(chunk)
        except OSError:
            raise _Rejected(APK_READ) from None
        value = digest.hexdigest()
        self._digest = (path, size, mtime_ns, value)
        return value

    def open(self) -> tuple[Release, IO[bytes]]:
        """검증한 APK를 연다. 연 파일의 크기·수정 시각이 검증 때와 다르면(그사이 바뀜) 내주지 않는다."""
        release = self.latest()
        if release is None:
            raise ApiError(404, NO_APK_MESSAGE)
        try:
            handle = open(release.path, "rb")
        except OSError:
            raise ApiError(404, NO_APK_MESSAGE) from None
        try:
            info = os.fstat(handle.fileno())
            same = info.st_size == release.size and info.st_mtime_ns == release.mtime_ns
        except OSError:
            same = False
        if not same:
            handle.close()
            raise ApiError(404, NO_APK_MESSAGE)
        return release, handle


class _ApkResponse(StreamingResponse):
    """APK를 1MB씩 보낸다. 전송이 끝나든 도중에 끊기든 응답이 끝나는 자리에서 핸들을 닫는다(백업 응답과 같은 방식)."""

    def __init__(self, release: Release, handle: IO[bytes]) -> None:
        self._handle = handle
        headers = {
            "Content-Length": str(release.size),
            "Content-Disposition": f'attachment; filename="{release.file}"',
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        }
        super().__init__(self._chunks(), media_type=APK_MEDIA_TYPE, headers=headers)

    async def _chunks(self) -> AsyncIterator[bytes]:
        while chunk := await run_in_threadpool(self._handle.read, _CHUNK):
            yield chunk

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            self._handle.close()


def register(app: FastAPI, runtime: Runtime) -> None:
    """F18 경로. 세션·Host/Origin은 GuardMiddleware가 먼저 본다(기기 토큰 허용 목록에는 없다)."""

    @app.get("/api/app/android")
    def android_release() -> JSONResponse:
        release = runtime.android.latest()
        return JSONResponse({"available": release is not None, "latest": release.public() if release else None})

    @app.get("/api/app/android/apk")
    def android_apk() -> _ApkResponse:
        release, handle = runtime.android.open()
        return _ApkResponse(release, handle)
