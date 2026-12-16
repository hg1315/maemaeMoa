// 계약 0.27.1: 공통 메뉴의 DOM·Tab 순서, 노트 활성 탭·뒤로가기, 생성 버튼. node tests/check_home_navigation.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const read = (file) => readFileSync(new URL(`../web/${file}`, import.meta.url), 'utf8');
const html = read('index.html');
const navs = [...html.matchAll(/<nav\b[^>]*class="tabbar"[^>]*>([\s\S]*?)<\/nav>/g)];
assert.equal(navs.length, 1, '하단·넓은 화면 메뉴는 한 곳에서 생성');
const links = [...navs[0][1].matchAll(/<a\b([^>]+)>([\s\S]*?)<\/a>/g)];
assert.deepEqual(links.map((link) => link[1].match(/href="([^"]+)"/)[1]), ['#/home', '#/calendar', '#/notes', '#/instruments', '#/upload']);
assert.deepEqual(links.slice(0, 4).map((link) => link[1].match(/data-tab="([^"]+)"/)[1]), ['home', 'calendar', 'notes', 'instruments']);
assert.match(links[2][2], /<span>노트<\/span>/);
assert.match(links[2][2], /M3 7h4M3 12h4M3 17h4M10 8h6M10 12h6M10 16h3/);
assert.match(links[4][1], /id="record-link"/);
assert.match(links[4][1], /aria-label="기록하기"/);
assert.match(links[4][2], /id="upload-badge" hidden/);
assert.doesNotMatch(navs[0][0], /tabindex=/, '기본 DOM 순서대로 Tab 이동');
assert.match(navs[0][0], /aria-label="주요 화면"/);
assert.match(html, /viewport-fit=cover/);
const css = read('styles.css');
const tabbar = css.match(/\.tabbar\s*\{([^}]+)\}/)[1];
const plus = css.match(/\.tab-plus\s*\{([^}]+)\}/)[1];
assert.match(tabbar, /grid-template-columns:\s*repeat\(4, minmax\(0, 1fr\)\) auto/);
assert.match(tabbar, /bottom:\s*calc\(var\(--s3\) \+ env\(safe-area-inset-bottom\)\)/);
assert.match(plus, /justify-self:\s*end/);
assert.match(plus, /width:\s*52px/);
assert.match(plus, /height:\s*52px/);
assert.match(plus, /background:\s*var\(--accent\)/);
assert.match(plus, /color:\s*var\(--on-accent\)/);
assert.doesNotMatch(css, /\.tab-plus\s*\{[^}]*\border:/, '시각 순서와 DOM 순서 일치');

// 기존 생성 이벤트를 격리 실행하여 클릭이 시트를 한 번 열고 링크의 기본 이동을 막는지 확인한다.
const app = read('app.js');
const binding = app.match(/els\.recordLink\.addEventListener\('click',[\s\S]*?\n  \}\);/)[0];
let callback, opened = 0, prevented = 0;
runInNewContext(binding, { els: { recordLink: { addEventListener: (_, fn) => { callback = fn; } } }, openRecordChooser: () => { opened += 1; } });
callback({ button: 0, preventDefault: () => { prevented += 1; } });
assert.equal(opened, 1);
assert.equal(prevented, 1);
callback({ button: 0, ctrlKey: true, preventDefault: () => { prevented += 1; } });
assert.equal(opened, 1, '보조 키를 누른 기본 링크 동작 유지');

// 실제 공통 내비게이션을 격리 실행: 노트가 홈과 독립해서 선택되고 다른 탭처럼 방문 주소를 기억한다.
const tabNames = ['home', 'calendar', 'notes', 'instruments'];
const element = (name) => ({ dataset: { tab: name }, attrs: {}, events: {},
  setAttribute(key, value) { this.attrs[key] = value; }, removeAttribute(key) { delete this.attrs[key]; },
  addEventListener(type, fn) { this.events[type] = fn; },
});
const tabs = tabNames.map(element), routes = [];
let currentRoute = 'home';
const sandbox = { els: { tabs, recordLink: element(), settingsLink: element() },
  activeTab: 'home', shown: 'main', lastTabHash: {}, location: { hash: '#/notes' },
  parseHash: () => ({ name: currentRoute }), ctx: { go: (hash) => routes.push(hash) },
  lastNav: { key: '/home', name: 'home', root: true },
};
const declarations = app.match(/const TAB_NAMES = [^;]+;/)[0] + app.match(/const TAB_OF = [^;]+;/)[0];
const fn = (name) => app.match(new RegExp(`function ${name}\\([^]*?\\n\\}`))[0];
runInNewContext(`${declarations}\n${['updateNav', 'rememberTab', 'isSubScreen', 'isRootTab', 'navKind'].map(fn).join('\n')}
  this.nav = { updateNav, rememberTab, isSubScreen, isRootTab, navKind };`, sandbox);
for (const name of tabNames) {
  sandbox.nav.updateNav(name);
  assert.deepEqual(tabs.filter((tab) => tab.attrs['aria-current'] === 'page').map((tab) => tab.dataset.tab), [name]);
}
sandbox.nav.updateNav('journal');
assert.equal(tabs[0].attrs['aria-current'], 'page', '시장 일지는 계속 홈 하위 화면');
sandbox.shown = 'upload'; sandbox.nav.updateNav('notes');
assert.equal(tabs.some((tab) => tab.attrs['aria-current']), false);
assert.equal(sandbox.els.recordLink.attrs['aria-current'], 'page');
sandbox.shown = 'main';
assert.equal(sandbox.nav.isSubScreen({ name: 'notes', args: [] }, 'main'), false);
assert.equal(sandbox.nav.isRootTab({ name: 'notes', args: [] }), true);
assert.equal(sandbox.nav.navKind({ key: '/notes', name: 'notes', args: [] }, 'back'), 'tab', '뒤로가기도 공통 탭 전환을 따른다');
sandbox.location.hash = '#/notes'; sandbox.nav.rememberTab('notes');
assert.equal(sandbox.lastTabHash.notes, '#/notes');
assert.equal(sandbox.lastTabHash.home, undefined, '노트 방문으로 홈 주소를 덮지 않는다');
const tabBinding = app.match(/for \(const tab of els\.tabs\) \{\s*tab\.addEventListener\('click',[^]*?\n  \}/)[0];
runInNewContext(tabBinding, sandbox);
tabs[2].events.click({ button: 0, preventDefault() {} });
assert.deepEqual(routes, ['#/notes']);
sandbox.lastTabHash.notes = '#/notes?keep=1';
tabs[2].events.click({ button: 0, preventDefault() {} });
assert.equal(routes.at(-1), '#/notes?keep=1');
currentRoute = 'notes'; sandbox.activeTab = 'notes';
tabs[2].events.click({ button: 0, preventDefault() {} });
assert.equal(routes.at(-1), '#/notes', '현재 노트 탭을 다시 누르면 처음으로');
const before = routes.length;
tabs[2].events.click({ button: 0, ctrlKey: true });
assert.equal(routes.length, before);
assert.equal((read('view-dashboard.js').match(/href:\s*'#\/notes'/g) || []).length, 1);
assert.match(read('view-help.js'), /하단 노트 탭/);
assert.match(read('sw.js'), /moa-shell-v82/);
console.log('OK: 하단 4탭 순서·노트 활성 탭·방문 기억·뒤로가기·안전영역·생성 동작');
