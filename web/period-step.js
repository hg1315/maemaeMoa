// 월별·연도별 기간과 `‹ 2026년 11월 ›` 이동 줄(계약 F32 홈, F33 배당금). 미래 달·해로는 가지 않는다.

import { h } from './dom.js';
import { addMonths, formatMonth, monthRange, parseMonth } from './dates.js';

const YEAR = /^\d{4}$/;

export function currentMonth(today) {
  return today.slice(0, 7);
}

export function currentYear(today) {
  return today.slice(0, 4);
}

/** 'YYYY-MM'이고 이번 달 이후가 아니면 그 값, 아니면 null. */
export function pastMonth(value, today) {
  return parseMonth(value) && value <= currentMonth(today) ? value : null;
}

/** 'YYYY'이고 올해 이후가 아니면 그 값, 아니면 null. */
export function pastYear(value, today) {
  return typeof value === 'string' && YEAR.test(value) && Number(value) >= 1 && value <= currentYear(today) ? value : null;
}

export function yearRange(year) {
  return { from: `${year}-01-01`, to: `${year}-12-31` };
}

export { monthRange };

function stepYear(year, n) {
  const next = Number(year) + n;
  return next >= 1 && next <= 9999 ? String(next).padStart(4, '0') : year;
}

export function formatYear(year) {
  return `${Number(year)}년`;
}

/**
 * 이동 줄. unit: 'month'|'year', value: 'YYYY-MM'|'YYYY', onGo(next): 이전·다음을 눌렀을 때.
 * 다음 값이 오늘보다 뒤면 다음 단추는 비활성.
 */
export function periodStepper({ unit, value, today, onGo }) {
  const isMonth = unit === 'month';
  const prev = isMonth ? addMonths(value, -1) : stepYear(value, -1);
  const next = isMonth ? addMonths(value, 1) : stepYear(value, 1);
  const limit = isMonth ? currentMonth(today) : currentYear(today);
  const text = isMonth ? formatMonth(value) : formatYear(value);
  const btn = (target, label, glyph, enabled) =>
    h(
      'button',
      {
        type: 'button',
        class: 'icon-btn period-step-btn',
        'aria-label': label,
        disabled: !enabled,
        onclick: () => onGo(target),
      },
      h('span', { 'aria-hidden': 'true' }, glyph),
    );
  return h(
    'div',
    { class: 'period-step', role: 'group', 'aria-label': isMonth ? '달 이동' : '해 이동' },
    btn(prev, isMonth ? '이전 달' : '이전 해', '‹', prev !== value),
    h('p', { class: 'period-step-label num', 'aria-live': 'polite' }, text),
    btn(next, isMonth ? '다음 달' : '다음 해', '›', next !== value && next <= limit),
  );
}
