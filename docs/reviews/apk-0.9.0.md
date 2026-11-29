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

## 3. APK 독립 점검 (준비됨, 실행 대기)

완료물이 오면 독립 슬롯에서: aapt2(패키지 `com.maemaemoa.app`, versionName 0.9.0, versionCode 3, SDK 26/35, 권한이 0.8.0과 같은지), apksigner(검증, 서명 인증서 SHA-256이 dist 0.8.0과 같은지), 기본 서버 주소가 승인 설정(`main\android\local.properties`)·빌드 입력(server worktree)·APK에서 같은지 참/거짓만, APK에 시험 fixture·계정·사진·DB가 없는지, `check_android.py --src <android> --apk <APK>`. 주소·계정 값은 출력하지 않는다. 실제 폰 설치는 하지 않으며 미확인으로 남긴다.
