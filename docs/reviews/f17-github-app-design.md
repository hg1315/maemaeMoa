# F17 GitHub App 설계 교차 검토 (원장, 보안·운영)

2026-11-30, Ledger(`claude-ledger`). 총괄이 배정한 설계 검토이며, 구현은 하지 않았다.

- **대상:** `work/claude-f17-github-app-server` `6f68ea5`의 `docs/design/github-app-no-login.md`. 아래에서 "설계:줄"로 가리킨다.
- **대조한 것:**
  - 코드 origin/main `33f7130`. app·web·tests·tools·VERSION은 8780 실행 커밋 `0a6e93a`와 같다(원장 확인).
  - 계약 `docs/api-contract.md` F16(679~733행), `docs/handover.md`, `docs/nas-deploy.md`, `deploy/`.
  - GitHub 공식 문서와 PyPI JSON API(2026-11-30에 읽음, 출처는 6절).
- **하지 않은 것:**
  - 코드와 설계 문서는 고치지 않았다. 시험도 돌리지 않았다.
  - 실제 GitHub API는 부르지 않았다.
  - 8765·8780·NAS·메인 폴더는 바꾸지 않았다.
- **메인 폴더에서 읽은 것:**
  - `.venv` 패키지가 있는지.
  - 8765 실행 환경이 메인 `.venv`인지(참/거짓).
  - `.team`의 8780 런처 두 파일.
- **심각도:**
  - **막음:** 고치기 전에는 계약에 반영하거나 구현을 시작하면 안 된다.
  - **고쳐야 함:** 구현이나 8780 반영 전에 설계에 반영해야 한다.
  - **권고:** 반영하면 더 안전하거나 정확해진다.

## 1. 결론

- **방식은 받아들일 만하다.** GitHub App 설치 토큰 방식이다.
  - 권한이 최소다. 저장소 하나, Issues 쓰기, Metadata 읽기, 이 계정에만 설치, 웹훅 끔.
  - 키는 경로로만 받고, 토큰은 메모리에만 둔다.
  - 방식을 둘 이상 함께 설정하면 거절하고, 실행 중에 다른 방식으로 넘어가지 않는다.
- **공식 문서 인용:** JWT·설치 토큰·개인 키에 관한 인용은 직접 대조한 범위에서 모두 맞다(4절).
- **지적은 막음 2건, 고쳐야 함 6건, 권고 12건이다.**
  - **막음 B1:** "F16 중복 방지 그대로"는 아직 성립한다고 볼 수 없다. 목록의 끝을 쪽 길이로 판정하기 때문이다.
  - **막음 B2:** `cryptography`를 설치하면 8765가 쓰는 `.venv`가 바뀐다. 게다가 설계가 적은 시점보다 일찍 설치해야 한다.
- **작성자가 섞여도 같은 제보가 두 번 만들어지지는 않는다**(3절 1·4). 그 대가로 복구가 409에서 멈출 뿐이다.

## 2. 지적

### 막음

#### B1. 목록 끝을 쪽 길이로 판정한다 — 앱 토큰에서 중복 방지가 그대로라고 볼 수 없다

- **지금 코드:** `_find`는 한 쪽이 100개보다 적으면 목록이 끝난 것으로 본다(`app/github.py:590`). 설계는 이 부분을 "그대로다"라고 했다(설계:141).
- **공식 문서:**
  - 끝은 `link` 헤더로 판단한다. "Once the `link` header no longer includes a link to the next page, all of the results are returned."([페이지 넘김](https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api))
  - 이슈 목록은 PR도 이슈로 돌려준다. "GitHub's REST API considers every pull request an issue"([Issues REST](https://docs.github.com/en/rest/issues/issues#list-repository-issues)).
- **확인하지 못한 전제:** 앱 토큰에는 Pull requests 권한이 없다(설계:189-192).
  - 그런 토큰의 목록에서 PR이 빠지는지, 빠지면 중간 쪽이 100개보다 짧아지는지는 공식 문서에서 찾지 못했다.
- **위험:** 중간 쪽이 짧으면 `_find`가 끝까지 보지 않고 "없음"을 돌려준다. 그러면 `_create`가 이슈를 새로 POST한다(`app/github.py:770-778`).
  - 이 경로를 타는 것은 링크가 없는데 원격에 표지가 이미 있는 경우다.
  - 예 1: 등록 전 백업으로 복원한 DB. 계약 693행에 따라 백업·복원 때 UUID가 유지된다.
  - 예 2: PC에서 NAS로 옮긴 경우(`docs/nas-deploy.md:350`).
  - F16 표지 대조가 막으려던 바로 그 경우다.
- **고칠 안:**
  - 끝 판정을 `link` 헤더의 `rel="next"`가 있는지로 바꾼다. 사용자 토큰에서도 맞는 방법이므로 F16 공통 경로를 고치는 셈이다.
  - 계약 717행에 이 판정을 한 줄 더한다. 안전 상한 10쪽은 유지한다.
  - FakeGitHub 시험을 둘 더한다.
    - 중간 쪽이 짧고 next가 있으면 다음 쪽까지 본다.
    - next가 남았는데 상한에 닿으면 멈춘다.

#### B2. `cryptography` 설치 위치와 시점이 정해지지 않았다 — 8765의 `.venv`가 바뀐다

- **지금 상태(원장 확인):**
  - 메인 폴더 `.venv`(Python 3.12.3)에 `cryptography`·`cffi`·`pycparser`·PyJWT가 없다.
  - `requirements.txt`·`requirements.lock.txt`에도 없다. `deploy/Dockerfile`은 lock만 `--only-binary=:all:`로 설치한다.
- **이 `.venv`를 함께 쓰는 곳:**
  - 8765 listener의 부모가 메인 `.venv` 런처다(원장 확인, 참/거짓).
  - 8780 runtime worktree의 `.venv`는 메인 `.venv`로 가는 junction이다(`docs/handover.md:30`).
  - 담당 worktree들도 같은 곳을 쓴다(`CLAUDE.md` 팀 절).
- **설계의 시점이 맞지 않는다:**
  - 설계는 main에 병합한 뒤 `.venv`에 설치하며, 새 패키지를 더하는 것뿐이라고 한다(설계:455-457).
  - 그러나 시험의 가짜 키 생성과 JWT 검증이 `cryptography`를 쓴다(설계:394-400). 그래서 집중·전체 Python 시험(설계:447, 453) 전에 설치돼 있어야 한다.
- **위험:**
  - 메인 폴더와 8765는 0.9로 고정이고, 8765 보호가 우선이다(F16 승인 조건).
  - 8765 실행 환경에 패키지를 언제, 누구 승인으로 넣는지가 비어 있으면 구현 시험 단계에서 바로 멈춘다.
  - 그냥 설치하면 pip가 기존 패키지를 바꾸지 않는다는 보장도 없다.
- **고칠 안** (사용자·총괄 결정으로 올린다)
  - **가. 공유 `.venv`에 고정판만 넣는다.**
    - lock에 고정한 판만 `--no-deps`로 넣는다: `cryptography==50.0.2`, `cffi==2.1.1`, `pycparser==3.12`.
    - 설치 전후 `pip freeze` 차이가 정확히 세 줄 추가인지 참/거짓으로 확인한다.
    - 시점은 구현 시험 전이다. 8765는 멈추지 않는다.
  - **나. 별도 가상환경을 둔다.**
    - 8780 runtime과 시험에 별도 가상환경을 두고, 8765의 `.venv`는 건드리지 않는다.
    - F16 격리 원칙과 맞지만 runtime 준비 절차가 바뀐다.
  - 어느 쪽이든 설계 8절·9.2·11.1에 시점·담당·승인을 적는다.

### 고쳐야 함

#### F1. 잠금은 재진입할 수 없다 — 토큰과 게시 계정 id를 한 묶음으로 넘겨야 한다

- **잠금:** `_network`는 `threading.Lock`이라 같은 스레드가 다시 잡을 수 없다(`app/github.py:440`).
- **설계와 코드의 어긋남:**
  - 설계는 발급과 캐시 접근도 이 잠금 안에서 한다고 한다(설계:145).
  - 발급은 전송 권한을 잡기 전에 끝낸다(설계:140).
  - 그런데 지금 코드는 게시 계정 확인 `_account(token)`를 잠금 안에서 부른다(`app/github.py:770`, `866`, `934`).
- **위험:** 앱 방식 `_account`가 캐시가 비었을 때 발급을 다시 부르면, 같은 스레드가 잠금을 다시 잡으려다 영원히 기다린다.
  - 예: 다른 흐름의 401로 캐시가 막 버려진 직후.
  - 그러면 8780을 재시작할 때까지 모든 GitHub 요청이 멈춘다.
- **고칠 안:**
  - `_require_token`·`_token`이 (토큰, 게시 계정 id) 묶음을 돌려주고, 흐름은 그 묶음만 쓴다. 잠금 안에서는 발급을 부르지 않는다.
  - 사용자 토큰·GCM은 지금처럼 잠금 안에서 `GET /user`를 부른다.
  - 시험: 캐시를 버린 직후 publish·refresh·상태 조회를 동시에 보내고, 제한 시간 안에 모두 끝나는지 본다.
- **함께 고칠 문장:** "흐름 도중에는 만료되지 않는다"(설계:146)는 단정할 수 없다.
  - 남은 10분은 잠금을 잡기 전에 본 값이다. 앞선 흐름을 기다린 만큼 줄어든다.
  - 만료돼도 401은 `failed`라 안전하다(`app/github.py:171-172`, `744`). 표 문장을 "만료되면 failed, unknown 아님"으로 고친다.
  - 잠금을 잡은 뒤 남은 시간을 한 번 더 확인해도 된다.

#### F2. 발급 본문 `repositories`에는 저장소 이름만 넣는다

- **공식:** "List of repository names that the token should have access to"([Apps REST, 설치 토큰 만들기](https://docs.github.com/en/rest/apps/apps#create-an-installation-access-token-for-an-app)).
- **어긋날 수 있는 곳:**
  - 설정 값은 `owner/repo` 형식이다(`app/github.py:140-147`).
  - 설계의 본문 `{"repositories": ["<repo>"]}`(설계:90)과 시험 문장 "정확히 `[repo]`"(설계:410)는 `owner/repo`를 넣는 것으로 읽힐 수 있다.
  - 그렇게 보내면 발급이 매번 실패해 `permission`이 된다.
- **고칠 안:**
  - 이름 부분만 보낸다고 명시하고, 시험의 기대 본문도 이름만으로 한다.
  - 응답의 `repositories` 대조(설계:92)는 `full_name`을 대소문자 구분 없이 비교한다. 설정의 대소문자가 GitHub 표기와 다를 수 있다.

#### F3. 생성 때 라벨이 빠져도 지금 생성 경로는 확인하지 않는다

- **공식(Create an issue):** "Only users with push access can set labels for new issues."([Issues REST](https://docs.github.com/en/rest/issues/issues#create-an-issue))
  - 앱에는 Contents 권한이 없다.
  - 설치 토큰이 여기서 말하는 push access에 드는지는 확인하지 못했다.
- **지금 생성 경로**(`app/github.py:776-793`):
  - POST 본문에 라벨을 넣지만, 응답의 라벨은 보지 않는다. 닫힌 상태일 때만 `_apply_state`를 부른다.
  - 라벨을 맞추는 `_labels`는 기존 번호를 갱신하는 경로에만 있다(`app/github.py:828-845`).
  - 라벨이 빠져도 `_finish`는 종류를 반영한 것으로 기록한다(`app/github.py:735`). 그래서 `needs_sync`가 false가 되어, 다시 맞출 계기가 없다.
- **고칠 안:**
  - 생성 응답에 원하는 라벨이 없으면 `_labels`로 더한다. 권한표상 라벨 추가는 Issues 쓰기 권한이다.
  - 시험: 생성 응답에 라벨이 없으면 라벨 추가 POST가 1회 나간다.

#### F4. 8780 키의 기본 자리는 저장소 밖이어야 한다

- **설계:** 총괄 안은 메인 폴더 `.team\secrets\`이다(설계:218). 저장소 밖 폴더는 대안으로만 둔다(설계:219, 503).
- **`.team`은 담당들이 늘 읽는 곳이다.**
  - Claude·Codex 담당이 진행 상태와 graph 파일을 읽는다(`.team/progress.json`, `.team/codex-team.*`, `tools/team_graph.ps1:42`).
  - "현재 사용자 전용" ACL은 같은 사용자로 도는 에이전트를 막지 못한다.
  - 누가 `.team`을 통째로 훑으면 키 내용이 에이전트 대화에 들어간다. 대화는 외부 AI 서비스로 나간다.
  - 이것은 "계정 정보를 대화에 넣지 않는다"는 규칙(AGENTS)에 어긋난다.
- **고칠 안:**
  - 기본값을 저장소와 작업 폴더 밖 전용 폴더로 한다(예: `%LOCALAPPDATA%` 아래 앱 전용 폴더).
  - 담당 지시에 "그 폴더는 열지 않는다"를 넣는다.
  - 원장 helper는 경로·존재·ACL을 참/거짓으로만 확인한다.

#### F5. NAS의 단일 파일 bind mount로는 재시작 없이 키를 바꿀 수 없다

- **설계:**
  - NAS는 키 파일 하나를 `:ro`로 연결한다(설계:220, 493).
  - 발급마다 다시 읽으므로 재시작은 필요 없다고 한다(설계:245, 278).
- **위험:** 단일 파일 bind mount는 연결할 때의 파일을 계속 가리킨다(Linux 동작, DSM에서는 확인 못 함).
  - 이름 바꾸기, File Station 업로드, 편집기 저장처럼 새 파일로 바꾸면 컨테이너는 옛 키를 계속 읽는다.
  - 그 상태에서 GitHub의 옛 키를 지우면 NAS는 그때부터 401 `authentication`이 된다.
- **고칠 안:**
  - 폴더를 `:ro`로 연결하고 그 안의 파일을 가리킨다. 아니면 NAS 교체 절차에 컨테이너 재시작을 넣는다.
  - 교체 순서: 새 키로 발급되는 것을 확인한 뒤에 GitHub에서 옛 키를 지운다.

#### F6. 8780 반영·롤백 순서가 handover의 8780 규칙과 맞지 않는다 (설계:449-488)

- **가. 띄우기:** 설계에는 "새 설정으로 다시 시작한다"만 있다(설계:475).
  - **handover 규칙:** 에이전트 셸에서 서버를 직접 띄우지 않는다. WMI(`Win32_Process.Create`)로 띄운다(`docs/handover.md:269-270`).
    - 2026-11-30 F16 반영 때 원장 helper가 셸에서 띄운 8780이, 셸 job이 정리되면서 함께 꺼진 일 때문이다.
  - **지금 스크립트는 F16에 묶여 있다.**
    - `.team/start_8780_f16.ps1`은 runtime HEAD가 `0a6e93a`이고 VERSION이 0.10.0인지 고정으로 확인한다.
    - 런처 `.team/run_8780_f16.py`는 `f16-demo-settings.json`을 읽는다.
  - **F17에 필요한 것:** 새 스크립트·런처·설정 파일.
  - **롤백:** runtime을 `0a6e93a`로 되돌린 뒤 기존 f16 스크립트로 띄운다. f16 설정은 바꾸지 않는다.
  - **참고:** 런처는 상속된 `MOA_*`를 지우고 설정 파일 값만 넣는다. 그래서 8780에서는 설계 5절의 충돌 판정을 설정 파일 하나로 확인할 수 있다.
- **나. 백업이 빠졌다.**
  - handover는 "서버 반영 전 백업과 기존 계정·세션·기기·자료 보존 확인"을 요구한다(`docs/handover.md:181`).
  - 설계에는 백업·기준표·보존 대조가 없다. 스키마가 같아도 F17 코드가 `github_links`에 쓰므로 F16처럼 넣는다.
  - 넣을 것: 반영 전 데이터 폴더 백업(SHA 대조), 반영 뒤 보존 대조.
- **다. 반영 뒤 확인의 로그인 수단이 없다.**
  - F16 확인에 쓴 보호 입력은 반영 직후 지웠다(`docs/reviews/f16-github-ops.md:280`).
  - 설계의 로그인 확인(설계:476)을 하려면 사용자가 값을 다시 줘야 한다.
  - 아니면 로그인 없이 확인하는 방법으로 정한다.
    - 같은 설정으로 띄운 별도 프로세스에서 연동 확인 함수의 결과를 본다.
    - `/api/auth/status`가 200인지 본다.
    - 인증이 필요한 `/api/version`이 401인지 본다.
- **라. probe 위치와 허용이 빠졌다.**
  - probe에는 F17 코드가 필요하다(설계:472). 그런데 runtime을 F17로 바꾸는 것은 8780을 멈춘 뒤다(설계:475).
  - 그래서 probe는 다른 체크아웃에서 돌려야 한다(예: 통합 worktree). 환경 정리는 런처와 같게 한다.
  - 실제 GitHub 요청 넷이 나가므로 슬롯 지시에 명시 허용이 필요하다: 설치 조회, 토큰 발급 POST, 봇 조회, 저장소 GET.
- **마. 바뀌지 않았는지 확인하는 항목이 빠졌다.** F16 helper가 보던 항목을 그대로 넣는다.
  - 8765 PID와 실행 폴더.
  - 메인 폴더 HEAD, app/·web/ 트리, 깨끗한지.
  - 8780 listener의 실행 폴더가 runtime인지.
  - 설계 11.2의 2단계는 8765 기준을 적어 두기만 한다(설계:467).

### 권고

- **R1. 키 경로 검사 범위**(설계:236, 240-243)
  - 포함 관계는 `resolve(strict=True)` 뒤에 본다. 심볼릭 링크나 junction으로 데이터 폴더를 가리키는 경로를 막기 위해서다.
  - `web/`만이 아니라 저장소 체크아웃(`config.BASE_DIR`, `app/config.py:8`) 안 전체를 거절한다. `*.pem`이 지금 Git 무시 대상이 아니라서(`.gitignore`) 실수로 커밋될 수 있다.
  - POSIX 검사는 o 비트만 본다. g 비트와 소유자(실행 UID)도 본다. 그래야 NAS 권장값 0400과 맞는다.
- **R2. "데이터 폴더 안이면 전체 백업 zip에 들어간다"(설계:241)는 이유가 틀렸다**
  - 전체 백업 zip에는 DB 사본과, DB에 적힌 사진·첨부 파일만 들어간다(`app/backup.py:104-127`).
  - 데이터 폴더를 통째로 가져가는 것은 따로 있다.
    - F16 helper의 전체 백업.
    - NAS Hyper Backup(`docs/nas-deploy.md:361`).
    - 이전·복원 절차(`docs/nas-deploy.md:350`, `386-397`).
  - 데이터 폴더 안을 거절한다는 결론은 맞다.
- **R3. 키 읽기 예외를 모두 바꾼다**(설계:248)
  - `OSError`·`ValueError`·`TypeError`·`cryptography.exceptions.UnsupportedAlgorithm`을 잡아 `authentication`으로 바꾼다.
  - 발급은 `_run` 밖, 곧 전송 권한을 잡기 전에 한다. 그래서 놓친 예외는 FastAPI 500과 uvicorn 오류 기록이 된다.
  - 8780에서는 그 기록이 `.team/f16-server.stderr.log` 같은 로그에 남는다. `FileNotFoundError` 문구에는 경로가 들어간다.
- **R4. 실패 뒤에는 잠시 다시 발급하지 않는다**
  - 연동 상태 조회(`app/github.py:848-876`)는 화면을 열 때마다 불린다. 앱 방식에서는 캐시가 없을 때마다 JWT 요청이 둘 나간다.
  - 401·403·404·422로 실패한 뒤에는 잠시(예: 60초) 발급을 보내지 않는다. 지금의 한도 대기(`_blocked_until`)와 같은 방식이다.
- **R5. 첫 등록에서 봇 id 가정을 스스로 확인한다**(설계:515)
  - 생성 응답의 작성자 id가 봇 id와 같은지, 참/거짓만 서버 기록에 남긴다. 값은 남기지 않는다.
  - 달라도 번호는 저장되므로 중복은 생기지 않는다. 다만 응답 유실 뒤 복구가 409에서 멈출 때 원인을 바로 알 수 있다.
- **R6. Windows 키 ACL과 교체**(설계:228-232, 277-278)
  - 파일에 사용자 `(R)`만 주면 교체할 때 덮어쓸 수 없다.
  - 폴더는 사용자 전용 `F`, 파일은 사용자 전용 `R`로 둔다. 새 키는 같은 폴더에 새 파일로 만든 뒤 이름을 바꾼다.
  - helper의 ACL 확인은 F16 보호 입력과 같이 "주체가 실행 사용자 하나뿐인가"로 본다.
- **R7. 충돌 판정은 정리 전 원래 값으로 한다**(설계:157)
  - `_clean_token`은 ASCII가 아니거나 줄바꿈이 든 값을 None으로 만든다(`app/github.py:396-403`). 그러면 토큰 설정이 "없음"처럼 보인다.
  - `MOA_GITHUB_TOKEN`이 비어 있지 않으면 그것만으로 충돌로 본다.
- **R8. 6절 GitHub 화면 문구**
  - **Expire user authorization tokens**(설계:187): "기본값(선택) 그대로"로 적는다.
    - 공식 문서는 "GitHub strongly recommends that you leave this option selected"라고 한다.
    - 사용자 토큰을 만들지 않으면 이 설정은 무시된다고도 한다.
  - **설치**(설계:206-208): Edit 단계를 넣는다. 공식 순서는 다음과 같다.
    - Developer settings → GitHub Apps → 앱 옆 **Edit** → **Install App** → 위치 옆 **Install** → **Only select repositories** → **Install**.
  - **Metadata 자동 선택**(설계:191): 등록 문서에는 없는 내용이다. 화면에서 확인한다고 적는다.
- **R9. 지문 확인 명령**(설계:202-205, 527)
  - 이 PC의 Git Bash에 OpenSSL 3.1.4가 있다(원장 확인, `/mingw64/bin/openssl`). 13절의 openssl 항목은 닫아도 된다.
  - PowerShell 5.1 파이프는 바이너리를 바꾸므로, Git Bash에서 실행한다고 적는다.
- **R10. 롤백 때 데이터를 복원하지 않는다**(설계:480-487)
  - 스키마가 같으므로 롤백은 코드와 설정만 되돌린다.
  - 백업을 복원하면 앱 방식에서 생긴 `github_links` 행이 사라진다.
    - 그 뒤 옛 방식으로 다시 등록하면, 봇이 쓴 표지가 "다른 작성자"가 되어 409로 멈춘다.
    - 중복은 없지만 풀리지도 않는다.
  - 번호 없는 unknown이 0건이 아닐 때 할 일을 적는다.
    - 앱 방식이 살아 있으면 먼저 refresh로 번호를 찾는다.
    - 그래도 안 되면 그 행은 앱 방식으로 돌아올 때까지 409로 남는다.
- **R11. 키·토큰이 샜을 때**(설계:275-279)
  - 서버가 들고 있는 설치 토큰은 `DELETE /installation/token`으로 바로 무효로 만들 수 있다.
    - 공식: "Once an installation token is revoked, the token is invalidated and cannot be used."([설치 REST](https://docs.github.com/en/rest/apps/installations))
    - 재시작은 메모리만 비울 뿐, GitHub에 있는 토큰을 무효로 만들지 않는다.
  - 설치 일시 중지나 제거가 이미 나간 토큰에 주는 효과는 공식 문서에서 찾지 못했다(설계 13절과 같다).
- **R12. 인용 위치**(설계:33)
  - "같은 문서 4절 3"은 실제로는 `docs/reviews/f16-github-ops.md` 5절 3(148행)이다.

## 3. 지시 항목별 판단

1. **중복 방지·응답 유실·재시작 보장, 봇 계정 id**
   - **대부분 유지된다:**
     - 발급이 전송 권한을 잡기 전에 끝난다(`app/github.py:903-907`, `912-915`).
     - 401은 failed다(`171-172`, `744`).
     - 결과를 모르는 생성만 unknown이다(`777-790`).
     - 재시작 때 sending을 unknown으로 바꾼다(`456-463`).
   - **예외:** B1(목록 끝 판정), F1(잠금). F3(라벨)은 중복과는 상관없다.
   - **봇 id 확정 방법은 맞다.**
     - 설치 토큰으로 쓸 수 있는 공식 목록에 `GET /user`는 없고 `GET /users/{username}`은 있다.
     - GitHub가 관리하는 action README의 문장: "The `<BOT USER ID>` is the numeric user ID of the app's bot user, which can be found under `https://api.github.com/users/<app-slug>%5Bbot%5D`."
     - 설계 4.2의 login·type 대조도 맞다.
   - **봇 id가 틀려도 중복은 생기지 않는다.**
     - `_find`는 다른 작성자의 표지를 보면 "없음"이 아니라 409로 멈추기 때문이다(`app/github.py:585-592`).
     - 막히는 것은 복구(unknown → 연결)뿐이다.
2. **비밀이 남을 경로**
   - 설계대로 하면 API 응답·DB·백업 zip·Git에는 남지 않는다.
   - 남은 틈은 넷이다: F4(`.team`), R1(경로 검사), R3(예외 문구), F5(NAS 교체).
   - 키가 데이터 폴더 밖에 있으면 8780 백업(데이터 폴더만 복사)과 NAS Hyper Backup(`data`·`backup` 폴더)에서 빠진다.
   - NAS 키 폴더는 설계대로 별도로 두고 Hyper Backup에서 뺀다.
3. **권한, 시계 오차, 토큰 만료, 키 교체, 앱 삭제·설치 해제**
   - **권한:** 최소다(설계:189-193). 발급 본문으로 한 번 더 좁힌다. 본문의 저장소 이름은 F2.
   - **시계 오차:** iat 60초 전, exp 10분 이하는 공식과 같다. 보정은 JWT 경로 둘만 한 번 다시 보내므로 저장소 쓰기와 상관없다.
   - **토큰 만료:** F1의 표 문장 정정.
   - **키 교체:** F5(NAS), R6(Windows ACL).
   - **앱 삭제·설치 해제:** 다음과 같이 동작하며, 맞다.
     - 앱이 지워지면 JWT가 401 → `authentication`.
     - 설치가 해제되면 설치 조회가 404 → `permission`.
     - 캐시한 토큰이 401 → 캐시를 버리고, 링크는 failed(번호 유지).
     - 이미 나간 토큰이 바로 무효가 되는지는 확인하지 못했다.
4. **기존 토큰·GCM 경로와의 우선순위**
   - 함께 설정하면 거절하고 자동으로 전환하지 않는 규칙이 맞다.
   - 방식이 섞여도 중복은 생기지 않는다(위 1).
   - 남는 사고는 번호 없는 unknown이 409에서 멈추는 것 하나다. 설계는 방식을 바꾸기 전에 0건인지 확인해 막는다(설계:168).
   - 보완은 R7.
5. **새 의존성**
   - 없음을 직접 확인했다(B2). PyPI에서 확인한 사실은 설계와 같다(4절).
   - NAS 이미지 빌드는 하지 않았다.
6. **사용자 일회 설정과 공식 링크**
   - 설계 14절의 공식 링크 가운데 이번에 읽은 것은 모두 열렸고, 인용도 맞다(4절, 6절).
   - 문구 보완은 R8과 F2.
7. **8780 반영·롤백 순서:** F6. 롤백은 R10.

## 4. 설계와 맞는 것 (원장 대조)

### 공식 문서

- **JWT:**
  - iat: "we recommend that you set this 60 seconds in the past".
  - exp: "no more than 10 minutes into the future".
  - iss: "Use of the client ID is recommended".
  - 알고리즘은 RS256.
- **설치 토큰:**
  - 1시간 뒤 만료된다.
  - 저장소·권한을 적지 않으면 설치가 가진 전부를 받는다.
  - 설치가 받지 않은 저장소·권한은 받을 수 없다.
- **개인 키:**
  - PEM(`PKCS#1 RSAPrivateKey`)이고, 25개까지 만들 수 있다.
  - 지문 명령이 설계와 같다.
  - 키가 하나뿐이면 새 키를 먼저 만들어야 옛 키를 지울 수 있다.
  - "Private keys do not expire".
  - 환경 변수 보관은 "not as strong as storing the key in a key vault".
- **새 토큰 형식:** "Starting April 27, 2026, GitHub began a staged rollout of a stateless format (ghs_APPID_JWT)". `_clean_token`은 길이를 보지 않는다(`app/github.py:396-403`).
- **등록·모범 사례:**
  - 앱 이름은 34자 이하. 설치 범위는 Only on this account.
  - 웹훅을 받지 않으면 Active를 끈다.
  - 모범 사례는 제약 환경이 아니면 Device Flow를 켜지 말라고 하고, "You should cache tokens that you create"라고 한다.
- **설치 토큰으로 쓸 수 있는 경로:**
  - `GET /user`는 없다.
  - `GET /users/{username}`, 이슈 목록·생성·수정, 라벨 추가·제거, 저장소 GET은 있다.

### PyPI (JSON API)

- **`cryptography` 50.0.2(최신):**
  - `cp311-abi3-musllinux_1_2_x86_64` wheel(5,030,152바이트)과 `cp311-abi3-win_amd64` wheel이 있다.
  - `cffi>=2.0.0`을 요구하고, Python 3.9 이상이다.
- **`cffi` 2.1.1(최신):**
  - `cp312-cp312-musllinux_1_2_x86_64` wheel과 `cp312-cp312-win_amd64` wheel이 있다.
  - `pycparser`를 요구하고, Python 3.10 이상이다.
- **`pycparser` 3.12(최신):** `py3-none-any` wheel이 있고, Python 3.11 이상이다.
- 셋 다 2026-08~10월에 올라와 2주가 넘었다.

### 코드·문서

- 계약 줄 번호(688·689·707·711·720·724·725·726·733)는 모두 해당 문장과 맞다.
- publish·sync는 `_require_token` 다음에 `_claim`을 부른다(`app/github.py:904-906`, `913-914`).
- 5xx는 "보냈을 수 있음"으로 표시된다(`app/github.py:181-182`).
- 연동 상태의 reason은 `_REASONS`에 없으면 unreachable이다(`app/github.py:869`).
- `.gitignore`에 `.team/`·`.env*`는 있고 `*.pem`은 없다. 그래서 설계의 `*.pem` 추가 권고가 맞다.
- 8780 런처는 상속된 `MOA_*`를 지운다(`.team/run_8780_f16.py`).

## 5. 확인 못 한 것

- **B1의 전제:** Pull requests 권한이 없는 앱 토큰의 이슈 목록에 PR이 들어가는지, 쪽 길이가 짧아지는지. 공식 문서에서 찾지 못했다.
- **F3의 전제:** 앱 설치 토큰으로 생성할 때 라벨이 붙는지.
- **설치 조회 응답:** `GET /repos/{owner}/{repo}/installation` 응답에 `app_slug`·`suspended_at`이 있는지.
  - 같은 설치 스키마(`GET /app/installations/{id}`)에는 있다.
  - 이 경로의 응답 예시는 직접 보지 못했다.
- **이미 나간 토큰:** 설치를 일시 중지하거나 제거할 때 바로 무효가 되는지.
- **설계의 다른 판단:**
  - 설계 2.1의 fine-grained 토큰 무기한 인용.
  - compose 2.4에서 `secrets:`를 쓰지 못한다는 판단.
  - DSM의 bind mount·ACL 동작.
- **실제 설치·빌드:** `.venv` 설치, NAS 이미지 빌드, DSM.
- **문서를 읽은 방법:**
  - 설치 토큰 경로 목록·권한표·Apps REST·Issues REST는 페이지가 길어, 일부 항목은 읽기 도구의 요약으로 확인했다.
  - 이 문서에 인용으로 적은 문장은 모두 원문에서 확인한 것이다.
- **하지 않은 것:** 실제 GitHub API 호출과 시험(지시 범위).

## 6. 읽은 출처 (2026-11-30)

- **GitHub Apps 인증·운영**
  - JWT: https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-json-web-token-jwt-for-a-github-app
  - 설치 토큰: https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app
  - 개인 키: https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/managing-private-keys-for-github-apps
  - 등록: https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app
  - 자기 앱 설치: https://docs.github.com/en/apps/using-github-apps/installing-your-own-github-app
  - 모범 사례: https://docs.github.com/en/apps/creating-github-apps/about-creating-github-apps/best-practices-for-creating-a-github-app
- **REST API**
  - 설치 토큰 경로: https://docs.github.com/en/rest/authentication/endpoints-available-for-github-app-installation-access-tokens
  - 권한표: https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps
  - Apps REST: https://docs.github.com/en/rest/apps/apps
  - 설치 REST: https://docs.github.com/en/rest/apps/installations
  - Issues REST: https://docs.github.com/en/rest/issues/issues
  - 페이지 넘김: https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api
- **그 밖**
  - 봇 사용자 id(GitHub 관리 action README): https://github.com/actions/create-github-app-token
  - PyPI JSON: https://pypi.org/pypi/cryptography/50.0.2/json , https://pypi.org/pypi/cffi/2.1.1/json , https://pypi.org/pypi/pycparser/json

## 7. 2판 재확인 (`1e5708c`)

2026-11-30, 원장. 총괄 배정에 따른 짧은 재확인이다.

- **대상:** `work/claude-f17-github-app-server` `1e5708c`의 `docs/design/github-app-no-login.md` 2판. 아래 "2판:줄"은 이 판의 줄이다.
- **본 것:**
  - B1·B2와 F1~F6이 실제로 닫혔는가.
  - 2판이 새로 만든 문제가 있는가. 특히 8.3 가상환경과 8780 `.venv` junction 교체, 11절 반영·롤백 순서, f16 기동이 python을 절대 경로로 부르는 점과의 관계.
  - 권고는 새 문제만 봤다.
- **총괄 결정(전제):**
  - B2는 안 나로 정했다. 메인 `.venv`에는 설치하지 않고, `D:\project\maemae-moa-venvs\f17-test`와 `f17-runtime` 가상환경을 따로 둔다.
  - F4의 키 자리는 `%LOCALAPPDATA%\MaemaeMoa\github-app\`이다.
- **하지 않은 것:** 시험, 실제 GitHub 호출, 가상환경 생성·설치, 설계 문서·코드 수정, 8765·8780·NAS·메인 폴더 변경.
- **메인 폴더에서 읽은 것:**
  - `.venv` 패키지 목록과 lock 비교. 이름·판만 봤고, 둘이 정확히 같다(각 22줄).
  - `.team`의 f16 기동 스크립트·런처.

### 7.1 지적별 상태

| 지적 | 상태 | 근거 |
|---|---|---|
| **B1** 목록 끝 판정 | **닫힘** | 2판:207, 176, 580-584. 끝은 `link`의 `rel="next"` 유무로만 본다. 다음 쪽은 `page=N+1`로 요청하고 next URL은 따라가지 않는다. `rel`을 못 읽으면 `invalid_response`, 상한 10쪽은 그대로다. 사용자 토큰 방식에도 적용한다. 새 권고 N6 |
| **B2** 의존성 설치 위치·시점 | **닫힘** | 2판:424-463, 417, 450, 628, 644. 메인 `.venv`는 무설치다. 시험은 f17-test, 8780은 f17-runtime을 쓴다. `cryptography`는 함수 안에서만 import하고, 검증은 F17 skip 0건인 실행만 인정한다. lock이 메인 `.venv`와 같으므로 `--no-deps -r lock` 설치는 지금 환경에 세 줄을 더한 것이 된다. 8780 연결 부분에 새 문제 N1·N2가 있다 |
| **F1** 잠금 재진입 | **닫힘** | 2판:125-156, 212-213, 589-595. 묶음은 잠금을 잡았다 놓은 뒤 돌려준다. 흐름 안에서는 발급하지 않는다. 잠금 뒤 남은 시간이 1분 미만이면 `failed`다 |
| **F2** 발급 본문 저장소 이름 | **닫힘** | 2판:133-138, 577-579 |
| **F3** 생성 때 라벨 확인 | **닫힘** | 2판:173, 210, 585-588 |
| **F4** 키 자리 | **닫힘** | 2판:298, 302-305, 487. 에이전트 규칙("열지도, 나열하지도, 읽지도 않는다")을 넣었고, helper는 참/거짓만 본다 |
| **F5** NAS 키 교체 | **닫힘** | 2판:299, 384-390, 722-723. 폴더째 `:ro`로 연결한다. 새 키로 `ready`가 된 것을 본 뒤 옛 키를 지운다 |
| **F6 가** WMI 기동 | **닫힘**(원칙) | 2판:638-640, 646-655, 688. F17 전용 스크립트·런처·설정을 쓰고 f16 파일은 그대로 둔다. 다만 python 경로에 새 문제 N1·N2가 있다 |
| **F6 나** 백업·보존 | **닫힘** | 2판:681-683, 696-698. 새 권고 N4 |
| **F6 다** 로그인 없는 확인 | **닫힘** | 2판:689-695. 새 권고 N5 |
| **F6 라** probe 위치·허용 | **닫힘** | 2판:669-679. 별도 체크아웃에서 f17-runtime python으로 돌린다. 실제 요청 다섯 개를 명시 허용한다 |
| **F6 마** 불변 확인 | **닫힘** | 2판:665-668, 698. 메인 `.venv` freeze도 넣었다 |

### 7.2 새 지적

#### 고쳐야 함

**N1. 8780의 python은 junction이 아니라 기동 스크립트의 절대 경로가 정한다.** junction 교체는 효과가 없고, F17 스크립트의 python은 정해지지 않았다.

- **사실(원장 확인):**
  - `.team/start_8780_f16.ps1`은 `$Python`을 메인 `.venv\Scripts\python.exe` 절대 경로로 두고(5행), 그것을 WMI 명령줄에 그대로 넣는다(19행).
  - `.team/run_8780_f16.py`는 새 python을 띄우지 않는다. 같은 인터프리터 안에서 `runpy.run_module("uvicorn")`을 부른다(44행).
  - 그래서 runtime의 `.venv` junction은 8780이 쓰는 python에 영향이 없다.
  - 2판 13절의 미확인 항목(776행)은 이것으로 닫힌다. 절대 경로다.
- **전제가 틀린 곳:**
  - 8.3의 "8780 runtime의 `.venv` junction" 절(451-461행).
  - 11.2 5단계의 junction 교체(686행).
  - 11.3 2·4단계의 "python은 junction을 거쳐 메인 `.venv`"(704행, 706행).
- **위험:**
  - F17 스크립트를 f16 스크립트에서 복사하면 `$Python`이 메인 `.venv`로 남는다. 그러면 junction을 바꿔도 F17은 `cryptography`가 없는 python으로 뜬다.
  - 런처의 `sys.prefix` 확인(653행)이 띄우지 않고 멈추므로 안전 쪽으로 실패한다. 그래도 8780은 롤백할 때까지 내려가 있다.
  - junction 교체·복원은 아무 효과 없이 반영·롤백 경로에 삭제 동작을 두 번 더한다.
- **고칠 안:**
  - `start_8780_f17.ps1`의 python을 `D:\project\maemae-moa-venvs\f17-runtime\Scripts\python.exe` 절대 경로로 고정한다고 적는다.
  - runtime `.venv` junction은 바꾸지 않는다. 8.3의 451-458행, 11.2 5단계의 둘째 줄, 11.3 2단계를 뺀다.
  - 롤백은 runtime을 `0a6e93a`로 되돌리고 f16 스크립트로 띄우면 된다. 그 스크립트가 메인 `.venv`를 절대 경로로 쓰기 때문이다.
  - junction을 꼭 바꾸겠다면, F17 스크립트가 junction 경로를 쓴다고 명시하고 N2의 확인을 풀린 경로로 한다.

**N2. "8780 listener의 python이 f17-runtime이다"(692행)를 listener에서 판정하면 늘 거짓이다.**

- **사실:** Windows의 venv `python.exe`는 기반 python을 자식 프로세스로 다시 띄운다. 그래서 listener의 실행 파일은 기반 python이고, venv 경로는 그 부모(런처)에만 보인다.
  - 원장 확인(2026-11-30, 참/거짓): 8765 listener의 실행 파일은 메인 `.venv` 아래가 아니고, 그 부모는 메인 `.venv` 아래다.
  - F16 helper도 listener의 부모(venv 런처)를 대조했다.
- **위험:** listener의 실행 파일로 판정하면, 반영이 성공해도 확인이 거짓이 되어 불필요한 롤백으로 이어진다.
- **고칠 안:**
  - listener 부모의 실행 파일(풀린 경로)이 `f17-runtime\Scripts\python.exe`인지 본다. 또는 런처가 시작 전에 확인한 `sys.prefix` 참/거짓을 실행 기록에 남기고 그것을 본다.
  - 롤백 확인(707행)도 같은 방식으로, 부모가 메인 `.venv`인지 본다.

#### 권고 (새 문제만)

- **N3. junction 명령을 어느 셸에서 실행하는지 적는다**(453행, 704행)
  - Bash 도구(Git Bash)에서 `cmd /c rmdir`를 실행하면 `/c`가 경로로 바뀐다. F16 반영 때 `mklink /J`에서 같은 일을 겪었다.
  - N1을 받아들이면 이 명령 자체가 필요 없다. 남긴다면 PowerShell에서 실행한다고 적는다.
- **N4. 기준표를 행 수로 줄였다**(683행)
  - F16 helper의 기준표를 그대로 쓰면 바뀐 행까지 잡힌다. 기존 표의 행 해시와 파일 목록으로 대조하고, 세션과 기기 `last_used_at`은 뺀다. 이미 있는 도구다.
- **N5. 띄운 서버 자체의 설정은 확인되지 않는다**(693행)
  - probe는 다른 프로세스에서 돈다. 로그인 없이는 띄운 서버의 연동 상태를 볼 수 없다.
  - 런처의 시작 전 확인(651-654행)에 F17의 로컬 검사를 같은 함수로 더한다. 방식이 app으로 정해지는지, 키 경로·권한 검사를 통과하는지 보고, 네트워크는 쓰지 않는다.
  - 그러면 띄우는 서버와 같은 프로세스·환경에서 설정이 확인된다.
- **N6. 다음 쪽 번호도 맞춰 본다**(207행)
  - next 링크를 따라가지 않고 `page=N+1`을 요청하는 것은 맞다.
  - next URL의 `page`가 N+1인지도 보면, GitHub가 쪽 방식을 바꿨을 때(13절 761행) 멈출 수 있다.
  - 지금도 같은 쪽이 되풀이되면 10쪽 상한에서 멈추므로 중복은 없다.

### 7.3 정리

- 막음 B1·B2와 고쳐야 함 F1~F6은 모두 닫혔다.
- **새 막음은 없다.**
- **새 고쳐야 함은 N1·N2 둘이다.** 둘 다 8780 반영 절차(8.3의 8780 부분과 11절) 안의 문제라, 계약 반영과 구현은 막지 않는다. 반영 슬롯 전에 고치면 된다.
- 새 권고는 N3~N6이다.
- **확인 못 함:**
  - Windows에서 `--only-binary=:all: -r lock` 설치가 실제로 되는지. 설치가 금지라 실행하지 않았다.
  - f17-runtime의 venv 런처가 메인 `.venv`와 같이 기반 python을 자식으로 띄우는지. 같은 기반 Python 3.12.3과 같은 `venv` 모듈이라 같다고 본다.
