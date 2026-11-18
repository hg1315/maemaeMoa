# 매매모아 (Claude 팀 재구현)

국내 주식 거래 캡처와 메모를 날짜별·종목별로 모아 보고 검색하는 개인용 모바일 웹서비스.

`D:\project\maemae-moa`(Codex 총괄 + Copilot 3인)의 설계를 그대로 두고, Claude Code 에이전트 팀으로 1~3단계를 다시 구현하는 저장소다. 원래 저장소와 그 worktree는 변경하지 않는다.

## 팀

Herdr `매매모아 Claude` 탭에서 네 Claude Code 세션이 역할을 나눈다. 진행 상황은 `tools/team_graph.ps1`(Team Graph 패널)로 본다.

| 역할 | Herdr 이름 | worktree / 브랜치 | 정의 |
|---|---|---|---|
| Lead | (총괄 세션) | `maemae-moa-claude` / `main` | `CLAUDE.md` |
| Frontend | `claude-frontend` | `maemae-moa-claude-worktrees\mobile` / `work/mobile` | `.claude/agents/moa-frontend.md` |
| Backend | `claude-backend` | `maemae-moa-claude-worktrees\server` / `work/server` | `.claude/agents/moa-backend.md` |
| Reviewer | `claude-reviewer` | `maemae-moa-claude-worktrees\review` / `work/review` | `.claude/agents/moa-reviewer.md` |
| Ledger | `claude-ledger` | `maemae-moa-claude-worktrees\ledger` / `work/ledger` | `.claude/agents/moa-ledger.md` |
| NAS | `claude-nas` (설계 완료 후 종료) | `maemae-moa-claude-worktrees\nas` / `work/nas` | `.claude/agents/moa-nas.md` |

세 담당은 사용자 요청에 따라 `--dangerously-skip-permissions`로 실행한다. Herdr 0.9.5의 `config.toml`에는 에이전트 실행 인자를 정하는 항목이 없어서 시작할 때 옵션으로 넘긴다. 각 worktree의 빈 셸 패널에서:

```powershell
herdr agent start claude-backend --kind claude --pane <pane-id> -- --agent moa-backend --dangerously-skip-permissions -n claude-backend
```

이전 대화를 이어가려면 `--resume <session-id>`를 함께 넘긴다. Frontend·Reviewer는 이름만 바꾼다.

## 문서

- [공통 계약](docs/api-contract.md) — 1차 구현의 리뷰 결과를 반영해 다시 썼다.
- [제품과 모바일 화면](docs/product.md), [데이터와 서버 구조](docs/architecture.md), [개발 순서](docs/roadmap.md) — 원래 설계 그대로.
- [작업 지시](docs/tasks/)

## 실행

```powershell
.\setup.ps1
.\start.ps1     # http://localhost:8765
```

구현 상태와 검증 결과는 통합이 끝나면 `docs/verification.md`에 기록한다.
