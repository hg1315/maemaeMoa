// 미분류 보관함: 날짜 없음(status=undated), 확인 필요(status=needs_review).

import { h } from './dom.js';
import { getStats } from './state.js';
import { assetPager } from './components.js';

const BOXES = {
  undated: {
    label: '날짜 없음',
    status: 'undated',
    stat: 'undated',
    note: '기록 날짜가 연결되지 않은 사진입니다. 사진을 열어 날짜를 넣으면 날짜별 화면에 나옵니다.',
    empty: '날짜 없는 사진이 없습니다.',
  },
  review: {
    label: '확인 필요',
    status: 'needs_review',
    stat: 'needs_review',
    note: '아직 확인하지 않은 사진입니다. ‘자동’ 표시가 붙은 값이 맞으면 카드에서 바로 ‘확인’을 누르고, 틀리면 사진을 열어 고치세요.',
    empty: '확인할 사진이 없습니다.',
    confirmable: true,
  },
};

export async function renderInbox(container, route) {
  const name = BOXES[route.args[0]] ? route.args[0] : 'undated';
  const box = BOXES[name];

  const tabs = Object.entries(BOXES).map(([key, def]) => {
    const count = h('span', { class: 'seg-count' });
    const link = h(
      'a',
      { class: 'seg-btn', href: `#/inbox/${key}`, 'aria-current': key === name ? 'page' : null },
      def.label,
      count,
    );
    return { def, count, link };
  });

  const listBox = h('div');
  const root = h(
    'section',
    { class: 'view' },
    h('h1', { class: 'view-title' }, '미분류 보관함'),
    h('nav', { class: 'segmented', 'aria-label': '보관함 종류' }, tabs.map((tab) => tab.link)),
    h('p', { class: 'hint' }, box.note),
    listBox,
  );
  container.replaceChildren(root);

  function loadCounts() {
    getStats()
      .then((stats) => {
        if (!root.isConnected) return;
        for (const tab of tabs) {
          const value = stats[tab.def.stat];
          tab.count.textContent = typeof value === 'number' && Number.isFinite(value) ? ` ${value}` : '';
        }
      })
      .catch(() => {
        // 개수를 모르면 표시하지 않는다.
      });
  }
  loadCounts();

  const pager = assetPager({
    // 정리할 사진은 최근에 올린 것부터 본다(upload 기준 정렬).
    query: { status: box.status, date_basis: 'upload' },
    card: { showUpload: true, confirmable: Boolean(box.confirmable), onConfirmed: loadCounts },
    renderEmpty: () => h('p', { class: 'empty' }, box.empty),
  });
  listBox.replaceChildren(pager.el);
  await pager.load();
}
