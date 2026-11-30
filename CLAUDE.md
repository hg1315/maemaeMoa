# 매매모아 (Claude 팀)

국내 주식 거래 캡처를 날짜별·종목별로 모아 보고 검색하는 개인용 모바일 웹앱. Codex+Copilot 팀이 만든 `D:\project\maemae-moa`를 같은 설계에서 Claude 에이전트 팀으로 다시 구현한 저장소다.

## 범위

1~3단계: 로그인, 캡처 원본·썸네일 보관과 메타데이터, 날짜별·종목별 조회와 검색. 여기에 사진 자동 인식을 더한다(사용자 결정 2026-11-18): 로컬 OCR(Tesseract)로 날짜·종목·유형·매수/매도·본문을 자동으로 채운다. 캡처를 외부 서비스로 보내지 않는다. 거래 원장과 대시보드를 둔다(사용자 결정 2026-11-18): 첫 화면은 거래 내용과 매매차익 실현 현황을 날짜별·종목별로 보는 대시보드다. 비슷한 매매일지 앱과 같은 수준까지 만든다(사용자 결정 2026-11-26): 거래 직접 입력, 월 달력, 승률·손익비·누적 손익, 보유 추정, 태그, CSV, 백업, PWA. 목표 목록과 상태는 `docs/roadmap.md` 5절. 디자인 개편과 캡처 모음, 로고·글꼴, 이슈 시스템, 종목 지도, 갤럭시용 앱(`android/`, 스크린샷 자동 올리기)을 더한다(사용자 결정 2026-11-28, `docs/roadmap.md` 6절). 자동 인식이 주 기능이므로 화면은 그것을 중심에 둔다. 외부 AI 연동, 시세 연동, Vercel 배포, 스토어 등록은 하지 않는다. NAS는 구축 방안 설계까지만 하고 실제 NAS 설정은 바꾸지 않는다.

공통 계약은 `docs/api-contract.md`. 구현과 계약이 다르면 계약이 기준이고, 계약이 틀렸으면 Lead가 계약을 고친다.

## 팀

| 역할 | 정의 | 소유 |
|---|---|---|
| Lead | 메인 Claude Code 세션 | 계약, 루트 설정, `docs/`, `tools/`, 통합, Git |
| Frontend | `.claude/agents/moa-frontend.md` | `web/` |
| Backend | `.claude/agents/moa-backend.md` | `app/` |
| Reviewer | `.claude/agents/moa-reviewer.md` | `tests/`, `docs/review.md` |
| Ledger | `.claude/agents/moa-ledger.md` | `app/ledger*.py` (거래 원장·대시보드 API) |
| NAS | `.claude/agents/moa-nas.md` | `docs/nas-deploy.md`, `deploy/` (설계 완료, 필요할 때 다시 띄운다) |

담당들은 Herdr `매매모아 Claude` 탭의 Claude Code 세션이다(`claude --agent moa-frontend` 등). 각자 `D:\project\maemae-moa-claude-worktrees\{mobile,server,review,ledger,nas}` worktree의 `work/mobile`, `work/server`, `work/review`, `work/ledger`, `work/nas` 브랜치에서 자기 소유 파일만 고치고 커밋한다. `main` 병합과 통합 검증은 Lead가 한다. worktree의 `.venv`는 메인 저장소 가상환경으로 연결된 폴더다. 작업 지시는 `docs/tasks/`에 둔다.

## 규칙

- 실제 캡처(`D:\Downloads\주식캡처`), 계정 정보, `data/`는 Git과 외부 서비스에 넣지 않는다. 원본 폴더는 읽기만 하고, 실자료 검증은 Reviewer가 `docs/tasks/R2-reviewer.md`에 따라 한다.
- 화면과 테스트 데이터에 가짜 금융 수치를 넣지 않는다.
- GitHub App 개인 키 폴더 `%LOCALAPPDATA%\MaemaeMoa\` 아래는 열지도, 나열하지도, 읽지도 않는다(F17).
- 다른 프로젝트 폴더와 NAS 설정은 건드리지 않는다.
- 사용자에게 보이는 문구는 한국어. 커밋 메시지 제목도 한국어로 쓴다(Team Graph에 그대로 표시된다).

## 명령

```powershell
.\setup.ps1                                              # 가상환경과 의존성
.\start.ps1                                              # http://localhost:8765
.\.venv\Scripts\python.exe -m unittest discover -s tests # 계약 테스트
node --check web/app.js
```
