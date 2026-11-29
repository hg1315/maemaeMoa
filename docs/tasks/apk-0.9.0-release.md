# Android 0.9.0 APK 배포

- 요청: 2026-11-30, 사용자가 0.9.0 APK 배포를 지시했다.
- 총괄: 사양·배정·검토·병합·배포를 담당한다. 앱 변경과 검증은 기존 Claude 담당에게 맡긴다.
- 범위: Android 버전 0.9.0 / versionCode 3. applicationId와 기존 0.8.0 APK의 서명을 유지한다. 서버·웹 동작은 바꾸지 않는다.
- 구현: `claude-backend`, `work/claude-apk-090`, `android/`의 버전과 Android 안내 문서. 기본 서버 주소는 기존 승인된 Git 밖 설정으로만 주입하고 값을 보고하지 않는다.
- 독립 검증: `claude-reviewer`. APK 메타데이터·서명·업데이트 호환성·권한·기본 주소 일치·시험 데이터 미포함을 확인한다. 실제 폰 설치는 수행하지 않은 경우 미확인으로 남긴다.
- 실행 순서: 구현 커밋 → 단독 Gradle 단위 테스트·assembleDebug·lintDebug → 독립 APK 점검 → 총괄 병합 → Git 밖 `dist/` 복사·SHA-256 확인 → GitHub `v0.9.0` Release에 APK와 체크섬 게시 → 내려받기 확인.
- Gradle과 전체 Python·헤드리스 브라우저를 동시에 실행하지 않는다. NAS·8765·실제 사용자 자료는 변경하지 않는다.
- 배포 파일: `maemae-moa-0.9.0-debug.apk`. 기존 설치와 동일한 디버그 서명으로 개인용 업데이트 파일을 제공한다. APK는 Git 소스 이력에 넣지 않는다.
- 인수인계·검증 문서: `claude-ledger`가 실제 보고된 결과만 갱신하고 총괄이 병합한다. 비밀번호·계정·사진·거래·실제 주소를 배포 노트나 문서에 넣지 않는다.
