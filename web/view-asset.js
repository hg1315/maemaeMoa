// 캡처 상세: 캡처를 크게(누르면 확대), 아래 판에 인식된 날짜·종목·유형 칩, 모음에 추가, 확인,
// 내 모음, 연결된 거래, 자동 인식(다시 인식·날짜 후보), 정보 고치기, 파일·다운로드·삭제.

import { h } from './dom.js';
import { api } from './api.js';
import { bumpData } from './state.js';
import { confirmDialog, metaForm, openModal, toast } from './components.js';
import { KIND_LABEL, SIDE_LABEL, assetName, downloadUrl, formatBytes, originalUrl } from './format.js';
import { formatDateTime, formatDateWeekday, isValidYmd } from './dates.js';
import { FAILED_MESSAGE, analysisOf, autoFields, autoMark, dateCandidates, isAnalyzing, pollAsset, skippedRows } from './analysis.js';
import { openTradeDialog, tradePager } from './trades.js';
import { groupDigits } from './format.js';
import { openCollectionPicker } from './collections.js';
import { collectionHash } from './view-captures.js';
import { icon } from './icons.js';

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

/** 사진 상세의 '이 캡처의 거래' 카드. */
function tradesCard(getAsset) {
  const count = h('p', { class: 'hint', role: 'status' });
  const waitNote = h('p', { class: 'hint', hidden: true }, '인식이 끝나면 읽은 거래가 여기에 나타납니다.');
  const msg = h('p', { class: 'form-msg', role: 'status' });
  const addBtn = h('button', { type: 'button', class: 'btn btn-small' }, '거래 추가');
  const confirmAllBtn = h('button', { type: 'button', class: 'btn btn-small btn-primary', hidden: true }, '모두 확인');

  const say = (text, isError = false) => {
    msg.textContent = text;
    msg.classList.toggle('is-error', Boolean(text) && isError);
  };

  const pager = tradePager({
    query: { asset_id: getAsset().id },
    pageSize: 100,
    rowOpts: { confirmable: true },
    onFirst: (total, items) => {
      const pending = items.filter((t) => t.status === 'needs_review').length;
      count.textContent =
        typeof total === 'number' && total > 0
          ? `거래 ${groupDigits(total)}건${pending ? ` · 확인 전 ${groupDigits(pending)}건` : ''}`
          : '';
      confirmAllBtn.hidden = pending === 0;
    },
    onChange: () => say(''),
    renderEmpty: () =>
      h('p', { class: 'hint' }, '이 캡처에 연결된 거래가 없습니다. 체결 내역 캡처라면 ‘거래 추가’로 적을 수 있습니다.'),
  });

  function openAdd() {
    const asset = getAsset();
    say('');
    openTradeDialog({ assetId: asset.id, defaults: tradeDefaults(asset), onSaved: () => pager.refresh() });
  }
  addBtn.addEventListener('click', openAdd);

  // 자동 인식이 단가·수량·금액이 맞지 않아 만들지 않은 행이 있으면 직접 입력을 권한다.
  const skipBox = h('div', { class: 'notice notice-row skipped-rows', hidden: true });
  function renderSkipped() {
    const n = skippedRows(getAsset());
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
  renderSkipped();

  confirmAllBtn.addEventListener('click', async () => {
    confirmAllBtn.disabled = true;
    say('');
    try {
      const res = await api.confirmTrades({ asset_id: getAsset().id });
      bumpData();
      const n = typeof res.updated === 'number' ? res.updated : null;
      say(n === null ? '모두 확인했습니다.' : `거래 ${groupDigits(n)}건을 확인했습니다.`);
    } catch (err) {
      say(err.message, true);
    } finally {
      confirmAllBtn.disabled = false;
    }
    pager.refresh();
  });

  const el = h(
    'section',
    { class: 'card trades-card', 'aria-label': '이 캡처의 거래' },
    h(
      'div',
      { class: 'block-head' },
      h('h2', { class: 'section-title' }, '이 캡처의 거래'),
      h('div', { class: 'block-actions' }, confirmAllBtn, addBtn),
    ),
    count,
    waitNote,
    skipBox,
    pager.el,
    msg,
  );
  return {
    el,
    load: () => pager.load(),
    refresh: () => {
      renderSkipped();
      return pager.refresh();
    },
    total: () => pager.items().length,
    setAnalyzing: (busy) => {
      waitNote.hidden = !busy;
    },
  };
}

const ZOOM_CLASSES = ['z1', 'z2', 'z3', 'z4', 'z5'];
const ZOOM_LABELS = ['화면 맞춤', '1.5배', '2배', '3배', '4배'];

const FIELD_LABEL = {
  dates: '기록 날짜',
  instruments: '종목',
  kind: '자료 유형',
  side: '매수/매도',
  text: '검색용 본문',
};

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

  // ----- 원본 -----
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
  );

  // ----- 확인 처리 -----
  const statusBadge = h('span', { class: 'badge' });
  const confirmBtn = h('button', { type: 'button', class: 'btn' });
  const collectBtn = h('button', { type: 'button', class: 'btn' }, icon('folderPlus', { size: 20 }), '모음에 추가');
  const actionMsg = h('p', { class: 'form-msg', role: 'status' });

  function renderStatus() {
    const confirmed = asset.status === 'confirmed';
    statusBadge.textContent = confirmed ? '확인됨' : '확인 필요';
    statusBadge.className = confirmed ? 'badge badge-ok' : 'badge badge-warn';
    confirmBtn.textContent = confirmed ? '확인 취소' : '확인 완료';
    // 강조 단추는 하나: 확인 전이면 '확인', 확인했으면 '모음에 추가'.
    confirmBtn.className = confirmed ? 'btn' : 'btn btn-primary';
    collectBtn.className = confirmed ? 'btn btn-primary' : 'btn';
    // 인식 중에 확인하면 아직 채워지지 않은 값을 확인하는 셈이므로 끝날 때까지 막는다.
    confirmBtn.disabled = !confirmed && isAnalyzing(asset);
  }

  // ----- 인식된 값(칩) -----
  const facts = h('div', { class: 'detail-facts', 'aria-label': '기록 날짜·종목·유형' });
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

  // ----- 내 모음(사진 태그) -----
  const collections = h('div', { class: 'collection-chips' });
  function renderCollections() {
    const tags = Array.isArray(asset.tags) ? asset.tags.filter((t) => typeof t === 'string') : [];
    collections.replaceChildren(
      ...(tags.length
        ? tags.map((name) => h('a', { class: 'collection-chip', href: collectionHash(`tag:${name}`) }, icon('tag', { size: 16 }), name))
        : [h('p', { class: 'hint' }, '아직 넣은 모음이 없습니다. ‘모음에 추가’로 이 캡처를 묶어 두세요.')]),
    );
  }
  async function openCollect() {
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
  }
  collectBtn.addEventListener('click', openCollect);

  // ----- 정보 수정 -----
  const form = metaForm(asset, {
    onSaved: (updated) => {
      asset = updated;
      title.textContent = assetName(asset);
      renderStatus();
      renderAnalysis();
      renderFacts();
      renderCollections();
    },
  });

  // ----- 거래 -----
  const trades = tradesCard(() => asset);

  /** 서버의 새 값을 화면 전체에 반영한다(폼은 저장하지 않은 편집을 지킨다). */
  function setAsset(updated) {
    const wasAnalyzing = isAnalyzing(asset);
    asset = updated;
    form.refresh(updated);
    title.textContent = assetName(asset);
    renderStatus();
    renderAnalysis();
    renderFacts();
    renderCollections();
    // 인식이 끝나면 자동 인식이 만든 거래가 생겼을 수 있다.
    if (wasAnalyzing && !isAnalyzing(asset)) trades.refresh();
  }

  confirmBtn.addEventListener('click', async () => {
    const next = asset.status === 'confirmed' ? 'needs_review' : 'confirmed';
    confirmBtn.disabled = true;
    actionMsg.textContent = '';
    actionMsg.classList.remove('is-error');
    try {
      setAsset(await api.patchAsset(asset.id, { status: next }));
      bumpData();
      actionMsg.textContent = asset.status === 'confirmed' ? '확인했습니다.' : '확인 필요로 되돌렸습니다.';
    } catch (err) {
      actionMsg.textContent = err.message;
      actionMsg.classList.add('is-error');
    } finally {
      renderStatus();
    }
  });

  // ----- 자동 인식 -----
  const anaState = h('p', { class: 'ana-state', role: 'status' });
  const anaDetail = h('p', { class: 'hint' });
  const candBox = h('div', { class: 'candidates' });
  const reBtn = h('button', { type: 'button', class: 'btn' }, '다시 인식');
  const anaMsg = h('p', { class: 'form-msg', role: 'status' });
  const anaCard = h(
    'section',
    { class: 'card analysis', 'aria-label': '자동 인식' },
    h('h2', { class: 'section-title' }, '자동 인식'),
    anaState,
    anaDetail,
    candBox,
    h('div', { class: 'detail-actions' }, reBtn),
    anaMsg,
  );
  let anaBusy = false;
  let pollToken = 0;

  function say(message, isError = false) {
    anaMsg.textContent = message;
    anaMsg.classList.toggle('is-error', Boolean(message) && isError);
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
            { type: 'button', class: 'btn candidate', disabled: anaBusy, onclick: () => addCandidate(c.date) },
            shown ? `${shown} → ${c.date} 추가` : `${c.date} 추가`,
          );
        }),
      ),
    );
  }

  function renderAnalysis() {
    const a = analysisOf(asset);
    anaCard.hidden = !a;
    if (!a) return;
    const analyzing = a.state === 'pending' || a.state === 'running';
    anaState.classList.toggle('is-error', a.state === 'failed');
    anaState.classList.toggle('is-busy', analyzing);
    if (analyzing) {
      anaState.textContent = '인식 중…';
      anaDetail.textContent = '끝나면 이 화면에 자동으로 채워집니다.';
    } else if (a.state === 'failed') {
      anaState.textContent = FAILED_MESSAGE;
      anaDetail.textContent = a.error;
    } else if (a.state === 'skipped') {
      anaState.textContent = '자동 인식을 쓰지 않았습니다.';
      anaDetail.textContent = '인식 기능이 꺼져 있거나 설치되어 있지 않습니다.';
    } else {
      const auto = [...autoFields(asset)].map((key) => FIELD_LABEL[key]).filter(Boolean);
      if (asset.status === 'confirmed') anaState.textContent = '인식을 마쳤습니다. 확인한 사진입니다.';
      else if (auto.length) anaState.textContent = `자동으로 채운 항목: ${auto.join(', ')}. 맞으면 ‘확인 완료’를 누르세요.`;
      else anaState.textContent = '인식을 마쳤지만 자동으로 채운 항목이 없습니다.';
      anaDetail.textContent = [formatDateTime(a.analyzedAt), a.engine].filter(Boolean).join(' · ');
    }
    reBtn.disabled = anaBusy || analyzing;
    trades.setAnalyzing(analyzing);
    renderCandidates();
  }

  async function addCandidate(date) {
    if (anaBusy) return;
    const dates = Array.isArray(asset.dates) ? asset.dates : [];
    const next = [...new Set([...dates, date])].sort();
    if (next.length > 50) {
      say('날짜는 50개까지 넣을 수 있습니다.', true);
      return;
    }
    anaBusy = true;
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
      anaBusy = false;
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
    if (anaBusy) return;
    anaBusy = true;
    say('');
    renderAnalysis();
    try {
      setAsset(await api.analyze(asset.id));
      say(isAnalyzing(asset) ? '다시 인식을 요청했습니다.' : '');
      bumpData();
    } catch (err) {
      say(err.message, true);
    } finally {
      anaBusy = false;
      renderAnalysis();
    }
    startPoll();
  });

  // ----- 파일 정보 -----
  const size = formatBytes(asset.size);
  const dimensions = asset.width > 0 && asset.height > 0 ? `${asset.width} × ${asset.height}` : '';
  const info = h(
    'dl',
    { class: 'info' },
    infoRow('파일명', asset.filename),
    infoRow('올린 시각', formatDateTime(asset.uploaded_at)),
    infoRow('크기', size),
    infoRow('해상도', dimensions),
  );

  // ----- 삭제 -----
  const deleteMsg = h('p', { class: 'form-msg is-error', role: 'alert' });
  const deleteBtn = h('button', { type: 'button', class: 'btn btn-danger' }, icon('trash', { size: 20 }), '캡처 삭제');
  deleteBtn.addEventListener('click', async () => {
    const linked = trades.total();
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

  renderStatus();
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
        h(
          'section',
          { class: 'card detail-panel', 'aria-label': '이 캡처' },
          h('div', { class: 'card-head' }, statusBadge, h('span', { class: 'hint' }, formatDateTime(asset.uploaded_at) ? `올린 시각 ${formatDateTime(asset.uploaded_at)}` : '')),
          facts,
          h('div', { class: 'panel-actions' }, collectBtn, confirmBtn),
          actionMsg,
        ),
        h(
          'section',
          { class: 'card detail-panel', 'aria-label': '내 모음' },
          h('div', { class: 'card-head' }, h('h2', { class: 'section-title' }, '내 모음')),
          collections,
        ),
        trades.el,
        anaCard,
        h('details', { class: 'filters meta-details' }, h('summary', { class: 'filters-summary' }, '정보 고치기'), form.el),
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
  trades.load();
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
