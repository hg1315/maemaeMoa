r"""F12 달력 UI 검증용 합성 fixture 준비(시험 전용, 로컬).

    .\.venv\Scripts\python.exe tools\prepare_f12_fixture.py --data <새 임시 폴더> --manifest <새 임시 manifest.json> [--port 8774]

- 독립 검증자의 명세 tests/f12_calendar_fixture.json을 읽기만 해서, 새 임시 데이터 폴더에 합성 계정 하나와 명세의
  사진·직접 거래를 만든다. 명세의 기대값(overview·months·latest)과 정렬은 쓰지도 고치지도 않는다(파일도 고치지 않는다).
- 데이터 폴더는 아직 없는 새 경로이고 시스템 임시 폴더 안이어야 한다. 저장소·worktree 안(data/, .demo/ 포함),
  이미 있는 경로, 지금 설정된 MOA_DATA_DIR와 겹치는 경로는 거절한다. 포트는 UI 드라이버의 시험 범위 8771~8779만
  받고 8765(사용자 서버)·8780(데모)은 거절한다. 거절은 종료 코드 2이며 아무것도 만들지 않는다.
- 서버를 띄우지 않는다. 앱을 이 프로세스 안에서만 열어(TestClient, 자동 인식 끔) 공개 API로 계정·사진·거래를 만든다.
  사진의 업로드 날짜는 HTTP로 정할 수 없으므로, 만든 사진의 uploaded_at·upload_date 두 열만 명세 날짜로 고친다.
- 앱을 다시 열어 사진·거래의 전체 개수와 명세 필드가 그대로인지 확인한 뒤에만(준비 확인) manifest를 쓴다.
  달력 집계는 판정 대상이므로 여기서 확인하지 않는다(UI 드라이버가 API 선검사로 확인한다).
- 계정은 f12-test로 시작하는 합성 이름과 무작위 합성 비밀번호다. 둘 다 manifest(Git 밖 임시 파일)에만 쓰고
  화면에 찍지 않는다. 이 도구는 기존 데이터베이스·실제 계정·캡처를 읽지 않는다.
- 준비 중 실패하면 이 도구가 만든 데이터 폴더를 지우고 manifest를 쓰지 않는다(종료 코드 1). 성공은 0.

다음(별도 실행 슬롯): 같은 데이터 폴더를 MOA_DATA_DIR로, MOA_OCR=off로 127.0.0.1:<port>에 시험 서버를 띄운 뒤
`node tests/check_calendar_zoom.mjs <manifest> --run`. 끝나면 서버를 끄고 두 임시 경로를 지운다.
"""

from __future__ import annotations

import argparse
import gc
import io
import json
import os
import re
import secrets
import shutil
import sqlite3
import sys
import tempfile
from contextlib import closing
from pathlib import Path
from typing import Any

REPO = Path(__file__).resolve().parents[1]
FIXTURE = REPO / "tests" / "f12_calendar_fixture.json"
FIXTURE_ID = "f12-calendar-v1"
TEST_PORTS = range(8771, 8780)  # UI 드라이버가 받는 시험 출처 127.0.0.1:8771~8779
RESERVED_PORTS = {8765: "사용자 서버", 8780: "데모 서버"}
DEFAULT_PORT = 8774
ASSET_FIELDS = ("dates", "upload_date", "instruments", "tags", "note")
TRADE_FIELDS = ("date", "side", "instrument", "quantity", "price", "amount", "realized_pnl", "asset_id")
TRADE_INPUT = ("date", "side", "instrument", "quantity", "price", "amount", "realized_pnl")
DATE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")
EXIT_OK, EXIT_FAILED, EXIT_REJECTED = 0, 1, 2

# 사진마다 다른 단색 바탕(같은 파일이 중복으로 합쳐지지 않게). 실제 캡처는 쓰지 않는다.
COLORS = [(46, 111, 94), (107, 79, 138), (138, 79, 79), (79, 107, 138), (122, 106, 58), (58, 106, 122)]


class Rejected(Exception):
    """안전하지 않은 인수·명세. 아무것도 만들지 않는다(종료 코드 2)."""


class Failed(Exception):
    """준비 중 실패. 만든 임시 폴더를 지운다(종료 코드 1)."""


# ---------- 경로·포트 검사 ----------


def _inside(path: Path, root: Path) -> bool:
    try:
        path.relative_to(root)
    except ValueError:
        return False
    return True


def _temp_root() -> Path:
    return Path(tempfile.gettempdir()).resolve()


def _protected_roots() -> list[Path]:
    """이 저장소, 그것이 worktree면 원래 저장소와 worktree들이 든 폴더. 그 안(data/, .demo/ 포함)은 쓰지 않는다."""
    roots = [REPO]
    if REPO.parent.name.endswith("-worktrees"):
        roots.append(REPO.parent)
    marker = REPO / ".git"
    if marker.is_file():
        # worktree의 .git 파일: 'gitdir: <원래 저장소>/.git/worktrees/<이름>'
        text = marker.read_text(encoding="utf-8", errors="replace").strip()
        if text.startswith("gitdir:"):
            gitdir = Path(text.split(":", 1)[1].strip())
            if not gitdir.is_absolute():
                gitdir = REPO / gitdir
            parts = gitdir.resolve().parts
            if "worktrees" in parts:
                cut = len(parts) - 1 - parts[::-1].index("worktrees")
                main_git = Path(*parts[:cut])
                if main_git.name == ".git":
                    roots.append(main_git.parent)
    return [root.resolve() for root in roots]


def _check_temp_path(raw: str, label: str) -> Path:
    if not raw or not raw.strip():
        raise Rejected(f"{label}에 새 임시 경로를 명시해 주세요.")
    path = Path(raw.strip()).expanduser()
    if not path.is_absolute():
        raise Rejected(f"{label}은(는) 절대 경로로 적어 주세요.")
    path = path.resolve()
    temp = _temp_root()
    if path == temp or not _inside(path, temp):
        raise Rejected(f"{label}은(는) 시스템 임시 폴더({temp}) 안의 새 경로여야 합니다.")
    for root in _protected_roots():
        if _inside(path, root):
            raise Rejected(f"{label}이(가) 저장소·worktree 안입니다(data/, .demo/ 포함). 임시 폴더를 써 주세요.")
    if any(part.lower() == ".demo" for part in path.parts):
        raise Rejected(f"{label}에 .demo 경로는 쓸 수 없습니다.")
    if path.exists() or path.is_symlink():
        raise Rejected(f"{label}이(가) 이미 있습니다. 기존 자료를 쓰지 않으므로 새 경로를 주세요.")
    if not path.parent.is_dir():
        raise Rejected(f"{label}의 상위 폴더가 없습니다.")
    return path


def check_data_path(raw: str) -> Path:
    path = _check_temp_path(raw, "--data")
    current = os.environ.get("MOA_DATA_DIR")
    if current and current.strip():
        existing = Path(current.strip()).expanduser().resolve()
        if _inside(path, existing) or _inside(existing, path):
            raise Rejected("--data가 지금 설정된 MOA_DATA_DIR와 겹칩니다. 다른 서버의 자료 폴더는 쓰지 않습니다.")
    return path


def check_manifest_path(raw: str, data: Path) -> Path:
    path = _check_temp_path(raw, "--manifest")
    if path.suffix.lower() != ".json":
        raise Rejected("--manifest는 .json 파일 경로여야 합니다.")
    if _inside(path, data):
        raise Rejected("--manifest는 데이터 폴더 밖에 두어 주세요.")
    return path


def check_port(port: int) -> int:
    if port in RESERVED_PORTS:
        raise Rejected(f"{port}은(는) {RESERVED_PORTS[port]} 포트라 쓸 수 없습니다. 8771~8779의 시험 포트를 주세요.")
    if port not in TEST_PORTS:
        raise Rejected("시험 포트는 8771~8779만 쓸 수 있습니다(UI 드라이버가 받는 범위).")
    return port


# ---------- 명세 ----------


def load_fixture() -> dict[str, Any]:
    """명세를 읽기만 한다. 사진·거래 항목의 모양만 확인하고 기대값은 보지 않는다."""
    try:
        spec = json.loads(FIXTURE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise Rejected("F12 fixture 명세(tests/f12_calendar_fixture.json)를 읽지 못했습니다.") from None
    if not isinstance(spec, dict) or spec.get("fixture_id") != FIXTURE_ID or spec.get("synthetic") is not True:
        raise Rejected("F12 합성 fixture 명세가 아닙니다.")
    assets, trades = spec.get("assets"), spec.get("trades")
    if not isinstance(assets, list) or not isinstance(trades, list) or not assets or not trades:
        raise Rejected("명세에 사진·거래 목록이 없습니다.")
    for group, fields in (("assets", ASSET_FIELDS), ("trades", TRADE_FIELDS)):
        cases = []
        for item in spec[group]:
            if not isinstance(item, dict) or not isinstance(item.get("case"), str) or not item["case"]:
                raise Rejected(f"명세 {group}의 case가 비었습니다.")
            missing = [field for field in fields if field not in item]
            if missing:
                raise Rejected(f"명세 {item['case']}에 {', '.join(missing)} 항목이 없습니다.")
            cases.append(item["case"])
        if len(set(cases)) != len(cases):
            raise Rejected(f"명세 {group}의 case가 겹칩니다.")
    for item in assets:
        if not isinstance(item["upload_date"], str) or not DATE.fullmatch(item["upload_date"]):
            raise Rejected(f"명세 {item['case']}의 upload_date가 YYYY-MM-DD가 아닙니다.")
    for item in trades:
        if item["asset_id"] is not None:
            # 근거 사진이 있는 거래는 이 도구가 만들 수 없다(명세는 모두 직접 거래다).
            raise Rejected(f"명세 {item['case']}는 근거 사진이 있는 거래라 이 도구로 준비할 수 없습니다.")
    return spec


# ---------- 준비 ----------


def _prepare_environment(data: Path) -> None:
    """앱을 가져오기 전에: 기본 자료 폴더도 이 임시 폴더로, 자동 인식은 끔, 다른 서버 설정은 비운다."""
    os.environ["MOA_DATA_DIR"] = str(data)
    os.environ["MOA_OCR"] = "off"
    for name in ("MOA_ALLOWED_ORIGINS", "MOA_ALLOWED_HOSTS", "MOA_SECURE_COOKIE"):
        os.environ.pop(name, None)
    if str(REPO) not in sys.path:
        sys.path.insert(0, str(REPO))


def _image(index: int, case: str) -> bytes:
    from PIL import Image, ImageDraw

    image = Image.new("RGB", (480, 640), COLORS[index % len(COLORS)])
    draw = ImageDraw.Draw(image)
    draw.rectangle((24, 24, 456, 104), fill=(255, 255, 255))
    draw.text((40, 52), f"F12 synthetic {index + 1}: {case}", fill=(20, 20, 20))
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def _expect(response: Any, action: str) -> Any:
    if not response.is_success:
        # 응답의 오류 문구만 쓴다. 계정·비밀번호는 쓰지 않는다.
        try:
            body = response.json()
        except ValueError:
            body = None
        detail = body.get("detail") if isinstance(body, dict) else None
        suffix = f": {detail}" if isinstance(detail, str) and detail else ""
        raise Failed(f"{action} 실패(HTTP {response.status_code}){suffix}")
    return response.json()


def _client(data: Path) -> Any:
    from fastapi.testclient import TestClient

    from app.main import create_app

    # 이 프로세스 안의 앱(같은 기기로 본다). 서버를 띄우지 않고 포트도 열지 않는다. 주소는 기존 시험 도구와 같은 기본값.
    return TestClient(create_app(data_dir=data))


def provision(data: Path, spec: dict[str, Any], account: dict[str, str]) -> tuple[list[dict], list[dict]]:
    """처음 설정으로 합성 계정을 만들고, 명세의 사진·직접 거래를 공개 API로 만든다."""
    assets_out: list[dict[str, str]] = []
    trades_out: list[dict[str, str]] = []
    with _client(data) as client:
        _expect(client.post("/api/auth/setup", json=account), "합성 계정 만들기")
        for index, item in enumerate(spec["assets"]):
            metadata = {field: item[field] for field in ("dates", "instruments", "tags", "note")}
            body = _expect(
                client.post(
                    "/api/assets",
                    files=[("files", (f"f12-{index + 1}.png", _image(index, item["case"]), "image/png"))],
                    data={"metadata": json.dumps(metadata, ensure_ascii=False)},
                ),
                f"사진 올리기({item['case']})",
            )
            items = body.get("items") if isinstance(body, dict) else None
            if not isinstance(items, list) or len(items) != 1 or body.get("duplicates"):
                raise Failed(f"사진 올리기({item['case']})의 응답이 새 사진 한 장이 아닙니다.")
            assets_out.append({"case": item["case"], "id": str(items[0]["id"])})
        for item in spec["trades"]:
            trade = _expect(client.post("/api/trades", json={field: item[field] for field in TRADE_INPUT}), f"거래 만들기({item['case']})")
            trades_out.append({"case": item["case"], "id": str(trade["id"])})
        client.post("/api/auth/logout")
    return assets_out, trades_out


def set_upload_dates(data: Path, spec: dict[str, Any], assets_out: list[dict[str, str]]) -> None:
    """HTTP로는 과거 업로드 날짜를 만들 수 없으므로 방금 만든 사진의 업로드 시각 두 열만 명세 날짜로 고친다.
    uploaded_at은 그날 정오(한국 시간) = 03:00Z로 둔다. 다른 행·열은 건드리지 않는다."""
    from app.database import DATABASE_NAME

    path = data / DATABASE_NAME
    if not path.is_file():
        raise Failed("방금 만든 데이터베이스를 찾지 못했습니다.")
    ids = {entry["case"]: entry["id"] for entry in assets_out}
    with closing(sqlite3.connect(str(path), timeout=15, isolation_level=None)) as connection:
        connection.execute("BEGIN IMMEDIATE")
        try:
            for item in spec["assets"]:
                day = item["upload_date"]
                changed = connection.execute(
                    "UPDATE assets SET uploaded_at = ?, upload_date = ? WHERE id = ?",
                    (f"{day}T03:00:00Z", day, ids[item["case"]]),
                ).rowcount
                if changed != 1:
                    raise Failed(f"사진({item['case']})의 업로드 날짜를 정하지 못했습니다.")
            connection.execute("COMMIT")
        except BaseException:
            if connection.in_transaction:
                connection.execute("ROLLBACK")
            raise


def verify(data: Path, spec: dict[str, Any], account: dict[str, str],
           assets_out: list[dict[str, str]], trades_out: list[dict[str, str]]) -> None:
    """앱을 새로 열어 전체 개수와 명세 필드가 그대로인지 본다(UI 드라이버의 '준비 부족' 판정과 같은 범위)."""
    problems: list[str] = []
    with _client(data) as client:
        _expect(client.post("/api/auth/login", json=account), "합성 계정 로그인")
        pages = {
            "assets": _expect(client.get("/api/assets", params={"limit": 200}), "사진 목록 읽기"),
            "trades": _expect(client.get("/api/trades", params={"limit": 500}), "거래 목록 읽기"),
        }
        client.post("/api/auth/logout")
    made = {"assets": assets_out, "trades": trades_out}
    for group, fields in (("assets", ASSET_FIELDS), ("trades", TRADE_FIELDS)):
        page = pages[group] if isinstance(pages[group], dict) else {}
        items = page.get("items") if isinstance(page.get("items"), list) else []
        if page.get("total") != len(spec[group]):
            problems.append(f"{group} 전체 개수 {page.get('total')} (명세 {len(spec[group])})")
        by_id = {str(entry.get("id")): entry for entry in items if isinstance(entry, dict)}
        for item, entry in zip(spec[group], made[group]):
            found = by_id.get(entry["id"])
            if found is None:
                problems.append(f"{item['case']} 없음")
                continue
            for field in fields:
                if found.get(field, "(없음)") != item[field]:
                    problems.append(f"{item['case']}.{field}")
    if problems:
        raise Failed("준비 확인 실패: " + ", ".join(problems))


def write_manifest(path: Path, port: int, account: dict[str, str],
                   assets_out: list[dict[str, str]], trades_out: list[dict[str, str]]) -> None:
    manifest = {
        "fixture_id": FIXTURE_ID,
        "synthetic": True,
        "base": f"http://127.0.0.1:{port}",
        "account": account,
        "assets": assets_out,
        "trades": trades_out,
    }
    # 'x': 이미 있는 파일은 덮어쓰지 않는다. 쓰다가 실패하면 이 도구가 만든 반쯤 쓴 파일만 지운다.
    handle = open(path, "x", encoding="utf-8")
    try:
        with handle:
            json.dump(manifest, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
    except BaseException:
        path.unlink(missing_ok=True)
        raise


def _remove_created(path: Path) -> None:
    """이 도구가 만든 임시 데이터 폴더만 지운다."""
    temp = _temp_root()
    if path != temp and _inside(path, temp) and path.is_dir():
        gc.collect()  # Windows에서 SQLite 파일 핸들이 남아 지우지 못하는 일을 줄인다
        shutil.rmtree(path, ignore_errors=True)


# ---------- 실행 ----------


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="prepare_f12_fixture.py",
        description="F12 달력 UI 검증용 합성 fixture를 새 임시 데이터 폴더에 준비한다(시험 전용, 서버를 띄우지 않음).",
        allow_abbrev=False,
    )
    parser.add_argument("--data", required=True, help="아직 없는 새 임시 데이터 폴더(시스템 임시 폴더 안)")
    parser.add_argument("--manifest", required=True, help="아직 없는 새 manifest .json 경로(시스템 임시 폴더 안, Git 밖)")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help="시험 서버 포트(8771~8779, 기본 8774)")
    return parser


def _scrub(text: str, secrets_seen: list[str]) -> str:
    """오류 문구에 합성 비밀번호·계정 이름이 섞여도 찍지 않는다."""
    for value in secrets_seen:
        if value:
            text = text.replace(value, "***")
    return text[:300]


def main(argv: list[str] | None = None) -> int:
    created: Path | None = None
    secrets_seen: list[str] = []
    try:
        args = _parser().parse_args(argv)
        port = check_port(args.port)
        data = check_data_path(args.data)
        manifest = check_manifest_path(args.manifest, data)
        spec = load_fixture()
        account = {"username": f"f12-test-{secrets.token_hex(4)}", "password": secrets.token_urlsafe(24)}
        secrets_seen.extend(account.values())
        _prepare_environment(data)
        data.mkdir()  # 상위가 있고 경로가 없음을 확인했다. 그사이 생겼으면 여기서 멈춘다(남의 폴더는 지우지 않는다)
        created = data
        assets_out, trades_out = provision(data, spec, account)
        set_upload_dates(data, spec, assets_out)
        verify(data, spec, account, assets_out, trades_out)
        write_manifest(manifest, port, account, assets_out, trades_out)
    except Rejected as error:
        print(f"거절했습니다: {error}", file=sys.stderr)
        return EXIT_REJECTED
    except KeyboardInterrupt:
        if created is not None:
            _remove_created(created)
        print("중단했습니다. 만든 임시 폴더는 지웠고 manifest는 쓰지 않았습니다.", file=sys.stderr)
        return EXIT_FAILED
    except Exception as error:  # 준비 실패: 이 도구가 만든 폴더만 지우고 manifest는 쓰지 않는다
        if created is not None:
            _remove_created(created)
        reason = str(error) if isinstance(error, Failed) else f"{type(error).__name__}: {error}"
        print(
            "F12 fixture를 준비하지 못했습니다. 만든 임시 폴더는 지웠고 manifest는 쓰지 않았습니다: "
            + _scrub(reason, secrets_seen),
            file=sys.stderr,
        )
        return EXIT_FAILED
    print("F12 합성 fixture를 준비했습니다(합성 계정 1개, 비밀번호는 manifest에만 있습니다).")
    print(f"- 데이터 폴더: {data}")
    print(f"- manifest: {manifest}")
    print(f"- 사진 {len(assets_out)}장, 직접 거래 {len(trades_out)}건, 시험 출처 http://127.0.0.1:{port}")
    print("다음(실행 슬롯): 이 데이터 폴더를 MOA_DATA_DIR로, MOA_OCR=off로 시험 서버를 띄우고 UI 드라이버를 실행한다.")
    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main())
