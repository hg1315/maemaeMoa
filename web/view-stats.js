// 대시보드 '통계'(/api/trades/stats). 계산값은 서버 응답을 그대로 쓰고, 화면에 "기록된 거래로 계산"이라고 밝힌다.
// 비율이 null이면 '—'와 그 까닭을 쓴다(승률 0%와 "계산할 거래 없음"을 구분한다).

import { h } from './dom.js';
import { getTradeStats } from './state.js';
import { NONE, formatCount, formatPercent, formatPnl, formatRatio, groupDigits, isNum, signClass } from './format.js';
import { formatDateWeekday, isValidYmd } from './dates.js';
import { pnlNode } from './trades.js';
import { divergingBars, equityChart } from './charts.js';
import { dataTable, limitedTable } from './table.js';
import { instrumentHash } from './view-instruments.js';
import { tradesHash } from './view-trades.js';

const WEEKDAY_NAMES = ['월', '화', '수', '목', '금', '토', '일'];

function num(n) {
  return isNum(n) ? n : null;
}

function section(title, ...children) {
  return h('section', { class: 'card dash-section' }, h('h2', { class: 'section-title' }, title), ...children);
}

function tile(label, value, hint) {
  return h(
    'div',
    { class: 'stat-tile' },
    h('dt', { class: 'stat-label' }, label),
    h('dd', { class: 'stat-value num' }, value),
    hint ? h('dd', { class: 'stat-hint' }, hint) : null,
  );
}

function percentNode(rate, digits, signed) {
  return h('span', { class: `num ${signed ? signClass(rate) : ''}`.trim() }, formatPercent(rate, digits, signed));
}

function scopeLine(scope, scopeHash) {
  return scope === 'confirmed'
    ? h(
        'div',
        { class: 'notice notice-row' },
        h('p', null, '확인된 거래만으로 계산했습니다.'),
        h('a', { class: 'btn btn-small', href: scopeHash('all') }, '확인 전 포함'),
      )
    : h(
        'div',
        { class: 'scope-line' },
        h('p', { class: 'hint' }, '확인 전 거래도 포함해 계산했습니다.'),
        h('a', { class: 'btn btn-small', href: scopeHash('confirmed') }, '확인된 것만'),
      );
}

function streakText(streak) {
  if (!streak || typeof streak !== 'object') return NONE;
  const n = num(streak.current_length) || 0;
  if (streak.current_kind === 'win' && n > 0) return `${n}연승 중`;
  if (streak.current_kind === 'loss' && n > 0) return `${n}연패 중`;
  return NONE;
}

function tradeLink(label, ref) {
  if (!ref || !isValidYmd(ref.date)) return null;
  return h(
    'a',
    { class: 'row-link best-row', href: `#/calendar?date=${ref.date}` },
    h('span', { class: 'row-title' }, label),
    h('span', { class: 'row-sub' }, `${formatDateWeekday(ref.date)} · ${ref.instrument || '종목 없음'}`),
    h('span', { class: 'best-value' }, pnlNode(num(ref.realized_pnl))),
  );
}

export async function renderStats({ body, rangeText, range, scope, ctx, scopeHash, allPeriodHash, period, emptyAll }) {
  let data;
  try {
    data = await getTradeStats({ from: range.from, to: range.to, scope });
  } catch (err) {
    body.replaceChildren(
      h('p', { class: 'list-status', role: 'alert' }, `통계를 불러오지 못했습니다. ${err.message}`),
      h('button', { type: 'button', class: 'btn', onclick: () => ctx.reload() }, '다시 시도'),
    );
    return;
  }
  const r = data && data.range && typeof data.range === 'object' ? data.range : {};
  const first = isValidYmd(r.first_date) ? r.first_date : null;
  const last = isValidYmd(r.last_date) ? r.last_date : null;
  if (range.from) rangeText.textContent = `${range.from} ~ ${range.to}`;
  else if (first && last) rangeText.textContent = `전체 기간 ${first} ~ ${last}`; // U-1: 홈 요약과 같은 표기(쌍점 없음)
  else rangeText.textContent = '';

  if (!first) {
    body.replaceChildren(emptyAll());
    return;
  }

  const nodes = [scopeLine(scope, scopeHash)];
  const closed = num(data.closed) || 0;
  if (closed === 0) {
    nodes.push(
      h(
        'div',
        { class: 'empty' },
        h('p', { class: 'empty-title' }, '계산할 청산 거래가 없습니다.'),
        h('p', null, '승률·손익비는 실현손익이 적힌 매도 거래로 계산합니다. 매도 거래에 실현손익을 넣으면 여기에 나옵니다.'),
        period !== 'all' ? h('a', { class: 'btn', href: allPeriodHash }, '전체 기간 보기') : null,
      ),
    );
    body.replaceChildren(...nodes);
    return;
  }
  if (closed < 3) nodes.push(h('p', { class: 'notice notice-soft few-note' }, '거래가 적어 통계가 흔들릴 수 있습니다.'));

  // ----- 승률 -----
  const wins = num(data.wins) || 0;
  const losses = num(data.losses) || 0;
  const even = num(data.even) || 0;
  const winRate = num(data.win_rate);
  nodes.push(
    h(
      'section',
      { class: 'card summary', 'aria-label': '승률' },
      h('p', { class: 'summary-label' }, '승률'),
      h('p', { class: 'summary-hero num' }, winRate === null ? NONE : formatPercent(winRate, 1)),
      h(
        'p',
        { class: 'hint' },
        winRate === null
          ? `이익·손실 거래가 없어(본전 ${groupDigits(even)}건) 승률을 낼 수 없습니다.`
          : `승 ${groupDigits(wins)} · 패 ${groupDigits(losses)}${even ? ` · 무 ${groupDigits(even)}` : ''} (청산 ${groupDigits(closed)}건)`,
      ),
      h('p', { class: 'hint' }, '기록된 거래로 계산했습니다. 대상은 실현손익이 적힌 매도이고, 본전(0원)은 승률에서 뺍니다.'),
    ),
  );

  // ----- 지표 -----
  const avgWin = num(data.avg_win);
  const avgLoss = num(data.avg_loss);
  const why = avgWin === null ? '이익 거래가 없어 계산할 수 없습니다.' : avgLoss === null ? '손실 거래가 없어 계산할 수 없습니다.' : null;
  const streak = data.streak && typeof data.streak === 'object' ? data.streak : {};
  nodes.push(
    section(
      '지표',
      h(
        'dl',
        { class: 'stat-grid' },
        tile('손익비', formatRatio(num(data.payoff_ratio)), num(data.payoff_ratio) === null ? why : '평균 이익 ÷ 평균 손실'),
        tile('총이익 ÷ 총손실', formatRatio(num(data.profit_factor)), num(data.profit_factor) === null ? why : '프로핏 팩터'),
        tile('평균 이익', pnlNode(avgWin), avgWin === null ? '이익 거래 없음' : `이익 ${groupDigits(wins)}건`),
        tile('평균 손실', pnlNode(avgLoss), avgLoss === null ? '손실 거래 없음' : `손실 ${groupDigits(losses)}건`),
        tile(
          '실현 수익률',
          percentNode(num(data.return_rate), 2, true),
          num(data.return_rate) === null ? '금액과 실현손익이 함께 적힌 매도가 없습니다.' : '실현손익 ÷ 판 주식의 원가',
        ),
        tile('최대 낙폭', pnlNode(num(data.max_drawdown)), '누적 손익이 최고점에서 가장 많이 내려간 폭'),
        tile('총이익', pnlNode(num(data.gross_profit))),
        tile('총손실', pnlNode(num(data.gross_loss))),
        tile('연속', streakText(streak), `최대 연승 ${groupDigits(num(streak.max_win) || 0)} · 최대 연패 ${groupDigits(num(streak.max_loss) || 0)}`),
      ),
    ),
  );

  // ----- 누적 실현손익 -----
  const equity = (Array.isArray(data.equity) ? data.equity : []).filter((p) => p && isValidYmd(p.date) && isNum(p.cumulative));
  if (equity.length) {
    nodes.push(
      section(
        '누적 실현손익',
        equityChart(equity, { label: '누적 실현손익 곡선. 같은 값을 아래 표로 볼 수 있습니다.' }),
        h('p', { class: 'hint' }, '청산 거래가 있는 날만 점을 찍었습니다. 그래프를 누르면 그날 값이 위에 나옵니다.'),
        h(
          'details',
          { class: 'table-details' },
          h('summary', { class: 'filters-summary' }, '날짜별 값을 표로 보기'),
          limitedTable(
            {
              caption: '날짜별 누적 실현손익',
              columns: [
                { label: '날짜', cell: (p) => formatDateWeekday(p.date) },
                { label: '그날', cls: 'num', cell: (p) => pnlNode(num(p.realized_pnl)) },
                { label: '누적', cls: 'num', cell: (p) => pnlNode(num(p.cumulative)) },
              ],
              rows: [...equity].reverse(),
            },
            '일',
          ),
        ),
      ),
    );
  }

  // ----- 요일별 -----
  const weekdays = (Array.isArray(data.by_weekday) ? data.by_weekday : []).filter((d) => d && Number.isInteger(d.weekday) && d.weekday >= 0 && d.weekday <= 6);
  if (weekdays.length) {
    const items = weekdays.map((d) => {
      const name = WEEKDAY_NAMES[d.weekday];
      const value = num(d.realized_pnl);
      return {
        label: name,
        value,
        title: `${name}요일 · 거래 ${formatCount(num(d.trades))} · 청산 ${formatCount(num(d.closed))} · 실현손익 ${formatPnl(value).text}`,
      };
    });
    nodes.push(
      section(
        '요일별 실현손익',
        divergingBars(items, { label: '요일별 실현손익 막대. 같은 값을 아래 표로 볼 수 있습니다.' }),
        h(
          'details',
          { class: 'table-details' },
          h('summary', { class: 'filters-summary' }, '요일별 값을 표로 보기'),
          dataTable({
            caption: '요일별 거래',
            columns: [
              { label: '요일', cell: (d) => `${WEEKDAY_NAMES[d.weekday]}요일` },
              { label: '거래', cls: 'num', cell: (d) => formatCount(num(d.trades)) },
              { label: '청산', cls: 'num', cell: (d) => formatCount(num(d.closed)) },
              { label: '승·패', cls: 'num', cell: (d) => `${groupDigits(num(d.wins) || 0)} · ${groupDigits(num(d.losses) || 0)}` },
              { label: '실현손익', cls: 'num', cell: (d) => pnlNode(num(d.realized_pnl)) },
            ],
            rows: weekdays,
          }),
        ),
      ),
    );
  }

  // ----- 종목별 승률 -----
  const byInst = Array.isArray(data.by_instrument) ? data.by_instrument.filter((row) => row && typeof row === 'object') : [];
  if (byInst.length) {
    nodes.push(
      section(
        '종목별 승률',
        limitedTable(
          {
            caption: '종목별 승률',
            columns: [
              {
                label: '종목',
                cell: (row) =>
                  row.name
                    ? h('a', { class: 'cell-link', href: instrumentHash(row.name) }, row.name)
                    : h(
                        'a',
                        { class: 'cell-link is-missing', href: tradesHash({ from: range.from || undefined, to: range.to || undefined, no_instrument: true }) },
                        '종목 없음',
                      ),
              },
              { label: '청산', cls: 'num', cell: (row) => formatCount(num(row.closed)) },
              { label: '승률', cls: 'num', cell: (row) => formatPercent(num(row.win_rate), 1) },
              { label: '실현손익', cls: 'num', cell: (row) => pnlNode(num(row.realized_pnl)) },
              { label: '수익률', cls: 'num', cell: (row) => percentNode(num(row.return_rate), 2, true) },
            ],
            rows: byInst,
          },
          '개',
        ),
      ),
    );
  }

  // ----- 최고·최저 -----
  const best = tradeLink('최고 거래', data.best);
  const worst = tradeLink('최저 거래', data.worst);
  if (best || worst) nodes.push(section('최고·최저 거래', h('div', { class: 'row-list' }, best, worst)));

  body.replaceChildren(...nodes);
}
