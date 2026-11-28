// 자동 인식(로컬 OCR) 결과 읽기. 계약: docs/api-contract.md "자동 인식 (로컬 OCR)".
// - 구버전 서버처럼 analysis가 없거나 형식이 다르면 null로 보고, 화면은 인식 기능이 없는 것처럼 동작한다.
// - 인식한 글자는 사용자 입력과 똑같이 신뢰하지 않는다(textContent로만 쓴다).

import { h } from './dom.js';
import { api } from './api.js';
import { formatDateTime, formatDateWeekday, isValidYmd } from './dates.js';
import { KIND_LABEL, SIDE_LABEL, groupDigits } from './format.js';

const STATES = ['pending', 'running', 'done', 'failed', 'skipped'];
const FIELDS = ['dates', 'instruments', 'kind', 'side', 'text'];

export const FAILED_MESSAGE = '자동 인식에 실패했습니다. 직접 입력해 주세요.';
export const AUTO_TEXT_NOTE = '자동 인식한 글자입니다. 틀린 글자가 있을 수 있습니다.';

/** 화면에서 쓸 수 있게 정리한 analysis. 없거나 알 수 없는 형식이면 null. */
export function analysisOf(asset) {
  const raw = asset && asset.analysis;
  if (!raw || typeof raw !== 'object' || !STATES.includes(raw.state)) return null;
  const applied = Array.isArray(raw.applied) ? raw.applied.filter((f) => FIELDS.includes(f)) : [];
  const suggested = raw.suggested && typeof raw.suggested === 'object' ? raw.suggested : null;
  return {
    state: raw.state,
    engine: typeof raw.engine === 'string' ? raw.engine : '',
    analyzedAt: typeof raw.analyzed_at === 'string' ? raw.analyzed_at : '',
    error: typeof raw.error === 'string' ? raw.error : '',
    applied,
    suggested,
  };
}

/** 인식이 아직 끝나지 않았는가(pending·running). */
export function isAnalyzing(asset) {
  const a = analysisOf(asset);
  return Boolean(a) && (a.state === 'pending' || a.state === 'running');
}

/**
 * '자동' 표시를 붙일 필드.
 * 사용자가 고친 필드는 서버가 applied에서 빼고, 사용자가 확인(confirmed)하면 표시 전체를 숨긴다.
 */
export function autoFields(asset) {
  const a = analysisOf(asset);
  if (!a || asset.status === 'confirmed') return new Set();
  return new Set(a.applied);
}

/** 검색용 본문이 자동 인식 결과인가. 확인한 뒤에도 글자의 출처 안내는 남긴다. */
export function textIsAuto(asset) {
  const a = analysisOf(asset);
  return Boolean(a) && a.applied.includes('text');
}

/** 연도 없는 날짜 후보 중 아직 dates에 없는 것. [{text, date}] */
export function dateCandidates(asset) {
  const a = analysisOf(asset);
  const list = a && a.suggested && Array.isArray(a.suggested.date_candidates) ? a.suggested.date_candidates : [];
  const have = new Set(Array.isArray(asset.dates) ? asset.dates : []);
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!item || !isValidYmd(item.date) || have.has(item.date) || seen.has(item.date)) continue;
    seen.add(item.date);
    out.push({ text: typeof item.text === 'string' ? item.text.trim() : '', date: item.date });
  }
  return out;
}

/** 자동 인식이 읽지 못한(거래로 만들지 않은) 체결 행 수. 없거나 알 수 없으면 0. */
export function skippedRows(asset) {
  const a = analysisOf(asset);
  const n = a && a.suggested ? a.suggested.skipped_rows : 0;
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/** 작은 '자동' 표시. */
export function autoMark() {
  return h('span', { class: 'auto-mark', title: '자동 인식으로 채운 값' }, '자동');
}

/** 상태 한 줄(목록·카드용). 보여 줄 것이 없으면 ''. */
export function analysisLine(asset) {
  const a = analysisOf(asset);
  if (!a) return '';
  switch (a.state) {
    case 'pending':
    case 'running':
      return '인식 중…';
    case 'failed':
      return FAILED_MESSAGE;
    case 'skipped':
      return '자동 인식을 쓰지 않았습니다.';
    default:
      if (asset.status === 'confirmed') return '';
      return a.applied.length ? '자동으로 채웠습니다. 맞으면 확인을 누르세요.' : '자동으로 채운 항목이 없습니다.';
  }
}

// ---------- 결과 한 줄과 읽은 값 칩(캡처 상세·확인 화면·올리기 목록이 함께 쓴다) ----------

// 상태 줄에서 '무엇을 읽었는지' 말할 때의 이름. 글자(검색용 본문)는 거의 늘 읽으므로 말하지 않는다.
const READ_LABEL = { dates: '날짜', instruments: '종목', kind: '유형', side: '매수/매도' };
const READ_ORDER = ['dates', 'instruments', 'kind', 'side'];

function hasBatchim(word) {
  const last = word.charCodeAt(word.length - 1);
  if (last < 0xac00 || last > 0xd7a3) return null;
  return (last - 0xac00) % 28 !== 0;
}

/** '날짜와 종목을', '날짜, 종목과 유형을' */
function readPhrase(words) {
  const tail = words[words.length - 1];
  const obj = hasBatchim(tail) === null ? '을(를)' : hasBatchim(tail) ? '을' : '를';
  if (words.length === 1) return `${tail}${obj}`;
  const before = words[words.length - 2];
  const and = hasBatchim(before) ? '과' : '와';
  return `${words.slice(0, -1).join(', ')}${and} ${tail}${obj}`;
}

/**
 * 이 캡처가 새로 만든 자동 거래 수(trades를 아직 모르면 null).
 * 같은 거래를 두 번 세지 않으므로(계약) 이 캡처가 근거로 덧붙기만 한 기존 거래는 빼고, 첫 근거(asset_id)가 이 캡처인 것만 센다.
 */
export function newTradeCount(asset, trades) {
  if (!Array.isArray(trades)) return null;
  return trades.filter((t) => t && t.source === 'auto' && (!t.asset_id || !asset || t.asset_id === asset.id)).length;
}

/** 이미 있는 거래와 같아서 새로 만들지 않은 행 수(없거나 알 수 없으면 0). */
export function matchedRows(asset) {
  const a = analysisOf(asset);
  const n = a && a.suggested ? a.suggested.matched_rows : 0;
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/** 같은 날 같은 종목에 값이 다른 거래와 겹쳐 골라야 하는 거래 수. */
export function conflictCount(trades) {
  return Array.isArray(trades) ? trades.filter((t) => t && t.conflict_with !== null && t.conflict_with !== undefined && t.conflict_with !== '').length : 0;
}

/**
 * 결과를 말하는 상태 한 줄. kind: busy | error | none | done.
 * "거래 3건을 읽었습니다", "새 거래는 없습니다 · 이미 있는 거래 2건과 같습니다", "읽는 중…",
 * "날짜와 종목을 읽었습니다(거래 없음)", "읽지 못했습니다: 이유", "자동 인식을 쓰지 않은 캡처입니다".
 */
export function resultLine(asset, trades) {
  const a = analysisOf(asset);
  if (!a || a.state === 'skipped') return { text: '자동 인식을 쓰지 않은 캡처입니다', kind: 'none' };
  if (a.state === 'pending' || a.state === 'running') return { text: '읽는 중…', kind: 'busy' };
  if (a.state === 'failed') return { text: `읽지 못했습니다: ${a.error || '이유를 알 수 없습니다'}`, kind: 'error' };
  // 거래를 아직 읽지 않았으면 '거래 없음'으로 단정하지 않는다.
  if (!Array.isArray(trades)) return { text: '결과를 불러오는 중…', kind: 'done' };
  const fresh = newTradeCount(asset, trades);
  const matched = matchedRows(asset);
  const same = matched ? `이미 있는 거래 ${groupDigits(matched)}건과 같습니다` : '';
  if (fresh > 0) return { text: `거래 ${groupDigits(fresh)}건을 읽었습니다${same ? ` · ${same}` : ''}`, kind: 'done' };
  // 새로 읽은 거래는 없고 이미 있는 거래와만 같으면 결과는 '새 거래는 없습니다'.
  if (matched) return { text: `새 거래는 없습니다 · ${same}`, kind: 'done' };
  const read = READ_ORDER.filter((key) => a.applied.includes(key)).map((key) => READ_LABEL[key]);
  if (read.length) return { text: `${readPhrase(read)} 읽었습니다(거래 없음)`, kind: 'done' };
  return { text: '읽은 값이 없습니다', kind: 'done' };
}

/** 읽은 값 칩: 기록 날짜(최근 3개)·종목(6개)·유형·매수/매도, 자동으로 채운 값에는 '자동' 표시. */
export function factChips(asset) {
  const auto = autoFields(asset);
  const fact = (text, key, missing = false) => h('span', { class: `fact${missing ? ' is-missing' : ''}` }, text, key && auto.has(key) ? autoMark() : null);
  const dates = (Array.isArray(asset.dates) ? asset.dates : []).filter(isValidYmd);
  const instruments = Array.isArray(asset.instruments) ? asset.instruments.filter((n) => typeof n === 'string') : [];
  const nodes = [];
  if (dates.length) {
    for (const d of dates.slice(-3).reverse()) nodes.push(fact(formatDateWeekday(d), 'dates'));
    if (dates.length > 3) nodes.push(fact(`외 ${dates.length - 3}일`));
  } else {
    nodes.push(fact('날짜 없음', null, true));
  }
  for (const name of instruments.slice(0, 6)) nodes.push(fact(name, 'instruments'));
  if (instruments.length > 6) nodes.push(fact(`외 ${instruments.length - 6}개`));
  if (asset.kind && asset.kind !== 'other' && KIND_LABEL[asset.kind]) nodes.push(fact(KIND_LABEL[asset.kind], 'kind'));
  if (asset.side === 'buy' || asset.side === 'sell' || asset.side === 'both') nodes.push(fact(SIDE_LABEL[asset.side], 'side'));
  return nodes;
}

/**
 * 기기(갤럭시 앱)에서 자동으로 올린 캡처의 올린 곳: '갤럭시 S24에서 자동으로 올림 · 찍은 시각 2026-11-28 02:15'.
 * 웹에서 올렸으면(origin 없음) ''. 찍은 시각은 기록 날짜가 아니다(계약 "올린 곳 기록").
 */
export function originText(asset) {
  const o = asset && asset.origin && typeof asset.origin === 'object' ? asset.origin : null;
  if (!o) return '';
  const device = typeof o.device === 'string' && o.device.trim() ? o.device.trim() : '연결된 기기';
  const shot = typeof o.captured_at === 'string' ? formatDateTime(o.captured_at) : '';
  return `${device}에서 자동으로 올림${shot ? ` · 찍은 시각 ${shot}` : ''}`;
}

/** 확인할 것이 남았는가: 캡처가 확인 전이거나 확인 전 거래가 있다. */
export function needsReview(asset, trades) {
  if (asset && asset.status === 'needs_review') return true;
  return Array.isArray(trades) && trades.some((t) => t && t.status === 'needs_review');
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function whenVisible() {
  if (!document.hidden) return Promise.resolve();
  return new Promise((resolve) => {
    const on = () => {
      if (document.hidden) return;
      document.removeEventListener('visibilitychange', on);
      resolve();
    };
    document.addEventListener('visibilitychange', on);
  });
}

const POLL_FIRST = 1500;
const POLL_MAX = 10000;
const POLL_LIMIT = 10 * 60 * 1000;

/**
 * 사진 한 장을 인식이 끝날 때까지 간격을 늘려 가며 다시 읽는다.
 * alive()가 false가 되면(화면을 떠나면) 요청 없이 멈춘다.
 * ready()가 false인 동안(로그인 화면 등)은 요청하지 않고 기다린다.
 * @returns {Promise<object|null>} 끝난 Asset. 멈췄거나 오래 걸리면 null.
 */
export async function pollAsset(id, { alive, ready, onUpdate } = {}) {
  const started = Date.now();
  let delay = POLL_FIRST;
  for (;;) {
    await sleep(delay);
    if (alive && !alive()) return null;
    await whenVisible();
    while (ready && !ready()) {
      if (alive && !alive()) return null;
      await sleep(1000);
    }
    if (alive && !alive()) return null;
    if (Date.now() - started > POLL_LIMIT) return null;
    let asset;
    try {
      asset = await api.getAsset(id);
    } catch (err) {
      // 401은 로그인 화면이 처리한다. 404(삭제)도 더 읽을 필요가 없다.
      if (err.status === 401 || err.status === 404) return null;
      delay = Math.min(POLL_MAX, delay * 2);
      continue;
    }
    if (alive && !alive()) return null;
    if (onUpdate) onUpdate(asset);
    if (!isAnalyzing(asset)) return asset;
    delay = Math.min(POLL_MAX, Math.round(delay * 1.4));
  }
}
