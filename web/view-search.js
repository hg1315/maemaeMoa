// 검색: 검색어 + 기간·종목·태그·자료 유형·매수/매도·상태 필터, 통계 타일.

import { h, uid } from './dom.js';
import { getStats } from './state.js';
import { assetPager } from './components.js';
import { KINDS, SIDES, KIND_LABEL, SIDE_LABEL, normalizeName } from './format.js';
import { formatDateLong, isValidYmd } from './dates.js';

const KEYS = ['q', 'from', 'to', 'instrument', 'tag', 'kind', 'side', 'status'];
const SEARCH_STATUSES = ['needs_review', 'confirmed', 'undated'];
const STATUS_OPTION = { needs_review: '확인 필요', confirmed: '확인됨', undated: '날짜 없음' };

/** 조건 객체 → 주소. 빈 값은 뺀다. */
export function searchHash(values) {
  const query = new URLSearchParams();
  for (const key of KEYS) {
    const value = typeof values[key] === 'string' ? values[key].trim() : '';
    if (value) query.set(key, value);
  }
  const qs = query.toString();
  return qs ? `#/search?${qs}` : '#/search';
}

function readParams(params) {
  const get = (key) => (params.get(key) || '').trim();
  return {
    q: get('q'),
    from: isValidYmd(get('from')) ? get('from') : '',
    to: isValidYmd(get('to')) ? get('to') : '',
    instrument: normalizeName(get('instrument')),
    tag: normalizeName(get('tag')),
    kind: KINDS.includes(get('kind')) ? get('kind') : '',
    side: SIDES.includes(get('side')) ? get('side') : '',
    status: SEARCH_STATUSES.includes(get('status')) ? get('status') : '',
  };
}

function labeled(label, control, hint) {
  control.id = uid('s');
  return h(
    'div',
    { class: 'field' },
    h('label', { class: 'field-label', for: control.id }, label),
    control,
    hint ? h('p', { class: 'field-hint' }, hint) : null,
  );
}

// 서버 필터: side=buy는 buy와 both, side=sell은 sell과 both를 찾는다.
const SIDE_FILTER_LABEL = {
  buy: '매수 (함께 있는 것 포함)',
  sell: '매도 (함께 있는 것 포함)',
  both: '매수·매도 함께',
  none: '해당 없음',
};

function select(name, value, options) {
  return h(
    'select',
    { class: 'input', name, value },
    h('option', { value: '' }, '전체'),
    options.map(([optionValue, label]) => h('option', { value: optionValue }, label)),
  );
}

export async function renderSearch(container, route, ctx) {
  const current = readParams(route.params);
  const currentHash = searchHash(current);
  const filterCount = KEYS.filter((key) => key !== 'q' && current[key]).length;

  // ----- 통계 타일 -----
  const tileDefs = [
    { key: 'assets', label: '전체 사진', unit: '장', hash: () => '#/search' },
    { key: 'instruments', label: '종목', unit: '개', hash: () => '#/instruments' },
    { key: 'undated', label: '날짜 없음', unit: '장', hash: () => searchHash({ status: 'undated' }) },
    { key: 'needs_review', label: '확인 필요', unit: '장', hash: () => searchHash({ status: 'needs_review' }) },
    { key: 'latest_date', label: '최근 기록 날짜', hash: (value) => searchHash({ from: value, to: value }) },
  ];
  const tiles = tileDefs.map((def) => {
    const value = h('span', { class: 'tile-value' }, '…');
    const btn = h(
      'button',
      { type: 'button', class: def.key === 'latest_date' ? 'tile tile-wide' : 'tile', disabled: true },
      value,
      h('span', { class: 'tile-label' }, def.label),
    );
    return { def, value, btn };
  });
  const tilesStatus = h('p', { class: 'list-status', role: 'status' });
  const tileBox = h('div', { class: 'tiles', role: 'group', 'aria-label': '보관 현황' }, tiles.map((tile) => tile.btn));

  // ----- 검색 폼 -----
  const qInput = h('input', {
    type: 'search',
    class: 'input',
    name: 'q',
    placeholder: '종목, 메모, 태그, 파일명',
    autocomplete: 'off',
    autocapitalize: 'off',
    enterkeyhint: 'search',
    'aria-label': '검색어',
    value: current.q,
  });
  const fromInput = h('input', { type: 'date', class: 'input', name: 'from', max: '9999-12-31', value: current.from });
  const toInput = h('input', { type: 'date', class: 'input', name: 'to', max: '9999-12-31', value: current.to });
  const instrumentInput = h('input', {
    type: 'text',
    class: 'input',
    name: 'instrument',
    list: 'dl-instruments',
    maxlength: 60,
    autocomplete: 'off',
    autocapitalize: 'off',
    placeholder: '종목 이름 전체',
    value: current.instrument,
  });
  const tagInput = h('input', {
    type: 'text',
    class: 'input',
    name: 'tag',
    list: 'dl-tags',
    maxlength: 60,
    autocomplete: 'off',
    autocapitalize: 'off',
    placeholder: '태그 전체',
    value: current.tag,
  });
  const kindSelect = select('kind', current.kind, KINDS.map((key) => [key, KIND_LABEL[key]]));
  const sideSelect = select('side', current.side, SIDES.map((key) => [key, SIDE_FILTER_LABEL[key] || SIDE_LABEL[key]]));
  const statusSelect = select('status', current.status, SEARCH_STATUSES.map((key) => [key, STATUS_OPTION[key]]));
  const formMsg = h('p', { class: 'form-msg is-error', role: 'alert' });

  const form = h(
    'form',
    { class: 'form search-form', role: 'search', novalidate: true },
    h('div', { class: 'search-row' }, qInput, h('button', { type: 'submit', class: 'btn btn-primary' }, '검색')),
    h(
      'details',
      { class: 'card filters', open: filterCount > 0 },
      h('summary', { class: 'filters-summary' }, filterCount > 0 ? `필터 (${filterCount}개 적용)` : '필터'),
      h(
        'div',
        { class: 'filter-grid' },
        labeled('시작일 (기록 날짜)', fromInput),
        labeled('종료일 (기록 날짜)', toInput),
        labeled('종목', instrumentInput, '대소문자와 띄어쓰기는 가리지 않습니다.'),
        labeled('태그', tagInput),
        labeled('자료 유형', kindSelect),
        labeled('매수/매도', sideSelect),
        labeled('상태', statusSelect),
      ),
      h(
        'div',
        { class: 'filter-actions' },
        h('button', { type: 'button', class: 'btn', onclick: () => ctx.go('#/search') }, '조건 지우기'),
        h('button', { type: 'submit', class: 'btn btn-primary' }, '이 조건으로 검색'),
      ),
    ),
    formMsg,
  );

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const next = {
      q: qInput.value,
      from: fromInput.value,
      to: toInput.value,
      instrument: normalizeName(instrumentInput.value),
      tag: normalizeName(tagInput.value),
      kind: kindSelect.value,
      side: sideSelect.value,
      status: statusSelect.value,
    };
    if (next.from && next.to && next.from > next.to) {
      formMsg.textContent = '시작일이 종료일보다 늦습니다.';
      return;
    }
    formMsg.textContent = '';
    ctx.go(searchHash(next));
  });

  // ----- 결과 -----
  const resultCount = h('p', { class: 'hint', role: 'status' });
  const pager = assetPager({
    query: {
      q: current.q,
      from: current.from,
      to: current.to,
      instrument: current.instrument,
      tag: current.tag,
      kind: current.kind,
      side: current.side,
      status: current.status,
    },
    card: { q: current.q },
    onFirst: (total) => {
      if (total !== null) resultCount.textContent = `결과 ${total}건`;
    },
    renderEmpty: () =>
      h(
        'p',
        { class: 'empty' },
        currentHash === '#/search' ? '아직 올린 사진이 없습니다.' : '조건에 맞는 사진이 없습니다.',
      ),
  });

  const root = h(
    'section',
    { class: 'view' },
    h('h1', { class: 'view-title' }, '검색'),
    tileBox,
    tilesStatus,
    form,
    resultCount,
    pager.el,
  );
  container.replaceChildren(root);

  loadTiles();
  await pager.load();

  async function loadTiles() {
    let stats;
    try {
      stats = await getStats();
    } catch (err) {
      for (const tile of tiles) tile.value.textContent = '–';
      tilesStatus.textContent = `보관 현황을 불러오지 못했습니다. ${err.message}`;
      return;
    }
    for (const tile of tiles) {
      const { def } = tile;
      const raw = stats[def.key];
      let target = null;
      if (def.key === 'latest_date') {
        if (isValidYmd(raw)) {
          tile.value.textContent = formatDateLong(raw);
          target = def.hash(raw);
        } else {
          tile.value.textContent = '없음';
        }
      } else if (typeof raw === 'number' && Number.isFinite(raw)) {
        tile.value.textContent = `${raw}${def.unit}`;
        target = def.hash();
      } else {
        tile.value.textContent = '–';
      }
      if (!target) continue;
      tile.btn.disabled = false;
      // 타일은 지금 조건을 모두 지우고 그 조건 하나만 적용한다.
      tile.btn.addEventListener('click', () => ctx.go(target));
      if (target === currentHash && def.key !== 'instruments') tile.btn.setAttribute('aria-pressed', 'true');
    }
  }
}
