// 계약 0.24.9: 공통 메뉴의 DOM·Tab 순서, 생성 버튼. node tests/check_home_navigation.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const read = (file) => readFileSync(new URL(`../web/${file}`, import.meta.url), 'utf8');
const html = read('index.html');
const navs = [...html.matchAll(/<nav\b[^>]*class="tabbar"[^>]*>([\s\S]*?)<\/nav>/g)];
assert.equal(navs.length, 1, '하단·넓은 화면 메뉴는 한 곳에서 생성');
const links = [...navs[0][1].matchAll(/<a\b([^>]+)>([\s\S]*?)<\/a>/g)];
assert.deepEqual(links.map((link) => link[1].match(/href="([^"]+)"/)[1]), ['#/home', '#/calendar', '#/instruments', '#/upload']);
assert.deepEqual(links.slice(0, 3).map((link) => link[1].match(/data-tab="([^"]+)"/)[1]), ['home', 'calendar', 'instruments']);
assert.match(links[3][1], /id="record-link"/);
assert.match(links[3][1], /aria-label="기록하기"/);
assert.match(links[3][2], /id="upload-badge" hidden/);
assert.doesNotMatch(navs[0][0], /tabindex=/, '기본 DOM 순서대로 Tab 이동');
assert.match(navs[0][0], /aria-label="주요 화면"/);
assert.match(html, /viewport-fit=cover/);
const css = read('styles.css');
const tabbar = css.match(/\.tabbar\s*\{([^}]+)\}/)[1];
const plus = css.match(/\.tab-plus\s*\{([^}]+)\}/)[1];
assert.match(tabbar, /grid-template-columns:\s*repeat\(3, minmax\(0, 1fr\)\) auto/);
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

console.log('OK: 하단 메뉴 순서·안전영역·생성 동작');
