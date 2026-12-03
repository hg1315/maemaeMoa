"""앱 업데이트 알림(계약 F18): MOA_APK_DIR의 latest.json과 APK를 검증해 최신 판을 알리고 같은 출처에서 내려준다.

- MOA_APK_DIR(절대 경로)이 있을 때만 켠다. 상대 경로면 끈다. 앱을 만들 때 한 번 읽는다.
- latest.json은 요청 때마다 읽는다(릴리스가 임시 파일 → 교체로 쓰므로 재시작이 필요 없다).
- "있음"의 조건: latest.json이 형식에 맞고, file이 경로 구분자·`..` 없는 `.apk` 이름이며, 그 파일이 폴더 안 일반 파일이고
  (resolve 뒤 포함 관계), 크기가 size와 같고 200 MiB 이하이며, SHA-256이 sha256과 같다.
  해시는 파일을 한 번 열어 그 핸들로 계산하고, 파일 id(장치·파일 번호·크기·수정 시각)가 같으면 다시 계산하지 않는다.
  내려받기는 캐시와 관계없이 연 핸들 하나로 SHA-256을 다시 계산해 sha256과 같을 때만, 같은 핸들을 처음으로 돌려 검증한
  크기만큼만 보낸다(다르면 404, 그 해시는 캐시에 남아 다음 조회부터 "없음").
- 어긋나면(링크 고리·예상하지 못한 오류 포함) "없음"이고, 서버 기록에 고정 문장 한 줄(경로·값 없이, 이유 종류만)을 남긴다.
  같은 상태로는 다시 남기지 않는다.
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
# published_at: 확장 ISO 8601, 'Z' 또는 '+00:00'로 끝나는 UTC만(기본 형식·'-00:00'·다른 시간대는 받지 않는다).
_UTC_TIMESTAMP = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?(?:Z|\+00:00)")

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
UNEXPECTED = "확인 중 알 수 없는 오류"
SHORT_FILE_MESSAGE = "보내는 도중 APK 파일이 검증한 크기보다 짧아져 전송을 멈췄습니다."

# 파일 id: (장치, 파일 번호, 크기, 수정 시각 ns). Windows도 os.fstat이 st_dev(볼륨)·st_ino(파일 번호)를 채운다.
Identity = tuple[int, int, int, int]


class _Rejected(Exception):
    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


class _ShortFile(Exception):
    """보내는 도중 파일이 검증한 크기보다 짧아졌다(경로·값은 담지 않는다)."""

    def __init__(self) -> None:
        super().__init__(SHORT_FILE_MESSAGE)


def _identity(info: os.stat_result) -> Identity:
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns)


@dataclass(frozen=True)
class Release:
    version_name: str
    version_code: int
    file: str
    sha256: str
    size: int
    published_at: str
    path: Path = field(repr=False)
    identity: Identity = field(repr=False)  # 해시를 계산한 핸들의 파일 id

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
    """확장 ISO 8601 UTC(`YYYY-MM-DDTHH:MM:SS(.f)?` + `Z` 또는 `+00:00`) 문자열이고 실제 날짜·시각이면 그대로 돌려준다."""
    if not isinstance(value, str) or not _UTC_TIMESTAMP.fullmatch(value):
        return None
    try:
        moment = datetime.fromisoformat(value)
    except ValueError:  # 13월·25시 같은 값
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
        self._digest: tuple[Path, Identity, str] | None = None  # (경로, 파일 id, SHA-256)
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
            reason: str | None = None
            try:
                release = self._check(self._folder, state)
            except _Rejected as rejected:
                reason = rejected.reason
            except Exception:  # 예상하지 못한 실패도 500·경로가 든 traceback 대신 "없음"과 고정 문장으로 남긴다
                reason = UNEXPECTED
            if reason is not None:
                key = (reason, *state)
                if key != self._logged:
                    self._logged = key
                    logger.warning(REJECTED_MESSAGE.format(reason=reason))
                return None
            self._logged = None
            return release

    def _check(self, configured: Path, state: list[Any]) -> Release:
        """state에는 기록 중복을 막는 데 쓰는 파일 상태(크기·수정 시각)를 쌓는다.

        resolve(strict=True)는 링크 고리에서 Python 3.12까지 RuntimeError, 3.13부터 OSError를 낸다. 둘 다 "없음"이다(K1)."""
        try:
            folder = configured.resolve(strict=True)
            if not folder.is_dir():
                raise _Rejected(FOLDER)
        except (OSError, RuntimeError):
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
        identity, digest = self._sha256(resolved, values["size"])
        if digest != values["sha256"]:
            raise _Rejected(APK_HASH)
        return Release(**values, path=resolved, identity=identity)

    @staticmethod
    def _regular(folder: Path, path: Path, missing: str, wrong: str) -> tuple[Path, os.stat_result]:
        """resolve 뒤 폴더 안의 일반 파일인지 보고 풀린 경로와 그 상태를 돌려준다(링크 고리도 missing)."""
        try:
            resolved = path.resolve(strict=True)
        except (OSError, RuntimeError):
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

    def _sha256(self, path: Path, size: int) -> tuple[Identity, str]:
        """파일을 한 번 열어 그 핸들의 파일 id(장치·파일 번호·크기·수정 시각)로 캐시를 보고, 없으면 같은 핸들로 해시를 계산한다.
        id가 같으면 다시 계산하지 않는다(C1). 읽은 길이가 검증한 크기와 다르면(그사이 바뀜) "없음"이다."""
        try:
            with open(path, "rb") as handle:
                info = os.fstat(handle.fileno())
                if not stat.S_ISREG(info.st_mode):
                    raise _Rejected(APK_FILE)
                identity = _identity(info)
                if info.st_size != size:
                    raise _Rejected(APK_SIZE)
                cached = self._digest
                if cached is not None and cached[:2] == (path, identity):
                    return identity, cached[2]
                value = _hash_handle(handle, size)
        except OSError:
            raise _Rejected(APK_READ) from None
        if value is None:
            raise _Rejected(APK_SIZE)
        self._digest = (path, identity, value)
        return identity, value

    def open(self) -> tuple[Release, IO[bytes]]:
        """검증한 APK를 연다(총괄 결정 C1 (a)).

        조회의 캐시와 관계없이, 연 핸들 하나로 SHA-256을 다시 계산해 latest.json의 sha256과 같을 때만 같은 핸들을 처음으로
        돌려 내준다. 연 핸들의 파일 id가 검증 때와 다르거나, 길이·해시가 다르면 404다. 다시 계산한 해시는 그 파일 id의 캐시
        값으로 남기므로, 제자리에서 바뀐 파일은 다음 조회부터 "없음"이 된다."""
        release = self.latest()
        if release is None:
            raise ApiError(404, NO_APK_MESSAGE)
        try:
            handle = open(release.path, "rb")
        except OSError:
            raise ApiError(404, NO_APK_MESSAGE) from None
        served = False
        try:
            identity = _identity(os.fstat(handle.fileno()))
            if identity == release.identity:
                value = _hash_handle(handle, release.size)
                if value is not None:
                    with self._lock:
                        self._digest = (release.path, identity, value)
                if value == release.sha256:
                    handle.seek(0)
                    served = True
        except OSError:
            served = False
        if not served:
            handle.close()
            raise ApiError(404, NO_APK_MESSAGE)
        return release, handle


def _hash_handle(handle: IO[bytes], size: int) -> str | None:
    """연 핸들의 지금 위치부터 SHA-256을 계산한다. 읽은 길이가 size와 다르면(늘거나 줄었으면) None.
    크기보다 한 바이트만 더 읽어 늘어난 것을 알아채고, 그 이상은 읽지 않는다."""
    digest = hashlib.sha256()
    remaining = size + 1
    read = 0
    while remaining > 0 and (chunk := handle.read(min(_CHUNK, remaining))):
        digest.update(chunk)
        read += len(chunk)
        remaining -= len(chunk)
    return digest.hexdigest() if read == size else None


class _ApkResponse(StreamingResponse):
    """APK를 1MB씩 보낸다. 전송이 끝나든 도중에 끊기든 응답이 끝나는 자리에서 핸들을 닫는다(백업 응답과 같은 방식).
    검증한 크기(Content-Length)만큼만 보낸다. 파일이 그사이 늘었으면 그 뒤는 보내지 않고, 짧아졌으면 전송을 멈춘다(C2)."""

    def __init__(self, release: Release, handle: IO[bytes]) -> None:
        self._handle = handle
        self._size = release.size
        headers = {
            "Content-Length": str(release.size),
            "Content-Disposition": f'attachment; filename="{release.file}"',
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        }
        super().__init__(self._chunks(), media_type=APK_MEDIA_TYPE, headers=headers)

    async def _chunks(self) -> AsyncIterator[bytes]:
        remaining = self._size
        while remaining > 0:
            chunk = await run_in_threadpool(self._handle.read, min(_CHUNK, remaining))
            if not chunk:
                raise _ShortFile()  # Content-Length보다 적게 보낸 응답을 정상 끝으로 두지 않는다(연결을 끊는다)
            remaining -= len(chunk)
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
