// 캡처 상세. 자동 인식이 이 앱의 주 기능이므로 그림 바로 아래에 자동 인식 판을 둔다(계약 "화면 구조", F7a).
// 1. 캡처 그림(누르면 확대)
// 2. 자동 인식 판: 상태 한 줄과 다시 인식, 읽은 값 칩, 이 캡처의 거래(아래에 읽지 못한 행 안내), 날짜 후보, 모두 맞아요·고치기
// 3. 모음에 추가와 내 모음(한 줄)
// 4. 정보 고치기(접힘), 파일·원본 받기·삭제

import { h } from './dom.js';
import { api } from './api.js';
import { bumpData } from './state.js';
import { confirmDialog, metaForm, openModal, toast } from './components.js';
import { KIND_LABEL, SIDE_LABEL, assetName, downloadUrl, formatBytes, originalUrl } from './format.js';
import { formatDateTime, formatDateWeekday, isValidYmd } from './dates.js';
import { analysisOf, autoFields, autoMark, dateCandidates, isAnalyzing, pollAsset, skippedRows } from './analysis.js';
import { openTradeDialog, tradePager } from './trades.js';
import { groupDigits } from './format.js';
import { openCollectionPicker } from './collections.js';
import { collectionHash } from './view-captures.js';
import { icon } from './icons.js';
import { openIssueSheet, reportButton } from './issues.js';

/** 이 캡처로 거래를 새로 적을 때 미리 채울 값: 기록 날짜 중 가장 최근, 종목이 하나뿐이면 그 종목, 매수/매도. */
function tradeDefaults(asset) {
  const dates = Array.isArray(asset.dates) ? asset.dates : [];
  const instruments = Array.isArray(asset.instruments) ? asset.instruments : [];
  const defaults = {};
  if (dates.length) defaults.date = dates[dates.length - 1];
  if (instruments.length === 1) defaults.instrument = instruments[0];
  if (asset.side === 'buy' || asset.side === 'sell') defaults.side = asset.side;
  return defaults;
}

// 상태 줄에서 '무엇을 읽었는지' 말할 때의 이름
const READ_LABEL = { dates: '날짜', instruments: '종목', kind: '유형', side: '매수/매도', text: '글자' };
// 글자(검색용 본문)는 거의 늘 읽으므로 상태 줄에서는 말하지 않는다.
const READ_ORDER = ['dates', 'instruments', 'kind', 'side'];

function hasBatchim(word) {
  const last = word.charCodeAt(word.length - 1);
  if (last < 0xac00 || last > 0xd7a3) return null;
  return (last - 0xac00) % 28 !== 0;
}

/** '날짜와 종목을', '날짜, 종목과 유형을' */
function readPhrase(words) {
  const tail = words[words.length - 1];
  const obj = hasBatchim(tail) === null ? '을(를)' : hasBatchim(tail) ? '을' : '를';
  if (words.length === 1) return `${tail}${obj}`;
  const before = words[words.length - 2];
  const and = hasBatchim(before) ? '과' : '와';
  return `${words.slice(0, -1).join(', ')}${and} ${tail}${obj}`;
}

const ZOOM_CLASSES = ['z1', 'z2', 'z3', 'z4', 'z5'];
const ZOOM_LABELS = ['화면 맞춤', '1.5배', '2배', '3배', '4배'];

/** 원본을 전체 화면으로 크게 본다. 확대하면 창 안에서 밀어서 본다. */
function openViewer(asset) {
  let level = 0;
  const img = h('img', { class: 'viewer-img z1', src: originalUrl(asset), alt: `${assetName(asset)} 원본` });
  const stage = h('div', { class: 'viewer-stage' }, img);
  const label = h('span', { class: 'viewer-level', 'aria-live': 'polite' });
  const outBtn = h('button', { type: 'button', class: 'btn btn-icon', 'aria-label': '축소' }, '−');
  const inBtn = h('button', { type: 'button', class: 'btn btn-icon', 'aria-label': '확대' }, '+');
  const closeBtn = h('button', { type: 'button', class: 'btn' }, '닫기');
  const dialog = h(
    'dialog',
    { class: 'viewer', 'aria-label': '원본 크게 보기' },
    h('div', { class: 'viewer-bar' }, closeBtn, h('div', { class: 'viewer-zoom' }, outBtn, label, inBtn)),
    stage,
  );

  function setLevel(next) {
    const clamped = Math.max(0, Math.min(ZOOM_CLASSES.length - 1, next));
    // 보고 있던 가운데 지점이 확대 뒤에도 가운데에 오게 한다.
    const cx = stage.scrollWidth ? (stage.scrollLeft + stage.clientWidth / 2) / stage.scrollWidth : 0.5;
    const cy = stage.scrollHeight ? (stage.scrollTop + stage.clientHeight / 2) / stage.scrollHeight : 0;
    level = clamped;
    img.className = `viewer-img ${ZOOM_CLASSES[level]}`;
    label.textContent = ZOOM_LABELS[level];
    outBtn.disabled = level === 0;
    inBtn.disabled = level === ZOOM_CLASSES.length - 1;
    stage.scrollLeft = cx * stage.scrollWidth - stage.clientWidth / 2;
    stage.scrollTop = cy * stage.scrollHeight - stage.clientHeight / 2;
  }

  const close = openModal(dialog);
  closeBtn.addEventListener('click', () => close());
  outBtn.addEventListener('click', () => setLevel(level - 1));
  inBtn.addEventListener('click', () => setLevel(level + 1));
  img.addEventListener('click', () => setLevel(level === 0 ? 2 : 0));
  setLevel(0);
  closeBtn.focus();
}

function infoRow(label, value) {
  if (!value) return null;
  return [h('dt', null, label), h('dd', null, value)];
}

function build(root, initial, ctx, title) {
  let asset = initial;
  title.textContent = assetName(asset);

  // ----- 1. 그림 -----
  const photo = h('img', { class: 'detail-img', src: originalUrl(asset), alt: `${assetName(asset)} 원본`, decoding: 'async' });
  if (asset.width > 0 && asset.height > 0) {
    photo.setAttribute('width', asset.width);
    photo.setAttribute('height', asset.height);
  }
  const photoMsg = h('p', { class: 'list-status', role: 'status' });
  photo.addEventListener('error', () => {
    photoMsg.textContent = '원본 이미지를 불러오지 못했습니다.';
  });
  const photoBtn = h(
    'button',
    { type: 'button', class: 'photo-btn', 'aria-label': '원본 크게 보기', onclick: () => openViewer(asset) },
    photo,
    h('span', { class: 'photo-zoom', 'aria-hidden': 'true' }, icon('zoom', { size: 20 })),
  );

  // ----- 2. 자동 인식 판 -----
  const anaState = h('p', { class: 'ana-state', role: 'status' });
  const anaDetail = h('p', { class: 'hint ana-detail' });
  const reBtn = h('button', { type: 'button', class: 'btn btn-small ana-re' }, icon('refresh', { size: 18 }), h('span', null, '다시 인식'));
  const reLabel = reBtn.querySelector('span');
  const facts = h('div', { class: 'detail-facts', 'aria-label': '읽은 날짜·종목·유형' });
  const candBox = h('div', { class: 'candidates' });
  const skipBox = h('div', { class: 'notice notice-row skipped-rows', hidden: true });

  // 이 캡처의 거래
  const tradeCount = h('p', { class: 'ana-sub-title' });
  const addBtn = h('button', { type: 'button', class: 'btn btn-small' }, icon('plus', { size: 18 }), '거래 추가');
  let tradeItems = null; // 읽기 전에는 null
  const notRecognized = () => {
    const a = analysisOf(asset);
    return !a || a.state === 'skipped';
  };
  const pager = tradePager({
    query: { asset_id: asset.id },
    pageSize: 100,
    rowOpts: { confirmable: true },
    onFirst: (total, items) => {
      tradeItems = Array.isArray(items) ? items : [];
      const pending = tradeItems.filter((t) => t.status === 'needs_review').length;
      tradeCount.textContent =
        typeof total === 'number' && total > 0
          ? `거래 ${groupDigits(total)}건${pending ? ` · 확인 전 ${groupDigits(pending)}건` : ''}`
          : '거래';
      renderAnalysis();
    },
    onChange: () => say(''),
    renderEmpty: () =>
      h(
        'p',
        { class: 'hint' },
        isAnalyzing(asset)
          ? '인식이 끝나면 읽은 거래가 여기에 나타납니다.'
          : notRecognized()
            ? '아직 읽지 않았습니다. ‘지금 인식’을 누르거나 ‘거래 추가’로 적으세요.'
            : '이 캡처에서 읽은 거래가 없습니다. 체결 내역 캡처라면 ‘거래 추가’로 적을 수 있습니다.',
      ),
  });

  const editBtn = h('button', { type: 'button', class: 'btn' }, icon('edit', { size: 20 }), '고치기');
  const allBtn = h('button', { type: 'button', class: 'btn btn-primary' }, icon('check', { size: 20 }), '모두 맞아요');
  const doneNote = h('p', { class: 'done-note ana-done', hidden: true }, icon('checkCircle', { size: 20 }), '모두 확인했습니다');
  const undoBtn = h('button', { type: 'button', class: 'btn btn-small', hidden: true }, '확인 취소');
  const anaMsg = h('p', { class: 'form-msg', role: 'status' });
  // 자동 인식이 틀렸을 때 그 자리에서 이 캡처를 가리키는(asset_id) 제보를 보낸다.
  const wrongBtn = h(
    'button',
    { type: 'button', class: 'btn btn-small btn-quiet ana-wrong', hidden: true },
    icon('report', { size: 18 }),
    '이 캡처가 잘못 인식됐어요',
  );
  wrongBtn.addEventListener('click', () => openIssueSheet({ kind: 'bug', assetId: asset.id, title: '자동 인식이 틀렸어요' }));

  const anaPanel = h(
    'section',
    { class: 'card ana-panel', 'aria-label': '자동 인식' },
    h('div', { class: 'ana-head' }, h('div', { class: 'ana-head-text' }, anaState, anaDetail), reBtn),
    facts,
    // 첫 거래 줄이 첫 화면에 들어오게 날짜 후보·읽지 못한 행 안내는 거래 목록 아래에 둔다.
    h('div', { class: 'ana-trades' }, tradeCount, pager.el, skipBox, addBtn),
    candBox,
    h('div', { class: 'ana-foot' }, editBtn, allBtn, doneNote),
    undoBtn,
    anaMsg,
    wrongBtn,
  );

  let busy = false;
  let pollToken = 0;

  function say(message, isError = false) {
    anaMsg.textContent = message;
    anaMsg.classList.toggle('is-error', Boolean(message) && isError);
  }

  function renderFacts() {
    const auto = autoFields(asset);
    const fact = (text, key, missing = false) => h('span', { class: `fact${missing ? ' is-missing' : ''}` }, text, key && auto.has(key) ? autoMark() : null);
    const dates = (Array.isArray(asset.dates) ? asset.dates : []).filter(isValidYmd);
    const instruments = Array.isArray(asset.instruments) ? asset.instruments.filter((n) => typeof n === 'string') : [];
    const nodes = [];
    if (dates.length) {
      for (const d of dates.slice(-3).reverse()) nodes.push(fact(formatDateWeekday(d), 'dates'));
      if (dates.length > 3) nodes.push(fact(`외 ${dates.length - 3}일`));
    } else {
      nodes.push(fact('날짜 없음', null, true));
    }
    for (const name of instruments.slice(0, 6)) nodes.push(fact(name, 'instruments'));
    if (instruments.length > 6) nodes.push(fact(`외 ${instruments.length - 6}개`));
    if (asset.kind && asset.kind !== 'other' && KIND_LABEL[asset.kind]) nodes.push(fact(KIND_LABEL[asset.kind], 'kind'));
    if (asset.side === 'buy' || asset.side === 'sell' || asset.side === 'both') nodes.push(fact(SIDE_LABEL[asset.side], 'side'));
    facts.replaceChildren(...nodes);
  }

  function renderCandidates() {
    const list = dateCandidates(asset);
    if (!list.length) {
      candBox.replaceChildren();
      return;
    }
    candBox.replaceChildren(
      h('p', { class: 'hint' }, '연도가 없는 날짜를 찾았습니다. 맞으면 눌러서 기록 날짜에 추가하세요.'),
      h(
        'div',
        { class: 'candidate-list' },
        list.map((c) => {
          const shown = c.text.length > 20 ? `${c.text.slice(0, 20)}…` : c.text;
          return h(
            'button',
            { type: 'button', class: 'btn candidate', disabled: busy, onclick: () => addCandidate(c.date) },
            shown ? `${shown} → ${c.date} 추가` : `${c.date} 추가`,
          );
        }),
      ),
    );
  }

  function openAdd() {
    say('');
    openTradeDialog({ assetId: asset.id, defaults: tradeDefaults(asset), onSaved: () => pager.refresh() });
  }
  addBtn.addEventListener('click', openAdd);

  // 자동 인식이 단가·수량·금액이 맞지 않아 만들지 않은 행이 있으면 직접 입력을 권한다.
  function renderSkipped() {
    const n = skippedRows(asset);
    skipBox.hidden = n === 0;
    if (n === 0) {
      skipBox.replaceChildren();
      return;
    }
    skipBox.replaceChildren(
      h('p', null, `읽지 못한 거래 행 ${groupDigits(n)}개가 있습니다. 캡처를 보고 직접 입력해 주세요.`),
      h('button', { type: 'button', class: 'btn btn-small', onclick: openAdd }, '거래 직접 입력'),
    );
  }

  /** 상태 한 줄: 결과를 말한다. */
  function stateText(a) {
    if (!a || a.state === 'skipped') return { text: '자동 인식을 쓰지 않은 캡처입니다', kind: 'none' };
    if (a.state === 'pending' || a.state === 'running') return { text: '읽는 중…', kind: 'busy' };
    if (a.state === 'failed') return { text: `읽지 못했습니다: ${a.error || '이유를 알 수 없습니다'}`, kind: 'error' };
    const auto = tradeItems ? tradeItems.filter((t) => t.source === 'auto').length : 0;
    if (auto > 0) return { text: `거래 ${groupDigits(auto)}건을 읽었습니다`, kind: 'done' };
    const read = READ_ORDER.filter((key) => a.applied.includes(key)).map((key) => READ_LABEL[key]);
    if (read.length) return { text: `${readPhrase(read)} 읽었습니다(거래 없음)`, kind: 'done' };
    return { text: '읽은 값이 없습니다', kind: 'done' };
  }

  function renderAnalysis() {
    const a = analysisOf(asset);
    const analyzing = isAnalyzing(asset);
    const { text, kind } = stateText(a);
    anaState.textContent = text;
    anaState.classList.toggle('is-busy', kind === 'busy');
    anaState.classList.toggle('is-error', kind === 'error');
    anaState.classList.toggle('is-none', kind === 'none');
    if (kind === 'busy') anaDetail.textContent = '끝나면 이 화면에 자동으로 채워집니다.';
    else if (kind === 'error') anaDetail.textContent = '다시 인식하거나 아래 값을 직접 고쳐 주세요.';
    else if (kind === 'none') anaDetail.textContent = '지금 인식하면 날짜·종목·거래를 읽어 채웁니다.';
    else anaDetail.textContent = formatDateTime(a.analyzedAt) ? `${formatDateTime(a.analyzedAt)}에 읽음` : '';
    reLabel.textContent = kind === 'none' ? '지금 인식' : '다시 인식';
    reBtn.className = kind === 'none' ? 'btn btn-small btn-primary ana-re' : 'btn btn-small ana-re';
    reBtn.disabled = busy || analyzing;
    wrongBtn.hidden = !(a && (a.state === 'done' || a.state === 'failed'));
    renderCandidates();
    renderSkipped();
    renderFoot();
  }

  /** 주 버튼: 캡처와 거래가 모두 확인됐으면 '모두 확인했습니다', 아니면 '모두 맞아요'. */
  function renderFoot() {
    const pending = tradeItems ? tradeItems.filter((t) => t.status === 'needs_review').length : 0;
    const allDone = asset.status === 'confirmed' && tradeItems !== null && pending === 0;
    allBtn.hidden = allDone;
    // 강조 단추는 하나: 아직 읽지 않은 캡처는 '지금 인식'이 주 버튼이다.
    allBtn.className = notRecognized() ? 'btn' : 'btn btn-primary';
    doneNote.hidden = !allDone;
    undoBtn.hidden = !allDone;
    // 인식 중에 확인하면 아직 채워지지 않은 값을 확인하는 셈이므로 끝날 때까지 막는다.
    allBtn.disabled = busy || isAnalyzing(asset) || tradeItems === null;
    editBtn.disabled = busy;
    undoBtn.disabled = busy;
  }

  async function addCandidate(date) {
    if (busy) return;
    const dates = Array.isArray(asset.dates) ? asset.dates : [];
    const next = [...new Set([...dates, date])].sort();
    if (next.length > 50) {
      say('날짜는 50개까지 넣을 수 있습니다.', true);
      return;
    }
    busy = true;
    say('');
    renderAnalysis();
    try {
      const updated = await api.patchAsset(asset.id, { dates: next });
      setAsset(updated);
      form.includeDate(date);
      bumpData();
      say(`${date}을(를) 기록 날짜에 추가했습니다.`);
    } catch (err) {
      say(err.message, true);
    } finally {
      busy = false;
      renderAnalysis();
    }
  }

  function startPoll() {
    if (!isAnalyzing(asset)) return;
    pollToken += 1;
    const token = pollToken;
    const detailEl = document.getElementById('detail');
    const appEl = document.getElementById('app');
    pollAsset(asset.id, {
      // 다른 사진을 열거나 다른 화면으로 가면 멈춘다. 로그인 화면에 있는 동안은 기다린다.
      alive: () => token === pollToken && root.isConnected && !(detailEl && detailEl.hidden),
      ready: () => !(appEl && appEl.hidden),
    }).then((final) => {
      if (!final || token !== pollToken || !root.isConnected) return;
      setAsset(final);
      bumpData();
    });
  }

  reBtn.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    say('');
    renderAnalysis();
    try {
      setAsset(await api.analyze(asset.id));
      say(isAnalyzing(asset) ? '인식을 시작했습니다.' : '');
      bumpData();
    } catch (err) {
      say(err.status === 409 ? `지금은 자동 인식을 쓸 수 없습니다. ${err.message}` : err.message, true);
    } finally {
      busy = false;
      renderAnalysis();
    }
    startPoll();
  });

  // 모두 맞아요: 이 캡처와 이 캡처의 거래를 한 번에 확인한다.
  allBtn.addEventListener('click', async () => {
    if (busy) return;
    const pending = tradeItems ? tradeItems.filter((t) => t.status === 'needs_review').length : 0;
    busy = true;
    say('');
    renderFoot();
    let confirmedTrades = 0;
    try {
      if (pending > 0) {
        const res = await api.confirmTrades({ asset_id: asset.id });
        confirmedTrades = typeof res.updated === 'number' ? res.updated : pending;
      }
      if (asset.status !== 'confirmed') setAsset(await api.patchAsset(asset.id, { status: 'confirmed' }));
      bumpData();
      say(confirmedTrades > 0 ? `캡처와 거래 ${groupDigits(confirmedTrades)}건을 확인했습니다.` : '캡처를 확인했습니다.');
    } catch (err) {
      say(err.message, true);
      if (confirmedTrades > 0) bumpData();
    } finally {
      busy = false;
      await pager.refresh();
      renderAnalysis();
    }
  });

  undoBtn.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    renderFoot();
    try {
      setAsset(await api.patchAsset(asset.id, { status: 'needs_review' }));
      bumpData();
      say('캡처를 확인 필요로 되돌렸습니다. 확인한 거래는 그대로입니다.');
    } catch (err) {
      say(err.message, true);
    } finally {
      busy = false;
      renderAnalysis();
    }
  });

  // ----- 3. 모음 -----
  const collectBtn = h('button', { type: 'button', class: 'btn btn-small collect-btn' }, icon('folderPlus', { size: 18 }), '모음에 추가');
  const collections = h('div', { class: 'collection-chips' });
  function renderCollections() {
    const tags = Array.isArray(asset.tags) ? asset.tags.filter((t) => typeof t === 'string') : [];
    collections.replaceChildren(
      ...(tags.length
        ? tags.map((name) => h('a', { class: 'collection-chip', href: collectionHash(`tag:${name}`) }, icon('tag', { size: 16 }), name))
        : [h('span', { class: 'hint' }, '넣은 모음 없음')]),
    );
  }
  collectBtn.addEventListener('click', async () => {
    const current = Array.isArray(asset.tags) ? asset.tags.filter((t) => typeof t === 'string') : [];
    await openCollectionPicker({
      ids: [asset.id],
      current,
      onDone: async () => {
        try {
          setAsset(await api.getAsset(asset.id));
        } catch {
          // 다음에 열 때 다시 읽는다.
        }
      },
    });
  });

  // ----- 4. 정보 고치기 -----
  const form = metaForm(asset, {
    onSaved: (updated) => {
      asset = updated;
      title.textContent = assetName(asset);
      renderAnalysis();
      renderFacts();
      renderCollections();
    },
  });
  const metaDetails = h('details', { class: 'filters meta-details' }, h('summary', { class: 'filters-summary' }, '정보 고치기'), form.el);
  editBtn.addEventListener('click', () => {
    metaDetails.open = true;
    metaDetails.scrollIntoView({ block: 'start', behavior: 'smooth' });
    const first = form.el.querySelector('input, select, textarea');
    if (first) first.focus({ preventScroll: true });
  });

  /** 서버의 새 값을 화면 전체에 반영한다(폼은 저장하지 않은 편집을 지킨다). */
  function setAsset(updated) {
    const wasAnalyzing = isAnalyzing(asset);
    asset = updated;
    form.refresh(updated);
    title.textContent = assetName(asset);
    renderAnalysis();
    renderFacts();
    renderCollections();
    // 인식이 끝나면 자동 인식이 만든 거래가 생겼을 수 있다.
    if (wasAnalyzing && !isAnalyzing(asset)) pager.refresh();
  }

  // ----- 파일·삭제 -----
  const size = formatBytes(asset.size);
  const dimensions = asset.width > 0 && asset.height > 0 ? `${asset.width} × ${asset.height}` : '';
  const info = h(
    'dl',
    { class: 'info' },
    infoRow('파일명', asset.filename),
    infoRow('올린 시각', formatDateTime(asset.uploaded_at)),
    infoRow('크기', size),
    infoRow('해상도', dimensions),
    infoRow('인식 엔진', analysisOf(asset) ? analysisOf(asset).engine : ''),
  );
  const deleteMsg = h('p', { class: 'form-msg is-error', role: 'alert' });
  const deleteBtn = h('button', { type: 'button', class: 'btn btn-danger' }, icon('trash', { size: 20 }), '캡처 삭제');
  deleteBtn.addEventListener('click', async () => {
    const linked = tradeItems ? tradeItems.length : 0;
    const ok = await confirmDialog({
      title: '이 사진을 삭제할까요?',
      message:
        '원본과 썸네일, 입력한 정보가 모두 지워지고 되돌릴 수 없습니다.' +
        (linked > 0 ? ` 이 캡처에 연결된 거래 ${groupDigits(linked)}건은 지워지지 않고 근거 사진 연결만 끊깁니다.` : ''),
      confirmLabel: '삭제',
      danger: true,
    });
    if (!ok) return;
    deleteBtn.disabled = true;
    deleteMsg.textContent = '';
    try {
      await api.deleteAsset(asset.id);
      pollToken += 1;
      bumpData();
      toast('캡처를 삭제했습니다.');
      ctx.back('#/captures');
    } catch (err) {
      deleteMsg.textContent = err.message;
      deleteBtn.disabled = false;
    }
  });

  renderAnalysis();
  renderFacts();
  renderCollections();
  root.append(
    h(
      'div',
      { class: 'detail-grid' },
      h('div', { class: 'detail-media' }, photoBtn, photoMsg),
      h(
        'div',
        { class: 'detail-side' },
        anaPanel,
        h('section', { class: 'card collect-row', 'aria-label': '내 모음' }, collectBtn, collections),
        metaDetails,
        h(
          'section',
          { class: 'card detail-panel' },
          h('h2', { class: 'section-title' }, '파일'),
          info,
          h('div', { class: 'detail-actions' }, h('a', { class: 'btn', href: downloadUrl(asset), download: true }, icon('download', { size: 20 }), '원본 받기'), deleteBtn),
          deleteMsg,
        ),
      ),
    ),
  );
  pager.load();
  startPoll();
}

/** 상세 화면을 그린다. 사진을 불러왔으면 true. */
export async function renderAsset(container, id, ctx) {
  const status = h('p', { class: 'list-status', role: 'status' }, '불러오는 중…');
  const title = h('h1', { class: 'view-title detail-title' }, '캡처');
  const root = h(
    'article',
    { class: 'view detail' },
    h(
      'header',
      { class: 'view-head is-sub' },
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': '뒤로', onclick: () => ctx.back('#/captures') }, icon('back')),
      title,
      h('div', { class: 'head-actions' }, reportButton()),
    ),
    status,
  );
  container.replaceChildren(root);

  let asset;
  try {
    asset = await api.getAsset(id);
  } catch (err) {
    if (err.status === 404) {
      status.textContent = '사진을 찾을 수 없습니다. 삭제되었을 수 있습니다.';
    } else {
      status.textContent = err.message;
      root.append(h('button', { type: 'button', class: 'btn', onclick: () => ctx.reload() }, '다시 시도'));
    }
    return false;
  }
  status.remove();
  build(root, asset, ctx, title);
  return true;
}
