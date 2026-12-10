// 달력 날짜 색(앱 제보 62): 일요일·공휴일은 빨강, 토요일은 파랑. 날짜 숫자를 칠하는 곳은 모두 이 파일의 dayTone·holidayName만 쓴다.
// 공휴일 표: 대한민국 관공서 공휴일(설·추석 연휴, 대체공휴일, 선거일·임시공휴일 확정분) 2015~2027.
// 출처·갱신: 한국천문연구원(2025년부터 우주항공청)이 매년 6월 내는 다음 해 「월력요항」과 정부의 임시공휴일 발표를 보고 YEARS에 한 해씩 더한다.
// 표에 없는 해는 공휴일 없이 일요일·토요일 색만 쓴다.
import { isValidYmd, parseYmd, weekday } from './dates.js';

const FIXED = [
  ['01-01', '신정'],
  ['03-01', '3·1절'],
  ['05-05', '어린이날'],
  ['06-06', '현충일'],
  ['08-15', '광복절'],
  ['10-03', '개천절'],
  ['10-09', '한글날'],
  ['12-25', '성탄절'],
];
// 2026년부터 공휴일(공휴일에 관한 법률 개정, 2026-04-28 관공서 규정 개정).
const FIXED_FROM_2026 = [
  ['05-01', '노동절'],
  ['07-17', '제헌절'],
];

const SEOL = '설날';
const SEOL_DAYS = '설날 연휴';
const CHUSEOK = '추석';
const CHUSEOK_DAYS = '추석 연휴';
const BUDDHA = '부처님오신날';
const SUB = '대체공휴일';
const TEMP = '임시공휴일';

// 해마다 바뀌는 날(음력 명절·부처님오신날·대체·임시·선거일). 'MM-DD 이름' 한 줄에 하루.
const YEARS = {
  2015: ['02-18 ' + SEOL_DAYS, '02-19 ' + SEOL, '02-20 ' + SEOL_DAYS, '05-25 ' + BUDDHA, '08-14 ' + TEMP,
    '09-26 ' + CHUSEOK_DAYS, '09-27 ' + CHUSEOK, '09-28 ' + CHUSEOK_DAYS, '09-29 ' + SUB],
  2016: ['02-07 ' + SEOL_DAYS, '02-08 ' + SEOL, '02-09 ' + SEOL_DAYS, '02-10 ' + SUB, '04-13 국회의원 선거일',
    '05-06 ' + TEMP, '05-14 ' + BUDDHA, '09-14 ' + CHUSEOK_DAYS, '09-15 ' + CHUSEOK, '09-16 ' + CHUSEOK_DAYS],
  2017: ['01-27 ' + SEOL_DAYS, '01-28 ' + SEOL, '01-29 ' + SEOL_DAYS, '01-30 ' + SUB, '05-03 ' + BUDDHA,
    '05-09 대통령 선거일', '10-02 ' + TEMP, '10-03 ' + CHUSEOK_DAYS, '10-04 ' + CHUSEOK, '10-05 ' + CHUSEOK_DAYS, '10-06 ' + SUB],
  2018: ['02-15 ' + SEOL_DAYS, '02-16 ' + SEOL, '02-17 ' + SEOL_DAYS, '05-07 ' + SUB, '05-22 ' + BUDDHA,
    '06-13 지방선거일', '09-23 ' + CHUSEOK_DAYS, '09-24 ' + CHUSEOK, '09-25 ' + CHUSEOK_DAYS, '09-26 ' + SUB],
  2019: ['02-04 ' + SEOL_DAYS, '02-05 ' + SEOL, '02-06 ' + SEOL_DAYS, '05-06 ' + SUB, '05-12 ' + BUDDHA,
    '09-12 ' + CHUSEOK_DAYS, '09-13 ' + CHUSEOK, '09-14 ' + CHUSEOK_DAYS],
  2020: ['01-24 ' + SEOL_DAYS, '01-25 ' + SEOL, '01-26 ' + SEOL_DAYS, '01-27 ' + SUB, '04-15 국회의원 선거일',
    '04-30 ' + BUDDHA, '08-17 ' + TEMP, '09-30 ' + CHUSEOK_DAYS, '10-01 ' + CHUSEOK, '10-02 ' + CHUSEOK_DAYS],
  2021: ['02-11 ' + SEOL_DAYS, '02-12 ' + SEOL, '02-13 ' + SEOL_DAYS, '05-19 ' + BUDDHA, '08-16 ' + SUB,
    '09-20 ' + CHUSEOK_DAYS, '09-21 ' + CHUSEOK, '09-22 ' + CHUSEOK_DAYS, '10-04 ' + SUB, '10-11 ' + SUB],
  2022: ['01-31 ' + SEOL_DAYS, '02-01 ' + SEOL, '02-02 ' + SEOL_DAYS, '03-09 대통령 선거일', '05-08 ' + BUDDHA,
    '06-01 지방선거일', '09-09 ' + CHUSEOK_DAYS, '09-10 ' + CHUSEOK, '09-11 ' + CHUSEOK_DAYS, '09-12 ' + SUB, '10-10 ' + SUB],
  2023: ['01-21 ' + SEOL_DAYS, '01-22 ' + SEOL, '01-23 ' + SEOL_DAYS, '01-24 ' + SUB, '05-27 ' + BUDDHA,
    '05-29 ' + SUB, '09-28 ' + CHUSEOK_DAYS, '09-29 ' + CHUSEOK, '09-30 ' + CHUSEOK_DAYS, '10-02 ' + TEMP],
  2024: ['02-09 ' + SEOL_DAYS, '02-10 ' + SEOL, '02-11 ' + SEOL_DAYS, '02-12 ' + SUB, '04-10 국회의원 선거일',
    '05-06 ' + SUB, '05-15 ' + BUDDHA, '09-16 ' + CHUSEOK_DAYS, '09-17 ' + CHUSEOK, '09-18 ' + CHUSEOK_DAYS,
    '10-01 국군의 날(' + TEMP + ')'],
  2025: ['01-27 ' + TEMP, '01-28 ' + SEOL_DAYS, '01-29 ' + SEOL, '01-30 ' + SEOL_DAYS, '03-03 ' + SUB,
    '05-05 ' + BUDDHA, '05-06 ' + SUB, '06-03 대통령 선거일', '10-05 ' + CHUSEOK_DAYS, '10-06 ' + CHUSEOK,
    '10-07 ' + CHUSEOK_DAYS, '10-08 ' + SUB],
  2026: ['02-16 ' + SEOL_DAYS, '02-17 ' + SEOL, '02-18 ' + SEOL_DAYS, '03-02 ' + SUB, '05-24 ' + BUDDHA,
    '05-25 ' + SUB, '06-03 지방선거일', '08-17 ' + SUB, '09-24 ' + CHUSEOK_DAYS, '09-25 ' + CHUSEOK,
    '09-26 ' + CHUSEOK_DAYS, '10-05 ' + SUB],
  2027: ['02-06 ' + SEOL_DAYS, '02-07 ' + SEOL, '02-08 ' + SEOL_DAYS, '02-09 ' + SUB, '05-03 ' + SUB,
    '05-13 ' + BUDDHA, '07-19 ' + SUB, '08-16 ' + SUB, '09-14 ' + CHUSEOK_DAYS, '09-15 ' + CHUSEOK,
    '09-16 ' + CHUSEOK_DAYS, '10-04 ' + SUB, '10-11 ' + SUB, '12-27 ' + SUB],
};

export const HOLIDAY_FIRST_YEAR = 2015;
export const HOLIDAY_LAST_YEAR = 2027;

const TABLE = new Map();
for (const [year, days] of Object.entries(YEARS)) {
  const add = (md, name) => {
    const key = `${year}-${md}`;
    const prev = TABLE.get(key);
    // 같은 날 두 공휴일(예: 2025-05-05 어린이날·부처님오신날)은 이름을 함께 쓴다.
    TABLE.set(key, prev ? `${prev}·${name}` : name);
  };
  for (const [md, name] of FIXED) add(md, name);
  if (Number(year) >= 2026) for (const [md, name] of FIXED_FROM_2026) add(md, name);
  for (const line of days) add(line.slice(0, 5), line.slice(6));
}

/** 'YYYY-MM-DD'의 공휴일 이름. 공휴일이 아니거나 표에 없는 해면 null. */
export function holidayName(date) {
  return (typeof date === 'string' && TABLE.get(date)) || null;
}

/** 날짜 숫자의 색: 공휴일 'holiday', 일요일 'sun', 토요일 'sat', 평일 null. 공휴일인 토요일은 'holiday'(빨강). */
export function dayTone(date) {
  if (!isValidYmd(date)) return null;
  if (holidayName(date)) return 'holiday';
  const p = parseYmd(date);
  const w = weekday(p.y, p.m, p.d);
  return w === 0 ? 'sun' : w === 6 ? 'sat' : null;
}

/** dayTone에 맞는 CSS 클래스('is-sun'·'is-holiday'·'is-sat') 또는 null. 요일 머리의 일·토도 같은 클래스를 쓴다. */
export function dayToneClass(date) {
  const tone = dayTone(date);
  return tone ? `is-${tone}` : null;
}
