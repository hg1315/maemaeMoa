// 올리기: 여러 장을 한 장씩 차례로 올리는 대기열.
// - 대기열과 화면은 한 번만 만들고 다른 화면으로 가도 그대로 둔다.
// - 진행 상황은 해당 행의 글자·진행 막대만 바꾼다. 목록을 다시 그리지 않으므로
//   다른 행에서 입력 중인 폼이 닫히거나 포커스를 잃지 않는다.
// - 401이 나면 그 장을 다시 '대기'로 돌리고 멈춘다. 다시 로그인하면 이어서 올린다.
// - 자동 인식: 저장된 사진의 analysis가 pending·running이면 그 사진만 간격을 늘려 가며 다시 읽는다.
//   끝나거나, 행을 빼거나, 로그아웃하거나, 10분이 지나면 멈춘다. 대기열은 화면을 옮겨도 남으므로
//   다른 화면에 있는 동안에도 가장 긴 간격으로 계속 읽고, 브라우저 탭이 숨겨지면 쉰다.

// - 장마다 단계(올리기 → 읽기 → 끝)를 보이고, 끝나면 읽은 거래 수를 적는다. 한 묶음이 모두 끝나면 위에 요약
//   ("캡처 N장에서 거래 M건을 찾았습니다")과 '확인하기'(확인 화면)를 둔다. 다른 화면에 있으면 알림으로 알린다.

import { h } from './dom.js';
import { api, uploadFile } from './api.js';
import { bumpData } from './state.js';
import { assetSummary, listEditor, metaForm, toast } from './components.js';
import { assetHash, formatBytes, groupDigits, thumbUrl } from './format.js';
import { analysisOf, conflictCount, isAnalyzing, matchedRows, needsReview, newTradeCount, resultLine, skippedRows } from './analysis.js';
import { reviewHash } from './view-review.js';
import { icon } from './icons.js';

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

function stored(item) {
  return Boolean(item.asset) && (item.state === 'done' || item.state === 'duplicate');
}

/** 행의 요약 줄. 저장된 사진이면 날짜·종목·유형(자동 표시 포함), 아니면 파일 크기. */
function infoNodes(item) {
  if (stored(item)) {
    // 인식이 끝나기 전에는 아직 비어 있는 값을 '없음'으로 단정하지 않는다.
    if (isAnalyzing(item.asset)) return [];
    return assetSummary(item.asset);
  }
  const parts = [formatBytes(item.file.size)];
  const summary = metaSummary(item.meta);
  if (summary) parts.push(`함께 저장: ${summary}`);
  return [parts.filter(Boolean).join(' · ')];
}

/** 단계: wait · upload · read(인식 중이거나 읽은 거래를 받는 중) · done · error */
function stageOf(item) {
  if (item.state === 'waiting') return 'wait';
  if (item.state === 'uploading') return 'upload';
  if (item.state === 'error') return 'error';
  if (stored(item) && (isAnalyzing(item.asset) || item.trades === null)) return 'read';
  return 'done';
}

function statusText(item) {
  switch (stageOf(item)) {
    case 'wait':
      return paused ? '로그인하면 이어서 올립니다.' : '대기 중';
    case 'upload':
      return item.progress >= 100 ? '서버에서 처리하는 중…' : '올리는 중';
    case 'read':
      return isAnalyzing(item.asset) ? '읽는 중…' : '결과를 정리하는 중…';
    case 'done':
      return item.state === 'duplicate' ? DUPLICATE_MESSAGE : '끝';
    default:
      return item.message || '올리지 못했습니다.';
  }
}

function analysisText(item) {
  if (!stored(item) || stageOf(item) !== 'done') return '';
  if (item.watchNote) return item.watchNote;
  return resultLine(item.asset, item.trades).text;
}

/** 끝난 행: 확인할 것이 남았으면 '확인하기'(그 캡처의 확인 화면). */
function renderConfirm(item) {
  const e = item.els;
  const show = stored(item) && stageOf(item) === 'done' && needsReview(item.asset, item.trades);
  e.confirmBox.replaceChildren(
    ...(show ? [h('a', { class: 'btn btn-small btn-primary', href: reviewHash([item.asset.id]) }, '확인하기')] : []),
  );
}

/** 단계 막대: 올리기 → 읽기 → 끝(뜻은 상태 글자가 말하므로 화면 낭독기에서는 숨긴다). */
function renderSteps(item) {
  const order = ['upload', 'read', 'done'];
  const stage = stageOf(item);
  const at = order.indexOf(stage);
  for (const [i, li] of item.els.steps.entries()) {
    li.classList.toggle('is-done', at > i || stage === 'done');
    li.classList.toggle('is-current', at === i && stage !== 'done');
  }
  item.els.stepList.dataset.stage = stage;
}

/** 인식이 끝난 캡처에서 읽은 거래를 받아 온다(요약과 '거래 N건'에 쓴다). */
async function loadTrades(item) {
  if (!stored(item) || isAnalyzing(item.asset) || item.trades !== null || item.loadingTrades) return;
  item.loadingTrades = true;
  try {
    const res = await api.listTrades({ asset_id: item.asset.id, limit: 100 });
    item.trades = Array.isArray(res.items) ? res.items : [];
  } catch (err) {
    item.loadingTrades = false;
    if (err.status === 401) return; // 다시 로그인하면 resumeUploads가 다시 받는다
    item.trades = [];
  }
  item.loadingTrades = false;
  if (item.removed) return;
  updateRow(item);
  notify();
}

/** 한 행의 상태 표시만 고친다. 행 안의 폼과 다른 행은 건드리지 않는다. */
function updateRow(item) {
  const e = item.els;
  const state = item.state;
  const finished = stored(item);
  const analysis = finished ? analysisOf(item.asset) : null;
  item.row.dataset.state = state;
  item.row.dataset.analysis = analysis ? analysis.state : '';
  item.row.dataset.stage = stageOf(item);
  renderSteps(item);
  e.status.textContent = statusText(item);
  e.info.replaceChildren(...infoNodes(item));
  e.analysis.textContent = analysisText(item);
  e.bar.hidden = state !== 'uploading';
  e.percent.hidden = state !== 'uploading';
  e.cancelBtn.hidden = state !== 'uploading';
  e.removeBtn.hidden = state === 'uploading';
  e.retryBtn.hidden = !(state === 'error' && !item.final);
  e.openLink.hidden = !finished;
  e.editBtn.hidden = !(state === 'done' && item.asset);
  if (finished) {
    e.openLink.setAttribute('href', assetHash(item.asset.id));
    e.openLink.textContent = state === 'duplicate' ? '기존 사진 열기' : '사진 열기';
  }
  renderConfirm(item);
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
        updateRow(item);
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

  const steps = ['올리기', '읽기', '끝'].map((label) => h('li', { class: 'q-step' }, label));
  const e = {
    thumb,
    steps,
    stepList: h('ol', { class: 'q-steps', 'aria-hidden': 'true' }, steps),
    status: h('p', { class: 'q-status', role: 'status' }),
    info: h('p', { class: 'q-info' }),
    analysis: h('p', { class: 'q-analysis', role: 'status' }),
    bar: h('progress', { class: 'q-bar', max: 100, value: 0, 'aria-label': '올리기 진행률' }),
    percent: h('span', { class: 'q-percent', 'aria-hidden': 'true' }, '0%'),
    confirmBox: h('span', { class: 'q-confirm' }),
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
      e.stepList,
      e.info,
      h('div', { class: 'q-progress' }, e.bar, e.percent),
      e.status,
      e.analysis,
      h('div', { class: 'q-actions' }, e.confirmBox, e.openLink, e.editBtn, e.retryBtn, e.cancelBtn, e.removeBtn),
    ),
    e.formBox,
  );
  updateRow(item);
}

// ---------- 자동 인식 결과 기다리기 ----------

const WATCH_FIRST = 1500;
const WATCH_MAX = 10000;
const WATCH_LIMIT = 10 * 60 * 1000;
const WATCH_BATCH = 4;
const watching = [];
let watchTimer = null;
let watchDelay = WATCH_FIRST;
let watchBusy = false;

function uploadVisible() {
  return Boolean(ui) && !ui.root.closest('[hidden]');
}

function watch(item) {
  if (!stored(item) || !isAnalyzing(item.asset) || watching.includes(item)) return;
  item.watchSince = Date.now();
  item.watchNote = '';
  watching.push(item);
  watchDelay = WATCH_FIRST;
  if (watchTimer) {
    clearTimeout(watchTimer);
    watchTimer = null;
  }
  scheduleWatch();
}

function unwatch(item) {
  const index = watching.indexOf(item);
  if (index >= 0) watching.splice(index, 1);
}

function scheduleWatch() {
  if (watchTimer || watchBusy || paused || !watching.length) return;
  // 올리기 화면이 아니면 가장 긴 간격으로만 읽는다.
  const delay = uploadVisible() ? watchDelay : WATCH_MAX;
  watchTimer = setTimeout(watchTick, delay);
}

function onVisible() {
  if (document.hidden) return;
  document.removeEventListener('visibilitychange', onVisible);
  scheduleWatch();
}

/** 인식 결과를 행에 반영한다. 상태가 바뀌었으면 true. */
function applyAsset(item, asset) {
  const before = analysisOf(item.asset);
  item.asset = asset;
  if (item.form) item.form.refresh(asset);
  const after = analysisOf(asset);
  const changed = (before && before.state) !== (after && after.state);
  if (!isAnalyzing(asset)) {
    unwatch(item);
    // 자동으로 채운 값이 달력·종목·통계에 보이도록 다른 화면의 캐시를 비운다.
    if (changed) bumpData();
    loadTrades(item);
  }
  updateRow(item);
  if (changed) notify();
  return changed;
}

async function watchTick() {
  watchTimer = null;
  if (paused || !watching.length) return;
  if (document.hidden) {
    document.addEventListener('visibilitychange', onVisible);
    return;
  }
  watchBusy = true;
  let changed = false;
  const batch = watching.slice(0, WATCH_BATCH);
  try {
    for (const item of batch) {
      if (paused) break;
      if (item.removed || !watching.includes(item)) continue;
      if (Date.now() - item.watchSince > WATCH_LIMIT) {
        unwatch(item);
        item.watchNote = '인식 결과를 아직 받지 못했습니다. 사진을 열어 확인하세요.';
        updateRow(item);
        continue;
      }
      try {
        const asset = await api.getAsset(item.asset.id);
        if (item.removed) continue;
        changed = applyAsset(item, asset) || changed;
      } catch (err) {
        if (err.status === 401) {
          // 로그인 화면은 api.js가 띄운다. 다시 로그인하면 resumeUploads()가 이어서 읽는다.
          paused = true;
          refreshWaiting();
          notify();
          break;
        }
        if (err.status === 404) {
          unwatch(item);
          item.watchNote = '이 사진은 삭제되었습니다.';
          updateRow(item);
        }
        // 그 밖의 오류는 다음 차례에 다시 읽는다.
      }
    }
  } finally {
    watchBusy = false;
  }
  // 읽은 행은 뒤로 보내 다른 행도 차례가 오게 한다.
  for (const item of batch) {
    if (watching.includes(item)) {
      unwatch(item);
      watching.push(item);
    }
  }
  watchDelay = changed ? WATCH_FIRST : Math.min(WATCH_MAX, Math.round(watchDelay * 1.4));
  scheduleWatch();
}

function stopWatching() {
  if (watchTimer) clearTimeout(watchTimer);
  watchTimer = null;
  watching.length = 0;
  document.removeEventListener('visibilitychange', onVisible);
}

// ---------- 대기열 ----------

/**
 * 묶음 요약: 대기열이 모두 끝났을 때만(올리는 중·읽는 중이 없을 때). 끝나지 않았으면 null.
 * 금액은 쓰지 않는다. 수는 서버가 준 캡처·거래에서 센다.
 */
function batchSummary() {
  const done = items.filter(stored);
  if (!done.length) return null;
  if (items.some((item) => item.state === 'waiting' || item.state === 'uploading')) return null;
  if (done.some((item) => isAnalyzing(item.asset) || item.trades === null)) return null;
  const trades = done.reduce((sum, item) => sum + (newTradeCount(item.asset, item.trades) || 0), 0);
  const matched = done.reduce((sum, item) => sum + matchedRows(item.asset), 0);
  const conflicts = done.reduce((sum, item) => sum + conflictCount((item.trades || []).filter((t) => t.asset_id === item.asset.id)), 0);
  const skipped = done.reduce((sum, item) => sum + skippedRows(item.asset), 0);
  const undated = done.filter((item) => !(Array.isArray(item.asset.dates) && item.asset.dates.length)).length;
  const failed = done.filter((item) => (analysisOf(item.asset) || {}).state === 'failed').length;
  const unread = done.filter((item) => {
    const a = analysisOf(item.asset);
    return !a || a.state === 'skipped';
  }).length;
  const errors = items.filter((item) => item.state === 'error').length;
  const review = [...new Set(done.filter((item) => needsReview(item.asset, item.trades)).map((item) => item.asset.id))];
  let title;
  if (trades > 0) title = `캡처 ${groupDigits(done.length)}장에서 거래 ${groupDigits(trades)}건을 찾았습니다`;
  else if (matched > 0) title = `캡처 ${groupDigits(done.length)}장을 올렸습니다. 새 거래는 없습니다`;
  else title = `캡처 ${groupDigits(done.length)}장을 올렸습니다`;
  const lines = [];
  if (matched) lines.push(`이미 있는 거래 ${groupDigits(matched)}건과 같습니다(두 번 세지 않았습니다).`);
  if (conflicts) lines.push(`값이 다른 같은 날 거래 ${groupDigits(conflicts)}건 — 확인 화면에서 고르세요.`);
  if (trades === 0 && matched === 0 && unread < done.length) lines.push('읽은 거래는 없습니다.');
  if (skipped) lines.push(`읽지 못한 거래 행 ${groupDigits(skipped)}개 — 확인 화면에서 직접 입력하세요.`);
  if (undated) lines.push(`날짜를 못 찾은 캡처 ${groupDigits(undated)}장`);
  if (failed) lines.push(`읽지 못한 캡처 ${groupDigits(failed)}장`);
  if (unread) lines.push(`자동 인식을 쓰지 않은 캡처 ${groupDigits(unread)}장`);
  if (errors) lines.push(`올리지 못한 사진 ${groupDigits(errors)}장`);
  return { key: done.map((item) => item.asset.id).join(','), title, lines, review };
}

let announcedKey = '';

function renderResult() {
  if (!ui) return;
  const s = batchSummary();
  ui.result.hidden = !s;
  if (!s) return;
  // replaceChildren에 null을 넘기면 "null" 글자가 들어가므로 h()로 감싸 빈 값을 거른다.
  ui.result.replaceChildren(
    h('p', { class: 'section-title result-title', role: 'status' }, s.title),
    h('ul', { class: 'result-lines', hidden: !s.lines.length }, s.lines.map((line) => h('li', null, line))),
    s.review.length
      ? h(
          'a',
          { class: 'btn btn-primary btn-block btn-large result-review', href: reviewHash(s.review) },
          icon('checkCircle', { size: 22 }),
          `확인하기 (${groupDigits(s.review.length)}장)`,
        )
      : h('p', { class: 'done-note' }, icon('checkCircle', { size: 18 }), '확인할 것이 없습니다.'),
  );
  // 묶음이 막 끝났는데 다른 화면에 있으면 알림으로 알린다(한 묶음에 한 번).
  if (s.key !== announcedKey) {
    announcedKey = s.key;
    if (!uploadVisible()) toast(s.title, s.review.length ? { action: { label: '확인하기', href: reviewHash(s.review) } } : {});
  }
}

function notify() {
  const counts = uploadCounts();
  if (ui) {
    const parts = [];
    if (counts.waiting) parts.push(`대기 ${counts.waiting}`);
    if (counts.uploading) parts.push(`올리는 중 ${counts.uploading}`);
    const reading = items.filter((item) => stored(item) && stageOf(item) === 'read').length;
    if (reading) parts.push(`읽는 중 ${reading}`);
    const finished = items.filter((item) => stored(item) && stageOf(item) === 'done').length;
    if (finished) parts.push(`끝 ${finished}`);
    if (counts.duplicate) parts.push(`그중 이미 있던 사진 ${counts.duplicate}`);
    if (counts.error) parts.push(`오류 ${counts.error}`);
    ui.summary.textContent = items.length ? parts.join(' · ') : '아직 고른 사진이 없습니다.';
    renderResult();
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
      lastModified: item.lastModified,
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
  if (stored(item)) {
    // 미리보기(원본 크기 blob)를 서버 썸네일로 바꿔 메모리를 돌려준다.
    item.els.thumb.classList.remove('is-broken');
    item.els.thumb.src = thumbUrl(item.asset);
    releasePreview(item);
  }
  updateRow(item);
  if (paused) refreshWaiting();
  if (item.state === 'done') bumpData();
  watch(item);
  // 인식을 쓰지 않았거나(꺼짐) 이미 있던 사진이면 바로 결과를 받는다.
  if (stored(item) && !isAnalyzing(item.asset)) loadTrades(item);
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
  unwatch(item);
  releasePreview(item);
  item.row.remove();
  resume();
}

function addFiles(fileList, { fileTimestamp = true } = {}) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  const meta = commonMeta();
  for (const file of files) {
    seq += 1;
    const item = {
      id: seq,
      file,
      // 붙여넣기 이미지의 생성 시각을 촬영·파일 수정 시각으로 쓰지 않는다.
      lastModified: fileTimestamp ? file.lastModified : null,
      meta,
      state: 'waiting',
      progress: 0,
      message: '',
      final: false,
      removed: false,
      confirmed: false,
      asset: null,
      trades: null, // 인식이 끝난 뒤 읽은 거래
      loadingTrades: false,
      xhr: null,
      form: null,
      previewUrl: null,
      watchSince: 0,
      watchNote: '',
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
  // 화면에는 '사진 선택' 단추만 보이고, 파일 칸은 숨겨 둔 채 단추가 연다(1px 칸이 누르는 대상으로 잡히지 않게 display:none).
  const fileInput = h('input', {
    type: 'file',
    accept: 'image/jpeg,image/png,image/webp',
    multiple: true,
    hidden: true,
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
    { class: 'filters' },
    h('summary', { class: 'filters-summary' }, '함께 넣을 정보 (선택)'),
    h(
      'p',
      { class: 'hint' },
      '여기에 넣은 날짜·종목·태그를 지금부터 고르는 사진에 같이 저장합니다. 이미 등록된 사진에는 적용하지 않습니다. 자동 인식은 여기서 비워 둔 항목만 채웁니다.',
    ),
    dates.el,
    instruments.el,
    tags.el,
  );

  const ocr = h('p', { class: 'hint ocr-line', role: 'status' });
  const drop = h(
    'div',
    { class: 'dropzone' },
    h('span', { class: 'drop-icon', 'aria-hidden': 'true' }, icon('image', { size: 28 })),
    pickBtn,
    fileInput,
    h('p', { class: 'hint' }, '여러 장을 한 번에 고를 수 있습니다. JPEG·PNG·WebP, 한 장에 15MB까지.'),
    ocr,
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
  const result = h('section', { class: 'card upload-result', 'aria-label': '올린 결과', hidden: true });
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

  const root = h(
    'section',
    { class: 'view' },
    h('header', { class: 'view-head' }, h('h1', { class: 'view-title' }, '캡처 올리기')),
    // 끝난 묶음의 요약은 맨 위에: 다음에 할 일(확인하기)이 먼저 보이게.
    result,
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
  );
  ui = { root, summary, result, notice, list, retryAllBtn, clearBtn, common, dates, instruments, tags, ocr };

  container.replaceChildren(root);
  notify();
}

let ocrToken = 0;

/**
 * 올리기 화면을 보여 줄 때 부른다. 자동 인식을 쓸 수 있는지 한 줄로 알린다.
 * 구버전 서버(엔드포인트 없음)나 오류면 아무것도 보이지 않는다.
 */
export async function showUploadScreen() {
  if (!ui) return;
  ocrToken += 1;
  const token = ocrToken;
  // 다른 화면에 있는 동안 늘려 둔 간격을 줄인다.
  if (watching.length && !paused) {
    watchDelay = WATCH_FIRST;
    if (watchTimer) {
      clearTimeout(watchTimer);
      watchTimer = null;
    }
    scheduleWatch();
  }
  let status;
  try {
    status = await api.analysisStatus();
  } catch {
    status = null;
  }
  if (token !== ocrToken || !ui) return;
  let text = '';
  if (status && status.enabled === false) {
    const reason = typeof status.reason === 'string' && status.reason.trim() ? ` (${status.reason.trim()})` : '';
    text = `자동 인식을 쓸 수 없습니다${reason}. 사진은 그대로 올라가고, 정보는 직접 입력하면 됩니다.`;
  } else if (status && status.enabled === true) {
    text = '올리면 서버에서 글자를 읽어 날짜·종목·유형을 자동으로 채웁니다. 사진은 외부로 보내지 않습니다.';
  }
  ui.ocr.textContent = text;
  ui.ocr.classList.toggle('is-off', Boolean(status && status.enabled === false));
}

/** 다시 로그인한 뒤: 멈췄던 대기열을 이어서 올리고, 인식 결과도 다시 읽는다. */
export function resumeUploads() {
  paused = false;
  refreshWaiting();
  resume();
  watchDelay = WATCH_FIRST;
  scheduleWatch();
  for (const item of items) loadTrades(item);
}

/** 끌어다 놓기·붙여넣기·공유로 받은 파일을 대기열에 넣는다(함께 넣을 정보 칸의 값도 같이 저장). */
export function addUploadFiles(files, options) {
  if (!ui) return 0;
  const list = Array.from(files || []);
  addFiles(list, options);
  return list.length;
}

/** 로그아웃할 때: 대기열을 모두 비운다. */
export function clearUploads() {
  stopWatching();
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
    ui.ocr.textContent = '';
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
