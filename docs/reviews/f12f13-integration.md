# F12·F13 통합 후보 — 전체 Python 검증 (Claude 검증)

총괄이 배정한 전체 Python 슬롯(2026-11-29). 사용자용 main·8765·8780과 분리된 통합 후보에서 계약 테스트 전체를 한 번 돌렸다. 앱 코드와 테스트 기대값은 고치지 않았다.

## 후보

| 항목 | 값 |
|---|---|
| worktree | `D:\project\maemae-moa-integration` |
| 브랜치 | `work/integration-f12-f13-20261129` |
| HEAD | `5b80dcf1d4535e20b9e21e5ae0ed58c705e9e245`("통합 후보: 관리자 보안 교차 검토 기록") |
| 포함 확인(`git merge-base --is-ancestor`) | F12 `3de8fe5`, F13 `148dd99`, 독립 29테스트 `97d7ac4`, UI 준비 `1f405ec`, 보안 후속 `43f7592` 모두 포함 |
| 작업 폴더 | 실행 전후 모두 깨끗함(`git status --short` 0줄) |
| 의존성 | `.venv` → `D:\project\maemae-moa-claude\.venv`(junction), `.tools\tessdata` → `D:\project\maemae-moa-claude\.tools\tessdata`(junction, `eng`·`kor` traineddata). 후보에 `data\` 폴더 없음 |

## 명령

후보 폴더에서(PowerShell):

```powershell
$env:MOA_OCR = 'off'
$env:MOA_DATA_DIR = '<새 임시 폴더: %TEMP%\moa-integration-data-1499494628>'
$env:PYTHONIOENCODING = 'utf-8'
.\.venv\Scripts\python.exe -u -m unittest discover -s tests -v   # 표준 오류를 아래 로그로
```

- 실제로는 `Start-Process`로 같은 인자(`-u -m unittest discover -s tests -v`)를 후보 폴더에서 띄우고 끝날 때까지 기다렸다(백그라운드 작업이 아니라 그 자리에서 기다림, PID 27300).
- 로그(UTF-8): `C:\Users\hg131\AppData\Local\Temp\claude\1bf4d0744359d6f1\816331e6-06b2-4dd7-ae3c-17135b6bd0dc\scratchpad\integration\f12f13-full.log`(191,250바이트). 표준 출력 파일(`f12f13-full.log.stdout`)은 비어 있다. 로그는 임시 폴더라 정리되면 없어질 수 있고, 저장소에는 넣지 않았다(시험 서버의 일회용 설정 코드 줄이 들어 있다).
- 임시 `MOA_DATA_DIR`은 실행 뒤 파일 0개였고 지웠다. 각 테스트는 자기 임시 폴더(`moa-tests-*`)를 쓰고 끝나면 지운다.

## 결과

- **583개 실행, 583개 통과, 실패 0, 오류 0, 건너뜀 0**(`Ran 583 tests in 269.571s`, `OK`). 로그의 테스트 항목도 583줄이다.
- 시간: unittest 269.6초. 실제 시작 23:11:19 → 끝 23:15:51(약 272초).
- 예상 583(기존 554 + F13 29)과 같다. F13 테스트(`test_f13_admin`) 29개 모두 실행·통과.
- 실제 Tesseract 시험 `test_analysis.RealTesseractTests.test_korean_trade_screen_is_recognized`도 건너뛰지 않고 돌아 통과했다(합성 그림, 연결된 `kor`·`eng` 데이터 사용). 이 시험은 전역 `MOA_OCR=off`와 상관없이 자기 환경으로 인식을 켠다.
- 실제 DB·계정·캡처는 열지 않았다. 브라우저·Gradle은 돌리지 않았다.

## 확인하지 못한 것

- 화면(F12 달력 확대·축소, 관리자 관련 화면)은 브라우저 금지라 보지 않았다(다음 UI 슬롯).
- 안드로이드 앱(Gradle)은 돌리지 않았다.
- 후보를 실제 서버(8765)·데모(8780)·NAS에 띄우는 것, 실제 계정 생성, 실데이터 마이그레이션은 하지 않았다(지시 범위 밖).
- 이 결과는 HEAD `5b80dcf` 하나에 대한 것이다. 후보에 커밋이 더 들어오면 다시 돌려야 한다.
