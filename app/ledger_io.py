"""거래 CSV 내보내기·가져오기 (계약 "통계·보유·내보내기 › 내보내기·가져오기").

- 내보내기: UTF-8 BOM, 엑셀이 한글을 바로 읽는다. 글자 열이 수식처럼 시작하면 앞에 '를 붙인다.
- 가져오기: UTF-8(BOM 유무)·CP949. 전부 아니면 전무 — 한 줄이라도 틀리면 아무것도 저장하지 않는다.
  검증은 POST /api/trades와 같은 함수(ledger.parse_field)를 쓴다.
"""

from __future__ import annotations

import csv
import io
import re
import sqlite3
from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

from .errors import ApiError
from .ledger import check_side_pnl, insert_trade, parse_field
from .metadata import invalid

HEADERS = ("날짜", "종목", "구분", "수량", "단가", "금액", "실현손익", "상태", "태그", "메모")
OPTIONAL = frozenset({"상태", "태그", "메모"})
IMPORT_MAX_BYTES = 1_000_000  # 1MB. 요청 전체는 GuardMiddleware가 1MiB에서 413으로 끊는다.
IMPORT_MAX_ROWS = 5000

SIDE_LABELS = {"buy": "매수", "sell": "매도"}
STATUS_LABELS = {"confirmed": "확인", "needs_review": "확인 전"}
_SIDE_VALUES = {label: side for side, label in SIDE_LABELS.items()}
_STATUS_VALUES = {label: status for status, label in STATUS_LABELS.items()}
_NUMBER_COLUMNS = {"수량": "quantity", "단가": "price", "금액": "amount", "실현손익": "realized_pnl"}

# 계약: 줄바꿈(CR·LF)으로 시작하는 칸도 수식 시작으로 본다(OWASP CSV Injection, docs/security.md D3).
_FORMULA_START = ("=", "+", "-", "@", "\t", "\r", "\n")
_UTF8_BOM = b"\xef\xbb\xbf"
# 정수. 엑셀이 천 단위 쉼표를 넣어 저장한 값(1,000)도 자리가 맞으면 받는다. 소수점은 받지 않는다.
_INTEGER = re.compile(r"-?(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)")
_SEOUL = ZoneInfo("Asia/Seoul")


def guard(text: str) -> str:
    """수식 주입 방지: =, +, -, @, 탭, 줄바꿈(CR·LF)으로 시작하는 글자 칸 앞에 '를 붙인다."""
    return "'" + text if text.startswith(_FORMULA_START) else text


def unguard(text: str) -> str:
    """내보낼 때 붙인 '만 뗀다('다음 글자가 수식 시작 글자일 때만)."""
    return text[1:] if text.startswith("'") and text[1:].startswith(_FORMULA_START) else text


def export_filename() -> str:
    return f"maemae-moa-trades-{datetime.now(_SEOUL).strftime('%Y%m%d')}.csv"


def _number(value: int | None) -> str:
    return "" if value is None else str(value)


def export_csv(trades: list[dict[str, Any]]) -> str:
    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\r\n")
    writer.writerow(HEADERS)
    for trade in trades:
        writer.writerow(
            [
                trade["date"],
                guard(trade["instrument"] or ""),
                SIDE_LABELS[trade["side"]],
                _number(trade["quantity"]),
                _number(trade["price"]),
                _number(trade["amount"]),
                _number(trade["realized_pnl"]),
                STATUS_LABELS[trade["status"]],
                guard(";".join(trade["tags"])),
                guard(trade["note"]),
            ]
        )
    return "﻿" + buffer.getvalue()


# ── 가져오기 ────────────────────────────────────────────────────────


def _decode(data: bytes) -> str:
    if data.startswith(_UTF8_BOM):
        encodings: tuple[str, ...] = ("utf-8",)
        data = data[len(_UTF8_BOM) :]
    else:
        encodings = ("utf-8", "cp949")
    for encoding in encodings:
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    raise invalid("CSV 파일을 읽을 수 없습니다. UTF-8 또는 CP949(엑셀 기본)로 저장해 주세요.")


Row = tuple[int, dict[str, str], bool]  # (행 번호, {열: 칸}, 칸이 머리글보다 많은가)


def read_csv(data: bytes) -> list[Row]:
    """파일 단위 검사를 하고 줄 목록을 돌려준다. 행 번호는 머리글 다음 줄이 1."""
    if len(data) > IMPORT_MAX_BYTES:
        raise ApiError(413, "CSV 파일은 1MB까지 올릴 수 있습니다.")
    text = _decode(data)
    reader = csv.reader(io.StringIO(text, newline=""), strict=True)
    try:
        header = next(reader, None)
        if header is None or not any(cell.strip() for cell in header):
            raise invalid("CSV 첫 줄에 머리글(날짜,종목,구분,…)이 있어야 합니다.")
        columns = [cell.strip() for cell in header]
        unknown = [column for column in columns if column not in HEADERS]
        if unknown:
            raise invalid(f"알 수 없는 열이 있습니다: {', '.join(unknown)}")
        if len(set(columns)) != len(columns):
            raise invalid("같은 이름의 열이 두 번 들어 있습니다.")
        missing = [column for column in HEADERS if column not in OPTIONAL and column not in columns]
        if missing:
            raise invalid(f"꼭 필요한 열이 없습니다: {', '.join(missing)}")
        rows: list[Row] = []
        for number, record in enumerate(reader, start=1):
            if not any(cell.strip() for cell in record):
                continue  # 빈 줄(엑셀이 끝에 남기는 ,,,, 포함)은 건너뛴다. 번호는 그대로 센다.
            if len(rows) >= IMPORT_MAX_ROWS:
                raise ApiError(413, f"CSV는 한 번에 {IMPORT_MAX_ROWS}줄까지 가져올 수 있습니다.")
            cells = dict(zip(columns, record))
            rows.append((number, {column: cells.get(column, "") for column in columns}, len(record) > len(columns)))
    except csv.Error:
        raise invalid(f"CSV 형식이 올바르지 않습니다({reader.line_num}번째 줄 근처).") from None
    return rows


def _integer(cell: str) -> int | None:
    text = cell.strip()
    if not text:
        return None
    if not _INTEGER.fullmatch(text):
        raise invalid("정수로 입력해 주세요(소수점·글자 없이).")
    return int(text.replace(",", ""))


def _row_values(cells: dict[str, str]) -> tuple[dict[str, Any], list[tuple[str, str]]]:
    """한 줄을 POST /api/trades와 같은 규칙으로 검사한다. 오류는 (열 이름, 문장) 목록."""
    values: dict[str, Any] = {}
    errors: list[tuple[str, str]] = []

    def attempt(column: str, field: str, read: Any) -> None:
        try:
            values[field] = parse_field(field, read())
        except ApiError as exc:
            errors.append((column, exc.detail))

    def side() -> str:
        text = cells["구분"].strip()
        if not text:
            raise invalid("매수·매도 구분을 입력해 주세요.")
        if text not in _SIDE_VALUES:
            raise invalid("구분은 매수 또는 매도여야 합니다.")
        return _SIDE_VALUES[text]

    def status() -> str:
        text = cells["상태"].strip()
        if text not in _STATUS_VALUES:
            raise invalid("상태는 확인 또는 확인 전이어야 합니다.")
        return _STATUS_VALUES[text]

    def tags() -> list[str]:
        return [part for part in unguard(cells["태그"]).split(";") if part.strip()]

    attempt("날짜", "date", lambda: cells["날짜"].strip())
    attempt("종목", "instrument", lambda: unguard(cells["종목"]))
    attempt("구분", "side", side)
    for column, field in _NUMBER_COLUMNS.items():
        attempt(column, field, lambda column=column: _integer(cells[column]))
    if cells.get("상태", "").strip():
        attempt("상태", "status", status)
    if "태그" in cells:
        attempt("태그", "tags", tags)
    if "메모" in cells:
        attempt("메모", "note", lambda: unguard(cells["메모"]))
    if "side" in values and "realized_pnl" in values:
        try:
            check_side_pnl(values["side"], values["realized_pnl"])
        except ApiError as exc:
            errors.append(("실현손익", exc.detail))
    return values, errors


def import_rows(connection: sqlite3.Connection, rows: list[Row], dry_run: bool) -> dict[str, Any]:
    """모든 줄을 먼저 검사하고, 오류가 없고 dry_run이 아닐 때만 같은 트랜잭션 안에서 전부 저장한다."""
    checked: list[dict[str, Any]] = []
    errors: list[dict[str, Any]] = []
    for number, cells, overflow in rows:
        values, problems = _row_values(cells)
        if overflow:
            # 따옴표 없이 쉼표가 든 칸이 있으면 열이 밀린다. 그 줄 전체를 오류로 알린다.
            problems.insert(0, ("", "칸 수가 머리글보다 많습니다. 쉼표가 든 칸은 큰따옴표로 감싸 주세요."))
        if problems:
            errors.extend({"row": number, "field": column, "message": message} for column, message in problems)
        else:
            checked.append(values)
    created = 0
    if not errors and not dry_run:
        for values in checked:
            insert_trade(connection, values, source="manual", fetch=False)
        created = len(checked)
    return {"rows": len(rows), "valid": len(checked), "created": created, "errors": errors}
