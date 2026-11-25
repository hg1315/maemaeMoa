# L2 — 통계·보유·태그·CSV

- 담당: Ledger (`claude-ledger`), 브랜치 `work/ledger`. 선행: `git merge main`.
- 사용자에게 보이는 결과: 사용자가 "비슷한 류의 앱과 동등한 수준까지" 만들라고 했다(2026-11-26). 비슷한 매매일지 앱(수익차곡, 거래 노트, Trady, TradesBud)은 승률·손익비·누적 손익 곡선·보유 현황·CSV 내보내기를 기본으로 준다. 이 작업이 그 숫자를 만든다. 화면은 Frontend가 F5에서 붙인다.

## 할 일

`docs/api-contract.md`의 "통계·보유·내보내기" 절 가운데 아래를 구현한다. 수정 범위는 `app/ledger*.py`(파일이 커지면 `ledger_stats.py`, `ledger_io.py`처럼 나눈다)와 라우터 등록에 필요한 최소한의 줄.

1. Trade의 `tags`, `GET /api/trades?tag=`, `GET /api/tags`. 기존 DB에 열을 더하는 이전(migration)이 필요하다. 이미 거래가 든 DB에서 재시작해도 데이터가 그대로여야 한다.
2. `GET /api/stats`.
3. `GET /api/holdings`.
4. `GET /api/export/trades.csv`, `POST /api/import/trades`.

`/api/export/backup`, `/api/auth/password`, PWA는 Backend 몫이다(B5).

## 지킬 것

- 저장하는 값은 사용자가 적었거나 캡처에 있던 값뿐이다. 계산값을 거래 행에 써넣지 않는다.
- 계산에 필요한 값이 없으면 추측하지 않고 `null`과 사유(`issues`)를 준다. 0으로 채우지 않는다.
- 돈 계산에 부동소수점 누적을 쓰지 않는다. 이동평균 원가는 정수 또는 `Fraction`/`Decimal`로 다루고 마지막에만 반올림한다.
- 가져오기는 한 트랜잭션, 전부 아니면 전무. CP949 파일(엑셀에서 저장한 한글 CSV)을 실제로 만들어 확인한다.

## 완료 조건

1. 기존 계약 테스트가 그대로 통과한다(`MOA_OCR=off`).
2. 임시 폴더와 TestClient로 직접 확인하고 손으로 계산한 값과 대조한다. 반드시 포함:
   - stats: 청산 거래 0건, 이익만 있을 때(`profit_factor: null`), 손실만 있을 때, `even` 포함 연속, 같은 날 여러 건, 금액 없는 매도의 `return_rate` 제외, `scope=confirmed`, 기간 경계, 최대 낙폭이 첫 거래부터 손실일 때.
   - holdings: 분할 매수 후 일부 매도, 전량 매도 후 재매수, 기록보다 많이 판 경우, 수량 없는 거래, 금액·단가 없는 매수, `as_of`.
   - CSV: 내보낸 파일을 그대로 가져오면 같은 거래가 되는지(왕복), `=`로 시작하는 메모, 쉼표·따옴표·줄바꿈이 든 메모, CP949, 오류 한 줄이 섞인 파일(저장 0건), `dry_run`, 1MB·5000행 초과.
   - tags: 이전 후 기존 거래의 `tags: []`, 중복·공백 정리, 필터.
3. `work/ledger`에 커밋한다(제목은 한국어).

## 제외

화면(`web/`), 테스트(`tests/`, Reviewer 소유), 시세·평가손익, `main` 병합과 푸시.

## 보고

변경 파일과 커밋, 2번 대조 결과, 다른 담당 파일에서 고친 줄, 계약에서 모호했거나 고쳐야 할 점.
