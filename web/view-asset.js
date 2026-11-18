// 사진 상세: 원본 보기·확대·다운로드, 정보 수정, 확인 처리, 삭제.

import { h } from './dom.js';
import { api } from './api.js';
import { bumpData } from './state.js';
import { confirmDialog, metaForm, openModal, toast } from './components.js';
import { assetName, downloadUrl, formatBytes, originalUrl } from './format.js';
import { formatDateTime } from './dates.js';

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

function build(root, initial, ctx) {
  let asset = initial;

  const title = h('h1', { class: 'view-title detail-title' }, assetName(asset));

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
  const actionMsg = h('p', { class: 'form-msg', role: 'status' });

  function renderStatus() {
    const confirmed = asset.status === 'confirmed';
    statusBadge.textContent = confirmed ? '확인됨' : '확인 필요';
    statusBadge.className = confirmed ? 'badge badge-ok' : 'badge badge-warn';
    confirmBtn.textContent = confirmed ? '확인 필요로 되돌리기' : '확인 완료로 표시';
    confirmBtn.className = confirmed ? 'btn' : 'btn btn-primary';
  }

  confirmBtn.addEventListener('click', async () => {
    const next = asset.status === 'confirmed' ? 'needs_review' : 'confirmed';
    confirmBtn.disabled = true;
    actionMsg.textContent = '';
    actionMsg.classList.remove('is-error');
    try {
      asset = await api.patchAsset(asset.id, { status: next });
      form.setStatus(asset.status);
      renderStatus();
      bumpData();
      actionMsg.textContent = asset.status === 'confirmed' ? '확인 완료로 표시했습니다.' : '확인 필요로 되돌렸습니다.';
    } catch (err) {
      actionMsg.textContent = err.message;
      actionMsg.classList.add('is-error');
    } finally {
      confirmBtn.disabled = false;
    }
  });

  // ----- 정보 수정 -----
  const form = metaForm(asset, {
    onSaved: (updated) => {
      asset = updated;
      title.textContent = assetName(asset);
      renderStatus();
    },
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
  const deleteBtn = h('button', { type: 'button', class: 'btn btn-danger' }, '사진 삭제');
  deleteBtn.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: '이 사진을 삭제할까요?',
      message: '원본과 썸네일, 입력한 정보가 모두 지워지고 되돌릴 수 없습니다.',
      confirmLabel: '삭제',
      danger: true,
    });
    if (!ok) return;
    deleteBtn.disabled = true;
    deleteMsg.textContent = '';
    try {
      await api.deleteAsset(asset.id);
      bumpData();
      toast('사진을 삭제했습니다.');
      ctx.back('#/dates');
    } catch (err) {
      deleteMsg.textContent = err.message;
      deleteBtn.disabled = false;
    }
  });

  renderStatus();
  root.append(
    title,
    h(
      'div',
      { class: 'detail-grid' },
      h(
        'div',
        { class: 'detail-media' },
        photoBtn,
        photoMsg,
        h('p', { class: 'hint' }, '사진을 누르면 크게 봅니다.'),
        h(
          'div',
          { class: 'detail-actions' },
          h('a', { class: 'btn', href: downloadUrl(asset), download: true }, '다운로드'),
          confirmBtn,
          statusBadge,
        ),
        actionMsg,
      ),
      h(
        'div',
        { class: 'detail-side' },
        h('section', { class: 'card' }, h('h2', { class: 'section-title' }, '사진 정보'), form.el),
        h('section', { class: 'card' }, h('h2', { class: 'section-title' }, '파일'), info),
        h('section', { class: 'card danger-zone' }, deleteBtn, deleteMsg),
      ),
    ),
  );
}

/** 상세 화면을 그린다. 사진을 불러왔으면 true. */
export async function renderAsset(container, id, ctx) {
  const status = h('p', { class: 'list-status', role: 'status' }, '불러오는 중…');
  const root = h(
    'article',
    { class: 'view detail' },
    h('button', { type: 'button', class: 'btn btn-quiet back-link', onclick: () => ctx.back('#/dates') }, '‹ 뒤로'),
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
  build(root, asset, ctx);
  return true;
}
