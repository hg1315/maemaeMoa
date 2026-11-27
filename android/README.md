# 매매모아 안드로이드 앱

갤럭시에서 증권 앱 화면을 찍으면, 그 스크린샷을 NAS의 매매모아 서버에 자동으로 올리는 앱이다. 서버가 날짜·종목·거래를 읽어 채운다. 앱 화면은 서버의 웹앱을 그대로 띄운다. 계약은 `docs/api-contract.md`의 "기기 연결 (안드로이드 앱)" 절이다.

- 화면 셋: **연결**(서버 주소·사용자 이름·비밀번호·기기 이름), **본 화면**(웹앱), **자동 올리기 설정**.
- 처음에는 아무것도 올리지 않는다. 설정에서 "올릴 앱"을 골라야 그 앱의 스크린샷만 올라간다.
- 스크린샷 폴더(`DCIM/Screenshots`, `Pictures/Screenshots`) 밖의 사진(카메라, 다운로드, 메신저)은 어떤 설정에서도 자동으로 올리지 않는다.
- 연결한 뒤에 찍은 스크린샷만 자동으로 올린다. 그 전 것은 설정의 "지난 스샷도 올리기"로 따로 올린다.

## 빌드

이 PC 기준(2026-11-28). 받은 것은 Gradle이 구글·Maven Central에서 가져온 라이브러리뿐이다.

| 필요한 것 | 이 PC의 위치 |
|---|---|
| JDK 17 이상 | `%USERPROFILE%\.jdks\jbr-21.0.11` |
| Android SDK(플랫폼 35, 빌드 도구 34 이상) | `%LOCALAPPDATA%\Android\Sdk` |
| Gradle 8.9 | 래퍼(`gradlew`)가 `%USERPROFILE%\.gradle\wrapper\dists`의 배포본을 쓴다 |

SDK 위치는 `android/local.properties`(커밋하지 않는다)나 `ANDROID_HOME`으로 알려 준다.

```powershell
cd android
"sdk.dir=$($env:LOCALAPPDATA.Replace('\','\\'))\\Android\\Sdk" | Set-Content -Encoding ascii local.properties   # 한 번만
$env:JAVA_HOME = "$env:USERPROFILE\.jdks\jbr-21.0.11"
.\gradlew.bat :app:testDebugUnitTest      # JVM 단위 테스트(기기 없이)
.\gradlew.bat :app:assembleDebug          # APK
.\gradlew.bat :app:lintDebug              # lint (보고서: app/build/reports/lint-results-debug.html)
```

메모리가 빠듯한 PC라 `gradle.properties`에서 Gradle 768MB, Kotlin 512MB로 묶고 데몬·병렬·구성 캐시를 껐다. 빌드는 한 번에 하나만 돌린다.

**APK 위치**: `android/app/build/outputs/apk/debug/app-debug.apk`(디버그 서명). 빌드 산출물은 Git에 넣지 않는다.

### 실제 서버에 붙이는 시험

`ServerFlowTest`는 앱의 네트워크 코드를 실제 서버에 붙여 연결 → 확인 → 올리기 → 인식 상태 → 세션 교환 → 자동 올리기 한 번 → 연결 해제까지 돌린다. 임시 데이터 폴더로 띄운 빈 서버(포트 8775)가 있어야 하고, 없으면 건너뛴다. 시험용 계정은 시험이 만든다.

```powershell
# 저장소 루트에서: 빈 임시 데이터 폴더로 서버 띄우기
$env:MOA_DATA_DIR = (New-Item -ItemType Directory "$env:TEMP\moa-flow-$(Get-Random)").FullName
$env:MOA_OCR = 'off'
Start-Process .\.venv\Scripts\python.exe '-m','uvicorn','app.main:app','--host','127.0.0.1','--port','8775'
# android 폴더에서
$env:MOA_TEST_SERVER = 'http://127.0.0.1:8775'
.\gradlew.bat :app:testDebugUnitTest --rerun
# 끝나면 서버를 끄고 임시 폴더를 지운다
```

## 설치

디버그 APK를 직접 설치한다. 스토어에는 올리지 않는다.

- **USB**: 폰의 개발자 옵션에서 USB 디버깅을 켜고 연결한 뒤
  `"%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe" install -r android\app\build\outputs\apk\debug\app-debug.apk`
- **파일로**: APK를 폰에 복사(메일·메신저·USB 파일 전송)하고 내 파일에서 연다. "출처를 알 수 없는 앱 설치"를 그 앱(내 파일 등)에 한 번 허용해야 한다. 설치한 뒤에는 다시 꺼 두는 것을 권한다.
- 같은 PC에서 빌드한 디버그 APK끼리는 덮어 설치된다. 다른 PC에서 빌드한 APK는 서명이 달라 먼저 지워야 한다(지우면 연결도 다시 해야 한다).

## 처음 쓰는 순서

1. **서버 주소**: `https://`를 권한다(예: Tailscale의 `https://<기기>.<tailnet>.ts.net`, `docs/nas-deploy.md` 5절). `http://`는 사설 주소(192.168.x.x, 10.x, 172.16~31.x), `localhost`, Tailscale 대역(100.64~127.x)일 때만 경고와 함께 받는다. 공인 주소와 도메인 이름의 `http://`는 받지 않는다. 자체 서명 인증서는 믿지 않는다.
2. **사용자 이름·비밀번호**: 웹 로그인과 같다. 비밀번호는 연결 요청에 한 번 쓰고 저장하지 않는다. 틀리면 로그인과 같은 시도 제한이 걸린다.
3. **기기 이름**: 웹의 기기 목록과 캡처의 "○○에서 자동으로 올림"에 보인다. 기본값은 폰에 정해 둔 이름이다.
4. 연결되면 설정 화면이 열린다. **사진 권한**을 "모두 허용"으로 주고, **알림**을 허용하고, **올릴 앱**을 고른다.

## 권한

| 권한 | 왜 | 없으면 |
|---|---|---|
| 인터넷 | 서버에 올리기 | 동작하지 않는다 |
| 사진(13 이상 `READ_MEDIA_IMAGES`, 12 이하 `READ_EXTERNAL_STORAGE`) | 새 스크린샷 찾기와 읽기 | 자동 올리기가 멈춘다. 웹 화면에서 직접 올리기(파일 선택)는 된다 |
| "선택한 사진만"(14 이상 `READ_MEDIA_VISUAL_USER_SELECTED`) | 이 상태를 알아보려고 선언만 한다 | "선택한 사진만"을 고르면 새 스크린샷을 볼 수 없어 자동 감지가 되지 않는다. 설정 화면이 그 사실과 바꾸는 길을 보여 준다 |
| 알림(13 이상 `POST_NOTIFICATIONS`) | "거래 N건을 읽었습니다", 연결 끊김 | 알림 없이 올리기만 한다 |

알림에는 거래 수만 쓴다. 금액·종목은 쓰지 않는다(잠금 화면에 보인다).

## 삼성 절전에서 빼기

갤럭시는 오래 열지 않은 앱을 재운다. 재워지면 자동 올리기가 늦어지거나 멈춘다. One UI 버전에 따라 이름이 조금 다르다.

1. 설정 › 배터리 › 백그라운드 사용 한도 › **사용 안 함 상태로 두지 않을 앱** › + › 매매모아.
2. 설정 › 애플리케이션 › 매매모아 › 배터리 › **제한 없음**(또는 "최적화 안 함").
3. 앱의 설정 화면 "절전" 칸에서 배터리 최적화 상태를 볼 수 있고, "배터리 설정 열기"로 안드로이드의 최적화 목록을 연다.

## 동작

- **자동 감지**: WorkManager가 이미지 저장소(MediaStore) 변경 트리거로 깨어나고(앱이 꺼져 있어도), 15분 주기 작업이 놓친 것을 줍는다. 한 번에 하나만 돈다. Wi-Fi에서만 켜면 둘 다 Wi-Fi 조건이 붙는다.
- **고르기**: 갤럭시 파일 이름 `Screenshot_YYYYMMDD_HHMMSS_앱이름.jpg`의 앱 이름으로 고른다. 앱 이름에는 공백·한글·밑줄이 들어갈 수 있다. 앱 이름이 없는 이름(`Screenshot_2026-11-28-02-15-00.png` 같은 다른 제조사, 구버전)은 "앱 이름 없음"으로 묶는다.
- **올리기**: 토큰으로 `POST /api/assets`. 함께 보내는 `origin`은 `{app, captured_at, path}`이다. `captured_at`은 파일 이름의 시각(폰 시간대), 없으면 저장 시각이다. 서버는 이것을 기록 날짜로 쓰지 않는다.
- **다시 시도**: 네트워크 오류·5xx·429는 30초에서 시작해 두 배씩 늘려 최대 6시간 간격으로, 12번까지 다시 시도한다. 413·415·422(크기·형식·검증)는 버린다. 이미 있던 사진(중복)은 끝난 것으로 친다.
- **401**: 연결이 끊긴 것이다(웹에서 해제, 비밀번호 변경). 올리기를 모두 멈추고, 대기열은 남겨 둔 채 알린다. 다시 연결하면 새 대기열로 시작한다.
- **인식 결과**: 올린 뒤 최대 90초 동안 5초마다 상태를 보고, 덜 끝났으면 2분 뒤 다시 본다. 30분이 지나면 더 기다리지 않는다.
- **대기열**은 폰에 저장한다. 파일 내용은 넣지 않고 MediaStore id·이름·폴더만 넣는다.

## 보안

- 서버 주소와 기기 토큰은 안드로이드 키스토어의 AES-GCM 키로 감싸 앱 전용 저장소에 둔다. 백업과 기기 이전에서 앱 데이터를 모두 뺐다(`allowBackup=false`, `data_extraction_rules.xml`).
- 로그를 남기지 않는다. 토큰·비밀번호·파일 내용·응답 본문을 어디에도 찍지 않는다.
- WebView는 자바스크립트를 켜지만 연결한 서버의 출처(scheme·host·port)만 연다. 다른 `http(s)` 주소는 기본 브라우저로 넘기고, `intent:`·`file:`·`javascript:` 같은 주소는 막는다. 파일 접근·콘텐츠 접근·원격 디버깅은 껐다. 자바스크립트에 앱 기능을 내주지 않는다(`addJavascriptInterface` 없음).
- 웹 세션: 앱이 토큰으로 `POST /api/devices/session`을 불러 받은 쿠키(HttpOnly, SameSite=Strict)를 WebView 쿠키 저장소에 넣는다. 쿠키가 아직 유효하면 새로 받지 않는다.
- 내려받기(원본·CSV·백업)는 같은 출처만 받는다. 웹 세션 쿠키를 붙여 안드로이드 다운로드 관리자로 `Download` 폴더에 받는다.
- `network_security_config.xml`은 평문(http)을 기본값에서 연다. 이 파일은 IP 대역을 지정할 수 없어서다. 대신 앱 코드(`core/ServerAddress.kt`)가 사설 주소일 때만 http를 받는다. lint가 이 줄을 경고한다(`InsecureBaseConfiguration`).
- 연결 해제는 서버에서도 이 기기를 지운다. 토큰으로 잠깐 세션을 받아 해제하고 그 세션도 닫는다. 실패하면 웹의 기기 목록에서 지우라고 알린다.

## 코드 구성

| 위치 | 내용 |
|---|---|
| `app/src/main/java/com/maemaemoa/app/core/` | 안드로이드 API와 떨어진 순수 Kotlin. 파일 이름 해석(`ScreenshotName`), 올릴지 판정(`UploadPolicy`), 재시도(`RetryPolicy`), 대기열(`UploadQueue`), 한 번의 순서(`UploadRunner`), 서버 주소(`ServerAddress`), 링크·알림 문구(`Rules`), 네트워크(`MoaApi`, `HttpURLConnection`), JSON(`MiniJson`) |
| `app/src/main/java/com/maemaemoa/app/` | 화면 셋, WorkManager 작업과 예약, MediaStore 조회, 알림, 저장소 |
| `app/src/test/` | JVM 단위 테스트와 실제 서버 시험 |

의존성은 `androidx.activity`, `androidx.core`, `androidx.work` 셋이다. Compose, 분석·광고 SDK, 구글 플레이 서비스는 쓰지 않는다.

## 알려진 한계 (실제 기기에서 아직 확인하지 않은 것)

이 앱은 PC의 JVM 단위 테스트, 실제 서버 시험, 빌드와 lint까지만 확인했다. 아래는 폰을 연결해 확인해야 한다.

- 권한 창: 13·14 이상의 사진 권한 창, "선택한 사진만"을 골랐을 때의 표시와 설정으로 가는 길, 알림 권한 창.
- 저장소 변경 트리거: 스크린샷을 찍자마자 작업이 깨어나는지, 깨어나기까지 걸리는 시간, 카메라 사진에도 깨어나지만 아무것도 올리지 않는지.
- 갤럭시의 실제 스크린샷 파일 이름과 폴더(`DCIM/Screenshots/`), 증권 앱별 앱 이름 표기.
- 삼성 절전: 재워졌을 때 트리거·주기 작업이 얼마나 늦어지는지, 절전에서 뺀 뒤 나아지는지.
- WebView 쿠키: 세션 쿠키(HttpOnly, SameSite=Strict, https일 때 Secure)가 웹앱 요청에 실리는지, 웹앱의 CSP 아래에서 화면이 그대로 동작하는지, 다크 모드.
- 파일 선택: 웹 화면의 "사진 올리기"에서 갤러리 선택 창이 열리고 여러 장 선택이 되는지.
- 내려받기: 원본·CSV·백업이 `Download`에 받아지는지(다운로드 관리자가 쿠키를 붙여 받는지).
- 알림: 인식 결과 알림, 눌렀을 때 그 캡처 상세로 가는지, 연결 끊김 알림.
- 화면 여백: 안드로이드 15의 화면 끝까지 그리기에서 상태 표시줄·내비게이션 바·키보드 여백.
- 안드로이드 9 이하(API 26~28)의 경로 처리(`DATA` 열)와 내려받기 위치(앱 전용 폴더).
- 자동 감지는 스크린샷 폴더의 앱 이름 규칙에 기댄다. 증권 앱이 화면 캡처를 막으면(보안 화면) 스크린샷 자체가 만들어지지 않는다.
- WebView 안에서는 웹앱의 "홈 화면에 추가"와 공유 대상(share target)이 동작하지 않는다. 안드로이드 공유 메뉴로 올리기는 아직 없다.
