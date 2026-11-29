# Android 0.9.0 APK — 독립 검증 (Claude 검증)

지시: `docs/tasks/apk-0.9.0-release.md`, 총괄 위임(2026-11-30): `DiagnosticsScreenTest.kt`(필요한 최소 수정), `tests/check_android.py`, 이 문서. 브랜치 `work/claude-apk-090-review`(= `work/claude-apk-090` `064afd5` + main `0d9e6a0`). 앱 `src/main`은 고치지 않는다.

## 1. `DiagnosticsScreenTest.freshConnectionShowsWhatIsMissing` 실패 진단

backend의 첫 Gradle 단위 시험 결과(`work/claude-apk-090`의 `android/app/build/test-results`, 11-30 00:33): `DiagnosticsScreenTest` 6개 중 1개 실패, `DiagnosticsScreenTest.kt:47`의 `assertTrue`.

- **원인: 시험이 앱 버전을 글자로 고정했다.** 47행은 `lines.any { it.startsWith("앱 0.8.0 · Android ") }`였다. 이번 빌드는 `versionName`을 0.9.0으로 올렸고(`064afd5`), 진단 첫 줄은 `BuildConfig.VERSION_NAME`으로 만든 "앱 0.9.0 · Android …"가 된다. 앱은 맞게 동작한다.
- **기본 서버 주소와는 관계없다.** 이 시험은 `connect("http://192.168.0.10:8780")`로 연결을 먼저 저장하므로 진단의 서버 줄은 주입한 기본 주소가 아니라 그 연결이다. 31~45행(서버·연결·권한·자동 올리기 등 12줄)은 모두 통과했고 47행에서만 멈췄다.
- **기본 주소 주입/미주입 두 조건은 이미 따로 시험된다.** 계약 "연결 화면의 서버 주소"(저장된 이전 주소 우선, 없으면 빌드에 주입한 `DEFAULT_SERVER_URL`)에 대해:
  - `core/PairDefaultsTest`: 빌드 설정과 무관하게 직접 넣은 값으로 이전 주소 우선, 주입값 앞뒤 공백 제거, 주입이 없으면 빈 값 세 경우를 본다.
  - `ScreensTest.kt:55`: 연결 화면의 미리 채운 값이 그 빌드의 `BuildConfig.DEFAULT_SERVER_URL.trim()`과 같은지 본다(주입·미주입 어느 빌드에서도 성립).
  - 그래서 입력 격리를 더 할 필요는 없다고 판단했다. 시험 소스에 `DEFAULT_SERVER_URL`이 빈 값이라고 가정한 곳은 없다(검색으로 확인).

### 수정 (`android/app/src/test/java/com/maemaemoa/app/DiagnosticsScreenTest.kt`, 47행만)

- 기대값의 근거: `android/README.md` "진단" — 진단은 앱·안드로이드 버전과 기종을 보여 준다. 앱의 버전은 빌드가 선언한 `versionName`이고, 그것이 `BuildConfig.VERSION_NAME`이며 APK의 `versionName`(aapt2)과 같은 값이다.
- 바꾼 것: 진단 줄이 `"앱 ${BuildConfig.VERSION_NAME} · Android "`로 시작하는지 본다. 그 값이 `숫자.숫자.숫자` 꼴인지도 본다(빈 값이면 실패). 나머지 12줄의 기대값은 그대로다.
- 배포 번호 0.9.0 / versionCode 3 자체는 이 단위 시험이 아니라 APK 독립 점검(aapt2)에서 본다. 단위 시험에 배포 번호를 적으면 버전을 올릴 때마다 깨진다(이번 실패).
- **실행하지 않았다**(Gradle 금지, 무거운 재실행은 별도 배정). 문법은 같은 패키지의 `BuildConfig`를 쓰는 `ScreensTest`와 같은 꼴이다.

`ServerFlowTest`가 서버 미설정으로 건너뛰어진 것은 backend가 합성 API 서버를 준비해 맡는다(이 문서 범위 밖).

## 2. `tests/check_android.py` 보강

- 소스 점검에서 Git 밖 `android/local.properties`(SDK 경로·기본 서버 주소)를 읽지 않게 했다. 예전에는 `.properties`를 모두 읽고 정규식에 맞는 줄을 그대로 출력해, 주소가 어떤 패턴에 걸리면 값이 출력될 수 있었다.
- APK 안 사설 주소 표시는 그대로 두되 값은 출력하지 않고, 기본 서버 주소를 주입한 빌드면 예상된 것이라는 설명을 붙였다(승인 설정과의 일치는 따로 참/거짓으로 본다).
- `py_compile` 통과. 실행은 APK 점검 슬롯에서.

## 3. APK 독립 점검 (총괄 배정 슬롯, 2026-11-30)

**결과: 통과, 차단 없음.** Gradle·전체 테스트·브라우저는 돌리지 않았고 dist 복사·업로드도 하지 않았다. 주소·계정 값은 출력하지 않았다.

### 대상

- 경로: `D:\project\maemae-moa-claude-worktrees\server\android\app\build\outputs\apk\debug\app-debug.apk`(3,123,139바이트, 파일 시각 11-30 00:32)
- 직접 계산한 SHA-256: `F710E52381145AA5E6A068E4B9F1B879F3A28FD6E6BB8FA9FD0C4223045336FF`. backend 보고값과 같다.
- 크기가 dist 0.8.0과 우연히 같아 그 파일도 계산했다: `FFC7639E…34965E4`로 다른 파일이다.
- 빌드 원본: `work/claude-apk-090` HEAD `730d998`. APK는 `730d998`(시험만 고친 커밋)보다 앞서 만들어졌지만, `064afd5`(버전 올림)부터 `730d998`까지 `android/app/src/main`·`build.gradle.kts`·`settings.gradle.kts` 차이가 0줄이라 앱 내용은 HEAD와 같다.

### 결과

| 점검 | 결과 |
|---|---|
| 패키지·버전(aapt2) | `com.maemaemoa.app`, versionName `0.9.0`, versionCode `3`, targetSdk 35(minSdk 26), debuggable(디버그 빌드) |
| 권한 | dist 0.8.0과 같음(차이 0). 계약 권한 + WorkManager·AndroidX가 병합한 것. READ_EXTERNAL_STORAGE maxSdkVersion 32 |
| 내보낸 구성 요소 | 시작 화면 `MainActivity`와 `SystemJobService`(BIND_JOB_SERVICE), `DiagnosticsReceiver`·`ProfileInstallReceiver`(DUMP)뿐. 새 `AppSelectionActivity`는 내보내지 않음 |
| 백업 | allowBackup false, fullBackupContent false, dataExtractionRules 있음 |
| 서명(apksigner) | 검증 통과(v2 서명). dist 0.8.0도 검증 통과. **서명 인증서 SHA-256이 0.8.0과 같음**(DN: Android Debug) |
| 업데이트 호환성 | 같은 패키지·같은 서명 인증서이고 versionCode 3 > 0.8.0의 2 → 기존 0.8.0 위에 덮어 설치할 조건을 충족(실기기 미확인) |
| 기본 서버 주소(참/거짓만) | 승인 설정(`main\android\local.properties`)에 값 있음, 빌드 입력(server worktree `local.properties`)에 값 있음, **둘이 같음**, **APK 안에 그 주소가 있음**(두 파일 기준 모두), APK에 `DEFAULT_SERVER_URL` 상수 이름 있음 |
| 시험 자료·계정·사진·DB | APK 항목 107개, `res/` 밖의 DB·사진·압축·CSV 0, `assets/` 0. 표지 12개(`SQLite format 3`, `f12-test`, `moa-owner`, 시험 비밀번호 2종, `flowtest`, `MOA_TEST_SERVER`, `F12 합성`, `.demo`, `C:\Users`, `D:\project`, `Screenshot_2026`)가 든 항목 모두 0 |
| `tests/check_android.py --apk <위 APK>` | 결함 후보 0. 소스(`730d998`, 이 브랜치의 `android/`와 server worktree가 같은 커밋) 점검은 이전과 같은 "확인 필요"(눈으로 볼 곳)뿐이고, APK 안 사설 주소는 주입한 기본 주소라 예상된 것. Git: 커밋되면 안 되는 파일 없음 |

증거 로그(임시 폴더, 주소·계정 값 없음): `%TEMP%\claude\…\scratchpad\apk090\verify-out.txt`, `check-android-out.txt`. 점검 스크립트 `verify-apk.ps1`도 같은 폴더(저장소 밖).

### 확인하지 못한 것

- 실제 폰 설치·0.8.0 위 덮어 설치·실행(하지 않았다).
- 2회차 Gradle 171개 통과·lint 오류 0은 backend 보고값이다. 직접 돌리지 않았다.
- `dist/` 복사, SHA-256 게시, GitHub Release 업로드·내려받기 확인(총괄 단계).
- 기본 주소가 실제 서버에 닿는지(주소 값을 보지 않았다).
