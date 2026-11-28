// 손가락 동작 도우미(F8-4). 세로 스크롤과 가로 넘기기가 서로 가로채지 않게 방향을 먼저 정한다:
// 10px 움직인 뒤 가로가 크면 넘기기, 세로면 손을 뗀다(브라우저가 스크롤한다, touch-action: pan-y).
// 손가락을 따라 움직이는 값은 CSSOM으로 --swipe-x에 넣고, 끝나면 지운다.

import { reducedMotion } from './components.js';

/**
 * 좌우로 넘기기. onPrev(): 오른쪽으로 넘김(이전), onNext(): 왼쪽으로 넘김(다음).
 * 같은 일을 하는 단추가 따로 있어야 한다(이 동작은 덧붙인 지름길이다).
 */
export function swipeX(el, { onPrev, onNext, threshold = 60 } = {}) {
  el.classList.add('swipe-x');
  let id = null;
  let x0 = 0;
  let y0 = 0;
  let t0 = 0;
  let mode = null; // null | 'x' | 'off'
  let dx = 0;
  const clear = () => {
    el.classList.remove('is-swiping');
    el.style.removeProperty('--swipe-x');
    if (!el.getAttribute('style')) el.removeAttribute('style');
  };
  el.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse' || event.button > 0) return; // 마우스는 단추로
    id = event.pointerId;
    x0 = event.clientX;
    y0 = event.clientY;
    t0 = performance.now();
    mode = null;
    dx = 0;
  });
  el.addEventListener('pointermove', (event) => {
    if (event.pointerId !== id || mode === 'off') return;
    dx = event.clientX - x0;
    const dy = event.clientY - y0;
    if (mode === null) {
      if (Math.hypot(dx, dy) < 10) return;
      mode = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'x' : 'off';
      if (mode === 'x') {
        el.setPointerCapture(id);
        el.classList.add('is-swiping');
      }
    }
    if (mode === 'x' && !reducedMotion()) el.style.setProperty('--swipe-x', `${Math.round(dx * 0.6)}px`);
  });
  const end = (event) => {
    if (event.pointerId !== id) return;
    id = null;
    const was = mode;
    mode = null;
    clear();
    if (was !== 'x') return;
    const fast = Math.abs(dx) > 24 && Math.abs(dx) / Math.max(1, performance.now() - t0) > 0.5;
    if (dx <= -threshold || (fast && dx < 0)) onNext && onNext();
    else if (dx >= threshold || (fast && dx > 0)) onPrev && onPrev();
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', (event) => {
    if (event.pointerId === id) {
      id = null;
      mode = null;
      clear();
    }
  });
}
