# F16 GitHub Issues 연동: 독립 검증 (Claude 검증)

브랜치 `work/claude-f16-github-review`. 소유 파일은 `tests/test_f16_github.py`와 이 문서다.
기준은 `docs/api-contract.md`의 F16 절과 이슈·도구 절이다. 그 절을 보강한 커밋은 `0ee8575`, `7d0dcfc`, `67946ad`, `49df35c`이다. 지시는 `docs/tasks/F16-github-issues.md`, `docs/tasks/F16-resume.md`.

시험은 계약 문구만 보고 썼고, 기대값을 구현에 맞추지 않았다. backend와 합의한 것은 주입 경계의 서명 하나뿐이다.

- 서명: `create_app(data_dir, github_transport, github_credentials, github_write_interval)`.
- 전송 하나: `transport(method, url, headers, body, timeout) -> (status, headers, body)`.
- 예외의 뜻: `ConnectionRefusedError`는 보내기 전의 실패다. `TimeoutError`와 그 밖의 `OSError`는 보낸 뒤의 실패다.

계약이 정하지 않은 값을 시험한 곳에서 구현과 다르면, 기대값을 고치지 않고 총괄 판정을 받았다.

## 1. 시험 자료와 안전

- **GitHub 쪽:** 실제 GitHub에는 연결하지 않는다. `FakeGitHub`가 전송 경계를 대신한다.
  - 가짜가 응답하는 경로: `/user`, `/rate_limit`, 저장소 GET, 이슈 목록(쪽 나눔과 Link), 생성, 조회와 PATCH, 라벨, 검색.
  - 모든 요청을 기록한다. 이 기록으로 외부 쓰기 수, 보낸 본문, 출처, 인증 헤더를 검사한다.
  - 다른 출처로 가는 요청은 응답하지 않고 기록만 한다.
- **자격 증명:** 토큰은 실행할 때마다 `secrets`로 지어낸 값이다. Git 자격 증명도 가짜 함수로 주입한다.
  - 토큰이 앱 응답 본문·헤더, DB, 백업, 로그 어디에도 없는지 매 요청마다 확인한다.
- **게시 계정:** 계정(login·id)도 지어낸 값이다. 이 값이 앱 응답, 로그, 보낸 본문에 나오지 않는지 본다(계약 `67946ad`).
- **데이터:** 데이터 폴더는 모두 임시 폴더이고 끝나면 지운다. 실제 `data/`, 실제 캡처, 8765·8780, NAS, 실제 계정은 열지 않았다.
- **원문 비노출 표지:** 원문 제목·본문·처리 메모·context·첨부 ID에 표지를 넣는다. GitHub로 나간 요청에 표지가 하나라도 섞이면 실패한다.
- **건너뜀 없음:** 52개를 쓸 때부터 필수 시험이다(총괄 지시). 구현이나 주입 경계가 없으면 건너뛰지 않고 실패한다. 마이그레이션 시험도 git이나 F16 전 커밋 `d275b86`이 없으면 실패한다.

## 2. 시험 목록 (54개)

| 묶음 | 수 | 보는 것 |
|---|---|---|
| DisabledTests | 2 | 꺼진 상태에서도 제보 기능이 그대로이고 외부 요청이 0이다. `MOA_GITHUB_ENABLED`는 값이 `1`일 때만 켜진다. |
| ConfigTests | 3 | 준비된 공개 저장소. 잘못된 저장소 표기를 거절한다. GitHub 응답별 reason. |
| MissingTokenTests | 2 | 자격 증명이 없으면 미리보기는 200·visibility null·외부 요청 0이다. publish·sync는 503·외부 쓰기 0이고 링크 상태가 그대로다. |
| GitCredentialTests | 4 | 명시하면 GCM을 쓴다. 없거나 깨진 자격 증명은 자격 증명 없음이다. 값이 `1`일 때만 켜진다. 환경 토큰이 우선한다. |
| PrivateRepositoryTests | 1 | 비공개 저장소는 visibility로 알린다. |
| PreviewTests | 5 | 기본 상태와 GET이 아무것도 쓰지 않음. 입력 검증. 공개 글과 버전만 담는다. 원하는 상태가 로컬 상태를 따른다. 해시가 안정적이고 입력을 따른다. |
| PublishTests | 4 | confirm이 false이거나 없을 때, 해시가 낡았을 때, 대상 저장소를 보냈을 때 모두 422이고 쓰기 0. 공개 요약만 보낸다. 요청 종류에 `enhancement` 라벨. 알려진 연결은 같은 이슈를 고친다. |
| SyncRefreshTests | 4 | sync에는 연결과 confirm이 필요하다. 상태·종류 라벨만 바꾸고 다른 라벨은 둔다. refresh는 원격만 읽고 로컬을 바꾸지 않는다. 등록 전 refresh가 만들지 않는다. |
| UnknownAndDuplicateTests | 12 | 생성 응답 유실은 unknown이 되고 표지로 복구한다. 생성 뒤 5xx도 unknown. 표지를 못 찾은 unknown은 다시 만들지 않는다. 뒤쪽 쪽의 표지를 찾고 PR은 무시한다. 첫 등록 전의 같은 표지에 연결한다. 다른 작성자의 위조 표지 2건(409, 쓰기 0). 보내기 전 거절은 failed. 목록 실패면 새로 만들지 않는다. 동시 등록은 POST 1회. 다른 DB의 같은 ID는 다른 이슈다. 끝나지 않은 sending은 재시작 뒤 unknown. |
| ErrorTests | 4 | 생성 경로 401·403·404·410·422·429의 안전한 오류와 재시도 없음. 알려진 번호의 404·410(refresh·sync). 사라진 원격 이슈를 새로 만들지 않는다. 다른 출처 redirect에 토큰을 싣지 않는다. |
| AccessTests | 1 | 로그인 없이 401. 다른 Origin 403. 기기 토큰 401. 없는 제보 404. |
| RepositoryChangeTests | 1 | 저장소 설정이 바뀌면 옛 연결을 새 저장소에 쓰지 않는다(`repository_changed`, 409). |
| DeleteTests | 4 | 로컬 삭제는 원격을 지우지 않는다. 전송 중 삭제는 409. 삭제가 먼저면 전송이 시작되지 않는다. unknown은 원격 쓰기 없이 지울 수 있다. |
| PreservationTests | 3 | 토큰이 DB·백업·로그에 없다. 백업과 복원 뒤 공간 UUID와 연결이 그대로다. 재시작해도 UUID가 같다. |
| MigrationTests | 1 | F16 전 main `d275b86`이 공개 API로 만든 스키마 3 DB를 새 코드로 연다. 자료를 보존하고 공간 UUID가 생긴다. |
| ToolTests | 3 | G4: `--note` 없는 close가 처리 메모를 지키고, 빈 값을 명시하면 지운다. 쓰기 명령은 `--data`나 비어 있지 않은 `MOA_DATA_DIR`가 없으면 종료 코드 2다. sync의 기본 출력과 허용 출력, 저장소 안 다른 경로 거절. |

## 3. 계약 가정 (F16-A)

계약 글자로 정해지지 않아 시험이 둔 가정이다. 시험 파일 머리말에도 같은 내용이 있다.

- **A3:** 자격 증명이 없을 때 integrations의 reason은 `unconfigured`와 `authentication` 둘 다 받는다.
- **A5:** 첫 등록 전에 같은 표지가 원격에 있으면 연결(200)과 409 둘 다 받는다. 어느 쪽이든 새로 만들지 않아야 한다.
- **A11:** GitHub 401·403·422·429는 이름 그대로 `authentication`, `permission`, `validation`, `rate_limit`로 본다.
- **A12:** 다른 작성자의 같은 표지에 대해 계약은 409만 정한다. 그 뒤의 state·error_code는 보지 않는다.
- **표지 조회 상한:** 계약에 값이 없어 상한 자체는 시험하지 않는다. 구현은 100개씩 10쪽이다.

총괄이 판정한 값(계약 `49df35c`):

- 404·410은 경로에 따라 나뉜다. 저장소·목록·생성 경로에서는 `permission`·`issues_disabled`, 알려진 번호 경로에서는 `not_found`·`gone`이다.
- 자격 증명이 없어도 미리보기는 로컬 준비라 200이다.
- 기기 토큰으로 F16 경로를 부르면 401이다(계약 기기 토큰 절).

## 4. 실행 결과

모두 총괄이 배정한 Python 슬롯에서, 격리 후보 `D:\project\maemae-moa-integration`(브랜치 `work/integration-f16-github-20261130`)로 돌렸다. 매번 실행 전에 확인한 것:

- 후보 HEAD.
- 필요한 커밋이 모두 들어 있는지: backend `8ef9fa4`, frontend `fc725fd`, 원장 `7bc927c`, 그리고 시험 커밋.
- 작업 트리가 깨끗한지(실행 뒤에도 다시 확인).
- app·tools·tests의 Python 74개 `py_compile`.

환경은 `MOA_*`·`GITHUB_*`·`GH_*`를 모두 지우고 돌렸다. 범위는 `test_f16_github`, `test_issues`, `test_issues_tool`, `test_f13_admin`이다.

| 회차 | 후보 HEAD | 결과 | 원인과 조치 |
|---|---|---|---|
| 1 | `53e4f1c` | 126개 중 통과 74, 오류 51, 실패 1, 건너뜀 0 (106.8초) | 시험 바인딩 문제(아래 첫 표)를 `997ed1e`에서 고쳤다. 기대값은 그대로다. |
| 2 | `11676f2` | 126개 중 통과 123, 실패 3, 건너뜀 0 (118.7초) | 계약이 정하지 않은 값 3건이 달랐다. 총괄 판정(아래 둘째 표)에 따라 `aa72e53`에서 고쳤다. |
| 3 | `57f8224` | **128개 모두 통과, 실패·오류·건너뜀 0** (119.8초) | F16 54, issues 35, tools 10, F13 29 |

1회차 원인(시험 바인딩, 앱 문제 아님):

| 증상 | 원인 | 조치 |
|---|---|---|
| 오류 51개 | 가짜 GCM 함수 `credentials(self)`가 테스트 도구의 `credentials(username, password)`를 덮어, `setUp`의 소유자 설정에서 TypeError가 났다. | `git_credentials`로 이름을 바꿨다. |
| 실패 1개 | 마이그레이션 시험이 기존 DB 서버로 바꾼 뒤 `self.data_dir`를 갱신하지 않았다. 그래서 `restart()`가 빈 폴더를 열어 401이 났다. | `data_dir`를 갱신하도록 했다. |

2회차 세 건(계약 공백, 앱 문제 아님):

| 세 건 | 구현 | 시험이 가정한 값 | 판정과 조치 |
|---|---|---|---|
| 생성 POST 404 | `permission` | `not_found` | 생성 경로는 `permission`. 알려진 번호의 404 시험을 따로 더했다. |
| 생성 POST 410 | `issues_disabled` | `gone` | 생성 경로는 `issues_disabled`. 알려진 번호의 410은 `gone`. |
| 자격 증명 없는 preview | 200, visibility null | 503 | 미리보기는 200·외부 요청 0이다. publish·sync는 503·쓰기 0이고 링크 상태가 그대로다(sync 시험 추가). |

backend는 세 건 모두 의도한 동작이라고 확인했다. 앱 소스는 바꾸지 않았다.

### 4.1 전체 Python (총괄 배정 단독 슬롯)

- 후보를 `57f8224`로 동결했다. 실행 전후 모두 작업 트리가 깨끗했고 추적되지 않는 파일도 0이었다.
- 환경: `MOA_*`·`GITHUB_*`·`GH_*`를 모두 지웠다. `MOA_OCR`은 테스트 도구가 정하게 두었다(인식 시험은 시험마다 `auto`로 켠다).
- 명령: 후보 루트에서 `.venv\Scripts\python.exe -u -m unittest discover -s tests -v`.
- 결과: **637개 실행, `OK`. 실패·오류·건너뜀 0.** 31개 모듈 가운데 F16이 54개다. 306.0초(프로세스 전체 307초).
- 로그에 `skipped`가 든 줄이 6개 있지만, 모두 시험 이름이나 설명 속 낱말이다(`test_new_assets_are_skipped`, `skipped_rows` 등). 건너뜀 결과 표시는 0이다.

로그(Git 밖)는 모두 `%TEMP%\claude\1bf4d0744359d6f1\816331e6-06b2-4dd7-ae3c-17135b6bd0dc\scratchpad\f16run\`에 있다.

- 파일: `focused-53e4f1c.log`, `focused-11676f2.log`, `focused-57f8224.log`, `full-57f8224.log`.
- 로그에는 합성 값만 있고 토큰 흔적(`ghp_`)은 0이다.
- 시험용 임시 서버가 찍은 일회용 첫 계정 설정 코드가 남아 있다. 임시 폴더와 함께 사라진 서버의 값이라 다시 쓸 수 없다.

### 4.2 실제 F16 API + 가짜 GitHub UI 행복 경로 (총괄 배정 단독 headless 슬롯)

- **준비물:** 프런트의 driver `f16happy.mjs`와 공용 CDP 도구 `cdp-kit.mjs`, backend의 launcher `f16_ui_fixture.py`.
  - 인계 문서의 SHA-256과 세 파일이 모두 일치했고, 실행 직전에 다시 확인했다. 실행 전에 세 파일과 launcher README를 끝까지 읽었다.
  - 바꾼 파일은 없다.
- **트리와 환경:** 후보 `b28b198`. `57f8224`와는 문서 2개만 다르고 app·web·tests·tools·VERSION 차이는 0이다. `MOA_*`·`GITHUB_*`·`GH_*`를 지우고 돌렸다.
- **서버와 브라우저:**
  - 서버는 127.0.0.1:8772에 빈 TEMP 데이터로 띄웠다. 토큰은 launcher 프로세스 안에서만 새로 만든다.
  - 헤드리스 Edge는 디버깅 포트 9372, 새 프로필로 띄웠다.
  - F16 응답은 CDP로 만들지 않는다(fulfill 0). 서버 밖 출처는 막는다. web에는 외부 출처 참조가 없다.
- **결과: 27/27 통과**(67초).
  - 연동 ready(공개 저장소).
  - 빈 공개 입력에서 서버 미리보기를 받고, 진짜 `preview_hash`와 `confirm:true`로 게시했다. 두 번 눌러도 요청은 1건이었다.
  - published #1, GitHub 주소, `GitHub #1` 링크와 알림.
  - 원격 확인(open).
  - 로컬 `done` 뒤 상태 반영: closed/completed, `needs_sync` 해소, 요청 본문은 `{confirm:true}`.
  - 공개 요약 변경이 같은 #1에 반영됐다.
  - 생성 POST 1회. 원문 sentinel 미전송. 외부 출처 요청 0. 콘솔 오류 0.
- **독립 대조**(가짜 GitHub 기록 12개: GET /user 3, 저장소 GET 4, 목록 1, 생성 POST 1, 번호 GET 1, PATCH 2):
  - 쓰기는 3번이고 모두 #1이다. 생성 POST 1번, 상태 반영 PATCH 1번, 요약 변경 PATCH 1번.
  - 상태 반영 PATCH의 키는 `state`·`state_reason`뿐이다.
  - 요약 변경 PATCH는 같은 #1에 고친 요약과 표지를 실었다.
  - `stats.json`은 creates 1, `sentinel_sent: false`, `non_api_origin` 0이다.
- **누출 검사:** 가짜 기록, 통계, results.json, 콘솔 출력 모두 `ghp_`·Bearer·authorization·가짜 계정 0건이다.
  - sentinel은 results.json 검사 1(로컬에서 합성 제보를 만든 응답)에만 있다. GitHub 쪽과 화면의 F16 POST에는 없다.
- **정리:**
  - 끝난 뒤 8772·9372를 듣는 곳 0, 이 실행의 Edge 0, launcher Python 0.
  - TEMP의 `moa-*`는 실행 전과 같다(새로 남은 것도, 지운 것도 없음).
  - driver가 합성 자료 폴더를 지웠고, 이 실행의 Edge 프로필과 빈 downloads는 내가 지웠다.
- **보존(Git 밖):** `%TEMP%\claude\1bf4d0744359d6f1\816331e6-06b2-4dd7-ae3c-17135b6bd0dc\scratchpad\f16ui\run1-022210\`
  - results.json, fake-github.jsonl, stats.json, shots `h1-preview.png`·`h2-published.png`. 원본과 해시가 같다.
  - 콘솔 출력은 같은 폴더 위의 `run1-console.log`다. 원본 결과는 프런트 scratchpad의 `run-f16happy-022210`에 있다.
- **초점:** 27개 검사에는 초점 단정이 없다. `h2-published.png`에서 등록 뒤 GitHub 링크에 초점 테두리가 보이지만, 단정하지 않았으므로 1회차만으로는 미검증이다. 4.3에서 확인했다.

### 4.3 초점 보강 driver v2: 2·3회차 (총괄 배정 단독 headless 슬롯)

- **driver v2:** 프런트의 `f16happy.mjs`(SHA-256 `3ead7c2e…`)다. cdp-kit·launcher는 1회차와 같다. 2·3회차 모두 같은 해시로 돌렸다.
- **v1→v2 diff 검토:** 1줄이 빠지고 37줄이 더해졌다.
  - 빠진 1줄은 등록 단계의 `return`이다. 같은 값에 시트 안 초점 여부만 더해 돌려준다.
  - 기존 검사 줄은 하나도 빠지거나 바뀌지 않았다. 더한 것은 초점 검사 5개와, 누르기 전에 그 단추에 `focus()`를 하는 줄이다.
  - 새 검사:
    - ① 등록 시트가 열리면 초점이 시트 안.
    - ② 게시 뒤 GitHub 링크.
    - ③ 공개 요약 변경 뒤 GitHub 링크.
    - ④a 원격 확인 뒤, ④b 상태 반영 뒤: 누른 단추가 카드에 남아 있으면 정확히 그 단추, 없어졌으면 카드 안. 어느 경우든 body는 안 된다.

| 회차 | 후보 HEAD | `web/issues-github.js` | 결과 |
|---|---|---|---|
| 2 | `b28b198` | `fc725fd`와 같은 블롭 `34d54ae2`(5c12ca8 없음) | **30/32**. ④a·④b 실패. 두 경우 모두 누른 단추가 다시 그린 카드에 남아 있는데 초점이 `a.gh-link`에 있었다. 나머지 30개는 통과. |
| 3 | `f6312b8` | `5c12ca8`과 같은 블롭 `38d3b2dd` | **32/32 통과**. ④a는 `원격 상태 확인`, ④b는 `GitHub에 상태 반영` 단추에 초점이 있다. |

- **찾은 결함(앱, 프런트 소유):** 공개된 카드에서 요청 중 단추가 잠기면 초점을 GitHub 링크로 옮겼다. 그러면 끝난 뒤 다시 그릴 때 링크를 새 목표로 읽어, 누른 단추로 돌아오지 못했다.
  - 1차 모의 smoke는 링크가 없는 상태에서만 이 경로를 지나 통과했다.
  - 수정은 프런트 `5c12ca8`의 한 줄이다. 잠긴 동안에는 카드 제목에만 둔다.
  - 총괄이 이 수정을 승인했고, 원장이 후보에 `--no-ff`로 병합했다.
  - 기대값은 바꾸지 않았다.
- **`b28b198`→`f6312b8` 차이:** `web/issues-github.js`(+3/−1, `5c12ca8` 그대로)와 `docs/tasks/F16-resume.md`뿐이다.
  - app·tests·tools·VERSION 차이는 0이다. 그래서 4.1의 전체 Python 637개 결과는 이 HEAD의 서버·시험·도구에 그대로 해당한다.
  - `node --check web/issues-github.js`를 통과했다.
- **2·3회차 공통:**
  - 가짜 호출 12개, 생성 POST 1회, 쓰기 3번 모두 #1. 상태 반영 PATCH의 키는 `state`·`state_reason`뿐이다.
  - `stats.json`은 creates 1, `sentinel_sent: false`, `non_api_origin` 0이다. 외부 출처 요청 0, 콘솔 오류 0.
  - 기록·통계·results·콘솔에 `ghp_`·Bearer·authorization·가짜 계정 0건. sentinel은 results 검사 1(로컬 합성 제보 생성 응답)에만 있다.
  - 실행 전후 후보 트리가 깨끗했다. 끝난 뒤 8772·9372·Edge·launcher 남음 0, TEMP `moa-*`는 실행 전과 같다. 이 실행의 Edge 프로필만 지웠다.
- **보존(Git 밖):** `%TEMP%\claude\1bf4d0744359d6f1\816331e6-06b2-4dd7-ae3c-17135b6bd0dc\scratchpad\f16ui\`
  - 폴더 `run2-022611\`, `run3-022858\`(results.json, fake-github.jsonl, stats.json, shots 2장).
  - 콘솔 출력 `run2-console.log`, `run3-console.log`.

## 5. 확인하지 못한 것

- 실제 GitHub의 동작: 응답 모양, 404로 권한을 숨기는 것, 레이트 리밋 헤더. 가짜는 공식 문서의 모양을 따랐을 뿐이다.
- 실제 Git Credential Manager 호출과 자식 환경. 시험은 함수 주입만 본다. `GIT_ASKPASS` 제거는 backend가 `8ef9fa4`에 있다고 보고했고, 이 시험으로는 확인하지 않았다.
- 실제 프로세스 종료와 재시작. 시험은 같은 데이터 폴더로 새 앱을 만드는 것으로 흉내 낸다(A6).
- 다른 작성자 표지나 알려진 번호 실패 뒤의 state, 계정 확인(`GET /user`) 자체의 실패 사유, 표지 조회 상한. 모두 계약에 정해지지 않았다.
- UI의 키보드만으로 하는 전체 조작. 초점 검사는 driver가 단추에 `focus()`를 한 뒤 스크립트로 누른 것이다. 실제 Tab·Enter 입력은 아니다.
- UI의 동시 요청, 응답 유실 뒤 복구, 실제 휴대폰 터치, 화면 읽기 프로그램.
- 운영 마이그레이션, 8780 반영, 실제 GitHub 연결 GET. 실제 GitHub 이슈 생성은 하지 않았다.
