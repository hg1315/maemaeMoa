# F16 재개 인계 — 2026-11-30

## 현재 제약

- 사용자 지시: 실제 구현·시험·반영은 Claude 담당에게 맡기고 총괄은 관리한다.
- Claude 계정의 주간 한도와 추가 크레딧 소진으로 새 작업이 차단됐다. CLI 표시 재개 시각은 **2026-12-02 21:00 Asia/Seoul**이다. 결제나 대체 팀 전환은 실행하지 않았다.
- 사용자에게 Codex / Copilot / Claude 복구 뒤 재개 중 선택을 비동기로 요청했다. 응답 전에는 다른 팀에 개발을 넘기지 않는다.

## 배포 상태

- 운영 main의 실행 버전은 **0.9.0**이다. 신규 앱 소스는 main에 병합하지 않았다. 8780·8765는 계속 실행 중이고 실제 데이터의 F16 마이그레이션·시험 제보·GitHub 시험 이슈는 없다.
- 0.9.0 APK와 GitHub Release는 유지한다. F16 목표 서버·웹 버전은 **0.10.0**, 스키마 4다. 네이티브 변경이 없어 기존 APK에서 새 웹을 사용한다.
- 격리 후보: `D:/project/maemae-moa-integration`, `work/integration-f16-github-20261130`, **`11676f2`**. `.venv`·Tesseract junction은 기존 것을 사용한다.
- 실제 배포에 필요한 최신 계약은 main의 `docs/api-contract.md` F16과 `docs/tasks/F16-github-issues.md`다. 아래 3건 판정 보강은 후보에 아직 받지 않았으므로 재개 시 최신 main을 병합한다.

## 담당과 보존한 커밋

| 담당 | worktree / 브랜치 | 소스 상태 |
|---|---|---|
| Claude 백엔드 | `maemae-moa-claude-worktrees/server`, `work/claude-f16-github-server` | `ea8118a` 기본 구현, `79fb14c` 추적 환경 제거·복구 상태 보완, **`8ef9fa4`** 게시 작성자 검증. 미커밋 소스 없음 |
| Claude 프런트 | `.../mobile`, `work/claude-f16-github-mobile` | **`fc725fd`** 포함. 공개 입력·미리보기·번호/상태·초점 수정. 미커밋 소스 없음 |
| Claude 검증 | `.../review`, `work/claude-f16-github-review` | **`997ed1e`**. 필수 F16 52개, 구현 유무 skip 없음. 시험 주입 이름 충돌·마이그레이션 fixture 경로 정정, 논리 기대값 유지 |
| Claude 원장 | `.../ledger`, `work/claude-f16-github-ops` | `7bc927c` CLI 보완, `732ebdd` 재검토, **`68dac82`** 문서. 미커밋 저장소 소스 없음 |

## 실제 수행 결과

- 프런트 CDP API 모의 smoke **40/40 통과**. 서버 통합 검증으로 해석하지 않는다. 초점 문제를 `fc725fd`로 수정했다. 자기 8772 서버·Edge를 종료하고 headless 슬롯을 반납했다.
- 집중 1회차(`53e4f1c`): 126개, 실패 1·오류 51. 테스트의 기존 `credentials` 속성과 새 가짜 제공자 이름 충돌, 마이그레이션 fixture 경로가 원인이었다. `997ed1e`로 바인딩만 수정했다.
- 집중 2회차(**`11676f2`**): **126개 중 123 통과, 실패 3, 오류·건너뜀 0**, 118.687초. 세 실패는 계약이 구체적으로 정하지 않은 값의 차이였다. 총괄은 아래처럼 제품 사양을 명확히 했다. 테스트는 아직 그 판정으로 고치거나 재실행하지 않았다.
  1. 생성의 상류 404: 구현 `permission`, 시험 `not_found`. 저장소/생성 경로는 대상 부재 또는 권한 부족을 함께 알리는 `permission`, 알려진 번호 경로는 `not_found`로 구분한다.
  2. 생성의 상류 410: 구현 `issues_disabled`, 시험 `gone`. 저장소 이슈 기능 중지의 생성은 `issues_disabled`, 알려진 번호 경로는 `gone`으로 구분한다.
  3. 자격 증명 없는 미리보기: 구현 200·visibility null, 시험 503. 미리보기는 로컬 준비이므로 200을 허용하고 실제 등록은 503·외부 쓰기 0이어야 한다.
- 원장 코드 교차 검토에서 C1(타 작성자 표지 위조)은 작성자 확인으로 보완했고, C2(자격 증명 추적 환경)도 보완됐다.
- **아직 미실행:** 전체 Python, 실제 F16 API + 가짜 GitHub를 거치는 UI 통합, 운영 마이그레이션·실제 GitHub 연결 GET 확인.

## 남은 순서

1. 최신 main의 명확해진 사양으로 위 3건 시험만 정당하게 조정한다. 실제 게시의 자격 증명·확인·해시·중복 방지 기대는 약화하지 않는다. 다시 집중 검사를 전부 통과시킨다.
2. production Git 자격 증명 자식 환경의 `GIT_ASKPASS`·`SSH_ASKPASS` 제거를 확인한다. 이미 없으면 증거만 남기고, 남으면 백엔드 소유로 최소 수정한다(아직 완료 보고 없음).
3. 통합 후보를 동결하고 전체 Python(예상 635개), 그 뒤 실제 API + 가짜 GitHub의 UI 통합을 순서대로 실행한다. Gradle·전체 Python·headless를 겹치지 않는다.
4. 아래 운영 helper의 필수 보완과 재검토를 끝낸다. 일부 TEMP 수정 뒤 한도가 걸렸으므로 **이전 해시는 더 이상 신뢰하지 않는다**. 코드 전체 문법·경로 보호·새 해시를 다시 확인한다.
5. 모두 통과한 뒤에만 8780 중지·백업·main 병합·스키마 3→4·Git 밖 설정·숨김 재시작·기존 데이터/세션 보존과 연결 GET을 확인한다. 8765·NAS는 그대로 둔다.
6. 소스와 정확한 검증/배포 문서를 GitHub에 반영한다. 실제 앱에 시험 제보를 만들지 않는다. 공개 게시의 실제 쓰기는 사용자가 앱에서 별도 기술 요약을 확인한 뒤 누를 때만 한다.

## Git 밖 증거와 운영 준비

- 검증 scratchpad: `%TEMP%/claude/1bf4d0744359d6f1/816331e6-06b2-4dd7-ae3c-17135b6bd0dc/scratchpad/f16run/`. `focused-11676f2.log`와 첫 실행 로그를 보존했다(로그를 Git에 넣지 않는다).
- 프런트 scratchpad: `%TEMP%/claude/81513a626b45f044/30dcb3cc-9344-45fa-8da1-54266f8c019f/scratchpad/`. `f16-frontend-smoke-report.md`, `f16-deploy-review.md`, `f16ui.mjs`, 모의 실행 PNG/결과를 보존했다.
- 운영 scratchpad: `%TEMP%/claude/4d202a075bb9759a/84d59a38-f79b-4ac7-9b4d-8a5a00768a56/scratchpad/f16-deploy/`. `f16_deploy.py`, `gcm_probe.py`, README, 별도 보호 입력 준비 도구가 있다. 운영 실행은 하지 않았다. 실제 계정 값·토큰·입력 파일 내용을 보고서에 쓰지 않는다.
- TEMP 정리에 대비해 위 프로그램·안내 4개만 Git 밖에 복사했고 SHA-256 일치를 확인했다. 보존 위치는 `.team/f16-resume-archive-path.txt`가 가리킨다. 자격 증명 입력 JSON이나 실제 앱 데이터는 이 보존본에 넣지 않았다.
- 프런트 독립 검토의 필수 보완: 재개 뒤 사용자 쓰기가 있으면 rollback 중지; taskkill/T 전에 8765 전체 부모 체인 보호; 정확한 `.demo/data-auto` pin과 `data/` 명시 거절. 그 밖에 probe noProxy·askpass 제거·백업 경로 문구를 맞춘다. 수정은 일부 시작됐으므로 최종 소스로 재검토해야 한다.
- 보호 자격 증명 입력의 생성/존재 여부는 보장하지 않는다. 재개 시 값 출력 없이 확인하고, 사용 후 삭제한다. 실제 사용자 이름·비밀번호를 명령행·문서·로그로 옮기지 않는다.
