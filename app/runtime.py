"""앱 하나의 상태. 데이터 폴더와 DB는 첫 API 요청 때 만든다(import나 create_app만으로는 만들지 않는다)."""

from __future__ import annotations

import os
import shutil
import threading
from pathlib import Path

from . import config, ledger, ocr, server_move, version
from .analysis import Analyzer, Recognizer
from .app_update import AndroidReleases
from .auth import AuthService
from .database import DATABASE_NAME, Database
from .devices import DeviceStore
from .github import DEFAULT_WRITE_INTERVAL, Clock, Credentials, GitHubService, Transport
from .issues import IssueStore
from .ocr import EngineStatus
from .security import LoginLimiter
from .setup_code import SetupCode
from .uploads import UploadService

INJECTED_ENGINE = "사용자 지정 인식기"


class Runtime:
    def __init__(
        self,
        data_dir: str | os.PathLike[str] | None = None,
        recognizer: Recognizer | None = None,
        sync_analysis: bool = False,
        github_transport: Transport | None = None,
        github_credentials: Credentials | None = None,
        github_write_interval: float = DEFAULT_WRITE_INTERVAL,
        github_clock: Clock | None = None,
    ) -> None:
        self._explicit_dir = Path(data_dir).expanduser().absolute() if data_dir is not None else None
        # 환경 변수는 앱을 만들 때와 요청을 처리할 때 어느 쪽에 설정되어 있어도 인정한다.
        self._env_dir = config.env_data_dir() if data_dir is None else None
        self._secure_cookie = config.env_flag(config.ENV_SECURE_COOKIE)
        self._allowed_origins = config.env_allowed_origins()
        self._allowed_hosts = config.env_allowed_hosts()
        self._ocr_mode = config.env_text(config.ENV_OCR)
        self._recognizer = recognizer
        self._sync_analysis = sync_analysis
        self._init_lock = threading.Lock()
        self.ready = False
        self.limiter = LoginLimiter(
            config.LOGIN_FAILURE_LIMIT, config.LOGIN_FAILURE_WINDOW, config.LOGIN_GLOBAL_FAILURE_LIMIT
        )
        # 첫 계정 설정 코드(계정이 없을 때만 쓰인다). 프로세스마다 새로 만든다.
        self.setup_code = SetupCode()
        # 앱 버전과 커밋은 서버를 시작할 때 한 번 읽는다(파일만 읽고 아무것도 만들지 않는다).
        self.app_version = version.read_version()
        self.app_commit = version.find_commit()
        # GitHub 연동 설정(MOA_GITHUB_*)은 앱을 만들 때 한 번 읽는다. DB는 ensure_ready에서 넘긴다(계약 F16).
        # 앱 키 파일이 데이터 폴더 안이면 거절하도록(F17) 데이터 폴더 경로를 넘긴다. DB를 열거나 폴더를 만들지 않는다.
        self.github = GitHubService(
            github_transport, github_credentials, github_write_interval, clock=github_clock, data_dir=self._root
        )
        # 앱 업데이트 알림(계약 F18): MOA_APK_DIR는 앱을 만들 때 한 번 읽는다. latest.json은 요청 때마다 읽는다.
        self.android = AndroidReleases(config.env_text(config.ENV_APK_DIR))
        # 서버 옮기기(계약 F37): MOA_MOVE_TO는 시작 때 한 번 읽는다. 잘못된 값이면 None(꺼짐)이다.
        self.move_to: str | None = server_move.read_move_to()
        self.data_dir: Path
        self.database: Database
        self.auth: AuthService
        self.uploads: UploadService
        self.analyzer: Analyzer
        self.issues: IssueStore
        self.devices: DeviceStore

    @property
    def secure_cookie(self) -> bool:
        return self._secure_cookie or config.env_flag(config.ENV_SECURE_COOKIE)

    @property
    def allowed_origins(self) -> frozenset[str]:
        return self._allowed_origins | config.env_allowed_origins()

    @property
    def allowed_hosts(self) -> frozenset[str]:
        return self._allowed_hosts | config.env_allowed_hosts()

    def _root(self) -> Path:
        return self._explicit_dir or self._env_dir or config.env_data_dir() or config.DEFAULT_DATA_DIR

    def has_database(self) -> bool:
        """폴더를 만들지 않고, 이어서 처리할 데이터가 이미 있는지만 본다."""
        return (self._root() / DATABASE_NAME).is_file()

    def _engine(self) -> tuple[Recognizer | None, EngineStatus]:
        if self._recognizer is not None:
            # 주입한 인식기는 MOA_OCR보다 앞선다(테스트가 전역으로 off를 두고 인식 테스트만 주입한다).
            return self._recognizer, EngineStatus(True, INJECTED_ENGINE, None)
        if config.ocr_switched_off(self._ocr_mode or config.env_text(config.ENV_OCR)):
            return None, EngineStatus(False, None, "자동 인식이 꺼져 있습니다(MOA_OCR=off).")
        return ocr.probe()

    def ensure_ready(self) -> None:
        if self.ready:
            return
        with self._init_lock:
            if self.ready:
                return
            root = self._root()
            originals, thumbnails, staging = root / "originals", root / "thumbnails", root / "tmp"
            for folder in (root, originals, thumbnails):
                folder.mkdir(parents=True, exist_ok=True)
            # 중간에 꺼져서 남은 임시 배치는 어떤 사진에도 연결되지 않았으므로 비운다.
            shutil.rmtree(staging, ignore_errors=True)
            staging.mkdir(parents=True, exist_ok=True)

            database = Database(root / DATABASE_NAME)
            database.initialize()
            ledger.initialize(database)
            recognizer, status = self._engine()
            uploads = UploadService(database, originals, thumbnails, staging)
            analyzer = Analyzer(database, uploads.original_path, recognizer, status, sync=self._sync_analysis)
            uploads.set_analysis_state(analyzer.initial_state)
            self.data_dir = root
            self.database = database
            self.auth = AuthService(database, self.limiter, self.setup_code)
            self.uploads = uploads
            self.analyzer = analyzer
            self.issues = IssueStore(database, root, self.app_version, self.app_commit)
            self.devices = DeviceStore(database)
            self.github.bind(database)
            # 지난 실행에서 끝나지 않은 GitHub 전송(sending)은 결과를 모르므로 unknown으로 둔다.
            self.github.recover()
            # 재시작 전에 대기 중이던 사진을 다시 처리한다(동기 모드면 여기서 끝낸다).
            analyzer.recover()
            if not self.auth.has_owner():
                self.setup_code.announce()
            self.ready = True

    def resume(self) -> None:
        """lifespan 시작. 이어서 처리할 데이터가 있을 때만 준비한다(빈 폴더를 만들지 않는다)."""
        if self.ready:
            self.analyzer.start()
        elif self.has_database():
            self.ensure_ready()
        else:
            # 데이터가 없으면 계정도 없다. 폴더를 만들지 않고 설정 코드만 찍어 둔다.
            self.setup_code.announce()

    def shutdown(self) -> None:
        if self.ready:
            self.analyzer.stop()
