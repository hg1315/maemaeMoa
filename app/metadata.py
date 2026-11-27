"""편집 가능 필드와 조회 쿼리의 검증·정규화. 계약의 숫자와 규칙을 그대로 옮긴 곳이다."""

from __future__ import annotations

import json
import re
import unicodedata
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date, datetime
from typing import Any

from .config import DEFAULT_LIMIT, MAX_LIMIT
from .errors import ApiError

EDITABLE_FIELDS = ("title", "dates", "instruments", "tags", "kind", "side", "status", "note", "text")
KINDS = ("trade", "holdings", "profit", "memo", "other")
SIDES = ("buy", "sell", "both", "none")
STATUSES = ("needs_review", "confirmed")
STATUS_FILTERS = (*STATUSES, "undated")
DATE_BASES = ("record", "upload")
ANALYSIS_FILTERS = ("pending", "done", "failed", "skipped")

TEXT_LIMITS = {"title": 200, "note": 5000, "text": 20000}
ENUMS = {"kind": KINDS, "side": SIDES, "status": STATUSES}
MAX_DATES = 50
MAX_NAMES = 30
MAX_NAME_LENGTH = 60
MAX_FILENAME_LENGTH = 255

LABELS = {
    "title": "제목",
    "note": "메모",
    "text": "본문",
    "dates": "기록 날짜",
    "instruments": "종목",
    "tags": "태그",
    "kind": "자료 유형",
    "side": "매수·매도 구분",
    "status": "확인 상태",
}

# 검색용 본문에서 필드 사이를 가르는 문자. 필드 값과 검색어에서는 공백으로 바꾼다.
SEARCH_SEPARATOR = "\x1f"

_DATE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
_MONTH = re.compile(r"[0-9]{4}-[0-9]{2}")
_DIGITS = re.compile(r"[0-9]{1,18}")
_SQLITE_MAX_OFFSET = 2**62


def invalid(detail: str) -> ApiError:
    return ApiError(422, detail)


def is_storable(value: str) -> bool:
    """짝 없는 서러게이트는 UTF-8로 저장도 응답도 할 수 없다."""
    try:
        value.encode("utf-8")
    except UnicodeEncodeError:
        return False
    return True


def fold(value: str) -> str:
    """대소문자 무시 비교용 문자열(q 검색용, 공백은 남긴다)."""
    return unicodedata.normalize("NFC", value).casefold()


def name_key(value: str) -> str:
    """종목·태그가 같은 것인지 가리는 키: NFC, 대소문자 무시, 모든 공백 제거."""
    return "".join(fold(value).split())


def normalize_name(value: str) -> str:
    """종목·태그 이름: NFC, 앞뒤 공백 제거, 연속 공백은 하나로."""
    return " ".join(unicodedata.normalize("NFC", value).split())


def search_part(value: str) -> str:
    return fold(value).replace(SEARCH_SEPARATOR, " ")


def clean_filename(value: str) -> str:
    """표시용 파일명. 제어 문자만 걷어 내고 경로로는 쓰지 않는다."""
    text = unicodedata.normalize("NFC", value)
    text = "".join(ch for ch in text if unicodedata.category(ch) != "Cc").strip()
    return text[:MAX_FILENAME_LENGTH]


def parse_date(value: Any, label: str) -> str:
    if isinstance(value, str) and _DATE.fullmatch(value):
        try:
            date(int(value[0:4]), int(value[5:7]), int(value[8:10]))
        except ValueError:
            pass
        else:
            return value
    raise invalid(f"{label}은(는) 실제로 있는 날짜를 YYYY-MM-DD 형식으로 입력해 주세요.")


def _parse_text(payload: Mapping[str, Any], field: str) -> str:
    value = payload[field]
    limit = TEXT_LIMITS[field]
    if not isinstance(value, str) or not is_storable(value):
        raise invalid(f"{LABELS[field]}은(는) 문자열이어야 합니다.")
    if len(value) > limit:
        raise invalid(f"{LABELS[field]}은(는) {limit}자까지 입력할 수 있습니다.")
    return value


def _parse_enum(payload: Mapping[str, Any], field: str) -> str:
    value = payload[field]
    if not isinstance(value, str) or value not in ENUMS[field]:
        raise invalid(f"{LABELS[field]} 값이 올바르지 않습니다.")
    return value


def _parse_dates(value: Any) -> list[str]:
    if not isinstance(value, list):
        raise invalid("기록 날짜는 배열이어야 합니다.")
    dates = sorted({parse_date(item, "기록 날짜") for item in value})
    if len(dates) > MAX_DATES:
        raise invalid(f"기록 날짜는 사진 한 장에 {MAX_DATES}개까지 넣을 수 있습니다.")
    return dates


def _parse_names(value: Any, field: str) -> list[str]:
    label = LABELS[field]
    if not isinstance(value, list):
        raise invalid(f"{label}은(는) 배열이어야 합니다.")
    names: dict[str, str] = {}
    for item in value:
        if not isinstance(item, str) or not is_storable(item):
            raise invalid(f"{label} 이름은 문자열이어야 합니다.")
        name = normalize_name(item)
        if not name:
            continue
        if len(name) > MAX_NAME_LENGTH:
            raise invalid(f"{label} 이름은 {MAX_NAME_LENGTH}자까지 입력할 수 있습니다.")
        names.setdefault(name_key(name), name)
    if len(names) > MAX_NAMES:
        raise invalid(f"{label}은(는) 사진 한 장에 {MAX_NAMES}개까지 넣을 수 있습니다.")
    return list(names.values())


def parse_changes(payload: Any) -> dict[str, Any]:
    """PATCH 본문과 업로드 metadata를 검증해 저장할 값으로 바꾼다. 없는 필드는 결과에도 없다."""
    if not isinstance(payload, dict):
        raise invalid("수정할 내용은 JSON 객체로 보내 주세요.")
    if any(key not in EDITABLE_FIELDS for key in payload):
        raise invalid("수정할 수 없거나 알 수 없는 항목이 들어 있습니다.")
    changes: dict[str, Any] = {}
    for field in EDITABLE_FIELDS:
        if field not in payload:
            continue
        if field in TEXT_LIMITS:
            changes[field] = _parse_text(payload, field)
        elif field in ENUMS:
            changes[field] = _parse_enum(payload, field)
        elif field == "dates":
            changes[field] = _parse_dates(payload[field])
        else:
            changes[field] = _parse_names(payload[field], field)
    return changes


ORIGIN_KEYS = ("app", "captured_at", "path")
ORIGIN_VALUE_MAX = 200
_ISO_DATETIME = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}([T ][0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,6})?)?(Z|[+-][0-9]{2}:?[0-9]{2})?)?")


def parse_origin(text: str | None) -> dict[str, str] | None:
    """업로드의 origin 필드(JSON 문자열): {app, captured_at, path}. 비었으면 None.

    captured_at은 스크린샷을 찍은 시각일 뿐 기록 날짜가 아니다(dates에 넣지 않는다)."""
    if text is None or not text.strip():
        return None
    try:
        payload = json.loads(text)
    except (ValueError, RecursionError):
        raise invalid("origin은 올바른 JSON 문자열이어야 합니다.") from None
    if not isinstance(payload, dict):
        raise invalid("origin은 JSON 객체여야 합니다.")
    if any(key not in ORIGIN_KEYS for key in payload):
        raise invalid(f"origin에는 {', '.join(ORIGIN_KEYS)}만 넣을 수 있습니다.")
    origin: dict[str, str] = {}
    for key in ORIGIN_KEYS:
        if key not in payload:
            continue
        value = payload[key]
        if not isinstance(value, str) or not is_storable(value):
            raise invalid("origin의 값은 문자열이어야 합니다.")
        if len(value) > ORIGIN_VALUE_MAX:
            raise invalid(f"origin의 값은 {ORIGIN_VALUE_MAX}자까지입니다.")
        origin[key] = value
    captured = origin.get("captured_at")
    if captured is not None:
        try:
            if not _ISO_DATETIME.fullmatch(captured):
                raise ValueError
            datetime.fromisoformat(captured)
        except ValueError:
            raise invalid("origin.captured_at은 ISO 8601 날짜·시각이어야 합니다(예: 2026-11-28T02:15:00+09:00).") from None
    return origin


MAX_BULK_IDS = 200
_BULK_FIELDS = ("ids", "add_tags", "remove_tags", "kind", "status")


@dataclass(frozen=True)
class BulkChange:
    ids: list[str]
    add_tags: list[str]
    remove_tags: list[str]
    kind: str | None
    status: str | None


def parse_bulk(payload: Any) -> BulkChange:
    """POST /api/assets/bulk. 검증은 PATCH와 같다. ids를 뺀 필드가 하나 이상 있어야 한다."""
    if not isinstance(payload, dict):
        raise invalid("일괄 변경 내용은 JSON 객체로 보내 주세요.")
    if any(key not in _BULK_FIELDS for key in payload):
        raise invalid("일괄 변경할 수 없거나 알 수 없는 항목이 들어 있습니다.")
    ids = payload.get("ids")
    if not isinstance(ids, list) or not all(isinstance(item, str) and is_storable(item) for item in ids):
        raise invalid("ids는 사진 id 문자열의 배열이어야 합니다.")
    ids = list(dict.fromkeys(ids))
    if not 1 <= len(ids) <= MAX_BULK_IDS:
        raise invalid(f"한 번에 사진 1~{MAX_BULK_IDS}장을 고를 수 있습니다.")
    if not any(field in payload for field in _BULK_FIELDS if field != "ids"):
        raise invalid("바꿀 내용(add_tags, remove_tags, kind, status 중 하나 이상)을 보내 주세요.")
    add = _parse_names(payload["add_tags"], "tags") if "add_tags" in payload else []
    remove = _parse_names(payload["remove_tags"], "tags") if "remove_tags" in payload else []
    if {name_key(name) for name in add} & {name_key(name) for name in remove}:
        raise invalid("같은 태그를 한 번에 넣고 뺄 수 없습니다.")
    return BulkChange(
        ids=ids,
        add_tags=add,
        remove_tags=remove,
        kind=_parse_enum(payload, "kind") if "kind" in payload else None,
        status=_parse_enum(payload, "status") if "status" in payload else None,
    )


def parse_collection_name(value: Any, label: str) -> str:
    """내 모음(사진 태그) 이름. 태그와 같은 정규화·길이 규칙."""
    if not isinstance(value, str) or not is_storable(value):
        raise invalid(f"{label}을(를) 문자열로 보내 주세요.")
    name = normalize_name(value)
    if not name:
        raise invalid(f"{label}을(를) 입력해 주세요.")
    if len(name) > MAX_NAME_LENGTH:
        raise invalid(f"모음 이름은 {MAX_NAME_LENGTH}자까지 입력할 수 있습니다.")
    return name


def parse_fields(payload: Any, fields: tuple[str, ...], what: str) -> dict[str, Any]:
    """정해진 필드만 있는 JSON 객체인지 확인한다."""
    if not isinstance(payload, dict) or set(payload) != set(fields):
        raise invalid(f"{what}은(는) {', '.join(fields)} 항목만 있는 JSON 객체로 보내 주세요.")
    return payload


@dataclass(frozen=True)
class AssetQuery:
    needle: str | None
    lower: str | None
    upper: str | None
    basis: str
    instrument_key: str | None
    tag_key: str | None
    kind: str | None
    side: str | None
    status: str | None
    analysis: str | None
    limit: int
    offset: int


def _given(params: Mapping[str, str], name: str) -> str | None:
    """빈 문자열은 보내지 않은 것으로 본다."""
    value = params.get(name)
    return value if value else None


def _choice(params: Mapping[str, str], name: str, choices: tuple[str, ...], label: str) -> str | None:
    value = _given(params, name)
    if value is not None and value not in choices:
        raise invalid(f"{label} 값이 올바르지 않습니다.")
    return value


def _integer(params: Mapping[str, str], name: str, default: int, low: int, high: int | None, label: str) -> int:
    value = _given(params, name)
    if value is None:
        return default
    if not _DIGITS.fullmatch(value):
        raise invalid(f"{label}은(는) {low} 이상의 정수여야 합니다.")
    number = int(value)
    if number < low or (high is not None and number > high):
        raise invalid(f"{label}은(는) {low}부터 {high}까지 지정할 수 있습니다.")
    return number


def parse_basis(params: Mapping[str, str]) -> str:
    return _choice(params, "date_basis", DATE_BASES, "날짜 기준") or "record"


def _name_key(params: Mapping[str, str], name: str) -> str | None:
    value = _given(params, name)
    if value is None:
        return None
    return name_key(value) or None


def parse_asset_query(params: Mapping[str, str]) -> AssetQuery:
    needle = None
    q = _given(params, "q")
    if q is not None:
        needle = search_part(q.strip()) or None

    day = _given(params, "date")
    start = _given(params, "from")
    end = _given(params, "to")
    bounds_low = [parse_date(value, "조회 날짜") for value in (day, start) if value is not None]
    bounds_high = [parse_date(value, "조회 날짜") for value in (day, end) if value is not None]

    return AssetQuery(
        needle=needle,
        # date와 from·to를 함께 보내면 둘을 모두 만족하는 범위로 좁힌다.
        lower=max(bounds_low) if bounds_low else None,
        upper=min(bounds_high) if bounds_high else None,
        basis=parse_basis(params),
        instrument_key=_name_key(params, "instrument"),
        tag_key=_name_key(params, "tag"),
        kind=_choice(params, "kind", KINDS, "자료 유형"),
        side=_choice(params, "side", SIDES, "매수·매도 구분"),
        status=_choice(params, "status", STATUS_FILTERS, "확인 상태"),
        analysis=_choice(params, "analysis", ANALYSIS_FILTERS, "자동 인식 상태"),
        limit=_integer(params, "limit", DEFAULT_LIMIT, 1, MAX_LIMIT, "limit"),
        offset=min(_integer(params, "offset", 0, 0, None, "offset"), _SQLITE_MAX_OFFSET),
    )


def parse_month(params: Mapping[str, str]) -> tuple[str, str]:
    """month=YYYY-MM을 그 달의 첫날과 끝날 문자열 범위로 바꾼다."""
    value = params.get("month") or ""
    if _MONTH.fullmatch(value) and int(value[0:4]) >= 1 and 1 <= int(value[5:7]) <= 12:
        return f"{value}-01", f"{value}-31"
    raise invalid("month는 YYYY-MM 형식으로 보내 주세요.")
