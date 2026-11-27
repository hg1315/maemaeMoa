// 자동 인식(로컬 OCR) 결과 읽기. 계약: docs/api-contract.md "자동 인식 (로컬 OCR)".
// - 구버전 서버처럼 analysis가 없거나 형식이 다르면 null로 보고, 화면은 인식 기능이 없는 것처럼 동작한다.
// - 인식한 글자는 사용자 입력과 똑같이 신뢰하지 않는다(textContent로만 쓴다).

import { h } from './dom.js';
import { api } from './api.js';
import { isValidYmd } from './dates.js';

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
