"""업로드 배치 처리. 검증이 모두 끝난 뒤에만 파일과 DB에 반영한다."""

from __future__ import annotations

import hashlib
import json
import logging
import os
import shutil
import threading
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from starlette.datastructures import UploadFile

from . import images, library
from .config import MAX_FILE_BYTES, MAX_FILES
from .database import Database
from .errors import ApiError
from .metadata import clean_filename, invalid, parse_changes, parse_origin
from .capture_dates import default_date, parse_file_metadata

try:
    from zoneinfo import ZoneInfo

    SEOUL = ZoneInfo("Asia/Seoul")
except Exception:  # tzdata가 없는 환경. 한국은 서머타임이 없어 고정 +9시간과 같다.
    SEOUL = timezone(timedelta(hours=9), "KST")

logger = logging.getLogger("moa")


@dataclass(frozen=True)
class Staged:
    record: dict[str, Any]
    original: Path
    thumbnail: Path
    capture_dates: tuple[date, ...]
    last_modified: date | None


def _write_durable(path: Path, data: bytes) -> None:
    with open(path, "wb") as handle:
        handle.write(data)
        handle.flush()
        os.fsync(handle.fileno())


def remove_file(path: Path) -> None:
    try:
        path.unlink(missing_ok=True)
    except OSError:
        logger.warning("파일을 지우지 못했습니다: %s", path.name)


def _label(index: int, filename: str) -> str:
    if not filename:
        return f"{index + 1}번째 파일"
    shown = filename if len(filename) <= 60 else f"{filename[:57]}…"
    return f"'{shown}' 파일"


class UploadService:
    def __init__(
        self,
        database: Database,
        originals: Path,
        thumbnails: Path,
        staging: Path,
        analysis_state: Callable[[], str] = lambda: "skipped",
    ) -> None:
        self._database = database
        self._originals = originals
        self._thumbnails = thumbnails
        self._staging = staging
        # 새 사진의 자동 인식 첫 상태(pending, 인식을 쓸 수 없으면 skipped).
        self._analysis_state = analysis_state
        # 한 번에 한 배치만 디코딩한다. RAM 2GB 장비에서 큰 이미지 여러 장이 겹치지 않게 한다.
        self._lock = threading.Lock()

    def set_analysis_state(self, analysis_state: Callable[[], str]) -> None:
        self._analysis_state = analysis_state

    def original_path(self, asset_id: str, image_format: str) -> Path:
        return self._originals / f"{asset_id}.{images.EXTENSIONS[image_format]}"

    def thumbnail_path(self, asset_id: str) -> Path:
        return self._thumbnails / f"{asset_id}.webp"

    def store(
        self,
        uploads: list[UploadFile],
        metadata: str | None,
        origin: str | None = None,
        device: Any = None,
        file_metadata: str | None = None,
    ) -> tuple[list[str], list[str]]:
        """(새로 만든 사진 id, 이미 있던 사진 id). 올린 파일 하나마다 둘 중 한 곳에 한 번씩 나온다.

        origin(JSON 문자열)과 올린 기기(토큰으로 올렸을 때)는 새로 생긴 사진에만 기록한다(중복은 그대로)."""
        if not uploads:
            raise invalid("올릴 사진 파일을 한 개 이상 선택해 주세요.")
        if len(uploads) > MAX_FILES:
            raise ApiError(413, f"한 번에 올릴 수 있는 사진은 {MAX_FILES}장까지입니다.")
        changes = self._parse_metadata(metadata)
        parsed_origin = parse_origin(origin)
        modified_dates = parse_file_metadata(file_metadata, len(uploads))
        origin_record = None
        if parsed_origin is not None or device is not None:
            parsed_origin = parsed_origin or {}
            origin_record = {
                "device_id": device.id if device is not None else None,
                "device": device.name if device is not None else None,
                "app": parsed_origin.get("app"),
                "captured_at": parsed_origin.get("captured_at"),
                "path": parsed_origin.get("path"),
            }
        filenames = [clean_filename(upload.filename or "") for upload in uploads]
        for index, upload in enumerate(uploads):
            if upload.size is not None and upload.size > MAX_FILE_BYTES:
                raise self._too_large(index, filenames[index])
        with self._lock:
            return self._store_batch(uploads, filenames, changes, origin_record, modified_dates)

    @staticmethod
    def _parse_metadata(metadata: str | None) -> dict[str, Any]:
        if metadata is None or not metadata.strip():
            return {}
        try:
            payload = json.loads(metadata)
        except (ValueError, RecursionError):
            raise invalid("metadata는 올바른 JSON 문자열이어야 합니다.") from None
        return parse_changes(payload)

    @staticmethod
    def _too_large(index: int, filename: str) -> ApiError:
        megabytes = MAX_FILE_BYTES // (1024 * 1024)
        return ApiError(413, f"{_label(index, filename)}은 {megabytes}MB를 넘어 올릴 수 없습니다.")

    def _read(self, upload: UploadFile, index: int, filename: str) -> bytes:
        upload.file.seek(0)
        data = upload.file.read(MAX_FILE_BYTES + 1)
        if len(data) > MAX_FILE_BYTES:
            raise self._too_large(index, filename)
        return data

    def _inspect(self, data: bytes, index: int, filename: str) -> images.Inspected:
        try:
            return images.inspect(data)
        except images.TooManyPixels:
            raise ApiError(
                413, f"{_label(index, filename)}은 화소 수가 4천만을 넘어 올릴 수 없습니다."
            ) from None
        except images.UnsupportedImage:
            raise ApiError(
                415,
                f"{_label(index, filename)}은 지원하지 않는 이미지입니다. JPEG, PNG, WebP 파일만 올릴 수 있습니다.",
            ) from None

    def _store_batch(
        self, uploads: list[UploadFile], filenames: list[str], changes: dict[str, Any], origin_record: dict[str, Any] | None,
        modified_dates: list[date | None],
    ) -> tuple[list[str], list[str]]:
        batch_dir = self._staging / uuid.uuid4().hex
        batch_dir.mkdir(parents=True)
        try:
            order: list[str] = []  # 올린 순서대로의 SHA-256
            staged: dict[str, Staged] = {}  # 이번 배치에서 새로 만들 사진
            existing: dict[str, str] = {}  # 이미 보관된 사진의 SHA-256 → id

            # 1단계: 전부 검증하고 임시 폴더에만 쓴다. 여기서 실패하면 흔적이 남지 않는다.
            for index, upload in enumerate(uploads):
                data = self._read(upload, index, filenames[index])
                digest = hashlib.sha256(data).hexdigest()
                order.append(digest)
                if digest in staged or digest in existing:
                    continue
                with self._database.read() as connection:
                    known = library.find_id_by_hash(connection, digest)
                if known is not None:
                    existing[digest] = known
                    continue
                inspected = self._inspect(data, index, filenames[index])
                asset_id = str(uuid.uuid4())
                item = Staged(
                    record={
                        "id": asset_id,
                        "sha256": digest,
                        "filename": filenames[index],
                        "format": inspected.format,
                        "size": len(data),
                        "width": inspected.width,
                        "height": inspected.height,
                    },
                    original=batch_dir / f"{asset_id}.original",
                    thumbnail=batch_dir / f"{asset_id}.thumbnail",
                    capture_dates=inspected.capture_dates,
                    last_modified=modified_dates[index],
                )
                _write_durable(item.original, data)
                _write_durable(item.thumbnail, inspected.thumbnail)
                staged[digest] = item
                del data, inspected

            created = self._commit(staged, existing, changes, origin_record)
        finally:
            shutil.rmtree(batch_dir, ignore_errors=True)

        new_ids: list[str] = []
        duplicate_ids: list[str] = []
        reported: set[str] = set()
        for digest in order:
            if digest in created and digest not in reported:
                reported.add(digest)
                new_ids.append(created[digest])
            else:
                duplicate_ids.append(created.get(digest) or existing[digest])
        return new_ids, duplicate_ids

    def render(self, new_ids: list[str], duplicate_ids: list[str]) -> dict[str, Any]:
        with self._database.read() as connection:
            assets = library.assets_by_id(connection, {*new_ids, *duplicate_ids})
        return {
            "items": [assets[asset_id] for asset_id in new_ids if asset_id in assets],
            "duplicates": [assets[asset_id] for asset_id in duplicate_ids if asset_id in assets],
        }

    def _commit(
        self, staged: dict[str, Staged], existing: dict[str, str], changes: dict[str, Any], origin_record: dict[str, Any] | None
    ) -> dict[str, str]:
        """2단계: 한 트랜잭션으로 행을 넣고 파일을 제자리로 옮긴다. 실패하면 옮긴 파일도 되돌린다."""
        if not staged:
            return {}
        now = datetime.now(timezone.utc)
        uploaded_at = now.strftime("%Y-%m-%dT%H:%M:%SZ")
        upload_date = now.astimezone(SEOUL).date().isoformat()
        created: dict[str, str] = {}
        placed: list[Path] = []
        state = self._analysis_state()
        try:
            with self._database.write() as connection:
                for digest, item in staged.items():
                    known = library.find_id_by_hash(connection, digest)
                    if known is not None:
                        existing[digest] = known
                        continue
                    record = {**item.record, "uploaded_at": uploaded_at, "upload_date": upload_date}
                    seq = library.insert_asset(connection, record)
                    item_changes = dict(changes)
                    if "dates" not in item_changes:
                        day = default_date(item.capture_dates, (origin_record or {}).get("captured_at"), item.last_modified, now.astimezone(SEOUL).date())
                        if day is not None:
                            item_changes["dates"] = [day]
                    library.apply_changes(connection, seq, item_changes)
                    if "dates" in item_changes:
                        connection.execute("INSERT INTO asset_date_protection (asset_seq) VALUES (?)", (seq,))
                    connection.execute(
                        "INSERT INTO asset_analysis (asset_seq, state, queued_seq) "
                        "VALUES (?, ?, (SELECT COALESCE(MAX(queued_seq), 0) + 1 FROM asset_analysis))",
                        (seq, state),
                    )
                    if origin_record is not None:
                        connection.execute(
                            "INSERT INTO asset_origins (asset_seq, device_id, device, app, captured_at, path) "
                            "VALUES (:seq, :device_id, :device, :app, :captured_at, :path)",
                            {"seq": seq, **origin_record},
                        )
                    for source, target in (
                        (item.original, self.original_path(record["id"], record["format"])),
                        (item.thumbnail, self.thumbnail_path(record["id"])),
                    ):
                        os.replace(source, target)
                        placed.append(target)
                    created[digest] = record["id"]
        except BaseException:
            for path in placed:
                remove_file(path)
            raise
        return created
