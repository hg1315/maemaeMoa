// 달 선택과 월·년 종합 보기. 기록 수·금액은 API 응답이며 화면에서 기간 합계를 만들지 않는다.
import { h, uid } from './dom.js';
import { getCalendarMonths, getCalendarOverview, onDataChange } from './state.js';
import { openModal, focusSheetStart, historySettled } from './components.js';
import { formatMonth, parseMonth } from './dates.js';
import { formatWon, groupDigits } from './format.js';
import { pnlNode } from './trades.js';

const yearOk = (value) => /^[0-9]{4}$/.test(String(value)) && Number(value) >= 1900 && Number(value) <= 9999;
const hasRecords = (row) => Boolean(row && (row.record_assets > 0 || row.uploaded_assets > 0 || row.trades > 0));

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

export function openMonthPicker({ month, basis = 'record', onSelect }) {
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
    h('p', { class: 'hint' }, `${basis === 'upload' ? '업로드일' : '기록일'} 기준 사진 또는 거래가 있는 달을 초록색으로 표시합니다.`),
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
      const data = await getCalendarMonths(String(year), basis);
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

function metrics(row) {
  const line = (label, value) => h('div', { class: 'sum-row' }, h('dt', null, label), h('dd', { class: 'num' }, value));
  return h('dl', { class: 'sum-rows overview-metrics' },
    line('기록한 사진', `${groupDigits(row.record_assets)}장`),
    line('업로드한 사진', `${groupDigits(row.uploaded_assets)}장`),
    line('거래', `${groupDigits(row.trades)}건`),
    line('실현손익', pnlNode(row.realized_pnl)),
    line('매수 금액', formatWon(row.buy_amount)),
    line('매도 금액', formatWon(row.sell_amount)),
  );
}

function missingNote(row) {
  const notes = [];
  if (row.missing_amount > 0) notes.push(`금액 없는 거래 ${groupDigits(row.missing_amount)}건은 금액 합계에서 빠졌습니다.`);
  if (row.missing_pnl > 0) notes.push(`실현손익 없는 매도 ${groupDigits(row.missing_pnl)}건은 손익 합계에서 빠졌습니다.`);
  return notes.length ? h('p', { class: 'hint' }, notes.join(' ')) : null;
}

const emptyPeriod = (period) => ({ period, record_assets: 0, uploaded_assets: 0, trades: 0,
  buy_amount: null, sell_amount: null, realized_pnl: null, missing_amount: 0, missing_pnl: 0 });

export function renderCalendarOverview(container, { unit, year, selectedMonth, onMonth, onYear }) {
  let token = 0;
  let closed = false;
  const body = h('div', { class: 'calendar-overview-body' });
  const title = h('h2', { class: 'section-title' }, unit === 'year' ? '연도별 종합' : `${year}년 월별 종합`);
  const root = h('div', { class: 'calendar-overview' }, title,
    unit === 'month' ? yearControl(year, onYear) : null, body);
  container.replaceChildren(root);
  async function load() {
    const mine = ++token;
    body.replaceChildren(h('p', { class: 'list-status', role: 'status' }, '종합 기록을 불러오는 중…'));
    try {
      const data = await getCalendarOverview(unit, String(year));
      if (closed || mine !== token || !root.isConnected) return;
      if (!data.totals || !Array.isArray(data.items) || data.unit !== unit) throw new Error('종합 기록 응답을 읽지 못했습니다.');
      const byPeriod = new Map(data.items.map((row) => [row.period, row]));
      const periods = unit === 'month'
        ? Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`)
        : data.items.map((row) => row.period);
      body.replaceChildren(...[
        h('section', { class: 'card overview-total' },
          h('h3', { class: 'section-title' }, unit === 'year' ? '전체 기간 합계' : `${year}년 합계`),
          metrics(data.totals), missingNote(data.totals)),
        !data.items.length ? h('p', { class: 'list-status', role: 'status' }, '아직 이 기간에 사진과 거래 기록이 없습니다.') : null,
        h('div', { class: 'calendar-period-grid' }, periods.map((period) => {
          const row = byPeriod.get(period) || emptyPeriod(period);
          const recorded = hasRecords(row);
          return h('article', { class: `card calendar-period${recorded ? ' has-records' : ''}${period === selectedMonth ? ' is-selected' : ''}` },
            h('h3', null, h('button', { type: 'button', class: 'btn period-open',
              onclick: () => unit === 'year' ? onYear(Number(period)) : onMonth(period),
              'aria-label': `${unit === 'year' ? `${period}년` : formatMonth(period)}, ${recorded ? '기록 있음' : '기록 없음'}, ${unit === 'year' ? '월별' : '일별'} 보기`,
            }, unit === 'year' ? `${period}년` : formatMonth(period), ' ›')),
            h('p', { class: 'month-record-note' }, recorded ? '기록 있음' : '기록 없음'),
            metrics(row), missingNote(row));
        })),
      ].filter((node) => node !== null));
    } catch (err) {
      if (closed || mine !== token || !root.isConnected) return;
      body.replaceChildren(h('p', { class: 'list-status is-error', role: 'alert' }, `종합 기록을 불러오지 못했습니다. ${err.message}`),
        h('button', { type: 'button', class: 'btn', onclick: load }, '다시 조회'));
    }
  }
  const stop = onDataChange(() => { if (!root.isConnected) dispose(); else load(); });
  function dispose() { closed = true; token += 1; stop(); }
  load();
  return dispose;
}
