// 대시보드 '보유'(/api/holdings). 기록된 거래로 계산한 추정이며, 현재가·평가손익은 없다(시세를 받지 않는다).
// complete가 false면 그 까닭을 사람 말로 쓴다. 정리된 종목(수량 0)은 접어 둔다.

import { h } from './dom.js';
import { makeLinkPressable } from './components.js';
import { getHoldings } from './state.js';
import { baselineCostRow, baselineRow } from './holding-baseline.js';
import { formatShares, formatWon, groupDigits, isNum } from './format.js';
import { formatDateWeekday, isValidYmd } from './dates.js';
import { instrumentHash } from './view-instruments.js';
import { excludedTradesNote } from './excluded-trades.js';

const ISSUE_TEXT = {
  missing_quantity: '수량이 적히지 않은 거래가 있어 그 거래는 계산에서 뺐습니다.',
  missing_price: '금액과 단가가 모두 없는 매수가 있어 평균 단가와 원가를 알 수 없습니다.',
  sell_exceeds_buy: '기록된 매수보다 많이 판 적이 있습니다. 앞선 매수 기록이 빠졌을 수 있어 그때 수량을 0으로 두고 계산했습니다.',
};

function num(n) {
  return isNum(n) ? n : null;
}

function issuesOf(item) {
  const list = Array.isArray(item.issues) ? item.issues : [];
  const texts = list.map((key) => ISSUE_TEXT[key] || `계산에 문제가 있습니다(${String(key)}).`);
  if (item.complete === false && !texts.length) texts.push('계산에 필요한 값이 빠져 있습니다.');
  return texts;
}

/**
 * 홈 "보유 매수금액"(0.24.4, 앱 제보 65): 종목 지도 항목(quantity·cost·category)을 개별주·ETF로 나눠 더한다.
 * 계산은 서버(보유 추정과 같은 positions)가 한 값을 더하기만 한다. 수량 > 0인 종목만, 원가를 모르면 unknown으로 센다.
 * 보유 종목이 없거나 구분(category)이 없는 옛 서버 응답이면 null.
 */
export function categoryCostTotals(items) {
  const held = (Array.isArray(items) ? items : []).filter((i) => i && isNum(i.quantity) && i.quantity > 0);
  if (!held.length || held.some((i) => i.category !== 'stock' && i.category !== 'etf')) return null;
  const blank = () => ({ cost: null, count: 0, unknown: 0 });
  const out = { stock: blank(), etf: blank(), total: blank() };
  for (const item of held) {
    for (const bucket of [out[item.category], out.total]) {
      bucket.count += 1;
      if (isNum(item.cost)) bucket.cost = (bucket.cost || 0) + item.cost;
      else bucket.unknown += 1;
    }
  }
  return out;
}

function holdingCard(item, onChanged) {
  const name = typeof item.name === 'string' ? item.name : '';
  const qty = num(item.quantity);
  const issues = issuesOf(item);
  const dates =
    isValidYmd(item.first_date) && isValidYmd(item.last_date)
      ? item.first_date === item.last_date
        ? formatDateWeekday(item.first_date)
        : `${item.first_date} ~ ${item.last_date}`
      : '';
  const row = (label, value) => h('div', { class: 'kv holding-metric' }, h('dt', { class: 'kv-label' }, label), h('dd', { class: 'num' }, value));
  const link = h('a', { class: 'hold-name cell-link', href: instrumentHash(name) }, name);
  return makeLinkPressable(h(
    'li',
    { class: 'hold' },
    link,
    h(
      'dl',
      { class: 'hold-kv' },
      row('수량', formatShares(qty)),
      row('평균 단가', formatWon(num(item.avg_price))),
      baselineCostRow(item, { onChanged }),
    ),
    h('p', { class: 'hint' }, `기록: 매수 ${formatShares(num(item.buy_quantity))} · 매도 ${formatShares(num(item.sell_quantity))}`),
    dates ? h('p', { class: 'hint hold-dates num' }, dates) : null,
    issues.length
      ? h('ul', { class: 'hold-issues', 'aria-label': '계산이 완전하지 않은 까닭' }, issues.map((t) => h('li', null, t)))
      : null,
    baselineRow(item, { onChanged }),
  ), link);
}

export async function renderHoldings({ body, rangeText, scope, ctx, scopeHash, emptyAll }) {
  rangeText.textContent = '오늘까지 기록된 거래 기준';
  let data;
  try {
    data = await getHoldings({ scope });
  } catch (err) {
    body.replaceChildren(
      h('p', { class: 'list-status', role: 'alert' }, `보유 추정을 불러오지 못했습니다. ${err.message}`),
      h('button', { type: 'button', class: 'btn', onclick: () => ctx.reload() }, '다시 시도'),
    );
    return;
  }
  const items = (Array.isArray(data.items) ? data.items : []).filter((i) => i && typeof i.name === 'string' && i.name);
  // 맞추기·맞춤 지우기 뒤에는 이 칸만 다시 그린다(bumpData가 캐시를 비운다).
  const reload = () => renderHoldings({ body, rangeText, scope, ctx, scopeHash, emptyAll });
  const excluded = data.excluded && typeof data.excluded === 'object' ? num(data.excluded.no_instrument) || 0 : 0;

  const nodes = [
    h(
      'div',
      { class: 'notice notice-soft' },
      h('p', null, '기록된 거래로 계산한 추정입니다. 올리지 않은 거래가 있으면 실제와 다릅니다.'),
      h('p', null, '평균 단가는 이동평균법으로 계산했고, 현재가와 평가손익은 보여 주지 않습니다.'),
    ),
    scope === 'confirmed'
      ? h('div', { class: 'scope-line' }, h('p', { class: 'hint' }, '확인된 거래만으로 계산했습니다.'), h('a', { class: 'btn btn-small', href: scopeHash('all') }, '확인 전 포함'))
      : h('div', { class: 'scope-line' }, h('p', { class: 'hint' }, '확인 전 거래도 포함해 계산했습니다.'), h('a', { class: 'btn btn-small', href: scopeHash('confirmed') }, '확인된 것만')),
  ];

  if (!items.length) {
    if (excluded === 0) {
      body.replaceChildren(emptyAll());
      return;
    }
    nodes.push(h('div', { class: 'empty' }, h('p', null, '보유로 계산할 거래가 없습니다. 종목이 적힌 거래가 있어야 계산합니다.')));
  }

  const held = items.filter((i) => num(i.quantity) > 0);
  const closed = items.filter((i) => !(num(i.quantity) > 0));

  if (items.length) {
    nodes.push(
      h(
        'section',
        { class: 'card dash-section' },
        h('h2', { class: 'section-title' }, `보유 중 ${groupDigits(held.length)}종목`),
        held.length
          ? h('ul', { class: 'hold-list' }, held.map((i) => holdingCard(i, reload)))
          : h('p', { class: 'hint' }, '기록상 지금 보유한 종목이 없습니다. 모두 정리됐습니다.'),
      ),
    );
  }
  if (closed.length) {
    nodes.push(
      h(
        'details',
        { class: 'card filters hold-closed' },
        h('summary', { class: 'filters-summary' }, `정리된 종목 ${groupDigits(closed.length)}개`),
        h('ul', { class: 'hold-list' }, closed.map((i) => holdingCard(i, reload))),
      ),
    );
  }
  if (excluded > 0) {
    nodes.push(excludedTradesNote(excluded, { scope }));
  }
  if (items.some((i) => i.complete === false)) {
    nodes.push(h('p', { class: 'hint' }, '계산이 완전하지 않은 종목은 까닭을 함께 적었습니다. 빠진 거래를 입력하면 다시 계산됩니다.'));
  }
  body.replaceChildren(...nodes);
}
