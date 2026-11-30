# Android 0.11.0 APK 독립 점검과 0.11.1 거래 줄 UI (Claude 검증)

2026-11-30, Reviewer(`claude-reviewer`), 브랜치 `work/claude-f17-github-app-review`.

- 지시
  - 총괄 배정, `docs/tasks/apk-0.11.0-release.md`의 독립 검증 항목.
  - 계약 286~287행(main 5d74920): 거래 목록 줄의 썸네일은 자동 인식 거래에만.
- 이 슬롯에서 한 일
  - Gradle·전체 Python은 돌리지 않았다. 헤드리스 브라우저는 UI 점검 두 번만 썼다.
  - 앱 소스·후보 트리·메인 폴더·`dist/`는 읽기만 했다.
  - 기본 서버 주소·계정 값은 출력하지도 적지도 않았다.

## 1. APK 0.11.0 독립 점검 — 통과, 차단 없음

### 대상

- 경로: `D:\project\maemae-moa-claude-worktrees\server\android\app\build\outputs\apk\debug\app-debug.apk`
  - 3,123,139바이트, 파일 시각 11-30 19:23:59.
  - 크기가 0.9.0과 바이트 단위로 같지만 해시는 다르다. 내용 차이는 아래에서 비교했다.
- SHA-256: `A656371F196A41AAEFAE3E974E17F83A8B17D62CC0BFE0292B25CE37F88D433A`. 백엔드 보고값(a656371f…433a)과 같다.
- 빌드 원본: `work/claude-apk-0110` `9a0ad3a`(작업 트리 변경 0).
  - APK가 커밋보다 4분 먼저 만들어졌다. 그래서 빌드 때의 작업 트리가 커밋과 같은지는 직접 증명하지 못했다.
  - 다만 커밋의 `android/` 변경은 네 파일뿐이다: `build.gradle.kts` 버전, `MainActivity.kt` 사용자 에이전트 한 줄, `MainScreenTest.kt`, README.
  - APK dex의 사용자 에이전트 문자열이 커밋 코드와 정확히 같다.
- 기준: `D:\project\maemae-moa-claude\dist\maemae-moa-0.9.0-debug.apk`(읽기만). SHA-256 `F710E523…36FF`, 0.9.0 검증 기록과 같은 파일이다.

### 결과

| 점검 | 결과 |
|---|---|
| 패키지·버전(aapt2) | `com.maemaemoa.app`, versionName `0.11.0`, versionCode `4`(기준 3), targetSdk 35, debuggable(디버그 빌드) |
| 권한 | 기준 0.9.0과 같음(10개, 차이 0) |
| 매니페스트 전체 | 버전 줄을 뺀 198줄이 0.9.0과 같음. 내보낸 구성 요소·백업 설정 변화 없음 |
| 서명(apksigner, JBR 21) | 검증 통과(v2). **서명 인증서 SHA-256이 0.9.0과 같음**(DN: Android Debug) |
| 업데이트 호환성 | 같은 패키지, 같은 서명 인증서, versionCode 4 > 3 → 0.9.0 위에 덮어 설치할 조건 충족(실기기 미확인) |
| 기본 서버 주소(참/거짓만) | 승인 설정(`main\android\local.properties`)·빌드 입력(server worktree)에 값 있음, **둘이 같음**, **APK 안에 그 주소가 있음**, 0.9.0 APK에도 같은 주소가 있음(주입 방식 불변), `DEFAULT_SERVER_URL` 상수 이름 있음 |
| 시험 자료 미포함 | 항목 107개(0.9.0과 이름 차이 0). `res/` 밖의 DB·사진·압축·CSV·키·JSON 0, `assets/` 0. 표지 20개 모두 0건: 시험 계정·비밀번호, `SQLite format 3`, `.demo`, 로컬 경로, `Screenshot_2026`, PEM, `ghp_`·`ghs_`, `moa-synthetic`, F16·F17 sentinel, 키 폴더 이름 |
| 사용자 에이전트 토큰 | 코드 `MainActivity.kt:167`: `userAgentString + " MaemaeMoaAndroid/1 MaemaeMoaApp/" + BuildConfig.VERSION_NAME`. dex에 상수로 접힌 `" MaemaeMoaAndroid/1 MaemaeMoaApp/0.11.0"`이 있다. 0.9.0 dex에는 `MaemaeMoaApp/`이 없다 |
| 웹 판별식 | `web/theme-boot.js:5`의 `/(?:^|\s)MaemaeMoaAndroid\/1(?=\s|$)/`를 파일에서 그대로 꺼내 5가지로 확인했다(아래). 9a0ad3a·main·후보 c4c852a의 같은 파일이다 |
| 서버의 처리 | `app/`·`tools/`는 사용자 에이전트를 판별하지 않는다. 제보 `context.user_agent` 상한은 300자이고(계약 466행), 화면이 300자로 자른다(`web/issues.js:129`). 예시 사용자 에이전트는 200자다 |
| `tests/check_android.py --src <server android> --apk <위 APK>` | 결함 후보 0. 소스 점검의 "확인 필요"는 0.9.0 때와 같은 종류(눈으로 볼 곳)뿐이다. APK 안 사설 주소는 주입한 기본 주소라 예상된 것이다. Git: 커밋되면 안 되는 파일 없음 |

- 판별식 확인 5가지
  - 맞아야 함: 0.11.0 앱(두 토큰), 0.9.0 앱(기존 표식만).
  - 안 맞아야 함: 일반 모바일 브라우저, `MaemaeMoaAndroid/10`, 앱 버전 토큰만.
  - 모두 기대대로다. 앱 버전 토큰은 `(?:^|\s)MaemaeMoaApp\/(\d+\.\d+\.\d+)(?=\s|$)`로 `0.11.0`을 읽을 수 있다.
- **시험 쪽 정정:** `tests/check_android.py`의 Git 점검은 `--src`가 이 저장소 안이라고 가정했다. 그래서 다른 worktree의 `android/`를 주면 멈췄다. `--src`가 속한 저장소에서 `git ls-files`를 하도록 한 줄 고쳤다. 판정은 그대로다.
- **증거:** `C:\Users\hg131\AppData\Local\Temp\claude\1bf4d0744359d6f1\816331e6-06b2-4dd7-ae3c-17135b6bd0dc\scratchpad\apk0110\evidence\`
  - `verify-out.txt`, `ua-regex-out.txt`, `check-android-out.txt`.
  - 주소·계정 값은 없다. 비밀 값 검색 결과는 표지 이름 줄과 예시 도메인뿐이다.
  - 점검 스크립트 `verify-apk-0110.ps1`·`ua-regex.mjs`는 같은 폴더 위(`apk0110\`)에 있다. 저장소 밖이다.

### 확인하지 못한 것

- 실제 폰 설치, 0.9.0 위 덮어 설치와 실행, 실제 WebView 사용자 에이전트 문자열.
- Gradle 단위 시험(`MainScreenTest`의 사용자 에이전트 확인 포함)과 lint는 백엔드 보고값이다. 직접 돌리지 않았다.
- `dist/` 복사, GitHub `v0.11.0` Release 게시, 내려받기 확인은 총괄·원장 단계다.
- 기본 주소가 실제 서버에 닿는지는 확인하지 않았다(값을 보지 않았다).

## 2. 0.11.1 거래 줄 UI — 390px 9/9, 360px 9/9 통과

- 후보: `D:\project\maemae-moa-integration` `work/integration-0111-20261130` HEAD `c4c852a`.
  - 프런트 a4d3a3d, APK 9a0ad3a, 서비스 워커 v26, VERSION 0.11.1. 계약 5d74920을 포함한다.
- 실행
  - `MOA_TEST_ROOT`=후보, `MOA_TEST_PYTHON`=f17-test.
  - `node tests/check_trade_side.mjs`를 `MOA_TRADE_SIDE_WIDTH`=390, 360으로 한 번씩 돌렸다.

### 점검을 새 계약에 맞춘 것 (`tests/check_trade_side.mjs`, `tests/trade_side_server.py`)

- **기대**
  - 모든 줄은 맨 앞이 매수/매도다(그대로).
  - 썸네일은 `source: auto` 줄에만 있어야 한다. 직접 입력 줄은 캡처가 연결돼 있어도 줄 안에 그림이 0개여야 한다.
  - 사진 상세의 연결 거래 줄은 맨 앞 매수만 본다(원래 썸네일을 쓰지 않는 곳).
- **자동 인식 거래 만들기:** 자동 거래는 인식기로만 생긴다.
  - 그래서 `tests/trade_side_server.py`가 후보의 `create_app`에 시험 경계 `ocr`(가짜 인식기)와 `sync_analysis`를 넣어 띄운다.
  - 가짜 인식기는 세로 그림에만 매수 한 줄을 돌려준다. 꼴은 `moa_testkit.TRADE_SCREEN_TEXT`와 같고, 작은 지어낸 숫자다.
  - 만든 직후 그 거래의 수량·단가·금액·실현손익을 null로, 종목을 합성 이름으로 고친다. `source`는 읽기 전용이라 `auto`로 남는 것을 확인했다.
  - 그래서 화면에 금융 수치가 나오지 않는다. 직접 입력 근거용 가로 그림에서는 자동 거래가 생기지 않는 것도 확인했다.
- **종목 화면:** 썸네일로 줄을 찾지 않는다. `거래` 제목 구역의 목록 항목을 줄로 보고, 줄이 정확히 1개인지 본다.

### 결과 (두 폭 같음)

| 점검 | 390 | 360 |
|---|---|---|
| 홈 최근 거래: 세 줄 맨 앞 매수/매도. 자동 인식 줄만 썸네일, 캡처 연결 직접 입력 줄도 그림 0 | 통과 | 통과 |
| 홈: 자동 인식 줄 썸네일을 누르면 그 캡처의 사진 상세(`#/asset/{id}`), 상세의 줄 맨 앞 매수 | 통과 | 통과 |
| 사진 상세(직접 입력 근거 캡처): 연결 거래 줄 맨 앞 매수 | 통과 | 통과 |
| 거래 내역: 세 줄 맨 앞 매수/매도, 썸네일은 자동 인식 줄에만 | 통과 | 통과 |
| 달력 그날: 직접 입력 두 줄 맨 앞 매수/매도, 그림 0 | 통과 | 통과 |
| 종목 화면(직접 입력·캡처 연결): 줄 1개, 맨 앞 매수, 그림 0 | 통과 | 통과 |
| 종목 화면(자동 인식): 줄 1개, 맨 앞 매수, 썸네일 읽힘 | 통과 | 통과 |
| 이 서버 밖 요청 0 / 콘솔 오류 0 | 통과 | 통과 |

- **측정값(390):**
  - 모든 줄의 가장 왼쪽 글자는 매수/매도 동그라미다(왼쪽 32px). 그보다 왼쪽 글자는 0이다.
  - 직접 입력 줄의 그림은 0개, 자동 인식 줄의 썸네일은 1개이고 읽혔다. 자동 인식 줄에는 `확인 전`·`자동 인식` 표시가 있다.
  - 직접 입력 줄에 빈 썸네일 칸은 없다(PNG).
- **정리:** 8772 listener 0, Edge 프로세스 수는 실행 전과 같다. TEMP `moa-*`는 실행 전 178개로 돌아왔다(결과 폴더는 증거로 옮김). 후보 트리 변경 0, 새 `__pycache__` 0.
- **증거:** 같은 `apk0110\evidence\` 아래 `trade-side-390\`, `trade-side-360\`(report.json, PNG 7장씩).

### 확인하지 못한 것

- 실제 Tesseract 인식으로 만든 거래 줄. 이번에는 시험 경계의 가짜 인식기로 만든 `auto` 거래만 봤다.
- 실제 휴대폰 터치, 화면 읽기 프로그램.
- 매수/매도 동그라미가 `aria-hidden`인 점은 이전 판정대로 그대로다(계약은 화면 표시만 정한다).
