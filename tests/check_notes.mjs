// 계약 0.27.0: 매매 노트 카드·편집·검색·정렬 유지·진입점. 실제 자료·브라우저 없이 실행한다.
// node --experimental-vm-modules tests/check_notes.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SourceTextModule, SyntheticModule } from 'node:vm';
import * as dates from '../web/dates.js';
import * as format from '../web/format.js';

class Element {
  constructor(tag, props = {}, children = []) {
    this.tag = tag; this.props = { ...props }; this.children = children.flat(Infinity).filter((v) => v != null);
    this.id = props?.id; this.value = props?.value ?? ''; this.hidden = Boolean(props?.hidden); this.rows = props?.rows || 0;
    this.isConnected = true; this.events = {}; this.scrollTop = 0;
    for (const [key, value] of Object.entries(props || {})) if (key.startsWith('on')) this.addEventListener(key.slice(2), value);
  }
  get textContent() { return this.text ?? this.children.map((v) => v instanceof Element ? v.textContent : String(v)).join(''); }
  set textContent(value) { this.text = value; }
  get scrollHeight() { return Math.max(this.rows, this.value.split('\n').length) * 24 + 24; }
  setAttribute(key, value) { this.props[key] = String(value); }
  getAttribute(key) { return this.props[key] ?? null; }
  removeAttribute(key) { delete this.props[key]; }
  replaceChildren(...children) { this.children = children.map((v) => v instanceof Element ? v : String(v)); }
  addEventListener(key, fn) { (this.events[key] ||= []).push(fn); }
  focus() { focused = this; }
  async emit(key, patch = {}) { for (const fn of this.events[key] || []) await fn({ preventDefault() {}, cancelable: true, ...patch }); }
}
function find(root, predicate) {
  if (!(root instanceof Element)) return null;
  if (predicate(root)) return root;
  for (const child of root.children) { const found = find(child, predicate); if (found) return found; }
  return null;
}
const h = (tag, props, ...children) => new Element(tag, props, children);
let active, options, focused, serial = 0, saveError, deleteError, savePending;
let confirmAnswer = true, bumped = 0, listError = false;
const requests = [], confirms = [], toasts = [], vibrations = [], timers = new Map();
const fixture = (n, color = 'default') => ({ id: `note-${n}`, title: `연습 노트 ${n}`, body: '진입 조건\n확인하고 기록하기',
  color, pinned: n === 0, created_at: '2026-01-01T01:00:00Z', updated_at: '2026-01-02T01:00:00Z' });
let all = [];
const api = {
  async createNote(body) { requests.push(['create', body]); if (saveError) throw saveError; if (savePending) await savePending; return { ...fixture('new'), ...body }; },
  async patchNote(id, body) { requests.push(['patch', id, body]); if (saveError) throw saveError; return { ...fixture(id), ...body }; },
  async deleteNote(id) { requests.push(['delete', id]); if (deleteError) throw deleteError; return { ok: true }; },
  async listNotes(query) { requests.push(['list', query]); if (listError) throw Error('연결 실패');
    const result = all.filter((n) => `${n.title}\n${n.body}`.includes(query.q));
    return { items: result.slice(query.offset, query.offset + query.limit), total: result.length }; },
};
const noop = () => {};
const savedGlobals = { window: globalThis.window, requestAnimationFrame: globalThis.requestAnimationFrame,
  getComputedStyle: globalThis.getComputedStyle, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
Object.assign(globalThis, {
  window: { addEventListener: noop, removeEventListener: noop }, requestAnimationFrame: (fn) => fn(),
  getComputedStyle: () => ({ lineHeight: '24px', paddingTop: '12px', paddingBottom: '12px' }),
  setTimeout: (fn) => { const id = ++serial; timers.set(id, fn); return id; }, clearTimeout: (id) => timers.delete(id),
});
const flushTimers = async () => { const jobs = [...timers.values()]; timers.clear(); for (const fn of jobs) await fn(); for (let i = 0; i < 10; i += 1) await Promise.resolve(); };
const modules = {
  './dom.js': { h, uid: () => `id-${++serial}` }, './api.js': { api }, './state.js': { bumpData: () => bumped++ },
  './components.js': {
    openModal(dialog, opts) { active = dialog; options = opts; return () => { active = null; opts.onClose?.(); }; },
    focusSheetStart: noop, toast: (...args) => toasts.push(args), vibrate: (pattern) => vibrations.push(pattern),
    confirmDialog: async (args) => { confirms.push(args); return confirmAnswer; },
  },
  './dates.js': dates, './format.js': format, './icons.js': { icon: (name) => h('svg', { 'data-icon': name }) },
};
const source = new SourceTextModule(readFileSync(new URL('../web/view-notes.js', import.meta.url), 'utf8'));
await source.link(async (specifier) => {
  const exports = modules[specifier]; assert.ok(exports, specifier);
  return new SyntheticModule(Object.keys(exports), function () { for (const [key, value] of Object.entries(exports)) this.setExport(key, value); });
});
try {
  await source.evaluate();
  const { NOTE_COLORS, noteCard, openNoteDialog, renderNotes } = source.namespace;
  assert.equal(NOTE_COLORS.length, 8);
  let opened;
  const malicious = { ...fixture(0, 'bad key'), title: '<img onerror=실행>', body: '<script>문자 그대로</script>\n본문' };
  const card = noteCard(malicious, (n) => opened = n);
  assert.ok(card.textContent.includes(malicious.title)); assert.ok(card.textContent.includes(malicious.body));
  const cardButton = find(card, (n) => n.tag === 'button');
  assert.equal(cardButton.props.class, 'note-card note-color-default');
  for (const id of cardButton.getAttribute('aria-describedby').split(' ')) assert.ok(find(card, (n) => n.id === id));
  assert.ok(card.textContent.includes('고정')); await cardButton.emit('click'); assert.equal(opened, malicious);
  assert.equal(find(card, (n) => n.tag === 'script'), null, '사용자 글자를 HTML로 파싱하지 않는다');
  const field = (name) => find(active, (n) => n.props['data-field'] === name);
  const input = (name) => find(field(name), (n) => n.tag === 'input' || n.tag === 'textarea');
  const button = (text) => find(active, (n) => n.tag === 'button' && n.textContent === text);
  const form = () => find(active, (n) => n.tag === 'form');
  const radios = () => find(active, (n) => n.props.role === 'radiogroup').children;
  const pin = () => find(active, (n) => n.props.role === 'switch');
  let saved;
  openNoteDialog({ onSaved: (n) => saved = n });
  await form().emit('submit'); assert.equal(requests.length, 0); assert.equal(input('title').getAttribute('aria-invalid'), 'true');
  for (const [key, value] of [
    ['title', 'A\u0085B'], ['title', '\u0085AB'], ['title', 'AB\u0085'], ['title', '\tAB'], ['title', 'AB\n'],
    ['title', 'A\x00B'], ['title', 'A\x1fB'], ['title', 'A\x7fB'], ['title', 'A\x80B'], ['title', 'A\x9fB'],
    ['body', 'A\u0085B'], ['body', 'A\x01B'], ['body', 'A\x0bB'], ['body', 'A\x0cB'],
    ['body', 'A\x1fB'], ['body', 'A\x7fB'], ['body', 'A\x80B'], ['body', 'A\x9fB'],
  ]) {
    input('title').value = '원칙'; input('body').value = ''; input(key).value = value;
    await form().emit('submit');
    assert.equal(requests.length, 0, `${key}: 제어 문자를 저장 요청 전에 차단한다`);
    assert.equal(input(key).getAttribute('aria-invalid'), 'true');
  }
  input('body').value = '';
  input('title').value = '  나의 원칙  '; await input('title').emit('input');
  await input('title').emit('keydown', { key: 'Enter' }); assert.equal(focused, input('body'));
  input('body').value = '확인\n'.repeat(40); await input('body').emit('input'); assert.equal(input('body').rows, 30);
  await radios()[6].emit('click'); assert.equal(radios()[6].getAttribute('aria-checked'), 'true');
  await radios()[6].emit('keydown', { key: 'ArrowRight' }); assert.equal(focused, radios()[7]);
  assert.equal(radios().filter((r) => r.getAttribute('tabindex') === '0').length, 1);
  await pin().emit('click'); assert.equal(pin().getAttribute('aria-checked'), 'true');
  saveError = { message: '저장 연결 실패' }; await form().emit('submit');
  assert.ok(active); assert.equal(input('body').value, '확인\n'.repeat(40)); assert.equal(input('title').value, '  나의 원칙  ');
  assert.deepEqual(vibrations.at(-1), [15, 60, 15]);
  saveError = null;
  let finish; savePending = new Promise((resolve) => finish = resolve);
  const before = requests.length, saving = form().emit('submit');
  await form().emit('submit'); assert.equal(requests.length, before + 1, '중복 저장 차단');
  finish(); await saving; savePending = null;
  assert.equal(saved.title, '나의 원칙'); assert.equal(saved.color, 'pink'); assert.equal(saved.pinned, true);
  assert.equal(active, null); assert.equal(toasts.at(-1)[1].tone, 'success');

  openNoteDialog(); input('title').value = '초안'; confirmAnswer = false;
  await button('취소').emit('click'); assert.ok(active); assert.ok(confirms.at(-1).message.includes('저장하지 않은'));
  confirmAnswer = true; await button('취소').emit('click'); assert.equal(active, null);
  let removed;
  openNoteDialog({ note: fixture(1, 'blue'), onDeleted: (n) => removed = n });
  assert.equal(options.keepOpen(), false);
  confirmAnswer = false; const deleteBefore = requests.length;
  await button('노트 삭제').emit('click'); assert.equal(requests.length, deleteBefore);
  confirmAnswer = true; deleteError = Error('삭제 실패'); await button('노트 삭제').emit('click'); assert.ok(active);
  deleteError = null; await button('노트 삭제').emit('click'); assert.equal(removed.id, 'note-1'); assert.equal(active, null);
  assert.equal(confirms.at(-1).danger, true); assert.ok(bumped >= 2);

  const container = h('main'); let refreshed;
  const ctx = { back: noop, setRefresher: (fn) => refreshed = fn };
  all = Array.from({ length: 51 }, (_, n) => fixture(n));
  await renderNotes(container, {}, ctx);
  assert.equal(find(container, (n) => n.props['aria-label'] === '뒤로'), null, '독립 노트 탭에는 홈 복귀용 뒤로 단추가 없다');
  const grid = () => find(container, (n) => n.props.class === 'notes-grid');
  assert.equal(grid().children.length, 50);
  await find(container, (n) => n.tag === 'button' && n.textContent === '더 보기').emit('click');
  assert.equal(grid().children.length, 51); assert.equal(requests.at(-1)[1].offset, 50);
  const search = find(container, (n) => n.props.type === 'search'); search.value = '없는 말'; await search.emit('input'); await flushTimers();
  assert.equal(requests.at(-1)[1].q, '없는 말'); assert.ok(container.textContent.includes('검색 결과가 없습니다.'));
  assert.equal(find(container, (n) => n.props.class === 'card notes-empty').hidden, true);
  all = []; search.value = ''; await refreshed();
  assert.equal(find(container, (n) => n.props.class === 'card notes-empty').hidden, false);
  listError = true; await refreshed(); assert.ok(container.textContent.includes('연결 실패'));
  listError = false; await find(container, (n) => n.tag === 'button' && n.textContent === '다시 불러오기').emit('click');
  assert.equal(grid().children.length, 0);
} finally { Object.assign(globalThis, savedGlobals); }

const read = (name) => readFileSync(new URL(`../web/${name}`, import.meta.url), 'utf8');
const app = read('app.js'), dashboard = read('view-dashboard.js');
assert.match(app, /notes:\s*renderNotes/); assert.match(app, /TAB_NAMES\s*=\s*\['home', 'calendar', 'notes', 'instruments'\]/);
assert.equal((app.match(/'매매 노트 작성'/g) || []).length, 1);
assert.equal((dashboard.match(/href:\s*'#\/notes'/g) || []).length, 1);
assert.match(read('view-help.js'), /#\/notes/); assert.match(read('sw.js'), /moa-shell-v81/); assert.match(read('sw.js'), /\/static\/view-notes.js/);
const css = read('styles.css'); assert.match(css, /max-width:\s*399px/); assert.match(css, /grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/);
for (const key of ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink']) assert.ok(css.includes(`--note-${key}:`));
assert.ok(css.includes(":root[data-theme='dark']"));
console.log('OK: 매매 노트 카드·8색·고정·초안·저장·삭제·검색·쪽 나누기·진입점');
