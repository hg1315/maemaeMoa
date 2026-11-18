// 올리기: 여러 장을 한 장씩 차례로 올리는 대기열.
// - 대기열과 화면은 한 번만 만들고 다른 화면으로 가도 그대로 둔다.
// - 진행 상황은 해당 행의 글자·진행 막대만 바꾼다. 목록을 다시 그리지 않으므로
//   다른 행에서 입력 중인 폼이 닫히거나 포커스를 잃지 않는다.
// - 401이 나면 그 장을 다시 '대기'로 돌리고 멈춘다. 다시 로그인하면 이어서 올린다.

import { h } from './dom.js';
import { uploadFile } from './api.js';
import { bumpData } from './state.js';
import { listEditor, metaForm } from './components.js';
import { assetHash, formatBytes, thumbUrl } from './format.js';
import { formatDateWeekday } from './dates.js';

// 서버 제한(파일당 15MB)을 넘는 것이 분명한 파일만 미리 막는다. 형식은 서버가 판정한다.
const MAX_BYTES = 15 * 1024 * 1024;
const DUPLICATE_MESSAGE = '이미 등록된 사진입니다. 기존 정보를 유지했습니다.';

const items = [];
const listeners = new Set();
let seq = 0;
let running = false;
let paused = false; // 로그인이 끊겨 멈춤
let halted = false; // 연결 문제로 멈춤
let ui = null;

export function uploadCounts() {
  const counts = { waiting: 0, uploading: 0, done: 0, duplicate: 0, error: 0 };
  for (const item of items) counts[item.state] += 1;
  return counts;
}

export function onUploadChange(fn) {
  listeners.add(fn);
}

// ---------- 행 ----------

function metaSummary(meta) {
  if (!meta) return '';
  const parts = [];
  if (meta.dates) parts.push(...meta.dates);
  if (meta.instruments) parts.push(...meta.instruments);
  if (meta.tags) parts.push(...meta.tags.map((tag) => `#${tag}`));
  return parts.join(' · ');
}

function infoText(item) {
  if (item.asset && (item.state === 'done' || item.state === 'duplicate')) {
    const asset = item.asset;
    const dates = Array.isArray(asset.dates) ? asset.dates : [];
    const instruments = Array.isArray(asset.instruments) ? asset.instruments : [];
    const parts = [];
    parts.push(dates.length ? dates.map(formatDateWeekday).join(' · ') : '기록 날짜 없음');
    if (instruments.length) parts.push(instruments.join(' · '));
    return parts.join(' / ');
  }
  const parts = [formatBytes(item.file.size)];
  const summary = metaSummary(item.meta);
  if (summary) parts.push(`함께 저장: ${summary}`);
  return parts.filter(Boolean).join(' · ');
}

function statusText(item) {
  switch (item.state) {
    case 'waiting':
      return paused ? '로그인하면 이어서 올립니다.' : '대기 중';
    case 'uploading':
      return item.progress >= 100 ? '서버에서 처리하는 중…' : '올리는 중';
    case 'done':
      return '등록했습니다.';
    case 'duplicate':
      return DUPLICATE_MESSAGE;
    default:
      return item.message || '올리지 못했습니다.';
  }
}

/** 한 행의 상태 표시만 고친다. 행 안의 폼과 다른 행은 건드리지 않는다. */
function updateRow(item) {
  const e = item.els;
  const state = item.state;
  const finished = state === 'done' || state === 'duplicate';
  item.row.dataset.state = state;
  e.status.textContent = statusText(item);
  e.info.textContent = infoText(item);
  e.bar.hidden = state !== 'uploading';
  e.percent.hidden = state !== 'uploading';
  e.cancelBtn.hidden = state !== 'uploading';
  e.removeBtn.hidden = state === 'uploading';
  e.retryBtn.hidden = !(state === 'error' && !item.final);
  e.openLink.hidden = !(finished && item.asset);
  e.editBtn.hidden = !(state === 'done' && item.asset);
  if (finished && item.asset) {
    e.openLink.setAttribute('href', assetHash(item.asset.id));
    e.openLink.textContent = state === 'duplicate' ? '기존 사진 열기' : '사진 열기';
  }
}

function setProgress(item, loaded, total) {
  const percent = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0;
  if (percent === item.progress) return;
  const wasDone = item.progress >= 100;
  item.progress = percent;
  item.els.bar.value = percent;
  item.els.percent.textContent = `${percent}%`;
  if (percent >= 100 !== wasDone) item.els.status.textContent = statusText(item);
}

function toggleForm(item) {
  const e = item.els;
  if (!item.form) {
    item.form = metaForm(item.asset, {
      compact: true,
      onSaved: (updated) => {
        item.asset = updated;
        e.info.textContent = infoText(item);
      },
    });
    e.formBox.append(item.form.el);
  }
  const open = e.formBox.hidden;
  e.formBox.hidden = !open;
  e.editBtn.setAttribute('aria-expanded', String(open));
  e.editBtn.textContent = open ? '정보 입력 닫기' : '정보 입력';
}

function releasePreview(item) {
  if (!item.previewUrl) return;
  URL.revokeObjectURL(item.previewUrl);
  item.previewUrl = null;
}

function buildRow(item) {
  const thumb = h('img', { class: 'q-thumb', alt: '', decoding: 'async', width: 56, height: 74 });
  thumb.addEventListener('error', () => thumb.classList.add('is-broken'));
  try {
    item.previewUrl = URL.createObjectURL(item.file);
    thumb.src = item.previewUrl;
  } catch {
    thumb.classList.add('is-broken');
  }

  const e = {
    thumb,
    status: h('p', { class: 'q-status', role: 'status' }),
    info: h('p', { class: 'q-info' }),
    bar: h('progress', { class: 'q-bar', max: 100, value: 0, 'aria-label': '올리기 진행률' }),
    percent: h('span', { class: 'q-percent', 'aria-hidden': 'true' }, '0%'),
    openLink: h('a', { class: 'btn btn-small', href: '#/upload' }, '사진 열기'),
    editBtn: h(
      'button',
      { type: 'button', class: 'btn btn-small', 'aria-expanded': 'false', onclick: () => toggleForm(item) },
      '정보 입력',
    ),
    retryBtn: h('button', { type: 'button', class: 'btn btn-small', onclick: () => retryItem(item) }, '다시 시도'),
    cancelBtn: h('button', { type: 'button', class: 'btn btn-small', onclick: () => cancelItem(item) }, '취소'),
    removeBtn: h('button', { type: 'button', class: 'btn btn-small', onclick: () => removeItem(item) }, '빼기'),
    formBox: h('div', { class: 'q-form', hidden: true }),
  };
  item.els = e;
  item.row = h(
    'li',
    { class: 'q-row' },
    thumb,
    h(
      'div',
      { class: 'q-main' },
      h('p', { class: 'q-name' }, item.file.name || '이름 없는 파일'),
      e.info,
      h('div', { class: 'q-progress' }, e.bar, e.percent),
      e.status,
      h('div', { class: 'q-actions' }, e.openLink, e.editBtn, e.retryBtn, e.cancelBtn, e.removeBtn),
    ),
    e.formBox,
  );
  updateRow(item);
}

// ---------- 대기열 ----------

function notify() {
  const counts = uploadCounts();
  if (ui) {
    const parts = [];
    if (counts.waiting) parts.push(`대기 ${counts.waiting}`);
    if (counts.uploading) parts.push(`올리는 중 ${counts.uploading}`);
    if (counts.done) parts.push(`완료 ${counts.done}`);
    if (counts.duplicate) parts.push(`중복 ${counts.duplicate}`);
    if (counts.error) parts.push(`오류 ${counts.error}`);
    ui.summary.textContent = items.length ? parts.join(' · ') : '아직 고른 사진이 없습니다.';
    ui.clearBtn.hidden = counts.done + counts.duplicate === 0;
    ui.retryAllBtn.hidden = !items.some((item) => item.state === 'error' && !item.final);
    if (paused) {
      ui.notice.textContent = '로그인이 끊겼습니다. 다시 로그인하면 남은 사진을 이어서 올립니다.';
    } else if (halted && counts.waiting > 0) {
      ui.notice.textContent = '연결 문제로 멈췄습니다. ‘오류 다시 시도’를 누르면 이어서 올립니다.';
    } else {
      ui.notice.textContent = '';
    }
    ui.notice.hidden = !ui.notice.textContent;
  }
  for (const fn of listeners) fn(counts);
}

async function uploadOne(item) {
  item.state = 'uploading';
  item.progress = 0;
  item.message = '';
  item.els.bar.value = 0;
  item.els.percent.textContent = '0%';
  updateRow(item);
  notify();
  try {
    const res = await uploadFile(item.file, item.meta, {
      onProgress: (loaded, total) => setProgress(item, loaded, total),
      onStart: (xhr) => {
        item.xhr = xhr;
      },
    });
    const created = Array.isArray(res.items) ? res.items[0] : null;
    const duplicate = Array.isArray(res.duplicates) ? res.duplicates[0] : null;
    if (created) {
      item.state = 'done';
      item.asset = created;
    } else if (duplicate) {
      item.state = 'duplicate';
      item.asset = duplicate;
    } else {
      item.state = 'error';
      item.message = '서버 응답에 사진 정보가 없습니다.';
    }
  } catch (err) {
    if (err.status === 401) {
      // 버리지 않는다. 다시 로그인하면 이 장부터 이어서 올린다.
      item.state = 'waiting';
      item.progress = 0;
      paused = true;
    } else {
      item.state = 'error';
      item.message = err.message || '올리지 못했습니다.';
      if (err.status === 0) halted = true;
    }
  } finally {
    item.xhr = null;
  }

  if (item.removed) return;
  if (item.asset && (item.state === 'done' || item.state === 'duplicate')) {
    // 미리보기(원본 크기 blob)를 서버 썸네일로 바꿔 메모리를 돌려준다.
    item.els.thumb.classList.remove('is-broken');
    item.els.thumb.src = thumbUrl(item.asset);
    releasePreview(item);
  }
  updateRow(item);
  if (paused) refreshWaiting();
  if (item.state === 'done') bumpData();
}

async function pump() {
  if (running || paused || halted) return;
  running = true;
  try {
    for (;;) {
      if (paused || halted) break;
      const next = items.find((item) => item.state === 'waiting');
      if (!next) break;
      await uploadOne(next);
    }
  } finally {
    running = false;
    notify();
  }
}

function refreshWaiting() {
  for (const item of items) {
    if (item.state === 'waiting') item.els.status.textContent = statusText(item);
  }
}

function resume() {
  halted = false;
  notify();
  pump();
}

function retryItem(item) {
  if (item.state !== 'error' || item.final) return;
  item.state = 'waiting';
  item.message = '';
  updateRow(item);
  resume();
}

function cancelItem(item) {
  if (item.state === 'uploading' && item.xhr) item.xhr.abort();
}

function removeItem(item) {
  if (item.state === 'uploading') return;
  const index = items.indexOf(item);
  if (index < 0) return;
  items.splice(index, 1);
  item.removed = true;
  releasePreview(item);
  item.row.remove();
  resume();
}

function addFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  const meta = commonMeta();
  for (const file of files) {
    seq += 1;
    const item = {
      id: seq,
      file,
      meta,
      state: 'waiting',
      progress: 0,
      message: '',
      final: false,
      removed: false,
      asset: null,
      xhr: null,
      form: null,
      previewUrl: null,
      row: null,
      els: null,
    };
    if (file.size > MAX_BYTES) {
      item.state = 'error';
      item.final = true;
      item.message = '15MB를 넘는 파일은 올릴 수 없습니다.';
    }
    items.push(item);
    buildRow(item);
    ui.list.append(item.row);
  }
  resume();
}

// ---------- 함께 넣을 정보 ----------

function commonMeta() {
  const meta = {};
  const dates = ui.dates.values();
  const instruments = ui.instruments.values();
  const tags = ui.tags.values();
  if (dates.length) meta.dates = dates;
  if (instruments.length) meta.instruments = instruments;
  if (tags.length) meta.tags = tags;
  return Object.keys(meta).length ? meta : null;
}

/** 사진을 고르기 전에, 입력 칸에 남아 있는 값을 정리한다. */
function readyToPick() {
  if (ui.dates.pending()) {
    ui.common.open = true;
    ui.dates.warnPending();
    return false;
  }
  for (const editor of [ui.instruments, ui.tags]) {
    if (editor.pending() && !editor.commitPending()) {
      ui.common.open = true;
      return false;
    }
  }
  return true;
}

// ---------- 화면 ----------

export function initUpload(container) {
  const fileInput = h('input', {
    type: 'file',
    class: 'visually-hidden',
    accept: 'image/jpeg,image/png,image/webp',
    multiple: true,
    tabindex: -1,
    'aria-hidden': 'true',
  });
  fileInput.addEventListener('change', () => {
    addFiles(fileInput.files);
    fileInput.value = '';
  });

  const pickBtn = h('button', { type: 'button', class: 'btn btn-primary btn-block btn-large' }, '사진 선택');
  pickBtn.addEventListener('click', () => {
    if (readyToPick()) fileInput.click();
  });

  const dates = listEditor({ kind: 'date', label: '기록 날짜', max: 50 });
  const instruments = listEditor({
    kind: 'text',
    label: '종목',
    max: 30,
    datalist: 'dl-instruments',
    placeholder: '종목 이름',
  });
  const tags = listEditor({ kind: 'text', label: '태그', max: 30, datalist: 'dl-tags', placeholder: '태그' });
  const common = h(
    'details',
    { class: 'card filters' },
    h('summary', { class: 'filters-summary' }, '함께 넣을 정보 (선택)'),
    h(
      'p',
      { class: 'hint' },
      '여기에 넣은 날짜·종목·태그를 지금부터 고르는 사진에 같이 저장합니다. 이미 등록된 사진에는 적용하지 않습니다.',
    ),
    dates.el,
    instruments.el,
    tags.el,
  );

  const drop = h(
    'div',
    { class: 'dropzone' },
    pickBtn,
    fileInput,
    h('p', { class: 'hint' }, '여러 장을 한 번에 고를 수 있습니다. JPEG·PNG·WebP, 한 장에 15MB까지.'),
  );
  drop.addEventListener('dragover', (event) => {
    event.preventDefault();
    drop.classList.add('is-over');
  });
  drop.addEventListener('dragleave', () => drop.classList.remove('is-over'));
  drop.addEventListener('drop', (event) => {
    event.preventDefault();
    drop.classList.remove('is-over');
    if (event.dataTransfer && event.dataTransfer.files.length && readyToPick()) {
      addFiles(event.dataTransfer.files);
    }
  });

  const summary = h('p', { class: 'hint', role: 'status' });
  const notice = h('p', { class: 'notice', role: 'alert', hidden: true });
  const list = h('ul', { class: 'q-list' });
  const retryAllBtn = h('button', { type: 'button', class: 'btn', hidden: true }, '오류 다시 시도');
  retryAllBtn.addEventListener('click', () => {
    for (const item of items) {
      if (item.state === 'error' && !item.final) {
        item.state = 'waiting';
        item.message = '';
        updateRow(item);
      }
    }
    resume();
  });
  const clearBtn = h('button', { type: 'button', class: 'btn', hidden: true }, '끝난 항목 지우기');
  clearBtn.addEventListener('click', () => {
    for (const item of [...items]) {
      if (item.state === 'done' || item.state === 'duplicate') removeItem(item);
    }
  });

  ui = { summary, notice, list, retryAllBtn, clearBtn, common, dates, instruments, tags };

  container.replaceChildren(
    h(
      'section',
      { class: 'view' },
      h('h1', { class: 'view-title' }, '기록 올리기'),
      drop,
      common,
      h(
        'section',
        { class: 'queue' },
        h('h2', { class: 'section-title' }, '올리기 목록'),
        summary,
        notice,
        h('div', { class: 'queue-actions' }, retryAllBtn, clearBtn),
        list,
      ),
    ),
  );
  notify();
}

/** 다시 로그인한 뒤: 멈췄던 대기열을 이어서 올린다. */
export function resumeUploads() {
  paused = false;
  refreshWaiting();
  resume();
}

/** 로그아웃할 때: 대기열을 모두 비운다. */
export function clearUploads() {
  for (const item of [...items]) {
    item.removed = true;
    if (item.xhr) item.xhr.abort();
    releasePreview(item);
    item.row.remove();
  }
  items.length = 0;
  paused = false;
  halted = false;
  if (ui) {
    ui.dates.set([]);
    ui.instruments.set([]);
    ui.tags.set([]);
  }
  notify();
}

window.addEventListener('beforeunload', (event) => {
  const counts = uploadCounts();
  if (counts.waiting + counts.uploading === 0) return;
  // 올리는 중에 창을 닫으면 남은 사진이 사라지므로 브라우저가 한 번 묻게 한다.
  event.preventDefault();
  event.returnValue = '';
});
