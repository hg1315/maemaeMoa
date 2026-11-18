"""앱 하나의 상태. 데이터 폴더와 DB는 첫 API 요청 때 만든다(import나 create_app만으로는 만들지 않는다)."""

from __future__ import annotations

import os
import shutil
import threading
from pathlib import Path

from . import config, ledger
from .auth import AuthService
from .database import Database
from .security import LoginLimiter
from .uploads import UploadService


class Runtime:
    def __init__(self, data_dir: str | os.PathLike[str] | None = None) -> None:
        self._explicit_dir = Path(data_dir).expanduser().absolute() if data_dir is not None else None
        # 환경 변수는 앱을 만들 때와 요청을 처리할 때 어느 쪽에 설정되어 있어도 인정한다.
        self._env_dir = config.env_data_dir() if data_dir is None else None
        self._secure_cookie = config.env_flag(config.ENV_SECURE_COOKIE)
        self._allowed_origins = config.env_allowed_origins()
        self._init_lock = threading.Lock()
        self.ready = False
        self.limiter = LoginLimiter(config.LOGIN_FAILURE_LIMIT, config.LOGIN_FAILURE_WINDOW)
        self.data_dir: Path
        self.database: Database
        self.auth: AuthService
        self.uploads: UploadService

    @property
    def secure_cookie(self) -> bool:
        return self._secure_cookie or config.env_flag(config.ENV_SECURE_COOKIE)

    @property
    def allowed_origins(self) -> frozenset[str]:
        return self._allowed_origins | config.env_allowed_origins()

    def ensure_ready(self) -> None:
        if self.ready:
            return
        with self._init_lock:
            if self.ready:
                return
            root = self._explicit_dir or self._env_dir or config.env_data_dir() or config.DEFAULT_DATA_DIR
            originals, thumbnails, staging = root / "originals", root / "thumbnails", root / "tmp"
            for folder in (root, originals, thumbnails):
                folder.mkdir(parents=True, exist_ok=True)
            # 중간에 꺼져서 남은 임시 배치는 어떤 사진에도 연결되지 않았으므로 비운다.
            shutil.rmtree(staging, ignore_errors=True)
            staging.mkdir(parents=True, exist_ok=True)

            database = Database(root / "moa.sqlite3")
            database.initialize()
            ledger.initialize(database)
            self.data_dir = root
            self.database = database
            self.auth = AuthService(database, self.limiter)
            self.uploads = UploadService(database, originals, thumbnails, staging)
            self.ready = True
