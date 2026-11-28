// 사진의 종목·태그에서 거래를 고르거나 직접 입력한다. 조회 실패는 '거래 없음'이 아니다.
import { h, uid } from './dom.js';
import { api } from './api.js';
import { openModal, focusSheetStart } from './components.js';
import { foldName } from './format.js';
import { isValidYmd } from './dates.js';
import { openTradeDialog, tradeRow } from './trades.js';

/** 사진의 날짜만 기본값으로 쓴다. 날짜가 없으면 사용자가 직접 고른다. */
export function photoTradeDefaults(asset, { instrument, tag } = {}) {
  const dates = (Array.isArray(asset.dates) ? asset.dates : []).filter(isValidYmd).sort();
  const names = Array.isArray(asset.instruments) ? asset.instruments : [];
  const defaults = { date: dates.length ? dates[dates.length - 1] : '' };
  if (instrument) defaults.instrument = instrument;
  else if (names.length === 1) defaults.instrument = names[0];
  if (asset.side === 'buy' || asset.side === 'sell') defaults.side = asset.side;
  if (tag) defaults.tags = [tag];
  return defaults;
}

export function openAssetTrade({ asset, instrument, tag, onSaved, onDeleted } = {}) {
  const defaults = photoTradeDefaults(asset, { instrument, tag });
  const showTrade = (trade = null) => openTradeDialog({
    asset, assetId: asset.id, trade, defaults, onSaved, onDeleted: onDeleted || onSaved,
  });
  // 태그는 새 입력의 기본 태그다. 같은 종목의 기존 거래를 덮어쓰지 않는다.
  if (!instrument) return showTrade();

  const titleId = uid('photo-trades');
  const title = h('h2', { class: 'dialog-title', id: titleId, tabindex: '-1' }, `${instrument} 거래`);
  const status = h('p', { class: 'list-status', role: 'status' }, '이 사진의 기존 거래를 확인하는 중…');
  const list = h('ul', { class: 'trade-list' });
  const retry = h('button', { type: 'button', class: 'btn', hidden: true }, '다시 조회');
  const add = h('button', { type: 'button', class: 'btn btn-primary', hidden: true }, '새 거래 추가');
  const cancel = h('button', { type: 'button', class: 'btn' }, '취소');
  const dialog = h('dialog', { class: 'dialog dialog-sheet', 'aria-labelledby': titleId },
    h('header', { class: 'sheet-head' }, title), status, list, retry,
    h('div', { class: 'dialog-actions sheet-actions' }, cancel, add),
  );
  let finished = false;
  let loading = false;
  const close = openModal(dialog, { onClose: () => { finished = true; } });
  function choose(trade) {
    if (finished) return;
    close();
    showTrade(trade);
  }
  cancel.addEventListener('click', close);
  add.addEventListener('click', () => choose(null));
  async function load() {
    if (loading || finished) return;
    loading = true;
    retry.hidden = true;
    add.hidden = true;
    list.replaceChildren();
    status.textContent = '이 사진의 기존 거래를 확인하는 중…';
    status.classList.remove('is-error');
    try {
      const found = [];
      const seen = new Set();
      let offset = 0;
      let total;
      do {
        const res = await api.listTrades({ asset_id: asset.id, instrument, limit: 500, offset });
        if (finished) return;
        if (!Array.isArray(res.items) || !Number.isSafeInteger(res.total) || res.total < 0) {
          throw new Error('기존 거래 응답을 읽지 못했습니다.');
        }
        total = res.total;
        if (!res.items.length && offset < total) throw new Error('기존 거래 목록을 끝까지 읽지 못했습니다.');
        for (const trade of res.items) {
          if (!trade || !trade.id || seen.has(trade.id)) throw new Error('기존 거래 목록이 변경됐습니다. 다시 조회해 주세요.');
          seen.add(trade.id);
          if (foldName(trade.instrument) === foldName(instrument)) found.push(trade);
        }
        offset += res.items.length;
      } while (offset < total);
      if (finished) return;
      if (found.length <= 1) {
        choose(found[0] || null);
        return;
      }
      status.textContent = '이 사진에 같은 종목의 거래가 여러 건 있습니다. 고칠 거래를 고르거나 새로 추가하세요.';
      list.replaceChildren(...found.map((trade) => tradeRow(trade, { onEdit: choose })));
      add.hidden = false;
      focusSheetStart(title, null);
    } catch (err) {
      if (finished) return;
      status.textContent = `기존 거래를 확인하지 못했습니다. ${err.message} 다시 조회해 주세요.`;
      status.classList.add('is-error');
      retry.hidden = false;
    } finally {
      loading = false;
    }
  }
  retry.addEventListener('click', load);
  load();
  focusSheetStart(title, null);
  return close;
}
