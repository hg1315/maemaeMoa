// 확인 화면(#/review): 캡처 한 장과 거기서 읽은 거래를 위아래로 보여 주고, '모두 맞아요' → 다음 캡처.
// - #/review?ids=a,b,c: 올리기 요약에서 들어온 캡처들. #/review: 확인 전 거래가 있는 캡처(홈의 '확인하기').
// - 현재 위치는 주소의 i에 남긴다(새로 고쳐도 그 캡처에서 이어서).
// - '모두 맞아요'는 화면을 먼저 다음 캡처로 넘기고 서버에 확인을 보낸다. 실패하면 그 캡처로 되돌아가 알린다.
// - 마지막까지 가면 서버 응답이 다 온 뒤 홈으로 돌아가 바뀐 합계를 보여 준다.
// - 거래 한 건을 누르면 거래 수정 시트(한 건 고치기).

import { h } from './dom.js';
import { api } from './api.js';
import { bumpData } from './state.js';
import { toast, vibrate } from './components.js';
import { NONE, TRADE_SIDE_LABEL, assetName, formatShares, formatWon, groupDigits, isNum, originalUrl } from './format.js';
import { formatDateWeekday } from './dates.js';
import { factChips, isAnalyzing, needsReview, resultLine, skippedRows } from './analysis.js';
import { hasConflict, openTradeDialog, pnlNode, tradePager } from './trades.js';
import { openViewer } from './view-asset.js';
import { icon } from './icons.js';
import { instrumentActionLabel, openInstrumentSheet } from './asset-instruments.js';
import { infoButton, openInfoSheet } from './asset-info.js';
import { openAssetTrade, photoTradeDefaults } from './asset-trades.js';

const MAX_IDS = 60; // 주소에 담는 캡처 수(한 번에 확인하는 묶음)
const ID_RE = /^[A-Za-z0-9-]{1,64}$/;

export function reviewHash(ids = null, index = 0) {
  const q = new URLSearchParams();
  if (Array.isArray(ids) && ids.length) q.set('ids', ids.slice(0, MAX_IDS).join(','));
  if (index > 0) q.set('i', String(index));
  const qs = q.toString();
  return qs ? `#/review?${qs}` : '#/review';
}

function parseIds(value) {
  const seen = new Set();
  for (const id of String(value || '').split(',')) if (ID_RE.test(id)) seen.add(id);
  return [...seen].slice(0, MAX_IDS);
}

/** 확인 전 거래가 있는 캡처(거래 날짜 최신순). */
async function pendingIds() {
  const res = await api.listTrades({ status: 'needs_review', limit: 500 });
  const seen = new Set();
  for (const t of Array.isArray(res.items) ? res.items : []) {
    if (t && typeof t.asset_id === 'string' && ID_RE.test(t.asset_id)) seen.add(t.asset_id);
  }
  return [...seen].slice(0, MAX_IDS);
}

// ---------- 값이 다른 같은 날 거래(conflict_with) ----------

const COMPARE_ROWS = [
  ['수량', (t) => (isNum(t.quantity) ? formatShares(t.quantity) : NONE), 'quantity'],
  ['단가', (t) => formatWon(t.price), 'price'],
  ['금액', (t) => formatWon(t.amount), 'amount'],
  ['실현손익', (t) => pnlNode(t.realized_pnl, '', t.return_rate), 'realized_pnl'],
];

/** 기존 거래(conflict_with)를 찾는다. 단건 조회 API가 없으므로 같은 날·종목 목록에서 찾는다. */
async function findTrade(trade) {
  const res = await api.listTrades({ date: trade.date, instrument: trade.instrument || undefined, limit: 200 });
  return (Array.isArray(res.items) ? res.items : []).find((t) => t && String(t.id) === String(trade.conflict_with)) || null;
}

/**
 * 기존 거래와 이 캡처의 거래를 나란히 보이고 고르게 한다: 기존 값 남기기 / 새 값 남기기(하나로 합치기) / 둘 다 맞아요.
 * onDone(message): 고른 뒤(서버 응답을 받은 뒤) 부른다.
 */
function conflictCard(trade, onDone) {
  const msg = h('p', { class: 'form-msg', role: 'status' });
  const table = h('div', { class: 'cmp', role: 'table', 'aria-label': '두 거래 비교' }, h('p', { class: 'hint' }, '기존 거래를 찾는 중…'));
  const keepOld = h('button', { type: 'button', class: 'btn', disabled: true }, '기존 값 남기기');
  const keepNew = h('button', { type: 'button', class: 'btn', disabled: true }, '새 값 남기기');
  const both = h('button', { type: 'button', class: 'btn', disabled: true }, '둘 다 맞아요');
  const card = h(
    'section',
    { class: 'conflict-card', 'aria-label': '값이 다른 같은 날 거래' },
    h('p', { class: 'conflict-title' }, icon('report', { size: 18 }), '같은 날 같은 종목에 값이 다른 거래가 있습니다'),
    h('p', { class: 'hint' }, `${formatDateWeekday(trade.date)} · ${trade.instrument || '종목 없음'} · ${TRADE_SIDE_LABEL[trade.side] || NONE}. 같은 거래면 하나로 합치고(남길 값을 고르세요), 다른 거래면 '둘 다 맞아요'.`),
    table,
    h('div', { class: 'conflict-actions' }, keepOld, keepNew, both),
    msg,
  );
  let existing = null;
  findTrade(trade)
    .then((found) => {
      existing = found;
      if (!found) {
        table.replaceChildren(h('p', { class: 'hint' }, '기존 거래를 찾지 못했습니다. 지워졌을 수 있습니다. ‘둘 다 맞아요’로 이 거래만 남길 수 있습니다.'));
        both.disabled = false;
        return;
      }
      const head = h('div', { class: 'cmp-row cmp-head', role: 'row' }, h('span', { role: 'columnheader' }, ''), h('span', { role: 'columnheader' }, '기존'), h('span', { role: 'columnheader' }, '이 캡처'));
      const rows = COMPARE_ROWS.map(([label, show, key]) => {
        const diff = String(found[key] ?? '') !== String(trade[key] ?? '');
        return h(
          'div',
          { class: `cmp-row${diff ? ' is-diff' : ''}`, role: 'row' },
          h('span', { role: 'rowheader' }, label, diff ? h('span', { class: 'cmp-diff' }, '다름') : null),
          h('span', { role: 'cell', class: 'num' }, show(found)),
          h('span', { role: 'cell', class: 'num' }, show(trade)),
        );
      });
      table.replaceChildren(head, ...rows);
      keepOld.disabled = false;
      keepNew.disabled = false;
      both.disabled = false;
    })
    .catch((err) => {
      table.replaceChildren(h('p', { class: 'hint' }, `기존 거래를 불러오지 못했습니다. ${err.message}`));
      both.disabled = false;
    });

  async function act(btn, fn, done) {
    for (const b of [keepOld, keepNew, both]) b.disabled = true;
    msg.textContent = '';
    const label = btn.textContent;
    btn.textContent = '처리하는 중…';
    try {
      await fn();
      bumpData();
      onDone(done);
    } catch (err) {
      btn.textContent = label;
      for (const b of [keepOld, keepNew, both]) b.disabled = (b !== both && !existing);
      msg.textContent = err.status === 404 ? '서버가 아직 이 기능을 지원하지 않습니다.' : err.message;
      msg.classList.add('is-error');
    }
  }
  // 기존 값 남기기: 이 캡처의 거래를 기존 거래에 합친다(근거만 옮겨 가고 이 거래는 지워진다).
  keepOld.addEventListener('click', () => act(keepOld, () => api.mergeTrade(trade.id, existing.id), '기존 값으로 하나로 합쳤습니다.'));
  // 새 값 남기기: 기존 거래를 이 거래에 합친다.
  keepNew.addEventListener('click', () => act(keepNew, () => api.mergeTrade(existing.id, trade.id), '이 캡처의 값으로 하나로 합쳤습니다.'));
  both.addEventListener('click', () => act(both, () => api.keepBothTrades(trade.id), '둘 다 맞는 거래로 두었습니다.'));
  return card;
}

export async function renderReview(container, route, ctx) {
  const countEl = h('span', { class: 'review-count' });
  const bar = h('progress', { class: 'review-progress', max: 1, value: 0, 'aria-label': '확인 진행' });
  const body = h('div', { class: 'review-body' }, h('p', { class: 'list-status', role: 'status' }, '불러오는 중…'));
  const prevBtn = h('button', { type: 'button', class: 'btn review-prev', 'aria-label': '이전 캡처' }, icon('back', { size: 22 }));
  const okBtn = h('button', { type: 'button', class: 'btn btn-primary review-ok' }, icon('check', { size: 22 }), h('span', null, '모두 맞아요'));
  const nextBtn = h('button', { type: 'button', class: 'btn review-next' }, h('span', null, '다음'), icon('chevron', { size: 22 }));
  const okLabel = okBtn.querySelector('span');
  const nextLabel = nextBtn.querySelector('span');
  const actions = h('div', { class: 'review-bar', role: 'group', 'aria-label': '확인' }, prevBtn, okBtn, nextBtn);
  const root = h(
    'section',
    { class: 'view review' },
    h(
      'header',
      { class: 'view-head is-sub' },
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': '뒤로', onclick: () => ctx.back('#/home') }, icon('back')),
      h('h1', { class: 'view-title' }, '거래 확인'),
      h('div', { class: 'head-actions' }, countEl),
    ),
    bar,
    body,
    actions,
  );
  container.replaceChildren(root);

  let ids;
  try {
    ids = route.params.get('ids') ? parseIds(route.params.get('ids')) : await pendingIds();
  } catch (err) {
    body.replaceChildren(
      h('p', { class: 'list-status', role: 'alert' }, `확인할 캡처를 불러오지 못했습니다. ${err.message}`),
      h('button', { type: 'button', class: 'btn', onclick: () => ctx.reload() }, '다시 시도'),
    );
    actions.hidden = true;
    return;
  }
  if (!root.isConnected) return;
  if (!ids.length) {
    actions.hidden = true;
    bar.hidden = true;
    body.replaceChildren(
      h(
        'div',
        { class: 'empty' },
        h('span', { class: 'empty-icon' }, icon('checkCircle')),
        h('p', { class: 'empty-title' }, '확인할 캡처가 없습니다'),
        h('p', null, '자동으로 읽은 거래를 모두 확인했습니다.'),
        h('div', { class: 'empty-actions' }, h('a', { class: 'btn btn-primary', href: '#/home' }, '홈으로')),
      ),
    );
    return;
  }

  // 확인 전 거래에서 모은 목록은 확인할수록 바뀌므로 주소에 고정해 둔다.
  const startAt = Math.min(ids.length - 1, Math.max(0, Number.parseInt(route.params.get('i') || '0', 10) || 0));
  ctx.replaceRoute(reviewHash(ids, startAt));

  const cache = new Map(); // id → {asset, trades} 또는 Promise
  const done = new Set(); // 이 화면에서 '모두 맞아요'를 누른 캡처
  const jobs = []; // 서버로 보낸 확인
  let confirmedCaptures = 0;
  let confirmedTrades = 0;
  let index = startAt;
  let current = null; // {id, asset, trades, pager}
  let leaving = false;

  function load(id) {
    if (!cache.has(id)) {
      const p = Promise.all([api.getAsset(id), api.listTrades({ asset_id: id, limit: 100 })]).then(
        ([asset, res]) => {
          const entry = { asset, trades: Array.isArray(res.items) ? res.items : [] };
          cache.set(id, entry);
          return entry;
        },
        (err) => {
          cache.delete(id);
          throw err;
        },
      );
      cache.set(id, p);
    }
    return Promise.resolve(cache.get(id));
  }

  /** 다음 캡처를 미리 읽고 원본도 받아 둔다(넘길 때 바로 보이게). */
  function prefetch(i) {
    const id = ids[i];
    if (!id) return;
    load(id)
      .then((entry) => {
        const img = new Image();
        img.decoding = 'async';
        img.src = originalUrl(entry.asset);
      })
      .catch(() => {});
  }

  function syncBar() {
    countEl.textContent = `${index + 1} / ${ids.length}`;
    bar.max = ids.length;
    bar.value = index + 1;
    const last = index === ids.length - 1;
    prevBtn.disabled = index === 0;
    nextLabel.textContent = last ? '끝내기' : '다음';
    const entry = current && current.entry;
    const analyzing = entry ? isAnalyzing(entry.asset) : true;
    const pendingHere = entry ? needsReview(entry.asset, entry.trades) && !done.has(current.id) : false;
    const conflicts = entry && Array.isArray(entry.trades) ? entry.trades.filter(hasConflict).length : 0;
    // 이미 확인한 캡처면 주 버튼은 '다음'이 된다.
    okBtn.hidden = Boolean(entry) && !pendingHere;
    // 값이 다른 같은 날 거래는 먼저 골라야 한다(모두 맞아요로 둘 다 확인해 버리지 않게).
    okBtn.disabled = !entry || analyzing || conflicts > 0;
    if (analyzing && entry) okLabel.textContent = '읽는 중…';
    else if (conflicts) okLabel.textContent = '위에서 먼저 고르세요';
    else okLabel.textContent = '모두 맞아요';
    nextBtn.classList.toggle('btn-primary', Boolean(entry) && !pendingHere);
  }

  async function show(i, { focus = false } = {}) {
    index = i;
    const id = ids[i];
    ctx.replaceRoute(reviewHash(ids, i));
    current = { id, entry: null, pager: null };
    syncBar();
    body.replaceChildren(h('div', { class: 'skeleton', 'aria-busy': 'true' }, h('span', { class: 'visually-hidden' }, '불러오는 중'), h('div', { class: 'sk sk-photo' }), h('div', { class: 'sk sk-card' })));
    let entry;
    try {
      entry = await load(id);
    } catch (err) {
      if (index !== i || !root.isConnected) return;
      body.replaceChildren(
        h('p', { class: 'list-status', role: 'alert' }, err.status === 404 ? '이 캡처는 지워졌습니다. 다음으로 넘어가세요.' : `캡처를 불러오지 못했습니다. ${err.message}`),
      );
      current.entry = { asset: { id, status: 'confirmed' }, trades: [] }; // 넘길 수만 있게
      syncBar();
      return;
    }
    if (index !== i || !root.isConnected) return;
    current.entry = entry;
    render(entry, focus);
    syncBar();
    prefetch(i + 1);
  }

  function render(entry, focus) {
    let { asset } = entry;
    const photo = h('img', { class: 'detail-img review-img', src: originalUrl(asset), alt: `${assetName(asset)} 원본`, decoding: 'async' });
    if (asset.width > 0 && asset.height > 0) {
      photo.setAttribute('width', asset.width);
      photo.setAttribute('height', asset.height);
    }
    const photoBtn = h(
      'button',
      { type: 'button', class: 'photo-btn', 'aria-label': '원본 크게 보기', onclick: () => openViewer(asset, { onEditInstruments: editInstruments, onEditInfo: editInfo, getAsset: () => asset }) },
      photo,
      h('span', { class: 'photo-zoom', 'aria-hidden': 'true' }, icon('zoom', { size: 20 })),
    );
    const instrumentBtn = h('button', { type: 'button', class: 'btn photo-instruments', onclick: () => editInstruments() }, instrumentActionLabel(asset));
    const infoBtn = infoButton(() => editInfo());
    const facts = h('div', { class: 'detail-facts' });
    function renderFacts() {
      facts.replaceChildren(...factChips(asset, {
        onInstrument: (instrument) => openAssetTrade({ asset, instrument, onSaved: () => pager.refresh() }),
        onTag: (tag) => openAssetTrade({ asset, tag, onSaved: () => pager.refresh() }),
      }));
    }
    function applySaved(updated) {
      asset = updated;
      entry.asset = updated;
      cache.set(updated.id, entry);
      instrumentBtn.textContent = instrumentActionLabel(updated);
      renderFacts();
      paintState();
      syncBar();
    }
    function editInstruments(selectedName = '') {
      openInstrumentSheet({ asset, selectedName,
        onSaved: applySaved,
        returnFocus: () => instrumentBtn.focus({ preventScroll: true }),
      });
    }
    function editInfo({ returnFocus } = {}) {
      openInfoSheet({ asset,
        onSaved: applySaved,
        returnFocus: returnFocus || (() => infoBtn.focus({ preventScroll: true })),
      });
    }
    const state = h('p', { class: 'ana-state', role: 'status' });
    const count = h('p', { class: 'ana-sub-title' });
    const doneNote = h('p', { class: 'done-note', hidden: true }, icon('checkCircle', { size: 18 }), '확인했습니다');
    const msg = h('p', { class: 'form-msg', role: 'status' });
    const conflictBox = h('div', { class: 'conflict-box' });
    const skipped = skippedRows(asset);
    const addBtn = h('button', { type: 'button', class: 'btn btn-small' }, icon('plus', { size: 18 }), skipped ? '거래 직접 입력' : '거래 추가');
    const pager = tradePager({
      query: { asset_id: asset.id },
      pageSize: 100,
      onFirst: (total, items) => {
        entry.trades = Array.isArray(items) ? items : [];
        paintState();
        paintConflicts();
        syncBar();
      },
      onChange: () => {
        msg.textContent = '';
      },
      renderEmpty: () => h('p', { class: 'hint' }, '이 캡처에서 읽은 거래가 없습니다. 체결 내역이면 ‘거래 추가’로 적을 수 있습니다.'),
    });
    current.pager = pager;
    renderFacts();
    addBtn.addEventListener('click', () => {
      openTradeDialog({ asset, assetId: asset.id, defaults: photoTradeDefaults(asset), onSaved: () => pager.refresh() });
    });

    function paintConflicts() {
      const list = entry.trades.filter(hasConflict);
      conflictBox.replaceChildren(
        ...list.map((t) =>
          conflictCard(t, (message) => {
            toast(message);
            pager.refresh(); // onFirst가 상태·남은 충돌·단추를 다시 그린다
          }),
        ),
      );
    }

    function paintState() {
      const line = resultLine(asset, entry.trades);
      state.textContent = line.text;
      state.classList.toggle('is-error', line.kind === 'error');
      state.classList.toggle('is-busy', line.kind === 'busy');
      const pending = entry.trades.filter((t) => t.status === 'needs_review').length;
      count.textContent = entry.trades.length ? `거래 ${groupDigits(entry.trades.length)}건${pending ? ` · 확인 전 ${groupDigits(pending)}건` : ''} · 누르면 고칩니다` : '거래';
      doneNote.hidden = !(done.has(asset.id) || !needsReview(asset, entry.trades));
    }

    body.replaceChildren(
      photoBtn,
      h('div', { class: 'photo-actions' }, instrumentBtn, infoBtn),
      h(
        'section',
        { class: 'card ana-panel review-panel', 'aria-label': '읽은 결과' },
        h('div', { class: 'ana-head' }, h('div', { class: 'ana-head-text' }, state, h('a', { class: 'hint review-detail-link card-head-link', href: `#/asset/${encodeURIComponent(asset.id)}` }, '캡처 자세히')), doneNote),
        facts,
        conflictBox,
        h(
          'div',
          { class: 'ana-trades' },
          count,
          pager.el,
          skipped ? h('p', { class: 'notice' }, `읽지 못한 거래 행 ${groupDigits(skipped)}개가 있습니다. 캡처를 보고 직접 입력해 주세요.`) : null,
          addBtn,
        ),
        msg,
      ),
    );
    paintState();
    paintConflicts();
    current.msg = msg;
    pager.load();
  }

  /** 끝: 보낸 확인이 다 끝나면 홈으로(바뀐 합계). 되돌린 것이 있으면 머문다. */
  async function finish() {
    if (leaving) return;
    leaving = true;
    okBtn.disabled = true;
    nextBtn.disabled = true;
    prevBtn.disabled = true;
    nextLabel.textContent = '마무리하는 중…';
    const results = await Promise.allSettled(jobs.splice(0));
    if (results.some((r) => r.status === 'rejected' || r.value === false)) {
      leaving = false;
      syncBar();
      nextBtn.disabled = false;
      return; // 실패한 캡처로 이미 되돌아갔다
    }
    bumpData();
    const skippedCount = ids.filter((id) => {
      const e = cache.get(id);
      return e && !(e instanceof Promise) && !done.has(id) && needsReview(e.asset, e.trades);
    }).length;
    let text = confirmedCaptures
      ? `캡처 ${groupDigits(confirmedCaptures)}장${confirmedTrades ? `과 거래 ${groupDigits(confirmedTrades)}건` : ''}을 확인했습니다.`
      : '확인을 마쳤습니다.';
    if (skippedCount) text += ` 넘긴 캡처 ${groupDigits(skippedCount)}장은 나중에 확인하세요.`;
    ctx.go('#/home');
    toast(text);
  }

  function goNext() {
    if (leaving) return;
    if (index >= ids.length - 1) finish();
    else show(index + 1);
  }

  function confirmCurrent() {
    const cur = current;
    if (!cur || !cur.entry || leaving) return;
    const { id } = cur;
    const { asset, trades } = cur.entry;
    if (done.has(id) || isAnalyzing(asset) || trades.some(hasConflict)) return;
    const pendingTrades = trades.filter((t) => t.status === 'needs_review').length;
    // 화면을 먼저 바꾼다: 확인 표시 → 다음 캡처. 서버 응답은 뒤에서 기다린다.
    done.add(id);
    vibrate(15);
    const at = ids.indexOf(id);
    const job = (async () => {
      let n = 0;
      if (pendingTrades > 0) {
        const res = await api.confirmTrades({ asset_id: id });
        n = typeof res.updated === 'number' ? res.updated : pendingTrades;
      }
      let updated = asset;
      if (asset.status !== 'confirmed') updated = await api.patchAsset(id, { status: 'confirmed' });
      confirmedCaptures += 1;
      confirmedTrades += n;
      // 다시 돌아와 볼 때 맞는 상태를 보이게 캐시를 고친다.
      cache.set(id, { asset: updated, trades: trades.map((t) => ({ ...t, status: 'confirmed' })) });
      return true;
    })().catch((err) => {
      vibrate([15, 60, 15]);
      // 되돌린다: 그 캡처를 다시 확인 전으로 보고, 그 캡처로 돌아가 알린다.
      done.delete(id);
      cache.delete(id);
      bumpData();
      if (!root.isConnected) {
        toast(`‘${assetName(asset)}’을(를) 확인하지 못했습니다. ${err.message}`);
        return false;
      }
      show(at).then(() => {
        if (current && current.msg) {
          current.msg.textContent = `확인하지 못했습니다. ${err.message}`;
          current.msg.classList.add('is-error');
        }
      });
      toast(`확인하지 못해 되돌렸습니다. ${err.message}`);
      return false;
    });
    jobs.push(job);
    goNext();
  }

  okBtn.addEventListener('click', confirmCurrent);
  nextBtn.addEventListener('click', goNext);
  prevBtn.addEventListener('click', () => {
    if (index > 0 && !leaving) show(index - 1);
  });

  // 키보드: ←·→로 앞뒤(입력 칸·창이 열려 있으면 그대로 둔다).
  const onKey = (event) => {
    if (!root.isConnected) {
      document.removeEventListener('keydown', onKey);
      return;
    }
    if (document.querySelector('dialog[open]')) return;
    const t = event.target;
    if (t && t.matches && t.matches('input, textarea, select')) return;
    if (event.key === 'ArrowRight') goNext();
    else if (event.key === 'ArrowLeft' && index > 0) show(index - 1);
  };
  document.addEventListener('keydown', onKey);

  await show(startAt);
}
