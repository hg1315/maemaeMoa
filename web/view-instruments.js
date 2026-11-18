// 종목별: 종목 목록(이름 검색, 최근 기록순)과 한 종목의 사진(최근 날짜부터).

import { h } from './dom.js';
import { getInstruments } from './state.js';
import { assetPager } from './components.js';
import { foldName } from './format.js';
import { formatDateLong, formatDateWeekday, isValidYmd } from './dates.js';

export function instrumentHash(name) {
  return `#/instruments/${encodeURIComponent(name)}`;
}

export async function renderInstruments(container, route) {
  if (route.args.length > 0 && route.args[0]) {
    await renderOne(container, route.args[0]);
  } else {
    await renderList(container);
  }
}

async function renderList(container) {
  const search = h('input', {
    type: 'search',
    class: 'input',
    id: 'instrument-filter',
    placeholder: '종목 이름 검색',
    autocomplete: 'off',
    autocapitalize: 'off',
    enterkeyhint: 'search',
  });
  const status = h('p', { class: 'list-status', role: 'status' }, '불러오는 중…');
  const listEl = h('ul', { class: 'row-list' });
  const root = h(
    'section',
    { class: 'view' },
    h('div', { class: 'view-head' }, h('h1', { class: 'view-title' }, '종목별'), h('p', { class: 'hint' }, '최근 기록순')),
    h(
      'div',
      { class: 'field' },
      h('label', { class: 'visually-hidden', for: 'instrument-filter' }, '종목 이름 검색'),
      search,
    ),
    status,
    listEl,
  );
  container.replaceChildren(root);

  let items;
  try {
    items = await getInstruments();
  } catch (err) {
    status.textContent = err.message;
    return;
  }

  if (!items.length) {
    status.textContent = '';
    listEl.replaceWith(
      h('p', { class: 'empty' }, '아직 연결된 종목이 없습니다. 사진 상세에서 종목을 넣으면 여기에 모입니다.'),
    );
    search.disabled = true;
    return;
  }

  // 서버 순서(최근 기록 날짜 내림차순, 그다음 이름)를 그대로 쓴다.
  const rows = items.map((item) => {
    const meta = [];
    if (typeof item.count === 'number') meta.push(`사진 ${item.count}장`);
    meta.push(isValidYmd(item.latest_date) ? `최근 기록 ${formatDateWeekday(item.latest_date)}` : '기록 날짜 없음');
    const el = h(
      'li',
      null,
      h(
        'a',
        { class: 'row-link', href: instrumentHash(item.name) },
        h('span', { class: 'row-title' }, item.name),
        h('span', { class: 'row-sub' }, meta.join(' · ')),
      ),
    );
    return { el, key: foldName(item.name) };
  });
  listEl.replaceChildren(...rows.map((row) => row.el));

  function applyFilter() {
    const needle = foldName(search.value);
    let shown = 0;
    for (const row of rows) {
      const match = !needle || row.key.includes(needle);
      row.el.hidden = !match;
      if (match) shown += 1;
    }
    status.textContent = shown === 0 ? '일치하는 종목이 없습니다.' : '';
  }
  search.addEventListener('input', applyFilter);
  applyFilter();
}

async function renderOne(container, name) {
  const count = h('p', { class: 'hint', role: 'status' });
  const listBox = h('div');
  const root = h(
    'section',
    { class: 'view' },
    h('a', { class: 'btn btn-quiet back-link', href: '#/instruments' }, '‹ 종목 목록'),
    h('h1', { class: 'view-title' }, name),
    count,
    listBox,
  );
  container.replaceChildren(root);

  const pager = assetPager({
    query: { instrument: name },
    // 서버가 가장 최근 기록 날짜 내림차순으로 주므로, 그 날짜를 묶음 제목으로 쓴다.
    groupBy: (asset) => {
      const dates = Array.isArray(asset.dates) ? asset.dates : [];
      const latest = dates.length ? dates[dates.length - 1] : null;
      return latest ? { key: latest, label: formatDateLong(latest) } : { key: '', label: '기록 날짜 없음' };
    },
    onFirst: (total) => {
      if (total > 0) count.textContent = `사진 ${total}장 · 최근 날짜부터`;
    },
    renderEmpty: () => h('p', { class: 'empty' }, '이 종목에 연결된 사진이 없습니다.'),
  });
  listBox.replaceChildren(pager.el);
  await pager.load();
}
