"""인식한 글자에서 제안값(suggested)을 만든다.

화면의 낱말과 형식만 본다. 수량·금액·손익 같은 숫자는 해석하지 않고, 사전에 없는 종목명은 만들지 않는다.
"""

from __future__ import annotations

import logging
import re
import threading
import unicodedata
from collections.abc import Iterable
from datetime import date
from pathlib import Path
from typing import Any

from .config import MAX_TEXT_LENGTH, NAMES_FILE
from .metadata import MAX_DATES, MAX_NAMES, _choice, name_key

logger = logging.getLogger("moa")

MAX_CANDIDATES = 20
EARLIEST = date(2000, 1, 1)

# ── 본문 ──────────────────────────────────────────────────────────────


def clean_text(raw: str) -> str:
    """줄마다 앞뒤 공백을 지우고 빈 줄을 뺀다. 20000자를 넘으면 자른다(사용자 입력이 아니므로)."""
    text = unicodedata.normalize("NFC", raw)
    lines = []
    for line in text.splitlines():
        line = "".join(" " if unicodedata.category(ch) == "Cc" else ch for ch in line).strip()
        if line:
            lines.append(line)
    return "\n".join(lines)[:MAX_TEXT_LENGTH]


# ── 날짜 ──────────────────────────────────────────────────────────────

# 연도가 드러난 날짜. 숫자·소수점·쉼표 한가운데(금액, 계좌번호)에서 잘라 읽지 않게 앞뒤를 막는다.
_NOT_AFTER_NUMBER = r"(?<![0-9.,/\-+])"
_YEAR_DATES = (
    # 네 자리 연도는 "2026.01.01-2026.02.02" 같은 기간 표기의 뒤쪽도 읽도록 - 뒤를 허용한다.
    re.compile(
        r"(?<![0-9.,])(?P<y>[0-9]{4})[ ]?(?P<sep>[./-])[ ]?(?P<m>[0-9]{1,2})[ ]?(?P=sep)[ ]?(?P<d>[0-9]{1,2})"
        r"(?![0-9]|(?P=sep)[0-9])"
    ),
    re.compile(r"(?<![0-9.,])(?P<y>[0-9]{4})\s*년\s*(?P<m>[0-9]{1,2})\s*월\s*(?P<d>[0-9]{1,2})\s*일"),
    # 두 자리 연도(YY.MM.DD 등)는 오인이 쉬워 모두 두 자리이고 사이에 공백이 없을 때만.
    re.compile(
        _NOT_AFTER_NUMBER + r"(?P<yy>[0-9]{2})(?P<sep>[./-])(?P<m>[0-9]{2})(?P=sep)(?P<d>[0-9]{2})"
        r"(?![0-9]|(?P=sep)[0-9])"
    ),
)
# 연도 없는 날짜(후보만). 소수·백분율·분수 꼴 숫자 한가운데는 피한다.
_YEARLESS_DATES = (
    re.compile(_NOT_AFTER_NUMBER + r"(?P<m>[0-9]{1,2})[ ]?/[ ]?(?P<d>[0-9]{1,2})(?![0-9]|[ ]?/[ ]?[0-9]|[.,%])"),
    re.compile(_NOT_AFTER_NUMBER + r"(?P<m>[0-9]{2})\.(?P<d>[0-9]{2})(?![0-9]|[.,%]|\s?%)"),
    re.compile(r"(?<![0-9])(?P<m>[0-9]{1,2})\s*월\s*(?P<d>[0-9]{1,2})\s*일"),
)


def _real_date(year: int, month: int, day: int) -> date | None:
    try:
        return date(year, month, day)
    except ValueError:
        return None


def _nearest_past(month: int, day: int, upload_date: date) -> date | None:
    """업로드일과 같거나 이전인 가장 가까운 해의 그 날짜(2월 29일이면 윤년까지 거슬러 간다)."""
    for year in range(upload_date.year, upload_date.year - 9, -1):
        found = _real_date(year, month, day)
        if found is not None and found <= upload_date:
            return found
    return None


def find_dates(text: str, upload_date: date, known: Iterable[str] = ()) -> tuple[list[str], list[dict[str, str]]]:
    """(연도가 드러난 날짜, 연도 없는 날짜 후보)."""
    found: set[date] = set()
    masked = list(text)
    for pattern in _YEAR_DATES:
        for match in pattern.finditer(text):
            year = int(match["y"]) if "y" in match.groupdict() and match["y"] else 2000 + int(match["yy"])
            day = _real_date(year, int(match["m"]), int(match["d"]))
            # 연도가 있는 날짜로 읽은 자리는 후보에서 다시 읽지 않는다(맞든 버려지든).
            masked[match.start():match.end()] = " " * (match.end() - match.start())
            if day is not None and EARLIEST <= day <= upload_date:
                found.add(day)
    dates = [day.isoformat() for day in sorted(found)][:MAX_DATES]

    skip = set(dates) | set(known)
    candidates: list[dict[str, str]] = []
    seen: set[str] = set()
    rest = "".join(masked)
    hits: list[tuple[int, str, int, int]] = []
    for pattern in _YEARLESS_DATES:
        for match in pattern.finditer(rest):
            hits.append((match.start(), match.group(0), int(match["m"]), int(match["d"])))
    for _start, raw, month, day in sorted(hits):
        resolved = _nearest_past(month, day, upload_date)
        if resolved is None or resolved < EARLIEST:
            continue
        iso = resolved.isoformat()
        if iso in skip or iso in seen:
            continue
        seen.add(iso)
        shown = f"{month}월 {day}일" if "월" in raw else re.sub(r"\s+", "", raw)
        candidates.append({"text": shown, "date": iso})
        if len(candidates) >= MAX_CANDIDATES:
            break
    return dates, candidates


# ── 종목 ──────────────────────────────────────────────────────────────


def _is_broker(kind: str, display: str) -> bool:
    """상장 증권사(…증권). 증권사 앱 화면의 머리글·계좌 이름·체결 알림에 늘 보여서 사전 대조에서 뺀다.
    'KODEX 증권' 같은 ETF는 해당하지 않는다. 사용자가 DB에 넣은 이름이면 그때는 대조한다."""
    return kind == "stock" and display.endswith("증권")


class NameDictionary:
    """이름 키(대소문자·공백 무시) → 대표 표기. 별칭도 대표 표기로 이어진다."""

    def __init__(self, names: dict[str, str]) -> None:
        self.names = names

    @classmethod
    def load(cls, path: Path) -> NameDictionary:
        names: dict[str, str] = {}
        aliases: list[tuple[str, str]] = []
        try:
            with open(path, encoding="utf-8") as handle:
                for line in handle:
                    if line.startswith("#") or not line.strip():
                        continue
                    parts = line.rstrip("\n").split("\t")
                    if len(parts) < 4 or not parts[3].strip():
                        continue
                    display = " ".join(unicodedata.normalize("NFC", parts[3]).split())
                    if _is_broker(parts[2], display):
                        continue
                    names.setdefault(name_key(display), display)
                    if len(parts) > 4:
                        aliases.extend((alias, display) for alias in parts[4].split("|") if alias.strip())
        except OSError:
            logger.warning("종목명 사전을 읽지 못했습니다. DB에 있는 종목명만 대조합니다.")
            return cls({})
        for alias, display in aliases:
            names.setdefault(name_key(alias), display)
        return cls(names)


_dictionary_lock = threading.Lock()
_dictionary: NameDictionary | None = None


def default_dictionary() -> NameDictionary:
    global _dictionary
    with _dictionary_lock:
        if _dictionary is None:
            _dictionary = NameDictionary.load(NAMES_FILE)
        return _dictionary


def _compact(text: str) -> tuple[str, list[int]]:
    """공백을 지우고 대소문자를 접은 글자열과, 각 글자가 원래 글자열의 어디였는지."""
    chars: list[str] = []
    origin: list[int] = []
    for index, ch in enumerate(text):
        if ch == "\n":
            # 줄을 넘어 이름을 잇지 않는다.
            chars.append("\n")
            origin.append(index)
        elif not ch.isspace():
            for folded in ch.casefold():
                chars.append(folded)
                origin.append(index)
    return "".join(chars), origin


def _stands_alone(text: str, first: int, last: int) -> bool:
    """두 글자 이하 이름: 원문에서 붙어 있고, 앞뒤가 글자·숫자가 아니어야 한다."""
    if any(ch.isspace() for ch in text[first:last + 1]):
        return False
    before = text[first - 1] if first > 0 else ""
    after = text[last + 1] if last + 1 < len(text) else ""
    return not before.isalnum() and not after.isalnum()


def _script(ch: str) -> str:
    if "가" <= ch <= "힣":
        return "hangul"
    if ch.isascii() and ch.isalpha():
        return "latin"
    return ""


def _starts_word(text: str, first: int) -> bool:
    """세 글자 이상 이름: 같은 문자 종류의 글자 바로 뒤에서 시작하면 낱말 중간이다.
    ('SK하이닉스'의 SK를 잘못 읽었을 때 남은 '하이닉스' 속 '이닉스'를 다른 종목으로 잡지 않는다.)"""
    if first == 0:
        return True
    script = _script(text[first])
    return not script or _script(text[first - 1]) != script


_ETF_PREFIX = "TIGER 미국S&P500"
_ETF_OCR_PREFIX = "TIGER O|2S&P500"


def _fixed_ocr_aliases(dictionary: NameDictionary, names: dict[str, str]) -> set[str]:
    """사전에 실재하는 ETF 계열에만 확인된 오독을 추가한다. TSV의 | 구분자는 그대로 둔다."""
    aliases: set[str] = set()
    for display in dictionary.names.values():
        if not display.startswith(_ETF_PREFIX):
            continue
        key = name_key(_ETF_OCR_PREFIX + display[len(_ETF_PREFIX):])
        aliases.add(key)
        if key not in names:
            names[key] = names.get(name_key(display), display)
    return aliases


def _alias_ends_here(text: str, last: int) -> bool:
    """고정 오독 뒤의 미등록 상품명·괄호·잘린 말줄임을 기본 상품으로 읽지 않는다."""
    tail = text[last + 1:]
    if not tail or tail[0].isspace():
        return True
    if tail.startswith(("..", "…", "⋯")):
        return False
    # 문장 구분 기호만 허용한다. 붙어 있는 글자·숫자·괄호 등은 상품명의 연장으로 본다.
    remainder = tail.lstrip(",;:，；：.!?\"'”’")
    return not remainder or remainder[0].isspace()


def find_instruments(text: str, dictionary: NameDictionary, db_names: Iterable[str] = ()) -> list[str]:
    names = dict(dictionary.names)
    db_display: dict[str, str] = {}
    # DB에 이미 있는 이름이 같은 키의 사전 표기보다 앞선다(먼저 저장된 표기 유지).
    for name in db_names:
        key = name_key(name)
        if key:
            names[key] = name
            db_display[key] = name
    fixed_aliases = _fixed_ocr_aliases(dictionary, names)
    text = unicodedata.normalize("NFC", text)
    compact, origin = _compact(text)
    claimed = [False] * len(compact)
    first_seen: dict[str, int] = {}
    displays: dict[str, str] = {}
    # 긴 이름부터 자리를 차지한다("삼성전자우" 안의 "삼성전자"는 따로 잡지 않는다).
    for key in sorted(names, key=lambda k: (-len(k), k)):
        start = compact.find(key)
        while start != -1:
            end = start + len(key)
            if not any(claimed[start:end]) and (
                _starts_word(text, origin[start])
                if len(key) > 2
                else _stands_alone(text, origin[start], origin[end - 1])
            ) and (key not in fixed_aliases or _alias_ends_here(text, origin[end - 1])):
                for index in range(start, end):
                    claimed[index] = True
                display_key = name_key(names[key])
                displays[display_key] = db_display.get(display_key, names[key])
                first_seen[display_key] = min(first_seen.get(display_key, start), start)
            start = compact.find(key, start + 1)
    ordered = sorted(first_seen, key=first_seen.__getitem__)
    return [displays[key] for key in ordered][:MAX_NAMES]


# ── 자료 유형과 매수·매도 ─────────────────────────────────────────────

# 화면에 보이는 낱말(공백을 지운 글자열에서 센다). 손익 낱말은 표 머리글보다 드물어 무겁게 센다.
_KIND_WORDS = {
    "profit": (("실현손익", "매매손익", "매매차익", "실현수익", "실현차익"), 3),
    "holdings": (
        (
            "잔고", "보유수량", "보유종목", "보유상품", "보유현황", "평가금액", "평가손익",
            "매입금액", "매입단가", "순자산", "예수금", "국내주식", "해외주식",
        ),
        1,
    ),
    "trade": (("체결", "거래내역", "매매내역", "주문내역"), 1),
}
# 낱말로 따로 선 매수·매도("매수", "2주 매수"). "평균매수단가" 같은 합성어 안의 것은 세지 않는다.
_SIDE_WORD = re.compile(r"(?<![가-힣])(매수|매도)(?![가-힣])")


def classify(text: str) -> str:
    compact = "".join(text.split())
    scores = {kind: sum(compact.count(word) for word in words) * weight for kind, (words, weight) in _KIND_WORDS.items()}
    if _SIDE_WORD.search(text):
        scores["trade"] += 1
    ranked = sorted(scores.items(), key=lambda item: item[1], reverse=True)
    best, score = ranked[0]
    if score == 0 or score == ranked[1][1]:
        return "other"
    return best


def find_side(text: str) -> str:
    words = {match.group(1) for match in _SIDE_WORD.finditer(text)}
    if words == {"매수", "매도"}:
        return "both"
    if words == {"매수"}:
        return "buy"
    if words == {"매도"}:
        return "sell"
    return "none"


# ── 모두 모아서 ───────────────────────────────────────────────────────


def suggest(
    raw_text: str,
    upload_date: date,
    *,
    dictionary: NameDictionary,
    db_names: Iterable[str] = (),
    known_dates: Iterable[str] = (),
) -> dict[str, Any]:
    text = clean_text(raw_text)
    dates, candidates = find_dates(text, upload_date, known_dates)
    kind = classify(text)
    return {
        "kind": kind,
        "side": find_side(text) if kind == "trade" else "none",
        "dates": dates,
        "date_candidates": candidates,
        "instruments": find_instruments(text, dictionary, db_names),
        "text": text,
    }


# ── 종목 지도: 이름 → 시장·구분 ──────────────────────────────────────
# 자동 인식용 사전(NameDictionary)과 같은 파일·같은 정규화(대소문자·공백 무시, 별칭 포함)를 쓴다.
# 다만 지도는 묶음만 정하므로 증권사 종목도 넣는다(자동 인식에서만 뺀다).

_market_lock = threading.Lock()
_markets: dict[str, tuple[str, str]] | None = None


def _load_markets(path: Path) -> dict[str, tuple[str, str]]:
    found: dict[str, tuple[str, str]] = {}
    aliases: list[tuple[str, tuple[str, str]]] = []
    try:
        with open(path, encoding="utf-8") as handle:
            for line in handle:
                if line.startswith("#") or not line.strip():
                    continue
                parts = line.rstrip("\n").split("\t")
                if len(parts) < 4 or not parts[3].strip():
                    continue
                entry = (parts[1].strip(), parts[2].strip())
                display = " ".join(unicodedata.normalize("NFC", parts[3]).split())
                found.setdefault(name_key(display), entry)
                if len(parts) > 4:
                    aliases.extend((alias, entry) for alias in parts[4].split("|") if alias.strip())
    except OSError:
        logger.warning("종목명 사전을 읽지 못했습니다. 종목 지도의 시장 묶음은 모두 '기타'가 됩니다.")
        return {}
    for alias, entry in aliases:
        found.setdefault(name_key(alias), entry)
    return found


def market_of(name: str) -> tuple[str, str] | None:
    """종목명 사전의 (시장, 구분). 예: ("KOSPI", "stock"), ("KOSPI", "etf"). 사전에 없으면 None."""
    global _markets
    with _market_lock:
        if _markets is None:
            _markets = _load_markets(NAMES_FILE)
        markets = _markets
    return markets.get(name_key(name))


# ── 종목 구분: 개별주·ETF (계약 F23) ─────────────────────────────────
# 사전에 있으면 사전의 구분 열(stock|etf)을 따른다(market_of와 같은 대조). 사전에 없으면 아래 규칙만 본다(네트워크 없음).
#  1. 이름에 ETF·ETN 글자가 있다(대소문자 무시, 앞뒤가 영문자가 아닐 때만: 'Vietnam'의 etn은 아니다).
#  2. 첫 낱말이 사전 ETF 이름들의 첫 낱말(운용사 상표: KODEX·TIGER 같은 것)과 같다(대소문자 무시).
#  3. 영문·숫자로만 된 상표는 띄어 쓰지 않은 이름도 본다. 네 글자 이상 상표는 바로 뒤가 영문자가 아니면('KODEX200',
#     'TIGER미국…'), 세 글자 이하 상표(ACE·SOL·BNK·DS 같은 것)는 바로 뒤가 숫자일 때만('ACE200') ETF로 본다.
#     짧은 상표 뒤에 한글이 붙은 이름은 개별주에도 흔하기 때문이다(사전에도 있다). 한글 상표는 띄어 쓴 첫 낱말일 때만 본다.
# ETN은 ETF 쪽에 넣는다. 그 밖은 stock이다. 사전 파일은 바꾸지 않는다.

CATEGORIES = ("stock", "etf")
_ETF_MARK = re.compile(r"(?<![a-z])et[fn](?![a-z])", re.IGNORECASE)
_brand_lock = threading.Lock()
_brands: tuple[frozenset[str], tuple[str, ...]] | None = None


def _load_brands(path: Path) -> tuple[frozenset[str], tuple[str, ...]]:
    """사전 ETF 이름들의 첫 낱말(NFKC·소문자). 둘째 값은 영문·숫자로만 된 상표(긴 것부터)."""
    brands: set[str] = set()
    try:
        with open(path, encoding="utf-8") as handle:
            for line in handle:
                if line.startswith("#") or not line.strip():
                    continue
                parts = line.rstrip("\n").split("\t")
                if len(parts) < 4 or parts[2].strip() != "etf":
                    continue
                words = unicodedata.normalize("NFKC", parts[3]).split()
                if words:
                    brands.add(words[0].casefold())
    except OSError:
        return frozenset(), ()
    latin = tuple(sorted((b for b in brands if b.isascii() and b.isalnum()), key=len, reverse=True))
    return frozenset(brands), latin


def _etf_brands() -> tuple[frozenset[str], tuple[str, ...]]:
    global _brands
    with _brand_lock:
        if _brands is None:
            _brands = _load_brands(NAMES_FILE)
        return _brands


def category_of(name: str) -> str:
    """종목 구분 "stock" | "etf"(계약 F23). 사전 → ETF·ETN 글자 → 상표 순서로 본다."""
    found = market_of(name)
    if found is not None:
        return "etf" if found[1] == "etf" else "stock"
    return rule_category(name)


def rule_category(name: str) -> str:
    """사전에 없는 이름의 구분(규칙 1~3만)."""
    text = " ".join(unicodedata.normalize("NFKC", name).split())
    if not text:
        return "stock"
    if _ETF_MARK.search(text):
        return "etf"
    brands, latin = _etf_brands()
    folded = text.casefold()
    if folded.split(" ")[0] in brands:
        return "etf"
    for brand in latin:
        if folded.startswith(brand):
            following = folded[len(brand):len(brand) + 1]
            if not following:
                return "etf"
            if len(brand) >= 4 and not ("a" <= following <= "z"):
                return "etf"
            if len(brand) < 4 and following.isascii() and following.isdigit():
                return "etf"
    return "stock"


def parse_category(params: Any) -> str | None:
    """쿼리 category=stock|etf. 보내지 않았거나 빈 값이면 None(전체, 다른 쿼리와 같은 규칙), 모르는 값은 422."""
    return _choice(params, "category", CATEGORIES, "종목 구분(category)")
