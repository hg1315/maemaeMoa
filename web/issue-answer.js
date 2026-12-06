// 제보 답변을 보기 쉽게(계약 F36). 서버의 resolution은 평문이고, 화면에서만 문단·작은 제목·목록·화면 가는 길로 나눠 그린다.
// - 빈 줄로 문단을 나눈다. `- `로 시작하는 줄은 글머리 목록, `경로: `(옛 답변의 `사용법: `)로 시작하는 줄은 화면 가는 길.
// - 20자 이하이고 문장 부호로 끝나지 않는 한 줄 문단은 작은 제목.
// - 맨 앞의 `[0.16.1 반영]`은 버전 꼬리표로 떼어 낸다.
// 글은 모두 textContent로만 넣는다(HTML로 해석하지 않는다).

import { h } from './dom.js';
import { icon } from './icons.js';

const VERSION_TAG = /^\s*\[\s*v?(\d+\.\d+\.\d+)\s*반영\s*\]\s*/;
const VERSION_ONLY = /^v?(\d+\.\d+\.\d+)$/;
const PATH_START = /^(?:경로|사용법)\s*[:：]\s*/;
// 옛 답변은 한 줄 안에 '… 했습니다. 사용법: 홈 > 달력'처럼 길이 붙어 있기도 하다.
const PATH_INLINE = /\s(?:경로|사용법)\s*[:：]\s*(?=\S[^\n]*[>›])/;
const BULLET = /^\s*[-•·]\s+/;
const HEADING_MAX = 20;
const SENTENCE_END = /[.!?。…:;,)\]"'~、，．！？：]$/;
const PREVIEW_MAX = 40;

const STATUS_LINE = {
  done: { icon: 'checkCircle', cls: 'is-done', text: '반영했어요' },
  in_progress: { icon: 'refresh', cls: 'is-progress', text: '고치고 있어요' },
  question: { icon: 'report', cls: 'is-question', text: '확인이 필요해요. 아래에 답을 남겨 주세요' },
  open: { icon: 'eye', cls: 'is-open', text: '확인하기 전이에요' },
  wontfix: { icon: 'close', cls: 'is-wontfix', text: '이번에는 반영하지 않기로 했어요' },
};

function pathSteps(text) {
  return text
    .split(/\s*(?:>|›|＞)\s*/)
    .map((step) => step.trim())
    .filter(Boolean);
}

/** 한 줄을 글·목록·길로 나눈다. 옛 답변의 줄 중간 `사용법:`은 앞 글과 길 두 개로 쪼갠다. */
function lineParts(line) {
  if (BULLET.test(line)) return [{ type: 'item', text: line.replace(BULLET, '').trim() }];
  if (PATH_START.test(line)) {
    const steps = pathSteps(line.replace(PATH_START, ''));
    return steps.length ? [{ type: 'path', steps }] : [];
  }
  const inline = PATH_INLINE.exec(line);
  if (inline) {
    const before = line.slice(0, inline.index).trim();
    const steps = pathSteps(line.slice(inline.index + inline[0].length));
    if (steps.length >= 2) return [...(before ? [{ type: 'text', text: before }] : []), { type: 'path', steps }];
  }
  return [{ type: 'text', text: line.trim() }];
}

/**
 * 답변 글 → {version, blocks}. blocks: {type:'heading', text} | {type:'para', lines:[글]} | {type:'list', items:[글]}
 * | {type:'path', steps:[단계]}. 빈 글이면 blocks가 비어 있다.
 */
export function parseAnswer(raw) {
  let text = typeof raw === 'string' ? raw.replace(/\r\n?/g, '\n') : '';
  let version = '';
  const tag = VERSION_TAG.exec(text);
  if (tag) {
    version = tag[1];
    text = text.slice(tag[0].length);
  }
  const blocks = [];
  for (const chunk of text.split(/\n[ \t\u3000]*\n/)) {
    const lines = chunk.split('\n').map((line) => line.trim()).filter(Boolean);
    if (!lines.length) continue;
    if (lines.length === 1 && lines[0].length <= HEADING_MAX && !SENTENCE_END.test(lines[0]) && lineParts(lines[0])[0].type === 'text') {
      blocks.push({ type: 'heading', text: lines[0] });
      continue;
    }
    let current = null;
    for (const part of lines.flatMap(lineParts)) {
      if (part.type === 'path') {
        blocks.push(part);
        current = null;
        continue;
      }
      const type = part.type === 'item' ? 'list' : 'para';
      if (!current || current.type !== type) {
        current = type === 'list' ? { type, items: [] } : { type, lines: [] };
        blocks.push(current);
      }
      (type === 'list' ? current.items : current.lines).push(part.text);
    }
  }
  // 짧은 한 줄짜리 답변만 있으면 제목이 아니라 본문이다.
  if (blocks.length && blocks.every((block) => block.type === 'heading')) {
    return { version, blocks: [{ type: 'para', lines: blocks.map((block) => block.text) }] };
  }
  return { version, blocks };
}

/** 고친 버전: 답변 꼬리표가 먼저, 없으면 fixed_in이 버전 모양일 때만(커밋 해시는 쓰지 않는다). */
function versionOf(issue, parsed) {
  if (parsed.version) return parsed.version;
  const fixed = issue && typeof issue.fixed_in === 'string' ? VERSION_ONLY.exec(issue.fixed_in.trim()) : null;
  return fixed ? fixed[1] : '';
}

/** 목록 한 줄 미리보기: 첫 문단의 첫 줄(꼬리표·작은 제목 제외), 40자에서 `…`. 없으면 빈 문자열. */
export function answerPreview(raw) {
  const { blocks } = parseAnswer(raw);
  const first = blocks.find((block) => block.type === 'para' || block.type === 'list');
  if (!first) return '';
  const line = first.type === 'para' ? first.lines[0] : first.items[0];
  const chars = Array.from(line || '');
  return chars.length > PREVIEW_MAX ? `${chars.slice(0, PREVIEW_MAX).join('').trimEnd()}…` : chars.join('');
}

function pathNode(steps) {
  return h(
    'p',
    { class: 'answer-path', role: 'group', 'aria-label': `화면 가는 길: ${steps.join(', ')}` },
    steps.flatMap((step, i) => [
      i ? h('span', { class: 'answer-path-sep', 'aria-hidden': 'true' }, '›') : null,
      h('span', { class: 'answer-path-step', 'aria-hidden': 'true' }, step),
    ]),
  );
}

function blockNode(block) {
  if (block.type === 'heading') return h('h3', { class: 'answer-heading' }, block.text);
  if (block.type === 'list') return h('ul', { class: 'answer-list' }, block.items.map((item) => h('li', null, item)));
  if (block.type === 'path') return pathNode(block.steps);
  return h('p', { class: 'answer-para' }, block.lines.flatMap((line, i) => [i ? h('br') : null, line]));
}

/** 상태 한 줄(아이콘+글). 처리됨이면 고친 버전을 붙인다. */
export function answerStatusLine(status, version = '') {
  const info = STATUS_LINE[status] || STATUS_LINE.open;
  const text = status === 'done' && version ? `${info.text} · ${version}부터` : info.text;
  return h('p', { class: `answer-status ${info.cls}` }, h('span', { class: 'answer-status-icon', 'aria-hidden': 'true' }, icon(info.icon, { size: 18 })), text);
}

/** 제보 상세의 `답변` 카드. */
export function answerCard(issue) {
  const raw = typeof issue.resolution === 'string' ? issue.resolution : '';
  const parsed = parseAnswer(raw);
  const body = parsed.blocks.length
    ? h('div', { class: 'answer-body' }, parsed.blocks.map(blockNode))
    : h('p', { class: 'hint' }, '답변이 오면 여기에 보여요');
  return h(
    'section',
    { class: 'card detail-panel answer-card', 'aria-label': '답변' },
    h('h2', { class: 'section-title' }, '답변'),
    answerStatusLine(issue.status, versionOf(issue, parsed)),
    body,
  );
}
