// 달력 일·월·년 확대·축소(F12): 월·년 3×4 격자판, 판 사이의 확대·축소 움직임, 달마다 마지막으로 고른 날짜.
// - 칸에는 이름만 둔다. 기록 유무는 초록 음영, 선택은 테두리이고, 뜻은 접근성 이름에 쓴다.
// - 기록 유무는 /api/calendar/overview 응답의 건수 그대로다(화면에서 기간 합계를 만들지 않는다).
// - 움직임은 Web Animations로만 하고(인라인 style 속성 없음), 끝나거나 취소되면 남는 것이 없다.

import { h } from './dom.js';
import { reducedMotion } from './components.js';
import { monthOf, parseMonth, parseYmd } from './dates.js';

export const MIN_YEAR = 1900;
export const MAX_YEAR = 9999;

export const decadeOf = (year) => Math.floor(year / 10) * 10;
export const yearOfMonth = (month) => Number(String(month).slice(0, 4));

/** 1900~9999년의 실제 날짜인가. */
export function inRangeDate(value) {
  const p = parseYmd(value);
  return Boolean(p) && p.y >= MIN_YEAR && p.y <= MAX_YEAR;
}

/** 1900~9999년의 'YYYY-MM'인가. */
export function inRangeMonth(value) {
  const p = parseMonth(value);
  return Boolean(p) && p.y >= MIN_YEAR && p.y <= MAX_YEAR;
}

const count = (n) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0);

/** 사진 기준(record|upload)으로 이 기간에 사진 또는 거래가 한 건 이상 있는가. */
export function periodHasRecords(row, basis) {
  if (!row || typeof row !== 'object') return false;
  const photos = basis === 'upload' ? row.uploaded_assets : row.record_assets;
  return count(photos) > 0 || count(row.trades) > 0;
}

// ---------- 달마다 마지막으로 고른 날짜(이 기기에만, 날짜만) ----------

const MEMORY_KEY = 'moa-calendar-last-dates';
const MEMORY_LIMIT = 120; // 달마다 하나씩, 최근 120달
let memory = [];
let memoryLoaded = false;
let storageFailed = false;

function cleanDates(values) {
  const out = [];
  const seen = new Set();
  for (const value of Array.isArray(values) ? values : []) {
    if (typeof value !== 'string' || !inRangeDate(value)) continue;
    const month = monthOf(value);
    if (seen.has(month)) continue;
    seen.add(month);
    out.push(value);
    if (out.length === MEMORY_LIMIT) break;
  }
  return out;
}

function readMemory() {
  if (storageFailed && memoryLoaded) return memory;
  try {
    const raw = localStorage.getItem(MEMORY_KEY);
    memory = raw === null ? [] : cleanDates(JSON.parse(raw));
  } catch {
    // 저장소를 쓸 수 없거나 값이 손상됐다: 이 화면에서만 기억하고 달력은 그대로 쓴다.
    storageFailed = true;
  }
  memoryLoaded = true;
  return memory;
}

/** 그 달에서 마지막으로 고른 날짜. 없거나 다른 달의 값이면 null. */
export function rememberedDate(month) {
  return readMemory().find((date) => monthOf(date) === month) || null;
}

/** 사용자가 고른 날짜를 그 달의 마지막 선택으로 남긴다. */
export function rememberDate(date) {
  if (!inRangeDate(date)) return;
  memory = cleanDates([date, ...readMemory()]);
  try {
    localStorage.setItem(MEMORY_KEY, JSON.stringify(memory));
    storageFailed = false;
  } catch {
    storageFailed = true;
  }
}

/** 명시적 로그아웃: 기억한 날짜를 지운다. */
export function clearCalendarMemory() {
  memory = [];
  memoryLoaded = true;
  try {
    localStorage.removeItem(MEMORY_KEY);
    storageFailed = false;
  } catch {
    storageFailed = true;
  }
}

// ---------- 월·년 격자판 ----------

const RECORD_TEXT = { loading: '기록 확인 중', failed: '기록 유무 확인 필요' };

/**
 * 3열 4행 격자판. 월은 12칸, 년은 10칸과 끝의 빈 칸 2개(누를 수 없고 초점도 가지 않는다).
 * setRange로 표시 범위를 바꾸고, loading/ready/failed로 기록 유무를 칠한다.
 */
export function periodBoard({ kind, prevLabel, nextLabel, onPrev, onNext, onPick, onRetry }) {
  const title = h('h2', { class: 'cal-title zoom-title', 'aria-live': 'polite' });
  const prev = h('button', { type: 'button', class: 'btn btn-icon', 'aria-label': prevLabel, onclick: () => onPrev() }, '‹');
  const next = h('button', { type: 'button', class: 'btn btn-icon', 'aria-label': nextLabel, onclick: () => onNext() }, '›');
  const grid = h('div', { class: 'zoom-grid', role: 'group' });
  const status = h('p', { class: 'list-status', role: 'status' });
  const retry = h('button', { type: 'button', class: 'btn btn-small', hidden: true, onclick: () => onRetry() }, '다시 조회');
  const legend = h('p', { class: 'hint cal-legend' });
  const el = h(
    'section',
    { class: `card calendar zoom-board zoom-${kind}` },
    h('div', { class: 'cal-head' }, prev, title, next),
    grid,
    h('div', { class: 'zoom-status' }, status, retry),
    legend,
  );

  let items = [];
  let buttons = new Map();
  let phase = 'loading';
  let rows = new Map();
  let basis = 'record';
  let selected = null;

  function recordText(value) {
    if (phase !== 'ready') return RECORD_TEXT[phase];
    return periodHasRecords(rows.get(value), basis) ? '기록 있음' : '기록 없음';
  }

  function paint() {
    el.classList.toggle('is-loading', phase === 'loading');
    el.classList.toggle('is-failed', phase === 'failed');
    grid.setAttribute('aria-busy', String(phase === 'loading'));
    for (const item of items) {
      const btn = buttons.get(item.value);
      const on = item.value === selected;
      btn.classList.toggle('has-records', phase === 'ready' && periodHasRecords(rows.get(item.value), basis));
      btn.classList.toggle('is-selected', on);
      btn.setAttribute('aria-label', [item.label, item.now, recordText(item.value), on ? '선택됨' : null].filter(Boolean).join(', '));
    }
  }

  return {
    el,
    /** 표시 범위를 바꾼다. items: [{value, name, label, now}] */
    setRange({ text, groupLabel, items: nextItems, blanks = 0, prevDisabled = false, nextDisabled = false }) {
      title.textContent = text;
      grid.setAttribute('aria-label', groupLabel);
      prev.disabled = prevDisabled;
      next.disabled = nextDisabled;
      items = nextItems;
      buttons = new Map();
      const nodes = items.map((item) => {
        const btn = h(
          'button',
          { type: 'button', class: 'zoom-cell', 'data-period': item.value, onclick: () => onPick(item.value) },
          h('span', { class: 'zoom-name' }, item.name),
        );
        buttons.set(item.value, btn);
        return btn;
      });
      for (let i = 0; i < blanks; i += 1) nodes.push(h('span', { class: 'zoom-blank', 'aria-hidden': 'true' }));
      grid.replaceChildren(...nodes);
      phase = 'loading';
      rows = new Map();
      paint();
    },
    setSelected(value) {
      selected = value;
      paint();
    },
    setBasis(value, legendText) {
      basis = value === 'upload' ? 'upload' : 'record';
      legend.textContent = legendText;
      paint();
    },
    loading() {
      phase = 'loading';
      status.textContent = '기록 있는 기간을 확인하는 중…';
      status.setAttribute('role', 'status');
      retry.hidden = true;
      paint();
    },
    ready(map) {
      phase = 'ready';
      rows = map;
      status.textContent = '';
      retry.hidden = true;
      paint();
    },
    failed(message) {
      // 조회 실패를 '기록 없음'으로 칠하지 않는다.
      phase = 'failed';
      rows = new Map();
      status.textContent = `기록 유무를 확인하지 못했습니다. ${message || ''}`.trim();
      status.setAttribute('role', 'alert');
      retry.hidden = false;
      paint();
    },
    cell(value) {
      return buttons.get(value) || null;
    },
  };
}

// ---------- 판 바꾸기와 확대·축소 ----------

const DURATION = 320;
const EASE = 'cubic-bezier(0.2, 0, 0, 1)';
let activeMotion = null;

function finishActive() {
  if (activeMotion) activeMotion.finish();
}

// 크기가 바뀌거나 화면이 가려지면 진행 중인 움직임을 바로 끝낸다(재어 둔 위치가 틀려지므로).
window.addEventListener('resize', finishActive);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) finishActive();
});

function centerBox(box, ratio = 0.3) {
  const width = box.width * ratio;
  const height = box.height * ratio;
  return { left: box.left + (box.width - width) / 2, top: box.top + (box.height - height) / 2, width, height };
}

function relBox(box, base) {
  return { left: box.left - base.left, top: box.top - base.top, width: box.width, height: box.height };
}

function cellIn(board, value) {
  if (!board || value === null || value === undefined) return null;
  const key = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(String(value)) : String(value);
  return board.querySelector(`[data-period="${key}"]`);
}

function focusLost() {
  const active = document.activeElement;
  return !active || active === document.body || !active.isConnected || active.getClientRects().length === 0;
}

/**
 * 달력판 자리. show(board, {zoom, cell, focus})로 판을 바꾼다.
 * - zoom 'out': 이전 판이 새 판의 cell 칸으로 줄어든다(일→월, 월→년).
 * - zoom 'in' : 새 판이 이전 판의 cell 칸에서 커진다(년→월, 월→일).
 * 움직이는 동안 새 판은 inert라 겹쳐 누름이 다른 칸에 떨어지지 않는다. 움직임 줄이기에서는 바로 바꾼다.
 */
export function createStage() {
  const el = h('div', { class: 'cal-stage' });
  let current = null;
  let motion = null;

  function focusAfter(target) {
    if (!target || !focusLost()) return;
    const node = typeof target === 'function' ? target() : target;
    if (node && node.isConnected && !node.closest('[inert]')) node.focus({ preventScroll: true });
  }

  function settle() {
    if (motion) motion.finish();
  }

  // 움직이지 않고 바꿀 때도 잠깐(250ms) 새 판을 막아 두 번 누름이 새 칸을 고르지 않게 한다.
  function guard(next, focus) {
    next.inert = true;
    let done = false;
    let timer = 0;
    const m = {
      finish() {
        if (done) return;
        done = true;
        clearTimeout(timer);
        next.inert = false;
        if (motion === m) motion = null;
        focusAfter(focus);
      },
    };
    timer = setTimeout(() => m.finish(), 250);
    motion = m;
  }

  function show(next, { zoom = null, cell = null, focus = null } = {}) {
    settle();
    const prev = current;
    current = next;
    if (prev === next && next.parentNode === el) {
      focusAfter(focus);
      return;
    }
    const animate = Boolean(
      zoom && prev && prev.parentNode === el && el.isConnected && !reducedMotion() && typeof next.animate === 'function',
    );
    if (!animate) {
      el.replaceChildren(next);
      if (zoom && prev) guard(next, focus);
      else focusAfter(focus);
      return;
    }

    // 좌표는 모두 판 자리(stage) 기준으로 잰다. 판 높이가 바뀌며 스크롤이 밀려도 어긋나지 않는다.
    const before = el.getBoundingClientRect();
    const from = relBox(prev.getBoundingClientRect(), before);
    const originEl = zoom === 'in' ? cellIn(prev, cell) : null;
    const origin = originEl ? relBox(originEl.getBoundingClientRect(), before) : centerBox(from);

    // 이전 판은 복제본(잔상)으로 같은 자리에 둔다. 원본은 다시 쓸 수 있게 그대로 떼어 둔다.
    const ghost = prev.cloneNode(true);
    ghost.classList.add('cal-ghost');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.inert = true;
    for (const node of ghost.querySelectorAll('[id]')) node.removeAttribute('id');
    ghost.style.setProperty('--ghost-x', `${from.left}px`);
    ghost.style.setProperty('--ghost-y', `${from.top}px`);
    ghost.style.setProperty('--ghost-w', `${from.width}px`);
    ghost.style.setProperty('--ghost-h', `${from.height}px`);
    el.replaceChildren(next, ghost);
    el.classList.add('is-moving', zoom === 'in' ? 'is-zoom-in' : 'is-zoom-out');
    next.inert = true;

    const after = el.getBoundingClientRect();
    const to = relBox(next.getBoundingClientRect(), after);
    const targetEl = zoom === 'out' ? cellIn(next, cell) : null;
    const target = targetEl ? relBox(targetEl.getBoundingClientRect(), after) : centerBox(to);
    const opts = { duration: DURATION, easing: EASE };
    const anims = [];
    const measurable = from.width > 0 && from.height > 0 && to.width > 0 && to.height > 0;
    try {
      if (!measurable) throw new Error('잴 수 없는 판'); // 보이지 않는 판: 움직이지 않고 바로 정리한다
      // 판의 높이가 달라도 아래 내용이 뚝 끊겨 움직이지 않게 자리 높이를 함께 바꾼다.
      anims.push(el.animate([{ height: `${from.height}px` }, { height: `${to.height}px` }], opts));
      if (zoom === 'out') {
        // 이전 판(일 달력·12개월)이 새 판의 선택 칸 자리로 줄어든다.
        const s = target.width / from.width;
        const dx = target.left + target.width / 2 - from.left - (from.width * s) / 2;
        const dy = target.top + target.height / 2 - from.top - (from.height * s) / 2;
        anims.push(
          ghost.animate(
            [
              { transformOrigin: '0 0', transform: 'none', opacity: 1 },
              { offset: 0.7, opacity: 1 },
              { transformOrigin: '0 0', transform: `translate(${dx}px, ${dy}px) scale(${s})`, opacity: 0 },
            ],
            opts,
          ),
        );
        const ox = target.left - to.left + target.width / 2;
        const oy = target.top - to.top + target.height / 2;
        anims.push(
          next.animate(
            [
              { transformOrigin: `${ox}px ${oy}px`, transform: 'scale(1.12)', opacity: 0 },
              { transformOrigin: `${ox}px ${oy}px`, transform: 'none', opacity: 1 },
            ],
            opts,
          ),
        );
      } else {
        // 새 판(12개월·일 달력)이 이전 판의 고른 칸 자리에서 커진다.
        const s = origin.width / to.width;
        const dx = origin.left + origin.width / 2 - to.left - (to.width * s) / 2;
        const dy = origin.top + origin.height / 2 - to.top - (to.height * s) / 2;
        anims.push(
          next.animate(
            [
              { transformOrigin: '0 0', transform: `translate(${dx}px, ${dy}px) scale(${s})`, opacity: 0 },
              { offset: 0.3, opacity: 1 },
              { transformOrigin: '0 0', transform: 'none', opacity: 1 },
            ],
            opts,
          ),
        );
        const ox = origin.left - from.left + origin.width / 2;
        const oy = origin.top - from.top + origin.height / 2;
        anims.push(
          ghost.animate(
            [
              { transformOrigin: `${ox}px ${oy}px`, transform: 'none', opacity: 1 },
              { transformOrigin: `${ox}px ${oy}px`, transform: 'scale(1.15)', opacity: 0 },
            ],
            opts,
          ),
        );
      }
    } catch {
      // 움직임을 만들 수 없으면 아래 finish가 바로 정리한다.
    }

    let done = false;
    let timer = 0;
    const m = {
      finish() {
        if (done) return;
        done = true;
        clearTimeout(timer);
        for (const anim of anims) {
          try {
            anim.cancel();
          } catch {
            // 이미 끝난 움직임
          }
        }
        ghost.remove();
        el.classList.remove('is-moving', 'is-zoom-in', 'is-zoom-out');
        next.inert = false;
        if (motion === m) motion = null;
        if (activeMotion === m) activeMotion = null;
        focusAfter(focus);
      },
    };
    motion = m;
    activeMotion = m;
    if (!anims.length) {
      m.finish();
      return;
    }
    Promise.all(anims.map((anim) => anim.finished)).then(
      () => m.finish(),
      () => m.finish(),
    );
    // 움직임이 멈춰도(화면이 가려짐 등) 남는 것이 없게 한 번 더 정리한다.
    timer = setTimeout(() => m.finish(), DURATION + 250);
  }

  return {
    el,
    show,
    settle,
    get current() {
      return current;
    },
  };
}
