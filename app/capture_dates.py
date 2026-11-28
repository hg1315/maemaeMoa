"""사진 메타데이터의 기록일 기본값. 파일명·업로드 시각으로 날짜를 만들지 않는다."""

from __future__ import annotations

import json
import re
from datetime import date, datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

from .metadata import invalid

SEOUL = ZoneInfo("Asia/Seoul")
EARLIEST = date(1900, 1, 1)
_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)
_MAX_MILLIS = 253402300799999
_EXIF_STAMP = re.compile(r"[0-9]{4}:[0-9]{2}:[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}")


def exif_dates(image: Any) -> tuple[date, ...]:
    """원본 EXIF에서 촬영·디지털화·수정 시각 순으로 유효한 달력 날짜를 읽는다."""
    try:
        exif = image.getexif()
    except Exception:
        return ()
    try:
        detail = exif.get_ifd(0x8769)
    except Exception:
        detail = {}
    result = []
    for tags, key in ((detail, 0x9003), (detail, 0x9004), (exif, 0x0132)):
        try:
            stamp = tags.get(key, exif.get(key))
            if isinstance(stamp, str) and _EXIF_STAMP.fullmatch(stamp):
                result.append(datetime.strptime(stamp, "%Y:%m:%d %H:%M:%S").date())
        except Exception:
            continue
    return tuple(result)


def parse_file_metadata(text: str | None, count: int) -> list[date | None]:
    if text is None:
        return [None] * count
    try:
        entries = json.loads(text)
    except (ValueError, RecursionError):
        raise invalid("file_metadata는 올바른 JSON 배열이어야 합니다.") from None
    if not isinstance(entries, list) or len(entries) != count:
        raise invalid("file_metadata는 파일과 순서·개수가 같은 JSON 배열이어야 합니다.")
    result: list[date | None] = []
    for entry in entries:
        if entry is None:
            result.append(None)
            continue
        if not isinstance(entry, dict) or set(entry) != {"last_modified"}:
            raise invalid("file_metadata 항목은 null 또는 last_modified만 포함한 객체여야 합니다.")
        stamp = entry.get("last_modified")
        if stamp is None:
            result.append(None)
            continue
        if type(stamp) is not int or not 0 <= stamp <= _MAX_MILLIS:
            raise invalid("last_modified는 0 이상 253402300799999 이하의 정수 또는 null이어야 합니다.")
        try:
            result.append((_EPOCH + timedelta(milliseconds=stamp)).astimezone(SEOUL).date() if stamp else None)
        except (ValueError, OverflowError, OSError):
            raise invalid("last_modified를 날짜로 변환할 수 없습니다.") from None
    return result


def default_date(exif: tuple[date, ...], origin: str | None, modified: date | None, uploaded: date) -> str | None:
    candidates: list[date | None] = list(exif)
    if origin:
        try:
            instant = datetime.fromisoformat(origin)
            if instant.tzinfo is None:
                instant = instant.replace(tzinfo=SEOUL)
            candidates.append(instant.astimezone(SEOUL).date())
        except (ValueError, OverflowError, OSError):
            pass
    candidates.append(modified)
    return next((day.isoformat() for day in candidates if day is not None and EARLIEST <= day <= uploaded), None)
