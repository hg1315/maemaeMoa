# Android 0.11.0 APK 배포

- 요청: 2026-11-30, 사용자가 "0.11.0 일단 apk로 만들어줘"라고 지시했다. 같은 대화에서 "새로운 apk 나오면 받으라고" 서버가 알려 주는 업데이트 기능을 물었다.
- 총괄: 사양·배정·검토·병합·배포를 담당한다. 앱 변경과 검증은 기존 Claude 담당에게 맡긴다. 절차는 `docs/tasks/apk-0.9.0-release.md`와 같다.
- 범위:
  - Android `versionName` 0.11.0, `versionCode` 4. applicationId와 기존 APK의 디버그 서명을 유지해 0.9.0 위에 덮어 설치되게 한다.
  - **앱 버전 표시 한 가지(업데이트 알림 준비):** WebView 사용자 에이전트의 기존 토큰 `MaemaeMoaAndroid/1`은 그대로 두고, 그 뒤에 공백으로 구분한 토큰 `MaemaeMoaApp/<versionName>`(예: `MaemaeMoaApp/0.11.0`)을 더한다. 값은 BuildConfig에서 읽는다. 기존 웹의 `MaemaeMoaAndroid/1` 판별(`web/theme-boot.js` 등)과 서버의 기기·제보 context 처리가 깨지지 않아야 한다. 업데이트 알림 자체(서버·화면)는 이번 범위가 아니다.
  - 그 밖의 네이티브 동작·권한·기본 서버 주소 주입 방식은 바꾸지 않는다. 서버·웹 코드는 바꾸지 않는다(이미 0.11.0).
- 구현: `claude-backend`, 브랜치 `work/claude-apk-0110`, `android/`와 Android 안내 문서. 기본 서버 주소는 기존 승인된 Git 밖 설정으로만 주입하고 값을 보고하지 않는다.
- 독립 검증: `claude-reviewer`. APK 메타데이터(versionName·versionCode·applicationId)·서명이 0.9.0과 같은 키인지·업데이트 호환성·권한 불변·기본 주소 일치·시험 데이터 미포함, 사용자 에이전트 토큰 두 개가 함께 있고 기존 판별 정규식이 그대로 맞는지 확인한다. 실제 폰 설치는 하지 않았으면 미확인으로 남긴다.
- 실행 순서: 구현 커밋 → 단독 Gradle 단위 테스트·assembleDebug·lintDebug → 독립 APK 점검 → 총괄 병합 → Git 밖 `dist/` 복사·SHA-256 확인 → GitHub `v0.11.0` Release에 APK와 체크섬 게시 → 내려받기 확인(원장).
- Gradle과 전체 Python·헤드리스 브라우저를 동시에 실행하지 않는다. NAS·8765·8780·실제 사용자 자료는 변경하지 않는다. `%LOCALAPPDATA%\MaemaeMoa\` 아래는 열지 않는다.
- 배포 파일: `maemae-moa-0.11.0-debug.apk`. APK는 Git 소스 이력에 넣지 않는다.
- 인수인계·검증 문서: `claude-ledger`가 실제 보고된 결과만 갱신하고 총괄이 병합한다. 비밀번호·계정·사진·거래·실제 주소를 배포 노트나 문서에 넣지 않는다.
