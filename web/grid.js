// 캡처 그리드: 3열(넓은 화면은 4·6열) 열별로 쌓는 masonry. 칸 높이는 캡처의 실제 비율(Asset width/height)이라
// 칸마다 캡처 전체가 보인다. <img>의 width·height 속성으로 불러오기 전에 자리를 잡아 밀림이 없다(style 속성 없음).
// 아주 긴(높이가 너비의 3배를 넘는)·아주 납작한 캡처는 정해진 칸 안에 전체를 넣는다.
// 월별 구분선, 페이지 단위로 이어 불러오기. 사진이 수백 장이어도 버벅이지 않게 이미지는 loading="lazy".
// 여러 장 선택: 길게 누르거나 selection.start()로 시작한다. 선택 중에는 칸을 누르면 고르고/풀고, 아니면 상세로 간다.

import { h } from './dom.js';
import { api } from './api.js';
import { assetHash, assetName, groupDigits, thumbUrl } from './format.js';
import { formatDateWeekday, formatMonth, isValidYmd } from './dates.js';
import { isAnalyzing } from './analysis.js';
import { icon } from './icons.js';
import { vibrate } from './components.js';

const PAGE = 60;
const LONG_PRESS_MS = 450;
const TALL_MAX = 3; // 높이 ÷ 너비가 이보다 크면 1:3 칸 안에 전체를 넣는다
const FLAT_MIN = 0.45; // 이보다 작으면 20:9 칸 안에 전체를 넣는다(360px 3열에서도 칸 높이 44px 이상)
const GAP_RATIO = 0.06; // 칸 사이 간격(6px)을 열 너비에 대한 비율로 어림
export const SELECT_LIMIT = 200;

/** 화면 폭에 맞는 열 수(styles.css의 .cols-N과 같은 기준). */
function columnsFor() {
  const w = window.innerWidth || 360;
  if (w >= 900) return 6;
  if (w >= 600) return 4;
  return 3;
}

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

/** 올린 달(upload_date는 서버가 준 한국 시간 달력 날짜). 없거나 형식이 다르면 ''. */
function uploadMonthKey(asset) {
  return isValidYmd(asset.upload_date) ? asset.upload_date.slice(0, 7) : '';
}

// 월 구분선: 'month'는 기록 날짜의 달, 'upload-month'는 올린 달(캡처 탭 '올린 순', F19).
const GROUPS = {
  month: { key: monthKey, title: (key) => (key ? formatMonth(key) : '날짜 없음') },
  'upload-month': { key: uploadMonthKey, title: (key) => (key ? `${formatMonth(key)}에 올림` : '올린 날짜 없음') },
};

function cellLabel(asset) {
  const dates = Array.isArray(asset.dates) ? asset.dates.filter(isValidYmd) : [];
  const parts = [assetName(asset), dates.length ? formatDateWeekday(dates[dates.length - 1]) : '날짜 없음'];
  if (asset.status === 'needs_review') parts.push('확인 필요');
  if (isAnalyzing(asset)) parts.push('인식 중');
  return parts.join(', ');
}

/** 칸 모양: natural(실제 비율) · tall · flat · unknown과, 쌓을 때 쓰는 높이 비율. */
function shapeOf(asset) {
  const w = Number(asset.width);
  const hgt = Number(asset.height);
  if (!(w > 0 && hgt > 0)) return { shape: 'unknown', ratio: 4 / 3, w: null, h: null };
  const raw = hgt / w;
  if (raw > TALL_MAX) return { shape: 'tall', ratio: TALL_MAX, w, h: hgt };
  if (raw < FLAT_MIN) return { shape: 'flat', ratio: FLAT_MIN, w, h: hgt };
  return { shape: 'natural', ratio: raw, w, h: hgt };
}

/**
 * query: GET /api/assets 쿼리. group: 'month'면 기록 날짜의 달, 'upload-month'면 올린 달로 나눈다(정렬은 서버 그대로).
 * 그 밖의 값('none')은 나누지 않는다.
 * onFirst(total): 처음 읽었을 때. renderEmpty(): 한 장도 없을 때.
 */
export function captureGrid({ query, group = 'month', selection = null, onFirst, onError, renderEmpty, compact = false }) {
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
  let section = null; // 지금 채우는 masonry 묶음
  let groupKey = null;
  let colCount = columnsFor();
  const cells = new Map(); // id → button
  const sections = []; // {el, cells:[{btn, ratio}], cols:[], heights:[]}

  function layoutColumns(sec) {
    sec.cols = [];
    sec.heights = [];
    for (let i = 0; i < colCount; i += 1) {
      sec.cols.push(h('div', { class: 'cap-col' }));
      sec.heights.push(0);
    }
    sec.el.className = sec.el.className.replace(/\bcols-\d+\b/, `cols-${colCount}`);
    sec.el.replaceChildren(...sec.cols);
  }

  function newSection() {
    const el2 = h('div', { class: `cap-masonry cols-${colCount}${selection && selection.active ? ' is-selecting' : ''}`, role: 'list' });
    section = { el: el2, cells: [], cols: [], heights: [] };
    layoutColumns(section);
    sections.push(section);
    return el2;
  }

  /** 가장 낮은 열(같으면 왼쪽)에 붙인다. 읽는 순서는 대략 왼쪽→오른쪽, 위→아래. */
  function place(sec, entry) {
    let best = 0;
    for (let i = 1; i < sec.heights.length; i += 1) if (sec.heights[i] < sec.heights[best] - 0.001) best = i;
    sec.cols[best].append(entry.btn);
    sec.heights[best] += entry.ratio + GAP_RATIO;
  }

  // 화면 폭이 바뀌어 열 수가 달라지면 같은 순서로 다시 쌓는다.
  function relayout() {
    if (!el.isConnected) {
      window.removeEventListener('resize', onResize);
      return;
    }
    const next = columnsFor();
    if (next === colCount) return;
    colCount = next;
    for (const sec of sections) {
      layoutColumns(sec);
      for (const entry of sec.cells) place(sec, entry);
    }
  }
  let resizeTimer = null;
  function onResize() {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(relayout, 150);
  }
  window.addEventListener('resize', onResize);

  function cell(asset) {
    const { shape, ratio, w, h: hgt } = shapeOf(asset);
    const img = h('img', {
      class: 'cap-img',
      src: thumbUrl(asset),
      alt: '',
      loading: 'lazy',
      decoding: 'async',
      draggable: 'false',
      // 불러오기 전에 이 비율로 자리를 잡는다(밀림 없음).
      width: w,
      height: hgt,
    });
    img.addEventListener('error', () => img.classList.add('is-broken'), { once: true });
    // 상태는 글자 대신 귀퉁이의 작은 점. 뜻은 칸의 이름(화면 낭독기)과 위쪽 칩이 알려 준다.
    const marks = [];
    if (isAnalyzing(asset)) marks.push(h('span', { class: 'cap-mark mark-busy' }));
    if (asset.status === 'needs_review') marks.push(h('span', { class: 'cap-mark mark-review' }));
    if (!(Array.isArray(asset.dates) && asset.dates.length)) marks.push(h('span', { class: 'cap-mark mark-undated' }));
    const btn = h(
      'button',
      { type: 'button', class: `cap shape-${shape}`, 'data-id': asset.id, 'aria-label': cellLabel(asset), role: 'listitem' },
      img,
      marks.length ? h('span', { class: 'cap-marks', 'aria-hidden': 'true' }, marks) : null,
      h('span', { class: 'cap-check', 'aria-hidden': 'true' }, icon('check', { size: 16 })),
    );
    if (selection && selection.active) btn.setAttribute('aria-pressed', String(selection.has(asset.id)));
    // 썸네일을 못 읽으면 빈 칸이 0 높이로 접히지 않게 기본 칸(3:4)으로 둔다.
    img.addEventListener('error', () => btn.classList.add('is-broken'), { once: true });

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
        vibrate(12);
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
    return { btn, ratio };
  }

  function append(list) {
    for (const asset of list) {
      if (!asset || typeof asset.id !== 'string') continue;
      const grouping = GROUPS[group];
      if (grouping) {
        const key = grouping.key(asset);
        if (!section || key !== groupKey) {
          groupKey = key;
          body.append(h('section', { class: 'cap-section' }, h('h2', { class: 'cap-month' }, grouping.title(key)), newSection()));
        }
      } else if (!section) {
        body.append(newSection());
      }
      const entry = cell(asset);
      section.cells.push(entry);
      place(section, entry);
    }
  }

  function renderMore() {
    const remaining = total === null ? 0 : Math.max(0, total - items.length);
    moreBtn.hidden = remaining <= 0;
    moreBtn.textContent = `더 보기 (남은 ${groupDigits(remaining)}장)`;
  }

  function skeletonGrid() {
    const g = h('div', { class: 'cap-masonry cols-3 cap-skeleton', 'aria-hidden': 'true' });
    const ratios = [[1.4, 0.8, 1.9], [1.1, 1.6, 0.7], [1.8, 1.2, 1.3]];
    for (const col of ratios) g.append(h('div', { class: 'cap-col' }, col.map((r) => h('span', { class: `cap-sk sk sk-r${String(r).replace('.', '')}` }))));
    return h('div', { class: 'skeleton' }, h('span', { class: 'visually-hidden' }, '불러오는 중'), g);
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
        sections.length = 0;
        section = null;
        groupKey = null;
        colCount = columnsFor();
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
      if (onError) onError(err);
      retryBtn.hidden = false;
    } finally {
      if (mine === token) {
        busy = false;
        moreBtn.disabled = false;
      }
    }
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
    /** 화면 먼저: 확인한 칸의 '확인 필요' 점을 지운다(서버 응답 뒤 refresh가 진짜 값으로 다시 그린다). */
    markConfirmed(ids) {
      for (const id of ids) {
        const btn = cells.get(id);
        if (!btn) continue;
        const dot = btn.querySelector('.mark-review');
        if (dot) dot.remove();
        btn.setAttribute('aria-label', btn.getAttribute('aria-label').replace(', 확인 필요', ''));
      }
    },
    /** 화면 먼저: 칸을 숨긴다/다시 보인다(모음에서 빼기의 실행 취소). */
    hide(ids) {
      for (const id of ids) if (cells.get(id)) cells.get(id).hidden = true;
    },
    unhide(ids) {
      for (const id of ids) if (cells.get(id)) cells.get(id).hidden = false;
    },
    /** 선택 상태를 칸에 반영한다. */
    syncSelection() {
      const on = Boolean(selection && selection.active);
      for (const sec of sections) sec.el.classList.toggle('is-selecting', on);
      for (const [id, btn] of cells) {
        if (on) btn.setAttribute('aria-pressed', String(selection.has(id)));
        else btn.removeAttribute('aria-pressed');
      }
    },
  };
}
