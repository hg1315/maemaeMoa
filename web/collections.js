// 모음 고르기 시트(모음에 추가)와 유형 바꾸기 시트. 계약: "캡처 보관함과 모음".
// 내 모음 = 사진 태그. 한 장이면 PATCH(tags)로, 여러 장이면 POST /api/assets/bulk로 바꾼다.

import { h, uid } from './dom.js';
import { api } from './api.js';
import { bumpData, getCollections, getTags } from './state.js';
import { openModal, toast } from './components.js';
import { KINDS, foldName, groupDigits, normalizeName } from './format.js';
import { icon } from './icons.js';

// 서버 자동 모음과 같은 이름(계약의 유형 이름).
export const KIND_TITLES = { trade: '체결 내역', holdings: '보유 현황', profit: '실현손익', memo: '메모', other: '기타' };
const TAG_MAX = 60;

/** 내 모음 목록: /api/collections의 user 그룹. 쓸 수 없으면 사진 태그 목록으로 대신한다. */
async function userCollections() {
  try {
    const data = await getCollections();
    const group = (Array.isArray(data.groups) ? data.groups : []).find((g) => g && g.key === 'user');
    return (group && Array.isArray(group.items) ? group.items : [])
      .filter((i) => i && typeof i.name === 'string')
      .map((i) => ({ name: i.name, count: i.count, cover: Array.isArray(i.covers) ? i.covers[0] : null }));
  } catch {
    const tags = await getTags().catch(() => []);
    return tags.map((t) => ({ name: t.name, count: t.count, cover: null }));
  }
}

function sheet(titleText, ...children) {
  const titleId = uid('dlg');
  const dialog = h(
    'dialog',
    { class: 'dialog dialog-sheet chooser', 'aria-labelledby': titleId },
    h('h2', { class: 'dialog-title', id: titleId }, titleText),
    ...children,
  );
  return dialog;
}

/**
 * 모음에 추가. ids: 고른 캡처 id들. current: 한 장일 때 그 사진의 태그(체크된 채로 시작, 풀면 뺀다).
 * 화면을 먼저 바꾼다: onApply({tags}|{added})를 곧바로 부르고 시트를 닫은 뒤 서버에 보낸다.
 * onDone()은 서버 응답 뒤에 부른다(실패해도 부른다 — 서버 상태로 되돌려 그리게). 실패하면 알린다.
 */
export async function openCollectionPicker({ ids, current = null, onApply, onDone }) {
  const single = ids.length === 1 && Array.isArray(current);
  const initial = new Set((single ? current : []).map(foldName));
  const chosen = new Map(); // fold → 표시 이름
  if (single) for (const name of current) chosen.set(foldName(name), name);

  const list = h('div', { class: 'pick-list', role: 'group', 'aria-label': '내 모음' });
  const status = h('p', { class: 'list-status', role: 'status' }, '불러오는 중…');
  const nameIn = h('input', {
    type: 'text',
    class: 'input',
    maxlength: TAG_MAX,
    autocomplete: 'off',
    autocapitalize: 'off',
    enterkeyhint: 'done',
    placeholder: '새 모음 이름',
    'aria-label': '새 모음 이름',
  });
  const addBtn = h('button', { type: 'button', class: 'btn' }, '만들기');
  const msg = h('p', { class: 'form-msg is-error', role: 'alert' });
  const doneBtn = h('button', { type: 'button', class: 'btn btn-primary' }, single ? '저장' : '추가');
  const cancelBtn = h('button', { type: 'button', class: 'btn' }, '취소');
  const dialog = sheet(
    '모음에 추가',
    h('p', { class: 'hint' }, single ? '넣을 모음을 고르세요. 체크를 풀면 그 모음에서 뺍니다.' : `고른 ${groupDigits(ids.length)}장을 넣을 모음을 고르세요.`),
    h('div', { class: 'adder' }, nameIn, addBtn),
    status,
    list,
    msg,
    h('div', { class: 'dialog-actions' }, cancelBtn, doneBtn),
  );
  const close = openModal(dialog);
  cancelBtn.addEventListener('click', () => close());

  const rows = new Map(); // fold → button
  function row(name, count, cover) {
    const key = foldName(name);
    const img = cover
      ? h('img', { class: 'pick-cover', src: `/api/assets/${encodeURIComponent(cover)}/thumbnail`, alt: '', loading: 'lazy' })
      : h('span', { class: 'pick-cover row-avatar' }, icon('folderPlus', { size: 20 }));
    const btn = h(
      'button',
      { type: 'button', class: 'pick-row', 'aria-pressed': String(chosen.has(key)) },
      img,
      h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, name), h('span', { class: 'row-sub' }, typeof count === 'number' ? `${groupDigits(count)}장` : '새 모음')),
      h('span', { class: 'pick-mark', 'aria-hidden': 'true' }, icon('check', { size: 16 })),
    );
    btn.addEventListener('click', () => {
      if (chosen.has(key)) chosen.delete(key);
      else chosen.set(key, name);
      btn.setAttribute('aria-pressed', String(chosen.has(key)));
      msg.textContent = '';
    });
    rows.set(key, btn);
    return btn;
  }

  function addNew() {
    const name = normalizeName(nameIn.value);
    msg.textContent = '';
    if (!name) {
      msg.textContent = '모음 이름을 입력하세요.';
      return;
    }
    if ([...name].length > TAG_MAX) {
      msg.textContent = `모음 이름은 ${TAG_MAX}자까지 쓸 수 있습니다.`;
      return;
    }
    const key = foldName(name);
    if (!rows.has(key)) list.prepend(row(name, null, null));
    chosen.set(key, chosen.get(key) || name);
    rows.get(key).setAttribute('aria-pressed', 'true');
    nameIn.value = '';
    status.textContent = '';
  }
  addBtn.addEventListener('click', addNew);
  nameIn.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    addNew();
  });

  // 목록을 다 읽기 전에도 새 모음 만들기·저장이 되게 단추를 먼저 잇는다.
  doneBtn.addEventListener('click', async () => {
    const add = [...chosen].filter(([key]) => !initial.has(key)).map(([, name]) => name);
    const remove = single ? current.filter((name) => !chosen.has(foldName(name))) : [];
    if (!add.length && !remove.length) {
      if (single) close();
      else msg.textContent = '넣을 모음을 고르세요.';
      return;
    }
    // 한 장: 지금 태그에서 뺄 것을 빼고 새 모음을 뒤에 붙인다(순서 유지).
    const nextTags = single ? [...current.filter((name) => chosen.has(foldName(name))), ...add] : null;
    // 화면을 먼저 바꾸고(시트 닫기·알림·onApply) 서버에 보낸다. 실패하면 되돌려 그리고 알린다.
    close();
    toast(single ? '모음을 바꿨습니다.' : `고른 ${groupDigits(ids.length)}장을 ${add.length === 1 ? `‘${add[0]}’에` : `모음 ${add.length}개에`} 넣었습니다.`);
    if (onApply) onApply(single ? { tags: nextTags } : { added: add });
    try {
      if (single) await api.patchAsset(ids[0], { tags: nextTags });
      else await api.bulkAssets({ ids, add_tags: add });
    } catch (err) {
      toast(`모음에 넣지 못해 되돌렸습니다. ${err.message}`);
    }
    bumpData();
    if (onDone) onDone();
  });

  const items = await userCollections();
  status.textContent = items.length || rows.size ? '' : '아직 내 모음이 없습니다. 위에 이름을 적어 새로 만드세요.';
  for (const item of items) if (!rows.has(foldName(item.name))) list.append(row(item.name, item.count, item.cover));
}

/** 유형 바꾸기(여러 장). onDone()은 바꾼 뒤에 부른다. */
export function openKindPicker({ ids, onDone }) {
  const msg = h('p', { class: 'form-msg is-error', role: 'alert' });
  const cancelBtn = h('button', { type: 'button', class: 'btn btn-block' }, '취소');
  const list = h(
    'div',
    { class: 'pick-list', role: 'group', 'aria-label': '유형' },
    KINDS.map((kind) =>
      h(
        'button',
        { type: 'button', class: 'pick-row', 'data-kind': kind },
        h('span', { class: 'pick-cover row-avatar' }, icon('kind', { size: 20 })),
        h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, KIND_TITLES[kind])),
        h('span', { class: 'row-chevron', 'aria-hidden': 'true' }, icon('chevron', { size: 20 })),
      ),
    ),
  );
  const dialog = sheet('유형 바꾸기', h('p', { class: 'hint' }, `고른 ${groupDigits(ids.length)}장의 자료 유형을 정합니다. 자동 인식이 정한 유형도 이 값으로 바뀝니다.`), list, msg, cancelBtn);
  const close = openModal(dialog);
  cancelBtn.addEventListener('click', () => close());
  for (const btn of list.querySelectorAll('.pick-row')) {
    btn.addEventListener('click', async () => {
      for (const b of list.querySelectorAll('.pick-row')) b.disabled = true;
      msg.textContent = '';
      try {
        await api.bulkAssets({ ids, kind: btn.dataset.kind });
        bumpData();
        close();
        toast(`고른 ${groupDigits(ids.length)}장을 ‘${KIND_TITLES[btn.dataset.kind]}’(으)로 바꿨습니다.`);
        if (onDone) onDone();
      } catch (err) {
        msg.textContent = err.message;
        for (const b of list.querySelectorAll('.pick-row')) b.disabled = false;
      }
    });
  }
}
