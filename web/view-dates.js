// 날짜별: 달력(기록 있는 날 표시), 기록일/업로드일 전환, 선택한 날의 사진.

import { h } from './dom.js';
import { api } from './api.js';
import { getCalendar, getStats } from './state.js';
import { assetPager } from './components.js';
import {
  WEEKDAYS,
  addDays,
  addMonths,
  daysInMonth,
  formatDateLong,
  formatMonth,
  isValidYmd,
  monthOf,
  parseMonth,
  todayYmd,
  weekday,
  ymd,
} from './dates.js';

const BASIS_NOTE = {
  record: '기록일 기준: 사진에 직접 연결한 날짜로 봅니다. 날짜가 여러 개인 사진은 각 날짜에 모두 나옵니다.',
  upload: '업로드일 기준: 서버에 올린 날(한국 시간)로 봅니다. 기록 날짜와 다를 수 있습니다.',
};

export async function renderDates(container, route, ctx) {
  const today = todayYmd();
  const params = route.params;
  let basis = params.get('basis') === 'upload' ? 'upload' : 'record';
  let selected = isValidYmd(params.get('date')) ? params.get('date') : today;
  let month = parseMonth(params.get('month')) ? params.get('month') : monthOf(selected);
  let calendarToken = 0;
  let dayToken = 0;
  const cells = new Map(); // 'YYYY-MM-DD' → {btn, count, label}

  // ----- 뼈대 -----
  const recordBtn = h('button', { type: 'button', class: 'seg-btn', onclick: () => setBasis('record') }, '기록일');
  const uploadBtn = h('button', { type: 'button', class: 'seg-btn', onclick: () => setBasis('upload') }, '업로드일');
  const note = h('p', { class: 'hint' });

  const monthTitle = h('h2', { class: 'cal-title', 'aria-live': 'polite' });
  const grid = h('div', { class: 'cal-grid' });
  const calendarStatus = h('p', { class: 'list-status', role: 'status' });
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
      WEEKDAYS.map((name, index) =>
        h('span', { class: index === 0 ? 'is-sun' : index === 6 ? 'is-sat' : null }, name),
      ),
    ),
    grid,
    calendarStatus,
  );

  const dayTitle = h('h2', { class: 'day-title' });
  const dayCount = h('p', { class: 'hint', role: 'status' });
  const dayList = h('div');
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
    dayCount,
    dayList,
  );

  const root = h(
    'section',
    { class: 'view' },
    h(
      'div',
      { class: 'view-head' },
      h('h1', { class: 'view-title' }, '날짜별'),
      h('div', { class: 'segmented', role: 'group', 'aria-label': '날짜 기준' }, recordBtn, uploadBtn),
    ),
    note,
    calendar,
    day,
  );
  container.replaceChildren(root);

  // ----- 주소 -----
  function syncRoute() {
    const query = new URLSearchParams();
    if (selected !== today) query.set('date', selected);
    if (month !== monthOf(selected)) query.set('month', month);
    if (basis !== 'record') query.set('basis', basis);
    const qs = query.toString();
    ctx.replaceRoute(qs ? `#/dates?${qs}` : '#/dates');
  }

  // ----- 기준 -----
  function renderBasis() {
    recordBtn.setAttribute('aria-pressed', String(basis === 'record'));
    uploadBtn.setAttribute('aria-pressed', String(basis === 'upload'));
    note.textContent = BASIS_NOTE[basis];
  }

  function setBasis(next) {
    if (basis === next) return;
    basis = next;
    renderBasis();
    renderCalendar();
    syncRoute();
    renderDay();
  }

  // ----- 달력 -----
  function dayLabel(date, count) {
    const parts = [formatDateLong(date)];
    if (date === today) parts.push('오늘');
    if (count > 0) parts.push(`사진 ${count}장`);
    return parts.join(', ');
  }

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
    cells.clear();
    const nodes = [];
    const lead = weekday(y, m, 1);
    for (let i = 0; i < lead; i += 1) nodes.push(h('span', { class: 'cal-blank', 'aria-hidden': 'true' }));
    const total = daysInMonth(y, m);
    for (let d = 1; d <= total; d += 1) {
      const date = ymd(y, m, d);
      const dow = (lead + d - 1) % 7;
      const count = h('span', { class: 'cal-count', 'aria-hidden': 'true' });
      const classes = ['cal-day'];
      if (date === today) classes.push('is-today');
      if (dow === 0) classes.push('is-sun');
      if (dow === 6) classes.push('is-sat');
      const btn = h(
        'button',
        {
          type: 'button',
          class: classes.join(' '),
          'aria-pressed': 'false',
          'aria-label': dayLabel(date, 0),
          onclick: () => select(date),
        },
        h('span', { class: 'cal-num' }, d),
        count,
      );
      cells.set(date, { btn, count });
      nodes.push(btn);
    }
    grid.replaceChildren(...nodes);
    markSelected();
    loadMarks();
  }

  async function loadMarks() {
    calendarToken += 1;
    const token = calendarToken;
    calendarStatus.textContent = '';
    try {
      const days = await getCalendar(month, basis);
      if (token !== calendarToken) return;
      for (const entry of days) {
        const cell = cells.get(entry.date);
        if (!cell || !(entry.count > 0)) continue;
        cell.btn.classList.add('has-records');
        cell.count.textContent = entry.count > 99 ? '99+' : String(entry.count);
        cell.btn.setAttribute('aria-label', dayLabel(entry.date, entry.count));
      }
    } catch (err) {
      if (token === calendarToken) calendarStatus.textContent = `달력 표시를 불러오지 못했습니다. ${err.message}`;
    }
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

  /** 빈 날: 안내와 함께 가장 최근 날짜로 가는 버튼을 붙인다. */
  function emptyDay(token) {
    const box = h(
      'div',
      { class: 'empty' },
      h('p', null, basis === 'record' ? '이 날짜에 연결된 사진이 없습니다.' : '이 날짜에 올린 사진이 없습니다.'),
    );
    fillLatest(box, token);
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
      if (token !== dayToken) return;
      if (isValidYmd(latest) && latest !== selected) {
        const label = basis === 'record' ? '최근 기록 날짜로 이동' : '최근 업로드 날짜로 이동';
        box.append(
          h(
            'button',
            { type: 'button', class: 'btn btn-primary', onclick: () => goTo(latest) },
            `${label} · ${formatDateLong(latest)}`,
          ),
        );
      } else if (!latest && stats.assets === 0) {
        box.append(h('p', null, '아직 올린 사진이 없습니다. ‘+ 기록’으로 캡처를 올려 보세요.'));
      } else if (!latest && basis === 'record') {
        box.append(
          h('p', null, '기록 날짜를 넣은 사진이 아직 없습니다.'),
          h('a', { class: 'btn', href: '#/inbox/undated' }, '날짜 없는 사진 보기'),
        );
      }
    } catch {
      // 최근 날짜를 알 수 없으면 버튼 없이 안내만 둔다.
    }
  }

  async function renderDay() {
    dayToken += 1;
    const token = dayToken;
    dayTitle.textContent = formatDateLong(selected);
    dayCount.textContent = '';
    const pager = assetPager({
      query: { date: selected, date_basis: basis },
      card: { showUpload: basis === 'upload' },
      onFirst: (total) => {
        if (token === dayToken && total > 0) dayCount.textContent = `사진 ${total}장`;
      },
      renderEmpty: () => emptyDay(token),
    });
    dayList.replaceChildren(pager.el);
    await pager.load();
  }

  renderBasis();
  renderCalendar();
  await renderDay();
}
