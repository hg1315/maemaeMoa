// 화면들이 함께 쓰는 상태: 로그인 사용자, 데이터 버전, 조회 캐시.
// 사진이 바뀌면(올리기·수정·삭제) bumpData()로 버전을 올리고, 목록 화면은 다음에 열릴 때 다시 불러온다.

import { api } from './api.js';

export const session = { username: null };

let version = 0;
const listeners = new Set();
const cache = new Map();

export function dataVersion() {
  return version;
}

export function onDataChange(fn) {
  listeners.add(fn);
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

function cached(key, loader) {
  if (cache.has(key)) return cache.get(key);
  const promise = loader().catch((err) => {
    if (cache.get(key) === promise) cache.delete(key);
    throw err;
  });
  cache.set(key, promise);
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

export function getTags() {
  return cached('tags', async () => itemsOf(await api.tags()));
}

/** 대시보드 집계. query: {from, to, scope} */
export function getDashboard(query) {
  const key = `dashboard:${query.from || ''}:${query.to || ''}:${query.scope || 'all'}`;
  return cached(key, () => api.dashboard(query));
}

export function getCalendar(month, basis) {
  return cached(`calendar:${basis}:${month}`, async () => {
    const res = await api.calendar(month, basis);
    return Array.isArray(res.days) ? res.days : [];
  });
}
