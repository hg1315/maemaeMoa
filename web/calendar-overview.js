// 달 선택 시트와 선택한 기간 종합의 항목. 기록 수·금액은 API 응답이며 화면에서 기간 합계를 만들지 않는다.
// 월·년 격자판은 calendar-zoom.js(F12)에 있다.
import { h, uid } from './dom.js';
import { getCalendarMonths, onDataChange } from './state.js';
import { openModal, focusSheetStart, historySettled } from './components.js';
import { monthRange, parseMonth } from './dates.js';
import { formatWon, groupDigits } from './format.js';
import { pnlNode } from './trades.js';
import { missingNotes } from './view-trades.js';

const yearOk = (value) => /^[0-9]{4}$/.test(String(value)) && Number(value) >= 1900 && Number(value) <= 9999;

function yearControl(year, change) {
  const inputId = uid('cal-year');
  const input = h('input', { id: inputId, class: 'input cal-year-input', type: 'text', inputmode: 'numeric',
    maxlength: 4, value: String(year), 'aria-label': '연도' });
  const prev = h('button', { type: 'button', class: 'btn', 'aria-label': '이전 해' }, '‹');
  const next = h('button', { type: 'button', class: 'btn', 'aria-label': '다음 해' }, '›');
  const msg = h('p', { class: 'field-msg is-error', role: 'alert' });
  const form = h('form', { class: 'calendar-year-form', novalidate: true },
    prev, h('label', { class: 'visually-hidden', for: inputId }, '연도'), input,
    h('button', { type: 'submit', class: 'btn' }, '이동'), next,
  );
  const el = h('div', null, form, msg);
  function go(value) {
    if (!yearOk(value)) {
      msg.textContent = '연도는 1900~9999의 네 자리 숫자로 넣어 주세요.';
      input.focus();
      return;
    }
    year = Number(value);
    input.value = String(year);
    msg.textContent = '';
    prev.disabled = year === 1900;
    next.disabled = year === 9999;
    change(year);
  }
  prev.disabled = year === 1900;
  next.disabled = year === 9999;
  prev.addEventListener('click', () => go(year - 1));
  next.addEventListener('click', () => go(year + 1));
  form.addEventListener('submit', (event) => { event.preventDefault(); go(input.value.trim()); });
  return el;
}

/** 달 선택 시트. 초록은 사진(기록일) 또는 거래가 있는 달이다(달력의 사진 기준은 기록일 하나, F19). */
export function openMonthPicker({ month, onSelect }) {
  const parsed = parseMonth(month);
  let year = Math.max(1900, parsed.y);
  let token = 0;
  let closed = false;
  const titleId = uid('month-picker');
  const title = h('h2', { id: titleId, class: 'dialog-title', tabindex: '-1' }, '달 선택');
  const grid = h('div', { class: 'month-picker-grid', role: 'group', 'aria-label': '12개월' });
  const status = h('p', { class: 'list-status', role: 'status' });
  const retry = h('button', { type: 'button', class: 'btn', hidden: true }, '다시 조회');
  const cancel = h('button', { type: 'button', class: 'btn btn-block' }, '닫기');
  const control = yearControl(year, (next) => { year = next; load(); });
  const dialog = h('dialog', { class: 'dialog dialog-sheet', 'aria-labelledby': titleId },
    h('header', { class: 'sheet-head' }, title), control,
    h('p', { class: 'hint' }, '거래 또는 사진(기록일 기준)이 있는 달을 초록색으로 표시합니다.'),
    grid, status, retry, cancel,
  );
  let stop = () => {};
  const close = openModal(dialog, { onClose: () => { closed = true; token += 1; stop(); } });
  cancel.addEventListener('click', close);
  function paint(rows = null) {
    const map = new Map((rows || []).map((row) => [row.month, row]));
    grid.replaceChildren(...Array.from({ length: 12 }, (_, i) => {
      const value = `${year}-${String(i + 1).padStart(2, '0')}`;
      const row = map.get(value);
      const recorded = row && (row.assets > 0 || row.trades > 0);
      const note = rows === null ? '확인 중' : recorded ? '기록 있음' : '기록 없음';
      return h('button', { type: 'button',
        class: `btn month-choice${recorded ? ' has-records' : ''}${value === month ? ' is-selected' : ''}`,
        'aria-pressed': String(value === month), 'aria-label': `${year}년 ${i + 1}월, ${note}`,
        onclick: async () => { close(); await historySettled(); onSelect(value); },
      }, h('span', null, `${i + 1}월`), h('span', { class: 'month-record-note' }, note));
    }));
  }
  async function load() {
    const mine = ++token;
    retry.hidden = true;
    status.textContent = '기록 있는 달을 확인하는 중…';
    paint();
    try {
      const data = await getCalendarMonths(String(year), 'record');
      if (closed || mine !== token) return;
      if (!Array.isArray(data.months)) throw new Error('달 목록 응답을 읽지 못했습니다.');
      paint(data.months);
      status.textContent = data.months.length ? '' : '이 해에는 사진과 거래 기록이 없습니다.';
    } catch (err) {
      if (closed || mine !== token) return;
      status.textContent = `기록 유무를 확인하지 못했습니다. ${err.message}`;
      // 실패를 빈 달로 표시하지 않는다.
      for (const note of grid.querySelectorAll('.month-record-note')) note.textContent = '확인 필요';
      for (const btn of grid.querySelectorAll('button')) btn.setAttribute('aria-label', `${btn.textContent}, 기록 유무 확인 필요`);
      retry.hidden = false;
    }
  }
  retry.addEventListener('click', load);
  stop = onDataChange(() => { if (!closed) load(); });
  load();
  focusSheetStart(title, null);
}

/** 선택한 기간 종합의 항목. 값은 /api/calendar/overview의 그 기간 행 그대로다. 사진은 기록일 기준만 보인다(F19). */
export function overviewMetrics(row) {
  const line = (label, value) => h('div', { class: 'sum-row' }, h('dt', null, label), h('dd', { class: 'num' }, value));
  return h('dl', { class: 'sum-rows overview-metrics' },
    line('기록한 사진', `${groupDigits(row.record_assets)}장`),
    line('거래', `${groupDigits(row.trades)}건`),
    line('실현손익', pnlNode(row.realized_pnl)),
    line('매수 금액', formatWon(row.buy_amount)),
    line('매도 금액', formatWon(row.sell_amount)),
  );
}

/** 합계에서 빠진 거래 안내. period: 'YYYY-MM'(그 달), 'YYYY'(그해), ''(전체 기간). 누르면 그 기간의 거래 내역으로 간다. */
export function overviewMissing(row) {
  const period = typeof row.period === 'string' ? row.period : '';
  const base = /^\d{4}-\d{2}$/.test(period)
    ? monthRange(period)
    : /^\d{4}$/.test(period)
      ? { from: `${period}-01-01`, to: `${period}-12-31` }
      : {};
  return missingNotes(row, base, {
    amount: (n) => `금액 없는 거래 ${n}건은 금액 합계에서 빠졌습니다.`,
    pnl: (n) => `실현손익 없는 매도 ${n}건은 손익 합계에서 빠졌습니다.`,
  });
}

/** 자료가 없는 기간: 건수 0, 통화 null(화면에는 '—'). */
export const emptyPeriod = (period) => ({ period, record_assets: 0, uploaded_assets: 0, trades: 0,
  buy_amount: null, sell_amount: null, realized_pnl: null, missing_amount: 0, missing_pnl: 0 });
