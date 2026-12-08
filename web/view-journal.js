// 시장 일지 목록(#/journal, 계약 F39): 최신 날짜부터. 홈에서 들어오는 하위 화면이다.

import { h } from './dom.js';
import { api } from './api.js';
import { icon } from './icons.js';
import { groupDigits } from './format.js';
import { journalCard, openJournalDialog, PROFIT_LABEL } from './journal.js';

const PAGE = 30;

export async function renderJournal(container, route, ctx) {
  const list = h('ul', { class: 'mj-list' });
  const status = h('p', { class: 'list-status', role: 'status' }, '불러오는 중…');
  const count = h('p', { class: 'trades-count' });
  const moreBtn = h('button', { type: 'button', class: 'btn btn-block', hidden: true }, '더 보기');
  const retryBtn = h('button', { type: 'button', class: 'btn', hidden: true, onclick: () => ctx.reload() }, '다시 시도');
  const reload = () => ctx.reload();
  const edit = (entry) => openJournalDialog({ entry, onSaved: reload, onDeleted: reload });

  container.replaceChildren(
    h(
      'section',
      { class: 'view journal-view' },
      h(
        'header',
        { class: 'view-head is-sub' },
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': '뒤로', onclick: () => ctx.back('#/home') }, icon('back')),
        h('h1', { class: 'view-title' }, '시장 일지'),
      ),
      h(
        'section',
        { class: 'card mj-intro' },
        h('p', { class: 'hint' }, `코스피·코스닥 지수와 오늘·누적 수익(${PROFIT_LABEL})을 날짜마다 적어 둡니다. 실현손익과 따로 두는 참고 기록입니다.`),
        h('button', { type: 'button', class: 'btn btn-primary btn-block', onclick: () => openJournalDialog({ onSaved: reload, onDeleted: reload }) }, '시장 일지 기록'),
      ),
      count,
      h('section', { class: 'card list-card' }, list, status, retryBtn, moreBtn),
    ),
  );

  let items = [];
  let total = null;

  async function page(offset) {
    status.textContent = '불러오는 중…';
    retryBtn.hidden = true;
    moreBtn.disabled = true;
    try {
      const res = await api.listJournal({ limit: PAGE, offset });
      const got = Array.isArray(res.items) ? res.items.filter((item) => item && typeof item.date === 'string') : [];
      items = items.concat(got);
      total = typeof res.total === 'number' ? res.total : items.length;
      list.append(...got.map((entry) => journalCard(entry, { onEdit: edit })));
      status.textContent = items.length ? '' : '아직 시장 일지가 없습니다. 위의 시장 일지 기록으로 첫 일지를 적어 보세요.';
      count.textContent = `일지 ${groupDigits(total)}건`;
      const remaining = Math.max(0, total - items.length);
      moreBtn.hidden = remaining <= 0 || !got.length;
      moreBtn.textContent = `더 보기 (남은 ${groupDigits(remaining)}건)`;
    } catch (err) {
      status.textContent =
        err.status === 404 || err.status === 405
          ? '이 서버는 아직 시장 일지를 지원하지 않습니다. 서버를 0.22.0 이상으로 올리면 쓸 수 있습니다.'
          : `시장 일지를 불러오지 못했습니다. ${err.message}`;
      retryBtn.hidden = err.status === 404 || err.status === 405;
    } finally {
      moreBtn.disabled = false;
    }
  }

  moreBtn.addEventListener('click', () => page(items.length));
  if (ctx.setRefresher) ctx.setRefresher(null);
  await page(0);
}
