# 인수인계

- 기준: 2026-12-01, 0.14.0 출시 뒤(Android APK 0.14.0 배포, 8780 0.14.0 반영). Codex가 맡았던 일을 대응 Claude 담당 4명에게 인계한 뒤의 상태다([Claude 팀 인계 지시서](tasks/claude-team-handoff.md), main `16efb69`).
  - 최근 완료·반영 결과는 [검증 기록](verification.md)의 F11 절, 이전 통합 결과는 F10 절을 함께 본다.
  - 현재 배정은 인계 지시서와 최신 계약을 따른다. 인계 전 F12/F13 배정은 [F12/F13 팀 지시서](tasks/F12-F13-team.md)에 있다.
  - 경로는 모두 저장소 루트 기준이다.
- 먼저 읽을 것: [AGENTS.md](../AGENTS.md)(규칙·명령·소유), [docs/api-contract.md](api-contract.md)(기준), 이 문서.
- 판정 표기:
  - **확인됨**: 총괄이나 검증 담당이 실제로 돌려 보고 문서에 남긴 것.
  - **담당 보고**: 구현 담당만 돌려 본 것(총괄·검증 담당이 다시 돌리지 않음).
  - **확인 못 함**: 아무도 확인하지 않은 것.

## 1. 지금 상태 한눈에

- **계약 테스트**: 총괄이 전달한 F11 Reviewer 최종 결과는 전체 554개 통과·실패/오류/건너뜀 0(240.974초), 집중 17개 통과다. 배포 담당은 재실행하지 않았다. F10의 전체 537개·JS 35개 확인 기록은 `docs/verification.md`에 보존한다.
- **자동 인식**: 실제 캡처 15장으로 거래 25건이 정답표와 모든 칸에서 맞았다(`docs/verification.md`, 총괄 확인). 실자료는 이 15장뿐이고, 다른 화면 형식은 합성 이미지로만 봤다.
- **F10 기능**: 사진 메타데이터 기본 날짜와 사용자 수정 보호, 전체 인식 칩에서 거래 입력·수정, 기존 종목 선택 버튼, 일·월·년 종합과 기록 있는 달의 초록 음영, 최근 검색어 5개, 날짜 입력 너비를 통합했다. `종목`·`모음` 명칭은 유지한다.
- **F11 서버**: 소스 VERSION 0.8.1, 구현 `9f398f1`·독립 테스트 `f1c5acf`를 main에 반영했다. 저장 OCR 1건을 읽기 전용 재대조해 목표 TIGER·KODEX200 검출을 확인했으며 기존 사진·거래·종목은 수정하지 않았다. 전체 사진 재인식이나 기존 기록의 복구 완료를 뜻하지 않는다.
- **데모 8780**: Git 밖 SQLite 백업 후 기존 `.demo/data-auto`와 계정·기기·세션·설정을 유지해 가상환경 Python으로 숨김 재시작했다. `/`·인증 상태 200, 초기 설정 불필요를 확인했다. 인증이 필요한 `/api/version`은 401이므로 응답 버전은 미확인이다. 승인된 환경 설정은 Git 밖 `.team/f11-demo-settings.json`, 백업과 기동 로그는 `backups/f11-0.8.1-20261129T124349Z/`에 있다. 향후 기동도 전역 Python 대신 `.venv/Scripts/python.exe`를 사용한다.
- **0.14.0 출시(2026-11-30 16:00~16:07 UTC = 2026-12-01 KST, 원장 실행·확인)**: APK 0.14.0 배포(아래 "갤럭시 앱")와 8780 0.14.0 반영.
  - 8780 실행 커밋: `6f9c93b`(main, 서버·웹 0.14.0, 서비스 워커 `moa-shell-v30`). `app/`과 lock은 0.13.0(`dfd5c86`)과 같다. 웹은 `+` 메뉴의 `캡처 분류하기`(F20) 등이다.
  - 0.13.0과 같은 helper·순서: 8780만 중지 → 백업(파일 4개, SHA-256 같음, `.team/f140-backup-path.txt`) → 행 해시 기준표(판 4, 표 21개) → runtime을 `6f9c93b`로 분리 체크아웃 → `.team/start_8780_f17.ps1`(WMI). 설정은 그대로다(`MOA_APK_DIR` 포함). 8780은 1분 안쪽 멈췄다.
  - 기동 스크립트는 `6f9c93b`·0.14.0을 고정 확인한다. 고치기 전 사본은 `.team/start_8780_f17_dfd5c86.ps1`(`dfd5c86`·0.13.0)이고, 설정 사본 `.team/f17-demo-settings_dfd5c86.json`은 지금 설정과 같다.
  - 확인(로그인 없이, 모두 참): `/api/auth/status` 200, `/api/version` 401, `/sw.js` `moa-shell-v30`, 런처 시작 전 확인 6개, listener 부모가 f17-runtime python, 기존 표 21개 행·파일 보존, 8765·메인 폴더·메인 `.venv` freeze·사본 불변, 다른 셸에서도 같은 PID로 살아 있음, 이번 시작 뒤 서버 기록 오류 0줄.
  - **F18 조회:** available 참, `latest.version_name` 0.14.0, 크기·SHA-256이 `dist\latest.json`·dist APK와 같다. 경고 없음.
  - **`tests/check_android.py --latest`**(검증 담당이 미확인으로 남긴 항목): `dist\latest.json`의 version_name·version_code·size·sha256·file이 모두 APK와 같다. 판 0.14.0/5가 맞고, 0.11.0 대비 권한 더함·뺌 0, 서명 인증서 같음, 결함 후보 0줄, Git의 커밋되면 안 되는 것 0.
  - **확인 못 함:** 로그인한 화면의 `+` 메뉴·새 앱 띠, 실기기.
- **8780 0.13.0 반영 완료(2026-11-30 13:42~13:43 UTC, 원장 실행·확인)**:
  - 무엇: 웹만 바뀌었다. F19(달력 하나로·캡처 올린 순)와 종목 지도 설정 기억이다. 서비스 워커 `moa-shell-v29`. `app/`과 lock은 0.12.1(`37732cc`)과 같다.
  - 실행 커밋(앱 runtime): `dfd5c86`(main). 반영 전 근거(총괄·검증 담당 보고, 원장은 다시 돌리지 않음): 웹 관련 Python 통과, 독립 UI F19 18/18·지도 15/15·밀기 25/25·회귀 통과(`docs/reviews/0.13.0.md`).
  - 0.12.1과 같은 helper·순서: 8780만 중지 → 백업(파일 4개, SHA-256 같음, `.team/f130-backup-path.txt`) → 행 해시 기준표(판 4, 표 21개) → runtime을 `dfd5c86`으로 분리 체크아웃 → `.team/start_8780_f17.ps1`(WMI). 설정은 그대로다(`MOA_APK_DIR` 포함). 8780은 1분 안쪽 멈췄다.
  - 메모리: 시작 전 Gradle이 돌아 여유 물리 메모리가 254 MB였다. 다시 봤을 때 2,164 MB였고, 중지 직전에는 711 MB(커밋 여유 3,274 MB)였다. 헤드리스·전체 시험은 돌리지 않았다.
  - 기동 스크립트는 `dfd5c86`·0.13.0을 고정 확인한다. 고치기 전 사본은 `.team/start_8780_f17_37732cc.ps1`(`37732cc`·0.12.1)이고, 설정 사본 `.team/f17-demo-settings_37732cc.json`은 지금 설정과 같다.
  - 확인(로그인 없이, 모두 참): `/api/auth/status` 200, `/api/version` 401, `/sw.js` `moa-shell-v29`, 런처 시작 전 확인 6개, listener 부모가 f17-runtime python, 기존 표 21개 행·파일 보존(`github_links` 1행 포함), 8765·메인 폴더·메인 `.venv` freeze·사본 불변, F18 조회 참(available, 0.11.0, `dist\latest.json`과 크기·SHA 일치, 경고 없음), 다른 셸에서도 같은 PID로 살아 있음, 이번 시작 뒤 서버 기록 오류 0줄.
  - **확인 못 함:** 로그인한 화면의 F19 달력·캡처 탭과 지도 설정 기억(UI는 검증 담당이 후보에서 확인), 실기기.
- **8780 0.12.1 반영 완료(2026-11-30 13:09~13:10 UTC, 원장 실행·확인)**:
  - 무엇: 웹 세 가지 — 달력 오늘 표시의 두 자리 날짜, 거래 목록 줄 캡처 썸네일 없음, 최근 거래 5건. 서비스 워커 `moa-shell-v28`. `app/`과 lock은 0.12.0(`2277ae7`)과 같다.
  - 실행 커밋(앱 runtime): `37732cc`(main). 반영 전 근거(총괄·검증 담당 보고, 원장은 다시 돌리지 않음): 웹 관련 Python 147개 통과, 독립 UI 13/13·13/13·22/22(`docs/reviews/0.12.1.md`).
  - 0.12.0과 같은 helper·순서: 8780만 중지 → 백업(파일 4개, SHA-256 같음, `.team/f1201-backup-path.txt`) → 행 해시 기준표(판 4, 표 21개) → runtime을 `37732cc`로 분리 체크아웃 → `.team/start_8780_f17.ps1`(WMI). 설정은 0.12.0 판 그대로다(`MOA_APK_DIR` 포함). 8780은 1분 안쪽 멈췄다.
  - 기동 스크립트는 `37732cc`·0.12.1을 고정 확인한다. 고치기 전 사본은 `.team/start_8780_f17_2277ae7.ps1`(`2277ae7`·0.12.0)이고, 설정 사본 `.team/f17-demo-settings_2277ae7.json`은 지금 설정과 같다.
  - 확인(로그인 없이, 모두 참): `/api/auth/status` 200, `/api/version` 401, `/sw.js` `moa-shell-v28`, 런처 시작 전 확인 6개, listener 부모가 f17-runtime python, 기존 표 21개 행·파일 보존, 8765·메인 폴더·메인 `.venv` freeze·사본 불변, 다른 셸에서도 같은 PID로 살아 있음, 이번 시작 뒤 서버 기록 오류 0줄. F18 조회(별도 프로세스)도 다시 참이다(available, 0.11.0, `dist\latest.json`과 크기·SHA 일치, 경고 없음).
  - **앱 제보 1·2 닫음(반영 뒤, `tools/issues.py --data <8780 데이터> close`):** 둘 다 `done`, `fixed_in` `37732cc`, 처리 메모는 짧은 기술 설명이다.
    - 1: 거래 목록 줄 맨 앞 매수/매도, 목록 줄 캡처 썸네일 없음(0.11.0~0.12.1).
    - 2: 달력 오늘 표시가 두 자리 날짜를 자르던 문제(0.12.1).
    - 앱 제보 2에는 GitHub 링크가 있다. GitHub 쪽 상태 반영은 하지 않았다. 사용자가 앱에서 "GitHub에 상태 반영"을 누른다.
  - **확인 못 함:** 로그인한 화면의 세 가지 웹 변경(UI는 검증 담당이 후보에서 확인), 실기기.
- **8780 0.12.0(F18 앱 업데이트 알림) 반영 완료(2026-11-30 12:37~12:38 UTC, 원장 실행·확인)**:
  - 무엇: 0.11.0 앱(사용자 에이전트 `MaemaeMoaApp/` 토큰)에 서버가 새 APK를 알리고, 같은 서버에서 APK를 내려준다(계약 F18). 서비스 워커 `moa-shell-v27`. lock은 0.11.1과 같아 f17-runtime을 그대로 쓴다.
  - 실행 커밋(앱 runtime): `2277ae7`(main). 반영 전 근거(총괄 보고, 원장은 다시 돌리지 않음): F18 집중 45/45, 전체 Python 720/720(건너뜀 0), UI 업데이트 알림 18/18·거래 줄 9/9·GitHub 등록 11/11(후보 `f75b793`, 그 뒤 변경은 `app/app_update.py`의 내려받기 해시 재확인과 계약·문서뿐). 원장 F18 코드 검토(`docs/reviews/f18-app-update-code.md`) K1·C1·C2·C3 반영.
  - 0.11.1과 같은 helper·순서: 8780만 중지 → 데이터 폴더 전체 백업(파일 4개, SHA-256 같음, 위치는 Git 밖 `.team/f120-backup-path.txt`) → 행 해시 기준표(판 4, 표 21개) → runtime을 `2277ae7`로 분리 체크아웃(junction 그대로) → 설정에 `MOA_APK_DIR`을 더함 → `.team/start_8780_f17.ps1`(WMI). 8780은 1분 안쪽 멈췄다.
  - 설정 `.team/f17-demo-settings.json` = 0.11.1 설정 + `MOA_APK_DIR`(메인 폴더 `dist`, 절대 경로, Git 무시). 고치기 전 설정은 `.team/f17-demo-settings_4768140.json`, 고치기 전 기동 스크립트는 `.team/start_8780_f17_4768140.ps1`(`4768140`·0.11.1)로 남겼다. 기동 스크립트는 `2277ae7`·0.12.0을 고정 확인한다.
  - 확인(로그인 없이, 모두 참): `/api/auth/status` 200, `/api/version` 401, `/sw.js` `moa-shell-v27`, 런처 시작 전 확인 6개, listener 부모(venv 런처)가 f17-runtime python, 기존 표 21개 행·파일 보존(`github_links` 1행 포함), 8765 PID·실행 폴더·메인 폴더 HEAD·`app/`·`web/`·깨끗함·메인 `.venv` freeze·되돌리기 사본 불변. 다른 셸 호출에서도 같은 PID로 살아 있고, 이번 시작 뒤 서버 기록에 오류 0줄.
  - **F18 확인(로그인 없이):** 같은 코드(runtime)·같은 설정으로 별도 프로세스에서 `AndroidReleases`(서버의 `Runtime`과 같은 만들기)의 조회를 불렀다. 기능 켜짐, available 참, `latest.version_name` 0.11.0, 그 크기·SHA-256이 `dist\latest.json`과 같았다. `dist\latest.json`의 크기·SHA-256이 dist APK와 같았다. 조회 과정과 8780 서버 기록(이번 시작 뒤)에 F18 경고가 없었다.
  - **함께 확인된 것(F17 미확인 해소):** 반영 전 데이터에 사용자가 8780에서 처음 실제로 등록한 링크 1건이 있었다(published, 번호 있음). 서버 기록에 작성자 확인 "일치" 문장이 있고 "불일치"는 없다. 봇 id 가정이 실제 등록에서 맞았다.
  - **확인 못 함:** 로그인한 화면의 알림 띠·설정 줄, 실제 앱에서 받기(DownloadManager)와 설치. 지금 최신 APK가 0.11.0이라 0.11.0 앱에는 띠가 뜨지 않는 것이 정상이다. 더 높은 판을 올리기 전까지 실제 띠는 볼 수 없다.
- **8780 0.11.1 반영 완료(2026-11-30 10:47~10:48 UTC, 원장 실행·확인)**:
  - 무엇: 거래 목록 줄의 썸네일을 자동 인식 거래에만 보인다(계약 286~287행, 사용자 결정). 서비스 워커 `moa-shell-v26`. 서버 코드(`app/`)와 lock은 0.11.0(`f746984`)과 같다.
  - 실행 커밋(앱 runtime): `4768140`(main). 반영 전 근거(검증 담당 보고, 원장은 다시 돌리지 않음): 0.11.1 거래 줄 UI 390px·360px 각 9/9(`docs/reviews/apk-0.11.0-and-0111.md` 2절).
  - F17 반영과 같은 helper·순서: 8780만 중지 → 데이터 폴더 전체 백업(파일 3개, SHA-256 같음, 위치는 Git 밖 `.team/f1711-backup-path.txt`) → 행 해시 기준표(판 4, 표 21개) → runtime을 `4768140`으로 분리 체크아웃(junction 그대로) → `.team/start_8780_f17.ps1`(WMI). 8780은 1분 안쪽 멈췄다.
  - 기동 스크립트는 runtime HEAD·VERSION을 고정 확인하므로 `4768140`·0.11.1로 고쳤다. 되돌리기용으로 고치기 전 사본 `.team/start_8780_f17_f746984.ps1`(`f746984`·0.11.0)을 남겼다. 런처·설정·uvicorn 인수는 그대로다.
  - 확인(로그인 없이, 모두 참): `/api/auth/status` 200, `/api/version` 401, `/sw.js` `moa-shell-v26`, 런처 시작 전 확인 6개, listener 부모(venv 런처)가 f17-runtime python, 기존 표 21개 행·파일 보존, `github_links` 0행, 8765 PID·실행 폴더·메인 폴더 HEAD·`app/`·`web/`·깨끗함·메인 `.venv` freeze 불변. 다른 셸 호출에서도 같은 PID로 살아 있고, 이번 시작 뒤 서버 기록에 오류 0줄.
  - **확인 못 함:** 로그인한 화면의 썸네일 표시(UI는 검증 담당이 후보에서 확인), 실기기.
- **Android APK 0.11.0 배포(2026-11-30, 원장 실행·확인)**: 아래 "갤럭시 앱" 항목과 `docs/verification.md` "Android 0.11.0 APK 배포".
- **F17 GitHub App(로그인 없이 등록) 0.11.0 배포 완료(8780만, 2026-11-30)**:
  - 무엇: 서버가 사람의 GitHub 로그인(GCM·개인 토큰) 없이 GitHub App 개인 키로 설치 토큰을 받아 F16 등록을 한다(계약 F17). 게시자는 앱의 봇 계정이다. 같은 커밋에 등록 버튼 이름 `등록`과 모든 거래 줄 맨 앞 매수/매도 표시(앱 제보 1)가 들어 있다.
  - 실행 커밋(앱 runtime): `f746984`(main). 서버·웹 0.11.0, 서비스 워커 `moa-shell-v25`. 스키마는 4 그대로다.
  - 반영 전 근거(총괄 보고, 원장은 다시 돌리지 않음): f17-test 집중 155/155, 전체 Python 693/693(건너뜀 0), UI 거래 줄 7/7·등록 화면 32/32·40/40·게시자 app·token 11/11씩(`docs/reviews/f17-github-app.md`). 원장 코드 검토 K1·K2·C1 반영 확인(`docs/reviews/f17-github-app-code.md`).
  - 실반영(원장 실행·확인, 2026-11-30 10:04~10:05 UTC, 설계 `docs/design/github-app-no-login.md` 11절):
    - **python:** 8780은 F17 전용 가상환경 `D:\project\maemae-moa-venvs\f17-runtime`(기반 Python 3.12.3, lock 25줄 `--no-deps --only-binary=:all:`)으로 돈다. 메인 `.venv`(8765)에는 아무것도 설치하지 않았다(freeze 22줄 그대로).
    - **키:** GitHub App 개인 키는 저장소·worktree 밖 `%LOCALAPPDATA%\MaemaeMoa\github-app\`에 있다. 폴더·파일 ACL은 실행 사용자 하나뿐이다. **에이전트는 `%LOCALAPPDATA%\MaemaeMoa\` 아래를 열지도, 나열하지도, 읽지도 않는다.** Client ID와 키 경로는 Git 밖 `.team/f17-demo-settings.json`에만 있다.
    - **probe(실제 GitHub, 서버 없이 통합 worktree에서):** 연동 확인 함수 한 번에 ready 참, `author_kind` app, 공개 저장소. 허용된 요청 다섯 개뿐이었다(앱·설치 조회, 설치 토큰 발급, 봇 조회, 저장소 GET). 이슈·라벨 쓰기 0.
    - **순서:** 8780만 중지 → 데이터 폴더 전체 백업(SHA-256 같음, 위치는 Git 밖 `.team/f17-backup-path.txt`) → 행 해시 기준표(판 4, 표 21개) → runtime worktree를 `f746984`로 분리 체크아웃(`.venv`·`.tools\tessdata` junction 그대로) → `.team/start_8780_f17.ps1`(WMI)로 시작. 8780은 1분 안쪽 멈췄다.
    - **확인(로그인 없이, 모두 참):** `/api/auth/status` 200, `/api/version` 401, `/sw.js` `moa-shell-v25`. 런처 시작 전 확인(자격 증명 키가 앱 두 키뿐, `sys.prefix`가 f17-runtime, cryptography 판 = lock, F17 로컬 검사 방식 app·키 경로·권한 통과). listener 부모(venv 런처)의 실행 파일이 f17-runtime python이다. 기존 표 21개 행과 파일이 모두 보존됐고 `github_links` 0행이다. 다른 셸 호출에서 다시 봐도 같은 PID로 살아 있었다.
    - **바뀌지 않은 것:** 8765 PID·실행 폴더, 메인 폴더 HEAD `feac98f`·`app/`·`web/` 트리·깨끗함, 메인 `.venv` freeze, f16 설정·런처·스크립트. NAS는 접근하지 않았다.
    - **만들지 않은 것:** 실제 GitHub 이슈와 앱 시험 제보. 첫 실제 등록은 사용자가 앱에서 한다. 앱 제보 1은 사용자가 폰에서 확인한 뒤 총괄이 닫는다.
  - **되돌리기(데이터는 복원하지 않는다, 설계 11.3·R10):** 8780 중지 → runtime을 `0a6e93a`로 분리 체크아웃 → `.team\start_8780_f16.ps1`. f16 설정·런처는 그대로이고 python은 메인 `.venv`다.
  - **확인 못 함:** 실제 GitHub 쓰기(봇 계정의 첫 등록과 작성자 일치 기록), 로그인한 화면, 실기기.
- **F16 GitHub Issues 연동 0.10.0 배포 완료(8780만, 2026-11-30)**:
  - 무엇: 사용자가 앱에서 따로 쓰고 미리 확인한 공개 제목·기술 요약만 고정 저장소의 GitHub Issues에 수동 등록한다(계약 F16). 원문·처리 메모·첨부·context·계정은 보내지 않는다.
  - 실행 커밋(앱 runtime): `0a6e93a`(격리 통합 후보 `work/integration-f16-github-20261130`).
    - 서버·웹 0.10.0, 서비스 워커 `moa-shell-v24`, 스키마 4(`moa_instance`·`github_links` 추가).
    - 원격 main을 이 커밋으로 올렸다(명시 refspec, 강제 없음). 그 뒤에는 문서 커밋만 더했다.
  - 반영 전 근거:
    - 검증 담당 보고: 집중 128개, 전체 Python 637개, 실제 API+가짜 GitHub UI 27/27과 초점 포함 v2 32/32가 통과했다. 실패·오류·건너뜀 0.
    - 원장 백엔드 교차 검토: 차단 없음(C1 작성자 검증 반영).
    - 운영 helper 독립 재검토(Claude 프런트): 차단 0.
  - 실반영(원장 실행·확인, 2026-11-30 02:37~02:44 UTC):
    - **8780 실행 폴더를 옮겼다:** 별도 영구 runtime worktree `D:\project\maemae-moa-release-8780`(분리 체크아웃 `0a6e93a`, `.venv`·`.tools\tessdata` junction). 8765가 메인 폴더의 `web/`·`app/`을 읽기 때문이다.
    - **순서:**
      1. 8780만 중지
      2. 데이터 폴더 전체 백업(SHA-256 원본과 같음, 위치는 Git 밖 `.team/f16-backup-path.txt`)
      3. 기준표 작성
      4. 설정 `.team/f16-demo-settings.json` 작성: 기존 설정 + `MOA_GITHUB_ENABLED=1`·`MOA_GITHUB_REPOSITORY`·`MOA_GITHUB_USE_GIT_CREDENTIALS=1`. 토큰 값은 없다.
      5. runtime에서 숨김 시작(스키마 3→4)
    - **데이터 확인:** 판 4, 외래키 정상. 기존 사용자·세션·기기·사진·거래·제보·첨부와 파일이 모두 보존됐다. `moa_instance` 1행, `github_links` 0행.
    - **HTTP 확인:** 로그인 200·신원 일치 → `/api/version` 0.10.0 → `/api/integrations/github`(enabled·available·ready·고정 저장소·public) → 그 세션만 로그아웃. 확인 세션·시험 제보 잔재 0.
    - **바뀌지 않은 것:** 8765 PID, 8765 실행 폴더(메인 폴더), 메인 폴더 HEAD·`app/`·`web/` 트리가 반영 전후 같았다. NAS는 접근하지 않았다.
    - **만들지 않은 것:** 실제 GitHub 이슈와 앱 시험 제보는 만들지 않았다. 검증용 보호 입력은 사용 직후 지웠다.
    - **도중 한 번 멈췄다:** 8780 중지 뒤 helper의 포트 확인 조회가 빈 결과를 실패로 판정했다(PowerShell 종료 코드). 조회만 고쳐 독립 재검토(차단 0)를 받고 백업 단계부터 이어갔다. 8780은 약 5분(02:39~02:43 UTC) 멈췄다.
  - **메인 폴더(`D:\project\maemae-moa-claude`)는 0.9로 고정한다.** 8765가 여기서 돈다.
    - 로컬 `main`은 `feac98f`에 일부러 남아 원격 main보다 뒤다.
    - 메인 폴더에서 `git pull`·`git merge`·`git switch`·`git checkout`·`git reset`을 하지 않는다. `git fetch`는 해도 된다.
    - main 갱신은 메인 폴더 밖에서 하고, `git push origin <커밋>:refs/heads/main`(강제 없음)으로 올린다.
  - 8765는 11/18에 띄운 서버 코드에 최신 main 웹(v23)이 섞여 있다(백엔드 조사). 이번에 바꾸지 않았다. 8765를 0.10으로 올리는 일은 별도 사용자 결정이다(사용자 자료 백업·8765 재시작·스키마 3→4).
  - **확인 못 함:** 실제 GitHub 쓰기(이슈 등록)는 사용자가 앱에서 처음 누를 때 일어난다. 실기기 화면도 확인하지 않았다.
- **0.9.0 배포 완료(8780, 2026-11-30)**: 검증한 0.9.0 소스 전체가 main(`8e39e28`)에 통합됐고 8780에 반영됐다(총괄 보고). `VERSION` 0.9.0, 서비스 워커 `moa-shell-v21`.
  - 반영 전 근거(**확인됨**, 검증 담당):
    - 전체 Python 583개 통과(`5b80dcf`, `55b9e4d`). `ee8ea46`의 `app/`은 이 후보와 차이가 0줄이다.
    - F13 독립 29개 통과(`97d7ac4`).
    - F12 UI 최종 재검증: 인수 드라이버 14개·날짜 기억 회귀 7개 통과(`07b578f`).
  - 실반영(총괄 보고 기준. 원장은 다시 확인하지 않음):
    - 8780만 멈춰 데이터 폴더 전체를 백업했고, SHA-256이 같았다. 백업 위치는 Git 밖 `.team/f12-f13-backup-path.txt`에 있다.
    - `tools/admin_user.py`로 추가 관리자 1명을 만들었다(DB 판 2→3). 8780 재시작에 성공했다.
    - 실제 HTTP: 로그인 200, 신원 일치, 인증 `true`, `/api/version` 0.9.0. 확인 세션은 로그아웃 200으로 닫혔다.
    - 기존 사용자·유효 세션·기기·사진·거래가 모두 보존됐고, 외래키 정상, 남은 확인 세션 0이다.
    - 8765 PID는 그대로였고, NAS에는 접근하지 않았다.
  - 서버 반영 때 갤럭시 APK는 0.8.0 / versionCode 2 그대로였다. 그 뒤 APK 0.9.0을 따로 배포했다(아래 "갤럭시 앱"). 달력 스와이프 요청은 검토만 했고 이번 범위가 아니다. 상세는 `docs/verification.md`의 0.9.0 절에 있다.
- **F12 달력**(0.9.0, 반영됨):
  - 구현: 계약 F12로 승인된 Claude 프런트 `3de8fe5`(**담당 보고**). 범위는 월·년 격자와 초록 음영·선택 테두리, 선택 월/연도 하단 요약, 실제 확대·축소 모션, 마지막 선택일 복원·첫 진입 최근 기록일이다.
  - 기록 없는 달은 총괄 구현 기본값(현재 달 오늘·다른 달 1일)을 따르며 사용자 확정이 아니다. [기존 사양안](design/calendar-zoom-spec.md)과 차이는 최신 계약 F12가 우선한다.
  - 원장 검토: 기존 API로 공급할 수 있다(`docs/reviews/f12-api.md`).
  - Codex 검증이 준비한 독립 UI 검증 `1f405ec`은 기대값을 바꾸지 않고 Claude 검증에 인계됐다(`tests/check_calendar_zoom.mjs`, `tests/f12_calendar_fixture.json`, `docs/reviews/f12-calendar.md`).
  - 실제 브라우저 검증: 최종 후보 `ee8ea46`에서 인수 드라이버 14개·날짜 기억 회귀 7개가 통과했다(**확인됨**, `07b578f`). F14·쓰기·경계·모션 결과는 `b40c194`의 기록 그대로다(`ee8ea46`에서 다시 돌리지 않음).
- **F13 추가 관리자**(0.9.0, 8780에 반영):
  - 구현 수정 `148dd99`, 독립 테스트 29개 `97d7ac4`(**확인됨**, Claude 검증).
  - 보안 검토: Codex 보안 지적 `2d1ef5f`, Claude 후속 검토 `43f7592`.
  - 요청한 추가 관리자 1명 생성과 운영 마이그레이션을 2026-11-30 총괄이 8780에 반영했다(위 0.9.0 항목). 입력 정보는 코드·문서·로그로 옮기지 않는다.
  - 서버는 0.9.0이 됐다. F11 서버 0.8.1 기록은 위에 그대로 남긴다. Android APK는 그 뒤 0.9.0으로 따로 배포했다(아래 "갤럭시 앱").
- **F12·F13 통합 Python**: 별도 후보 `D:/project/maemae-moa-integration`(`work/integration-f12-f13-20261129`, HEAD `5b80dcf`)에서 583개 통과, 실패·오류·건너뜀 0이었다.
  - 근거: **확인됨**, Claude 검증 `55b9e4d`, `docs/reviews/f12f13-integration.md`.
  - 사용자 환경과 분리했고 실제 자료를 열지 않았다. 화면(브라우저) 검증과 실반영은 이 결과에 들어 있지 않다.
- **F14 종목 기간**(0.9.0, 반영됨):
  - 계약 F14(`7e633d2`): 종목 화면의 기간을 오늘 / 이번 달 / 올해 / 누적으로 바꾼다. 누적은 기존 전체와 같고, 기본값은 누적이다. 종목 범위만 바꾸고 다른 화면의 선택지는 그대로 둔다.
  - 구현: Claude 백엔드 `0b5e0c2`(`work/claude-f14-periods`).
  - 화면 결과는 후보 `b40c194`에서 기록됐다(`docs/reviews/f14-ui.md`, `07b578f`이 언급). `ee8ea46`에서 다시 돌리지는 않았다.
- **Team Graph 반영 완료**:
  - 경과: Codex 초안 `b4fe393` → Claude 백엔드 수정 `0506d81` → Claude 원장 독립 재검증 `7e8d6a1` → 총괄이 기존 패널에 반영.
  - 실제 반영 확인(E3): 옛 통합 4키가 최종 백업과 같고, 신규 팀별 8키가 생겼고, 누적 시간이 이어졌다(**확인됨**, `docs/reviews/team-graph.md` 9절).
  - 배정은 총괄이 관리하는 `.team/team_graph.config.json`(버전 1)에서 읽는다. 앞으로 활성 표시는 Claude 팀이다.
- **갤럭시 앱**: 0.14.0 / versionCode 5(2026-12-01 KST 배포, Release 게시 2026-11-30 16:04 UTC, 소스 `e2d5684`).
  - 바뀐 것(계약 F20): 캡처 분류하기(스크린샷 50장씩 한 장씩 분류, '정리 적용하기' 전에는 보내지도 지우지도 않음), 폰 안 `Documents/maemaemoa` 폴더와 보관함, 한 장씩 보기의 확대·자르기, 공유로 정리(한 번에 50장). 새 권한은 없다. 웹 `+` 메뉴의 `캡처 분류하기`는 앱 0.14.0 이상에서 보인다.
  - 독립 점검(**확인됨**, 검증 담당, `docs/reviews/0.14.0.md`): APK 결함 후보 0, 권한이 0.11.0과 같고 서명 인증서가 같음, + 메뉴 28/28, F18 회귀 18/18. 안드로이드 단위 시험 203/203은 Gradle 결과를 읽은 것이다.
  - 배포(원장 실행·확인): Git 밖 `dist/maemae-moa-0.14.0-debug.apk`(3,258,132바이트, SHA-256 `2ee1b3b5…40c2`). [GitHub v0.14.0 Release](https://github.com/hg1315/maemaeMoa/releases/tag/v0.14.0)(태그 → `6f9c93b`, 직접 지정)에 APK와 `SHA256.txt`를 올렸다. 공개 주소에서 받은 두 파일이 기대값과 같았다.
  - `dist\latest.json` = 0.14.0 / code 5, `published_at` = Release 게시 시각. 8780(0.14.0, `MOA_APK_DIR`=`dist`)의 F18 조회가 0.14.0을 알린다. 그래서 0.11.0 앱에는 새 앱 띠가 보일 것이다(실기기 미확인).
  - 0.11.0과 서명이 같고 versionCode가 커서 덮어 설치할 조건을 갖췄다. 실제 폰 설치와 F20 실기기 항목(휴지통·쓰기 허가 확인 창, '선택한 사진만' 권한, 공유 시트, `Documents/maemaemoa` 숨김, 웹 메뉴에서 분류 화면 열기)은 **확인 못 함**.
- **이전 갤럭시 앱 0.11.0**: versionCode 4(2026-11-30 배포, 소스 `9a0ad3a`).
  - 바뀐 것: WebView 사용자 에이전트에 기존 `MaemaeMoaAndroid/1` 뒤로 앱 버전 토큰 `MaemaeMoaApp/<versionName>`을 더했다(계약 F18 업데이트 알림 준비). 권한·앱 동작·기본 주소 주입 방식은 0.9.0과 같다.
  - APK 독립 점검(**확인됨**, 검증 담당 `ae0b9d6`, `docs/reviews/apk-0.11.0-and-0111.md` 1절): `com.maemaemoa.app` / 0.11.0 / code 4, 권한·매니페스트가 0.9.0과 같고 서명 인증서가 0.9.0과 같음, 기본 서버 주소 일치(참/거짓만), 시험 자료 없음, 사용자 에이전트 토큰 둘과 웹 판별식 확인. Gradle 시험·lint는 백엔드 보고값이다.
  - 배포(원장 실행·확인): Git 밖 `dist/maemae-moa-0.11.0-debug.apk`(3,123,139바이트, SHA-256 `a656371f…8d433a`). [GitHub v0.11.0 Release](https://github.com/hg1315/maemaeMoa/releases/tag/v0.11.0)에 APK와 `SHA256.txt`를 올렸고, 공개 주소에서 받은 두 파일이 기대값과 같았다. 태그는 main `877ff05`를 가리킨다(지시는 `4768140`, 차이는 작업 지시 문서 한 파일뿐, `docs/verification.md` 참고).
  - F18: 같은 `dist/`에 `latest.json`(계약 F18 형식, 0.11.0 / code 4)을 임시 파일 → 교체로 썼다. 8780은 0.12.0부터 `MOA_APK_DIR`=이 `dist`로 이 파일을 읽는다.
  - **APK 릴리스 운영 절차(0.12.0부터):** 새 APK를 낼 때마다 다음을 한 번에 갱신한다.
    1. Git 밖 `dist/`에 새 이름으로 APK 복사(임시 이름 → 이동, SHA-256 확인).
    2. GitHub Release에 APK와 `SHA256.txt`를 올리고, 공개 주소로 다시 받아 확인한다.
    3. `dist\latest.json`을 계약 F18 형식으로 임시 파일 → 교체로 쓴다. `published_at`은 Release 게시 시각(UTC)이다. 서버는 요청 때 읽으므로 재시작하지 않는다.
    4. `README.md`의 "갤럭시 앱 받기" 링크(최신 APK 내려받기·배포 페이지)를 새 판으로 바꾼다.
    - 받는 중인 APK 파일은 Windows에서 덮어쓰거나 지울 수 없다. 그래서 판마다 새 이름을 쓰고, 옛 APK는 지우지 않는다.
    - `latest.json` 교체가 서버의 읽기와 겹쳐 실패하면 다시 실행한다.
    - Release 태그 대상은 검증한 커밋을 전체 SHA로 직접 준다. 그 순간의 `origin/main`을 넘기지 않는다(0.11.0 때 원격 main이 먼저 움직여 태그가 다음 커밋에 걸렸다). 원장 helper는 0.14.0부터 대상이 고정 커밋인지와 원격 main이 그것을 포함하는지를 본다.
  - 0.9.0과 서명이 같고 versionCode가 커서 덮어 설치할 조건을 갖췄다. 실제 폰 설치는 **확인 못 함**.
- **이전 갤럭시 앱 0.9.0**: versionCode 3(2026-11-30 배포). 앱 동작은 0.8.0과 같고 버전만 올렸다(`064afd5`). 저장된 서버 주소 또는 로컬 빌드 기본 주소를 미리 넣고, 단일 제목줄·전면 진입 사진 권한 확인·별도 올릴 앱 선택 화면을 제공한다.
  - 시험: Gradle 단위 시험 171개 통과(실패·오류·건너뜀 0), lint 오류 0(**담당 보고**, `730d998`). 1회차의 진단 시험 1건 실패는 시험이 앱 버전을 글자로 고정한 탓이었고 시험만 고쳤다.
  - APK 독립 점검(**확인됨**, 검증 담당 `a2bac6a`, `docs/reviews/apk-0.9.0.md`): `com.maemaemoa.app` / 0.9.0 / code 3, 권한과 서명 인증서가 0.8.0과 같음, 기본 서버 주소가 승인 설정과 같음, 시험 자료·계정·DB 없음.
  - 배포(원장 실행·확인): Git 밖 `dist/maemae-moa-0.9.0-debug.apk`(SHA-256 `f710e523…45336ff`). [GitHub v0.9.0 Release](https://github.com/hg1315/maemaeMoa/releases/tag/v0.9.0)(태그 → main `f57211f`)에 APK와 `SHA256.txt`를 올렸고, 공개 주소에서 받은 두 파일이 기대값과 같았다. 상세는 `docs/verification.md` "Android 0.9.0 APK 배포".
  - 0.8.0과 서명이 같고 versionCode가 커서 덮어 설치할 조건을 갖췄다. 실제 폰 설치는 **확인 못 함**.
  - 이전 기록: 0.8.0 / versionCode 2는 Git 밖 `dist/maemae-moa-0.8.0-debug.apk`이고, 0.7.0과 서명이 같다. native 171개 통과, APK 빌드·lint 통과였다.
- **화면 검증**: F10 독립 시나리오 15개와 기존 사진 종목 편집 회귀 12개를 통과했다. 기간 날짜 전체 표시와 거래·캡처 카드 통일을 PNG로 확인했다. 상세 경계·실기기 미확인은 `docs/review.md` 19절을 본다.
- **자료와 기기**: 시험 자료는 임시 서버에만 넣었다. 백업 후 출처가 확인된 데모 시험 거래 24건을 정리했으며 사용자 자료인지 불분명한 캡처 2장은 보존했다. 이번 변경의 갤럭시 시스템 권한 창·삼성 이미지 저장소·절전 동작은 총괄이 직접 확인하지 않았다. 사용자 서버 8765와 NAS 설정은 변경하지 않았다.

## 2. 팀과 일하는 방식

- **총괄 운영**: 총괄 `codex-lead`는 `매매모아 Team Graph` 탭에서 Dave님과 사양·컨셉·우선순위를 정하고 담당 배정·의존성·실행 순서·변경 검토·통합·인수인계를 관리한다. 앱 구현과 테스트 작성은 담당에게 맡기며 구현자 보고·독립 검증·실제 반영 완료를 구분한다.
- **팀 운영(2026-11-29 Dave님 최신 지시)**: Codex가 맡았던 일도 대응 Claude 담당이 이어받아 모두 수행한다.
  - Codex 4명의 산출물과 이전 브랜치는 보존하고, 수행 배정은 Claude 4명에게 둔다.
  - 구현자의 자기 검토와 독립 검증을 구분한다. 독립 검증은 Claude 검증, 사양·집계·Graph 교차 검토는 Claude 원장이 맡고, 각자 작업별 분리 문서에 기록한다.
  - 인계 전에는 작업별로 구현 팀과 반대 팀의 교차 검증을 나눴다(F12/F13은 Claude 구현·Codex 교차 검증, `docs/tasks/F12-F13-team.md`).
- **현재 배정**(브랜치는 2026-11-29 각 작업 폴더의 현재 값. 작업이 바뀌면 총괄이 정한다):

  | 담당 | 현재 브랜치 | 소유·인계 범위 |
  |---|---|---|
  | Claude 프런트 | `work/claude-f12-mobile` | `web/`. 화면·상호작용·Graph 구현 산출물 인계, F12 UI 보완, 독립 fixture 임시 환경 준비(`tools/prepare_f12_fixture.py`), 서비스 워커 통합 갱신 |
  | Claude 백엔드 | `work/claude-f14-periods` | 원장 제외 `app/`, `android/`. 서버·인증·기기·Android, F13 마이그레이션·로컬 관리자 도구의 실제 반영 준비, F14 종목 기간 마무리(위임된 `web/view-map.js` 포함) |
  | Claude 검증 | `work/claude-f13-review` | `tests/`와 작업별 검토 문서. 계약 기반 독립 테스트, F12 UI 드라이버·기대값 인수, 실제 브라우저·경계·회귀 검증, 통합 결과 기록 |
  | Claude 원장 | `work/claude-f12-ledger` | `app/ledger*.py`, `docs/design/`, 이 문서. 집계·달력 API·디자인·사양 검토, 인수인계·검증/배포 문서, Graph 교차 검토(`docs/reviews/team-graph.md`), F14 기간 의미 교차 검토 |

  - 인계 전 F12/F13 배정(기록):
    - Claude 프런트 `work/claude-f12-mobile`: F12 구현
    - Claude 백엔드 `work/claude-f13-server`: F13 구현
    - Claude 검증 `work/claude-f13-review`: F13 독립 테스트
    - Codex 검증 `work/codex-review`: F12 UI 드라이버·fixture
    - Claude 원장 `work/claude-f12-ledger`: F12 API 검토

- **대기·소유 구분**:
  - Codex 4명은 새 작업을 하지 않으며, 복귀를 기다리지 않는다. Codex 산출물·브랜치·작업 폴더는 그대로 보존한다.
  - 이 인수인계 문서와 검증·배포 문서의 갱신은 Codex 원장에서 Claude 원장으로 넘어왔다. VERSION 등 추가 소유 변경은 총괄이 따로 위임한다.
  - 역할 정의는 `.claude/agents/`, 최신 운영 기준은 `AGENTS.md`와 Git 밖 `.team/codex-team.md`다. 작업별 소유는 지시서가 기준이다.
  - NAS는 설계까지만 유지한다.
- **worktree·이력 보존**: 기존 팀의 worktree·브랜치·미병합 작업·누적 이력과 시간을 보존한다. 이번 Claude 작업은 깨끗한 기존 worktree에서 새 작업 브랜치로 진행하고 이전 F8 커밋을 섞지 않는다. 각 담당은 자기 브랜치에만 커밋하며 main 병합·푸시는 총괄이 맡는다.
- **순서와 검증 기록**: 계약·완료 조건·소유·브랜치·검증 담당·실행 순서를 먼저 정한다. 담당 구현과 독립 테스트 준비 → 교차 검토·배정된 검증 → 총괄 검토·병합·통합 검증 → 백업 후 승인된 반영 순서로 진행한다. F12/F13/F14와 Graph는 작업별 분리 검토 문서(`docs/reviews/`)를 사용하며 `docs/review.md`를 여러 담당이 함께 수정하지 않는다. Graph·UI 결과와 Python 결과를 섞어 적지 않는다.
- **지시서에 없는 작업**: 짧은 작업(A2·A3·B10·AND 수정 등)은 지시서 없이 메시지로 지시했다. 그 내용은 커밋 메시지와 `docs/review.md`에 남아 있다.
- **총괄 도구**:
  - `.team/last.mjs`: 담당의 마지막 보고 읽기. `.team/`은 Git 밖이고 그 밖에 `wait.mjs`·`graph_history.json`·`graph_worktime.json`이 있다.
  - `.team/progress.json`: Team Graph 표시용 진행 기록.
  - `tools/team_graph.ps1`: Herdr 패널의 Team Graph. 두 팀 8명과 총괄을 함께 보인다.
    - 글자는 `tools/team_graph.labels.json`, 설명은 `tools/team_graph.md`다.
    - 배정은 총괄이 관리하는 Git 밖 `.team/team_graph.config.json`(버전 1, 예제 `tools/team_graph.config.example.json`)에서 읽는다.
    - 상태 백업은 Git 밖 `.team/backups/`에 있다.
  - `tools/render_page.mjs`: HTML·SVG를 헤드리스 Edge로 PNG로 그린다(디자인 확인용).
  - `tools/issues.py`: 앱이 받은 버그 제보·요청을 DB에서 읽어 Git으로 옮긴다(계약 "이슈" 절).
  - `tools/perf_seed.py`: 대량 합성 데이터로 조회 성능을 잰다.
  - 이 밖에 `tools/apply_logo.mjs`(로고 SVG로 웹·파비콘·갤럭시 아이콘을 만든다), `tools/check_ui.mjs`, `tools/import_folder.py`가 있다.
- **사용자 성향**(총괄이 알려 준 것):
  - 질문에는 빨리, 짧게 답한다.
  - 총괄은 직접 구현하지 말고 담당에게 나눠 준다.
  - 사용자에게 알리는 경로는 늘 절대 경로로 쓴다. 문서 안에서는 저장소 기준 상대 경로를 쓴다.
  - 비밀번호를 대화에 적지 않는다.
  - 결과는 데모로 바로 보여 준다.

## 3. 지금 되는 기능과 근거

| 기능 | 판정 | 근거 |
|---|---|---|
| 계정 만들기·로그인·로그아웃·비밀번호 변경, 14일 세션 | 확인됨 | 계약 테스트, `docs/security.md` "인증·세션" |
| 첫 계정 설정 코드, 로그인 시도 제한(IP별·IPv6 /64·서버 전체), 허용 Host | 확인됨 | `docs/security.md` P2·P5·P6, `docs/review.md` 12절(실제 서버에서 다시 재현) |
| 쓰기 요청 Origin 검사, 보안 헤더, 파일 이름·압축 폭탄·본문 한도 | 확인됨 | `docs/security.md` 항목별 결과, D1~D5 모두 고침 |
| 캡처 여러 장 올리기, 원본 바이트 보존, 썸네일, 중복 안내 | 확인됨 | `docs/review.md` 1.1(실제 캡처 15장, SHA-256 대조) |
| 날짜별·종목별 조회, 검색(종목·태그·본문·기간·유형·매수/매도·상태) | 확인됨 | `docs/review.md` 1.1·1.4 |
| 자동 인식: 날짜·종목·자료 유형·매수/매도·본문 | 확인됨 | `docs/verification.md` 2026-11-28: 15장 모두 인식, 날짜 8장·종목 11장·유형 14장 자동 반영 |
| 자동 인식: 체결 행에서 거래 만들기(미래에셋 종목별 체결) | 확인됨 | 같은 곳: 거래 25건이 정답표와 모든 칸 일치, 빠진 것·남는 것 0 |
| 같은 체결 화면의 다른 형식 두 가지, 갤럭시 전체 화면(상태 표시줄·조회기간 줄 포함) | 담당 보고 | `docs/security.md` "다른 체결 화면 형식"(합성, 틀린 값 0), B10 커밋 `e04d261`(합성 24장, 172행 중 168행, 틀린 값 0). 조회기간 줄 회귀는 계약 테스트로 확인됨(`docs/review.md` 15.3) |
| 거래 직접 입력·수정·삭제, 거래 내역 필터, 태그·메모 | 확인됨 | 계약 테스트(`tests/test_ledger.py` 등), `docs/roadmap.md` 5절 |
| 대시보드, 월 달력, 통계(승률·손익비·누적·낙폭·요일별), 보유 추정 | 확인됨 | `docs/verification.md` 2026-11-28: 합계·청산·승패 수가 정답표와 일치, 390px 화면 점검 |
| CSV 내보내기·가져오기, 전체 백업 zip | 확인됨 / 담당 보고 | 계약 테스트. 백업 복원·손 계산 대조는 Ledger 보고 |
| 홈 화면 설치(PWA)·밝게/어둡게 | 담당 보고 | Frontend 보고. 서비스 워커는 HTTPS·localhost에서만 돈다(`docs/verification.md`) |
| 캡처 보관함·모음·일괄 분류 | 확인됨 | `docs/review.md` 9절(모음 API 테스트, 개편 전후 기능 점검표, 화면 점검) |
| 버그 제보·요청(이슈), 버전 표시 | 확인됨 | `docs/review.md` 9.6 |
| 종목 지도(트리맵), 응답 압축 | 확인됨 | 계약 테스트(`tests/test_instrument_map.py`, `tests/test_compression.py`) |
| 같은 거래를 두 번 세지 않기(근거 덧붙이기, 장중→마감, 합치기·둘 다 두기) | 확인됨(지어낸 숫자) / 확인 못 함(실제 캡처) | `docs/review.md` 14절(`tests/test_same_trade.py` 22개). 실제 캡처로는 확인하지 않았다 |
| 기기 토큰 API와 올린 곳 기록(`origin`) | 확인됨 | `tests/test_devices.py`(토큰 허용 목록 밖 401, 자기 사진만) |
| 갤럭시 앱: 연결, WebView, 스크린샷 감지·고른 앱만 올리기, 재시도, 알림, 재부팅 뒤 다시 걸기, 진단 구획 | 담당 보고 + 코드 점검 | Backend의 JVM·Robolectric 146개(`android/README.md` "기기 없이 확인한 것"), `docs/review.md` 13절·15.4(코드 점검, `tests/check_android.py`) |
| 갤럭시 앱을 실제 폰에서 쓰기 | **확인 못 함** | 한 번도 기기에 설치해 보지 않았다(`android/README.md` "실제 기기에서 아직 확인하지 못한 것") |
| UX 다듬기 F8-1·2·3(올리기→인식→확인 흐름, 공유로 올리기, 누르는 느낌·화면 전환·시트), 로그인·처음 설정 화면 다시 디자인, 최종 로고(v4-04) | 담당 보고 | 병합됨(`e0ed507`, `23ee002`, `79411ec`, `5874561`). 검증 담당은 F8-1의 같은 거래 화면을 보지 않았다(`docs/review.md` 14.5). 갤럭시 APK 안의 아이콘이 새 로고인 것은 Backend가 꺼내 봤다 |
| 실제 휴대폰 브라우저(iOS Safari·안드로이드 Chrome), 실제 NAS, Docker 배포 | **확인 못 함** | `docs/verification.md` "아직 확인하지 못한 것", `docs/nas-deploy.md`(`deploy/`는 실행해 보지 않은 초안) |

## 4. 진행 중인 작업과 남은 일

**0.9.0 배포를 마쳤다(2026-11-30, 8780).** F12·F13·F14와 추가 관리자 1명이 반영됐고, 반영 뒤 보존·로그인을 확인했다(1절 0.9.0 항목).
- 기록된 것: F12 구현과 최종 후보 UI 재검증(14+7), F13 구현·독립 테스트 29개, 통합 Python 583개 통과(`5b80dcf`, `app/`이 `ee8ea46`과 같음), F14 구현, Team Graph 반영과 E3 확인, 0.9.0 실반영과 보존·로그인 확인.
- 남은 미확인: `07b578f`이 적은 것(회귀 스크립트를 수정 전 후보에서 돌려 보지 않음, F14·쓰기·경계·모션은 `b40c194` 기록). 달력 스와이프 요청은 검토만 했다.
- 2026-11-29 인계 시점의 기록: F12 화면 검증과 F14가 남아 있었다. 아래 순서 1~5는 그 뒤 위 기록대로 모두 진행됐다.

다음 순서(인계 지시서 그대로):

1. **Claude 백엔드:** F14의 `web/view-map.js` 변경을 커밋한다. 원장(기간 의미)과 검증(실제 요청 범위)이 확인한다.
2. **Claude 프런트:** 독립 fixture JSON을 그대로 써서 임시 환경을 준비하는 `tools/prepare_f12_fixture.py`를 마무리한다. 실행 전에 경로 안전성과 합성 입력을 확인하고, 실제 사용자 데이터 폴더에는 쓰지 않는다.
3. **Claude 검증:** 총괄이 UI 슬롯을 배정하면 통합 후보에서 F12 독립 드라이버와 F14 화면을 확인한다. 공통 검토 문서를 함께 고치지 않고 작업별 분리 보고서에 적는다.
4. **Claude 원장:** Graph E3, 팀 인계, 배포·검증 기록을 정리한다. 기존 집계 API의 응답·정렬·totals 의미는 유지하고, API 변경이 필요하면 총괄에게 보고한다. 사양안 갱신은 원장 소유다.
5. **총괄:** 화면·통합 검증 뒤 실반영을 배정한다. 순서는 백업 → 지정 서버 중지 → 마이그레이션·로컬 계정 생성 → 재시작 → 보존·로그인 확인이다. 요청 계정·비밀번호는 문서·예제·로그에 남기지 않고 보호된 경로로만 전달한다.

- **실행·반영 대기**: 초기에는 문법·정적 확인과 독립 테스트 준비만 한다. 전체 Python·헤드리스 브라우저·Gradle은 총괄의 슬롯 배정 전까지 실행하지 않는다. 8765·NAS·8780은 별도 배정 없이 변경하지 않는다. 마이그레이션·계정 생성·서버 반영 전 백업과 기존 계정·세션·기기·자료 보존 확인이 필요하다. 0.9.0은 2026-11-30 8780에 반영을 마쳤다. Android APK 0.9.0은 같은 날 GitHub v0.9.0 Release로 배포했다.

F10/F11의 기존 검증·배포 결과와 누적 이력은 보존한다. 아래 표와 잔여 목록은 이전 작업 인수인계 기록이다. `docs/roadmap.md` 5절(동등 수준 14개)은 모두 병합·검증됐으며 6절 표의 "상태" 칸은 그 뒤 갱신되지 않았다.

| # | 내용 | 지금 |
|---|---|---|
| 15~17 | 모음 API, 디자인 개편, 모음 테스트·화면 점검 | 병합(B6·F6·R6) |
| 18·19 | 글꼴(런드리고딕), 로고·앱 아이콘 | 병합. 최종 로고 v4-04를 웹·파비콘·갤럭시 아이콘에 적용(`5874561`) |
| 20 | 이슈 시스템 | 병합(B7·F7) |
| 21 | UX·인터랙션 F8 | 1·2·3번 병합. **4번(손가락 동작)·5번(마무리)은 병합 기록에 없다** |
| 22 | 대량 데이터 성능·압축·NAS 초안 갱신 | 병합(L4·L5) |
| 23 | 보안 점검 | B8 점검(`docs/security.md`), 검증 담당 이어받기·L6 수정 확인(`docs/review.md` 10·12절) |
| 24 | 자동 인식을 화면 중심으로 | 병합(F7a·B8의 한 번에 인식) |
| 25·26 | 종목 지도, 공유로 올리기 | 병합(M1·L6, F8-1) |
| 27·28 | 기기 토큰, 갤럭시 앱 | 병합(B9, A1·A2·A3, AND-1~4 수정) |
| 29 | 같은 거래를 두 번 세지 않기 | 병합(L7, 총괄 결정 `81485a2`에 따른 후속 `604cbdd`) |
| 30 | 보안 수정(L6) | 완료 |

남은 일(사실로 남아 있는 것만 적었다):

- **실제 기기 시험**: 사용자가 갤럭시에 APK를 설치해 처음 시험한다. 데모 서버는 LAN에 열려 있다.
  - 순서는 `android/README.md` "처음 설치하기", 안 될 때는 "안 될 때"와 설정 화면의 "진단"을 본다.
  - 폰에서 올라온 캡처의 인식 결과는 아직 0장이다.
  - 0.9.0 APK(GitHub v0.9.0)의 실제 폰 설치와 0.8.0 위 덮어 설치도 아직 확인하지 않았다.
  - 0.11.0 APK(GitHub v0.11.0)의 실제 폰 설치, 0.9.0 위 덮어 설치, 실제 WebView 사용자 에이전트도 아직 확인하지 않았다.
  - 0.14.0 APK(GitHub v0.14.0)의 0.11.0 위 덮어 설치와 F20 실기기 항목도 아직 확인하지 않았다(`docs/reviews/0.14.0.md` 4절).
- **Backend**: 갤럭시 앱 AND-5·AND-6(낮음, 아래 5절)을 고친다.
- **총괄**:
  - 계약 문구 C-12를 고친다(`docs/review.md` 15.6).
  - B10의 날짜 질문(아래 5절)을 결정한다.
  - F8 4·5번을 진행할지 정한다.
  - `docs/roadmap.md` 6절 상태 칸을 갱신한다.
- **NAS**: 실제 배포는 하지 않기로 했다(설계까지만). `deploy/`는 Docker로 빌드·실행해 본 적이 없다.
- **그 밖의 확인**: 다른 증권사·다른 화면의 실제 캡처, 손실 거래가 있는 실제 캡처는 아직 확인하지 않았다(`docs/verification.md`).

## 5. 알려진 결함과 한계

| 무엇 | 심각도 | 상태·근거 |
|---|---|---|
| AND-5: 사진 권한을 거두면 올리기가 계속 실패하는데, 12번 뒤 알림이 "서버가 켜져 있는지 확인"이라고 해서 원인을 잘못 알린다 | 낮음 | 열림(Backend), `docs/review.md` 15.4 |
| AND-6: 자동 올리기를 끄거나 앱 고르기를 풀어도 이미 대기열에 든 사진은 올라간다 | 낮음 | 열림(Backend), `docs/review.md` 15.4 |
| C-12: 계약에서 `matched_rows` 정의 줄이 지워졌다(구현·화면·테스트는 그대로 씀) | 낮음 | 열림(총괄), `docs/review.md` 15.6 |
| 갤럭시 전체 화면 캡처의 조회기간 양 끝·"… 기준" 시각의 날짜가 사진의 `dates`에 들어간다(계약 "연도가 드러난 날짜는 모두"). 달력에서 거래가 없는 날에도 나온다 | 중간(사용성) | 총괄 결정 대기(B10 보고). 계약대로의 동작이다 |
| 거래 행 인식은 쉼표 자리·`단가×수량≈금액`·수익률 검산이 맞을 때만 만든다. 720px 너비의 작은 캡처는 쉼표가 빠져 행을 못 만들기도 하고, 매도 손익이 비기도 한다(틀린 값이 아니라 빈 값) | 한계 | B10 합성 결과, `app/trade_rows.py` 머리말 |
| 실제 캡처 15장 중 7장은 날짜가 연도 없는 메모거나 다음 장에만 보여 날짜 없음으로 남았다(자동 인식 뒤에는 8장이 날짜 반영) | 한계 | `docs/review.md` 1.6 D-3, `docs/verification.md` |
| 같은 PC에서 포트만 다른 두 서버(8765·8780 등)를 같은 브라우저로 열면 서로 로그아웃시킨다(쿠키 이름이 같다) | 참고 | `docs/review.md` 1.6 D-6. 데모는 다른 브라우저 프로필로 연다 |
| 화면 낮은 항목 U-1~U-4(기간 표기, 제목 크기, 모서리, 로그아웃 위치) | 낮음 | `docs/review.md` 9.9, 화면 담당 판단 |
| PWA는 HTTPS·localhost에서만 설치·오프라인이 된다(LAN의 `http://192.168.x.x`로는 안 된다) | 한계 | `docs/verification.md` |
| 로그인 시도 제한·업로드 잠금이 프로세스 메모리에 있어 uvicorn 워커 1개가 전제다 | 한계 | `docs/verification.md` "구현 담당이 보고한 한계" |
| 갤럭시 APK는 디버그 빌드·디버그 서명이다. 매일 쓰기 전에는 자체 키로 서명한 릴리스 빌드를 권한다 | 참고 | `docs/review.md` 13.2 관찰 |
| 같은 PC에 헤더를 붙이지 않는 TCP 터널을 두고 밖에 열면, 밖의 요청도 같은 PC로 보여 첫 계정 설정 코드가 필요 없어진다 | 한계 | `docs/security.md` P2 5. 그런 구성에서는 열기 전에 계정을 먼저 만든다 |
| 스프레드시트(LibreOffice·구글 시트·한셀)의 CSV 수식 동작, Tesseract·leptonica 실행 파일의 취약점, 리눅스에서의 측정 | 확인 못 함 | `docs/security.md` "확인 못 함" |

## 6. 결정 기록 (왜 그렇게 정했나)

1. **자동 인식은 로컬 OCR만**(사용자 결정 2026-11-18).
   - 캡처에는 계좌·금액이 있어 외부 서비스로 보내지 않는다. 이 PC·NAS 안의 Tesseract(한국어+영어)만 쓰고, 외부 AI 연동은 하지 않는다.
   - 숫자(수량·금액·손익)는 체결 내역 화면에서 거래를 만들 때만 읽는다(계약 "자동 인식").
2. **틀린 숫자보다 빈 값**.
   - 틀린 숫자가 조용히 대시보드에 들어가는 것이 가장 나쁘다. 검산이 하나라도 어긋나면 그 행은 만들지 않고 "읽지 못한 행"으로 센다.
   - 연도 없는 날짜는 후보로만 남긴다(`app/trade_rows.py`, 계약 "제안 규칙").
3. **시세 없음**.
   - 외부로 종목 정보를 내보내지 않는다. 그래서 현재가·평가손익이 없다.
   - 종목 지도의 색도 오늘 등락이 아니라 내 실현손익이다(계약 "통계·보유·내보내기", "종목 지도", `docs/roadmap.md` 6절 "하지 않는 것").
4. **계산값은 표시만**(사용자 결정 2026-11-26으로 승률·보유를 제공하게 되면서 정한 원칙).
   - 저장하는 값은 캡처나 사용자가 적은 값뿐이다. 계산값은 응답에서만 만들어 화면에 "기록된 거래로 계산"이라고 밝힌다.
   - 필요한 값이 없으면 추측하지 않고 `null`과 사유를 준다(계약 "통계·보유·내보내기" 머리).
5. **같은 거래를 두 번 세지 않기**.
   - 갤럭시 앱이 같은 체결 화면을 찍을 때마다 올리면 합계가 캡처 수만큼 부풀기 때문이다.
   - 종목·날짜·매수/매도·수량·단가·금액이 모두 같으면 같은 거래로 보고 근거만 덧붙인다.
   - 장중→마감 캡처는 손대지 않은 자동 거래일 때만 나중 값으로 바꾼다. 사용자가 고쳤거나 확인한 거래는 바꾸지 않고 `conflict_with`로 알린다.
   - 총괄 결정(`81485a2`): 시각이 같으면 기존 값 유지, 없는 `into`는 404, `updated_trades`는 계약에 넣음, 근거 순서는 다시 인식해도 유지(계약 "같은 거래를 두 번 세지 않기", `docs/review.md` 14절).
6. **첫 계정 설정 코드**.
   - 계정이 없는 서버가 밖에 열리면 먼저 닿은 사람이 주인이 된다(B8 제안 P2).
   - 같은 PC에서는 코드 없이 만들고, 다른 곳에서는 서버 로그에만 찍히는 8자리 코드가 있어야 한다(계약 "HTTP 공통", `docs/security.md` P2).
7. **자동 인식을 화면의 중심에**.
   - 사용자의 말(2026-11-28, `docs/tasks/F7a-frontend.md`): "애초에 자동인식이 메인 기능인데 버튼이 한참 아래잖아. UX 고려 좀 해."
   - 그래서 자동 인식과 그 결과는 어느 화면에서든 스크롤 없이 닿아야 한다.
8. **갤럭시 앱은 비밀번호를 저장하지 않고 기기 토큰을 쓴다**.
   - 토큰은 허용 목록의 경로만 부르고, 자기가 올린 사진만 본다.
   - 처음에는 아무 앱도 고르지 않아 아무것도 올리지 않는다. 스크린샷 폴더 밖의 사진은 어떤 설정에서도 올리지 않는다(계약 "기기 연결").

## 7. 데모

- **위치**: `.demo/`는 Git 밖이다(메인 저장소에만 있다).
- **포트**: 데모 서버는 **8780**(데이터 `.demo/data-auto`)이고, 실제 사용 서버는 **8765**다. 둘 다 총괄·사용자의 것이라 담당은 건드리지 않는다.
- **8780 실행 폴더(F16부터):** `D:\project\maemae-moa-release-8780`(영구 runtime worktree). 지금은 `6f9c93b` 분리 체크아웃(0.14.0)이다(0.13.0은 `dfd5c86`, 0.12.1은 `37732cc`, 0.12.0은 `2277ae7`, 0.11.1은 `4768140`, F17 0.11.0은 `f746984`).
  - 데이터: 메인 폴더의 `.demo/data-auto`(설정의 절대 경로).
  - **python(F17부터):** `D:\project\maemae-moa-venvs\f17-runtime\Scripts\python.exe`. 기동 스크립트의 절대 경로가 정한다. runtime의 `.venv` junction(메인 `.venv`)은 8780 python과 무관하다.
  - 설정 `.team/f17-demo-settings.json`(F16 설정에서 GCM 키를 빼고 앱 두 키를 더함, 0.12.0부터 `MOA_APK_DIR`=메인 폴더 `dist`), 핀 `.team/f17-deploy-pin.json`(uvicorn 인수), 실행 기록 `.team/f17-demo-runtime.json`, 런처 시작 전 확인 `.team/f17-launch-check.json`, 로그 `.team/f17-server.stdout.log`·`.stderr.log`.
  - **다시 띄우기:** `powershell -NoProfile -ExecutionPolicy Bypass -File D:\project\maemae-moa-claude\.team\start_8780_f17.ps1`.
    - 스크립트는 8780이 비어 있는지, f17-runtime python이 있는지, runtime이 `6f9c93b`·깨끗한지·VERSION 0.14.0인지 먼저 본다. 그다음 WMI로 런처 `.team/run_8780_f17.py`를 띄운다. 런처는 판과 무관하다.
    - 런처는 상속된 `MOA_*`·추적 변수를 지우고 설정 값만 넣는다. 시작 전 확인(앱 두 키뿐, `sys.prefix`, cryptography 판, F17 로컬 검사)을 `.team/f17-launch-check.json`에 참/거짓으로 남기고, 하나라도 거짓이면 띄우지 않는다.
    - 멈출 때는 8780 listener의 부모(f17-runtime venv 런처)에만 `taskkill /T /F`를 건다. 그 전에 8765가 그 트리 밖인지 본다.
  - **0.13.0으로 되돌리기:** 8780 중지 → `git -C D:\project\maemae-moa-release-8780 checkout --detach dfd5c86` → `powershell -NoProfile -ExecutionPolicy Bypass -File D:\project\maemae-moa-claude\.team\start_8780_f17_dfd5c86.ps1`. 설정은 같다(`MOA_APK_DIR` 포함). 데이터는 복원하지 않는다. 되돌려도 `dist\latest.json`은 0.14.0을 알린다.
  - **0.12.1로 되돌리기:** 8780 중지 → `git -C D:\project\maemae-moa-release-8780 checkout --detach 37732cc` → `powershell -NoProfile -ExecutionPolicy Bypass -File D:\project\maemae-moa-claude\.team\start_8780_f17_37732cc.ps1`. 설정은 같다(`MOA_APK_DIR` 포함). 데이터는 복원하지 않는다.
  - **0.12.0으로 되돌리기:** 8780 중지 → `git -C D:\project\maemae-moa-release-8780 checkout --detach 2277ae7` → `powershell -NoProfile -ExecutionPolicy Bypass -File D:\project\maemae-moa-claude\.team\start_8780_f17_2277ae7.ps1`. 설정은 같다(`MOA_APK_DIR` 포함). 데이터는 복원하지 않는다.
  - **0.11.1로 되돌리기:** 8780 중지 → `git -C D:\project\maemae-moa-release-8780 checkout --detach 4768140` → `.team\f17-demo-settings_4768140.json`을 `.team\f17-demo-settings.json`으로 복사(`MOA_APK_DIR` 없는 설정) → `powershell -NoProfile -ExecutionPolicy Bypass -File D:\project\maemae-moa-claude\.team\start_8780_f17_4768140.ps1`. 같은 런처·f17-runtime을 쓰고, 데이터는 복원하지 않는다.
  - **0.11.0(F17)으로 되돌리기:** 위와 같이 설정을 되돌린 뒤 `git -C D:\project\maemae-moa-release-8780 checkout --detach f746984` → `powershell -NoProfile -ExecutionPolicy Bypass -File D:\project\maemae-moa-claude\.team\start_8780_f17_f746984.ps1`. 데이터는 복원하지 않는다.
  - **F16(0.10.0)으로 되돌리기:** 8780 중지 → `git -C D:\project\maemae-moa-release-8780 checkout --detach 0a6e93a` → `.team\start_8780_f16.ps1`. f16 설정·런처·스크립트는 고치지 않았고, 데이터는 복원하지 않는다(스키마가 같다). 그보다 앞(0.9)으로 되돌릴 때는 F16 백업(`.team/f16-backup-path.txt`)과 `.team/f11-demo-settings.json`을 쓴다.
  - **에이전트 셸에서 서버를 직접 띄우지 않는다.** Claude Code 셸에서 띄운 프로세스는 `CREATE_BREAKAWAY_FROM_JOB`을 줘도 그 셸의 Windows job 안에 남아, 나중에 job이 정리될 때 함께 꺼진다. 2026-11-30 반영 직후 8780이 종료 로그 없이 꺼졌고(약 11:44~11:52 KST 사이), 총괄이 위 스크립트로 다시 띄웠다. 스크립트는 WMI(`Win32_Process.Create`)로 띄워 부모가 `WmiPrvSE.exe`가 되므로 셸과 무관하다. 그 환경에서도 GCM 비대화형 조회·저장소 GET·`GET /user`가 모두 참인 것을 확인했다.
- **파일**:
  - `seed_auto.py`: 실제 캡처 15장을 빈 데모에 올려 자동 인식으로 채우고 정답표와 대조한다.
  - `seed_trades.py`, `open_demo.mjs`(데모를 브라우저로 열기), `shoot_views.mjs`(화면 스크린샷).
  - 이 밖에 `seed_demo.py`·`shoot_demo.mjs`·`shoot_dashboard.mjs`와 브라우저 프로필 폴더가 있다.
  - `login.txt`: 데모 계정. 내용을 대화·문서에 옮기지 않는다.
  - `trades_truth.json`: **실제 금액이 든 정답표. 절대 커밋하지 않는다.**

## 8. 실행 환경 (이 PC)

| 항목 | 값 |
|---|---|
| OS·메모리 | Windows 11, RAM 16GB, 여유는 보통 1~3GB. Gradle·전체 테스트·헤드리스 브라우저를 겹치면 백그라운드 작업이 꺼진다 |
| 서버 | Python 3.12.3(`.venv`, `requirements.lock.txt`), FastAPI·uvicorn·Pillow·pytesseract |
| 자동 인식 | Tesseract 5.4.0(Windows 기본 설치 위치), 인식 데이터 `.tools/tessdata`(kor·eng, Git 밖). NAS 설계는 fast 데이터·스레드 1 |
| 화면 점검 | Node 24.14.1, 헤드리스 Edge(`tools/check_ui.mjs`, `tools/render_page.mjs`) |
| 갤럭시 앱 | JDK `%USERPROFILE%\.jdks\jbr-21.0.11`, Android SDK `%LOCALAPPDATA%\Android\Sdk`(플랫폼 35, 빌드 도구 34·36), Gradle 8.9 래퍼, AGP 8.7.3, Kotlin 2.1.0, Robolectric 4.14.1(안드로이드 15 이미지는 `%USERPROFILE%\.m2`) |
| 포트 | 8765 사용자용(메인 폴더에서 0.9.0), 8780 데모(runtime worktree에서 0.14.0, F17부터 f17-runtime 가상환경). 담당의 시험 서버는 임시 데이터 폴더로 8771~8775 등 다른 포트(시험 서버는 `MOA_DATA_DIR`) |
| NAS(설계만) | Synology DS220+, RAM 2GB, DSM 7.1.1. 외부 접속은 Tailscale을 추천했다(`docs/nas-deploy.md`) |

## 9. 저장소 이름이 바뀔 때

곧 저장소 폴더 이름이 바뀐다. 이 문서와 `AGENTS.md`는 저장소 기준 상대 경로만 쓴다. 그러나 다음 파일에는 지금의 절대 경로가 들어 있어, 이름을 바꾼 뒤 함께 고쳐야 한다.
- `CLAUDE.md`: worktree 위치, 원래 저장소 경로.
- `README.md`: 원래 저장소 경로.
- `.claude/agents/*.md`: 각 담당의 작업 폴더.

worktree도 `git worktree move` 또는 다시 만들기가 필요하다. worktree의 `.venv`는 메인 저장소 가상환경으로 연결돼 있다.
