"""경로, 환경 변수, 제한값. 이 모듈을 import해도 폴더를 만들지 않는다."""

from __future__ import annotations

import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
WEB_DIR = BASE_DIR / "web"
DEFAULT_DATA_DIR = BASE_DIR / "data"

ENV_DATA_DIR = "MOA_DATA_DIR"
ENV_SECURE_COOKIE = "MOA_SECURE_COOKIE"
ENV_ALLOWED_ORIGINS = "MOA_ALLOWED_ORIGINS"

SESSION_COOKIE = "moa_session"
SESSION_SECONDS = 14 * 24 * 60 * 60

LOGIN_FAILURE_LIMIT = 10
LOGIN_FAILURE_WINDOW = 10 * 60

MAX_FILES = 20
MAX_FILE_BYTES = 15 * 1024 * 1024
MAX_PIXELS = 40_000_000
THUMBNAIL_EDGE = 480

# JSON 본문과 multipart의 metadata 필드 상한. text 20000자가 전부 \uXXXX로 와도 들어간다.
MAX_JSON_BYTES = 1024 * 1024
MAX_UPLOAD_BYTES = MAX_FILES * MAX_FILE_BYTES + 4 * MAX_JSON_BYTES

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


def env_data_dir() -> Path | None:
    raw = os.environ.get(ENV_DATA_DIR, "").strip()
    if not raw:
        return None
    path = Path(raw).expanduser()
    return path if path.is_absolute() else BASE_DIR / path
