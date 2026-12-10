// 계약 0.24.9: 원본 사진의 contain 크기·최소 배율·공통 진입점. node tests/check_viewer_fit.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const read = (file) => readFileSync(new URL(`../web/${file}`, import.meta.url), 'utf8');
const source = read('view-asset.js');
const fitSource = source.match(/export function fitViewerSize\([\s\S]*?\n\}/)[0].replace('export ', '');
const fit = runInNewContext(`${fitSource}; fitViewerSize`);
for (const [width, height, aw, ah, expectedWidth, expectedHeight] of [
  [1080, 6000, 360, 600, 108, 600],
  [2400, 1080, 360, 600, 360, 162],
  [1000, 1000, 360, 600, 360, 360],
  [1080, 6000, 760, 180, 32.4, 180],
  [100, 200, 411, 650, 325, 650],
]) {
  const result = fit(width, height, aw, ah);
  assert.ok(Math.abs(result.width - expectedWidth) < 0.01);
  assert.ok(Math.abs(result.height - expectedHeight) < 0.01);
  assert.ok(result.width <= aw + 0.01 && result.height <= ah + 0.01);
  assert.ok(Math.abs(result.width / result.height - width / height) < 0.0001, '종횡비 유지');
}
for (const args of [[0, 1, 360, 600], [1, -1, 360, 600], [1, 1, 0, 600], [Infinity, 1, 360, 600], [undefined, 1, 360, 600]]) {
  assert.equal(fit(...args), null, '로딩 전·숨겨진 영역의 잘못된 크기는 사용하지 않음');
}
assert.match(source, /let zoom = 1/);
assert.match(source, /zoom = Math.max\(fitScale, Math.min\(4, next\)\)/);
assert.match(source, /outBtn.disabled = atFit/);
assert.match(source, /atFit \? '화면 맞춤'/);
assert.match(source, /fitted.width \* zoom \/ fitScale/, '기존 화면 가로 폭 기준 배율 유지');
assert.match(source, /const ZOOM_STEPS = \[1.5, 2, 3, 4\]/);
assert.doesNotMatch(source, /img.addEventListener\('click'/, '한 번 누르기는 확대하지 않음');
for (const name of ['dblclick', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel']) assert.ok(source.includes(`addEventListener('${name}'`));
assert.match(source, /img.addEventListener\('load', refit\)/);
assert.match(source, /if \(atFit\) refit\(\)/);
assert.match(source, /observer.disconnect\(\)/);
assert.match(source, /window.removeEventListener\('resize', onResize\)/);
assert.match(source, /img.width = /);
assert.match(source, /img.height = /);
assert.doesNotMatch(source, /\.style\.|style:/, 'CSP에 맞춰 HTML 크기 속성 사용');
assert.match(read('view-review.js'), /import \{ openViewer \} from '\.\/view-asset.js'/);
const css = read('styles.css');
assert.match(css, /\.viewer\s*\{[^}]*padding: 0 0 env\(safe-area-inset-bottom\)/);
assert.match(css, /\.viewer-stage\s*\{[^}]*min-height: 0/);
assert.match(css, /\.viewer-img\s*\{[^}]*object-fit: contain/);
assert.doesNotMatch(css, /\.viewer-img\.z1\s*\{[^}]*width: 100%/);
console.log('OK: 사진 contain·종횡비·최소 배율·제스처·크기 변경·공통 보기');
