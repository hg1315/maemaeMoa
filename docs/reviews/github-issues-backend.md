# 제보 → GitHub 전달 기능 검토 (백엔드, 읽기 전용)

- 검토: Claude 백엔드(`claude-backend`), 브랜치 `work/claude-issues-backend-review`(main 9a79542 기반).
- 대상: `app/issues.py`(470줄), `tools/issues.py`(306줄), `app/database.py`·`app/devices.py`·`app/backup.py`의 관련 부분, `web/issues.js`의 제출 흐름, 계약 "이슈 (버그 제보·요청)"(`docs/api-contract.md` 439-491행), `AGENTS.md`.
- 방법: 소스와 문서를 읽기만 했다.
  - 실제 DB·제보·사진·계정은 열지 않았다. `tools/issues.py`(`sync` 포함)는 실제 자료로 실행하지 않았다.
  - 외부 이슈를 만들지 않았다. 앱·도구는 고치지 않았다. 아래 행 번호는 main 9a79542 기준이다.
- **서버 0.9.0과 최신 웹의 구분.**
  - 0.9.0 후보 b40c194와 main 9a79542 사이에 `app/issues.py`·`tools/issues.py`·`app/database.py`·`app/runtime.py`·`app/guard.py`·`app/devices.py`는 바뀌지 않았다.
  - 웹에서 바뀐 것은 `web/styles.css`·`web/sw.js`·`web/view-dates.js`(F15)뿐이고, 이슈 관련 줄은 0이다. 계약 변경은 F15 한 줄이다.
  - 그래서 아래 판정은 8780에 반영된 서버 0.9.0과 지금 main에 똑같이 해당한다.

## 결론

**지금은 제보가 GitHub에 올라가는 기능이 없다.** 두 흐름을 나누면 다음과 같다.

| 흐름 | 상태 |
|---|---|
| (공통) 앱 제보 → 서버 DB | **구현됨.** 계약대로 검증·저장한다 |
| (가) DB → `tools/issues.py sync` → 저장소 `issues/*.md` → `git add/commit/push` | **반쯤 구현.** Markdown 내보내기까지만 있다. add·commit·push는 사람이 하는 일이고, 자동화도 절차 문서도 없다. 저장소에 `issues/` 폴더가 한 번도 생긴 적이 없다(Git에 0개) |
| (나) GitHub Issues API로 등록 | **미구현이고, 지금 계약과 원칙이 금지한다.** `docs/api-contract.md` 441행 "외부 서비스(GitHub 등)에 올리지 않는다", `AGENTS.md` 16행 "이슈를 GitHub 등에 올리는 것도 하지 않는다". 이슈를 다루는 `app/issues.py`·`tools/issues.py`에 GitHub(외부)로 보내는 호출이 없다(밖으로 요청을 보내는 `urllib`·`http.client`·`requests`·`socket`·`subprocess`를 쓰지 않고, 외부 주소도 없다). 다른 도구(로컬 API 점검 도구 등)는 이 판정의 범위가 아니다 |

- 지금 계약 기준으로는 차단 결함이 없다. 구현이 계약을 지키고 있다.
- 사용자가 원하는 형태가 (가)든 (나)든, GitHub까지 가려면 아래 "누락 단계"가 필요하다.
- (나)는 계약 441행과 `AGENTS.md` 16행을 먼저 바꾸는 사용자 결정이 있어야 한다.

## 단계별 구현 현황

| 단계 | (가) Markdown → Git | (나) GitHub Issues API | 근거 |
|---|---|---|---|
| 제보 저장 | 구현 | 구현(같은 단계) | `app/issues.py` 255-272(INSERT), 423-426(경로), `app/database.py` 114·132(표) |
| 중간 산출물 | `issues/NNNN-kind.md`. 앞머리 id·kind·status·created·app_version·app_commit·fixed_in, 본문은 제목·내용·처리 내용·함께 보낸 정보 | 없음 | `tools/issues.py` 152-173(render), 176-210(sync) |
| GitHub로 보내기 | 없음(사람이 git add/commit/push) | 없음 | `git remote` = `https://github.com/hg1315/maemaeMoa.git` |
| 로컬 번호 ↔ GitHub 번호 | 파일 이름이 로컬 id라 같은 번호면 같은 파일(멱등) | 없음(대응표 없음) | `tools/issues.py` 191, 198-201 |
| 재시도·대기열 | 해당 없음(sync를 다시 돌리면 된다) | 없음. 서버에 내보낼 대기열(outbox)이 없다 | 계약 491행: 오프라인이면 보내지 않고 기기에도 저장하지 않는다 |
| 상태 동기 | DB → 파일 한 방향. GitHub나 파일에서 바꾼 것은 DB로 돌아오지 않는다 | 없음 | `tools/issues.py` 176-210 |

## 항목별 확인

- **필드**: 서버는 계약대로 검증한다(`app/issues.py` 62-157).
  - kind·status는 고정 값만 받는다. 제목 1~120, 내용 5000, 처리 내용 2000, fixed_in 40자다.
  - context는 키 넷에 값은 300자 이하이고, 모르는 키는 422다.
  - app_version·app_commit은 서버가 채운다.
  - 화면 내용·금액·종목은 자동으로 넣지 않는다(계약 464). 다만 사용자가 직접 적을 수는 있다(`app/issues.py` 3행).
- **첨부**:
  - 저장: 이슈당 3장, 장당 5MB·4천만 화소, 실제 디코딩한 형식만 받는다(`app/issues.py` 308-367). 파일 이름은 uuid이고, 데이터 폴더의 `issues/`에 두며 정적으로 공개하지 않는다(`app/issues.py` 172, 179-180, 369-377, 459-466).
  - 백업 zip에는 들어간다(`app/backup.py` 3, 111-118).
  - (가)는 이미지를 옮기지 않고 장수만 적는다(계약 481, `tools/issues.py` 171-172).
  - (나)에서 첨부를 올리면 "캡처를 외부 서비스로 보내지 않는다"(`AGENTS.md` 16)와 충돌한다. 올리지 않는 쪽이 원칙과 맞다.
- **상태**: open·in_progress·done·wontfix다. 닫으면 closed_at을 채우고, 다시 열면 비운다. done↔wontfix는 처음 닫은 시각을 그대로 둔다(`app/issues.py` 274-294, `tools/issues.py` 216-234).
- **재시도**:
  - 서버 쪽 재시도·대기열은 계약상 없다(계약 491).
  - 웹은 이슈를 먼저 만들고 스크린샷을 한 장씩 올린다. 일부가 실패해도 이슈는 남기고 실패만 알린다(`web/issues.js` 532-553).
  - 그 결과 화면에서 다시 보내 이슈가 두 번 생기지 않게 한다(455-468).
- **중복 방지**:
  - 웹: 보내는 동안 단추를 잠근다(`web/issues.js` 394-396, 497-498).
  - 서버: `POST /api/issues`에 멱등 키가 없다(`app/issues.py` 255-272). 요청은 서버에 닿았는데 응답만 끊기면, 웹은 연결 끊김으로 보이고(`web/issues.js` 521) 사용자가 다시 누르면 이슈가 하나 더 생긴다(아래 N4).
  - (가)의 sync는 같은 번호면 같은 파일이고, 내용이 같으면 다시 쓰지 않는다(`tools/issues.py` 198-201).
- **실패 복구**:
  - 첨부는 임시 파일 → 같은 트랜잭션 안에서 제자리로 옮긴다. 실패하면 옮긴 파일을 지운다(`app/issues.py` 326-355).
  - 이슈를 지우면 행을 먼저 지우고 파일은 그 뒤에 지운다(296-304). 파일 지우기 실패는 조용히 넘긴다(394-398). 남는 파일을 가리키는 행은 없다.
  - sync는 임시 파일 없이 바로 쓴다(`tools/issues.py` 205-206). 중간에 끊기면 반쯤 쓴 파일이 남을 수 있지만, 다음 sync가 내용을 비교해 고쳐 쓴다.
- **계정 격리**:
  - 이슈 표에 제보한 관리자(user_id)가 없다(`app/database.py` 114-131). 모든 관리자가 모든 이슈를 보고·고치고·지운다.
  - F13의 "하나의 자료 공간을 같은 권한으로"(계약 658)와 맞는 설계다.
  - 기기 토큰으로는 이슈 경로를 쓸 수 없다(`app/devices.py` 49-55 허용 목록에 없다).
  - `tools/issues.py`는 로그인 없이 DB를 직접 연다(계약 478).
  - 그래서 (가)·(나) 모두 GitHub 쪽에서 누가 제보했는지 알 수 없다. (나)는 토큰 주인 이름으로 올라간다.

## 지적 (심각도 · 필요한 수정)

심각도: **결정** = 사용자·총괄 결정이 먼저 필요, **P2** = 그 흐름을 택하면 고쳐야 함(개인정보), **P3** = 작은 결함, **정보** = 알고 있으면 됨.

| # | 심각도 | 내용 | 근거 | 필요한 수정 |
|---|---|---|---|---|
| G1 | 결정 | (나) GitHub Issues API 등록은 미구현이고, 계약·원칙이 금지한다 | 계약 441, `AGENTS.md` 16, `app/issues.py`·`tools/issues.py`에 GitHub 전송 호출 없음 | 택한다면 먼저 계약·`AGENTS.md`를 바꾼다. 그다음 할 일: 토큰 보관 위치, 보내는 주체(서버라면 NAS가 외부로 나간다. 아니면 개발 쪽 도구), 필드 대응과 가리기, 로컬 id ↔ GitHub 번호 대응표(멱등), 실패 대기열과 재시도·rate limit, 상태 동기 방향, 첨부 미전송 유지, 제보자 표시, 가짜 GitHub 서버 시험 |
| G2 | P2 ((가)를 택할 때) | push 대상 저장소의 Release는 공개 주소에서 인증 없이 받아졌다(`docs/verification.md` 166, 168). 그래서 저장소도 공개일 수 있다. 이 검토는 직접 확인하지 않았다. 공개 여부는 원장이 실제 GET으로 확인한 저장소 정보를 따른다(최종 종합 보고의 근거). 비공개로 확인되면 이 행의 위험은 "저장소 접근 권한자에게 보임"으로 줄어든다. sync는 사용자가 적은 제목·내용·처리 내용과 브라우저 정보를 그대로 파일에 쓴다. push하면 사용자가 적은 금액·종목도 GitHub에 공개된다. `.gitignore`에 `issues/`가 없어 `git add -A`에 섞일 수 있다 | `tools/issues.py` 152-173, 178, 182; `.gitignore`(`/data/`·`.demo/`만 있다); `app/issues.py` 3; `AGENTS.md` 15 | `issues/`를 커밋할지 정한다. 커밋한다면 비공개 저장소, 또는 push 전 사람의 검토와 가리기 절차가 필요하다. 커밋하지 않는다면 `.gitignore`에 넣는다 |
| G3 | P3 | 도구의 기본 데이터 폴더가 `<도구가 있는 저장소>/data`다. 0.9.0 운영 자료(8780 데모의 `MOA_DATA_DIR`)와 다르고, worktree에서 돌리면 그 worktree의 `data/`를 찾는다. `--out` 기본값도 그 저장소의 `issues/`다 | `tools/issues.py` 49-54, 176-178, 274 | (가) 절차에 `--data <운영 폴더>`와 `--out`을 명시한다. 운영 자료는 읽기 전용(`sync`·`list`·`show`)으로만 연다 |
| G4 | P3 | `close`에 `--note`를 빼면 처리 내용이 빈 문자열로 덮인다. 웹에서 적어 둔 처리 내용이 사라진다. 시험이 없다 | `tools/issues.py` 245-252, 285; `tests/test_issues_tool.py`에는 `--note`를 준 경우만 있다(167, 181) | `--note`를 줬을 때만 resolution을 바꾼다. 계약 482가 `--note`를 필수로 보는지 총괄이 정한다 |
| N4 | P3 | 서버에 제보 멱등 키가 없어, 응답이 끊긴 뒤 다시 보내면 같은 제보가 두 번 생긴다. (나)를 택하면 GitHub에도 두 번 올라간다 | `app/issues.py` 255-272, `web/issues.js` 521 | (가)만 쓴다면 받아들일 만하다. (나)는 대응표·멱등 키가 필요하다(G1) |
| N5 | 정보 | 상태는 DB → 파일 한 방향이다. GitHub나 `issues/*.md`에서 바꾼 상태는 앱에 반영되지 않는다 | `tools/issues.py` 176-210 | (가) 절차에 "상태는 앱이나 `tools/issues.py close/start/reopen`으로 바꾸고, 파일은 sync로만 만든다"를 적는다 |
| N6 | 정보 | 제보자 계정이 기록되지 않는다(공유 자료 공간 설계) | `app/database.py` 114-131, 계약 658 | GitHub에서 제보자를 구분해야 한다면 표 변경과 계약이 필요하다 |

## 미확인

- 실제 운영 DB의 이슈 수·내용, 그리고 실제 자료에서의 sync 결과. 읽기와 실행을 금지했으므로 보지 않았다.
- GitHub 저장소가 공개인지 비공개인지. 이 검토는 문서 기록만 읽었고 GitHub에 묻지 않았다. 판정은 원장이 실제 GET으로 확인하는 저장소 정보를 따른다.
- `close`의 `--note` 생략 시 덮어쓰기(G4)는 소스로만 판단했다. 임시 자료로 한 번 재현하는 일은 검증 담당에게 배정된다.
- 시험을 실행하지 않았다. 다만 기존 시험의 범위는 읽어서 확인했다: `tests/test_issues.py` 35개, `tests/test_issues_tool.py` 10개, sync는 늘 임시 `--out`.
- 웹 결과 화면에서 실패한 스크린샷을 나중에 다시 붙이는 경로가 있는지는 확인하지 않았다(웹 범위).
