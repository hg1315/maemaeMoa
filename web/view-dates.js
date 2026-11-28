// 날짜별: 월 달력. 기본은 '거래' 보기(날마다 실현손익과 거래 수, 그 달 합계), 전환하면 기존 '사진' 보기(기록일/업로드일, 사진 수).
// 날을 누르면 그날의 거래(정확한 값)와 사진을 아래에 보여 준다.
// 데이터: /api/dashboard?from=&to= 의 by_date·totals, /api/trades?date=, /api/calendar, /api/assets.

import { h } from './dom.js';
import { api } from './api.js';
import { getCalendar, getDashboard, getStats } from './state.js';
import { captureGrid } from './grid.js';
import { NONE, formatCompact, formatCount, formatPnl, formatWon, groupDigits, isNum } from './format.js';
import {
  WEEKDAYS,
  addDays,
  addMonths,
  daysInMonth,
  formatDateLong,
  formatMonth,
  isValidYmd,
  monthOf,
  monthRange,
  parseMonth,
  todayYmd,
  weekday,
  ymd,
} from './dates.js';
import { openTradeDialog, pnlNode, tradePager } from './trades.js';
import { tradesHash } from './view-trades.js';
import { openMonthPicker, renderCalendarOverview } from './calendar-overview.js';

const BASIS_NOTE = {
  record: '기록일 기준: 사진에 직접 연결한 날짜로 봅니다. 날짜가 여러 개인 사진은 각 날짜에 모두 나옵니다.',
  upload: '업로드일 기준: 서버에 올린 날(한국 시간)로 봅니다. 기록 날짜와 다를 수 있습니다.',
};

function num(n) {
  return isNum(n) ? n : null;
}

function sumRow(label, value) {
  return h('div', { class: 'sum-row' }, h('dt', null, label), h('dd', { class: 'num' }, value));
}

export async function renderDates(container, route, ctx) {
  const today = todayYmd();
  const params = route.params;
  let mode = params.get('view') === 'photos' ? 'photos' : 'trades';
  let basis = params.get('basis') === 'upload' ? 'upload' : 'record';
  let selected = isValidYmd(params.get('date')) ? params.get('date') : today;
  let month = parseMonth(params.get('month')) ? params.get('month') : monthOf(selected);
  let unit = params.get('unit') === 'month' || params.get('unit') === 'year' ? params.get('unit') : 'day';
  let disposeOverview = null;
  let monthToken = 0;
  let dayToken = 0;
  let photoToken = 0;
  const cells = new Map(); // 'YYYY-MM-DD' → {btn, line1, line2}

  // ----- 뼈대 -----
  const tradesBtn = h('button', { type: 'button', class: 'seg-btn', onclick: () => setMode('trades') }, '거래');
  const photosBtn = h('button', { type: 'button', class: 'seg-btn', onclick: () => setMode('photos') }, '사진');
  const recordBtn = h('button', { type: 'button', class: 'seg-btn', onclick: () => setBasis('record') }, '기록일');
  const uploadBtn = h('button', { type: 'button', class: 'seg-btn', onclick: () => setBasis('upload') }, '업로드일');
  const basisRow = h(
    'div',
    { class: 'basis-row' },
    h('div', { class: 'segmented', role: 'group', 'aria-label': '사진 날짜 기준' }, recordBtn, uploadBtn),
  );
  const note = h('p', { class: 'hint' });

  const monthTitle = h('button', { type: 'button', class: 'btn cal-title month-select-title', 'aria-live': 'polite', onclick: () =>
    openMonthPicker({ month, basis: mode === 'photos' ? basis : 'record', onSelect: openDayMonth }),
  });
  const grid = h('div', { class: 'cal-grid' });
  const calendarStatus = h('p', { class: 'list-status', role: 'status' });
  const legend = h('p', { class: 'hint cal-legend' });
  const calendar = h(
    'section',
    { class: 'card calendar', 'aria-label': '달력' },
    h(
      'div',
      { class: 'cal-head' },
      h('button', { type: 'button', class: 'btn btn-icon', 'aria-label': '이전 달', onclick: () => shiftMonth(-1) }, '‹'),
      monthTitle,
      h('button', { type: 'button', class: 'btn btn-icon', 'aria-label': '다음 달', onclick: () => shiftMonth(1) }, '›'),
      h('button', { type: 'button', class: 'btn', onclick: () => goTo(today) }, '오늘'),
    ),
    h(
      'div',
      { class: 'cal-weekdays', 'aria-hidden': 'true' },
      WEEKDAYS.map((name, index) => h('span', { class: index === 0 ? 'is-sun' : index === 6 ? 'is-sat' : null }, name)),
    ),
    grid,
    calendarStatus,
    legend,
  );
  const monthSum = h('section', { class: 'card month-sum', 'aria-label': '이 달 합계' });

  const dayTitle = h('h2', { class: 'day-title' });
  const tradesBox = h('section', { class: 'card day-block' });
  const photosCount = h('p', { class: 'hint', role: 'status' });
  const photosList = h('div');
  const photoAdd = h('button', { type: 'button', class: 'btn btn-small', onclick: () => ctx.go('#/upload') }, '캡처 추가');
  const photosBox = h(
    'section',
    { class: 'card day-block' },
    h('div', { class: 'day-card-head' }, h('div', null, h('h3', { class: 'block-title' }, '이날의 캡처'), photosCount), photoAdd),
    photosList,
  );
  const day = h(
    'section',
    { class: 'day' },
    h(
      'div',
      { class: 'day-head' },
      h('button', { type: 'button', class: 'btn btn-icon', 'aria-label': '이전 날', onclick: () => shiftDay(-1) }, '‹'),
      dayTitle,
      h('button', { type: 'button', class: 'btn btn-icon', 'aria-label': '다음 날', onclick: () => shiftDay(1) }, '›'),
    ),
    tradesBox,
    photosBox,
  );

  const levelButtons = ['day', 'month', 'year'].map((value, i) =>
    h('button', { type: 'button', class: 'seg-btn', onclick: () => setUnit(value) }, ['일', '월', '년'][i]));
  const levelSwitch = h('div', { class: 'segmented segmented-fill calendar-levels', role: 'group', 'aria-label': '일·월·년 보기' }, levelButtons);
  const modeSwitch = h('div', { class: 'segmented', role: 'group', 'aria-label': '달력 보기' }, tradesBtn, photosBtn);
  const overview = h('section', { hidden: true, 'aria-label': '월·년 종합 보기' });
  const root = h(
    'section',
    { class: 'view' },
    h(
      'div',
      { class: 'view-head' },
      h('h1', { class: 'view-title' }, '달력'),
      modeSwitch,
    ),
    levelSwitch,
    basisRow,
    note,
    calendar,
    monthSum,
    day,
    overview,
  );
  container.replaceChildren(root);

  // ----- 주소 -----
  function syncRoute() {
    const query = new URLSearchParams();
    if (selected !== today) query.set('date', selected);
    if (month !== monthOf(selected)) query.set('month', month);
    if (unit !== 'day') query.set('unit', unit);
    if (mode === 'photos') query.set('view', 'photos');
    if (mode === 'photos' && basis !== 'record') query.set('basis', basis);
    const qs = query.toString();
    ctx.replaceRoute(qs ? `#/calendar?${qs}` : '#/calendar');
  }

  // ----- 보기·기준 -----
  function renderMode() {
    tradesBtn.setAttribute('aria-pressed', String(mode === 'trades'));
    photosBtn.setAttribute('aria-pressed', String(mode === 'photos'));
    recordBtn.setAttribute('aria-pressed', String(basis === 'record'));
    uploadBtn.setAttribute('aria-pressed', String(basis === 'upload'));
    basisRow.hidden = unit !== 'day' || mode !== 'photos';
    modeSwitch.hidden = unit !== 'day';
    note.hidden = unit !== 'day';
    calendar.hidden = unit !== 'day';
    day.hidden = unit !== 'day';
    overview.hidden = unit === 'day';
    for (const [i, btn] of levelButtons.entries()) btn.setAttribute('aria-pressed', String(['day', 'month', 'year'][i] === unit));
    note.textContent = mode === 'photos' ? BASIS_NOTE[basis] : '';
    monthSum.hidden = unit !== 'day' || mode !== 'trades';
    legend.textContent =
      mode === 'trades'
        ? '칸의 금액은 그날 매도에 적힌 실현손익을 줄여 쓴 값입니다(+ 이익, - 손실). 날을 누르면 정확한 값이 나옵니다.'
        : '칸의 숫자는 그날의 사진 수입니다.';
    calendar.classList.toggle('is-trades', mode === 'trades');
  }

  function paintOverview() {
    if (disposeOverview) disposeOverview();
    disposeOverview = null;
    if (unit === 'day') return;
    disposeOverview = renderCalendarOverview(overview, { unit, year: Math.max(1900, Number(month.slice(0, 4))),
      selectedMonth: month, onMonth: openDayMonth,
      onYear: (year) => {
        month = `${year}-${month.slice(5, 7)}`;
        unit = 'month';
        renderMode();
        syncRoute();
        paintOverview();
      },
    });
  }

  function setUnit(value) {
    if (unit === value) return;
    unit = value;
    renderMode();
    syncRoute();
    paintOverview();
    if (unit === 'day') { renderCalendar(); renderDay(); }
  }

  function openDayMonth(value) {
    if (!root.isConnected) return;
    month = value;
    // 같은 달을 다시 고르면 선택한 날짜를 유지한다.
    if (monthOf(selected) !== month) selected = `${month}-01`;
    unit = 'day';
    renderMode();
    syncRoute();
    paintOverview();
    renderCalendar();
    renderDay();
  }

  function setMode(next) {
    if (mode === next) return;
    mode = next;
    renderMode();
    renderCalendar();
    syncRoute();
    renderPhotos();
  }

  function setBasis(next) {
    if (basis === next) return;
    basis = next;
    renderMode();
    renderCalendar();
    syncRoute();
    renderPhotos();
  }

  // ----- 달력 -----
  function markSelected() {
    for (const [date, cell] of cells) {
      const on = date === selected;
      cell.btn.classList.toggle('is-selected', on);
      cell.btn.setAttribute('aria-pressed', String(on));
    }
  }

  function renderCalendar() {
    const { y, m } = parseMonth(month);
    monthTitle.textContent = formatMonth(month);
    monthTitle.setAttribute('aria-label', `${formatMonth(month)} · 연도와 달 선택`);
    cells.clear();
    const nodes = [];
    const lead = weekday(y, m, 1);
    for (let i = 0; i < lead; i += 1) nodes.push(h('span', { class: 'cal-blank', 'aria-hidden': 'true' }));
    const total = daysInMonth(y, m);
    for (let d = 1; d <= total; d += 1) {
      const date = ymd(y, m, d);
      const line1 = h('span', { class: 'cal-line cal-pnl', 'aria-hidden': 'true' });
      const line2 = h('span', { class: 'cal-line cal-count', 'aria-hidden': 'true' });
      const btn = h(
        'button',
        {
          type: 'button',
          class: date === today ? 'cal-day is-today' : 'cal-day',
          'aria-pressed': 'false',
          'aria-label': dayLabel(date, []),
          onclick: () => select(date),
        },
        h('span', { class: 'cal-num' }, d),
        line1,
        line2,
      );
      cells.set(date, { btn, line1, line2 });
      nodes.push(btn);
    }
    grid.replaceChildren(...nodes);
    markSelected();
    loadMonth();
  }

  function dayLabel(date, extra) {
    const parts = [formatDateLong(date)];
    if (date === today) parts.push('오늘');
    return [...parts, ...extra].join(', ');
  }

  async function loadMonth() {
    monthToken += 1;
    const token = monthToken;
    calendarStatus.textContent = '';
    if (mode === 'photos') {
      monthSum.replaceChildren();
      try {
        const days = await getCalendar(month, basis);
        if (token !== monthToken) return;
        for (const entry of days) {
          const cell = cells.get(entry.date);
          if (!cell || !(entry.count > 0)) continue;
          cell.btn.classList.add('has-records');
          cell.line2.textContent = entry.count > 99 ? '99+' : String(entry.count);
          cell.btn.setAttribute('aria-label', dayLabel(entry.date, [`사진 ${entry.count}장`]));
        }
      } catch (err) {
        if (token === monthToken) calendarStatus.textContent = `달력 표시를 불러오지 못했습니다. ${err.message}`;
      }
      return;
    }

    monthSum.replaceChildren(h('p', { class: 'list-status', role: 'status' }, '불러오는 중…'));
    const range = monthRange(month);
    let data;
    try {
      data = await getDashboard({ from: range.from, to: range.to, scope: 'all' });
    } catch (err) {
      if (token !== monthToken) return;
      calendarStatus.textContent = `달력 표시를 불러오지 못했습니다. ${err.message}`;
      monthSum.replaceChildren(
        h('p', { class: 'list-status', role: 'alert' }, '이 달 합계를 불러오지 못했습니다.'),
        h('button', { type: 'button', class: 'btn', onclick: () => loadMonth() }, '다시 시도'),
      );
      return;
    }
    if (token !== monthToken) return;
    const byDate = Array.isArray(data.by_date) ? data.by_date : [];
    for (const entry of byDate) {
      const cell = cells.get(entry.date);
      const trades = num(entry.trades);
      if (!cell || !(trades > 0)) continue;
      const pnl = num(entry.realized_pnl);
      const extra = [`거래 ${groupDigits(trades)}건`];
      cell.btn.classList.add('has-trades');
      if (pnl !== null) {
        const c = formatCompact(pnl);
        cell.line1.textContent = c.text;
        cell.line1.className = `cal-line cal-pnl num ${c.cls}`;
        cell.btn.classList.toggle('day-plus', pnl > 0);
        cell.btn.classList.toggle('day-minus', pnl < 0);
        extra.push(`실현손익 ${formatPnl(pnl).text}`);
      }
      cell.line2.textContent = `${trades > 99 ? '99+' : trades}건`;
      cell.btn.setAttribute('aria-label', dayLabel(entry.date, extra));
    }
    monthSum.replaceChildren(...monthSummary(data, byDate).filter(Boolean));
  }

  function monthSummary(data, byDate) {
    const t = data && data.totals && typeof data.totals === 'object' ? data.totals : {};
    const range = monthRange(month);
    const title = h('h2', { class: 'section-title' }, `${formatMonth(month)} 합계`);
    if (!(num(t.trades) > 0)) {
      const nodes = [title, h('p', { class: 'hint' }, '이 달에는 거래가 없습니다.')];
      const r = data && data.range ? data.range : {};
      const last = isValidYmd(r.last_date) ? r.last_date : null;
      if (last && monthOf(last) !== month) {
        nodes.push(
          h(
            'button',
            { type: 'button', class: 'btn btn-primary', onclick: () => goTo(last) },
            `최근 거래가 있는 달로 · ${formatMonth(monthOf(last))}`,
          ),
        );
      } else if (!last) {
        nodes.push(h('p', { class: 'hint' }, '아직 거래 기록이 없습니다. ‘+ 기록’에서 캡처를 올리거나 거래를 직접 입력하세요.'));
      }
      return nodes;
    }
    let plus = 0;
    let minus = 0;
    let even = 0;
    for (const entry of byDate) {
      const v = num(entry.realized_pnl);
      if (v === null) continue;
      if (v > 0) plus += 1;
      else if (v < 0) minus += 1;
      else even += 1;
    }
    const dayText =
      plus + minus + even > 0
        ? [`이익 ${plus}일`, `손실 ${minus}일`, even ? `본전 ${even}일` : null].filter(Boolean).join(' · ')
        : NONE;
    const notes = [];
    if (num(t.unconfirmed) > 0) notes.push(`확인 전 거래 ${groupDigits(t.unconfirmed)}건이 들어 있습니다.`);
    if (num(t.missing_amount) > 0) notes.push(`금액 없는 거래 ${groupDigits(t.missing_amount)}건은 금액 합계에서 빠졌습니다.`);
    if (num(t.missing_pnl) > 0) notes.push(`실현손익이 적히지 않은 매도 ${groupDigits(t.missing_pnl)}건은 실현손익 합계에서 빠졌습니다.`);
    return [
      title,
      h('p', { class: 'summary-label' }, '실현손익'),
      h('p', { class: 'month-pnl' }, pnlNode(num(t.realized_pnl))),
      h(
        'dl',
        { class: 'sum-rows' },
        sumRow('매수 금액', formatWon(num(t.buy_amount))),
        sumRow('매도 금액', formatWon(num(t.sell_amount))),
        sumRow('거래', `${formatCount(num(t.trades))} · 매수 ${formatCount(num(t.buy_count))} · 매도 ${formatCount(num(t.sell_count))}`),
        sumRow('손익 난 날', dayText),
      ),
      notes.length ? h('div', { class: 'notice notice-soft' }, notes.map((text) => h('p', null, text))) : null,
      h('a', { class: 'btn btn-block', href: tradesHash({ from: range.from, to: range.to }) }, '이 달 거래 내역 보기'),
    ];
  }

  function shiftMonth(delta) {
    month = addMonths(month, delta);
    renderCalendar();
    syncRoute();
  }

  // ----- 선택한 날 -----
  function select(date) {
    selected = date;
    markSelected();
    syncRoute();
    renderDay();
  }

  function goTo(date) {
    selected = date;
    if (month !== monthOf(date)) {
      month = monthOf(date);
      renderCalendar();
    } else {
      markSelected();
    }
    syncRoute();
    renderDay();
  }

  function shiftDay(delta) {
    goTo(addDays(selected, delta));
  }

  /** 거래가 바뀌면(추가·수정·삭제·확인) 달력 칸과 합계, 그날 요약을 다시 읽는다. */
  function tradesChanged() {
    loadMonth();
    loadDaySummary();
  }

  const daySum = h('div', { class: 'day-sum' });
  const dayTradeCount = h('p', { class: 'hint', role: 'status' });
  let dayPager = null;

  async function loadDaySummary() {
    const token = dayToken;
    const date = selected;
    let data;
    try {
      data = await getDashboard({ from: date, to: date, scope: 'all' });
    } catch {
      if (token === dayToken) daySum.replaceChildren();
      return;
    }
    if (token !== dayToken) return;
    const t = data && data.totals ? data.totals : {};
    if (!(num(t.trades) > 0)) {
      daySum.replaceChildren();
      return;
    }
    const parts = [
      h('span', { class: 'kv' }, h('span', { class: 'kv-label' }, '거래'), ' ', formatCount(num(t.trades))),
      h('span', { class: 'kv' }, h('span', { class: 'kv-label' }, '매수'), ' ', h('span', { class: 'num' }, formatWon(num(t.buy_amount)))),
      h('span', { class: 'kv' }, h('span', { class: 'kv-label' }, '매도'), ' ', h('span', { class: 'num' }, formatWon(num(t.sell_amount)))),
      h('span', { class: 'kv' }, h('span', { class: 'kv-label' }, '실현손익'), ' ', pnlNode(num(t.realized_pnl))),
    ];
    daySum.replaceChildren(h('p', { class: 'trade-kv day-kv' }, parts));
  }

  function renderTrades() {
    const date = selected;
    dayPager = tradePager({
      query: { date },
      pageSize: 100,
      rowOpts: { showDate: false, thumb: true, confirmable: true },
      onChange: tradesChanged,
      onFirst: (total) => { if (date === selected) dayTradeCount.textContent = typeof total === 'number' ? `${groupDigits(total)}건` : ''; },
      onError: () => { if (date === selected) dayTradeCount.textContent = '조회 실패'; },
      renderEmpty: () => h('p', { class: 'hint' }, '이 날짜에 거래가 없습니다.'),
    });
    const addBtn = h(
      'button',
      {
        type: 'button',
        class: 'btn btn-small',
        onclick: () =>
          openTradeDialog({
            defaults: { date },
            onSaved: () => {
              if (dayPager) dayPager.refresh();
              tradesChanged();
            },
          }),
      },
      '거래 입력',
    );
    tradesBox.replaceChildren(
      h('div', { class: 'day-card-head' }, h('div', null, h('h3', { class: 'block-title' }, '이날의 거래'), dayTradeCount), addBtn),
      daySum,
      dayPager.el,
    );
    daySum.replaceChildren();
    dayTradeCount.textContent = '불러오는 중…';
    loadDaySummary();
    dayPager.load();
  }

  /** 빈 날(사진): 안내와 함께 가장 최근 날짜로 가는 버튼을 붙인다. */
  function emptyPhotos(token) {
    const photoBasis = mode === 'photos' ? basis : 'record';
    const box = h(
      'div',
      { class: 'empty' },
      h('p', null, photoBasis === 'record' ? '이 날짜에 연결된 캡처가 없습니다.' : '이 날짜에 올린 캡처가 없습니다.'),
    );
    if (mode === 'photos') fillLatest(box, token);
    return box;
  }

  async function fillLatest(box, token) {
    try {
      const stats = await getStats();
      let latest = null;
      if (basis === 'record') {
        latest = stats.latest_date;
      } else {
        // 업로드 기준 정렬은 uploaded_at 내림차순이므로 첫 장이 가장 최근에 올린 사진이다.
        const res = await api.listAssets({ date_basis: 'upload', limit: 1 });
        const first = Array.isArray(res.items) ? res.items[0] : null;
        latest = first ? first.upload_date : null;
      }
      if (token !== photoToken) return;
      if (isValidYmd(latest) && latest !== selected) {
        const label = basis === 'record' ? '최근 기록 날짜로 이동' : '최근 업로드 날짜로 이동';
        box.append(
          h('button', { type: 'button', class: 'btn btn-primary', onclick: () => goTo(latest) }, `${label} · ${formatDateLong(latest)}`),
        );
      } else if (!latest && stats.assets === 0) {
        box.append(h('p', null, '아직 올린 사진이 없습니다. ‘+ 기록’으로 캡처를 올려 보세요.'));
      } else if (!latest && basis === 'record') {
        box.append(
          h('p', null, '기록 날짜를 넣은 사진이 아직 없습니다.'),
          h('a', { class: 'btn', href: '#/captures/c/state%3Aundated' }, '날짜 없는 캡처 보기'),
        );
      }
    } catch {
      // 최근 날짜를 알 수 없으면 버튼 없이 안내만 둔다.
    }
  }

  function renderPhotos() {
    photoToken += 1;
    const token = photoToken;
    const photoBasis = mode === 'photos' ? basis : 'record';
    photosCount.textContent = '불러오는 중…';
    const pager = captureGrid({
      query: { date: selected, date_basis: photoBasis },
      group: 'none',
      onFirst: (total) => {
        if (token === photoToken) photosCount.textContent = `${groupDigits(total)}장${photoBasis === 'upload' ? ' · 업로드일 기준' : ''}`;
      },
      onError: () => { if (token === photoToken) photosCount.textContent = '조회 실패'; },
      renderEmpty: () => emptyPhotos(token),
    });
    photosList.replaceChildren(pager.el);
    return pager.load();
  }

  async function renderDay() {
    dayToken += 1;
    dayTitle.textContent = formatDateLong(selected);
    renderTrades();
    await renderPhotos();
  }

  renderMode();
  if (unit !== 'day') { paintOverview(); return; }
  renderCalendar();
  await renderDay();
}
