// 계산에서 빠진 종목 없는 거래(0.24.7): 보유 추정·종목 지도의 날짜 안내와 이동을 한 통로로 만든다.
import { h } from './dom.js';
import { api } from './api.js';
import { formatDateWeekday, isValidYmd } from './dates.js';
import { groupDigits, isNum } from './format.js';
import { tradesHash } from './view-trades.js';

const DATE_LIMIT = 5;

export function excludedTradesNote(count, { context = 'holdings', from, to, scope } = {}) {
  if (!isNum(count) || count <= 0) return null;
  const query = { no_instrument: 1 };
  if (isValidYmd(from)) query.from = from;
  if (isValidYmd(to)) query.to = to;
  if (scope === 'confirmed') query.status = 'confirmed';
  const message = context === 'map'
    ? `종목이 없는 거래 ${groupDigits(count)}건은 지도에 넣지 않았습니다.`
    : `종목이 적히지 않은 거래 ${groupDigits(count)}건은 보유 계산에서 뺐습니다.`;
  const dates = h('span', { class: 'excluded-trades-dates', 'aria-live': 'polite' }, '거래 날짜를 불러오는 중…');
  const link = h('a', { class: 'hint excluded-trades-note', href: tradesHash(query) }, h('span', null, `${message} `), dates);
  api.listTrades({ ...query, limit: DATE_LIMIT })
    .then((res) => {
      const items = (res && Array.isArray(res.items) ? res.items : []).slice(0, DATE_LIMIT);
      const shown = items.filter((item) => item && isValidYmd(item.date));
      if (!shown.length) {
        dates.textContent = '거래 내역에서 날짜를 확인하세요.';
        return;
      }
      const remaining = Math.max(0, count - shown.length);
      dates.replaceChildren(
        ...shown.map((item) => h('span', { class: 'excluded-trade-date num' }, `${formatDateWeekday(item.date)} `)),
        remaining > 0 ? h('span', null, `외 ${groupDigits(remaining)}건`) : '',
      );
    })
    .catch(() => {
      dates.textContent = '거래 날짜를 불러오지 못했습니다. 거래 내역에서 확인하세요.';
    });
  return link;
}
