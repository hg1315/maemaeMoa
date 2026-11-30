# F18 앱 업데이트 알림 — Claude 팀

사용자 결정: 2026-11-30, "서버에 업데이트 기능을 넣을 수 있나? 새로운 apk 나오면 받으라고" → "진행해, 0.11.0부터 진행하자". 계약은 `docs/api-contract.md` F18이다. 기준 main `4768140`(서버·웹 0.11.1, 안드로이드 0.11.0 소스). 총괄만 계약을 고친다.

| 담당 | 브랜치 | 소유 |
|---|---|---|
| Claude 백엔드 | `work/claude-f18-update-server` | `app/`: `MOA_APK_DIR` 설정, `latest.json` 읽기·검증(폴더 안 일반 파일, 크기, 200 MiB 상한, SHA-256, 크기·수정 시각 캐시), `GET /api/app/android`, `GET /api/app/android/apk`(세션 인증, 기기 토큰 불가, 응답 머리글) |
| Claude 프런트 | `work/claude-f18-update-mobile` | `web/`: 사용자 에이전트의 `MaemaeMoaApp/<판>` 읽기, 세 자리 판 비교, 홈 알림 띠(받기·나중에, 판별 기억), 설정의 앱 버전 줄, 앱 밖 브라우저에서는 숨김, 서비스 워커 `moa-shell-v27` |
| Claude 검증 | `work/claude-f18-update-review` | `tests/`: 계약만 보고 API 시험(TEMP 가짜 APK·`latest.json`, 불일치·경로·꺼짐·인증·기기 토큰)과 UI 점검(앱 사용자 에이전트 흉내로 띠·받기·나중에·설정 줄, 일반 브라우저 숨김) |
| Claude 원장 | `work/claude-f17-github-app-ops` | 릴리스 때 `dist\latest.json` 쓰기(0.11.0 APK 배포에서 시작), 8780 설정에 `MOA_APK_DIR` 추가·반영(총괄 별도 배정) |

지킬 것: 실제 APK를 저장소에 넣지 않는다. 외부 서비스 요청 없음. `%LOCALAPPDATA%\MaemaeMoa\` 아래는 열지 않는다. 담당은 정적 확인과 자기 집중 시험만 하고, 전체 Python·UI(headless)·Gradle은 총괄 슬롯에서 하나씩. 8765·8780·NAS·메인 폴더는 바꾸지 않는다. 목표 서버·웹 0.12.0. 네이티브(APK) 변경은 없다.

완료 조건: 0.11.0 앱(토큰 있음)에서 서버의 더 높은 판이 있으면 띠가 보이고, 받기가 같은 출처 APK를 내려받으며, 나중에는 같은 판에서 다시 띄우지 않는다. 토큰 없는 앱·일반 브라우저에는 보이지 않는다. 파일 검증이 하나라도 어긋나면 알리지도 내려주지도 않는다.
