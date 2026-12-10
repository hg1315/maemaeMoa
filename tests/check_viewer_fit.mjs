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

// 가로 화면에서 조금 확대한 긴 사진을 세로로 돌렸을 때의 실제 배율 보정 함수를 실행한다.
const controlsStart = source.indexOf('  function setZoom(');
const controls = source.slice(controlsStart, source.indexOf('  const close = openModal(', controlsStart));
function resizeViewer(initialWidth, initialHeight, initialZoom) {
  const asset = { width: 1080, height: 6000 };
  let left = 0, top = 0;
  const stage = {
    clientWidth: initialWidth, clientHeight: initialHeight,
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    get scrollLeft() { return left; },
    set scrollLeft(value) { left = Math.max(0, Math.min(Math.max(0, img.width - this.clientWidth), value)); },
    get scrollTop() { return top; },
    set scrollTop(value) { top = Math.max(0, Math.min(Math.max(0, img.height - this.clientHeight), value)); },
  };
  const img = {
    naturalWidth: asset.width, naturalHeight: asset.height,
    width: initialWidth * initialZoom, height: initialWidth * initialZoom * asset.height / asset.width,
    getBoundingClientRect() {
      return { left: Math.max(0, (stage.clientWidth - this.width) / 2) - left,
        top: Math.max(0, (stage.clientHeight - this.height) / 2) - top, width: this.width, height: this.height };
    },
  };
  const outBtn = {}, inBtn = {}, label = {};
  const resize = runInNewContext(`
    let zoom = initialZoom, atFit = false;
    let fitted = fitViewerSize(asset.width, asset.height, stage.clientWidth, stage.clientHeight);
    let fitScale = fitted.width / stage.clientWidth;
    ${controls}
    (width, height) => {
      stage.clientWidth = width; stage.clientHeight = height;
      onResize();
      return { zoom, atFit, fitScale };
    };
  `, { initialZoom, asset, stage, img, outBtn, inBtn, label, fitViewerSize: fit });
  return { resize, img, stage, outBtn, inBtn, label };
}
const belowFit = resizeViewer(800, 180, 0.08);
const corrected = belowFit.resize(360, 600);
assert.equal(corrected.atFit, true, '새 맞춤보다 작은 배율은 맞춤 상태로 복귀');
assert.equal(corrected.zoom, corrected.fitScale);
assert.equal(belowFit.label.textContent, '화면 맞춤');
assert.equal(belowFit.outBtn.disabled, true, '축소가 오히려 확대하지 않도록 비활성화');
assert.equal(belowFit.inBtn.disabled, false);
assert.equal(belowFit.img.width, 108);
assert.equal(belowFit.img.height, 600);
assert.equal(belowFit.stage.scrollLeft, 0);
assert.equal(belowFit.stage.scrollTop, 0);

for (const zoom of [0.5, 4]) {
  const aboveFit = resizeViewer(360, 600, zoom);
  const kept = aboveFit.resize(800, 180);
  assert.equal(kept.zoom, zoom, '새 맞춤 이상이면 배율 유지');
  assert.equal(kept.atFit, false);
  assert.ok(Math.abs(aboveFit.img.width - 800 * zoom) <= 1, '새 창 너비와 배율로 갱신(정수 픽셀 내림은 1px까지 허용)');
  assert.ok(Math.abs(aboveFit.img.height - Math.floor(800 * zoom * 6000 / 1080)) <= 1);
  assert.equal(aboveFit.outBtn.disabled, false);
  assert.equal(aboveFit.inBtn.disabled, zoom === 4, '최대 배율의 확대 단추 상태 유지');
  assert.ok(aboveFit.stage.scrollTop <= aboveFit.img.height - 180, '스크롤은 새 이미지 범위 안');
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
