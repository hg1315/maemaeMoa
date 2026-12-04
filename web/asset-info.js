// 정보 수정 시트(F29): 페이지를 내려가지 않고 캡처 정보를 한 화면에서 고친다.
import { h, uid } from './dom.js';
import { confirmDialog, metaForm, openModal, toast } from './components.js';
import { assetName, KIND_LABEL, NONE, SIDE_LABEL, thumbUrl } from './format.js';
import { formatDateWeekday } from './dates.js';
import { icon } from './icons.js';
import { assetSheetOpen, holdAssetSheet } from './asset-instruments.js';

export const INFO_ACTION_LABEL = '정보 수정';

/** 기록 날짜 · 종목 · 유형 · 매수/매도. 없는 값은 —. */
export function infoSummary(asset) {
  const strings = (value) => (Array.isArray(value) ? value.filter((v) => typeof v === 'string') : []);
  const dates = strings(asset.dates);
  const instruments = strings(asset.instruments);
  const kind = asset.kind && asset.kind !== 'other' ? KIND_LABEL[asset.kind] : '';
  const side = asset.side && asset.side !== 'none' ? SIDE_LABEL[asset.side] : '';
  return [
    dates.length ? dates.map(formatDateWeekday).join(', ') : NONE,
    instruments.length ? instruments.join(', ') : NONE,
    kind || NONE,
    side || NONE,
  ].join(' · ');
}

/** 종목 버튼 옆에 두는 '정보 수정' 버튼. */
export function infoButton(onClick, className = 'btn photo-info') {
  return h('button', { type: 'button', class: className, 'aria-haspopup': 'dialog', onclick: () => onClick() },
    icon('edit', { size: 20 }), INFO_ACTION_LABEL);
}

/**
 * 정보 수정 시트를 연다. 바뀐 필드만 PATCH한다(metaForm).
 * onSaved(updated): 저장한 새 값. 종목 시트가 열려 있으면 열지 않는다.
 */
export function openInfoSheet({ asset, onSaved, returnFocus } = {}) {
  if (assetSheetOpen()) return null;
  const release = holdAssetSheet();
  const titleId = uid('info-title');
  const opener = document.activeElement;
  let finished = false;
  let asking = false;
  let saved = false;

  const title = h('h2', { class: 'dialog-title', id: titleId, tabindex: '-1' }, INFO_ACTION_LABEL);
  const summary = h('p', { class: 'info-summary' }, infoSummary(asset));
  const thumb = h('img', { class: 'info-thumb', src: thumbUrl(asset), alt: `${assetName(asset)} 미리보기`, decoding: 'async' });
  thumb.addEventListener('error', () => { thumb.hidden = true; });
  const form = metaForm(asset, {
    sheet: true,
    onSaved: (updated) => {
      // 먼저 닫아야 상세 화면 갱신이 저장 중인 폼을 다시 건드리지 않는다.
      if (!saved && !finished) {
        saved = true;
        close();
        toast('저장했습니다');
      }
      if (onSaved) onSaved(updated);
    },
  });
  const cancelBtn = h('button', { type: 'button', class: 'btn btn-block info-cancel' }, '취소');
  const dialog = h('dialog', { class: 'dialog dialog-sheet info-sheet', 'aria-labelledby': titleId },
    h('header', { class: 'sheet-head' },
      h('div', { class: 'info-head' }, thumb, h('div', { class: 'info-head-text' }, title, summary))),
    form.el,
    cancelBtn,
  );

  const dirty = () => !saved && form.isDirty();

  async function requestClose() {
    if (asking || form.isSaving()) return;
    if (dirty()) {
      asking = true;
      const discard = await confirmDialog({ title: '입력한 내용을 버릴까요?',
        message: '저장하지 않은 정보 변경은 사라집니다.', confirmLabel: '버리기', cancelLabel: '계속 입력', danger: true });
      asking = false;
      if (!discard || finished) return;
    }
    close();
  }

  const close = openModal(dialog, {
    keepOpen: () => {
      if (form.isSaving()) return true;
      if (!dirty()) return false;
      setTimeout(requestClose, 0);
      return true;
    },
    onClose: () => {
      finished = true;
      release();
      // 휴대폰에서는 눌러도 단추에 초점이 가지 않을 수 있어, 연 쪽이 정한 단추로 돌려준다.
      if (returnFocus) returnFocus();
      else if (opener && opener.isConnected && typeof opener.focus === 'function') opener.focus({ preventScroll: true });
    },
  });
  cancelBtn.addEventListener('click', requestClose);
  dialog.addEventListener('cancel', (event) => {
    if (!event.cancelable) return;
    event.preventDefault();
    requestClose();
  });
  title.focus();
  return {
    close,
    /** 인식 완료 등 서버의 새 값. 저장하지 않고 고친 칸은 그대로 둔다. */
    refresh(updated) {
      if (finished) return;
      form.refresh(updated);
      summary.textContent = infoSummary(updated);
    },
  };
}
