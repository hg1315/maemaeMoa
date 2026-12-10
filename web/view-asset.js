// 캡처 상세. 자동 인식이 이 앱의 주 기능이므로 그림 바로 아래에 자동 인식 판을 둔다(계약 "화면 구조", F7a).
// 1. 캡처 그림(누르면 확대)
// 2. 자동 인식 판: 상태 한 줄과 다시 인식, 읽은 값 칩, 이 캡처의 거래(아래에 읽지 못한 행 안내), 날짜 후보, 모두 맞아요·고치기
// 3. 모음에 추가와 내 모음(한 줄)
// 4. 파일·원본 받기·삭제
// 사진 아래 종목 버튼 옆 '정보 수정'은 정보 수정 시트를 연다(F29). 자동 인식 판의 '고치기'도 같은 시트다.

import { h } from './dom.js';
import { api } from './api.js';
import { bumpData } from './state.js';
import { confirmDialog, openModal, toast, vibrate } from './components.js';
import { assetName, downloadUrl, formatBytes, originalUrl } from './format.js';
import { formatDateTime } from './dates.js';
import { analysisOf, dateCandidates, factChips, isAnalyzing, pollAsset, resultLine, skippedRows } from './analysis.js';
import { openTradeDialog, tradePager } from './trades.js';
import { groupDigits } from './format.js';
import { openCollectionPicker } from './collections.js';
import { collectionHash } from './view-captures.js';
import { icon } from './icons.js';
import { openIssueSheet, reportButton } from './issues.js';
import { instrumentActionLabel, openInstrumentSheet } from './asset-instruments.js';
import { infoButton, openInfoSheet } from './asset-info.js';
import { openAssetTrade, photoTradeDefaults } from './asset-trades.js';

const ZOOM_STEPS = [1.5, 2, 3, 4];

/** 가로·세로가 모두 조작 줄을 뺀 사진 영역 안에 들어오는 contain 크기. */
export function fitViewerSize(width, height, availableWidth, availableHeight) {
  if (![width, height, availableWidth, availableHeight].every((n) => Number.isFinite(n) && n > 0)) return null;
  const ratio = Math.min(availableWidth / width, availableHeight / height);
  return { width: width * ratio, height: height * ratio };
}

/** 원본을 전체 화면으로 크게 본다. 확대하면 창 안에서 밀어서 본다. */
export function openViewer(asset, { onEditInstruments, onEditInfo, getAsset = () => asset } = {}) {
  let zoom = 1;
  let atFit = true;
  let fitScale = 1;
  let fitted = null;
  let observer;
  const img = h('img', { class: 'viewer-img z1', src: originalUrl(asset), alt: `${assetName(asset)} 원본`, draggable: 'false' });
  const stage = h('div', { class: 'viewer-stage' }, img);
  const label = h('span', { class: 'viewer-level', 'aria-live': 'polite' });
  const outBtn = h('button', { type: 'button', class: 'btn btn-icon', 'aria-label': '축소' }, '−');
  const inBtn = h('button', { type: 'button', class: 'btn btn-icon', 'aria-label': '확대' }, '+');
  const closeBtn = h('button', { type: 'button', class: 'btn' }, '닫기');
  const instrumentBtn = h('button', { type: 'button', class: 'btn viewer-instruments' }, instrumentActionLabel(getAsset()));
  const infoBtn = infoButton(() => {
    const returnFocus = () => { if (infoBtn.isConnected) infoBtn.focus({ preventScroll: true }); };
    if (onEditInfo) onEditInfo({ returnFocus });
    else openInfoSheet({ asset: getAsset(), returnFocus, onSaved: (updated) => {
      asset = updated;
      instrumentBtn.textContent = instrumentActionLabel(updated);
    } });
  }, 'btn viewer-instruments viewer-info');
  const dialog = h(
    'dialog',
    { class: 'viewer', 'aria-label': '원본 크게 보기' },
    h('div', { class: 'viewer-bar' }, closeBtn, h('div', { class: 'viewer-zoom' }, outBtn, label, inBtn)),
    h('div', { class: 'viewer-instrument-bar photo-actions' }, instrumentBtn, infoBtn),
    stage,
  );

  function setZoom(next, point) {
    const bounds = stage.getBoundingClientRect();
    const focus = point || { x: bounds.left + stage.clientWidth / 2, y: bounds.top + stage.clientHeight / 2 };
    const before = img.getBoundingClientRect();
    const x = before.width ? (focus.x - before.left) / before.width : 0.5;
    const y = before.height ? (focus.y - before.top) / before.height : 0.5;
    zoom = Math.max(fitScale, Math.min(4, next));
    atFit = zoom === fitScale;
    img.className = atFit ? 'viewer-img z1' : 'viewer-img is-zoomed';
    label.textContent = atFit ? '화면 맞춤' : `${Number(zoom.toFixed(2))}배`;
    outBtn.disabled = atFit;
    inBtn.disabled = zoom === 4;
    if (!fitted) return;
    // 크기는 HTML width·height 속성으로 지정한다. CSP에서 금지한 인라인 style은 쓰지 않는다.
    // 기존 배율(화면 가로 폭 기준)은 유지한다. 세로로 긴 사진의 맞춤은 1배보다 작을 수 있다.
    img.width = Math.max(1, Math.floor(fitted.width * zoom / fitScale));
    img.height = Math.max(1, Math.floor(fitted.height * zoom / fitScale));
    const after = img.getBoundingClientRect();
    stage.scrollLeft += after.left + x * after.width - focus.x;
    stage.scrollTop += after.top + y * after.height - focus.y;
    if (atFit) { stage.scrollLeft = 0; stage.scrollTop = 0; }
  }

  function refit() {
    const wasFit = atFit;
    fitted = fitViewerSize(img.naturalWidth || asset.width, img.naturalHeight || asset.height, stage.clientWidth, stage.clientHeight);
    if (fitted) fitScale = fitted.width / stage.clientWidth;
    setZoom(wasFit ? fitScale : zoom);
  }
  const onResize = () => {
    if (atFit) refit();
    else {
      // 확대 중에는 보던 크기를 유지하되, 나중에 돌아갈 맞춤의 하한은 새 창 크기에 맞춘다.
      fitted = fitViewerSize(img.naturalWidth || asset.width, img.naturalHeight || asset.height, stage.clientWidth, stage.clientHeight);
      if (fitted) fitScale = fitted.width / stage.clientWidth;
    }
  };
  const close = openModal(dialog, { onClose: () => {
    if (observer) observer.disconnect();
    window.removeEventListener('resize', onResize);
  } });
  img.addEventListener('load', refit);
  window.addEventListener('resize', onResize);
  if (typeof ResizeObserver === 'function') {
    observer = new ResizeObserver(onResize);
    observer.observe(stage);
  }
  closeBtn.addEventListener('click', () => close());
  instrumentBtn.addEventListener('focus', () => { instrumentBtn.textContent = instrumentActionLabel(getAsset()); });
  instrumentBtn.addEventListener('click', () => {
    if (onEditInstruments) onEditInstruments('');
    else openInstrumentSheet({ asset: getAsset(), onSaved: (updated) => {
      asset = updated;
      instrumentBtn.textContent = instrumentActionLabel(updated);
    } });
  });
  outBtn.addEventListener('click', () => setZoom([...ZOOM_STEPS].reverse().find((n) => n < zoom - 0.001 && n > fitScale) || fitScale));
  inBtn.addEventListener('click', () => setZoom(ZOOM_STEPS.find((n) => n > zoom + 0.001) || 4));
  let lastTap = null;
  let ignoreDoubleClickUntil = 0;
  stage.addEventListener('dblclick', (event) => {
    event.preventDefault();
    if (performance.now() < ignoreDoubleClickUntil) return;
    setZoom(atFit ? 2 : fitScale, { x: event.clientX, y: event.clientY });
  });
  const pointers = new Map();
  let pinch = null;
  let pinched = false;
  const pair = () => {
    const [a, b] = [...pointers.values()];
    return { distance: Math.hypot(a.x - b.x, a.y - b.y), point: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
  };
  stage.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    if (!pointers.size) pinched = false;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY, at: performance.now(), moved: false });
    stage.setPointerCapture(event.pointerId);
    if (pointers.size === 2) { pinch = { ...pair(), zoom }; pinched = true; lastTap = null; }
  });
  stage.addEventListener('pointermove', (event) => {
    const old = pointers.get(event.pointerId);
    if (!old) return;
    const current = { ...old, x: event.clientX, y: event.clientY };
    current.moved ||= Math.hypot(current.x - old.startX, current.y - old.startY) > 12;
    pointers.set(event.pointerId, current);
    if (pointers.size === 2 && pinch && pinch.distance > 0) {
      const now = pair();
      setZoom(pinch.zoom * now.distance / pinch.distance, now.point);
    } else if (pointers.size === 1 && !atFit) {
      stage.scrollLeft -= current.x - old.x;
      stage.scrollTop -= current.y - old.y;
    }
  });
  const release = (event) => {
    const point = pointers.get(event.pointerId);
    pointers.delete(event.pointerId);
    if (pointers.size < 2) pinch = null;
    if (!point || event.type === 'pointercancel') { lastTap = null; return; }
    if (event.pointerType !== 'touch') return;
    ignoreDoubleClickUntil = performance.now() + 500;
    if (pinched || point.moved || performance.now() - point.at > 350) { lastTap = null; return; }
    const now = { x: event.clientX, y: event.clientY, at: performance.now() };
    if (lastTap && now.at - lastTap.at < 350 && Math.hypot(now.x - lastTap.x, now.y - lastTap.y) < 24) {
      setZoom(atFit ? 2 : fitScale, now);
      lastTap = null;
    } else lastTap = now;
  };
  stage.addEventListener('pointerup', release);
  stage.addEventListener('pointercancel', release);
  refit();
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
    { type: 'button', class: 'photo-btn', 'aria-label': '원본 크게 보기', onclick: () => openViewer(asset, { onEditInstruments: editInstruments, onEditInfo: editInfo, getAsset: () => asset }) },
    photo,
    h('span', { class: 'photo-zoom', 'aria-hidden': 'true' }, icon('zoom', { size: 20 })),
  );

  const instrumentBtn = h('button', { type: 'button', class: 'btn photo-instruments', onclick: () => editInstruments() }, instrumentActionLabel(asset));
  const infoBtn = infoButton(() => editInfo());

  // ----- 2. 자동 인식 판 -----
  const anaState = h('p', { class: 'ana-state', role: 'status' });
  const anaDetail = h('p', { class: 'hint ana-detail' });
  const reBtn = h('button', { type: 'button', class: 'btn btn-small ana-re' }, icon('refresh', { size: 18 }), h('span', null, '다시 인식'));
  const reLabel = reBtn.querySelector('span');
  const facts = h('div', { class: 'detail-facts', 'aria-label': '기록 날짜·종목·태그·유형' });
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
    facts.replaceChildren(...factChips(asset, {
      onInstrument: (instrument) => openAssetTrade({ asset, instrument, onSaved: () => pager.refresh() }),
      onTag: (tag) => openAssetTrade({ asset, tag, onSaved: () => pager.refresh() }),
    }));
    instrumentBtn.textContent = instrumentActionLabel(asset);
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
    openTradeDialog({ asset, assetId: asset.id, defaults: photoTradeDefaults(asset), onSaved: () => pager.refresh() });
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

  function renderAnalysis() {
    const a = analysisOf(asset);
    const analyzing = isAnalyzing(asset);
    const { text, kind } = resultLine(asset, tradeItems);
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
    const before = { asset, trades: tradeItems };
    busy = true;
    // 화면을 먼저 바꾼다: '모두 확인했습니다'를 바로 보이고 서버에 보낸다. 실패하면 되돌린다.
    asset = { ...asset, status: 'confirmed' };
    tradeItems = (tradeItems || []).map((t) => ({ ...t, status: 'confirmed' }));
    say(pending > 0 ? `캡처와 거래 ${groupDigits(pending)}건을 확인했습니다.` : '캡처를 확인했습니다.');
    renderFoot();
    vibrate(15);
    let confirmedTrades = 0;
    try {
      if (pending > 0) {
        const res = await api.confirmTrades({ asset_id: before.asset.id });
        confirmedTrades = typeof res.updated === 'number' ? res.updated : pending;
      }
      if (before.asset.status !== 'confirmed') setAsset(await api.patchAsset(before.asset.id, { status: 'confirmed' }));
      bumpData();
      say(confirmedTrades > 0 ? `캡처와 거래 ${groupDigits(confirmedTrades)}건을 확인했습니다.` : '캡처를 확인했습니다.');
    } catch (err) {
      asset = before.asset;
      tradeItems = before.trades;
      say(`확인하지 못해 되돌렸습니다. ${err.message}`, true);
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
      // 화면 먼저: 고른 모음을 바로 칩으로 보이고, 서버 응답 뒤에 서버 값으로 다시 그린다(실패면 되돌아간다).
      onApply: ({ tags }) => {
        asset = { ...asset, tags };
        renderCollections();
      },
      onDone: async () => {
        try {
          setAsset(await api.getAsset(asset.id));
        } catch {
          // 다음에 열 때 다시 읽는다.
        }
      },
    });
  });

  // ----- 정보 수정·종목 시트(F29: 둘 중 하나만 열린다) -----
  function editInstruments(selectedName = '') {
    if (busy) {
      toast('사진 정보를 저장하는 중입니다. 저장이 끝난 뒤 종목을 수정해 주세요.');
      return;
    }
    openInstrumentSheet({ asset, selectedName,
      onSaved: (updated) => {
        // 인식 폴링의 이전 응답이 저장된 종목을 뒤늦게 덮지 않게 새 폴링을 시작한다.
        pollToken += 1;
        setAsset(updated);
        startPoll();
      },
      returnFocus: () => instrumentBtn.focus({ preventScroll: true }),
    });
  }
  let infoSheet = null;
  function editInfo({ returnFocus } = {}) {
    if (busy) {
      toast('사진 정보를 저장하는 중입니다. 저장이 끝난 뒤 정보를 수정해 주세요.');
      return;
    }
    infoSheet = openInfoSheet({ asset,
      onSaved: (updated) => {
        pollToken += 1;
        setAsset(updated);
        startPoll();
      },
      returnFocus: returnFocus || (() => infoBtn.focus({ preventScroll: true })),
    });
  }
  editBtn.addEventListener('click', () => editInfo());

  /** 서버의 새 값을 화면 전체에 반영한다. */
  function setAsset(updated) {
    const wasAnalyzing = isAnalyzing(asset);
    asset = updated;
    if (infoSheet) infoSheet.refresh(updated);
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
      h('div', { class: 'detail-media' }, photoBtn, h('div', { class: 'photo-actions' }, instrumentBtn, infoBtn), photoMsg),
      h(
        'div',
        { class: 'detail-side' },
        anaPanel,
        h('section', { class: 'card collect-row', 'aria-label': '내 모음' }, collectBtn, collections),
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
