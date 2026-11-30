# F17 GitHub App 설치 토큰 — Claude 팀

사용자 결정: 2026-11-30, "github 로그인 안해도 등록할 수 있게 설계해줘" → 설계 3판 확인 뒤 GitHub App 방식으로 진행. 사용자가 앱 `maemae-moa-bot`을 만들어 대상 저장소 하나에만 설치했고, 개인 키는 `%LOCALAPPDATA%\MaemaeMoa\github-app\`에 있다(총괄이 이동, 참/거짓만 확인). 기준 main은 이 문서를 넣은 커밋이다.

계약은 `docs/api-contract.md` F17(F16을 고치고 더한다)이다. 근거와 세부는 `docs/design/github-app-no-login.md` 3판, 원장 검토 `docs/reviews/f17-github-app-design.md`다. 총괄만 계약을 고친다. 충돌·모호함은 먼저 보고한다.

## 범위와 담당

| 담당 | 브랜치 | 소유 |
|---|---|---|
| Claude 백엔드 | `work/claude-f17-github-app-server` | `app/`: 새 `app/github_app.py`, `app/github.py`(방식 선택·충돌·묶음 흐름·F16 공통 수정 B1·F3·author_kind·문구), `app/config.py`·`main.py`·`runtime.py`(설정 키·`github_clock` 시험 경계). TEMP UI fixture에 앱 방식 선택 추가 |
| Claude 프런트 | `work/claude-f17-github-app-mobile` | `web/issues-github.js` 문구·미리보기 게시자 표시(`author_kind`), 서비스 워커 캐시 `moa-shell-v25`. 추가(사용자 결정 2026-11-30): 미등록 버튼 이름을 `등록`으로(계약 F16 730행), 앱 제보 1 수정 — 모든 거래 줄 맨 앞에 매수/매도 표시(계약 285행) |
| Claude 검증 | `work/claude-f17-github-app-review` | `tests/`: F17 시험과 F16 공통 수정 시험, FakeGitHub 확장(JWT 검증·`GET /app`·설치 조회·발급·봇 조회), 가짜 키는 TEMP에서 생성 |
| Claude 원장 | `work/claude-f17-github-app-ops` | 백엔드 구현의 GitHub 전송·자격 증명 독립 코드 검토. 8780 반영 helper·f17-runtime 가상환경은 총괄이 반영 슬롯을 따로 배정할 때 |
| 총괄 | `work/integration-f17-github-app-20261130` | 계약, `requirements*.txt`·`.gitignore`·AGENTS/CLAUDE 규칙, 시험용 가상환경 `D:\project\maemae-moa-venvs\f17-test`, 통합·VERSION 0.11.0·main 반영 |

각 담당은 clean 확인 뒤 최신 origin/main에서 위 브랜치를 만들거나 앞으로 감는다. 자기 소유 파일만 고친다. 원장 집계·Android 네이티브는 고치지 않는다.

## 지킬 것

- **키 폴더 `%LOCALAPPDATA%\MaemaeMoa\` 아래는 열지도, 나열하지도, 읽지도 않는다.** 실제 GitHub에 요청하지 않는다. 시험은 TEMP 가짜 키와 가짜 GitHub로만 한다. PEM을 저장소에 넣지 않는다.
- 메인 `.venv`(8765 환경)에 아무것도 설치하지 않는다. `cryptography`가 필요한 실행은 `D:\project\maemae-moa-venvs\f17-test\Scripts\python.exe`를 절대 경로로 부른다. 담당은 가상환경을 만들거나 설치하지 않는다.
- 담당은 정적 확인과 **자기 시험 파일의 집중 실행**까지만 한다. 전체 Python·UI(headless)는 총괄 슬롯에서 한 번에 하나만 돌린다.
- 8765·8780·NAS·메인 폴더 `D:\project\maemae-moa-claude`는 바꾸지 않는다.

## 완료 조건

- 앱 방식에서 등록·상태 반영·원격 확인이 F16 보장(원자적 전송 권한, 생성 전 표지 대조, 결과 모르는 생성 재전송 금지, 번호 먼저 저장, 재시작 unknown)을 그대로 지킨다. 묶음 얻기 실패는 링크를 바꾸지 않고 unknown이 되지 않는다.
- 목록 끝은 `link` 헤더로, 생성 응답 라벨은 확인 후 보강한다(모든 방식).
- 키·JWT·설치 토큰·설치 id·봇 id·키 경로가 응답·DB·백업·로그·예외·`repr`에 없다.
- 설정 오류(하나만·충돌·키 위치·권한·형식)는 외부 요청 0으로 `authentication`.
- 기존 F16 시험 전체가 사용자 토큰 방식으로 그대로 통과한다. F17 검증은 f17-test에서 F17 skip 0건인 실행만 인정한다.
- 화면에 게시자(봇/개인 계정)가 보이고, 기존 제보·오프라인 동작은 그대로다.

## 실행 순서

1. 백엔드·프런트·검증 병행(정적 확인, 자기 집중 시험) → 원장 독립 코드 검토.
2. 총괄 통합 후보에서 f17-test로 집중 → 전체 Python → UI 순서. 겹치지 않는다.
3. 통과 후 VERSION 0.11.0, main 반영.
4. 8780 반영은 설계 11절대로 총괄이 원장에게 따로 배정한다. 첫 실제 등록은 사용자가 앱에서 한다.

각 담당은 바꾼 파일·커밋·실제로 수행한 검사와 미확인 사항을 보고한다. 구현 완료를 독립 검증 통과로 표현하지 않는다.
