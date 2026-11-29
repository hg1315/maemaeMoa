# F12 달력 확대·축소 — 원장 API 공급 검토

- 검토: Claude 원장(`claude-ledger`), 브랜치 `work/claude-f12-ledger`(main 9082614 기반), 2026-11-29.
- 기준: `docs/api-contract.md`의 "F12 달력 확대·축소 구현", "기록 있는 달 표시", "일·월·년 종합 보기와 날짜 카드", "거래와 대시보드".
- 방법: 읽기 전용. 계약과 서버 코드(`app/ledger_calendar.py`, `app/library.py`, `app/main.py`, `app/ledger.py`, `app/guard.py`)를 읽고, 지금 화면이 무엇을 부르는지 `web/`를 참고로만 읽었다. **Python·브라우저·Gradle은 실행하지 않았다.** 아래 판정은 SQL과 계약을 대조한 정적 판단이다. 실제 응답으로 확인한 것이 아니다.
- API는 바꾸지 않았다. 이 문서와 `docs/design/calendar-zoom-spec.md`의 상태 표기만 고쳤다.

## 결론

**기존 API만으로 F12의 격자 초록, 선택 월·연도 요약, 최근 기록일을 정확히 공급할 수 있다. API 변경이나 추가는 필요 없다.**
다만 응답을 잘못 고르거나 더하면 숫자가 틀리는 자리가 여럿 있다(아래 "함정"). 화면 구현과 검증이 그 규칙을 지켜야 한다.

## 요구별 공급

| F12 요구 | 쓸 API·필드 | 화면이 할 일 | 판정 |
|---|---|---|---|
| 일 칸 초록(사진 또는 거래) | 사진: `GET /api/calendar?month=YYYY-MM&date_basis=b`의 `days[].date`. 거래: `GET /api/dashboard?from=그달1일&to=그달 실제 마지막 날&scope=all`의 `by_date[].date` | 두 날짜 집합의 합집합 | 충족 |
| 월 칸 초록(12개월) | `GET /api/calendar/months?year=Y&date_basis=b`의 `months[].month` | 응답에 있는 달이 곧 초록. 사진(기준 b)이나 거래가 있는 달만 온다 | 충족 |
| 년 칸 초록(10년) | `GET /api/calendar/overview?unit=year`의 `items[]` | 기준 b의 사진 수(`record_assets` 또는 `uploaded_assets`) > 0 이거나 `trades` > 0인 해만 초록. **항목이 있다는 것만으로 초록이 아니다**(함정 1) | 충족 |
| 선택 월 요약(`2026년 5월 종합`) | `GET /api/calendar/overview?unit=month&year=Y`의 `items[period="Y-MM"]` | 그 항목을 그대로 쓴다. 없으면 건수 0·통화 null의 빈 항목 | 충족 |
| 선택 연도 요약(`2026년 종합`) | `GET /api/calendar/overview?unit=year`의 `items[period="Y"]` | 그 항목을 그대로 쓴다. 월 항목을 더하지 않는다 | 충족 |
| 선택일 상세 | 기존 일 보기(그날의 거래·캡처) | 그대로 | 충족(F12가 바꾸지 않음) |
| 월 진입 시 최근 기록일 | 일 칸 초록과 같은 두 응답(그달의 `days`, 그달의 `by_date`) | 그달 안의 사진 날짜(기준 b)와 거래일 중 가장 늦은 날 | 충족(함정 5·모호 1) |
| 1900~9999 범위 | `months`·`overview`는 year 1900~9999만 받음(422). `/api/calendar`의 month는 0001년 이상, 대시보드 from/to는 실제 날짜면 받음 | 이동 버튼을 범위에서 막는다 | 충족 |

## 함정(화면·검증이 지킬 것)

1. **`overview` 항목이 있다고 초록이 아니다.** `items`에는 기록한 사진·업로드한 사진·거래 중 **하나라도** 있는 기간이 다 들어간다(`app/ledger_calendar.py:58-108`). 그래서 기록일 기준에서도 "업로드한 사진만 있는 해"가 항목으로 온다. 년 칸 초록은 고른 기준의 사진 수와 거래 수로 판정해야 한다. 같은 이유로 월 칸 초록을 `overview(month)` 항목으로 정한다면 기준을 골라 계산한다. 이미 기준을 받는 `/api/calendar/months`를 쓰면 이 문제가 없다.
2. **`totals`는 선택 기간이 아니다.** `overview(unit=month, year=Y).totals`는 Y년 전체, `overview(unit=year).totals`는 전 기간이다(`:127`). 월 하단에 `totals`를 쓰면 "5월 종합"에 한 해 전체가, 년 하단에 쓰면 전 기간이 나온다. 지금의 F10 종합 화면(`web/calendar-overview.js`)은 `totals`를 요약으로 보여 주므로, F12에서 바꿔야 하는 지점이다.
3. **기간 항목을 더하지 않는다.**
   - 같은 사진이 한 해의 여러 달에 기록일을 가지면, 월 `record_assets`의 합은 연 `record_assets`보다 크다(연 값은 연 단위 `COUNT(DISTINCT asset_seq)`, `:60`).
   - 같은 이유로 한 달의 `/api/calendar` 일별 `count`를 더하면 그달의 기록 사진 수보다 커질 수 있다(일별은 날짜마다 서로 다른 사진 수).
   - 금액도 화면에서 더하지 않는다(계약). 연 금액은 이미 연 항목에 있다.
4. **거래가 있는 날은 사진 달력에 없다.**
   - `/api/calendar`는 사진만 센다(`app/library.py:376`). 거래 날짜는 대시보드 `by_date`로 따로 받아 합쳐야 한다.
   - `/api/trades` 목록은 페이지가 있어서(기본 100, 최대 500) "거래가 있는 날"의 근거로 쓰면 빠질 수 있다. 쓰지 않는다.
   - 대시보드에는 `scope=all`을 준다. `confirmed`면 확인 전 거래가 있는 날이 초록에서 빠진다.
5. **대시보드 `range.first_date/last_date`와 `/api/stats`의 `latest_date`는 전 기간 값이다**(`app/ledger.py:1058`, `app/library.py:399`). "그달을 처음 열 때의 최근 기록일"에 쓰면 다른 달의 날짜가 선택된다. 그달의 `days`와 `by_date`에서 고른다.
6. **대시보드 to는 실제 날짜여야 한다.** `/api/calendar`는 내부에서 `YYYY-MM-31`로 범위를 잡지만, 대시보드 `from/to`는 실제로 있는 날짜만 받는다(`bounds`, `app/ledger.py:445`). 2월 31일 같은 값을 보내면 422다.
7. **정렬이 다르다.** `overview(year)`의 `items`는 연도 내림차순, `overview(month)`와 `months`는 오름차순이다(`:134`). 격자는 순서가 아니라 `period`/`month` 값으로 짝지어야 한다.
8. **기준(basis) 이어 쓰기.**
   - 거래 보기에서는 사진을 record로 본다. 사진 보기에서는 고른 기준을 월·년에도 그대로 쓴다(계약).
   - `overview`는 기준을 받지 않고 두 사진 수를 함께 준다. 요약에는 둘 다 이름을 붙여 보여 주고, 초록 판정에는 고른 기준의 수만 쓴다.
9. **응답 사이의 시점 차이.** 각 GET은 자기 읽기 트랜잭션 하나로 일관되지만, 여러 엔드포인트 사이는 같은 시점이 아니다.
   - 저장·삭제 직후에는 일·월·년 응답을 모두 다시 받아야 초록과 요약이 어긋나지 않는다.
   - 서버는 `/api/` 응답에 `Cache-Control: no-store`를 주고(`app/guard.py:80`), 서비스 워커도 `/api/`를 캐시하지 않는다(`web/sw.js:84·160`).
   - 남는 위험은 화면 안의 메모리 캐시(`web/state.js`의 `cached`)뿐이다.
10. **값이 다른 같은 날 거래(L7 `conflict_with`)도 건수와 금액에 들어간다.** 계약대로 확인 전 거래와 같은 취급이다. 사용자가 합치기나 둘 다 두기를 고르기 전에는 그날의 거래 수·금액이 두 거래 몫으로 보인다. 결함이 아니라 계약된 동작이다.

## 사진 중복·잘못된 합계 점검

- **사진 중복 없음(서버).**
  - 기록일 기준은 날짜별 `asset_dates` 행 수(기본 키가 `(asset_seq, date)`), 달·연은 `COUNT(DISTINCT asset_seq)`다.
  - 업로드일 기준은 사진마다 하루라 `COUNT(*)`가 맞다.
  - 사진과 거래를 조인하지 않아, 거래 하나에 근거 캡처가 여러 장(L7 `asset_ids`)이어도 거래는 한 번만, 사진은 사진대로 센다(`app/ledger_calendar.py:40-49`, `:57-108`).
- **합계 null 규칙 유지.** 금액·손익은 SQL `SUM`이라 더할 값이 없으면 null이다. 빠진 금액·손익 건수는 대시보드와 같은 규칙이다. 빈 DB의 `totals`는 건수 0·통화 null이다(`GROUP BY` 없는 집계가 한 행을 돌려준다).
- **거래 수의 뜻이 세 곳에서 같다.** `months.trades`, `overview.trades`, 대시보드(`scope=all`)의 `totals.trades`는 모두 `trade.date` 기준이고 상태와 무관하게 모든 거래를 센다.

## 독립 기대값(검증이 쓸 수 있는 항등식)

같은 시점(쓰기 없이 연달아 부른 응답)에서 다음이 성립해야 한다. 성립하지 않으면 서버나 화면의 결함이다.

1. Y년 M월: `overview(month,Y).items[M].trades` = `months(Y).[M].trades` = `dashboard(from=M1일,to=M말일,scope=all).totals.trades` = 그달 `by_date[].trades`의 합.
2. `overview(month,Y).items[M].record_assets` = `months(Y,record).[M].assets`, `uploaded_assets` = `months(Y,upload).[M].assets`.
3. `overview(year).items[Y]`의 모든 필드 = `overview(month,Y).totals`(둘 다 Y년 안에서 집계한다).
4. Y년의 `trades`·`uploaded_assets`·금액(null 제외)은 월 항목의 합과 같다. 그러나 `record_assets`는 월 항목의 합 **이하**다(같거나 작다). 여러 달에 기록일이 있는 사진이 있으면 작다.
5. 그달 `/api/calendar`(record) 일별 `count`의 합 ≥ 그달 `record_assets`.
6. 기록일 기준에서 년 항목이 있지만 `record_assets`=0이고 `trades`=0인 해는 초록이 아니다(업로드한 사진만 있는 해). 고정 자료에 이런 해를 하나 넣으면 함정 1을 잡는다.

## 계약에서 모호한 점(총괄 판단 필요)

1. **미래 날짜와 "최근 기록일".** 거래 날짜와 사진의 직접 입력 날짜는 미래일 수 있다. 서버는 실제 날짜이기만 하면 받는다(`app/metadata.py:91`). 이번 달에 내일 날짜의 거래가 있으면 "최근 기록일"이 오늘보다 뒤의 날이 된다. 그대로 둘지, 오늘 이전 기록일 중 가장 늦은 날로 할지 정해 주면 된다. API 변경은 필요 없다(화면이 고른다).
2. **"오늘"의 시간대.** 업로드일은 서울 날짜이고, 화면의 "오늘"은 기기 시계다. 기기 시간대가 다르면 자정 근처에 "현재 달은 오늘" 기본값이 업로드일 기준과 하루 어긋날 수 있다.
3. **확인한 거래만(scope=confirmed).** `/api/calendar/overview`와 `/months`는 scope를 받지 않는다. 달력 하단 요약은 언제나 확인 전 거래를 포함한다. 달력에 "확인한 거래만" 전환을 둘 계획이면 API가 필요하다. F12 범위에는 없으므로 지금은 문제가 아니다.
4. **1900년 이전·범위 밖 자료.** 직접 입력으로 1900년 이전 날짜가 들어갈 수 있고, `overview(year)`는 그 해도 항목으로 준다. 년 격자(1900~9999)에는 나타나지 않고, 전 기간 `totals`에만 들어간다. F12 화면은 `totals`를 쓰지 않으므로 영향은 없다. 기록으로 남긴다.

## 확인하지 못한 것

- 실제 서버 응답, 대량 자료(수만 건)에서의 `overview(year)` 속도. 실행하지 않았다.
- 화면 구현(아직 없음). 이 문서의 함정은 구현 전 체크리스트다.
