"""SQLite 스키마와 연결. 요청마다 연결을 열고 닫는다(열어 둔 핸들이 남지 않는다)."""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator
from contextlib import closing, contextmanager
from pathlib import Path

from . import migrations

SCHEMA = """
-- 3판: 관리자 여럿(계약 F13). 모두 같은 자료 공간을 같은 권한으로 관리한다. 첫 계정은 id 1(처음 설정),
-- 추가 관리자는 로컬 도구(tools/admin_user.py)로만 만든다. 2판까지는 id = 1 한 명이었다(migrations.py가 옮긴다).
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS assets (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    sha256 TEXT NOT NULL UNIQUE,
    filename TEXT NOT NULL,
    format TEXT NOT NULL,
    size INTEGER NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    uploaded_at TEXT NOT NULL,
    upload_date TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'other',
    side TEXT NOT NULL DEFAULT 'none',
    status TEXT NOT NULL DEFAULT 'needs_review',
    note TEXT NOT NULL DEFAULT '',
    text TEXT NOT NULL DEFAULT '',
    search TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS assets_by_upload_date ON assets (upload_date);

CREATE TABLE IF NOT EXISTS asset_dates (
    asset_seq INTEGER NOT NULL REFERENCES assets(seq) ON DELETE CASCADE,
    date TEXT NOT NULL,
    PRIMARY KEY (asset_seq, date)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS asset_dates_by_date ON asset_dates (date, asset_seq);

-- 명시한 빈 배열과 메타데이터 기본값을 재인식에서 보호한다. 기존 사진에는 추가하지 않는다.
CREATE TABLE IF NOT EXISTS asset_date_protection (
    asset_seq INTEGER PRIMARY KEY REFERENCES assets(seq) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS instruments (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS asset_instruments (
    asset_seq INTEGER NOT NULL REFERENCES assets(seq) ON DELETE CASCADE,
    instrument_id INTEGER NOT NULL REFERENCES instruments(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    PRIMARY KEY (asset_seq, instrument_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS asset_instruments_by_instrument ON asset_instruments (instrument_id, asset_seq);

CREATE TABLE IF NOT EXISTS tags (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS asset_tags (
    asset_seq INTEGER NOT NULL REFERENCES assets(seq) ON DELETE CASCADE,
    tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    PRIMARY KEY (asset_seq, tag_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS asset_tags_by_tag ON asset_tags (tag_id, asset_seq);

-- 2판: 사진마다 자동 인식 상태 한 행. job은 인식을 다시 요청할 때마다 늘어,
-- 오래된 작업의 결과가 새 요청을 덮어쓰지 못하게 한다. queued_seq는 처리 순서.
CREATE TABLE IF NOT EXISTS asset_analysis (
    asset_seq INTEGER PRIMARY KEY REFERENCES assets(seq) ON DELETE CASCADE,
    state TEXT NOT NULL,
    job INTEGER NOT NULL DEFAULT 0,
    queued_seq INTEGER NOT NULL DEFAULT 0,
    engine TEXT,
    analyzed_at TEXT,
    error TEXT,
    applied TEXT NOT NULL DEFAULT '[]',
    suggested TEXT
);
CREATE INDEX IF NOT EXISTS asset_analysis_by_state ON asset_analysis (state, queued_seq);

-- 자동 인식이 만든 거래와 그 거래를 읽은 행(row_key: 날짜|구분|순번). 다시 인식할 때 같은 행을 또 만들지 않는다.
-- 거래 표(trades)는 원장(app/ledger.py)이 만든다. 거래가 지워져도 여기 남은 행은 다음 인식 때 정리된다.
CREATE TABLE IF NOT EXISTS analysis_trades (
    asset_seq INTEGER NOT NULL REFERENCES assets(seq) ON DELETE CASCADE,
    row_key TEXT NOT NULL,
    trade_id TEXT NOT NULL,
    PRIMARY KEY (asset_seq, row_key)
) WITHOUT ROWID;

-- 이슈(버그 제보·요청). AUTOINCREMENT라 지운 번호를 다시 쓰지 않는다.
-- 캡처를 지우면 asset_id만 비운다(ON DELETE SET NULL). tools/issues.py도 이 표를 직접 읽고 고친다.
CREATE TABLE IF NOT EXISTS issues (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK (kind IN ('bug', 'request')),
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'question', 'done', 'wontfix')),
    resolution TEXT NOT NULL DEFAULT '',
    fixed_in TEXT,
    context TEXT NOT NULL DEFAULT '{}',
    app_version TEXT,
    app_commit TEXT,
    asset_id TEXT REFERENCES assets(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    closed_at TEXT
);
CREATE INDEX IF NOT EXISTS issues_by_status ON issues (status, id);
CREATE INDEX IF NOT EXISTS issues_by_asset ON issues (asset_id);
CREATE TABLE IF NOT EXISTS issue_attachments (
    id TEXT PRIMARY KEY,
    issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
    format TEXT NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    size INTEGER NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS issue_attachments_by_issue ON issue_attachments (issue_id, created_at);

-- 기기 연결(안드로이드 앱). 토큰은 해시만 저장한다. 기기는 연결한 관리자의 것이고(user_id),
-- 그 관리자가 비밀번호를 바꾸면 그 관리자의 기기만 지운다. user_id 색인은 migrations.py가 만든다(2판 표에는 열이 없다).
CREATE TABLE IF NOT EXISTS devices (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    last_used_at TEXT
);
-- 올린 곳 기록. device는 올릴 때의 기기 이름(기기를 지워도 남는다), device_id는 그 기기가 올린 사진을 가리는 데 쓴다.
CREATE TABLE IF NOT EXISTS asset_origins (
    asset_seq INTEGER PRIMARY KEY REFERENCES assets(seq) ON DELETE CASCADE,
    device_id TEXT REFERENCES devices(id) ON DELETE SET NULL,
    device TEXT,
    app TEXT,
    captured_at TEXT,
    path TEXT
);
CREATE INDEX IF NOT EXISTS asset_origins_by_device ON asset_origins (device_id);

-- 4판(계약 F16): 이 데이터 공간의 임의 UUID(key = 'space_uuid'). 이름·주소와 무관하고 한 번 만들면 바꾸지 않는다.
-- 백업 zip의 DB에 함께 들어가므로 복원해도 같은 값이다. migrations.py가 만든다.
CREATE TABLE IF NOT EXISTS moa_instance (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
) WITHOUT ROWID;

-- 제보 ↔ GitHub 이슈 대응(계약 F16). 대응 키는 이 DB의 space_uuid + issue_id + repository.
-- 행이 없으면 unpublished. 토큰·인증 헤더·원래 제보 제목/본문/처리 메모·context·첨부는 넣지 않는다.
-- title·summary는 사용자가 확인하고 등록을 누른 공개 입력, url은 저장소와 번호로 만든 주소다.
-- attempt는 진행 중인 전송 한 건의 권한 표(sending일 때만 값이 있다).
CREATE TABLE IF NOT EXISTS github_links (
    issue_id INTEGER PRIMARY KEY REFERENCES issues(id) ON DELETE CASCADE,
    repository TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('sending', 'published', 'failed', 'unknown')),
    attempt TEXT,
    number INTEGER,
    url TEXT,
    remote_state TEXT,
    remote_state_reason TEXT,
    title TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    synced_kind TEXT,
    synced_status TEXT,
    synced_at TEXT,
    error_code TEXT,
    updated_at TEXT NOT NULL
);

-- 6판(계약 F39): 시장 일지. 날짜마다 한 건. 지수(종가·전일 대비·등락률), 투자자별 순매수(억원),
-- 오늘·누적 수익(원, 평가 기준 직접 입력)과 메모. 실현손익 합계에는 쓰지 않는다.
CREATE TABLE IF NOT EXISTS market_journal (
    date TEXT PRIMARY KEY,
    kospi_close REAL,
    kospi_change REAL,
    kospi_change_pct REAL,
    kospi_individual INTEGER,
    kospi_foreign INTEGER,
    kospi_institution INTEGER,
    kosdaq_close REAL,
    kosdaq_change REAL,
    kosdaq_change_pct REAL,
    kosdaq_individual INTEGER,
    kosdaq_foreign INTEGER,
    kosdaq_institution INTEGER,
    today_profit INTEGER,
    total_profit INTEGER,
    memo TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
-- 일지에 붙인 캡처(기존 사진). 일지나 사진을 지우면 이 행만 함께 지워진다.
CREATE TABLE IF NOT EXISTS market_journal_assets (
    date TEXT NOT NULL REFERENCES market_journal(date) ON DELETE CASCADE,
    asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    PRIMARY KEY (date, asset_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS market_journal_assets_by_asset ON market_journal_assets (asset_id);

-- 7판(계약 0.23.0, 앱 제보 44): 월별 투자수익. 달마다 한 건(YYYY-MM). 캡처를 지우면 asset_id만 비운다.
CREATE TABLE IF NOT EXISTS monthly_profit (
    month TEXT PRIMARY KEY,
    amount INTEGER NOT NULL,
    memo TEXT,
    asset_id TEXT REFERENCES assets(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS monthly_profit_by_asset ON monthly_profit (asset_id);

-- 8판(계약 0.24.0, 앱 제보 58): 종목별 보유 기준점. 종목 열쇠·날짜마다 하나. 거래는 바꾸지 않는다.
-- 9판(계약 0.24.5, 앱 제보 66): 직접 입력한 정수 원가(cost). 기존 평균 단가 입력은 NULL.
CREATE TABLE IF NOT EXISTS holding_baselines (
    instrument_key TEXT NOT NULL,
    instrument TEXT NOT NULL,
    date TEXT NOT NULL,
    quantity INTEGER NOT NULL,
    avg_price REAL NOT NULL,
    cost INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (instrument_key, date)
) WITHOUT ROWID;

-- 날짜·거래와 연결하지 않는 매매 원칙·전략 노트(10판).
CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
    body TEXT NOT NULL DEFAULT '' CHECK (length(body) <= 20000),
    color TEXT NOT NULL DEFAULT 'default' CHECK (color IN ('default', 'red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink')),
    pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS notes_by_updated ON notes (pinned DESC, updated_at DESC, id DESC);
"""

SCHEMA_VERSION = 10
DATABASE_NAME = "moa.sqlite3"


MigrationError = migrations.MigrationError


def _statements(script: str) -> list[str]:
    """스키마를 문장으로 나눈다. executescript는 열린 트랜잭션을 먼저 커밋하므로 쓰지 않는다."""
    statements, buffer = [], ""
    for line in script.splitlines(keepends=True):
        buffer += line
        if sqlite3.complete_statement(buffer):
            statements.append(buffer.strip())
            buffer = ""
    leftover = [part for part in buffer.splitlines() if part.strip() and not part.strip().startswith("--")]
    if leftover:
        raise ValueError("스키마 끝에 끝나지 않은 문장이 있습니다.")
    return statements


_SCHEMA_STATEMENTS = _statements(SCHEMA)


def prepare(connection: sqlite3.Connection) -> bool:
    """열려 있는 쓰기 트랜잭션 안에서 스키마를 만들고 판을 올린다. 판을 올렸으면 True.

    호출하는 쪽이 외래키를 끄고(PRAGMA foreign_keys = OFF, 트랜잭션 밖에서) BEGIN IMMEDIATE를 연 뒤 부르고,
    성공하면 COMMIT, 실패하면 ROLLBACK한다. 표를 다시 만드는 판 올리기(3판의 users·devices)가 연결된 세션·기기
    행을 지우지 않게 외래키를 끄고, 끝에 외래키 무결성을 검사해 어긋나면 MigrationError로 되돌리게 한다.
    서버 시작(Database.initialize)과 로컬 관리자 도구(tools/admin_user.py)가 같은 함수를 쓴다."""
    for statement in _SCHEMA_STATEMENTS:
        connection.execute(statement)
    version = connection.execute("PRAGMA user_version").fetchone()[0]
    if version >= SCHEMA_VERSION:
        return False
    migrations.upgrade(connection, version)
    problems = connection.execute("PRAGMA foreign_key_check").fetchall()
    if problems:
        raise MigrationError(f"판 올리기 뒤 맞지 않는 외래키가 {len(problems)}개 있습니다.")
    connection.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
    return True


class Database:
    def __init__(self, path: Path) -> None:
        self.path = path

    def _open(self) -> sqlite3.Connection:
        # isolation_level=None: 트랜잭션 경계를 BEGIN/COMMIT으로 직접 정한다.
        connection = sqlite3.connect(self.path, timeout=15, isolation_level=None)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        return connection

    def initialize(self) -> None:
        """스키마를 만들고 판을 올린다. 한 트랜잭션이라 중간에 실패하면 원래 DB 그대로다.
        같은 폴더를 다른 앱이 먼저 올렸을 수 있으므로 판은 쓰기 잠금 안에서 확인한다(prepare)."""
        with closing(self._open()) as connection:
            # 외래키 설정은 트랜잭션 밖에서만 바뀐다. 이 연결은 초기화에만 쓰고 닫는다.
            connection.execute("PRAGMA foreign_keys = OFF")
            connection.execute("BEGIN IMMEDIATE")
            try:
                prepare(connection)
                connection.execute("COMMIT")
            except BaseException:
                if connection.in_transaction:
                    connection.execute("ROLLBACK")
                raise

    @contextmanager
    def read(self) -> Iterator[sqlite3.Connection]:
        """여러 SELECT가 같은 시점의 데이터를 보도록 읽기 트랜잭션으로 묶는다."""
        with closing(self._open()) as connection:
            connection.execute("BEGIN")
            try:
                yield connection
            finally:
                if connection.in_transaction:
                    connection.execute("ROLLBACK")

    @contextmanager
    def write(self) -> Iterator[sqlite3.Connection]:
        with closing(self._open()) as connection:
            connection.execute("BEGIN IMMEDIATE")
            try:
                yield connection
                connection.execute("COMMIT")
            except BaseException:
                if connection.in_transaction:
                    connection.execute("ROLLBACK")
                raise
