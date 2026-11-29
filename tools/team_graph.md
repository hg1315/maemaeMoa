# Claude·Codex 공동 Team Graph

총괄의 운영·사양·배정·검토·통합 아래 두 팀 8명을 함께 표시한다. 구현 팀은 작업마다 달라진다. 앱·서버·다른 에이전트를 시작하거나 재시작하지 않는다.

## 표시와 실행

`Auto`와 `Both`는 Claude 4명과 Codex 4명을 함께 표시한다. `Claude`, `Codex`는 해당 팀 4명만 보이는 기존 호출과 호환된다.

```powershell
# 읽기 전용: 실제 패널과 같은 크기의 단일 프레임
.\tools\team_graph.ps1 -Team Both -Once -Plain -Width 57 -Height 40

# 운영 설정을 만들지 않고 예제 배정으로 단일 프레임 확인
.\tools\team_graph.ps1 -Team Both -Once -Plain -Width 57 -Height 40 `
  -ConfigFile .\tools\team_graph.config.example.json
```

57열×40행에서는 총괄, 작업별 구현→교차 검토→통합 경로, 양 팀의 역할·수동 배정·관측 상태·업무·현재 브랜치·폴더명·최근 커밋을 우선 표시한다. 넓은 창은 두 팀을 나란히 놓고 실제 경로와 새 팀별 관측 이력을 추가한다. 더 작은 창은 표시를 축약하지만 양 팀 8명과 배정을 유지한다. `@mobile` 등은 실제 worktree의 마지막 폴더명이며, 경로 전체는 넓은 창에서 확인한다.

`-Plain`만 주어도 한 프레임 후 끝난다. `-Once` 또는 `-Plain`에서는 누적 시간·이력·progress·운영 설정·옛 전환 파일을 쓰지 않는다. 대화형 실행만 시간/이력 저장을 허용한다. 운영 설정을 자동 생성하거나 옛 `codex-graph-handoff.json`을 갱신하지 않는다.

다른 경로의 스크립트로 실행해도 Git 공통 저장소에서 운영 `.team`을 찾는다. `-RepoPath`로 저장소, `-StateDirectory`로 별도 상태 폴더를 지정할 수 있다. worktree는 `git worktree list --porcelain`의 등록 경로만 조회한다. 실제 현재 브랜치를 표시하고, 설정의 예상 브랜치가 다르면 넓은 창에서 차이를 표시한다.

## 총괄 소유 운영 설정

운영 파일은 메인 저장소의 `.team/team_graph.config.json`이다. 예제는 `tools/team_graph.config.example.json`이며, 자동 적용하지 않는다. 총괄이 현재 배정을 검토한 후 파일을 생성·갱신한다. 그래프는 설정을 읽기만 한다. 없으면 기존 `progress.json.tasks`를 표시하고 단계는 미배정으로 둔다. JSON 오류가 생기면 직전 유효 설정을 유지하고 경고한다.

- `version`: 현재 `1`.
- `lead`: `name`, 표시할 `task`, 수동 `phase`.
- `agents`: `name`을 키로 8명 중 필요한 담당을 설정한다. `role`은 현재 역할 이름, `assignment`는 구현/독립 검증/교차 검토 등 담당, `phase`는 수동 진행 단계, `task`는 현재 업무다.
- `branch`: 예상 브랜치다. 표시되는 현재 브랜치는 Git에서 읽는다.
- `worktree`: 선택적 절대 경로다. 생략하면 실제 등록된 양 팀의 기본 작업 폴더를 찾는다. 등록되지 않은 경로는 다른 프로젝트를 읽지 않고 작업 폴더 없음으로 표시한다.
- `flows`: `id`, `implementer`, `reviewer`, `stage`. 예제는 F12/F13의 Claude 구현→Codex 교차 검토와 Graph의 Codex 구현→Claude 교차 검토를 함께 보여 준다.
- `phase`/`stage`: `waiting`, `implementing`, `reviewing`, `integrating`, `managing`, `working`, `done`, `blocked`.

예제의 단계는 배정 형식을 설명하기 위한 값이다. 실제 완료·진행 판정은 총괄이 검토해 운영 파일에 기록한다. Herdr 상태에서 작업 단계를 자동 추론하지 않는다.

## 관측과 시간·이력 보존

`관측:작업 중`은 Herdr가 반환한 신호이며 해당 업무를 수행 중이라는 검증 결과가 아니다. 수행 시간으로 표시하지 않는다. 같은 관측 상태/`state_change_seq`가 기본 300초 이상 유지되면 `고정?`을 붙인다(`-StaleSeconds`로 조정). 최초 관측 전에 이미 오래 고정되었는지는 API에서 알 수 없으므로 경과 시간을 지어내지 않는다. 조회 실패는 확인 중으로 표시한다.

기존 `graph_worktime.json.seconds`는 그대로 읽는다. 기존 의미인 **총괄 포함 한 명 이상의 관측 상태가 working이던 벽시계 시간**을 양 팀 전체에 확장한다. 8명의 시간을 합산하지 않으며 배정 단계와 연결해 재해석하지 않는다. 고정 의심은 경고일 뿐 장시간 실제 작업이 중단되었다고 판정하거나 타이머를 임의 중단하지 않는다. 이 값은 정밀한 실제 수행 시간이 아닌 누적 신호 시간이다. 누적 파일이 존재하지만 읽을 수 없으면 원본을 보존하고 해당 파일 저장을 보류한다. 파일이 처음부터 없을 때만 기존 Git 기반 추정 초기값을 사용한다.

기존 `graph_history.json`의 4개 키는 Claude→Codex로 이어진 **통합 역할 이력**이다. 어느 팀의 실적으로 바꾸거나 복제하지 않는다. 기존 키·분 항목·알 수 없는 이력은 삭제하지 않고 원래 키로 보존한다. 새 활동은 `team/Claude/claude-frontend`, `team/Codex/codex-frontend` 등 서로 다른 키에 기록한다. 창에는 이전 통합 이력 보존 요약과, 공간이 허용되면 새 팀별 최근 관측 구간을 표시한다. 기존 진행 단계와 전체 브랜치 최근 커밋도 읽어서 유지한다. 좁은 창의 진행 단계는 실패·수행 중 항목을 먼저 표시하고 나머지를 `+N`으로 요약한다. 원본 순서·상태 값은 변경하지 않는다.

## 총괄 반영 절차

1. 기존 실행 화면의 마지막 누적 시간·이력을 저장하고 운영 JSON을 별도 백업한다.
2. 그래프 코드를 통합하고 운영 설정을 현재 담당에 맞게 생성·검토한다.
3. 읽기 전용 단일 프레임 전후 운영 JSON 해시가 동일한지 확인한다.
4. 기존 그래프 패널만 재시작한 후 누적 시간, 이전 통합 이력, 양 팀 8명, 실제 브랜치를 확인한다.

담당 구현자는 실제 `.team`을 변경하거나 실행 중인 패널을 재시작하지 않는다. 최종 재시작과 운영 상태 확인은 총괄이 수행한다.

## 격리 확인 입력

`-AgentsFile <JSON>`으로 Herdr 조회 대신 합성 신호를 읽을 수 있다. 형식은 `{ "agents": [{ "name": "codex-frontend", "agent_status": "idle", "pane_id": "test:p1", "state_change_seq": 1 }] }`이며 Herdr의 `{result:{agents:[...]}}`도 받는다. `-Offline`은 Herdr를 호출하지 않고 관측을 확인 중으로 둔다. 격리 입력에서도 `-Once`/`-Plain`의 무변경 규칙은 동일하다.
