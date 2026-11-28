// 캡처 확대 화면(F8-4): 두 손가락 벌려 키우기, 두 번 눌러 키우기·되돌리기, 키운 채 끌어 옮기기,
// 좌우로 넘겨 앞뒤 캡처, 아래로 끌어 닫기. 같은 일을 단추(닫기·이전·다음·축소·확대)와 키보드(←·→·+·−·0·Esc)로도 한다.
// 손가락을 따라 움직이는 값은 CSSOM(style.setProperty)으로 넣는다(CSP가 막는 것은 HTML style 속성과 <style> 주입).
// 방향을 먼저 정한다: 10px 움직인 뒤 가로면 넘기기, 아래면 닫기, 키운 상태면 옮기기.

import { h } from './dom.js';
import { openModal, reducedMotion } from './components.js';
import { originalUrl } from './format.js';
import { icon } from './icons.js';

const MAX_SCALE = 4;
const DOUBLE_SCALE = 2.5;
const SWIPE_PX = 60; // 이만큼 넘기면 앞뒤 캡처
const CLOSE_PX = 120; // 이만큼 내리면 닫기
const FLICK = 0.5; // px/ms

// 그리드·확인 화면에서 보던 캡처 순서(확대 화면의 앞뒤). 상세로 가기 전에 그리드가 알려 준다.
let browse = { ids: [], at: '' };
export function setBrowseList(ids, currentId) {
  browse = { ids: Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [], at: currentId };
}
export function browseListFor(id) {
  return browse.ids.includes(id) ? browse.ids : null;
}

/**
 * 확대 화면을 연다. asset: 처음 볼 캡처. list: 앞뒤로 넘길 캡처 id 목록(없으면 한 장만).
 * onChange(id): 다른 캡처로 넘긴 채 닫았을 때(상세가 그 캡처로 바뀐다).
 */
export function openViewer(asset, { list = null, onChange = null } = {}) {
  const ids = Array.isArray(list) && list.includes(asset.id) ? list : [asset.id];
  let index = ids.indexOf(asset.id);
  const startIndex = index;
  let scale = 1;
  let tx = 0;
  let ty = 0;

  const img = h('img', { class: 'viewer-img', src: originalUrl(asset), alt: '캡처 원본', draggable: 'false' });
  const stage = h('div', { class: 'viewer-stage' }, img);
  const label = h('span', { class: 'viewer-level', 'aria-live': 'polite' });
  const count = h('span', { class: 'viewer-count', 'aria-live': 'polite' });
  const btn = (name, aria, text = null) => h('button', { type: 'button', class: 'btn btn-icon', 'aria-label': aria }, text || icon(name, { size: 22 }));
  const closeBtn = h('button', { type: 'button', class: 'btn' }, '닫기');
  const prevBtn = btn('back', '이전 캡처');
  const nextBtn = btn('chevron', '다음 캡처');
  const outBtn = btn(null, '축소', '−');
  const inBtn = btn(null, '확대', '+');
  const many = ids.length > 1;
  const dialog = h(
    'dialog',
    { class: 'viewer', 'aria-label': '원본 크게 보기' },
    h(
      'div',
      { class: 'viewer-bar' },
      closeBtn,
      many ? h('div', { class: 'viewer-nav' }, prevBtn, count, nextBtn) : null,
      h('div', { class: 'viewer-zoom' }, outBtn, label, inBtn),
    ),
    stage,
  );

  // ----- 그리기 -----
  const animate = (on) => dialog.classList.toggle('is-animating', on && !reducedMotion());
  function apply() {
    img.style.setProperty('--vs', String(scale));
    img.style.setProperty('--vx', `${Math.round(tx)}px`);
    img.style.setProperty('--vy', `${Math.round(ty)}px`);
    label.textContent = scale <= 1.01 ? '화면 맞춤' : `${scale.toFixed(1)}배`;
    outBtn.disabled = scale <= 1.01;
    inBtn.disabled = scale >= MAX_SCALE - 0.01;
    dialog.classList.toggle('is-zoomed', scale > 1.01);
  }
  function syncNav() {
    count.textContent = `${index + 1} / ${ids.length}`;
    prevBtn.disabled = index <= 0;
    nextBtn.disabled = index >= ids.length - 1;
  }
  /** 키운 그림이 화면 밖으로 너무 나가지 않게 옮길 수 있는 범위를 막는다. */
  function clampPan() {
    const box = stage.getBoundingClientRect();
    const w = img.offsetWidth * scale;
    const hgt = img.offsetHeight * scale;
    const maxX = Math.max(0, (w - box.width) / 2);
    const maxY = Math.max(0, (hgt - box.height) / 2);
    tx = Math.max(-maxX, Math.min(maxX, tx));
    ty = Math.max(-maxY, Math.min(maxY, ty));
  }
  /** 화면의 한 점(px, py)을 기준으로 배율을 바꾼다(그 점이 손가락 아래에 머문다). */
  function zoomAt(next, px, py) {
    const box = stage.getBoundingClientRect();
    const cx = px - (box.left + box.width / 2);
    const cy = py - (box.top + box.height / 2);
    const s = Math.max(1, Math.min(MAX_SCALE, next));
    tx = cx - ((cx - tx) * s) / scale;
    ty = cy - ((cy - ty) * s) / scale;
    scale = s;
    if (scale <= 1.01) {
      scale = 1;
      tx = 0;
      ty = 0;
    }
    clampPan();
    apply();
  }
  function reset() {
    scale = 1;
    tx = 0;
    ty = 0;
    apply();
  }
  function go(next) {
    if (next < 0 || next >= ids.length || next === index) {
      animate(true);
      reset();
      return;
    }
    index = next;
    animate(false);
    reset();
    img.src = originalUrl({ id: ids[index] });
    syncNav();
  }
  function zoomButton(delta) {
    const box = stage.getBoundingClientRect();
    animate(true);
    zoomAt(scale + delta, box.left + box.width / 2, box.top + box.height / 2);
  }

  // ----- 손가락 -----
  const pointers = new Map(); // pointerId → {x, y}
  let gesture = null; // {mode, ...}
  let lastTap = { t: 0, x: 0, y: 0 };

  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

  stage.addEventListener('pointerdown', (event) => {
    if (event.button > 0) return;
    stage.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    animate(false);
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      gesture = { mode: 'pinch', d0: dist(a, b), s0: scale, m: mid(a, b) };
    } else if (pointers.size === 1) {
      gesture = { mode: 'pending', x0: event.clientX, y0: event.clientY, tx0: tx, ty0: ty, t0: performance.now(), moved: false };
    }
  });

  stage.addEventListener('pointermove', (event) => {
    if (!pointers.has(event.pointerId) || !gesture) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (gesture.mode === 'pinch' && pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      const m = mid(a, b);
      zoomAt((gesture.s0 * dist(a, b)) / Math.max(1, gesture.d0), m.x, m.y);
      return;
    }
    const dx = event.clientX - gesture.x0;
    const dy = event.clientY - gesture.y0;
    if (gesture.mode === 'pending') {
      if (Math.hypot(dx, dy) < 10) return;
      gesture.moved = true;
      // 방향을 먼저 정한다(세로 닫기와 가로 넘기기가 서로 가로채지 않게).
      if (scale > 1.01) gesture.mode = 'pan';
      else if (Math.abs(dx) > Math.abs(dy)) gesture.mode = many ? 'swipe' : 'none';
      else gesture.mode = dy > 0 ? 'dismiss' : 'none';
    }
    if (gesture.mode === 'pan') {
      tx = gesture.tx0 + dx;
      ty = gesture.ty0 + dy;
      clampPan();
      apply();
    } else if (gesture.mode === 'swipe') {
      // 끝에서는 덜 따라온다(더 넘길 캡처가 없다는 느낌)
      const edge = (dx > 0 && index === 0) || (dx < 0 && index === ids.length - 1);
      tx = edge ? dx / 3 : dx;
      apply();
    } else if (gesture.mode === 'dismiss') {
      ty = Math.max(0, dy);
      dialog.style.setProperty('--vfade', String(Math.max(0.3, 1 - ty / 400)));
      apply();
    }
  });

  const end = (event) => {
    if (!pointers.has(event.pointerId)) return;
    pointers.delete(event.pointerId);
    if (!gesture) return;
    if (gesture.mode === 'pinch') {
      if (pointers.size === 1) {
        const [p] = [...pointers.values()];
        gesture = { mode: 'pan', x0: p.x, y0: p.y, tx0: tx, ty0: ty, t0: performance.now(), moved: true };
      } else gesture = null;
      return;
    }
    const dx = event.clientX - gesture.x0;
    const dy = event.clientY - gesture.y0;
    const dt = Math.max(1, performance.now() - gesture.t0);
    const g = gesture;
    gesture = null;
    if (!g.moved) {
      // 두 번 눌러 키우기·되돌리기
      const now = performance.now();
      if (now - lastTap.t < 320 && Math.hypot(event.clientX - lastTap.x, event.clientY - lastTap.y) < 30) {
        lastTap = { t: 0, x: 0, y: 0 };
        animate(true);
        if (scale > 1.01) reset();
        else zoomAt(DOUBLE_SCALE, event.clientX, event.clientY);
      } else {
        lastTap = { t: now, x: event.clientX, y: event.clientY };
      }
      return;
    }
    if (g.mode === 'swipe') {
      if (dx < -SWIPE_PX || (dx < -20 && -dx / dt > FLICK)) go(index + 1);
      else if (dx > SWIPE_PX || (dx > 20 && dx / dt > FLICK)) go(index - 1);
      else {
        animate(true);
        reset();
      }
    } else if (g.mode === 'dismiss') {
      if (dy > CLOSE_PX || (dy > 30 && dy / dt > FLICK)) close();
      else {
        animate(true);
        dialog.style.removeProperty('--vfade');
        reset();
      }
    }
  };
  stage.addEventListener('pointerup', end);
  stage.addEventListener('pointercancel', end);
  // 마우스 휠(넓은 화면): Ctrl+휠이나 휠로 키우고 줄인다.
  stage.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault();
      animate(false);
      zoomAt(scale * (event.deltaY < 0 ? 1.15 : 1 / 1.15), event.clientX, event.clientY);
    },
    { passive: false },
  );

  // ----- 단추·키보드 -----
  const close = openModal(dialog, {
    onClose: () => {
      if (onChange && index !== startIndex) onChange(ids[index], index);
    },
  });
  closeBtn.addEventListener('click', () => close());
  prevBtn.addEventListener('click', () => go(index - 1));
  nextBtn.addEventListener('click', () => go(index + 1));
  outBtn.addEventListener('click', () => zoomButton(-1));
  inBtn.addEventListener('click', () => zoomButton(1));
  dialog.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowLeft' && scale <= 1.01) go(index - 1);
    else if (event.key === 'ArrowRight' && scale <= 1.01) go(index + 1);
    else if (event.key === '+' || event.key === '=') zoomButton(1);
    else if (event.key === '-') zoomButton(-1);
    else if (event.key === '0') {
      animate(true);
      reset();
    } else return;
    event.preventDefault();
  });
  img.addEventListener('load', () => {
    clampPan();
    apply();
  });
  syncNav();
  apply();
  closeBtn.focus();
  return close;
}
