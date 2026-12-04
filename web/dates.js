// 달력 날짜 계산.
// 'YYYY-MM-DD' 문자열을 Date 생성자로 해석하지 않는다(UTC 자정으로 읽혀 하루 밀릴 수 있다).
// 모든 계산은 연·월·일 정수로 한다.

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;
const YM = /^(\d{4})-(\d{2})$/;

export const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

function isLeap(y) {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

export function daysInMonth(y, m) {
  if (m === 2) return isLeap(y) ? 29 : 28;
  return m === 4 || m === 6 || m === 9 || m === 11 ? 30 : 31;
}

function pad(n, len = 2) {
  return String(n).padStart(len, '0');
}

export function ymd(y, m, d) {
  return `${pad(y, 4)}-${pad(m)}-${pad(d)}`;
}

/** 실제로 존재하는 'YYYY-MM-DD'이면 {y, m, d}, 아니면 null. */
export function parseYmd(s) {
  if (typeof s !== 'string') return null;
  const match = YMD.exec(s);
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (y < 1 || m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return null;
  return { y, m, d };
}

export function isValidYmd(s) {
  return parseYmd(s) !== null;
}

/** 'YYYY-MM'이면 {y, m}, 아니면 null. */
export function parseMonth(s) {
  if (typeof s !== 'string') return null;
  const match = YM.exec(s);
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  if (y < 1 || m < 1 || m > 12) return null;
  return { y, m };
}

export function monthOf(dateStr) {
  return dateStr.slice(0, 7);
}

// 1970-01-01을 0으로 하는 일수(그레고리력). 시간대와 무관하다.
function toDays(y, m, d) {
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const mp = (m + 9) % 12; // 3월=0 … 2월=11
  const doy = Math.floor((153 * mp + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function fromDays(days) {
  const n = days + 719468;
  const era = Math.floor(n / 146097);
  const doe = n - era * 146097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365,
  );
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  const y = yoe + era * 400 + (m <= 2 ? 1 : 0);
  return { y, m, d };
}

/** 'YYYY-MM-DD' → 1970-01-01부터의 일수(차트의 시간 축용). 잘못된 값이면 null. */
export function dayNumber(dateStr) {
  const p = parseYmd(dateStr);
  return p ? toDays(p.y, p.m, p.d) : null;
}

/** 0=일요일 … 6=토요일 */
export function weekday(y, m, d) {
  // 1970-01-01(0일째)은 목요일(4)
  return (((toDays(y, m, d) + 4) % 7) + 7) % 7;
}

/** 날짜 문자열에 n일을 더한다. 표현할 수 없으면 원래 값을 돌려준다. */
export function addDays(dateStr, n) {
  const p = parseYmd(dateStr);
  if (!p) return dateStr;
  const next = fromDays(toDays(p.y, p.m, p.d) + n);
  if (next.y < 1 || next.y > 9999) return dateStr;
  return ymd(next.y, next.m, next.d);
}

/** 'YYYY-MM'에 n달을 더한다. */
export function addMonths(monthStr, n) {
  const p = parseMonth(monthStr);
  if (!p) return monthStr;
  const total = p.y * 12 + (p.m - 1) + n;
  const y = Math.floor(total / 12);
  const m = (total % 12) + 1;
  if (y < 1 || y > 9999) return monthStr;
  return `${pad(y, 4)}-${pad(m)}`;
}

/** 'YYYY-MM'의 첫날과 마지막 날. */
export function monthRange(monthStr) {
  const p = parseMonth(monthStr);
  if (!p) return { from: '', to: '' };
  return { from: ymd(p.y, p.m, 1), to: ymd(p.y, p.m, daysInMonth(p.y, p.m)) };
}

/** 거래 내역의 기간 단추. 홈은 따로 둔다(F32, view-dashboard.js). */
export const PERIODS = [
  ['all', '전체'],
  ['month', '이번 달'],
  ['3m', '최근 3개월'],
  ['year', '올해'],
];

/** 기간 → {from, to}. '전체'는 빈 값(조건 없음). 이번 달·최근 3개월은 달 단위다. */
export function periodRange(period, today) {
  const t = parseYmd(today);
  if (!t) return { from: '', to: '' };
  const thisMonth = ymd(t.y, t.m, 1).slice(0, 7);
  switch (period) {
    case 'month':
      return monthRange(thisMonth);
    case '3m':
      // 이번 달을 포함한 최근 세 달.
      return { from: monthRange(addMonths(thisMonth, -2)).from, to: monthRange(thisMonth).to };
    case 'year':
      return { from: ymd(t.y, 1, 1), to: ymd(t.y, 12, 31) };
    default:
      return { from: '', to: '' };
  }
}

/** 오늘 날짜. 서버의 upload_date와 같은 기준(Asia/Seoul)을 쓴다. */
export function todayYmd() {
  const now = new Date();
  try {
    const parts = {};
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Seoul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    for (const part of fmt.formatToParts(now)) parts[part.type] = part.value;
    const s = `${parts.year}-${parts.month}-${parts.day}`;
    if (isValidYmd(s)) return s;
  } catch {
    // 시간대 정보를 못 쓰는 환경이면 기기 날짜를 쓴다.
  }
  return ymd(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

function weekdayName(p) {
  return WEEKDAYS[weekday(p.y, p.m, p.d)];
}

/** '2026년 2월 2일 (월)' */
export function formatDateLong(dateStr) {
  const p = parseYmd(dateStr);
  if (!p) return String(dateStr);
  return `${p.y}년 ${p.m}월 ${p.d}일 (${weekdayName(p)})`;
}

/** '2026-02-02 (월)' */
export function formatDateWeekday(dateStr) {
  const p = parseYmd(dateStr);
  if (!p) return String(dateStr);
  return `${dateStr} (${weekdayName(p)})`;
}

/** '2026년 2월' */
export function formatMonth(monthStr) {
  const p = parseMonth(monthStr);
  if (!p) return String(monthStr);
  return `${p.y}년 ${p.m}월`;
}

let dateTimeFormat = null;

/** 'uploaded_at'(UTC, Z 표기) → 한국 시간 '2026-11-18 20:22'. 해석할 수 없으면 빈 문자열. */
export function formatDateTime(iso) {
  if (typeof iso !== 'string' || !iso.includes('T')) return '';
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return '';
  try {
    if (!dateTimeFormat) {
      dateTimeFormat = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Seoul',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      });
    }
    const parts = {};
    for (const part of dateTimeFormat.formatToParts(new Date(time))) parts[part.type] = part.value;
    return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
  } catch {
    return '';
  }
}
