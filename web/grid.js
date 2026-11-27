// 캡처 그리드: 세로로 긴 썸네일의 3열(넓은 화면은 더 많이) 고정 비율 칸, 월별 구분선, 페이지 단위로 이어 불러오기.
// 사진이 수백 장이어도 버벅이지 않게 이미지는 loading="lazy", 칸은 aspect-ratio로 미리 자리를 잡는다.
// 여러 장 선택: 길게 누르거나 selection.start()로 시작한다. 선택 중에는 칸을 누르면 고르고/풀고, 아니면 상세로 간다.

import { h } from './dom.js';
import { api } from './api.js';
import { assetHash, assetName, groupDigits, thumbUrl } from './format.js';
import { formatDateWeekday, formatMonth, isValidYmd } from './dates.js';
import { isAnalyzing } from './analysis.js';
import { icon } from './icons.js';

const PAGE = 60;
const LONG_PRESS_MS = 450;
export const SELECT_LIMIT = 200;

/**
 * 여러 장 선택 상태. onChange(selection)는 고른 것이 바뀔 때마다 부른다.
 */
export function createSelection({ onChange, onLimit } = {}) {
  const ids = new Set();
  const sel = {
    active: false,
    ids,
    start(id) {
      sel.active = true;
      if (id && ids.size < SELECT_LIMIT) ids.add(id);
      onChange(sel);
    },
    toggle(id) {
      if (ids.has(id)) ids.delete(id);
      else if (ids.size >= SELECT_LIMIT) {
        if (onLimit) onLimit();
        return;
      } else ids.add(id);
      onChange(sel);
    },
    setMany(list) {
      for (const id of list) {
        if (ids.size >= SELECT_LIMIT) {
          if (onLimit) onLimit();
          break;
        }
        ids.add(id);
      }
      onChange(sel);
    },
    end() {
      sel.active = false;
      ids.clear();
      onChange(sel);
    },
    has: (id) => ids.has(id),
  };
  return sel;
}

function monthKey(asset) {
  const dates = Array.isArray(asset.dates) ? asset.dates.filter(isValidYmd) : [];
  return dates.length ? dates[dates.length - 1].slice(0, 7) : '';
}

function cellLabel(asset) {
  const dates = Array.isArray(asset.dates) ? asset.dates.filter(isValidYmd) : [];
  const parts = [assetName(asset), dates.length ? formatDateWeekday(dates[dates.length - 1]) : '날짜 없음'];
  if (asset.status === 'needs_review') parts.push('확인 필요');
  if (isAnalyzing(asset)) parts.push('인식 중');
  return parts.join(', ');
}

/**
 * query: GET /api/assets 쿼리. group: 'month'면 기록 날짜의 달로 나눈다(정렬은 서버 그대로).
 * onFirst(total): 처음 읽었을 때. renderEmpty(): 한 장도 없을 때.
 */
export function captureGrid({ query, group = 'month', selection = null, onFirst, renderEmpty, compact = false }) {
  const body = h('div', { class: 'cap-body' });
  const status = h('p', { class: 'list-status', role: 'status' });
  const retryBtn = h('button', { type: 'button', class: 'btn', hidden: true }, '다시 시도');
  const moreBtn = h('button', { type: 'button', class: 'btn btn-block cap-more', hidden: true }, '더 보기');
  const sentinel = h('div', { class: 'sentinel', 'aria-hidden': 'true' });
  const el = h('div', { class: `cap-wrap${compact ? ' is-compact' : ''}` }, body, status, retryBtn, moreBtn, sentinel);

  let items = [];
  let total = null;
  let busy = false;
  let token = 0;
  let gridEl = null;
  let groupKey = null;
  const cells = new Map(); // id → button
  const grids = [];

  function newGrid() {
    gridEl = h('div', { class: `cap-grid${selection && selection.active ? ' is-selecting' : ''}`, role: 'list' });
    grids.push(gridEl);
    return gridEl;
  }

  function cell(asset) {
    const wide = asset.width > 0 && asset.height > 0 && asset.width / asset.height > 0.75;
    const img = h('img', {
      class: `cap-img${wide ? ' is-wide' : ''}`,
      src: thumbUrl(asset),
      alt: '',
      loading: 'lazy',
      decoding: 'async',
      draggable: 'false',
    });
    img.addEventListener('error', () => img.classList.add('is-broken'), { once: true });
    const flags = [];
    if (isAnalyzing(asset)) flags.push(h('span', { class: 'cap-flag flag-busy' }, '인식 중'));
    if (asset.status === 'needs_review') flags.push(h('span', { class: 'cap-flag flag-review' }, '확인 필요'));
    if (!(Array.isArray(asset.dates) && asset.dates.length)) flags.push(h('span', { class: 'cap-flag' }, '날짜 없음'));
    const btn = h(
      'button',
      { type: 'button', class: 'cap', 'data-id': asset.id, 'aria-label': cellLabel(asset), role: 'listitem' },
      img,
      flags.length ? h('span', { class: 'cap-flags', 'aria-hidden': 'true' }, flags) : null,
      h('span', { class: 'cap-check', 'aria-hidden': 'true' }, icon('check', { size: 16 })),
    );
    if (selection && selection.active) btn.setAttribute('aria-pressed', String(selection.has(asset.id)));

    // 길게 누르면 선택을 시작한다(손가락을 움직이면 취소).
    let timer = null;
    let startX = 0;
    let startY = 0;
    let longPressed = false;
    const cancel = () => {
      clearTimeout(timer);
      timer = null;
    };
    btn.addEventListener('pointerdown', (event) => {
      if (!selection || event.button > 0) return;
      longPressed = false;
      startX = event.clientX;
      startY = event.clientY;
      cancel();
      timer = setTimeout(() => {
        longPressed = true;
        if (!selection.active) selection.start(asset.id);
        else selection.toggle(asset.id);
      }, LONG_PRESS_MS);
    });
    btn.addEventListener('pointermove', (event) => {
      if (timer && Math.hypot(event.clientX - startX, event.clientY - startY) > 10) cancel();
    });
    btn.addEventListener('pointerup', cancel);
    btn.addEventListener('pointercancel', cancel);
    btn.addEventListener('pointerleave', cancel);
    btn.addEventListener('contextmenu', (event) => {
      if (selection) event.preventDefault();
    });
    btn.addEventListener('click', (event) => {
      if (longPressed) {
        longPressed = false;
        event.preventDefault();
        return;
      }
      if (selection && selection.active) selection.toggle(asset.id);
      else location.hash = assetHash(asset.id);
    });
    cells.set(asset.id, btn);
    return btn;
  }

  function append(list) {
    for (const asset of list) {
      if (!asset || typeof asset.id !== 'string') continue;
      if (group === 'month') {
        const key = monthKey(asset);
        if (!gridEl || key !== groupKey) {
          groupKey = key;
          body.append(
            h('section', { class: 'cap-section' }, h('h2', { class: 'cap-month' }, key ? formatMonth(key) : '날짜 없음'), newGrid()),
          );
        }
      } else if (!gridEl) {
        body.append(newGrid());
      }
      gridEl.append(cell(asset));
    }
  }

  function renderMore() {
    const remaining = total === null ? 0 : Math.max(0, total - items.length);
    moreBtn.hidden = remaining <= 0;
    moreBtn.textContent = `더 보기 (남은 ${groupDigits(remaining)}장)`;
  }

  async function load({ reset = false } = {}) {
    if (busy && !reset) return;
    busy = true;
    token += 1;
    const mine = token;
    retryBtn.hidden = true;
    moreBtn.disabled = true;
    const offset = reset ? 0 : items.length;
    const limit = reset ? Math.min(200, Math.max(PAGE, items.length)) : PAGE;
    if (!items.length || reset) status.textContent = '';
    if (!items.length && !reset) body.replaceChildren(skeletonGrid());
    try {
      const res = await api.listAssets({ ...query, limit, offset });
      if (mine !== token) return;
      const list = Array.isArray(res.items) ? res.items : [];
      total = typeof res.total === 'number' ? res.total : null;
      if (reset || offset === 0) {
        items = [];
        body.replaceChildren();
        cells.clear();
        grids.length = 0;
        gridEl = null;
        groupKey = null;
      }
      items = items.concat(list);
      append(list);
      if (offset === 0 && onFirst) onFirst(total, items);
      if (!items.length) body.replaceChildren(renderEmpty ? renderEmpty() : h('p', { class: 'empty' }, '캡처가 없습니다.'));
      if (!list.length) total = items.length;
      renderMore();
    } catch (err) {
      if (mine !== token) return;
      if (!items.length) body.replaceChildren();
      status.textContent = `캡처를 불러오지 못했습니다. ${err.message}`;
      retryBtn.hidden = false;
    } finally {
      if (mine === token) {
        busy = false;
        moreBtn.disabled = false;
      }
    }
  }

  function skeletonGrid() {
    const g = h('div', { class: 'cap-grid', 'aria-hidden': 'true' });
    for (let i = 0; i < 9; i += 1) g.append(h('span', { class: 'cap sk' }));
    return h('div', { class: 'skeleton' }, h('span', { class: 'visually-hidden' }, '불러오는 중'), g);
  }

  moreBtn.addEventListener('click', () => load());
  retryBtn.addEventListener('click', () => load());

  // 끝에 가까워지면 다음 쪽을 불러온다(버튼은 IntersectionObserver가 없을 때의 대안).
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver(
      (entries) => {
        if (!el.isConnected) {
          io.disconnect();
          return;
        }
        if (entries.some((e) => e.isIntersecting) && !moreBtn.hidden && !busy) load();
      },
      { rootMargin: '800px 0px' },
    );
    io.observe(sentinel);
  }

  return {
    el,
    load: () => load(),
    refresh: () => load({ reset: true }),
    items: () => items,
    total: () => total,
    /** 선택 상태를 칸에 반영한다. */
    syncSelection() {
      const on = Boolean(selection && selection.active);
      for (const g of grids) g.classList.toggle('is-selecting', on);
      for (const [id, btn] of cells) {
        if (on) btn.setAttribute('aria-pressed', String(selection.has(id)));
        else btn.removeAttribute('aria-pressed');
      }
    },
  };
}
