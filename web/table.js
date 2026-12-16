// 좁은 화면에서는 행마다 '항목 값' 줄로 쌓이고, 넓은 화면에서는 보통 표로 보이는 표(.rtable).

import { h } from './dom.js';
import { makeLinkPressable } from './components.js';

const LIST_LIMIT = 10;

/** columns: [{label, cell(row) → node|string, cls, pressable?}]. 첫 열은 행 제목(th). pressable은 기본 링크가 든 칸 전체를 누른다. */
export function dataTable({ caption, columns, rows }) {
  return h(
    'table',
    { class: 'rtable' },
    h('caption', { class: 'visually-hidden' }, caption),
    h('thead', null, h('tr', null, columns.map((c) => h('th', { scope: 'col', class: c.cls }, c.label)))),
    h(
      'tbody',
      null,
      rows.map((row) =>
        h(
          'tr',
          null,
          columns.map((c, i) => {
            const value = c.cell(row);
            const cell = i === 0
              ? h('th', { scope: 'row', class: c.cls }, value)
              : h('td', { class: c.cls, 'data-label': c.label }, value);
            return c.pressable ? makeLinkPressable(cell, value) : cell;
          }),
        ),
      ),
    ),
  );
}

/** 처음 limit줄만 보이고 '모두 보기'로 펼친다. */
export function limitedTable(opts, unit, limit = LIST_LIMIT) {
  const { rows } = opts;
  const box = h('div', { class: 'table-box' });
  const render = (all) => {
    const shown = all ? rows : rows.slice(0, limit);
    const nodes = [dataTable({ ...opts, rows: shown })];
    if (!all && rows.length > limit) {
      nodes.push(h('button', { type: 'button', class: 'btn btn-block', onclick: () => render(true) }, `모두 보기 (${rows.length}${unit})`));
    }
    box.replaceChildren(...nodes);
  };
  render(false);
  return box;
}
