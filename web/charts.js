// SVG 차트 부품. 라이브러리 없이 요소와 속성만 쓰고, 색은 CSS 변수(class)로 준다(인라인 style 없음).
// 값은 언제나 표로도 읽을 수 있게 같은 화면에 표를 둔다(차트는 보조).

import { h } from './dom.js';
import { formatCompact, formatPnl, isNum } from './format.js';
import { dayNumber, formatDateWeekday } from './dates.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

export function svg(tag, attrs, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined) continue;
    el.setAttribute(key, String(value));
  }
  for (const child of children) {
    if (child === null || child === undefined) continue;
    el.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return el;
}

const f2 = (n) => n.toFixed(2);

/** 값의 범위에 0을 포함시키고, 위아래로 조금 여유를 둔다. */
function domainWithZero(values) {
  let lo = Math.min(0, ...values);
  let hi = Math.max(0, ...values);
  if (lo === hi) {
    lo -= 1;
    hi += 1;
  }
  const pad = (hi - lo) * 0.06;
  return { lo: lo === 0 ? 0 : lo - pad, hi: hi === 0 ? 0 : hi + pad };
}

/**
 * 누적 실현손익 곡선. points: [{date, realized_pnl, cumulative}] (날짜 오름차순).
 * 가로축은 날짜 간격대로(거래가 없던 날은 빈 간격). 누르거나 손가락을 움직이면 그 날의 값을 위 줄에 보여 준다.
 */
export function equityChart(points, { label }) {
  const pts = points.filter((p) => dayNumber(p.date) !== null && isNum(p.cumulative));
  const W = 320;
  const H = 180;
  const left = 8;
  const right = 8;
  const top = 12;
  const bottom = 22;
  const plotW = W - left - right;
  const plotH = H - top - bottom;
  const days = pts.map((p) => dayNumber(p.date));
  const d0 = days[0];
  const span = Math.max(1, days[days.length - 1] - d0);
  const { lo, hi } = domainWithZero(pts.map((p) => p.cumulative));
  const x = (i) => (pts.length === 1 ? left + plotW / 2 : left + ((days[i] - d0) / span) * plotW);
  const y = (v) => top + ((hi - v) / (hi - lo)) * plotH;

  const readout = h('p', { class: 'chart-readout', 'aria-live': 'polite' });
  const root = svg('svg', {
    class: 'chart-svg chart-touch',
    viewBox: `0 0 ${W} ${H}`,
    role: 'img',
    'aria-label': label,
    focusable: 'false',
  });
  const zeroY = y(0);
  root.append(
    svg('line', { class: 'chart-zero', x1: left, x2: W - right, y1: f2(zeroY), y2: f2(zeroY) }),
    svg('text', { class: 'chart-label', x: left, y: f2(zeroY - 4) }, '0'),
  );
  // 위·아래 끝 값(줄여 쓴 값). 정확한 값은 표에 있다.
  const maxV = Math.max(...pts.map((p) => p.cumulative));
  const minV = Math.min(...pts.map((p) => p.cumulative));
  if (maxV > 0) root.append(svg('text', { class: 'chart-label', x: W - right, y: f2(y(maxV) - 4), 'text-anchor': 'end' }, `최고 ${formatCompact(maxV).text}`));
  if (minV < 0) root.append(svg('text', { class: 'chart-label', x: W - right, y: f2(Math.min(H - bottom - 2, y(minV) + 12)), 'text-anchor': 'end' }, `최저 ${formatCompact(minV).text}`));

  if (pts.length > 1) {
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${f2(x(i))} ${f2(y(p.cumulative))}`).join(' ');
    root.append(svg('path', { class: 'chart-line', d }));
  }
  const last = pts.length - 1;
  root.append(
    svg('circle', { class: `chart-end ${pts[last].cumulative >= 0 ? 'end-plus' : 'end-minus'}`, cx: f2(x(last)), cy: f2(y(pts[last].cumulative)), r: 4 }),
  );
  // 가로축: 첫날과 마지막 날
  root.append(svg('text', { class: 'chart-label', x: left, y: H - 6 }, pts[0].date.slice(2).replaceAll('-', '.')));
  if (pts.length > 1) root.append(svg('text', { class: 'chart-label', x: W - right, y: H - 6, 'text-anchor': 'end' }, pts[last].date.slice(2).replaceAll('-', '.')));

  // 누르거나 움직이면 가장 가까운 날을 보여 준다.
  const guide = svg('line', { class: 'chart-guide', x1: 0, x2: 0, y1: top, y2: top + plotH, visibility: 'hidden' });
  const dot = svg('circle', { class: 'chart-dot', cx: 0, cy: 0, r: 5, visibility: 'hidden' });
  root.append(guide, dot);
  const show = (i) => {
    const p = pts[i];
    readout.textContent = `${formatDateWeekday(p.date)} · 그날 ${formatPnl(p.realized_pnl).text} · 누적 ${formatPnl(p.cumulative).text}`;
    const px = f2(x(i));
    guide.setAttribute('x1', px);
    guide.setAttribute('x2', px);
    guide.setAttribute('visibility', 'visible');
    dot.setAttribute('cx', px);
    dot.setAttribute('cy', f2(y(p.cumulative)));
    dot.setAttribute('visibility', 'visible');
  };
  const nearest = (event) => {
    const rect = root.getBoundingClientRect();
    if (!rect.width) return last;
    const vx = ((event.clientX - rect.left) / rect.width) * W;
    let best = 0;
    for (let i = 1; i < pts.length; i += 1) if (Math.abs(x(i) - vx) < Math.abs(x(best) - vx)) best = i;
    return best;
  };
  root.addEventListener('pointermove', (event) => show(nearest(event)));
  root.addEventListener('pointerdown', (event) => show(nearest(event)));
  readout.textContent = `마지막 ${formatDateWeekday(pts[last].date)} · 누적 ${formatPnl(pts[last].cumulative).text}`;

  return h('div', { class: 'chart' }, readout, root);
}

/**
 * 0을 가운데 두는 막대(이익은 위·빨강, 손실은 아래·파랑). items: [{label, value, title}].
 * value가 null인 칸은 막대 없이 이름만 둔다.
 */
export function divergingBars(items, { label }) {
  const W = 320;
  const H = 170;
  const left = 8;
  const right = 8;
  const top = 12;
  const bottom = 22;
  const plotW = W - left - right;
  const plotH = H - top - bottom;
  const values = items.map((i) => i.value).filter(isNum);
  const { lo, hi } = domainWithZero(values.length ? values : [0]);
  const y = (v) => top + ((hi - v) / (hi - lo)) * plotH;
  const slot = plotW / items.length;
  const barW = Math.min(26, slot * 0.5);
  const readout = h('p', { class: 'chart-readout', 'aria-live': 'polite' }, '막대를 누르면 값이 나옵니다.');
  const root = svg('svg', { class: 'chart-svg', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': label, focusable: 'false' });
  const zeroY = y(0);
  root.append(svg('line', { class: 'chart-zero', x1: left, x2: W - right, y1: f2(zeroY), y2: f2(zeroY) }));
  items.forEach((item, i) => {
    const cx = left + slot * (i + 0.5);
    if (isNum(item.value) && item.value !== 0) {
      const y1 = y(item.value);
      const height = Math.max(1.5, Math.abs(zeroY - y1));
      const bar = svg(
        'rect',
        {
          class: item.value > 0 ? 'bar-plus' : 'bar-minus',
          x: f2(cx - barW / 2),
          y: f2(item.value > 0 ? zeroY - height : zeroY),
          width: f2(barW),
          height: f2(height),
          rx: 2,
        },
        svg('title', null, item.title),
      );
      root.append(bar);
    }
    // 누르기 쉬운 넓은 영역(보이지 않음)
    const hit = svg('rect', { class: 'chart-hit', x: f2(left + slot * i), y: top, width: f2(slot), height: plotH });
    hit.addEventListener('pointerdown', () => {
      readout.textContent = item.title;
    });
    root.append(hit);
    root.append(svg('text', { class: 'chart-label', x: f2(cx), y: H - 6, 'text-anchor': 'middle' }, item.label));
  });
  return h('div', { class: 'chart' }, readout, root);
}
