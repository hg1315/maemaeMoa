# AGENTS.md — 매매모아

코딩 에이전트(Codex 등)와 새로 온 사람이 이 저장소에서 바로 일할 수 있게 하는 첫 문서다. 자세한 인수인계는 [docs/handover.md](docs/handover.md), Claude Code 세션의 규칙은 [CLAUDE.md](CLAUDE.md)다(이 문서와 같은 규칙이다). 경로는 모두 저장소 루트 기준이다.

## 이 프로젝트

- 국내 주식 거래 캡처를 올리면 날짜·종목·거래를 자동으로 읽어, 거래 내용과 실현손익을 날짜별·종목별로 보여 주는 **개인용 모바일 웹앱**이다. 자료 공간은 하나이고, 같은 권한의 관리자 계정이 함께 관리한다. 처음 계정 하나로 시작하며, 0.9.0(F13)부터는 PC의 로컬 도구로만 관리자를 더한다. 공개 가입은 없다.
- 서버는 Python FastAPI + SQLite + Pillow, 화면은 빌드 없는 HTML/CSS/JS(`web/`)를 같은 출처에서 낸다. 사용자 문구는 모두 한국어다.
- 캡처 자동 인식은 이 PC·NAS 안의 Tesseract(한국어+영어)로만 한다. 자동 인식이 이 앱의 주 기능이라 화면도 그것을 중심에 둔다.
- 갤럭시용 안드로이드 앱(`android/`, Kotlin)은 서버에 연결해 고른 증권 앱의 스크린샷을 자동으로 올리고, 화면은 웹앱을 WebView로 띄운다.
- 목표 장비는 Synology NAS(RAM 2GB)다. 지금은 Windows PC에서 돌고, NAS 배포는 설계(`docs/nas-deploy.md`, `deploy/` 초안)까지만 했다.

## 반드시 지킬 것

1. **실제 캡처, 금액, 계좌번호, 이름, 비밀번호, 계정 정보를 저장소·문서·로그·커밋·대화·보고에 넣지 않는다.** 시험과 예시에는 지어낸 숫자를 쓰고, 화면에 가짜 금융 수치를 보이지 않는다. 실제 캡처 원본 폴더(저장소 밖)는 읽기만 한다.
2. **캡처를 외부 서비스로 보내지 않는다.** 외부 AI·외부 OCR·시세 API를 쓰지 않는다. 사용자 승인(2026-11-30)인 F16·F17에 한해, 사용자가 별도로 작성하고 미리 확인한 공개용 제목·기술 요약만 GitHub Issues에 등록할 수 있다. 제보 원문·처리 메모·첨부·연결 캡처·context·계정 정보는 자동 전송하지 않는다. 원문 Markdown 내보내기는 로컬에만 보관한다. 세부 기준은 `docs/api-contract.md` F16·F17이다.
3. **계약 `docs/api-contract.md`가 기준이다.** 구현이 계약과 다르면 구현을 고친다. 계약이 틀렸거나 모호하면 추측으로 바꾸지 말고 총괄에게 보고한다(계약은 총괄만 고친다).
4. **테스트는 계약만 보고 쓴다**(구현을 보고 기대값을 맞추지 않는다). 오류 응답은 `{"detail": "한국어 문장"}`, 상태 코드·정렬·정규화는 계약 글자 그대로다.
5. **사용자에게 보이는 문구와 커밋 제목은 한국어**로 쓴다(Team Graph에 그대로 보인다).
6. **NAS 설정과 실제 사용 서버(포트 8765)는 건드리지 않는다.** 데모 서버(8780)도 총괄의 것이다. 시험은 임시 데이터 폴더(`MOA_DATA_DIR`)로 다른 포트에 띄운 서버로만 하고 끝나면 끈다. 다른 프로젝트 폴더도 건드리지 않는다.
7. **자기 소유 파일만 고친다**(아래 표). 남의 파일이 바뀌어야 하면 총괄에게 요청한다.
8. 이 PC는 여유 메모리가 1~3GB다. **Gradle 빌드, 전체 테스트, 헤드리스 브라우저를 동시에 돌리지 않는다.** 겹치면 백그라운드 작업이 꺼진다.
9. **GitHub App 개인 키 폴더 `%LOCALAPPDATA%\MaemaeMoa\` 아래는 열지도, 나열하지도, 읽지도 않는다**(F17). 키·JWT·설치 토큰 값은 출력하지 않고, 운영 확인은 경로·존재·ACL 참/거짓만 본다. 시험에는 TEMP에 만든 가짜 키만 쓰고 PEM을 저장소에 넣지 않는다.

## 명령 (Windows PowerShell, 저장소 루트에서)

```powershell
.\setup.ps1                                   # 가상환경(.venv)과 의존성(requirements.lock.txt)
.\start.ps1                                   # 사용자용 서버 http://localhost:8765 (사용자가 켠다. 에이전트는 건드리지 말 것)
#   -Lan: 0.0.0.0에 열어 같은 Wi-Fi의 폰에서 연다. -Port <번호>: 포트를 바꾼다

# 시험용 서버: 임시 데이터 폴더, 다른 포트
$env:MOA_DATA_DIR = (New-Item -ItemType Directory "$env:TEMP\moa-$(Get-Random)").FullName
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8771

# 전체 계약 테스트(자동 인식을 끄면 Tesseract 없이도 같은 결과)
$env:MOA_OCR = 'off'; .\.venv\Scripts\python.exe -m unittest discover -s tests

# JS 문법 검사(web/의 모든 JS)
Get-ChildItem web -Recurse -Filter *.js | ForEach-Object { node --check $_.FullName }

# 갤럭시 앱(android/ 안에서). JDK 17 이상, Android SDK는 android/local.properties 또는 ANDROID_HOME
$env:JAVA_HOME = "$env:USERPROFILE\.jdks\jbr-21.0.11"
.\gradlew.bat :app:testDebugUnitTest          # JVM 단위 + Robolectric 시험
.\gradlew.bat :app:assembleDebug              # APK: android/app/build/outputs/apk/debug/app-debug.apk
.\gradlew.bat :app:lintDebug
# 앱 점검(저장소 루트에서): APK 권한·내보낸 구성 요소·소스 점검
.\.venv\Scripts\python.exe tests\check_android.py
```

자동 인식에는 Tesseract 5와 한국어 인식 데이터(`.tools/tessdata`, Git 밖)가 필요하다. 없으면 앱은 그대로 돌고 인식만 건너뛴다.

## 폴더 지도

| 위치 | 내용 |
|---|---|
| `app/` | 서버. `main.py`가 `app`과 `create_app(data_dir=None)`을 낸다. `ledger*.py`는 거래 원장·대시보드·통계. `app/data/`는 종목명 사전 |
| `web/` | 화면(빌드 없음). `web/fonts/`, `web/icons/` |
| `tests/` | 계약 테스트(`unittest`), 공용 도구 `moa_testkit.py`, 앱 점검 `check_android.py` |
| `android/` | 갤럭시 앱. 빌드·설치·확인한 것과 못 한 것은 `android/README.md` |
| `docs/` | 계약(`api-contract.md`), 설계(`product.md`, `architecture.md`), 로드맵(`roadmap.md`), 검증(`verification.md`, `review.md`, `security.md`), NAS(`nas-deploy.md`), 인수인계(`handover.md`), 작업 지시(`tasks/`), 디자인 시안(`design/`) |
| `deploy/` | NAS용 Docker 배포 초안(실행해 본 적 없음) |
| `tools/` | 총괄 도구: `team_graph.ps1`(Team Graph), `render_page.mjs`(HTML·SVG를 PNG로), `issues.py`(앱이 받은 제보 읽기), `perf_seed.py`(대량 데이터 성능), `apply_logo.mjs`(로고로 아이콘 만들기), `check_ui.mjs`(헤드리스 화면 점검), `import_folder.py`(로컬 캡처 가져오기) |
| `.claude/agents/` | 역할 정의(Claude Code 세션용이지만 역할·소유·원칙은 누구에게나 같다) |
| Git 밖 | `data/`(실제 데이터), `.venv/`, `.tools/`, `.team/`(총괄 진행 기록), `.demo/`(데모), `dist/`(APK), 안드로이드 빌드 산출물 |

## 역할과 소유 파일

| 역할 | 브랜치 | 소유 | 정의 |
|---|---|---|---|
| 총괄(Lead) | `main` | 계약, 루트 설정, `docs/`(아래 담당 문서 제외), `tools/`, 통합·병합·Git | `CLAUDE.md` |
| 프런트(Frontend) | `work/mobile` | `web/` | `.claude/agents/moa-frontend.md` |
| 백엔드(Backend) | `work/server` | `app/`(원장 파일 제외), `android/`(작업 A1부터) | `.claude/agents/moa-backend.md` |
| 검증(Reviewer) | `work/review` | `tests/`, `docs/review.md` | `.claude/agents/moa-reviewer.md` |
| 원장(Ledger) | `work/ledger` | `app/ledger.py`, `app/ledger_*.py`. 디자인을 겸한다: `docs/design/`, `web/icons/`의 원본 SVG | `.claude/agents/moa-ledger.md`, `.claude/agents/moa-designer.md` |
| NAS(쉬는 중) | `work/nas` | `docs/nas-deploy.md`, `deploy/` | `.claude/agents/moa-nas.md` |

담당마다 저장소 옆의 `<저장소이름>-worktrees/` 폴더 아래 자기 worktree(`mobile`, `server`, `review`, `ledger`, `nas`)에서 일한다. worktree의 `.venv`는 메인 저장소 가상환경으로 연결돼 있다.

### Codex 팀 (2026-11-28 사용자 지시)

Herdr의 `매매모아 codex` 탭에 아래 담당 4명을 구성했다. 총괄은 현재 대화를 이어가는 `codex-lead`이며, 2026-11-29 사용자 지시에 따라 `매매모아 Team Graph` 탭에서 그래프와 함께 작업한다. 위 표는 기존 Claude 팀의 브랜치이며, 새 담당은 아래 브랜치와 작업 폴더를 사용한다. 파일 소유와 계약·검증 규칙은 위와 같다.

| 이름 | 역할 | 브랜치 | 작업 폴더(저장소 옆 `maemae-moa-codex-worktrees/` 아래) |
|---|---|---|---|
| `codex-frontend` | 프런트 | `work/codex-mobile` | `mobile/` |
| `codex-backend` | 백엔드·갤럭시 앱 | `work/codex-server` | `server/` |
| `codex-reviewer` | 독립 검증 | `work/codex-review` | `review/` |
| `codex-ledger` | 원장·통계·디자인 | `work/codex-ledger` | `ledger/` |

- 기존 Claude 프런트의 진행 중인 작업은 마무리하도록 두고, 총괄이 완료 커밋을 확인한 후 Codex 팀에 인계한다. 기존 worktree의 미커밋 변경을 덮어쓰거나 같은 작업을 중복 구현하지 않는다.
- 새 담당은 읽기 전용 인수인계를 마쳤으며 총괄의 다음 지시까지 대기한다. NAS 담당은 설계까지만 유지한다.
- Team Graph는 `tools/team_graph.ps1 -Team Auto`로 실행한다. `.team/codex-graph-handoff.json`이 `pending`이면 기존 프런트가 새 커밋을 만들고 작업 폴더가 깨끗해지며 에이전트가 대기·완료 상태가 된 뒤 새 담당으로 전환한다.
- 기존 `.team/graph_worktime.json`의 누적 시간과 역할별 활동 이력을 그대로 이어 쓴다. 전환 전 백업은 `.team/*before-codex.json`이다. 진행 단계·기존 커밋 이력도 유지한다.
- 패널·세션 연결 정보와 초기 지시는 Git 밖의 `.team/codex-team.json`, `.team/codex-team.md`에 있다. 새 담당의 무거운 검증 작업도 총괄이 순서를 배정한다.

## 일하는 순서

### 총괄과 교차 팀 운영 (2026-11-29 사용자 지시)

**최신 지시:** Codex 담당의 모든 수행 업무를 대응되는 Claude 프런트·백엔드·검증·원장에게 이관한다. 총괄 `codex-lead`는 운영·사양·배정·검토·통합을 유지한다. 현재 실행 담당은 Claude 4명이며 상세 인계는 `docs/tasks/claude-team-handoff.md`를 따른다. 이전 교차 팀 배정은 이력으로 보존한다. 구현자와 독립 검증자의 분리는 Claude 팀 안에서도 유지한다.

- 총괄의 주 목적은 프로젝트 운영이다. Dave님과 사양·컨셉·우선순위를 정하고, 담당 배정·의존성·일정·검증 순서·변경 검토·통합·인수인계를 관리한다. 앱 구현과 테스트 작성은 담당 에이전트에게 맡긴다.
- `매매모아 Claude`와 `매매모아 codex`의 기존 에이전트를 모두 유지하며 작업별로 구현 팀을 배정한다. 구현 팀을 고정하지 않으며, 반대 팀이 독립 검증과 교차 검토를 맡는다. 같은 범위를 두 팀이 동시에 중복 구현하지 않는다.
- 작업마다 계약·완료 조건·파일 소유·브랜치·검증 담당·실행 순서를 명시한다. 이전 팀의 미병합 작업과 누적 시간은 보존하고, 계약과 검토 결과를 공통 인수인계 기준으로 삼는다.
- 현재 F12 달력과 F13 추가 관리자는 Claude 구현, Codex 교차 검증이다. 세부 소유와 예외 위임은 `docs/tasks/F12-F13-team.md`를 따른다. 위의 초기 Codex 전환·대기 지침보다 이 최신 배정이 우선한다.
- 총괄은 구현자의 완료 보고와 독립 검증을 구분하며, 미확인 사항을 통과로 처리하지 않는다. 병합·배포 전 기존 계정·자료 보존과 회귀 위험을 확인한다.

1. **계약**: 총괄이 `docs/api-contract.md`를 먼저 고친다(사용자 결정은 계약에 날짜와 함께 적는다).
2. **지시서**: 총괄이 `docs/tasks/<작업 id>-<역할>.md`에 할 일, 지킬 것, 완료 조건, 보고 내용을 쓴다. 급한 작은 일은 메시지로만 주기도 한다.
3. **구현·커밋**: 담당이 자기 worktree에서 `git merge main`으로 최신을 받고, 자기 소유 파일만 고쳐 자기 브랜치에 커밋한다(제목 한국어). `main`에 병합하거나 푸시하지 않는다. 끝나면 바꾼 파일, 커밋, **실제로 돌린** 검증과 결과, 확인하지 못한 것, 계약에서 모호했던 점을 보고한다. 돌리지 않은 검증을 통과했다고 쓰지 않는다.
4. **병합**: 총괄이 `main`에 `git merge --no-ff work/<브랜치>`로 병합한다(제목 "병합: work/… …").
5. **검증**: 총괄이 병합본에서 전체 테스트·화면·데모로 확인하고 `docs/verification.md`에 적는다. 검증 담당은 계약 테스트와 점검 결과를 `docs/review.md`에 남긴다.
