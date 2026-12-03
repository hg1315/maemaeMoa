// 화면들이 함께 쓰는 상태: 로그인 사용자, 데이터 버전, 조회 캐시.
// 사진이 바뀌면(올리기·수정·삭제) bumpData()로 버전을 올리고, 목록 화면은 다음에 열릴 때 다시 불러온다.

import { api } from './api.js';
import { foldName, normalizeName } from './format.js';

export const session = { username: null };

let version = 0;
const listeners = new Set();
const cache = new Map();

export function dataVersion() {
  return version;
}

export function onDataChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function bumpData() {
  version += 1;
  cache.clear();
  for (const fn of listeners) fn(version);
}

/** 로그아웃할 때: 캐시를 비우고 버전만 올린다(알림 없음). */
export function resetData() {
  version += 1;
  cache.clear();
}

// 거래 집계·달력은 다른 기기에서 바뀔 수 있으므로 30초가 지나면 화면을 열 때 다시 읽는다.
const FRESH_MS = 30000;

function cached(key, loader, maxAge = Infinity) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < maxAge) return hit.promise;
  const promise = loader().catch((err) => {
    const current = cache.get(key);
    if (current && current.promise === promise) cache.delete(key);
    throw err;
  });
  cache.set(key, { promise, at: Date.now() });
  return promise;
}

function itemsOf(res) {
  return Array.isArray(res.items) ? res.items : [];
}

export function getStats() {
  return cached('stats', () => api.stats());
}

export function getInstruments() {
  return cached('instruments', async () => itemsOf(await api.instruments()));
}

/** 사진과 거래에 등록된 이름을 하나의 선택 목록으로 제공한다. */
export function getRegisteredInstruments() {
  return cached('registered-instruments', async () => {
    const [photos, dashboard] = await Promise.all([getInstruments(), getDashboard({})]);
    const names = new Map();
    for (const row of [...photos, ...(Array.isArray(dashboard.by_instrument) ? dashboard.by_instrument : [])]) {
      if (!row || typeof row.name !== 'string') continue;
      const name = normalizeName(row.name);
      if (name && !names.has(foldName(name))) names.set(foldName(name), name);
    }
    return [...names.values()];
  }, FRESH_MS);
}

export function getTags() {
  return cached('tags', async () => itemsOf(await api.tags()));
}

/** 대시보드 집계. query: {from, to, scope} */
export function getDashboard(query) {
  const key = `dashboard:${query.from || ''}:${query.to || ''}:${query.scope || 'all'}`;
  return cached(key, () => api.dashboard(query), FRESH_MS);
}

/** 종목 지도. query: {from, to, scope, category}(category는 stock|etf일 때만, F23) */
export function getInstrumentMap(query) {
  const key = `imap:${query.from || ''}:${query.to || ''}:${query.scope || 'all'}:${query.category || 'all'}`;
  return cached(key, () => api.instrumentsMap(query), FRESH_MS);
}

/** 거래 통계. query: {from, to, scope} */
export function getTradeStats(query) {
  const key = `tstats:${query.from || ''}:${query.to || ''}:${query.scope || 'all'}`;
  return cached(key, () => api.tradeStats(query), FRESH_MS);
}

/** 보유 추정. query: {scope, as_of} */
export function getHoldings(query = {}) {
  const key = `holdings:${query.scope || 'all'}:${query.as_of || ''}`;
  return cached(key, () => api.holdings(query), FRESH_MS);
}

/** 캡처 모음(그룹 다섯 개). */
export function getCollections() {
  return cached('collections', () => api.collections(), FRESH_MS);
}

/** 거래 태그 목록(많이 쓴 순). */
export function getTradeTags() {
  return cached('trade-tags', async () => itemsOf(await api.tradeTags()), FRESH_MS);
}

export function getCalendar(month, basis) {
  return cached(
    `calendar:${basis}:${month}`,
    async () => {
      const res = await api.calendar(month, basis);
      return Array.isArray(res.days) ? res.days : [];
    },
    FRESH_MS,
  );
}

/** 통화·기간별 사진 중복 제거 집계는 서버 응답을 그대로 쓴다. */
export function getCalendarMonths(year, basis) {
  return cached(`calendar-months:${year}:${basis}`, () => api.calendarMonths(year, basis), FRESH_MS);
}

export function getCalendarOverview(unit, year) {
  return cached(`calendar-overview:${unit}:${unit === 'month' ? year : ''}`, () => api.calendarOverview(unit, year), FRESH_MS);
}
