"""앱 버전과 커밋 해시(계약 "이슈 › 버전"). 서버를 시작할 때 한 번 읽는다.

커밋은 git 실행 파일을 부르지 않고 .git을 파일로 읽는다(NAS 컨테이너에는 git이 없다).
- .git이 폴더면 그 안, 파일(worktree: "gitdir: …")이면 그 경로가 git 폴더다.
- git 폴더의 commondir(worktree)이 브랜치 참조가 있는 공통 폴더를 가리킨다.
- HEAD가 "ref: refs/heads/…"면 git 폴더 → 공통 폴더의 refs 파일, 없으면 공통 폴더의 packed-refs에서 찾는다.
- HEAD가 해시 그대로(분리된 HEAD)면 그 해시.
무엇이든 못 찾거나 모양이 이상하면 None이고 오류를 내지 않는다.
"""

from __future__ import annotations

import os
import re
from pathlib import Path

from .config import BASE_DIR

ENV_COMMIT = "MOA_COMMIT"
SHORT = 7
_HASH = re.compile(r"[0-9a-f]{40}|[0-9a-f]{64}")
_ENV_HASH = re.compile(r"[0-9a-fA-F]{7,64}")
_REF = re.compile(r"refs/[A-Za-z0-9._/@+-]+")


def read_version(base: Path = BASE_DIR) -> str | None:
    try:
        line = (base / "VERSION").read_text(encoding="utf-8").strip().splitlines()
    except (OSError, UnicodeError):
        return None
    return line[0].strip()[:40] if line and line[0].strip() else None


def _read(path: Path) -> str | None:
    try:
        return path.read_text(encoding="utf-8").strip()
    except (OSError, UnicodeError):
        return None


def _git_dir(base: Path) -> Path | None:
    dot_git = base / ".git"
    if dot_git.is_dir():
        return dot_git
    content = _read(dot_git) if dot_git.is_file() else None
    if content is None or not content.startswith("gitdir:"):
        return None
    target = Path(content[len("gitdir:"):].strip())
    return target if target.is_absolute() else (base / target)


def _resolve_ref(git_dir: Path, common: Path, ref: str) -> str | None:
    if not _REF.fullmatch(ref) or ".." in ref:
        return None
    for folder in (git_dir, common):
        value = _read(folder / ref)
        if value is not None:
            return value
    packed = _read(common / "packed-refs")
    for line in (packed or "").splitlines():
        if line.startswith(("#", "^")):
            continue
        parts = line.split(" ", 1)
        if len(parts) == 2 and parts[1].strip() == ref:
            return parts[0]
    return None


def commit_from_git(base: Path = BASE_DIR) -> str | None:
    try:
        git_dir = _git_dir(base)
        if git_dir is None:
            return None
        common_text = _read(git_dir / "commondir")
        common = git_dir
        if common_text:
            common = Path(common_text)
            common = common if common.is_absolute() else (git_dir / common)
        head = _read(git_dir / "HEAD")
        if head is None:
            return None
        value = _resolve_ref(git_dir, common, head[4:].strip()) if head.startswith("ref:") else head
    except (OSError, ValueError):
        return None
    if value is None or not _HASH.fullmatch(value.strip().lower()):
        return None
    return value.strip().lower()[:SHORT]


def find_commit(base: Path = BASE_DIR) -> str | None:
    """MOA_COMMIT → .git → None."""
    configured = os.environ.get(ENV_COMMIT, "").strip()
    if configured and _ENV_HASH.fullmatch(configured):
        return configured.lower()[:SHORT]
    return commit_from_git(base)
