// 캡처 보관함(#/captures): 위쪽 검색 칸과 '전체 / 모음' 전환.
// - 전체: 3열 그리드(월별 구분선, 이어 불러오기). 자세히 찾기(기간·종목·태그·유형·매수/매도·상태)는 예전 검색 화면의 조건이다.
// - 모음(#/captures?view=collections): 그룹별 모음 카드. 누르면 그 모음의 그리드(#/captures/c/<id>).
// - 여러 장 선택: '선택' 또는 길게 누르기 → 모음에 추가 · 유형 바꾸기 · 확인 · 삭제(내 모음 안에서는 빼기도).
// 예전 미분류 보관함은 모음의 '정리할 것'(확인 필요·날짜 없음)이다.

import { h, uid } from './dom.js';
import { api } from './api.js';
import { bumpData, getCollections, getStats } from './state.js';
import { confirmDialog, recordButton, recordHint, toast, vibrate } from './components.js';
import { KINDS, SIDES, KIND_LABEL, SIDE_LABEL, groupDigits, normalizeName } from './format.js';
import { formatMonth, isValidYmd, monthRange, parseMonth } from './dates.js';
import { captureGrid, createSelection, SELECT_LIMIT } from './grid.js';
import { KIND_TITLES, openCollectionPicker, openKindPicker } from './collections.js';
import { icon } from './icons.js';
import { reportButton } from './issues.js';


const FILTER_KEYS = ['q', 'from', 'to', 'instrument', 'tag', 'kind', 'side', 'status'];
const STATUS_OPTION = { needs_review: '확인 필요', confirmed: '확인됨', undated: '날짜 없음' };
const SIDE_FILTER_LABEL = { buy: '매수 (함께 있는 것 포함)', sell: '매도 (함께 있는 것 포함)', both: '매수·매도 함께', none: '해당 없음' };
const STATE_TITLES = { needs_review: '확인 필요', undated: '날짜 없음' };
const RECENT_SEARCH_KEY = 'moa-capture-recent-searches';
// '전체'의 정렬(F19): 기록 날짜순(기본) | 올린 순(GET /api/assets?date_basis=upload). 이 기기에 기억하고 주소(sort)에도 싣는다.
const SORTS = [
  ['record', '기록 날짜순'],
  ['upload', '올린 순'],
];
const SORT_KEYS = SORTS.map(([key]) => key);
const SORT_KEY = 'moa-capture-sort';

/** 이 기기에 기억한 정렬. 없거나 모르는 값·저장소 오류면 null. */
function rememberedSort() {
  try {
    const value = localStorage.getItem(SORT_KEY);
    return SORT_KEYS.includes(value) ? value : null;
  } catch {
    return null;
  }
}

function rememberSort(value) {
  if (!SORT_KEYS.includes(value)) return;
  try {
    localStorage.setItem(SORT_KEY, value);
  } catch {
    // 저장소를 못 써도 주소의 정렬로 그대로 동작한다.
  }
}
let recentMemory = [];
let recentStorageFailed = false;

function cleanRecent(values) {
  const result = [];
  const seen = new Set();
  for (const raw of Array.isArray(values) ? values : []) {
    if (typeof raw !== 'string') continue;
    const value = normalizeName(raw);
    if (!value || [...value].length > 200 || seen.has(value.toLowerCase())) continue;
    seen.add(value.toLowerCase());
    result.push(value);
    if (result.length === 5) break;
  }
  return result;
}

function recentSearches() {
  if (recentStorageFailed) return [...recentMemory];
  try {
    const raw = localStorage.getItem(RECENT_SEARCH_KEY);
    if (raw !== null) recentMemory = cleanRecent(JSON.parse(raw));
  } catch {
    // 저장소를 사용할 수 없거나 값이 손상되어도 검색은 계속된다.
    recentStorageFailed = true;
  }
  return [...recentMemory];
}

function rememberSearch(value) {
  const normalized = normalizeName(value);
  if (!normalized || [...normalized].length > 200) return;
  recentMemory = cleanRecent([normalized, ...recentSearches()]);
  try { localStorage.setItem(RECENT_SEARCH_KEY, JSON.stringify(recentMemory)); recentStorageFailed = false; }
  catch { recentStorageFailed = true; }
}

export function clearRecentCaptureSearches() {
  recentMemory = [];
  try { localStorage.removeItem(RECENT_SEARCH_KEY); }
  catch { recentStorageFailed = true; }
}

export function collectionHash(id) {
  return `#/captures/c/${encodeURIComponent(id)}`;
}

/** 조건 → 주소. sort('record'|'upload')를 주면 주소에 싣는다(없으면 화면이 기억한 정렬로 연다). */
export function capturesHash(values = {}) {
  const query = new URLSearchParams();
  for (const key of FILTER_KEYS) {
    const value = typeof values[key] === 'string' ? values[key].trim() : '';
    if (value) query.set(key, value);
  }
  if (SORT_KEYS.includes(values.sort)) query.set('sort', values.sort);
  const qs = query.toString();
  return qs ? `#/captures?${qs}` : '#/captures';
}

function readFilters(params) {
  const get = (key) => (params.get(key) || '').trim();
  return {
    q: get('q'),
    from: isValidYmd(get('from')) ? get('from') : '',
    to: isValidYmd(get('to')) ? get('to') : '',
    instrument: normalizeName(get('instrument')),
    tag: normalizeName(get('tag')),
    kind: KINDS.includes(get('kind')) ? get('kind') : '',
    side: SIDES.includes(get('side')) ? get('side') : '',
    status: STATUS_OPTION[get('status')] ? get('status') : '',
  };
}

/** 모음 id → 사진 목록 쿼리와 기본 이름(서버 응답이 없을 때). */
function parseCollection(id) {
  const cut = id.indexOf(':');
  if (cut < 0) return null;
  const type = id.slice(0, cut);
  const value = id.slice(cut + 1);
  if (!value) return null;
  switch (type) {
    case 'tag':
      return { type, value, query: { tag: value }, name: value };
    case 'kind':
      return KIND_TITLES[value] ? { type, value, query: { kind: value }, name: KIND_TITLES[value] } : null;
    case 'instrument':
      return { type, value, query: { instrument: value }, name: value };
    case 'month':
      return parseMonth(value) ? { type, value, query: monthRange(value), name: formatMonth(value) } : null;
    case 'state':
      return STATE_TITLES[value] ? { type, value, query: { status: value }, name: STATE_TITLES[value] } : null;
    default:
      return null;
  }
}

// ---------- 공통 조각 ----------

function searchForm(value, onSubmit) {
  const input = h('input', {
    type: 'search',
    class: 'input',
    name: 'q',
    placeholder: '글자·종목·태그·파일 이름',
    autocomplete: 'off',
    autocapitalize: 'off',
    enterkeyhint: 'search',
    'aria-label': '캡처 검색',
    value,
  });
  const form = h('form', { class: 'search-form capture-search-form', role: 'search', novalidate: true },
    h('label', { class: 'search-box' }, icon('search', { size: 20 }), input),
    h('button', { type: 'submit', class: 'btn' }, '검색'));
  const recent = h('section', { class: 'recent-searches', 'aria-label': '최근 검색어', hidden: true });
  function search(value) {
    input.value = value;
    rememberSearch(value);
    paintRecent();
    input.blur();
    onSubmit(value.trim());
  }
  function paintRecent() {
    const values = recentSearches();
    recent.hidden = values.length === 0;
    recent.replaceChildren(
      h('div', { class: 'recent-search-head' }, h('p', { class: 'hint' }, '최근 검색어'),
        h('button', { type: 'button', class: 'btn btn-small', onclick: () => {
          clearRecentCaptureSearches();
          paintRecent();
          input.focus({ preventScroll: true });
        } }, '전체 지우기')),
      h('div', { class: 'recent-search-list' }, values.map((value) =>
        h('button', { type: 'button', class: 'btn recent-search', onclick: () => search(value) }, value))),
    );
  }
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    search(input.value);
  });
  paintRecent();
  return h('div', { class: 'capture-search-stack' }, form, recent);
}

/** 캡처 화면 머리. 하단 탭에서 빠져(0.23.6, 앱 제보 51) 홈의 하위 화면처럼 뒤로 단추를 둔다. */
function capturesHead(ctx, action = null) {
  return h(
    'header',
    { class: 'view-head is-sub' },
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': '뒤로', onclick: () => ctx.back('#/home') }, icon('back')),
    h('h1', { class: 'view-title' }, '캡처'),
    action ? h('div', { class: 'head-actions' }, action) : null,
  );
}

function modeSwitch(mode) {
  return h(
    'nav',
    { class: 'segmented segmented-fill seg-2', 'aria-label': '보기' },
    h('a', { class: 'seg-btn', href: '#/captures', 'aria-current': mode === 'all' ? 'page' : null }, '전체'),
    h('a', { class: 'seg-btn', href: '#/captures?view=collections', 'aria-current': mode === 'collections' ? 'page' : null }, '모음'),
  );
}

/** 정리할 것: 확인 필요·날짜 없음 바로가기(개수는 사진 통계). */
function tidyChips() {
  const row = h('div', { class: 'chip-row', hidden: true });
  getStats()
    .then((stats) => {
      const chips = [];
      // 칸 귀퉁이의 점과 같은 점을 붙여 뜻을 알려 준다.
      for (const [key, label, mark] of [['needs_review', '확인 필요', 'mark-review'], ['undated', '날짜 없음', 'mark-undated']]) {
        const n = stats && typeof stats[key] === 'number' ? stats[key] : 0;
        if (n > 0) {
          chips.push(
            h(
              'a',
              { class: 'chip-btn', href: collectionHash(`state:${key}`) },
              h('span', { class: `cap-mark ${mark}`, 'aria-hidden': 'true' }),
              label,
              ' ',
              h('span', { class: 'chip-count' }, groupDigits(n)),
            ),
          );
        }
      }
      row.replaceChildren(...chips);
      row.hidden = chips.length === 0;
    })
    .catch(() => {});
  return row;
}

/**
 * 캡처 탭 맨 위: 자동 인식 안 된 캡처(skipped·failed)가 있으면 그 수와 '지금 인식'(POST /api/analysis/run).
 * 읽는 중이면 '읽는 중 N장'. 서버가 아직 이 기능을 모르면(unrecognized 없음, run 404) 카드를 숨긴다.
 */
function recognizeCard() {
  const title = h('p', { class: 'rec-title', role: 'status' });
  const sub = h('p', { class: 'hint' });
  const runBtn = h('button', { type: 'button', class: 'btn btn-small btn-primary rec-run' }, icon('refresh', { size: 18 }), '지금 인식');
  const card = h('section', { class: 'card rec-card', 'aria-label': '자동 인식', hidden: true }, h('div', { class: 'rec-text' }, title, sub), runBtn);

  function showBusy(n) {
    card.hidden = false;
    card.classList.add('is-busy');
    title.textContent = `읽는 중 ${groupDigits(n)}장`;
    sub.textContent = '다 읽으면 이 화면이 저절로 새로 고쳐집니다.';
    runBtn.hidden = true;
  }

  function paint(status) {
    if (!status || typeof status !== 'object') {
      card.hidden = true;
      return;
    }
    const pending = Number.isInteger(status.pending) && status.pending > 0 ? status.pending : 0;
    const left = Number.isInteger(status.unrecognized) && status.unrecognized > 0 ? status.unrecognized : 0;
    if (pending > 0) {
      showBusy(pending);
      return;
    }
    card.classList.remove('is-busy');
    if (!left) {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    title.textContent = `자동 인식 안 된 캡처 ${groupDigits(left)}장`;
    if (status.enabled === false) {
      sub.textContent = status.reason ? `지금은 자동 인식을 쓸 수 없습니다. ${status.reason}` : '지금은 자동 인식을 쓸 수 없습니다.';
      runBtn.hidden = true;
    } else {
      sub.textContent = '예전에 올렸거나 인식이 꺼져 있을 때 올린 캡처입니다. 한 번에 읽힐 수 있습니다.';
      runBtn.hidden = false;
      runBtn.disabled = false;
    }
  }

  runBtn.addEventListener('click', async () => {
    runBtn.disabled = true;
    try {
      const res = await api.runAnalysis('unrecognized');
      const n = Number.isInteger(res.queued) ? res.queued : 0;
      toast(n > 0 ? `캡처 ${groupDigits(n)}장을 읽기 시작했습니다.` : '새로 읽을 캡처가 없습니다.');
      if (n > 0) showBusy(n);
      else card.hidden = true;
      bumpData(); // 인식 대기를 지켜보기 시작한다(끝나면 화면을 다시 읽는다)
    } catch (err) {
      if (err.status === 404) {
        card.hidden = true; // 서버에 아직 없는 기능
        return;
      }
      runBtn.disabled = false;
      toast(err.status === 409 ? `지금은 자동 인식을 쓸 수 없습니다. ${err.message}` : err.message);
    }
  });

  api.analysisStatus().then(paint, () => paint(null));
  return card;
}

function emptyBox(title, text, ...actions) {
  return h(
    'div',
    { class: 'empty' },
    h('span', { class: 'empty-icon' }, icon('captures')),
    h('p', { class: 'empty-title' }, title),
    text ? h('p', null, text) : null,
    actions.length ? h('div', { class: 'empty-actions' }, actions) : null,
  );
}

// ---------- 여러 장 선택 ----------

/**
 * 선택 막대와 일괄 동작. grid를 받아 고른 칸을 표시하고, 동작 뒤에 grid를 새로 읽는다.
 * collectionTag: 내 모음 안이면 그 이름(모음에서 빼기).
 */
function selectionUi(getGrid, { collectionTag = null } = {}) {
  const count = h('span', { class: 'select-count', role: 'status' });
  const allBtn = h('button', { type: 'button', class: 'btn btn-small btn-quiet' }, '전체 선택');
  const doneBtn = h('button', { type: 'button', class: 'btn btn-small' }, '완료');
  const act = (iconName, label, handler, danger = false) =>
    h('button', { type: 'button', class: `sel-act${danger ? ' is-danger' : ''}`, onclick: handler }, icon(iconName, { size: 22 }), label);
  const actions = [
    // 화면 먼저: 시트를 닫으며 선택을 끝내고, 서버 응답 뒤에 그리드를 새로 읽는다.
    act('folderPlus', '모음에 추가', () => withIds((ids) => openCollectionPicker({ ids, onApply: () => selection.end(), onDone: finish }))),
    act('kind', '유형', () => withIds((ids) => openKindPicker({ ids, onDone: finish }))),
    act('checkCircle', '확인', () => withIds(confirmMany)),
    act('refresh', '다시 인식', () => withIds(analyzeMany)),
  ];
  if (collectionTag) actions.push(act('close', '빼기', () => withIds(removeMany)));
  actions.push(act('trash', '삭제', () => withIds(deleteMany), true));
  const bar = h(
    'div',
    { class: 'select-bar', role: 'region', 'aria-label': '여러 장 선택', hidden: true },
    h('div', { class: 'select-top' }, count, h('span', { class: 'head-actions' }, allBtn, doneBtn)),
    h('div', { class: 'select-actions' }, actions),
  );

  const selection = createSelection({
    onChange: render,
    onLimit: () => toast(`한 번에 ${SELECT_LIMIT}장까지 고를 수 있습니다.`),
  });

  function render() {
    const grid = getGrid();
    if (grid) grid.syncSelection();
    bar.hidden = !selection.active;
    document.body.classList.toggle('is-selecting', selection.active);
    const n = selection.ids.size;
    count.textContent = n ? `${groupDigits(n)}장 선택` : '캡처를 고르세요';
    for (const b of actions) b.disabled = n === 0;
  }

  function withIds(fn) {
    const ids = [...selection.ids];
    if (ids.length) fn(ids);
  }

  function finish() {
    selection.end();
    const grid = getGrid();
    if (grid) grid.refresh();
  }

  // 확인: 화면을 먼저 바꾸고(점 지우기·선택 끝·알림) 서버에 보낸다. 실패하면 그리드를 서버 값으로 되돌리고 알린다.
  async function confirmMany(ids) {
    const grid = getGrid();
    if (grid) grid.markConfirmed(ids);
    selection.end();
    vibrate(15);
    toast(`고른 ${groupDigits(ids.length)}장을 확인했습니다.`);
    try {
      await api.bulkAssets({ ids, status: 'confirmed' });
    } catch (err) {
      toast(`확인하지 못해 되돌렸습니다. ${err.message}`, { tone: 'error' });
    }
    bumpData();
    if (grid) grid.refresh();
  }

  // 다시 인식: 일괄 API가 없어 한 장씩 요청한다(POST /api/assets/{id}/analyze). 인식을 못 쓰면(409) 멈춘다.
  async function analyzeMany(ids) {
    for (const b of actions) b.disabled = true;
    let queued = 0;
    let failed = 0;
    let stop = null;
    for (const id of ids) {
      count.textContent = `인식 요청 중 ${groupDigits(queued + failed + 1)}/${groupDigits(ids.length)}`;
      try {
        await api.analyze(id);
        queued += 1;
      } catch (err) {
        if (err.status === 409 || err.status === 401) {
          stop = err;
          break;
        }
        failed += 1;
      }
    }
    bumpData(); // 인식 대기를 지켜보기 시작한다
    if (stop && stop.status === 409) toast(`지금은 자동 인식을 쓸 수 없습니다. ${stop.message}`);
    else if (failed) toast(`${groupDigits(queued)}장을 다시 읽기 시작했고 ${groupDigits(failed)}장은 요청하지 못했습니다.`);
    else toast(`고른 ${groupDigits(queued)}장을 다시 읽기 시작했습니다.`);
    finish();
  }

  async function removeMany(ids) {
    try {
      await api.bulkAssets({ ids, remove_tags: [collectionTag] });
      bumpData();
      toast(`고른 ${groupDigits(ids.length)}장을 ‘${collectionTag}’에서 뺐습니다.`);
      finish();
    } catch (err) {
      toast(err.message);
    }
  }

  async function deleteMany(ids) {
    const ok = await confirmDialog({
      title: `캡처 ${groupDigits(ids.length)}장을 삭제할까요?`,
      message: '원본과 썸네일, 입력한 정보가 지워지고 되돌릴 수 없습니다. 연결된 거래는 남고 근거 사진 연결만 끊깁니다.',
      confirmLabel: `${groupDigits(ids.length)}장 삭제`,
      danger: true,
    });
    if (!ok) return;
    for (const b of actions) b.disabled = true;
    let done = 0;
    let failed = 0;
    // 일괄 삭제 API는 없다(계약). 한 장씩 지운다.
    for (const id of ids) {
      count.textContent = `삭제하는 중 ${groupDigits(done + failed + 1)}/${groupDigits(ids.length)}`;
      try {
        await api.deleteAsset(id);
        done += 1;
      } catch (err) {
        if (err.status === 404) done += 1;
        else failed += 1;
        if (err.status === 401) break;
      }
    }
    bumpData();
    toast(failed ? `${groupDigits(done)}장을 삭제했고 ${groupDigits(failed)}장은 삭제하지 못했습니다.` : `캡처 ${groupDigits(done)}장을 삭제했습니다.`);
    finish();
  }

  allBtn.addEventListener('click', () => {
    const grid = getGrid();
    if (grid) selection.setMany(grid.items().map((a) => a.id));
  });
  doneBtn.addEventListener('click', () => selection.end());

  const startBtn = h('button', { type: 'button', class: 'btn btn-small btn-quiet', onclick: () => (selection.active ? selection.end() : selection.start()) }, '선택');
  render();
  return { bar, selection, startBtn, render };
}

// ---------- 화면 ----------

export async function renderCaptures(container, route, ctx) {
  if (route.args[0] === 'c' && route.args[1]) return renderCollection(container, route.args[1], ctx);
  if (route.params.get('view') === 'collections') return renderCollections(container, ctx);
  return renderAll(container, route, ctx);
}

/** '기록 날짜순 | 올린 순' 전환. 링크라서 고르면 주소가 바뀌고, 그 주소의 정렬을 기억한다. */
function sortSwitch(current, hashFor) {
  return h(
    'nav',
    { class: 'segmented sort-switch', 'aria-label': '캡처 정렬' },
    SORTS.map(([key, text]) => h('a', { class: 'seg-btn', href: hashFor(key), 'aria-current': key === current ? 'true' : null }, text)),
  );
}

async function renderAll(container, route, ctx) {
  const f = readFilters(route.params);
  const filterCount = FILTER_KEYS.filter((key) => key !== 'q' && f[key]).length;
  // 정렬: 주소 값이 있으면 그것을 쓰고 기억한다. 없으면 기억한 값(없으면 기록 날짜순)으로 열고 주소에 싣는다.
  const askedSort = SORT_KEYS.includes(route.params.get('sort')) ? route.params.get('sort') : null;
  const sort = askedSort || rememberedSort() || 'record';
  if (askedSort) rememberSort(askedSort);
  else if (sort !== 'record' && ctx.replaceRoute) ctx.replaceRoute(capturesHash({ ...f, sort }));
  f.sort = sort;
  const byUpload = sort === 'upload';
  let grid = null;
  const sel = selectionUi(() => grid);

  // ----- 자세히 찾기(예전 검색 화면의 조건) -----
  const labeled = (label, control) => {
    control.id = uid('cf');
    return h('div', { class: 'field' }, h('label', { class: 'field-label', for: control.id }, label), control);
  };
  const select = (name, value, options) =>
    h('select', { class: 'input', name, value }, h('option', { value: '' }, '전체'), options.map(([v, label]) => h('option', { value: v }, label)));
  const fromIn = h('input', { type: 'date', class: 'input', name: 'from', max: '9999-12-31', value: f.from });
  const toIn = h('input', { type: 'date', class: 'input', name: 'to', max: '9999-12-31', value: f.to });
  const instIn = h('input', { type: 'text', class: 'input', name: 'instrument', list: 'dl-instruments', maxlength: 60, autocomplete: 'off', autocapitalize: 'off', placeholder: '종목 이름 전체', value: f.instrument });
  const tagIn = h('input', { type: 'text', class: 'input', name: 'tag', list: 'dl-tags', maxlength: 60, autocomplete: 'off', autocapitalize: 'off', placeholder: '모음(태그) 이름', value: f.tag });
  const kindSel = select('kind', f.kind, KINDS.map((k) => [k, KIND_LABEL[k]]));
  const sideSel = select('side', f.side, SIDES.map((k) => [k, SIDE_FILTER_LABEL[k] || SIDE_LABEL[k]]));
  const statusSel = select('status', f.status, Object.entries(STATUS_OPTION));
  const filterMsg = h('p', { class: 'form-msg is-error', role: 'alert' });
  const filterForm = h(
    'form',
    { class: 'filter-grid', novalidate: true },
    // 올린 순(date_basis=upload)에서는 서버가 기간을 올린 날짜로 거른다(계약 GET /api/assets). 이름도 그에 맞춘다.
    labeled(byUpload ? '시작일 (올린 날짜)' : '시작일 (기록 날짜)', fromIn),
    labeled(byUpload ? '종료일 (올린 날짜)' : '종료일 (기록 날짜)', toIn),
    labeled('종목', instIn),
    labeled('모음(태그)', tagIn),
    labeled('자료 유형', kindSel),
    labeled('매수/매도', sideSel),
    labeled('상태', statusSel),
    filterMsg,
    h(
      'div',
      { class: 'filter-actions' },
      h('button', { type: 'button', class: 'btn', onclick: () => ctx.go('#/captures') }, '조건 지우기'),
      h('button', { type: 'submit', class: 'btn btn-primary' }, '찾기'),
    ),
  );
  filterForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (fromIn.value && toIn.value && fromIn.value > toIn.value) {
      filterMsg.textContent = '시작일이 종료일보다 늦습니다.';
      return;
    }
    ctx.go(
      capturesHash({
        q: f.q,
        from: fromIn.value,
        to: toIn.value,
        instrument: normalizeName(instIn.value),
        tag: normalizeName(tagIn.value),
        kind: kindSel.value,
        side: sideSel.value,
        status: statusSel.value,
        sort,
      }),
    );
  });
  const filters = h(
    'details',
    { class: 'filters', open: filterCount > 0 },
    h('summary', { class: 'filters-summary' }, filterCount ? `자세히 찾기 (${filterCount}개 적용)` : '자세히 찾기'),
    filterForm,
  );

  const searching = Boolean(f.q) || filterCount > 0;
  const countLine = h('p', { class: 'trades-count', role: 'status' });
  const clearBtn = searching ? h('a', { class: 'btn btn-small', href: '#/captures' }, '조건 지우기') : null;

  grid = captureGrid({
    query: {
      q: f.q, from: f.from, to: f.to, instrument: f.instrument, tag: f.tag, kind: f.kind, side: f.side, status: f.status,
      date_basis: byUpload ? 'upload' : undefined,
    },
    group: byUpload ? 'upload-month' : 'month',
    selection: sel.selection,
    onFirst: (total) => {
      if (typeof total === 'number') countLine.textContent = searching ? `찾은 캡처 ${groupDigits(total)}장` : `캡처 ${groupDigits(total)}장`;
    },
    renderEmpty: () =>
      searching
        ? emptyBox('조건에 맞는 캡처가 없습니다.', '검색어나 조건을 바꿔 보세요.', h('a', { class: 'btn', href: '#/captures' }, '조건 지우기'))
        : emptyBox('아직 올린 캡처가 없습니다.', ['체결 내역·잔고 화면을 캡처해 올리면 날짜·종목을 자동으로 읽어 분류합니다. ', recordHint('에서 캡처를 올리세요.')], recordButton()),
  });

  container.replaceChildren(
    h(
      'section',
      { class: 'view captures' },
      capturesHead(ctx, sel.startBtn),
      recognizeCard(),
      h('div', { class: 'cap-tools' }, searchForm(f.q, (q) => ctx.go(capturesHash({ ...f, q }))), modeSwitch('all'), tidyChips(), filters),
      sortSwitch(sort, (key) => capturesHash({ ...f, sort: key })),
      h('div', { class: 'cond-line' }, countLine, clearBtn),
      grid.el,
      sel.bar,
    ),
  );
  // 상세에서 돌아오면 새로 그리지 않고 그 자리에서 다시 읽는다(스크롤 위치 그대로).
  if (ctx.setRefresher) ctx.setRefresher(() => grid.refresh());
  await grid.load();
}

function collectionCard(item) {
  const covers = (Array.isArray(item.covers) ? item.covers : []).filter((id) => typeof id === 'string').slice(0, 4);
  const n = Math.max(1, covers.length);
  return h(
    'a',
    { class: 'col-card', href: collectionHash(item.id), 'aria-label': `${item.name}, ${groupDigits(item.count)}장` },
    h(
      'span',
      { class: `col-cover n${n}`, 'aria-hidden': 'true' },
      covers.map((id) => {
        const img = h('img', { src: `/api/assets/${encodeURIComponent(id)}/thumbnail`, alt: '', loading: 'lazy', decoding: 'async' });
        img.addEventListener('error', () => img.classList.add('is-broken'), { once: true });
        return img;
      }),
    ),
    h('span', { class: 'col-name' }, item.name),
    h('span', { class: 'col-count' }, `${groupDigits(item.count)}장`),
  );
}

async function renderCollections(container, ctx) {
  const body = h('div', { class: 'dash-body' }, h('div', { class: 'skeleton', 'aria-hidden': 'true' }, h('div', { class: 'sk sk-card' }), h('div', { class: 'sk sk-card' })));
  container.replaceChildren(
    h(
      'section',
      { class: 'view captures' },
      capturesHead(ctx),
      recognizeCard(),
      h('div', { class: 'cap-tools' }, searchForm('', (q) => ctx.go(capturesHash({ q }))), modeSwitch('collections')),
      body,
    ),
  );
  let data;
  try {
    data = await getCollections();
  } catch (err) {
    body.replaceChildren(
      h('p', { class: 'list-status', role: 'alert' }, `모음을 불러오지 못했습니다. ${err.message}`),
      h('button', { type: 'button', class: 'btn', onclick: () => ctx.reload() }, '다시 시도'),
    );
    return;
  }
  const groups = (Array.isArray(data.groups) ? data.groups : []).filter((g) => g && Array.isArray(g.items) && g.items.length);
  if (!groups.length) {
    body.replaceChildren(
      emptyBox('아직 모음이 없습니다.', ['캡처를 올리면 유형·종목·달별로 저절로 묶입니다. 캡처를 골라 ‘모음에 추가’하면 내 모음이 생깁니다. ', recordHint('에서 캡처를 올리세요.')], recordButton()),
    );
    return;
  }
  body.replaceChildren(
    ...groups.map((g) =>
      h(
        'section',
        { class: 'col-group card' },
        h('div', { class: 'card-head' }, h('h2', { class: 'section-title' }, g.title), h('span', { class: 'hint' }, `${groupDigits(g.items.length)}개`)),
        h('div', { class: 'col-grid' }, g.items.filter((i) => i && typeof i.id === 'string').map(collectionCard)),
      ),
    ),
  );
}

async function renderCollection(container, id, ctx) {
  const parsed = parseCollection(id);
  if (!parsed) {
    container.replaceChildren(
      h('section', { class: 'view' }, emptyBox('모음을 찾을 수 없습니다.', null, h('a', { class: 'btn', href: '#/captures?view=collections' }, '모음으로'))),
    );
    return;
  }
  // 서버가 준 이름·쿼리를 쓴다(없으면 id에서 만든 값).
  let name = parsed.name;
  let query = parsed.query;
  try {
    const data = await getCollections();
    for (const g of Array.isArray(data.groups) ? data.groups : []) {
      const item = (Array.isArray(g.items) ? g.items : []).find((i) => i && i.id === id);
      if (item) {
        if (typeof item.name === 'string') name = item.name;
        if (item.query && typeof item.query === 'object') query = item.query;
      }
    }
  } catch {
    // 모음 목록을 못 읽어도 id로 만든 쿼리로 보여 준다.
  }

  const isUser = parsed.type === 'tag';
  let grid = null;
  const sel = selectionUi(() => grid, { collectionTag: isUser ? parsed.value : null });
  const countLine = h('p', { class: 'hint', role: 'status' });
  const actions = [];
  if (isUser) {
    actions.push(
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': '모음 이름 바꾸기', onclick: () => renameCollection(parsed.value, ctx) }, icon('edit', { size: 22 })),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': '모음 지우기', onclick: () => deleteCollection(parsed.value, ctx) }, icon('trash', { size: 22 })),
    );
  }
  actions.push(sel.startBtn, reportButton());

  grid = captureGrid({
    query,
    selection: sel.selection,
    group: parsed.type === 'month' ? 'none' : 'month',
    onFirst: (total) => {
      if (typeof total === 'number') countLine.textContent = `${groupDigits(total)}장`;
    },
    renderEmpty: () => emptyBox('이 모음에 캡처가 없습니다.', null, h('a', { class: 'btn', href: '#/captures?view=collections' }, '모음으로')),
  });

  const hint = {
    'state:needs_review': '아직 확인하지 않은 캡처입니다. 자동으로 채운 값이 맞으면 골라서 ‘확인’하세요.',
    'state:undated': '기록 날짜가 없는 캡처입니다. 열어서 날짜를 넣으면 달력에 나옵니다.',
  }[id];

  container.replaceChildren(
    h(
      'section',
      { class: 'view captures' },
      h(
        'header',
        { class: 'view-head is-sub' },
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': '뒤로', onclick: () => ctx.back('#/captures?view=collections') }, icon('back')),
        h('h1', { class: 'view-title' }, name),
        h('div', { class: 'head-actions' }, actions),
      ),
      countLine,
      hint ? h('p', { class: 'hint' }, hint) : null,
      grid.el,
      sel.bar,
    ),
  );
  // 상세에서 돌아오면 새로 그리지 않고 그 자리에서 다시 읽는다(스크롤 위치 그대로).
  if (ctx.setRefresher) ctx.setRefresher(() => grid.refresh());
  await grid.load();
}

async function renameCollection(from, ctx) {
  const input = h('input', { type: 'text', class: 'input', maxlength: 60, autocomplete: 'off', value: from, 'aria-label': '새 이름' });
  const ok = await confirmDialog({ title: '모음 이름 바꾸기', message: '같은 이름의 모음이 있으면 하나로 합칩니다.', confirmLabel: '바꾸기', extra: input });
  if (!ok) return;
  const to = normalizeName(input.value);
  if (!to || to === from) return;
  try {
    await api.renameCollection(from, to);
    bumpData();
    toast(`‘${to}’(으)로 바꿨습니다.`);
    ctx.go(collectionHash(`tag:${to}`));
  } catch (err) {
    toast(err.message);
  }
}

async function deleteCollection(name, ctx) {
  const ok = await confirmDialog({
    title: `‘${name}’ 모음을 지울까요?`,
    message: '모음만 지우고 캡처는 그대로 둡니다.',
    confirmLabel: '모음 지우기',
    danger: true,
  });
  if (!ok) return;
  try {
    await api.deleteCollection(name);
    bumpData();
    toast(`‘${name}’ 모음을 지웠습니다.`);
    ctx.go('#/captures?view=collections');
  } catch (err) {
    toast(err.message);
  }
}
