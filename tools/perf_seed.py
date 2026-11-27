r"""대량 합성 데이터로 조회 성능을 잰다 (작업 지시 L4).

    .\.venv\Scripts\python.exe tools\perf_seed.py seed --data <임시 폴더>
    .\.venv\Scripts\python.exe tools\perf_seed.py measure --data <같은 폴더> [--runs 30] [--json 결과.json]

seed: 빈 임시 데이터 폴더에 거래 5,000건(종목 80개, 4년), 캡처 3,000장(아주 작은 합성 이미지),
      거래 태그 30개, 사진 태그(내 모음) 40개를 넣는다. **숫자·이름은 모두 지어낸 값이다.** 실제 캡처나
      실제 데이터 폴더를 쓰지 않는다. 계정은 perf-owner / perf-password-1.
      - 캡처는 업로드 API로 올리고(MOA_OCR=off), 메타데이터는 PATCH와 같은 검증·저장 함수로 넣는다.
      - 실제로 쓰면 캡처마다 인식 결과가 붙으므로, 인식 본문(수백 자)과 "인식 완료" 상태도 채운다.
      - 거래는 POST /api/trades와 같은 검증·저장 함수(app.ledger)로 넣는다. 일부 값은 일부러 비워 둔다.
measure: 화면이 부르는 조회를 각각 한 번 데운 뒤 N회 재서 중앙값·최댓값(ms)과 응답 크기를 표로 낸다.
      별도 서버 없이 한 프로세스 안에서 TestClient로 잰다(인증·미들웨어·JSON 직렬화는 포함, 네트워크는 제외).

데이터 폴더는 반드시 비어 있거나 없는 임시 폴더여야 한다(저장소의 data/나 사용 중인 폴더를 막는다).
"""

from __future__ import annotations

import argparse
import io
import json
import os
import random
import statistics
import sys
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO))
os.environ["MOA_OCR"] = "off"  # 인식 엔진을 부르지 않는다(합성 이미지에는 글자가 없다)

USERNAME, PASSWORD = "perf-owner", "perf-password-1"
SEOUL = ZoneInfo("Asia/Seoul")
END = date(2026, 11, 28)
START = END - timedelta(days=4 * 365)
INSTRUMENTS = [f"합성{'전자화학바이오금융건설유통'[i % 12]}{i:02d}" for i in range(1, 81)]
TRADE_TAGS = [f"전략{i:02d}" for i in range(1, 31)]
PHOTO_TAGS = [f"모음{i:02d}" for i in range(1, 41)]
KINDS = ["trade"] * 45 + ["holdings"] * 15 + ["profit"] * 15 + ["memo"] * 10 + ["other"] * 15


def _client(data: Path):
    from fastapi.testclient import TestClient

    from app.main import create_app

    app = create_app(data)
    return app, TestClient(app)


def _random_day(rng: random.Random) -> date:
    return START + timedelta(days=rng.randrange((END - START).days + 1))


def _ocr_text(rng: random.Random, day: date, names: list[str]) -> str:
    """인식 본문 흉내: 화면 낱말, 날짜, 종목, 지어낸 숫자를 줄 단위로 300~1200자."""
    lines = ["체결 내역", "주문 체결 매수 매도 수량 단가 금액", f"{day:%Y.%m.%d}"]
    while sum(len(line) + 1 for line in lines) < rng.randrange(300, 1200):
        name = rng.choice(names or INSTRUMENTS)
        lines.append(f"{name} {rng.choice(['매수', '매도'])} {rng.randrange(1, 300)}주 {rng.randrange(1000, 300000):,}원")
    return "\n".join(lines)


def seed(data: Path, trades: int, captures: int, rng_seed: int) -> None:
    if data.exists() and any(data.iterdir()):
        raise SystemExit(f"데이터 폴더가 비어 있지 않습니다: {data}")
    from PIL import Image

    from app import ledger, library
    from app.metadata import parse_changes

    rng = random.Random(rng_seed)
    started = time.perf_counter()
    app, client = _client(data)
    assert client.post("/api/auth/setup", json={"username": USERNAME, "password": PASSWORD}).status_code == 200

    # 캡처: 20장씩 업로드 API로. 색으로 서로 다른 파일을 만든다(같은 해시는 중복으로 처리되므로).
    ids: list[str] = []
    for start in range(0, captures, 20):
        files = []
        for n in range(start, min(start + 20, captures)):
            buffer = io.BytesIO()
            Image.new("RGB", (9, 16), (n % 256, (n // 256) % 256, 200)).save(buffer, "PNG")
            files.append(("files", (f"capture-{n:05d}.png", buffer.getvalue(), "image/png")))
        response = client.post("/api/assets", files=files)
        assert response.status_code == 200, response.text
        ids.extend(item["id"] for item in response.json()["items"])
    uploaded = time.perf_counter()

    runtime = app.state.runtime
    analyzed_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    days_by_asset: dict[str, list[str]] = {}
    with runtime.database.write() as connection:
        for asset_id in ids:
            roll = rng.random()
            count = 0 if roll < 0.08 else (1 if roll < 0.78 else rng.randrange(2, 4))
            days = sorted({_random_day(rng).isoformat() for _ in range(count)})
            names = rng.sample(INSTRUMENTS, rng.choice([0, 1, 1, 1, 2]))
            kind = rng.choice(KINDS)
            changes = parse_changes(
                {
                    "dates": days,
                    "instruments": names,
                    "tags": rng.sample(PHOTO_TAGS, rng.choice([0, 0, 1, 1, 2])),
                    "kind": kind,
                    "side": rng.choice(["buy", "sell", "both"]) if kind == "trade" else "none",
                    "status": "confirmed" if rng.random() < 0.7 else "needs_review",
                    "text": _ocr_text(rng, date.fromisoformat(days[0]) if days else END, names),
                }
            )
            library.update_asset(connection, asset_id, changes)
            days_by_asset[asset_id] = days
        # 인식 결과(실사용이면 붙어 있을 크기). 인식 표는 Backend의 스키마다.
        for asset_id in ids:
            row = connection.execute("SELECT seq, text FROM assets WHERE id = ?", (asset_id,)).fetchone()
            suggested = {"kind": "trade", "side": "buy", "dates": days_by_asset[asset_id], "date_candidates": [],
                         "instruments": [], "text": row["text"], "trades": []}
            connection.execute(
                "UPDATE asset_analysis SET state = 'done', engine = 'tesseract (합성)', analyzed_at = ?, "
                "applied = '[\"text\"]', suggested = ? WHERE asset_seq = ?",
                (analyzed_at, json.dumps(suggested, ensure_ascii=False), row["seq"]),
            )
    tagged = time.perf_counter()

    # 거래: 종목마다 매수로 시작해 매수·매도를 이어 간다(보유 계산이 실제처럼 길어지게).
    per_instrument = trades // len(INSTRUMENTS)
    plan: list[tuple[str, dict]] = []
    for index, name in enumerate(INSTRUMENTS):
        price = rng.randrange(2_000, 300_000)
        held = 0
        days = sorted(_random_day(rng) for _ in range(per_instrument + (1 if index < trades % len(INSTRUMENTS) else 0)))
        for day in days:
            price = max(100, int(price * rng.uniform(0.95, 1.05)))
            side = "buy" if held == 0 or rng.random() < 0.55 else "sell"
            quantity = rng.randrange(1, 60) if side == "buy" else rng.randrange(1, held + 1)
            held += quantity if side == "buy" else -quantity
            body: dict = {"date": day.isoformat(), "instrument": name, "side": side, "quantity": quantity,
                          "price": price, "amount": price * quantity}
            if side == "sell":
                body["realized_pnl"] = int(price * quantity * rng.uniform(-0.15, 0.2))
                if rng.random() < 0.1:
                    body["realized_pnl"] = None
            if rng.random() < 0.05:
                body["amount"] = None
            if rng.random() < 0.05:
                body["price"] = None
            if rng.random() < 0.02:
                body["quantity"] = None
            if rng.random() < 0.03:
                body["instrument"] = None
            if rng.random() < 0.4:
                body["tags"] = rng.sample(TRADE_TAGS, rng.choice([1, 1, 2]))
            if rng.random() < 0.3:
                body["asset_id"] = rng.choice(ids)
            source = "auto" if rng.random() < 0.15 else "manual"
            plan.append((source, body))
    with runtime.database.write() as connection:
        for source, body in plan:
            ledger.insert_trade(connection, ledger.parse_trade(body, partial=False), source=source, fetch=False)
    done = time.perf_counter()
    client.close()
    print(f"캡처 {len(ids)}장 업로드 {uploaded - started:.1f}초, 메타데이터·인식 {tagged - uploaded:.1f}초, "
          f"거래 {len(plan)}건 {done - tagged:.1f}초")


def _cases(today: date) -> list[tuple[str, str, dict]]:
    month_start = today.replace(day=1)
    month_end = (month_start + timedelta(days=32)).replace(day=1) - timedelta(days=1)
    this_month = {"from": month_start.isoformat(), "to": month_end.isoformat()}
    return [
        ("대시보드 전체", "/api/dashboard", {}),
        ("대시보드 이번 달", "/api/dashboard", this_month),
        ("대시보드 확인된 것만", "/api/dashboard", {"scope": "confirmed"}),
        ("거래 통계", "/api/trades/stats", {}),
        ("보유 추정", "/api/holdings", {}),
        ("거래 목록 기본", "/api/trades", {}),
        ("거래 목록 필터", "/api/trades", {"instrument": INSTRUMENTS[7], "side": "sell", "from": "2025-01-01"}),
        ("거래 목록 태그", "/api/trades", {"tag": TRADE_TAGS[3]}),
        ("거래 태그 목록", "/api/trades/tags", {}),
        ("캡처 목록 기본", "/api/assets", {}),
        ("캡처 q 검색", "/api/assets", {"q": "매도 12"}),
        ("캡처 종목", "/api/assets", {"instrument": INSTRUMENTS[11]}),
        ("캡처 월", "/api/assets", {"from": "2025-03-01", "to": "2025-03-31"}),
        ("모음 목록", "/api/collections", {}),
        ("달력", "/api/calendar", {"month": "2025-03"}),
        ("종목 목록", "/api/instruments", {}),
        ("CSV 내보내기", "/api/export/trades.csv", {}),
    ]


def measure(data: Path, runs: int, out: Path | None) -> None:
    if not (data / "moa.sqlite3").is_file():
        raise SystemExit(f"먼저 seed로 데이터를 만드세요: {data}")
    _app, client = _client(data)
    assert client.post("/api/auth/login", json={"username": USERNAME, "password": PASSWORD}).status_code == 200
    results = []
    for label, path, params in _cases(datetime.now(SEOUL).date()):
        first = client.get(path, params=params)  # 데우기(캐시·첫 연결)
        assert first.status_code == 200, (label, first.status_code, first.text[:200])
        times = []
        for _ in range(runs):
            started = time.perf_counter()
            response = client.get(path, params=params)
            times.append((time.perf_counter() - started) * 1000)
            assert response.status_code == 200
        results.append({"label": label, "path": path, "params": params, "median_ms": round(statistics.median(times), 1),
                        "max_ms": round(max(times), 1), "bytes": len(first.content)})
    client.close()
    print(f"| 조회 | 중앙값 ms | 최대 ms | 응답 크기 |\n|---|---:|---:|---:|")
    for row in results:
        print(f"| {row['label']} | {row['median_ms']} | {row['max_ms']} | {row['bytes'] / 1024:.0f} KB |")
    if out:
        out.write_text(json.dumps(results, ensure_ascii=False, indent=1), encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    make = commands.add_parser("seed", help="합성 데이터를 넣는다")
    make.add_argument("--data", type=Path, required=True, help="비어 있는 임시 데이터 폴더")
    make.add_argument("--trades", type=int, default=5000)
    make.add_argument("--captures", type=int, default=3000)
    make.add_argument("--seed", type=int, default=20261128, help="난수 씨앗(같으면 같은 데이터)")
    check = commands.add_parser("measure", help="조회 시간을 잰다")
    check.add_argument("--data", type=Path, required=True)
    check.add_argument("--runs", type=int, default=30)
    check.add_argument("--json", type=Path, default=None, help="결과를 JSON으로도 남긴다")
    args = parser.parse_args()
    if args.command == "seed":
        seed(args.data.resolve(), args.trades, args.captures, args.seed)
    else:
        measure(args.data.resolve(), args.runs, args.json)


if __name__ == "__main__":
    main()
