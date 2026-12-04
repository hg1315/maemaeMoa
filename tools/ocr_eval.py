"""자동 인식 정확도 측정(계약 F28 "측정"). 개수만 낸다.

데이터 폴더의 원본(originals/)과 선택한 캡처 폴더를 지금 코드로 다시 인식해, 사진마다 화면 유형·만든 거래 행 수·
건너뛴 행 수·읽은 횟수·걸린 시간을, 합계로 거래 행 수·건너뛴 행 수·일치율·틀린 행 수를 낸다.

- 데이터 폴더와 캡처 폴더는 읽기만 한다. SQLite는 mode=ro로 연다.
- 종목명·금액·수량·날짜·인식 글자·파일 이름을 출력하지 않는다. 사진은 출처와 순번으로만 가리킨다.
- --shape: 거래 행 근처 줄의 모양만 보인다(숫자는 9, 한글 낱말은 가, 두 글자 이상 영문 낱말은 A. 화면 머리글 낱말만 그대로).

    python tools/ocr_eval.py --data <데이터 폴더> [--folder <캡처 폴더>] [--json <결과 파일>] [--passes N]
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sqlite3
import sys
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

REPO = Path(__file__).resolve().parents[1]
IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp"}
_KEEP_WORDS = ("매수", "매도", "체결", "단가", "수량", "금액", "손익", "구분", "잔고", "평균", "일자", "기준")
_SEOUL = timezone(timedelta(hours=9))


def _shape(line: str) -> str:
    kept: list[str] = []

    def keep(match: re.Match[str]) -> str:
        kept.append(match.group(0))
        return chr(0xE000 + len(kept) - 1)

    text = re.sub("|".join(_KEEP_WORDS), keep, line)
    text = re.sub(r"[가-힣]+", "가", text)
    text = re.sub(r"[A-Za-z]{2,}", "A", text)
    text = re.sub(r"[0-9]", "9", text)
    return re.sub("[\ue000-\ue0ff]", lambda m: kept[ord(m.group(0)) - 0xE000], text)


def _row_lines(text: str) -> list[str]:
    """머리글과 날짜·매수/매도로 시작하는 줄과 그 다음 줄의 모양."""
    lines = [line for line in text.split("\n") if line.strip()]
    picked: list[int] = []
    for index, line in enumerate(lines):
        compact = "".join(line.split())
        if re.match(r"^[0-9]{4}\s?[./-]", line) or compact.startswith(("매수", "매도")) or any(
            word in compact for word in ("단가", "수량", "금액")
        ):
            picked.extend((index, index + 1))
    return [_shape(lines[index]) for index in sorted(set(picked)) if index < len(lines)]


def _truth(connection: sqlite3.Connection | None) -> tuple[set[tuple], set[tuple], set[tuple]]:
    exact: set[tuple] = set()
    by_day: set[tuple] = set()
    by_name: set[tuple] = set()
    if connection is None:
        return exact, by_day, by_name
    for row in connection.execute("SELECT date, side, instrument, quantity, price, amount FROM trades"):
        exact.add((row["date"], row["side"], row["quantity"], row["price"], row["amount"]))
        by_day.add((row["date"], row["side"]))
        by_name.add((row["date"], row["side"], row["instrument"]))
    return exact, by_day, by_name


def _score(trades: list[dict[str, Any]], truth: tuple[set[tuple], set[tuple], set[tuple]]) -> tuple[int, int, int]:
    """(일치, 틀림, 틀림 가운데 종목까지 같은 최종 거래가 있는 것)."""
    exact, by_day, by_name = truth
    matched = wrong = wrong_same_name = 0
    for trade in trades:
        key = (trade["date"], trade["side"], trade["quantity"], trade["price"], trade["amount"])
        if key in exact:
            matched += 1
        elif (trade["date"], trade["side"]) in by_day:
            wrong += 1
            if trade["instrument"] is not None and (trade["date"], trade["side"], trade["instrument"]) in by_name:
                wrong_same_name += 1
    return matched, wrong, wrong_same_name


def main() -> int:
    parser = argparse.ArgumentParser(description="자동 인식 정확도 측정(개수만)")
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--folder", type=Path)
    parser.add_argument("--json", type=Path)
    parser.add_argument("--passes", type=int, help="MOA_OCR_PASSES 대신 쓸 읽기 횟수 상한")
    parser.add_argument("--variants", help="추가 읽기 변형 순서(쉼표로 구분, 실험용)")
    parser.add_argument("--shape", action="store_true", help="건너뛴 행이 있는 사진의 행 모양")
    args = parser.parse_args()

    sys.dont_write_bytecode = True
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    sys.path.insert(0, str(REPO))
    if args.passes is not None:
        os.environ["MOA_OCR_PASSES"] = str(args.passes)
    from app import analysis, config, library, ocr
    from app.suggest import default_dictionary, suggest

    engine, status = ocr.probe()
    if engine is None:
        print(f"인식 엔진을 쓸 수 없습니다: {status.reason}")
        return 2
    if args.variants is not None and hasattr(engine, "variants"):
        engine.variants = tuple(filter(None, (part.strip() for part in args.variants.split(","))))
    max_passes = config.env_ocr_passes() if hasattr(config, "env_ocr_passes") else 1
    dictionary = default_dictionary()

    data = args.data.resolve(strict=True)
    db_file = data / "moa.sqlite3"
    connection = None
    if db_file.is_file():
        connection = sqlite3.connect(f"{db_file.as_uri()}?mode=ro", uri=True)
        connection.row_factory = sqlite3.Row
    truth = _truth(connection)
    db_names = library.instrument_names(connection) if connection is not None else []

    jobs: list[dict[str, Any]] = []
    if connection is not None:
        rows = connection.execute(
            "SELECT a.seq, a.id, a.format, a.upload_date, a.kind, x.applied FROM assets a "
            "LEFT JOIN asset_analysis x ON x.asset_seq = a.seq ORDER BY a.seq"
        ).fetchall()
        from app import images

        for number, row in enumerate(rows, 1):
            applied = json.loads(row["applied"] or "[]")
            user_kind = row["kind"] if "kind" not in applied and row["kind"] != "other" else None
            jobs.append(
                {
                    "source": "data",
                    "id": f"d{number}",
                    "path": data / "originals" / f"{row['id']}.{images.EXTENSIONS[row['format']]}",
                    "upload_date": date.fromisoformat(row["upload_date"]),
                    "user_kind": user_kind,
                }
            )
    if args.folder is not None:
        folder = args.folder.resolve(strict=True)
        today = datetime.now(_SEOUL).date()
        paths = sorted(
            (p for p in folder.iterdir() if p.is_file() and p.suffix.lower() in IMAGE_SUFFIXES),
            key=lambda p: hashlib.sha256(p.name.encode("utf-8")).hexdigest(),
        )
        for number, path in enumerate(paths, 1):
            jobs.append({"source": "folder", "id": f"f{number}", "path": path, "upload_date": today, "user_kind": None})

    results: list[dict[str, Any]] = []
    for job in jobs:
        started = time.perf_counter()
        result: dict[str, Any] = {"source": job["source"], "id": job["id"]}
        try:
            first = engine(job["path"])
        except Exception as exc:  # 메시지에 경로가 섞일 수 있어 종류만 남긴다
            result.update(kind=None, error=type(exc).__name__, rows=0, skipped=0, passes=0, matched=0, wrong=0, wrong_same_name=0)
            result["seconds"] = round(time.perf_counter() - started, 2)
            results.append(result)
            continue
        suggested = suggest(first, job["upload_date"], dictionary=dictionary, db_names=db_names)
        kind = job["user_kind"] or suggested["kind"]
        texts = [first]
        if kind == "trade":

            def rows_of(texts: list[str]) -> Any:
                if hasattr(analysis, "read_rows"):
                    return analysis.read_rows(
                        texts, job["upload_date"], screen_instruments=suggested["instruments"],
                        dictionary=dictionary, db_names=db_names,
                    )
                from app import trade_rows

                return trade_rows.read_trades(
                    suggested["text"], job["upload_date"], screen_instruments=suggested["instruments"],
                    dictionary=dictionary, db_names=db_names,
                )

            if hasattr(analysis, "read_more"):
                texts = analysis.read_more(engine, job["path"], texts, rows_of, max_passes)
            read = rows_of(texts)
            trades, skipped = read.trades, read.skipped
        else:
            trades, skipped = [], 0
        matched, wrong, wrong_same_name = _score(trades, truth)
        result.update(
            kind=kind, rows=len(trades), skipped=skipped, passes=len(texts), matched=matched, wrong=wrong, wrong_same_name=wrong_same_name,
            seconds=round(time.perf_counter() - started, 2),
        )
        results.append(result)
        print(
            f"{result['source']:6} {result['id']:4} kind={kind or '-':8} rows={result['rows']:3} "
            f"skipped={skipped:3} passes={result['passes']} matched={matched:3} wrong={wrong:3}/{wrong_same_name} "
            f"sec={result['seconds']:.1f}"
        )
        if args.shape and (skipped or (kind == "trade" and not trades)):
            for index, text in enumerate(texts, 1):
                print(f"  -- 읽기 {index}")
                for line in _row_lines(text):
                    print(f"     {line}")

    summary: dict[str, Any] = {}
    for source in ("data", "folder", "all"):
        part = [r for r in results if source == "all" or r["source"] == source]
        if not part:
            continue
        rows = sum(r["rows"] for r in part)
        seconds = [r["seconds"] for r in part]
        summary[source] = {
            "images": len(part),
            "trade_images": sum(1 for r in part if r.get("kind") == "trade"),
            "rows": rows,
            "skipped": sum(r["skipped"] for r in part),
            "matched": sum(r["matched"] for r in part),
            "match_rate": round(sum(r["matched"] for r in part) / rows, 3) if rows else None,
            "wrong": sum(r["wrong"] for r in part),
            "wrong_same_name": sum(r["wrong_same_name"] for r in part),
            "passes": sum(r["passes"] for r in part),
            "errors": sum(1 for r in part if r.get("error")),
            "avg_seconds": round(sum(seconds) / len(seconds), 2),
            "max_seconds": max(seconds),
        }
    for source, values in summary.items():
        print(f"[{source}] " + " ".join(f"{key}={value}" for key, value in values.items()))
    if args.json is not None:
        args.json.write_text(
            json.dumps({"max_passes": max_passes, "images": results, "summary": summary}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
    if connection is not None:
        connection.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
