"""엔진별 인식 글자를 앱의 기존 해석 경로에 넣어 숫자 지표를 낸다(F21).

    python -B tests/ocr_eval/score.py [엔진 ...]     (기본: WORK 아래 metrics.json이 있는 엔진 전부)

앱 경로(app/analysis.py와 같음): suggest(글자, 업로드 날짜, 사전, db_names=[]) → 유형·날짜·종목·매수/매도.
유형이 trade일 때만 trade_rows.read_trades(정리된 글자, …, screen_instruments=제안 종목) → 거래(숫자 일치 검사 통과)와 skipped.
- 거래 행 = 거래 + skipped(날짜로 시작하고 매수·매도나 숫자 둘 이상이 있는 행), 숫자 일치 행 = 거래, 읽지 못한 행 = skipped.
- 참고로 유형을 trade로 정했다고 치고 읽은 값(forced_*)도 낸다(사용자가 유형을 고치면 앱이 그렇게 읽는다).
RapidOCR는 상자를 줄로 묶어 글자를 만든다: A = 세로 중심이 줄 중심에서 상자 높이 중앙값의 0.5배 안, B = 세로 겹침이 작은 쪽 높이의 50% 이상.
엔진 사이 일치: 앱 경로 거래끼리 (1) 행 키(날짜|구분|순번)로 짝지어 수량·단가·금액이 모두 같은 비율 (2) 순서로 짝지어 날짜·구분·수량·단가·금액이
모두 같은 비율 (3) 다섯 값 묶음의 교집합 ÷ 합집합. 값은 출력하지 않는다.
결과: WORK/score.json(숫자·참거짓·유형 이름만). 화면에는 표만.
"""

from __future__ import annotations

import re
import statistics
import sys
from collections import Counter
from itertools import combinations

from common import UPLOAD_DATE, WORK, captures, read_json, stdout_utf8, use_app, write_json


def _span(box):
    ys = [p[1] for p in box]
    xs = [p[0] for p in box]
    return min(ys), max(ys), min(xs)


def group_center(items) -> str:
    if not items:
        return ""
    spans = [(*_span(i["box"]), i["text"]) for i in items]
    height = statistics.median([b - t for t, b, _, _ in spans]) or 1
    lines: list[dict] = []
    for top, bottom, left, text in sorted(spans, key=lambda s: (s[0] + s[1]) / 2):
        cy = (top + bottom) / 2
        if lines and abs(cy - lines[-1]["cy"]) <= 0.5 * height:
            line = lines[-1]
            line["cells"].append((left, text))
            line["cy"] = (line["cy"] * (len(line["cells"]) - 1) + cy) / len(line["cells"])
        else:
            lines.append({"cy": cy, "cells": [(left, text)]})
    return "\n".join(" ".join(t for _, t in sorted(line["cells"])) for line in lines)


def group_overlap(items) -> str:
    if not items:
        return ""
    spans = sorted(((*_span(i["box"]), i["text"]) for i in items), key=lambda s: s[0])
    lines: list[dict] = []
    for top, bottom, left, text in spans:
        placed = False
        for line in reversed(lines[-3:]):
            overlap = min(bottom, line["bottom"]) - max(top, line["top"])
            if overlap >= 0.5 * min(bottom - top, line["bottom"] - line["top"]):
                line["cells"].append((left, text))
                line["top"], line["bottom"] = min(line["top"], top), max(line["bottom"], bottom)
                placed = True
                break
        if not placed:
            lines.append({"top": top, "bottom": bottom, "cells": [(left, text)]})
    lines.sort(key=lambda line: line["top"])
    return "\n".join(" ".join(t for _, t in sorted(line["cells"])) for line in lines)


def texts_of(engine: str) -> dict[str, str]:
    """엔진 이름 → {장 id: 글자}. rapid_v5_a/_b는 같은 인식 결과를 두 방식으로 묶는다."""
    if engine.startswith("rapid_v5"):
        how = group_overlap if engine.endswith("_b") else group_center
        return {key: how(read_json(WORK / "rapid_v5" / f"{key}.json")) for key, _ in captures() if (WORK / "rapid_v5" / f"{key}.json").exists()}
    return {key: (WORK / engine / f"{key}.txt").read_text(encoding="utf-8") for key, _ in captures() if (WORK / engine / f"{key}.txt").exists()}


def evaluate(text: str, suggest, trade_rows, dictionary) -> dict:
    s = suggest(text, UPLOAD_DATE, dictionary=dictionary, db_names=[])
    def read():
        return trade_rows.read_trades(s["text"], UPLOAD_DATE, screen_instruments=s["instruments"], dictionary=dictionary, db_names=[])
    forced = read()
    app_read = forced if s["kind"] == "trade" else trade_rows.ReadRows([], 0)
    rows = [(t["date"], t["side"], t["quantity"], t["price"], t["amount"]) for t in app_read.trades]
    keyed = {t["row_key"]: (t["quantity"], t["price"], t["amount"]) for t in app_read.trades}
    tokens = s["text"].split()
    number_tokens = Counter(t for t in tokens if _NUMBERISH.fullmatch(t))
    # 엔진 사이 숫자 비교는 띄어쓰기와 무관하게 글자 안의 숫자 덩어리(숫자·쉼표·마침표 묶음)로 한다(단위가 붙은 조각도 셈).
    numbers = Counter(_DIGITS.findall(s["text"]))
    hangul = sum(1 for t in tokens if any("가" <= ch <= "힣" for ch in t))
    return {
        "kind": s["kind"], "has_date": bool(s["dates"]), "has_instrument": bool(s["instruments"]), "side": s["side"],
        "rows_total": len(app_read.trades) + app_read.skipped, "rows_ok": len(app_read.trades), "rows_skipped": app_read.skipped,
        "rows_ok_with_instrument": sum(1 for t in app_read.trades if t["instrument"]),
        "rows_ok_with_pnl": sum(1 for t in app_read.trades if t["realized_pnl"] is not None),
        "forced_ok": len(forced.trades), "forced_skipped": forced.skipped,
        "tokens": len(tokens), "number_tokens": sum(numbers.values()), "hangul_tokens": hangul,
        # 숫자 꼴 점검(정답 없이 볼 수 있는 오인식 신호): 숫자만으로 된 조각 중 쉼표 자리가 맞는 정수·소수·%·괄호가 아닌 것.
        "number_malformed": sum(n for t, n in number_tokens.items() if not _WELL_FORMED.fullmatch(t)),
        "_rows": rows, "_keyed": keyed, "_dates": s["dates"][:1], "_instruments": sorted(s["instruments"]),
        "_numbers": numbers, "_tokens": Counter(tokens), "_trades": app_read.trades,
    }


_NUMBERISH = re.compile(r"[+-]?[0-9][0-9,.]*%?|\(?[+-]?[0-9][0-9,.]*%?\)?")
_DIGITS = re.compile(r"[0-9](?:[0-9,.]*[0-9])?")
# 바른 꼴: 0 또는 쉼표 세 자리 묶음의 정수(소수점 아래 선택), 앞 부호·뒤 %·괄호 선택. 날짜(2026.01.29)·시각 같은 마침표 묶음도 바른 꼴로 본다.
_WELL_FORMED = re.compile(r"\(?[+-]?(?:0|[1-9][0-9]{0,2}(?:,[0-9]{3})*|[0-9]+)(?:\.[0-9]+)?%?\)?|[0-9]{2,4}(?:\.[0-9]{1,2}){1,2}")


def truth_rows() -> dict[str, list[dict]]:
    """B4·R4 때 사람이 화면을 보고 옮긴 정답표(Git 밖, 25건). 있으면 장 id별로 읽는다. 값은 출력하지 않고 일치 수만 낸다.
    F21 지시는 정답표를 새로 만들지 않는다는 것이고, 이것은 이미 있는 표다."""
    import hashlib
    import os
    from pathlib import Path

    path = Path(os.environ.get("MOA_F21_TRUTH", r"D:\project\maemae-moa-claude\.demo\trades_truth.json"))
    if not path.exists():
        return {}
    out: dict[str, list[dict]] = {}
    for row in read_json(path):
        out.setdefault(hashlib.sha256(row["file"].encode("utf-8")).hexdigest()[:8], []).append(row)
    return out


def against_truth(per: dict[str, dict], truth: dict[str, list[dict]]) -> dict:
    norm = lambda name: "".join((name or "").split()).casefold()  # noqa: E731
    matched = matched_inst = pnl_ok = pnl_truth = extra = missing = 0
    for key, rows in truth.items():
        got = per.get(key, {"_trades": []})["_trades"]
        want = Counter((r["date"], r["side"], r["quantity"], r["price"], r["amount"]) for r in rows)
        have = Counter((t["date"], t["side"], t["quantity"], t["price"], t["amount"]) for t in got)
        both = want & have
        matched += sum(both.values())
        extra += sum((have - want).values())
        missing += sum((want - have).values())
        want_i = Counter((r["date"], r["side"], r["quantity"], r["price"], r["amount"], norm(r["instrument"])) for r in rows)
        have_i = Counter((t["date"], t["side"], t["quantity"], t["price"], t["amount"], norm(t["instrument"])) for t in got)
        matched_inst += sum((want_i & have_i).values())
        want_p = Counter((r["date"], r["side"], r["amount"], r["realized_pnl"]) for r in rows if r["realized_pnl"] is not None)
        have_p = Counter((t["date"], t["side"], t["amount"], t["realized_pnl"]) for t in got if t["realized_pnl"] is not None)
        pnl_truth += sum(want_p.values())
        pnl_ok += sum((want_p & have_p).values())
    extra += sum(len(v["_trades"]) for k, v in per.items() if k not in truth)
    return {"truth_rows": sum(len(v) for v in truth.values()), "matched": matched, "matched_with_instrument": matched_inst,
            "missing": missing, "extra": extra, "pnl_truth": pnl_truth, "pnl_matched": pnl_ok}


def agreement(a: dict, b: dict) -> dict:
    key_pairs = key_same = pos_pairs = pos_same = inter = union = kind_same = date_same = inst_same = both = 0
    # 글자 일치(정답이 아니라 두 엔진이 같은 것을 읽었는지): 숫자 조각·모든 조각의 교집합 ÷ 합집합, 거래 화면과 그 밖으로 나눔
    text = {group: {"num_i": 0, "num_u": 0, "tok_i": 0, "tok_u": 0} for group in ("trade", "other")}
    for key in sorted(set(a) & set(b)):
        x, y = a[key], b[key]
        both += 1
        group = text["trade" if x["kind"] == "trade" else "other"]
        group["num_i"] += sum((x["_numbers"] & y["_numbers"]).values())
        group["num_u"] += sum((x["_numbers"] | y["_numbers"]).values())
        group["tok_i"] += sum((x["_tokens"] & y["_tokens"]).values())
        group["tok_u"] += sum((x["_tokens"] | y["_tokens"]).values())
        kind_same += x["kind"] == y["kind"]
        date_same += x["_dates"] == y["_dates"]
        inst_same += x["_instruments"] == y["_instruments"]
        common_keys = set(x["_keyed"]) & set(y["_keyed"])
        key_pairs += len(common_keys)
        key_same += sum(1 for k in common_keys if x["_keyed"][k] == y["_keyed"][k])
        for r1, r2 in zip(x["_rows"], y["_rows"]):
            pos_pairs += 1
            pos_same += r1 == r2
        c1, c2 = Counter(x["_rows"]), Counter(y["_rows"])
        inter += sum((c1 & c2).values())
        union += sum((c1 | c2).values())
    ratio = lambda n, d: round(n / d, 3) if d else None  # noqa: E731
    return {"images": both, "kind_same": kind_same, "first_date_same": date_same, "instruments_same": inst_same,
            "key_pairs": key_pairs, "key_same": key_same, "key_ratio": ratio(key_same, key_pairs),
            "pos_pairs": pos_pairs, "pos_same": pos_same, "pos_ratio": ratio(pos_same, pos_pairs),
            "rows_intersection": inter, "rows_union": union, "jaccard": ratio(inter, union),
            "text": {g: {"numbers": ratio(v["num_i"], v["num_u"]), "tokens": ratio(v["tok_i"], v["tok_u"]), "number_union": v["num_u"]}
                     for g, v in text.items()}}


def main() -> None:
    stdout_utf8()
    use_app()
    from app import trade_rows
    from app.suggest import default_dictionary, suggest

    dictionary = default_dictionary()
    engines = sys.argv[1:] or [p.name for p in sorted(WORK.iterdir()) if (p / "metrics.json").exists()]
    if "rapid_v5" in engines:
        engines = [e for e in engines if e != "rapid_v5"] + ["rapid_v5_a", "rapid_v5_b"]
    results: dict[str, dict[str, dict]] = {}
    for engine in engines:
        results[engine] = {key: evaluate(text, suggest, trade_rows, dictionary) for key, text in texts_of(engine).items()}
    summary = {}
    for engine, per in results.items():
        values = list(per.values())
        summary[engine] = {
            "images": len(values), "kinds": dict(Counter(v["kind"] for v in values)),
            "date_images": sum(v["has_date"] for v in values), "instrument_images": sum(v["has_instrument"] for v in values),
            "rows_total": sum(v["rows_total"] for v in values), "rows_ok": sum(v["rows_ok"] for v in values),
            "rows_skipped": sum(v["rows_skipped"] for v in values), "images_with_ok_row": sum(v["rows_ok"] > 0 for v in values),
            "rows_ok_with_instrument": sum(v["rows_ok_with_instrument"] for v in values),
            "rows_ok_with_pnl": sum(v["rows_ok_with_pnl"] for v in values),
            "forced_ok": sum(v["forced_ok"] for v in values), "forced_skipped": sum(v["forced_skipped"] for v in values),
            "tokens": sum(v["tokens"] for v in values), "number_tokens": sum(v["number_tokens"] for v in values),
            "hangul_tokens": sum(v["hangul_tokens"] for v in values),
            "number_malformed": sum(v["number_malformed"] for v in values),
            "number_malformed_other": sum(v["number_malformed"] for v in values if v["kind"] != "trade"),
            "number_tokens_other": sum(v["number_tokens"] for v in values if v["kind"] != "trade"),
        }
    rapid_scores = []
    for key, _ in captures():
        path = WORK / "rapid_v5" / f"{key}.json"
        if path.exists():
            rapid_scores.extend(item["score"] for item in read_json(path))
    if rapid_scores:
        summary["rapid_v5_confidence"] = {
            "boxes": len(rapid_scores), "median": round(statistics.median(rapid_scores), 3),
            "below_0_9": sum(s < 0.9 for s in rapid_scores), "below_0_8": sum(s < 0.8 for s in rapid_scores),
            "below_0_6": sum(s < 0.6 for s in rapid_scores)}
    pairs = {f"{a}~{b}": agreement(results[a], results[b]) for a, b in combinations(results, 2)}
    truth = truth_rows()
    vs_truth = {engine: against_truth(per, truth) for engine, per in results.items()} if truth else {}
    per_image = {engine: {key: {k: v for k, v in m.items() if not k.startswith("_")} for key, m in per.items()} for engine, per in results.items()}
    write_json(WORK / "score.json", {"summary": summary, "pairs": pairs, "per_image": per_image, "vs_truth": vs_truth})
    if vs_truth:
        print("정답표(기존 25건) 대비: 다섯 값 일치 / 종목까지 일치 / 빠짐 / 정답에 없는 행 / 실현손익 일치(정답 손익 있는 행)")
        for engine, v in vs_truth.items():
            print(f"  {engine.ljust(12)} {v['matched']}/{v['truth_rows']}  {v['matched_with_instrument']}/{v['truth_rows']}  "
                  f"빠짐 {v['missing']}  없는 행 {v['extra']}  손익 {v['pnl_matched']}/{v['pnl_truth']}")
    cols = ["images", "date_images", "instrument_images", "rows_total", "rows_ok", "rows_skipped", "images_with_ok_row",
            "rows_ok_with_instrument", "rows_ok_with_pnl", "forced_ok", "forced_skipped", "tokens", "number_tokens", "hangul_tokens",
            "number_malformed", "number_tokens_other", "number_malformed_other"]
    print("엔진".ljust(13), " ".join(c[:10].rjust(10) for c in cols), " 유형")
    for engine, s in summary.items():
        if engine == "rapid_v5_confidence":
            continue
        print(engine.ljust(13), " ".join(str(s[c]).rjust(10) for c in cols), " ", s["kinds"])
    if "rapid_v5_confidence" in summary:
        print("RapidOCR 상자 신뢰도:", summary["rapid_v5_confidence"])
    print("\n글자 일치(tess_app 대비, 숫자 조각·모든 조각 교집합/합집합, 거래 화면 | 그 밖):")
    for name, p in pairs.items():
        if name.startswith("tess_app~"):
            t = p["text"]
            print(f"  {name.ljust(24)} 거래 화면 숫자 {t['trade']['numbers']} 조각 {t['trade']['tokens']} | 그 밖 숫자 {t['other']['numbers']} 조각 {t['other']['tokens']}")
    print("\n엔진 쌍".ljust(28), "장 유형같음 첫날짜같음 종목같음 키짝 키일치 순서짝 순서일치 교집합/합집합")
    for name, p in pairs.items():
        print(name.ljust(28), p["images"], p["kind_same"], p["first_date_same"], p["instruments_same"],
              f"{p['key_same']}/{p['key_pairs']}", p["key_ratio"], f"{p['pos_same']}/{p['pos_pairs']}", p["pos_ratio"],
              f"{p['rows_intersection']}/{p['rows_union']}", p["jaccard"])


if __name__ == "__main__":
    main()
