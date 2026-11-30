# F17 GitHub App 설치 토큰 — 독립 검증 보고 (Claude 검증)

2026-11-30, Reviewer(`claude-reviewer`), 브랜치 `work/claude-f17-github-app-review`.

- 기준
  - 계약 `docs/api-contract.md` F17(main 4ec7994, 5685b1d)과 통합 브랜치의 계약 수정 a1f2f2d(749행: 토큰을 받은 뒤의 실패에도 60초 발급 쉬기).
  - 설계 `docs/design/github-app-no-login.md` 3판(3절 흐름, 9.4 오류 표, 10.2 경우). 원장 설계 검토와 코드 검토 d373f92(K1·K2·C1).
- 기대값은 계약·설계 글자로만 정했다. 백엔드 구현은 읽지 않았다.
  - 시험이 엉뚱한 것을 볼 때 원인을 가리느라 후보 `web/`의 한 줄과 `index.html`은 읽었다(3.3).
- 실제 GitHub, 실제 키, `%LOCALAPPDATA%\MaemaeMoa\`, 8765, 8780, NAS는 쓰지 않았다. 키는 시험 중 TEMP에서 만든 가짜 키뿐이다.

## 1. 시험 자산

| 파일 | 내용 |
|---|---|
| `tests/test_f17_github_app.py`(새, 43개) | 설계 10.2 경우 1~18, 원장 K2·C1. 아래 2절. 앱 방식으로 도는 목록 끝 10개·생성 라벨 3개를 포함한다 |
| `tests/test_f16_github.py`(67개) | F16 54개, F17 `author_kind` 기대, F16 공통 수정(목록 끝 link 판정 10개, 생성 라벨 보강 3개; 사용자 토큰 방식) |
| `tests/check_trade_side.mjs` | 계약 285~286행: 모든 거래 줄 맨 앞 매수/매도, 캡처 연결 줄 썸네일(UI) |
| `tests/check_f17_github_ui.mjs`(새) | 등록 화면: 미등록 단추·시트 제목 `등록`, 저장소·공개 범위 안내, 게시자 줄(app·token), 390·360px(UI) |

- **가짜 GitHub**
  - F16 `FakeGitHub`를 넓힌 `FakeGitHubApp`이다.
  - 앱 경로 셋(`GET /app`, `GET /repos/{o}/{r}/installation`, `POST /app/installations/{id}/access_tokens`)은 JWT를 공개 키로 검증한다: RS256 서명, `iss`, `iat`≤지금, `exp`>지금, `exp−iat`≤10분.
  - 저장소·사용자 경로는 설치 토큰만 받는다. 경로와 인증 종류가 어긋나면 401이다. 설치 토큰으로 `GET /user`를 부르면 403이다.
  - 발급 응답에는 `Date`·`expires_at`이 있고, 토큰은 40자가 넘는 `ghs_` 형식이다. 설치 토큰으로 만든 이슈의 작성자는 봇이다.
  - 남은 시간과 유효 여부는 요청이 가짜에 들어온 순간(붙잡기 전)으로 판정한다.
  - 목록의 `link` 모양을 바꿔 시험한다: 짧은 쪽, 끝없는 next, rel 없음, 쪽 건너뜀, 커서, `/repositories/{id}` 경로, 따옴표 없는 rel, page가 ²·２ 꼴.
  - 생성 때 라벨을 무시할 수 있다.
- **주입 경계:** `create_app(github_transport, github_clock, github_credentials, github_write_interval=0)`. `github_clock()`은 epoch 초를 돌려준다(백엔드와 서명만 맞췄다).
- **가상환경:** cryptography가 없는 환경(메인 `.venv`)에서는 F17 시험 43개가 이유를 적고 건너뛴다. F17 검증은 f17-test에서 건너뜀 0건인 실행만 인정한다.

## 2. 계약이 정하지 않아 시험이 가정한 것

- **F17-A1:** 목록 상한이나 `invalid_response`로 멈춘 첫 등록의 상태는 `failed`나 `unpublished`(번호 없음)를 받는다. `error_code`는 정확히 본다.
- **F17-A2:** 묶음 얻기가 실패할 때 미리보기는 200(visibility null)과 표의 오류를 둘 다 받는다.
  - 링크를 바꾸지 않는 실패이므로 오류 코드는 HTTP 상태와 연동 상태 `reason`으로 본다.
- **F17-A3:** 자격 증명 설정 오류에서도 미리보기는 200과 503을 둘 다 받는다. 등록·상태 반영은 503이다.
- **F17-A4:** `author_kind`
  - 키 파일 문제(위치·크기·형식·서명 도구)면 `app`이다.
  - 설정이 하나만 있거나 충돌하면 null이다.
  - 상대 경로 키일 때는 보지 않는다.
- **F17-A5:** 첫 생성 작성자 자기 확인의 고정 문장은 정하지 않았다.
  - 일치·불일치 기록이 서로 다른지, 프로세스당 한 번인지, id·토큰이 없는지만 본다.
  - 루트 WARNING(기록 설정이 없는 서버의 실제 출력)으로 모은다(K2).
- **F17-A6:** "묶음을 쥔 채 잠금을 기다리다 남은 1분 미만" 경로는 한 번씩만 붙잡는 문 두 개로 만든다.
  - 기다리는 흐름이 `sending`이 되면 묶음을 이미 얻은 것으로 본다(계약: 묶음은 `_claim` 전).
  - 못 만들면 최대 3번 다시 시도한다.
- **F17-A7:** 한도 신호는 403의 `x-ratelimit-remaining: 0`과 429다.

## 3. 실행 기록

### 3.1 Python 집중 실행 (f17-test)

| 시험 커밋 | 앱 | 결과 | 판단 |
|---|---|---|---|
| d6f34e1 | main 5685b1d(F17 구현 없음) | 150개 중 실패 131(시험 99), 오류 0, 건너뜀 0 | 구현 없음으로 정상. F17 40개는 `github_clock` 경계 없음, F16 실패는 모두 `author_kind` 없음 |
| d6f34e1(진단) | 같음, `author_kind` 검사만 뺌 | 기존 F16 54개 중 실패는 `author_kind`를 직접 보는 5개뿐. 목록 끝 8개 모두 실패, 라벨 2개 실패 | 리팩터 회귀 없음. 새 시험이 옛 쪽 길이 판정을 가려냄 |
| 55ace71 | 후보 19fc746 | `test_f17_github_app` 40/40. 잠금 1분 시험 5회 모두 첫 시도에 경로 도달, 발급 1회 | 3.3 ③ 정정 확인 |
| 27753db | 후보 19fc746(K1·K2 고치기 전) | 109개 중 실패 9, 오류 0 | 실패 9건 모두 새 K1·K2 시험이 옛 동작을 잡음: 따옴표 없는 next를 끝으로 보고 생성, `page=²`는 500, `page=２`는 다음 쪽 요청, 일치 문장이 INFO |
| 99e7ad7 | 백엔드 f56cee1(사본) | 110개 중 실패 7 | 새 C1 시험의 연결 오류(발급 수 누적). 나머지 103개 통과(K1·K2 포함) |
| 71ab1b5 | f56cee1 / 19fc746 | C1 시험: f56cee1 통과, 19fc746은 8가지 중 7가지 실패 | 정정 확인. C1 전 구현을 가려냄(봇 404는 원래 쉬기 대상이라 같음) |

- 총괄 실행(내가 돌리지 않음): 후보 58c5ca6에서 집중 155/155, 전체 Python 693/693(건너뜀 0).

### 3.2 UI 슬롯 (후보 58c5ca6 = f56cee1 + e777b2b + 71ab1b5 + a1f2f2d, 2026-11-30)

| 항목 | 방법 | 결과 |
|---|---|---|
| 1. 거래 줄 매수/매도·썸네일 | `check_trade_side.mjs` (`MOA_TEST_ROOT`=후보, f17-test python) | **7/7 통과** |
| 2a. F16 행복 경로 32개, 앱 방식 | `f16happy.mjs`(58a9986b…) + 백엔드 `f17_ui_fixture.py`(044e15e1…) `MOA_FIXTURE_GITHUB_MODE=app` | **32/32 통과** |
| 2b. F16 화면 점검 | `f16ui.mjs`(cc696029…) | **40/40 통과** (아래 주의) |
| 2c. F17 등록 화면, app | `check_f17_github_ui.mjs app` | **11/11 통과** |
| 2d. F17 등록 화면, token(1회) | `check_f17_github_ui.mjs token` | **11/11 통과** |

- **1. 거래 줄**
  - 홈 최근 거래, 거래 내역, 달력 그날, 종목 화면에서 줄 글자가 매수/매도로 시작한다. 줄에서 가장 왼쪽의 매수/매도 동그라미보다 왼쪽에 다른 글자가 없다.
  - 캡처를 연결한 직접 입력 줄에는 그 캡처의 썸네일이 보이고 읽힌다.
  - 썸네일을 누르면 사진 상세(`#/asset/{id}`)로 간다. 사진 상세의 거래 줄도 맨 앞이 매수다. 전환이 끝난 뒤의 화면을 PNG로 확인했다.
  - 외부 요청 0, 콘솔 오류 0.
- **2a. 앱 방식 행복 경로**
  - fixture 통계: `mode app`, 호출 13, 생성 1, 발급(`mints`) 1, `non_api_origin` 0, 원문 sentinel 미전송.
  - 확인 화면의 게시자 행은 "매매모아 GitHub 앱(봇)"이다.
  - 초점 ①~④, 같은 번호의 상태 반영(`state`·`state_reason`만), 공개 요약 변경을 확인했다. 외부 요청 0, 콘솔 오류 0.
  - **launcher 감싸개**(`scratchpad\f17ui\f17_launcher_wrapper.py`, sha256 `364341d8…`)를 썼다. 드라이버와 fixture는 고치지 않았다.
    - 이유: `cdp-kit.mjs`는 launcher를 mobile worktree의 `.venv`(cryptography 없음) python으로 띄운다. 그래서 fixture가 app 방식을 거절한다(README).
    - 감싸개는 f17-test python으로 fixture를 띄운다. Windows 작업 개체(KILL_ON_JOB_CLOSE)에 들어가 있어서, 드라이버가 끝내면 fixture도 함께 끝난다.
- **2b. 주의**
  - `f16ui.mjs`는 launcher·트리 인자 없이 mobile worktree(`work/claude-f17-github-app-mobile` e777b2b, 변경 0)에서 서버를 띄운다.
  - GitHub 경로는 CDP로 만든 가짜 응답이다. 그 worktree의 `web/`이 후보와 같으므로(diff 0) 후보 화면 코드를 본 셈이다. 다만 후보의 `app/`과 F17 응답(`author_kind`)은 이 점검 밖이다.
- **2c·2d. F17 등록 화면**
  - 390×844, 360×740 두 폭에서 확인했다.
    - 미등록 단추는 `등록`이고, 옛 이름 `GitHub에 등록`은 없다. 시트 제목도 `등록`이다.
    - 시트 첫 줄에 "GitHub moa-synthetic/issues-sandbox · 공개 저장소 · 누구나 볼 수 있습니다"가 보인다.
    - 게시자 줄은 미리보기(게시 전 확인)에서 공개 범위 아래에 있다.
      - app: "게시자: 매매모아 GitHub 앱(봇)"
      - token: "게시자: 서버에 설정된 GitHub 개인 계정(계정 이름이 공개됩니다)"
      - 다른 방식의 문구는 보이지 않는다. 계약 F17 "API" 문구와 같다.
    - 가로 넘침 0.
  - 게시하지 않았으므로 생성 0이다. app 방식의 발급은 1, token 방식은 0이다.
  - 원문 표지는 가짜 GitHub 기록과 화면 POST 어디에도 없다. 기록에 토큰·인증 머리글이 없고, 외부 요청 0, 콘솔 오류 0이다.
- **정리:** 서버·Edge를 모두 끝냈다(8772·9370·9372 listener 0, Edge 프로세스 수는 실행 전과 같음).
  - TEMP `moa-*`는 실행 전 178개로 돌아왔다. fixture가 남긴 `moa-f17-ui-default-import-*`·`moa-f17-ui-key-*`·`moa-tests-*` 중 이번 실행분만 지웠다.
  - 후보 트리와 mobile worktree는 변경 0이다.
- **증거:** `C:\Users\hg131\AppData\Local\Temp\claude\1bf4d0744359d6f1\816331e6-06b2-4dd7-ae3c-17135b6bd0dc\scratchpad\f17ui\evidence\`
  - `trade-side-zOpBMw`, `f16happy-app-095019`, `f16ui-mobile-095152`, `f17ui-app-ypIKfe`, `f17ui-token-ZCtHVx`에 report·results·통계·PNG가 있다.
  - 비밀 값 검색(`ghp_`·`ghs_`·PEM·`authorization:`) 0건이다.

### 3.3 시험 쪽 결함과 정정 (기대값은 그대로)

1. **cc6db6f:** `check_trade_side`가 `document.querySelector('main')`으로 숨은 로그인 화면(`index.html:32`)을 구역으로 잡았다. 그래서 거래 내역·달력에서 "이름이 보이지 않음"으로 오판했다. 보이는 `main`을 구역으로 쓰도록 고쳤다.
2. **5040400:** 매수/매도 동그라미가 `aria-hidden`(`web/trades.js:165`)이라, 보임 판정이 둘째 줄 글자를 표지로 잡았다. 사진 상세는 홈 위로 흐려지는 전환 중에 판정해, 아직 보이던 홈의 줄을 봤다.
   - 화면 표시로만 판정하고, 가장 왼쪽 표지를 기준으로 삼고, 전환이 끝난 뒤 보도록 고쳤다.
3. **55ace71:** 가짜가 붙잡힌 요청의 남은 시간을 풀린 뒤 재서 30초로 적었다(백엔드 분석). 또 계약상 묶음 단계도 잠금을 잡으므로 1분 미만 경로가 실행되지 않았다.
   - 들어온 순간에 재고, 붙잡기 두 번으로 그 경로를 실제로 만들도록 고쳤다.
4. **71ab1b5:** C1 시험이 재시작을 넘어 쌓이는 발급 수를 누적으로 셌다. 경우마다 새로 세도록 고쳤다.

## 4. 참고와 확인하지 못한 것

- 매수/매도 동그라미는 `aria-hidden`이라, 화면 읽기 프로그램은 매수/매도를 줄 맨 앞이 아니라 "매수 수량"에서 듣는다. 계약은 화면 표시만 정하므로 총괄 판단으로 그대로 둔다.
- 게시자 문구에서 계약 F17은 "(봇)", 설계 9.5는 "(봇 계정)"이다. 화면은 계약과 같은 "(봇)"이다.
- 미리보기 버전 줄은 `매매모아 0.10.0`이다. VERSION 0.11.0은 총괄의 다음 단계라 보지 않았다.
- 확인하지 못한 것:
  - 키 파일 권한(g·o 비트)은 POSIX에서만 돈다. 이번 실행은 Windows라 돌지 않았다.
  - 자동 인식(`source: auto`) 거래 줄은 인식을 꺼서 만들 수 없었다.
  - 실제 휴대폰 터치와 화면 읽기 프로그램은 확인하지 않았다.
  - 실제 GitHub 응답과 실제 앱 키, 8780 반영은 범위 밖이다. 첫 실제 등록은 사용자가 한다.
- `f16ui.mjs`는 후보 트리를 고를 수 없다. 후보 `app/`과 함께 보려면 프런트가 cdp-kit에 트리·python 선택을 더해야 한다.
- app 방식의 cdp-kit python 문제도 같은 수정으로 풀린다. 이번에는 감싸개로 대신했다.
