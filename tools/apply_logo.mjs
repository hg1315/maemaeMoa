// 고른 로고 시안(SVG) 하나로 앱의 아이콘을 한 번에 만든다.
//
// 사용: node tools/apply_logo.mjs <로고.svg> [--small <작은 크기용.svg>] [--tiny <16px용.svg>] [--root <폴더>]
//   --small: 24~48px용 단순화 판(파비콘 32·48px, 구형 런처 48·72px). 없으면 큰 판을 쓴다.
//   --tiny: 16px 전용 판(파비콘 16px). 없으면 --small, 그것도 없으면 큰 판.
//   --root를 주면 그 폴더 아래에 저장소와 같은 경로로 쓴다(미리 보기). 없으면 이 저장소에 쓴다.
//
// 시안 SVG 규칙: viewBox="0 0 512 512", 첫 그림이 둥근 타일 <rect width="512" height="512" rx=".." fill="#rrggbb"/>.
// 그 위의 그림(네모·동그라미·틈 마스크 등)은 무엇이든 된다. docs/design/logo-v2/의 시안이 이 모양이다.
//
// 만드는 것(--root 기준 경로)
//   web/icons/logo.svg               큰 판 그대로(앱 화면의 로고)
//   web/icons/logo-small.svg, logo-16.svg   작은 크기용 판(--small, --tiny를 줬을 때)
//   web/icons/logo-maskable.svg      타일을 끝까지 채우고 그림을 안전 영역(지름 80%) 안으로 줄인 것
//   web/icons/icon-192.png, icon-512.png                 둥근 타일(투명 모서리)
//   web/icons/icon-maskable-192.png, icon-maskable-512.png
//   web/favicon.ico                  16(--tiny)·32·48(--small)px을 크기마다 따로 렌더해 담는다
//   web/apple-touch-icon.png         180px, maskable과 같은 그림(iOS가 모서리를 자른다)
//   android/app/src/main/res/mipmap-{m,h,xh,xxh,xxxh}dpi/
//     ic_launcher.png                구형 런처용(48dp, 둥근 타일)
//     ic_launcher_foreground.png     적응형 아이콘 전경(108dp, 투명 바탕, 그림은 안전 영역 지름 66dp 안)
//     ic_launcher_background.png     적응형 아이콘 배경(108dp, 타일 색)
//     ic_launcher_monochrome.png     테마 아이콘(안드로이드 13+)용 한 가지 색: 전경에서 타일 색 부분을 비운 모양
//   android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml   위 셋을 가리킨다
//   (예전 벡터 전경 drawable/ic_launcher_foreground.xml은 지운다)
//
// 렌더링은 tools/render_page.mjs(헤드리스 Edge), PNG·ICO 가공은 .venv의 Pillow.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RENDER = join(REPO, 'tools', 'render_page.mjs');
const PYTHON = [join(REPO, '.venv', 'Scripts', 'python.exe'), join(REPO, '.venv', 'bin', 'python')].find(existsSync) || 'python';

const MASKABLE_SCALE = 0.84; // 웹 maskable: 그림 전체가 지름 80% 원 안에 들어가는 한 이 배율(기존 아이콘과 같다)
const MASKABLE_SAFE = 0.4 * 512; // W3C maskable 안전 영역 반지름
const ANDROID_SCALE = 89.6 / 108; // 적응형 전경: 512 타일 → 108dp 중 89.6dp(기존 벡터와 같은 배율)가 최대
const ANDROID_SAFE = (33 / 54) * 256; // 안전 영역 지름 66dp(108dp 중) → 512 캔버스의 반지름
const DENSITIES = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };

function fail(message) {
  console.error(`apply_logo: ${message}`);
  process.exit(1);
}

const args = process.argv.slice(2);
let source = null;
let smallSource = null;
let tinySource = null;
let root = REPO;
const value = (i, flag) => resolve(args[i] ?? fail(`${flag} 뒤에 경로를 적어 주세요.`));
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--root') root = value(++i, '--root');
  else if (args[i] === '--small') smallSource = value(++i, '--small');
  else if (args[i] === '--tiny') tinySource = value(++i, '--tiny');
  else if (!source) source = resolve(args[i]);
  else fail(`알 수 없는 인자: ${args[i]}`);
}
if (!source) fail('사용: node tools/apply_logo.mjs <로고.svg> [--small <svg>] [--tiny <svg>] [--root <폴더>]');

const TILE = /<rect\s+width="512"\s+height="512"\s+rx="[\d.]+"\s+fill="(#[0-9a-fA-F]{6})"\s*\/>/;
function readLogo(path) {
  if (!existsSync(path)) fail(`로고 파일이 없습니다: ${path}`);
  const text = readFileSync(path, 'utf8');
  if (!/viewBox="0 0 512 512"/.test(text)) fail(`viewBox가 "0 0 512 512"가 아닙니다: ${path}`);
  const match = text.match(TILE);
  if (!match) fail(`타일 <rect width="512" height="512" rx=".." fill="#rrggbb"/>을 찾을 수 없습니다: ${path}`);
  return { text, tile: match[1].toLowerCase() };
}
const main = readLogo(source);
const small = smallSource ? readLogo(smallSource) : null;
const tiny = tinySource ? readLogo(tinySource) : null;
for (const extra of [small, tiny]) if (extra && extra.tile !== main.tile) fail('작은 크기용 판의 타일 색이 큰 판과 다릅니다.');
const svg = main.text;
const tileMatch = svg.match(TILE);
const tile = main.tile;
const openEnd = svg.indexOf('>', svg.indexOf('<svg')) + 1;
const open = svg.slice(0, openEnd);
const art = svg.slice(openEnd, svg.lastIndexOf('</svg>')).replace(tileMatch[0], '');
const scaled = (scale) => `<g transform="translate(256 256) scale(${scale.toFixed(4)}) translate(-256 -256)">${art}</g>`;

const work = mkdtempSync(join(tmpdir(), 'moa-logo-'));
const file = (name, text) => {
  const path = join(work, name);
  writeFileSync(path, text, 'utf8');
  return path;
};
function render(input, size, name) {
  // render_page.mjs는 고정 포트를 쓴다. 다른 세션이 잠깐 쓰고 있으면 실패하므로 몇 번 다시 시도한다.
  const output = join(work, name);
  let result;
  for (let attempt = 0; attempt < 6; attempt++) {
    result = spawnSync(process.execPath, [RENDER, input, output, String(size), String(size), 'transparent'], { encoding: 'utf8' });
    if (result.status === 0 && existsSync(output)) return output;
    spawnSync(process.execPath, ['-e', 'setTimeout(() => {}, 2000)']);
  }
  fail(`렌더링 실패(${name}): ${result.stderr || result.stdout}`);
}
function python(code, job) {
  const result = spawnSync(PYTHON, ['-', JSON.stringify(job)], { input: code, encoding: 'utf8' });
  if (result.status !== 0) fail(`Pillow 처리 실패: ${result.stderr}`);
  return JSON.parse(result.stdout);
}

// 그림이 중심에서 얼마나 멀리 가는지(512 좌표의 반지름)를 재서 안전 영역에 맞는 배율을 정한다.
const MEASURE = String.raw`
import json, math, sys
from PIL import Image
job = json.loads(sys.argv[1])
im = Image.open(job["art"]).convert("RGBA")
w, h = im.size
alpha = im.getchannel("A").load()
far = 0.0
for y in range(h):
    for x in range(w):
        if alpha[x, y] > 16:
            far = max(far, math.hypot(x + 0.5 - w / 2, y + 0.5 - h / 2))
print(json.dumps({"radius": far * 512 / w}))
`;

const BUILD = String.raw`
import json, os, sys
from PIL import Image
job = json.loads(sys.argv[1])
tile = tuple(int(job["tile"][i:i + 2], 16) for i in (1, 3, 5))
out = job["out"]
written = []

def save(image, rel, **options):
    path = os.path.join(job["root"], *rel.split("/"))
    os.makedirs(os.path.dirname(path), exist_ok=True)
    image.save(path, **options)
    written.append(rel)

def rgba(path):
    return Image.open(path).convert("RGBA")

def flat(path):
    """타일 색 바탕에 합친 RGB(모서리까지 채운 아이콘용)."""
    image = rgba(path)
    base = Image.new("RGBA", image.size, tile + (255,))
    return Image.alpha_composite(base, image).convert("RGB")

def monochrome(path):
    """전경에서 타일 색과 같은 부분(고리 안 등)을 비우고 흰색 한 가지로."""
    image = rgba(path)
    pixels = image.load()
    mono = Image.new("RGBA", image.size, (255, 255, 255, 0))
    target = mono.load()
    for y in range(image.height):
        for x in range(image.width):
            r, g, b, a = pixels[x, y]
            if a:
                distance = ((r - tile[0]) ** 2 + (g - tile[1]) ** 2 + (b - tile[2]) ** 2) ** 0.5
                target[x, y] = (255, 255, 255, round(a * min(1.0, distance / 120)))
    return mono

logo = job["logo"]
save(rgba(logo["192"]), "web/icons/icon-192.png")
save(rgba(logo["512"]), "web/icons/icon-512.png")
save(flat(job["maskable"]["192"]), "web/icons/icon-maskable-192.png")
save(flat(job["maskable"]["512"]), "web/icons/icon-maskable-512.png")
save(flat(job["maskable"]["180"]), "web/apple-touch-icon.png")
icons = [rgba(job["favicon"][str(size)]) for size in (48, 16, 32)]
save(icons[0], "web/favicon.ico", format="ICO", sizes=[(16, 16), (32, 32), (48, 48)], append_images=icons[1:])
res = "android/app/src/main/res"
for name, legacy in job["legacy"].items():
    save(rgba(legacy), f"{res}/mipmap-{name}/ic_launcher.png")
for name, fg in job["foreground"].items():
    image = rgba(fg)
    save(image, f"{res}/mipmap-{name}/ic_launcher_foreground.png")
    save(Image.new("RGB", image.size, tile), f"{res}/mipmap-{name}/ic_launcher_background.png")
    save(monochrome(fg), f"{res}/mipmap-{name}/ic_launcher_monochrome.png")
print(json.dumps({"written": written}))
`;

try {
  // 1. 안전 영역에 맞는 배율
  const artSvg = file('art.svg', `${open}${art}</svg>`);
  const radius = python(MEASURE, { art: render(artSvg, 512, 'art-512.png') }).radius;
  const maskableScale = Math.min(MASKABLE_SCALE, MASKABLE_SAFE / radius);
  const androidScale = Math.min(ANDROID_SCALE, ANDROID_SAFE / radius);

  // 2. 변형 SVG
  const note = (text) => `\n  <!-- ${text} (tools/apply_logo.mjs가 만듦) -->`;
  const maskableSvg = `${open}${note('홈 화면 아이콘용: 배경을 끝까지 채우고 그림은 안전 영역 안으로 줄였다')}\n  <rect width="512" height="512" fill="${tile}"/>\n  ${scaled(maskableScale)}\n</svg>\n`;
  const foregroundSvg = `${open}${note('안드로이드 적응형 아이콘 전경: 108dp 캔버스, 그림은 지름 66dp 안')}\n  ${scaled(androidScale)}\n</svg>\n`;
  const logoPath = file('logo.svg', svg);
  const maskablePath = file('logo-maskable.svg', maskableSvg);
  const foregroundPath = file('foreground.svg', foregroundSvg);

  // 3. 렌더링(크기마다 따로 그려 작은 크기도 또렷하게)
  const logo = {};
  for (const size of [96, 144, 192, 512]) logo[size] = render(logoPath, size, `logo-${size}.png`);
  const smallPath = small ? file('logo-small.svg', small.text) : logoPath;
  const tinyPath = tiny ? file('logo-16.svg', tiny.text) : smallPath;
  for (const size of [32, 48, 72]) logo[size] = render(smallPath, size, `small-${size}.png`);
  const favicon = { 16: render(tinyPath, 16, 'tiny-16.png'), 32: logo[32], 48: logo[48] };
  const maskable = {};
  for (const size of [180, 192, 512]) maskable[size] = render(maskablePath, size, `maskable-${size}.png`);
  const legacy = {};
  const foreground = {};
  for (const [name, factor] of Object.entries(DENSITIES)) {
    legacy[name] = logo[48 * factor];
    foreground[name] = render(foregroundPath, 108 * factor, `foreground-${name}.png`);
  }

  // 4. 저장소(또는 --root)에 쓰기
  const target = (rel) => {
    const path = join(root, ...rel.split('/'));
    mkdirSync(dirname(path), { recursive: true });
    return path;
  };
  writeFileSync(target('web/icons/logo.svg'), svg, 'utf8');
  writeFileSync(target('web/icons/logo-maskable.svg'), maskableSvg, 'utf8');
  if (small) writeFileSync(target('web/icons/logo-small.svg'), small.text, 'utf8');
  if (tiny) writeFileSync(target('web/icons/logo-16.svg'), tiny.text, 'utf8');
  const { written } = python(BUILD, { tile, root, out: root, logo, maskable, legacy, foreground, favicon });
  const adaptive = 'android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml';
  writeFileSync(
    target(adaptive),
    `<?xml version="1.0" encoding="utf-8"?>
<!-- tools/apply_logo.mjs가 만든다. 손으로 고치지 말고 시안을 골라 다시 돌린다. -->
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@mipmap/ic_launcher_background" />
    <foreground android:drawable="@mipmap/ic_launcher_foreground" />
    <monochrome android:drawable="@mipmap/ic_launcher_monochrome" />
</adaptive-icon>
`,
    'utf8',
  );
  const oldVector = join(root, 'android', 'app', 'src', 'main', 'res', 'drawable', 'ic_launcher_foreground.xml');
  const removed = existsSync(oldVector);
  if (removed) rmSync(oldVector);

  console.log(`로고: ${source}${small ? ` | 작은 판: ${smallSource}` : ''}${tiny ? ` | 16px 판: ${tinySource}` : ''}`);
  console.log(`쓴 곳: ${root}`);
  console.log(`타일 색 ${tile} | 그림 반지름 ${radius.toFixed(1)}/256 | maskable 배율 ${maskableScale.toFixed(3)} | 안드로이드 전경 배율 ${androidScale.toFixed(3)}`);
  const svgs = ['web/icons/logo.svg', ...(small ? ['web/icons/logo-small.svg'] : []), ...(tiny ? ['web/icons/logo-16.svg'] : []),
    'web/icons/logo-maskable.svg'];
  for (const rel of [...svgs, ...written, adaptive]) console.log(`  ${rel}`);
  if (removed) console.log('  (지움) android/app/src/main/res/drawable/ic_launcher_foreground.xml');
} finally {
  rmSync(work, { recursive: true, force: true });
}
