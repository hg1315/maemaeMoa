"""경로, 환경 변수, 제한값. 이 모듈을 import해도 폴더를 만들지 않는다."""

from __future__ import annotations

import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
WEB_DIR = BASE_DIR / "web"
DEFAULT_DATA_DIR = BASE_DIR / "data"

NAMES_FILE = Path(__file__).resolve().parent / "data" / "krx_names.tsv"
REPO_TESSDATA_DIR = BASE_DIR / ".tools" / "tessdata"

ENV_DATA_DIR = "MOA_DATA_DIR"
ENV_SECURE_COOKIE = "MOA_SECURE_COOKIE"
ENV_ALLOWED_ORIGINS = "MOA_ALLOWED_ORIGINS"
ENV_ALLOWED_HOSTS = "MOA_ALLOWED_HOSTS"
ENV_OCR = "MOA_OCR"
ENV_TESSERACT_CMD = "MOA_TESSERACT_CMD"
ENV_TESSDATA_DIR = "MOA_TESSDATA_DIR"
ENV_OCR_LANG = "MOA_OCR_LANG"
# GitHub Issues 연동(계약 F16). 앱을 만들 때 한 번 읽는다. 토큰 값은 로그·응답·DB에 쓰지 않는다.
ENV_GITHUB_ENABLED = "MOA_GITHUB_ENABLED"
ENV_GITHUB_REPOSITORY = "MOA_GITHUB_REPOSITORY"
ENV_GITHUB_TOKEN = "MOA_GITHUB_TOKEN"
ENV_GITHUB_USE_GIT_CREDENTIALS = "MOA_GITHUB_USE_GIT_CREDENTIALS"
# GitHub App 설치 토큰(계약 F17). Client ID는 비밀이 아니다. 키는 파일 경로로만 받는다(내용을 환경 변수로 받지 않는다).
# 키 파일 경로도 비밀 대상이라 로그·응답·DB에 쓰지 않는다.
ENV_GITHUB_APP_CLIENT_ID = "MOA_GITHUB_APP_CLIENT_ID"
ENV_GITHUB_APP_PRIVATE_KEY_FILE = "MOA_GITHUB_APP_PRIVATE_KEY_FILE"
# 앱 업데이트 알림(계약 F18). latest.json과 APK가 있는 Git 밖 폴더의 절대 경로. 없으면 기능이 꺼진다. 앱을 만들 때 한 번 읽는다.
ENV_APK_DIR = "MOA_APK_DIR"

DEFAULT_OCR_LANG = "kor+eng"
OCR_MAX_EDGE = 2600
OCR_TIMEOUT_SECONDS = 60
# 체결 화면에서 거래 행을 다 읽지 못했을 때 한 장을 읽는 횟수 상한(계약 F28). 1이면 한 번만 읽는다.
ENV_OCR_PASSES = "MOA_OCR_PASSES"
DEFAULT_OCR_PASSES = 4
MAX_TEXT_LENGTH = 20000

SESSION_COOKIE = "moa_session"
SESSION_SECONDS = 14 * 24 * 60 * 60

LOGIN_FAILURE_LIMIT = 10
LOGIN_FAILURE_WINDOW = 10 * 60
# 서버 전체 실패 한도(같은 창). 주소를 바꿔 가며 치는 것을 늦춘다(계약, docs/security.md P6).
LOGIN_GLOBAL_FAILURE_LIMIT = 100

MAX_FILES = 20
MAX_FILE_BYTES = 15 * 1024 * 1024
MAX_PIXELS = 40_000_000
THUMBNAIL_EDGE = 480

# JSON 본문과 multipart의 metadata 필드 상한. text 20000자가 전부 \uXXXX로 와도 들어간다.
MAX_JSON_BYTES = 1024 * 1024
MAX_UPLOAD_BYTES = MAX_FILES * MAX_FILE_BYTES + 4 * MAX_JSON_BYTES

# 이슈 첨부: 이슈당 3장, 장당 5MB. 요청 본문 한도는 파일 하나 + multipart 머리 여유.
MAX_ISSUE_ATTACHMENTS = 3
MAX_ISSUE_ATTACHMENT_BYTES = 5 * 1024 * 1024
MAX_ISSUE_UPLOAD_BYTES = MAX_ISSUE_ATTACHMENT_BYTES + MAX_JSON_BYTES

DEFAULT_LIMIT = 60
MAX_LIMIT = 200

IMAGE_CACHE_CONTROL = "private, max-age=604800, immutable"


def env_flag(name: str) -> bool:
    return os.environ.get(name, "").strip().lower() in {"1", "true", "yes", "on"}


def normalize_origin(origin: str) -> str:
    return origin.strip().rstrip("/").lower()


def env_allowed_origins() -> frozenset[str]:
    raw = os.environ.get(ENV_ALLOWED_ORIGINS, "")
    return frozenset(filter(None, (normalize_origin(part) for part in raw.split(","))))


def normalize_host(host: str) -> str:
    return host.strip().rstrip(".").lower()


def env_allowed_hosts() -> frozenset[str]:
    """MOA_ALLOWED_HOSTS: 쉼표로 구분한 host[:port]. 비었으면 Host를 검사하지 않는다."""
    raw = os.environ.get(ENV_ALLOWED_HOSTS, "")
    return frozenset(filter(None, (normalize_host(part) for part in raw.split(","))))


def env_text(name: str) -> str | None:
    value = os.environ.get(name, "").strip()
    return value or None


def ocr_switched_off(value: str | None) -> bool:
    """MOA_OCR 값. off·0·false·no만 끈다. 비었거나 그 밖의 값은 auto다."""
    return (value or "").strip().lower() in {"off", "0", "false", "no"}


def env_ocr_passes() -> int:
    """MOA_OCR_PASSES. 1 이상의 정수만 받고, 비었거나 잘못된 값이면 기본값(4)."""
    raw = os.environ.get(ENV_OCR_PASSES, "").strip()
    try:
        value = int(raw)
    except ValueError:
        return DEFAULT_OCR_PASSES
    return value if value >= 1 else DEFAULT_OCR_PASSES


def env_data_dir() -> Path | None:
    raw = os.environ.get(ENV_DATA_DIR, "").strip()
    if not raw:
        return None
    path = Path(raw).expanduser()
    return path if path.is_absolute() else BASE_DIR / path
