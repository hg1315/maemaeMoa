// 열거값 한국어 이름과 표시용 변환.

export const KINDS = ['trade', 'holdings', 'profit', 'memo', 'other'];
export const SIDES = ['buy', 'sell', 'both', 'none'];
export const STATUSES = ['needs_review', 'confirmed'];

export const KIND_LABEL = {
  trade: '거래',
  holdings: '보유 현황',
  profit: '손익',
  memo: '메모',
  other: '기타',
};

export const SIDE_LABEL = {
  buy: '매수',
  sell: '매도',
  both: '매수·매도',
  none: '해당 없음',
};

export const STATUS_LABEL = {
  needs_review: '확인 필요',
  confirmed: '확인됨',
};

/** 종목·태그 이름: NFC, 앞뒤 공백 제거, 연속 공백 하나로(서버 정규화와 같은 규칙). */
export function normalizeName(value) {
  return String(value ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
}

/** 대소문자나 공백만 다른 이름을 같은 것으로 보기 위한 비교 키('KODEX 200' = 'kodex200'). */
export function foldName(value) {
  return normalizeName(value).replace(/\s+/g, '').toLowerCase();
}

// ---------- 거래 숫자 ----------
// 값은 캡처에 보인 그대로다. null은 '—'로 보이고 0으로 바꾸지 않는다.

export const TRADE_SIDE_LABEL = { buy: '매수', sell: '매도' };
export const NONE = '—';

export function isNum(n) {
  return typeof n === 'number' && Number.isFinite(n);
}

/** 정수의 천 단위 쉼표(부호 없이). */
export function groupDigits(n) {
  const abs = Math.abs(n);
  if (!Number.isInteger(abs)) return abs.toLocaleString('ko-KR');
  return String(abs).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** 1,523,000원 / null → — */
export function formatWon(n) {
  return isNum(n) ? `${n < 0 ? '-' : ''}${groupDigits(n)}원` : NONE;
}

/** 10주 / null → — */
export function formatShares(n) {
  return isNum(n) ? `${groupDigits(n)}주` : NONE;
}

export function formatCount(n, unit = '건') {
  return isNum(n) ? `${groupDigits(n)}${unit}` : NONE;
}

/** 실현손익: 이익 +·빨강, 손실 -·파랑, 0은 부호 없음, null은 —. {text, cls} */
export function formatPnl(n) {
  if (!isNum(n)) return { text: NONE, cls: 'pnl-none' };
  if (n > 0) return { text: `+${groupDigits(n)}원`, cls: 'pnl-plus' };
  if (n < 0) return { text: `-${groupDigits(n)}원`, cls: 'pnl-minus' };
  return { text: '0원', cls: 'pnl-zero' };
}

/** 비율(0.6667) → '66.7%'. signed면 '+3.21%'. null은 '—'. */
export function formatPercent(rate, digits = 1, signed = false) {
  if (!isNum(rate)) return NONE;
  const text = Math.abs(rate * 100).toFixed(digits);
  const sign = signed && rate > 0 ? '+' : rate < 0 ? '-' : '';
  return `${sign}${text}%`;
}

/** 손익과 수익률의 공통 표시. 수익률은 서버 계산값이며 모르면 괄호를 생략한다. */
export function pnlWithRate(pnl, rate = null) {
  const formatted = formatPnl(pnl);
  return { ...formatted, text: isNum(pnl) && isNum(rate) ? `${formatted.text} (${formatPercent(rate, 2, true)})` : formatted.text };
}

function roundFraction(numerator, denominator) {
  const magnitude = ((numerator < 0n ? -numerator : numerator) * 2n + denominator) / (denominator * 2n);
  return numerator < 0n ? -magnitude : magnitude;
}

/** 입력 중 금액·손익에서 서버와 같은 소수 넷째 자리까지 계산한다. 저장하지 않는다. */
export function tradeReturnRate(amount, pnl) {
  if (!Number.isSafeInteger(amount) || amount < 0 || !Number.isSafeInteger(pnl)) return null;
  const basis = BigInt(amount) - BigInt(pnl);
  return basis > 0n ? Number(roundFraction(BigInt(pnl) * 10000n, basis)) / 10000 : null;
}

/** 백분율 보조 입력 → 원 단위 손익. 정확한 분수로 계산하고 음수의 0.5도 0에서 먼 쪽으로 반올림한다. */
export function pnlFromRate(amount, percent) {
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount >= 1e13) return null;
  const text = String(percent).trim();
  if (text.length > 24 || !/^[+-]?(?:\d+(?:\.\d{0,6})?|\.\d{1,6})$/.test(text)) return null;
  const [whole, fraction = ''] = text.replace(/^[+-]/, '').split('.');
  const scale = 10n ** BigInt(fraction.length);
  const rate = BigInt(whole + fraction) * (text.startsWith('-') ? -1n : 1n);
  const denominator = 100n * scale + rate;
  if (denominator <= 0n) return null;
  const pnl = Number(roundFraction(BigInt(amount) * rate, denominator));
  return Number.isSafeInteger(pnl) && Math.abs(pnl) < 1e13 && amount - pnl > 0 ? pnl : null;
}

/** 배수(2.3456) → '2.35'. null은 '—'. */
export function formatRatio(n) {
  return isNum(n) ? n.toFixed(2) : NONE;
}

/** 부호 있는 금액의 색 class(이익 빨강·손실 파랑). */
export function signClass(n) {
  if (!isNum(n)) return 'pnl-none';
  return n > 0 ? 'pnl-plus' : n < 0 ? 'pnl-minus' : 'pnl-zero';
}

// 줄여 쓰기 단위: [이 값 미만이면, 나눌 값, 소수 한 자리 여부, 단위]
const COMPACT_STEPS = [
  [1e6, 1e4, true, '만'],
  [1e8, 1e4, false, '만'],
  [1e10, 1e8, true, '억'],
  [1e12, 1e8, false, '억'],
  [Infinity, 1e12, true, '조'],
];

/**
 * 달력 칸처럼 좁은 곳의 금액: +8,000 / +12.3만 / +123만 / +1.2억 / +12억 / +1.2조.
 * 0 쪽으로 버린다(실제보다 크게 보이지 않게). 정확한 값은 따로 보여 준다. {text, cls}
 */
export function formatCompact(n) {
  if (!isNum(n)) return { text: NONE, cls: 'pnl-none' };
  const sign = n > 0 ? '+' : n < 0 ? '-' : '';
  const cls = n > 0 ? 'pnl-plus' : n < 0 ? 'pnl-minus' : 'pnl-zero';
  const a = Math.abs(Math.trunc(n));
  if (a < 1e4) return { text: `${sign}${groupDigits(a)}`, cls };
  for (const [below, unit, decimal, name] of COMPACT_STEPS) {
    if (a >= below) continue;
    if (!decimal) return { text: `${sign}${Math.floor(a / unit)}${name}`, cls };
    const tenths = Math.floor(a / (unit / 10));
    const whole = Math.floor(tenths / 10);
    const frac = tenths % 10;
    return { text: `${sign}${whole}${frac ? `.${frac}` : ''}${name}`, cls };
  }
  return { text: `${sign}${groupDigits(a)}`, cls };
}

/** 바이트 수를 읽기 쉬운 단위로. 숫자가 아니면 빈 문자열(가짜 값을 만들지 않는다). */
export function formatBytes(size) {
  if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) return '';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function assetPath(asset, suffix) {
  return `/api/assets/${encodeURIComponent(String(asset.id))}/${suffix}`;
}

// 서버가 준 URL은 같은 출처의 /api/ 경로일 때만 쓴다. 아니면 id로 직접 만든다.
function sameOriginApi(url) {
  return typeof url === 'string' && url.startsWith('/api/');
}

export function thumbUrl(asset) {
  return sameOriginApi(asset.thumbnail_url) ? asset.thumbnail_url : assetPath(asset, 'thumbnail');
}

export function originalUrl(asset) {
  return sameOriginApi(asset.original_url) ? asset.original_url : assetPath(asset, 'original');
}

export function downloadUrl(asset) {
  const url = originalUrl(asset);
  return `${url}${url.includes('?') ? '&' : '?'}download=1`;
}

export function assetHash(id) {
  return `#/asset/${encodeURIComponent(String(id))}`;
}

export function assetName(asset) {
  return asset.title || asset.filename || '이름 없는 사진';
}
