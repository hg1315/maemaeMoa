# F14 종목 기간 — 교차 검토(기간 의미·범위)

- 검토: Claude 원장(`claude-ledger`), 브랜치 `work/claude-f12-ledger`. 이 문서는 총괄이 임시 위임했다.
- 대상: Claude 백엔드 `work/claude-f14-periods`의 커밋 0b5e0c2. 변경 파일은 `web/view-map.js` 하나다(`git diff --name-only 7e633d2..0b5e0c2`).
- 기준: 계약 F14(`docs/api-contract.md` "F14 종목 기간 선택", 커밋 7e633d2).
- 방법: 0b5e0c2의 파일을 `git show`로 **읽기만 했다**. 바뀐 줄과, 판정에 필요한 변경 밖 코드를 함께 읽었다: `web/dates.js`, `web/api.js`, `web/state.js`, `web/view-dashboard.js`, `web/view-trades.js`, `web/view-instruments.js`, `web/sw.js`, `app/metadata.py`, `app/ledger_map.py`.
- 실행하지 않은 것: 코드·실제 데이터·서버·브라우저. 아래 판정은 정적 판단이다.

## 결론

**계약 F14와 맞다. 차단 결함 없음.** 서비스 워커 캐시 갱신은 계약상 통합할 때 할 일이라, 이 커밋에는 없다(아래 미반영 1).

## 항목별 판정

| 확인 | 판정 | 근거(0b5e0c2) |
|---|---|---|
| 순서·이름: 오늘 / 이번 달 / 올해 / 누적 | 맞음 | `MAP_PERIODS = [today 오늘, month 이번 달, year 올해, all 누적]`(`view-map.js:28-33`). 칩이 이 배열을 그대로 쓴다(`:258`) |
| 오늘 = 서울 날짜 `from=to` | 맞음 | `mapPeriodRange`가 `today`면 `{from: today, to: today}`를 준다(`:48-51`). `today`는 기존 `todayYmd()`이고, `Intl`의 `Asia/Seoul`로 계산한다(`dates.js:150-161`). 요청은 `getInstrumentMap({from, to, …})` → `GET /api/instruments/map?from=YYYY-MM-DD&to=YYYY-MM-DD`이고, 서버 범위는 양 끝을 포함한다 |
| 이번 달·올해 = 기존 범위 | 맞음 | `today`가 아니면 기존 공용 `periodRange`를 그대로 부른다. `month`는 그달 1일~말일, `year`는 1월 1일~12월 31일이다(`dates.js:132-147`) |
| 누적 = 날짜 제한 없음 | 맞음 | `periodRange('all')`은 `{from: '', to: ''}`다. `withQuery`가 빈 문자열 값을 요청에서 빼고(`api.js:50`), 서버의 `_given`도 빈 값을 보내지 않은 것으로 본다. 그래서 `from`·`to` 없이 요청된다 |
| 기본값 = 누적 | 맞음 | 주소에 기간이 없거나 모르는 값이면 `'all'`이다(`:224`). `instrumentsHash`의 기본값도 `period='all'`이고, 주소에 `period`를 싣지 않는다(`:54-57`). 표시는 예전 `전체`에서 `누적`으로만 바뀌었다 |
| `period=3m` 처리 | 맞음 | `PERIOD_KEYS`에 `3m`이 없어 누적으로 연다. 칩에도 누적이 선택돼 보이고, 다른 칩을 바꾸면 주소에서 `period=3m`이 빠진다(`link`가 `state.period='all'`을 쓴다) |
| 다른 화면은 그대로 | 맞음 | 공용 `PERIODS`(전체·이번 달·최근 3개월·올해)와 `dates.js`는 바뀌지 않았다. 홈(`view-dashboard.js:19·339`)과 거래 내역(`view-trades.js:76·83`)은 계속 공용 배열을 쓴다. 종목 목록 보기(`view-instruments.js`)에는 기간이 없다 |
| 필터·종목 이동 유지 | 맞음 | 기간 칩은 `link({period})`로 지금 상태(`size`·`color`·`scope`)를 그대로 싣는다(`:230·242`). 크기·색·확인 상태 처리와 칸을 눌러 종목으로 가는 동작은 바뀌지 않았다 |
| 집계 API·금액 계산·기록 | 바뀌지 않음 | 변경 파일이 `web/view-map.js` 하나다. 서버·원장 코드는 그대로다 |
| "기준" 문구 | 맞음 | 오늘이면 보유 기준일이 `range.to`(오늘)라 `○월 ○일(요일) 기준`, 누적이면 `오늘 기준`이다(`:251`, 기존 규칙 그대로) |

## 미반영·참고

1. **서비스 워커 캐시(미반영, 통합 때 할 일):** `web/sw.js`의 `VERSION`이 7e633d2와 같은 `moa-shell-v18`이다. 계약은 "통합 시 서비스 워커 캐시도 갱신한다"고 했다. 그러니 이 커밋의 결함은 아니다. 다만 통합 때 올리지 않으면, 설치된 앱이 예전 `view-map.js`(전체·최근 3개월)를 계속 보일 수 있다.
2. **이전부터 있던 동작(참고, F14가 만든 것 아님):**
   - `지도 / 목록` 전환 링크는 `instrumentsHash({view})`만 써서, 목록에 갔다 지도로 돌아오면 기간·크기·색·확인 상태가 기본값으로 돌아간다(M1부터 같음).
   - 이번 달·올해의 보유 기준일은 그 기간의 마지막 날(미래 날짜일 수 있음)이다.
3. **서울 날짜를 못 구하는 환경:** `Intl` 시간대를 쓸 수 없으면 `todayYmd()`가 기기 날짜를 쓴다. 기존 함수의 대체 동작이고, 계약이 "기존 `todayYmd()`"를 쓰라고 했으므로 맞다.

## 범위 밖

- **새 달력 스와이프 요청:** 총괄 안내대로 이번 구현 범위가 아니다. 계약·지시서에서 요청 원문을 찾지 못해 검토하지 않았다. F14 변경은 달력 파일을 건드리지 않는다.

## 확인하지 못한 것

- 실제 화면의 칩 순서·문구, 오늘 선택 시 실제 요청 주소(브라우저 미실행). 실제 범위 확인은 Claude 검증 담당 몫이다.
- 자정 직전·직후에 오늘이 바뀌는 순간의 화면 갱신(캐시 키에 `from`·`to`가 들어가므로 새 날짜는 새 요청이 된다. 코드로만 봄).
