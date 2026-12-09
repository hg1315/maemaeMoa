"""자동 인식 작업자.

- 앱마다 작업자 스레드는 많아야 하나이고 한 장씩 처리한다. 할 일이 없으면 스레드는 스스로 끝난다
  (앱을 여러 개 만드는 테스트에서도 스레드가 쌓이지 않는다). 새 일이 들어오면 다시 띄운다.
- 상태는 DB(asset_analysis)에 있다. 재시작하면 pending·running이던 사진을 다시 처리한다.
- 인식은 트랜잭션 밖에서 하고, 반영은 쓰기 트랜잭션 안에서 그 시점의 값을 다시 읽어 한다.
  그사이 사진이 지워졌거나 다시 인식을 요청했으면(job이 바뀜) 결과를 버린다.
- 실패해도 원본과 메타데이터는 건드리지 않는다.
"""

from __future__ import annotations

import json
import logging
import threading
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

from . import auto_trades, library, trade_rows
from .config import OCR_TIMEOUT_SECONDS, env_ocr_passes
from .database import Database
from .ocr import EngineStatus, RecognitionError
from .suggest import NameDictionary, clean_text, default_dictionary, suggest

logger = logging.getLogger("moa")

Recognizer = Callable[[Path], str]

_UNSET: dict[str, Any] = {"dates": [], "instruments": [], "kind": "other", "side": "none", "text": ""}
_GENERIC_FAILURE = "글자 인식 중 오류가 났습니다."


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def decide(current: dict[str, Any], previous: Iterable[str], suggested: dict[str, Any]) -> tuple[dict[str, Any], list[str]]:
    """반영할 변경과 새 applied.

    사용자가 정하지 않은 필드(빈 배열, other, none, 빈 문자열)와 이전에 자동으로 채운 필드만 바꾼다.
    이전에 자동으로 채운 필드는 새 결과로 교체한다(새 결과가 비었으면 기본값으로 되돌린다)."""
    previous = set(previous)
    changes: dict[str, Any] = {}
    applied: list[str] = []
    for field in library.AUTO_FIELDS:
        if field not in previous and current[field] != _UNSET[field]:
            continue  # 사용자가 정한 값
        value = suggested[field]
        if value == _UNSET[field]:
            if field in previous:
                changes[field] = _UNSET[field]
            continue
        changes[field] = value
        applied.append(field)
    return changes, applied


@dataclass(frozen=True)
class _Job:
    seq: int
    job: int
    asset_id: str
    path: Path
    upload_date: date


@dataclass(frozen=True)
class _Plan:
    suggested: dict[str, Any]
    changes: dict[str, Any]
    applied: list[str]
    is_trade: bool
    dictionary: NameDictionary
    db_names: list[str]


def read_rows(
    texts: list[str],
    upload_date: date,
    *,
    screen_instruments: list[str],
    dictionary: NameDictionary,
    db_names: list[str],
) -> trade_rows.ReadRows:
    """여러 번 읽은 글자에서 거래 행을 읽어 합친다(계약 F28). 종목 등 화면 단위 값은 첫 번째 읽기의 것을 받는다.
    숫자 칸의 흔한 오인식 고치기는 추가 읽기에만 쓴다(첫 번째 읽기만 하면 예전과 같다).
    열 순서도 첫 번째 읽기가 정한다: 첫 번째 읽기에서 머리글을 봤으면 추가 읽기는 머리글 없는 기본 순서를 쓰지 않는다."""

    def one(text: str, extra: bool, allow_headerless: bool) -> trade_rows.ReadRows:
        return trade_rows.read_trades(
            clean_text(text),
            upload_date,
            screen_instruments=screen_instruments,
            dictionary=dictionary,
            db_names=db_names,
            fix_digits=extra,
            allow_headerless=allow_headerless,
        )

    first = one(texts[0], False, True)
    reads = [first] + [one(text, True, not first.header_seen) for text in texts[1:]]
    return trade_rows.merge_reads(reads)


def read_more(
    recognizer: Any,
    path: Path,
    texts: list[str],
    rows_of: Callable[[list[str]], trade_rows.ReadRows],
    max_passes: int,
) -> list[str]:
    """건너뛴 거래 행이 있으면 인식기의 추가 읽기(extra_reads)를 정해진 순서대로 더 한다(계약 F28).

    모든 행을 만들었거나 읽기 횟수가 max_passes에 이르면 멈춘다. 추가 읽기가 실패하면 그때까지 읽은 것만 쓴다."""
    texts = list(texts)
    extra = getattr(recognizer, "extra_reads", None)
    if extra is None or len(texts) >= max_passes or rows_of(texts).skipped == 0:
        return texts
    reads = None
    try:
        reads = iter(extra(path))
        for text in reads:
            if not isinstance(text, str):
                break
            texts.append(text)
            if len(texts) >= max_passes or rows_of(texts).skipped == 0:
                break
    except Exception as exc:
        # 예외 내용에는 경로가 들어 있을 수 있어 종류만 남긴다.
        logger.warning("추가 읽기를 멈췄습니다(%s).", type(exc).__name__)
    finally:
        close = getattr(reads, "close", None)
        if close is not None:
            close()
    return texts


# 0.23.1: 이 꼬리표(공백 없이 비교)가 붙은 캡처는 캡처용 읽기를 더 한다.
CAPTURE_TAGS = frozenset({"시장일지", "월별투자수익"})


def read_captures(recognizer: Any, path: Path, max_reads: int) -> list[str]:
    """인식기의 캡처용 읽기(capture_reads)를 많아야 max_reads번 한다. 실패하면 그때까지 읽은 것만 쓴다."""
    texts: list[str] = []
    capture = getattr(recognizer, "capture_reads", None)
    if capture is None or max_reads < 1:
        return texts
    reads = None
    try:
        reads = iter(capture(path))
        for text in reads:
            if not isinstance(text, str):
                break
            texts.append(text)
            if len(texts) >= max_reads:
                break
    except Exception as exc:
        logger.warning("캡처용 읽기를 멈췄습니다(%s).", type(exc).__name__)
    finally:
        close = getattr(reads, "close", None)
        if close is not None:
            close()
    return texts


class Analyzer:
    def __init__(
        self,
        database: Database,
        original_path: Callable[[str, str], Path],
        recognizer: Recognizer | None,
        status: EngineStatus,
        *,
        sync: bool = False,
        dictionary: NameDictionary | None = None,
        passes: int | None = None,
    ) -> None:
        self._database = database
        self._original_path = original_path
        self._recognizer = recognizer
        self._status = status
        self._sync = sync
        self._dictionary = dictionary
        self._passes = passes if passes is not None else env_ocr_passes()
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self._wanted = False
        self._stopping = False

    # ── 상태 ────────────────────────────────────────────────────────

    @property
    def enabled(self) -> bool:
        return self._recognizer is not None

    @property
    def reason(self) -> str | None:
        return self._status.reason

    def initial_state(self) -> str:
        return "pending" if self.enabled else "skipped"

    def status(self) -> dict[str, Any]:
        with self._database.read() as connection:
            row = connection.execute(
                "SELECT COUNT(CASE WHEN x.state IN ('pending', 'running') THEN 1 END) AS pending, "
                "COUNT(CASE WHEN x.state IN ('skipped', 'failed') OR x.asset_seq IS NULL THEN 1 END) AS unrecognized "
                "FROM assets a LEFT JOIN asset_analysis x ON x.asset_seq = a.seq"
            ).fetchone()
        return {
            "enabled": self.enabled,
            "engine": self._status.label if self.enabled else None,
            "pending": int(row["pending"]),
            "reason": None if self.enabled else self._status.reason,
            # 인식하지 못한(건너뜀·실패) 사진 수. 화면이 "한 번에 인식"을 권할 때 쓴다.
            "unrecognized": int(row["unrecognized"]),
        }

    # ── 일 넣기 ─────────────────────────────────────────────────────

    def recover(self) -> None:
        """시작할 때: 중간에 끊긴 작업을 대기열로 돌리고, 인식을 쓸 수 없으면 대기열을 건너뜀으로 바꾼다."""
        with self._database.write() as connection:
            connection.execute("UPDATE asset_analysis SET state = 'pending' WHERE state = 'running'")
            if not self.enabled:
                connection.execute("UPDATE asset_analysis SET state = 'skipped' WHERE state = 'pending'")
        self.start()

    def start(self) -> None:
        with self._lock:
            self._stopping = False
        if self._sync:
            self.drain()
        else:
            self.kick()

    def after_upload(self, asset_ids: Iterable[str]) -> None:
        if not self.enabled:
            return
        if self._sync:
            for asset_id in asset_ids:
                self._process(self._claim(asset_id))
        else:
            self.kick()

    def request(self, asset_id: str) -> bool:
        """다시 인식. 사진이 없으면 False. 인식 중이던 작업의 결과는 버려진다(job이 바뀐다)."""
        with self._database.write() as connection:
            row = connection.execute("SELECT seq FROM assets WHERE id = ?", (asset_id,)).fetchone()
            if row is None:
                return False
            connection.execute(
                "INSERT INTO asset_analysis (asset_seq, state) VALUES (?, 'pending') "
                "ON CONFLICT(asset_seq) DO NOTHING",
                (row["seq"],),
            )
            connection.execute(
                "UPDATE asset_analysis SET state = 'pending', job = job + 1, error = NULL, "
                "queued_seq = (SELECT COALESCE(MAX(queued_seq), 0) + 1 FROM asset_analysis) WHERE asset_seq = ?",
                (row["seq"],),
            )
        if self._sync:
            self._process(self._claim(asset_id))
        else:
            self.kick()
        return True

    def run(self, target: str) -> int:
        """여러 장을 한 번에 다시 인식하도록 대기열에 넣는다(POST /api/analysis/run). 넣은 사진 수.

        unrecognized: 건너뜀·실패 사진, all: 모든 사진. 이미 pending·running인 사진은 다시 넣지 않는다.
        사진이 수천 장이어도 UPDATE 한 번으로 끝내고 작업자를 깨우기만 한다(동기 모드면 여기서 처리를 끝낸다).
        다시 인식의 규칙(사용자가 정한 값·손댄 거래 유지)은 한 장씩 재인식할 때와 같다(_finish)."""
        states = ("skipped", "failed") if target == "unrecognized" else ("skipped", "failed", "done")
        marks = ", ".join("?" * len(states))
        with self._database.write() as connection:
            base = connection.execute("SELECT COALESCE(MAX(queued_seq), 0) FROM asset_analysis").fetchone()[0]
            # 인식 상태 행이 없는 사진(있으면 안 되지만)은 건너뜀으로 보이므로 함께 넣는다.
            missing = connection.execute(
                "INSERT INTO asset_analysis (asset_seq, state, queued_seq) "
                "SELECT seq, 'pending', ? + seq FROM assets WHERE seq NOT IN (SELECT asset_seq FROM asset_analysis)",
                (base,),
            ).rowcount
            queued = connection.execute(
                f"UPDATE asset_analysis SET state = 'pending', job = job + 1, error = NULL, queued_seq = ? + asset_seq "
                f"WHERE state IN ({marks})",
                (base, *states),
            ).rowcount
        if self._sync:
            self.drain()
        else:
            self.kick()
        return int(missing + queued)

    # ── 작업자 스레드 ───────────────────────────────────────────────

    def kick(self) -> None:
        if not self.enabled or self._sync:
            return
        with self._lock:
            if self._stopping:
                return
            self._wanted = True
            if self._thread is None or not self._thread.is_alive():
                self._thread = threading.Thread(target=self._run, name="moa-analysis", daemon=True)
                self._thread.start()

    def stop(self, timeout: float = OCR_TIMEOUT_SECONDS + 10) -> None:
        """새 일을 받지 않고, 지금 하던 한 장이 끝날 때까지 기다린다."""
        with self._lock:
            self._stopping = True
            thread = self._thread
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout)

    def drain(self) -> None:
        while not self._stopping:
            job = self._claim()
            if job is None:
                return
            self._process(job)

    def _run(self) -> None:
        try:
            while True:
                with self._lock:
                    if self._stopping:
                        return
                    self._wanted = False
                job = self._claim()
                if job is not None:
                    self._process(job)
                    continue
                with self._lock:
                    # 비어 있는 것을 확인하는 사이에 들어온 일이 있으면 한 번 더 돈다.
                    if self._stopping or not self._wanted:
                        return
        except Exception:
            logger.exception("자동 인식 작업자가 멈췄습니다.")
        finally:
            with self._lock:
                if self._thread is threading.current_thread():
                    self._thread = None

    # ── 한 장 처리 ──────────────────────────────────────────────────

    def _claim(self, asset_id: str | None = None) -> _Job | None:
        sql = (
            "SELECT x.asset_seq, x.job, a.id, a.format, a.upload_date FROM asset_analysis x "
            "JOIN assets a ON a.seq = x.asset_seq WHERE x.state = 'pending'"
        )
        with self._database.write() as connection:
            if asset_id is None:
                row = connection.execute(sql + " ORDER BY x.queued_seq, x.asset_seq LIMIT 1").fetchone()
            else:
                row = connection.execute(sql + " AND a.id = ?", (asset_id,)).fetchone()
            if row is None:
                return None
            connection.execute("UPDATE asset_analysis SET state = 'running' WHERE asset_seq = ?", (row["asset_seq"],))
        return _Job(
            seq=row["asset_seq"],
            job=row["job"],
            asset_id=row["id"],
            path=self._original_path(row["id"], row["format"]),
            upload_date=date.fromisoformat(row["upload_date"]),
        )

    def _process(self, job: _Job | None) -> None:
        if job is None or self._recognizer is None:
            return
        raw: str | None = None
        error: str | None = None
        try:
            result = self._recognizer(job.path)
            if isinstance(result, str):
                raw = result
            else:
                error = "인식 결과가 올바르지 않습니다."
        except RecognitionError as exc:
            error = str(exc)
        except Exception:
            # 주입한 인식기나 Tesseract의 예외 내용에는 경로가 들어 있을 수 있어 그대로 보이지 않는다.
            logger.warning("사진 %s 인식에 실패했습니다.", job.asset_id, exc_info=True)
            error = _GENERIC_FAILURE
        texts = [raw] if raw is not None else None
        capture_texts: list[str] = []
        if texts is not None and self._passes > 1 and getattr(self._recognizer, "extra_reads", None) is not None:
            try:
                rows_of = self._rows_reader(job, raw)
                if rows_of is not None:
                    texts = read_more(self._recognizer, job.path, texts, rows_of, self._passes)
            except Exception:
                logger.warning("사진 %s 추가 읽기를 준비하지 못했습니다.", job.asset_id, exc_info=True)
        if texts is not None and self._passes > 1 and self._is_capture(job):
            capture_texts = read_captures(self._recognizer, job.path, self._passes - 1)
        try:
            self._finish(job, texts, error, capture_texts)
        except Exception:
            logger.exception("사진 %s 인식 결과를 반영하지 못했습니다.", job.asset_id)
            self._finish(job, None, _GENERIC_FAILURE)

    def _is_capture(self, job: _Job) -> bool:
        """시장 일지·월별 투자수익 시트에서 올린 캡처(꼬리표)인가(0.23.1)."""
        with self._database.read() as connection:
            names = [
                name
                for (name,) in connection.execute(
                    "SELECT n.name FROM asset_tags l JOIN tags n ON n.id = l.tag_id WHERE l.asset_seq = ?", (job.seq,)
                )
            ]
        return any(name.replace(" ", "") in CAPTURE_TAGS for name in names)

    def _plan(self, connection: Any, job: _Job, raw: str) -> _Plan:
        """첫 번째 읽기로 정하는 것들(본문·날짜·종목·유형·매수/매도와 거래 행을 읽을지). 계약 F28: 이것들은 첫 번째 읽기 기준이다."""
        previous = json.loads(
            connection.execute("SELECT applied FROM asset_analysis WHERE asset_seq = ?", (job.seq,)).fetchone()["applied"]
        )
        current = library.current_values(connection, job.seq)
        user_dates = current["dates"] if "dates" not in previous else []
        dictionary = self._dictionary or default_dictionary()
        db_names = library.instrument_names(connection)
        suggested = suggest(raw, job.upload_date, dictionary=dictionary, db_names=db_names, known_dates=user_dates)
        changes, applied = decide(current, previous, suggested)
        # 거래 행은 이번 인식을 반영한 뒤 사진의 kind가 trade일 때만 읽는다(자동 판정이든 사용자가 정했든).
        # 사용자가 kind를 다른 값으로 정했으면 자동 판정이 trade여도 거래를 만들지 않는다.
        is_trade = changes.get("kind", current["kind"]) == "trade"
        return _Plan(suggested, changes, applied, is_trade, dictionary, db_names)

    def _rows_reader(self, job: _Job, raw: str) -> Callable[[list[str]], trade_rows.ReadRows] | None:
        """추가 읽기를 할지 정할 때 쓰는, 지금 DB 상태로 거래 행을 읽는 함수. 체결 화면이 아니면 None."""
        with self._database.read() as connection:
            if connection.execute("SELECT 1 FROM asset_analysis WHERE asset_seq = ?", (job.seq,)).fetchone() is None:
                return None
            plan = self._plan(connection, job, raw)
        if not plan.is_trade:
            return None
        return lambda texts: read_rows(
            texts,
            job.upload_date,
            screen_instruments=plan.suggested["instruments"],
            dictionary=plan.dictionary,
            db_names=plan.db_names,
        )

    def _finish(self, job: _Job, texts: list[str] | None, error: str | None, capture_texts: list[str] | None = None) -> None:
        with self._database.write() as connection:
            row = connection.execute(
                "SELECT state, job FROM asset_analysis WHERE asset_seq = ?", (job.seq,)
            ).fetchone()
            if row is None or row["job"] != job.job or row["state"] != "running":
                return  # 지워졌거나, 다시 인식을 요청받았거나, 다른 앱이 대기열로 돌렸다
            label = self._status.label
            if texts is None:
                connection.execute(
                    "UPDATE asset_analysis SET state = 'failed', engine = ?, analyzed_at = ?, error = ?, "
                    "suggested = NULL WHERE asset_seq = ?",
                    (label, _now(), error or _GENERIC_FAILURE, job.seq),
                )
                return
            plan = self._plan(connection, job, texts[0])
            suggested, changes, applied = plan.suggested, plan.changes, plan.applied
            if connection.execute("SELECT 1 FROM asset_date_protection WHERE asset_seq = ?", (job.seq,)).fetchone():
                changes.pop("dates", None)
                applied = [field for field in applied if field != "dates"]
            if changes:
                library.apply_changes(connection, job.seq, changes)
            read = (
                read_rows(
                    texts,
                    job.upload_date,
                    screen_instruments=suggested["instruments"],
                    dictionary=plan.dictionary,
                    db_names=plan.db_names,
                )
                if plan.is_trade
                else trade_rows.ReadRows([], 0)
            )
            rows = read.trades
            suggested["trades"] = [{key: value for key, value in row.items() if key != "row_key"} for row in rows]
            # 거래 행으로 보이는데 숫자가 서로 맞지 않아 만들지 못한 행 수. 화면이 직접 입력을 권한다.
            suggested["skipped_rows"] = read.skipped
            # 실제로 읽은 횟수(계약 F28). 첫 번째 읽기만 했으면 1.
            suggested["passes"] = len(texts)
            if capture_texts:
                # 0.23.1: 캡처용 읽기 글자. 시장 일지·월별 투자수익 suggest가 첫 번째 읽기 다음에 본다.
                suggested["capture_texts"] = capture_texts
            # 같은 거래를 두 번 세지 않는다(계약): 이미 있는 거래와 같아 새로 만들지 않은 행 수와,
            # 더 나중 캡처라 값을 바꾼 거래(무엇에서 무엇으로). 금액은 응답에만 있고 로그에 남기지 않는다.
            outcome = auto_trades.apply(connection, job.seq, job.asset_id, rows)
            suggested["matched_rows"] = outcome.matched
            suggested["updated_trades"] = outcome.updated
            if outcome.applied:
                applied.append("trades")
            connection.execute(
                "UPDATE asset_analysis SET state = 'done', engine = ?, analyzed_at = ?, error = NULL, "
                "applied = ?, suggested = ? WHERE asset_seq = ?",
                (label, _now(), json.dumps(applied), json.dumps(suggested, ensure_ascii=False), job.seq),
            )
