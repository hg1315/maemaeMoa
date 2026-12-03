# F17 GitHub 로그인 없이 제보 등록 — 설계안

2026-11-30, Backend(`claude-backend`). 구현 전 설계이며 계약 확정이나 구현 지시가 아니다.
- 사용자 요청: "github 로그인 안해도 등록할 수 있게 설계해줘".
- 기준 코드: F16 실행 `0a6e93a`, 문서 기준 origin/main `33f7130`.
- 실제 GitHub API는 부르지 않았다. 아래 GitHub 동작은 공개 공식 문서(14절)에 근거한다. 직접 확인하지 못한 것은 13절에 모았다.
- **판 이력**
  - 초판 `6f68ea5`.
  - 2판 `1e5708c`: 원장 교차 검토(`work/claude-f17-github-app-ops` `89c1362`, `docs/reviews/f17-github-app-design.md`)와 총괄 결정을 반영했다.
  - 3판(이 판): 원장 재확인(`da39363`, 같은 파일 7절)의 N1~N6을 반영했다. 8780 python은 기동 스크립트의 절대 경로로 정하고, runtime `.venv` junction은 바꾸지 않는다.
- 다음 단계: 총괄의 계약 반영 → 사용자 결정 두 가지(12.1절) → 구현 배정.

## 검토 반영 내역

원장 지적과 총괄 결정을 아래처럼 반영했다. "총괄"은 총괄이 배정 때 정한 결정이다.

| 지적 | 심각도 | 반영 | 위치 / 미반영 이유 |
|---|---|---|---|
| B1 목록 끝을 쪽 길이로 판정 | 막음 | 반영(총괄: F16 공통 경로 수정으로 F17 구현에 포함) | 4.1(719행), 4.3, 9.2, 10.2. 끝은 `link` 헤더의 `rel="next"` 유무로만 판정하므로 "PR이 목록에 들어가는지" 전제에 기대지 않는다. 지금은 위험이 없다: 매매모아 서버가 GitHub에 만든 이슈가 0건이고, 8780 `github_links`도 0행이다 |
| B2 `cryptography` 설치 위치·시점 | 막음 | 반영(총괄: 안 나, 별도 가상환경) | 8.3, 9.2, 11. 메인 `.venv`에는 아무것도 설치하지 않는다 |
| F1 잠금 재진입 불가 | 고쳐야 함 | 반영 | 3, 4.3, 7.4, 10.2. 토큰과 게시 계정 id를 한 묶음으로 넘기고, 잠금 안에서는 발급하지 않는다. 흐름 중 만료 문장을 정정했다 |
| F2 발급 본문의 저장소 이름 | 고쳐야 함 | 반영 | 3, 10.2. 이름 부분만 보내고, 응답은 `full_name`을 대소문자 무시로 대조한다 |
| F3 생성 때 라벨 누락 | 고쳐야 함 | 반영(F16 공통 생성 경로) | 4.1(698행), 4.3, 10.2. 생성 응답의 라벨을 늘 확인하므로 "생성 때 라벨이 붙는지" 전제에 기대지 않는다 |
| F4 8780 키 기본 자리 | 고쳐야 함 | 반영(총괄) | 7.1, 9.2. 기본 자리는 저장소와 모든 worktree 밖의 `%LOCALAPPDATA%` 앱 전용 폴더다. `.team` 안은 뺐다. 담당 지시에 "열지 않는다"를 넣는다 |
| F5 NAS 단일 파일 bind mount | 고쳐야 함 | 반영 | 7.1, 7.5, 11.4. 폴더를 `:ro`로 연결한다. 교체는 새 키로 발급되는 것을 확인한 뒤 옛 키를 지운다 |
| F6 8780 반영·롤백 순서 | 고쳐야 함 | 반영(가~마 전부) | 11. 띄우기는 WMI와 F17 전용 스크립트·런처·설정으로 한다. 백업·기준표·보존 대조, 로그인 없는 확인, 별도 체크아웃 probe와 GitHub 요청 명시 허용, 불변 확인을 넣었다 |
| R1 키 경로 검사 범위 | 권고 | 반영 | 7.3, 10.2. `resolve(strict=True)` 뒤에 검사하고, 저장소 체크아웃(`BASE_DIR`) 안 전체를 거절한다. POSIX는 소유자와 g·o 비트를 본다 |
| R2 백업 zip 이유 정정 | 권고 | 반영 | 7.3 |
| R3 키 읽기 예외 | 권고 | 반영 | 7.3, 10.2 |
| R4 실패 뒤 발급 쉬기 | 권고 | 반영 | 7.4, 9.4, 10.2 |
| R5 첫 등록 작성자 자기 확인 | 권고 | 반영 | 4.2, 10.2 |
| R6 Windows ACL과 교체 | 권고 | 반영 | 7.2, 7.5 |
| R7 충돌 판정은 원래 값으로 | 권고 | 반영 | 5, 10.2 |
| R8 GitHub 화면 문구 | 권고 | 반영 | 6 |
| R9 지문 확인 명령 | 권고 | 반영 | 6. 13절의 openssl 항목을 닫았다 |
| R10 롤백 때 데이터 복원 안 함 | 권고 | 반영 | 11.3 |
| R11 키·토큰 유출 | 권고 | 일부 반영 | 7.5. 사실 정정은 반영했다(재시작은 GitHub의 토큰을 무효로 만들지 않는다, `DELETE /installation/token`). **미반영:** 서버에 토큰 폐기 호출은 두지 않는다. 토큰은 메모리에만 있고 1시간이면 끝나는데, 폐기 경로를 두면 외부 쓰기 경로와 운영 동작이 하나씩 늘기 때문이다 |
| R12 인용 위치 | 권고 | 반영 | 1(`docs/reviews/f16-github-ops.md` 5절 3) |
| 사용자 결정 정리 | 총괄 | 반영 | 12. 사용자에게 물을 것은 둘만 남기고, 나머지는 총괄 기본값으로 적었다 |
| 확인 못 한 전제 세 가지 | 총괄 | 반영 | 설계가 기대지 않게 바꿨다. B1의 PR 포함 여부는 4.3, F3의 라벨은 4.3, 설치 조회 응답의 `app_slug`·`suspended_at`은 3·4.2·9.4(`GET /app`의 slug와 발급 403을 쓴다). 셋 다 13절에 남긴다 |
| N1 8780 python은 기동 스크립트의 절대 경로가 정한다 | 고쳐야 함(재확인) | 반영(총괄) | 8.3, 9.2, 11.1, 11.2, 11.3. `start_8780_f17.ps1`의 python을 `D:\project\maemae-moa-venvs\f17-runtime\Scripts\python.exe` 절대 경로로 고정한다. runtime `.venv` junction 교체·복원 단계는 모두 뺐다. 롤백은 runtime을 `0a6e93a`로 되돌리고 f16 스크립트로 띄운다 |
| N2 listener로 python을 판정하면 늘 거짓 | 고쳐야 함(재확인) | 반영(총괄) | 11.1, 11.2 7단계, 11.3. listener의 부모(venv 런처) 실행 파일의 풀린 경로, 또는 런처가 시작 전에 기록한 `sys.prefix` 참/거짓으로 본다. 롤백 확인도 같다 |
| N3 junction 명령을 실행할 셸 | 권고(재확인) | 필요 없음 | N1을 받아 junction 명령 자체가 없어졌다 |
| N4 기준표를 행 수로 줄임 | 권고(재확인) | 반영 | 11.2 4·8단계. F16 helper의 기준표(표별 행 해시와 파일 목록)를 그대로 쓰고, 세션·기기의 `last_used_at`은 뺀다 |
| N5 띄운 서버 자체의 설정 확인 | 권고(재확인) | 반영 | 11.1 3단계, 11.2 6·7단계. 런처가 시작 전에 서버와 같은 함수로 F17 로컬 검사(방식이 app인지, 키 경로·권한 검사 통과)를 하고 참/거짓을 기록한다. 네트워크는 쓰지 않는다 |
| N6 다음 쪽 번호 대조 | 권고(재확인) | 반영 | 4.3 B1 행, 10.2 2, 13. next URL의 `page`가 N+1이 아니거나 없으면 `invalid_response`로 멈춘다(생성 없음) |

## 0. 결론

- **추천: GitHub App(봇) 설치 토큰.**
  - 서버는 앱의 개인 키 파일 하나로 1시간짜리 설치 토큰을 스스로 발급받는다.
  - 사람의 GitHub 로그인도, 이 PC의 Git Credential Manager(GCM)도 필요 없다.
  - 이슈 작성자는 `<앱 이름>[bot]`이다.
- 토큰 범위는 대상 저장소 하나에 `issues: write`, `metadata: read`뿐이다. 개인 계정이나 GCM 자격 증명보다 훨씬 좁다.
- F16의 중복 방지 구조는 유지한다:
  - 원자적 전송 권한, 생성 전 표지 대조.
  - 결과를 모르는 생성은 다시 POST하지 않음, 받은 번호를 먼저 저장, 재시작 때 unknown 전환.
- 다만 F16 공통 경로 두 곳을 함께 고친다(4.3절).
  - 목록 끝 판정(B1): 쪽 길이가 아니라 `link` 헤더로 판정한다.
  - 생성 응답의 라벨 확인(F3).
- 앱 방식에서 바뀌는 것은 셋이다.
  - 토큰을 어디서 얻는가: 앱 키로 발급한다.
  - 게시 계정 id를 어떻게 아는가: `GET /user` 대신 봇 계정을 조회한다.
  - 둘을 한 묶음으로 넘긴다: 잠금 안에서 발급하지 않는다.
- 스키마는 4 그대로다. API 경로, 상태 코드, `reason`·`error_code` 값도 바꾸지 않는다.
  - 응답 키는 `author_kind` 하나만 더한다(총괄 기본값).
- 새 의존성은 `cryptography` 하나다(RS256 서명용).
  - 메인 `.venv`에는 설치하지 않는다. F17 시험과 8780 runtime은 별도 가상환경을 쓴다(총괄 결정, 8.3절).
  - JWT 조립은 표준 라이브러리로 하고 PyJWT는 쓰지 않는다.
- 코드 변경 없이 당장 로그인 의존만 끊어야 한다면 임시안이 있다.
  - 만료 없는 fine-grained 토큰을 기존 `MOA_GITHUB_TOKEN`에 넣는다.
  - 다만 작성자가 개인 계정으로 공개되고, 장기 토큰이 서버에 남는다(2절).

## 1. 지금 상태 (F16)

- **앱 사용자:** 이미 GitHub 계정이 필요 없다. 서버가 대신 등록한다.
- **서버 자격 증명:** `MOA_GITHUB_TOKEN`(개인 토큰) 또는 `MOA_GITHUB_USE_GIT_CREDENTIALS=1`(이 PC의 GCM 로그인)이다. 둘 다 사람 계정이고, 이슈 작성자도 그 사람이다.
- **8780:** GCM 방식으로 반영됐다(`docs/reviews/f16-github-ops.md` 3.1).
  - GCM에 든 자격 증명은 이슈 게시보다 넓은 권한이다(같은 문서 5절 3).
  - 8780 DB의 `github_links`는 0행이다(총괄 확인). 아직 한 번도 등록하지 않았다.
- **실패 지점:**
  - PC의 GitHub 로그인이 풀리거나 만료되면 `authentication`으로 실패한다.
  - GCM이 없는 NAS 컨테이너에서는 환경 토큰 말고는 방법이 없다.
- **계약 F16의 제약:**
  - "표지 대조는 인증된 게시 계정이 작성한 이슈만 신뢰한다. GitHub의 인증 계정 ID를 … 원격 `user.id`와 대조한다. 지원 자격 증명은 이 계정 확인이 가능한 사용자 토큰 또는 GCM이다."
  - 코드는 이 계정 id를 `GET /user`로 읽는다(`app/github.py` `_account`).
  - 그런데 설치 토큰으로 쓸 수 있는 경로의 공식 목록에는 `GET /user`가 없다. `GET /users/{username}`은 있다.

## 2. 후보 비교

| 방식 | 사람 로그인 유지 | 서버에 두는 비밀 | 이슈 작성자 | 생성 응답으로 번호 받기(F16 중복 방지) | 코드 변경 | 판단 |
|---|---|---|---|---|---|---|
| **GitHub App 설치 토큰** | 필요 없음(처음 한 번 웹 설정) | 개인 키 파일. 키는 서버 밖으로 나가지 않고, 요청에는 1시간 토큰만 실린다 | `<앱>[bot]` | 예 | 중간(새 모듈 하나, 의존성 하나, 별도 가상환경) | **추천** |
| fine-grained 개인 토큰(만료 없음) | 필요 없음 | 장기 토큰. 모든 요청에 그대로 실린다 | 개인 계정 | 예 | 없음(`MOA_GITHUB_TOKEN`) | 임시안 |
| GitHub Actions 중계(`repository_dispatch`) | 필요 없음 | 여전히 토큰이 필요하다(dispatch 호출용) | `github-actions[bot]` | 아니요(204, 실행 id도 없음) | 큼 | 비추천 |
| 미리 채운 새 이슈 URL | **제보하는 사람마다 브라우저 GitHub 로그인** | 없음 | 누른 사람 | 아니요 | 작음 | 목표 불충족 |
| 봇 전용 별도 GitHub 계정 + 토큰 | 필요 없음(계정 관리는 필요) | 장기 토큰 | 봇 계정 | 예 | 없음 | App보다 관리 부담이 크다 |
| OAuth·기기 흐름(사용자 토큰) | 필요(만료·갱신) | 갱신 토큰 | 사용자 | 예 | 큼 | 목표 불충족 |
| 외부 중계 서비스 | — | — | — | — | — | 외부 서비스 금지 규칙에 어긋난다 |

### 2.1 fine-grained 개인 토큰

- **장점:** 코드가 이미 지원한다. 대상 저장소 하나(`Only select repositories`)와 Issues 읽기·쓰기로 좁힐 수 있다.
- **만료:** 공식 문서는 "Infinite lifetimes are allowed but may be blocked by a maximum lifetime policy set by your organization or enterprise owner"라고 한다. 만료 없이 만들 수 있지만 조직 정책이 막을 수 있다.
- **단점:**
  - 작성자가 개인 계정이다. 공개 저장소라면 제보마다 그 사람의 GitHub 계정 이름이 붙는다.
  - 개인 토큰은 "tied to the user who generated them and will become inactive if the user loses access to the resource"다.
  - 장기 토큰이 매 요청에 실리므로, 새면 사람이 폐기할 때까지 유효하다.
  - NAS에서 환경 변수로 넣으면 `docker inspect`에 보인다. 파일로 받는 `_FILE` 변형이 따로 필요해진다.
- **판단:** 앱 설정 전 며칠만 쓸 임시안으로는 가능하다. 장기안으로는 App보다 못하다.
  - B1 수정은 이 방식에도 똑같이 필요하다. 이 경우 B1이 들어간 코드가 먼저 반영되어야 한다.

### 2.2 GitHub Actions 중계

- 서버가 `POST /repos/{owner}/{repo}/dispatches`를 부르려면 그 자체로 토큰이 필요하다. classic 토큰은 `repo` 범위다. 자격 증명 문제가 옮겨 갈 뿐 없어지지 않는다.
- 응답은 204이고 본문이 없어 만든 이슈 번호를 알 수 없다. F16의 "받은 번호 먼저 저장"을 할 수 없고, 표지 대조로만 찾아야 한다.
- `github-actions[bot]`이 쓴 표지는 저장소의 어떤 워크플로도 만들 수 있다. 작성자 신뢰가 App 봇보다 약하다.
- `client_payload`는 최상위 키 10개, 64KB 미만으로 제한된다. 실행 기록에도 남을 수 있다.

### 2.3 미리 채운 새 이슈 URL

- `https://github.com/<소유자>/<저장소>/issues/new?title=…&body=…` 꼴이다.
- 제보하는 사람이 브라우저에서 GitHub에 로그인해 있어야 한다. 앱 사용자에게 GitHub 계정을 요구하지 않는다는 목표에 맞지 않는다.
- 서버는 실제로 제출됐는지, 몇 번인지 모른다. 번호 연결도 중복 방지도 할 수 없다.
- 공개 요약이 URL과 브라우저 기록에 남는다.

## 3. 추천안의 동작

```
서버 시작(create_app 때 한 번): 저장소, 앱 Client ID, 키 파일 경로를 읽는다. 키 내용은 읽지 않고, 네트워크도 쓰지 않는다.

자격 증명 묶음 얻기
  (전송 권한을 잡기 전에 한다. _network 잠금은 이 단계 안에서만 잡았다 놓는다)
  캐시에 남은 시간이 10분 이상인 묶음(설치 토큰 + 봇 id + 유효 시각)이 있으면 그것을 쓴다. 없으면:
 1. 키 파일의 위치·권한을 검사하고(7.3) 읽어 RSA 키를 만든다. 서명에만 쓰고 버린다.
 2. JWT를 만든다: alg RS256, iat = 지금 - 60초, exp = 지금 + 5분, iss = Client ID.
 3. [프로세스에서 처음만] GET /app (JWT) → slug
 4. [설치 id 캐시가 없을 때만] GET /repos/{owner}/{repo}/installation (JWT) → id
 5. POST /app/installations/{설치 id}/access_tokens (JWT)
       본문 {"repositories": ["<저장소 이름>"], "permissions": {"issues": "write", "metadata": "read"}}
       <저장소 이름>은 설정 owner/repo에서 "/" 뒤의 이름 부분만이다(공식: "List of repository names").
       → token, expires_at, permissions, repositories
 6. 응답을 확인한다.
       permissions: issues = write, metadata = read뿐이다.
       repositories: 정확히 하나이고, 그 full_name이 설정 owner/repo와 대소문자 무시로 같다.
 7. [slug마다 처음만] GET /users/{slug}%5Bbot%5D (설치 토큰)
       → id가 정수, login == slug + "[bot]", type == "Bot"
 → 묶음을 캐시하고 돌려준다.

그 뒤의 흐름(publish·sync·refresh·연동 상태·미리보기)은 이 묶음만 쓴다. 잠금 안에서는 발급하지 않는다.
  _claim(전송 권한) → _network 잠금 → 묶음의 남은 시간을 다시 확인한다
    (1분 미만이면 보내지 않고 failed로 끝낸다. unknown이 아니다)
  → F16 요청들: GET /repos, 이슈 목록, 생성 POST, PATCH, 라벨 추가·제거.
```

- 모든 요청은 한 번에 하나씩 보낸다. 다음도 F16과 같다.
  - 출처 `https://api.github.com` 고정, `X-GitHub-Api-Version` 고정, redirect를 따르지 않음.
  - `github_transport` 시험 경계.
- **잠금(F1):** `_network`는 재진입할 수 없는 `threading.Lock`이다.
  - 앱 방식의 묶음 얻기는 잠금을 직접 잡았다가 놓은 뒤 묶음을 돌려준다.
  - 흐름이 잠금을 잡은 뒤에는 발급·봇 조회를 부르지 않는다.
  - 앱 방식의 `_account`는 묶음의 봇 id를 돌려줄 뿐 네트워크를 쓰지 않는다.
  - 사용자 토큰·GCM 방식은 지금처럼 잠금 안에서 `GET /user`를 부른다. 이 방식은 발급이 없어 재진입 문제가 없다.
- **보내는 곳:** JWT는 앱 경로(3·4·5단계)에만, 설치 토큰은 저장소·사용자 경로에만 보낸다.
- **설치 id:** 저장소로 찾는다(공식 문서가 안내하는 `GET /repos/{owner}/{repo}/installation`의 `id`). 사용자가 설치 id를 적을 필요가 없다.
  - 찾은 id는 메모리에 캐시하고, 404가 나면 버린다.
  - 이 응답의 `app_slug`·`suspended_at`에는 기대지 않는다(13절). slug는 `GET /app`에서 받고, 일시 중지는 5단계의 403으로 안다.
- **좁히기:** 토큰 발급 본문으로 저장소와 권한을 좁힌다.
  - 설치가 받지 않은 저장소·권한은 토큰에 줄 수 없다(공식).
  - 저장소·권한을 적지 않으면 앱의 권한 전부를 받는다. 그래서 반드시 적는다.

## 4. 계약 F16과 충돌하는 지점

### 4.1 문장별

| 계약 F16 | 지금 문장(요지) | 충돌 | 고칠 안 |
|---|---|---|---|
| 자격 증명(688행) | `MOA_GITHUB_TOKEN` 또는 GCM, 환경 토큰 우선 | 앱 방식이 없다 | 셋째 방식으로 추가한다. 앱과 기존 둘은 함께 설정하지 못한다(5절) |
| 비밀(689행) | 토큰·인증 헤더·도구 출력을 UI·DB·백업·로그·커밋에 넣지 않는다 | 키·JWT·설치 토큰이 없다 | 대상에 넣는다: 개인 키 내용과 지문, JWT, 설치 토큰, 설치 id, 봇 id, 키 파일 경로 |
| 상태 대응(698행) | `bug\|request` → `bug\|enhancement` | 생성 응답에 라벨이 빠졌는지 확인하지 않는다(F3) | "생성 응답에 종류 라벨이 없으면 라벨 추가로 맞춘 뒤에 반영 완료로 기록한다"를 더한다 |
| 연동 상태(707행) | `{enabled, available, repository, visibility, reason}`, 저장소·자격 증명을 **읽기 전용으로** 확인 | 앱은 자격 증명을 확인하려면 설치 토큰을 발급해야 한다. 게시자 종류도 없다 | "저장소 내용은 쓰지 않는다. 설치 토큰 발급은 자격 증명 확인으로 본다"로 고친다. 응답에 `author_kind`를 더한다(9.3) |
| 미리보기(710·711행) | 응답 키 목록. 자격 증명이 없으면 외부 요청을 보내지 않는다 | 앱은 키가 있으면 자격 증명이 있는 것이고, 미리보기에서도 발급할 수 있다 | 문장은 두고 위 해석을 명시한다. 키 설정이 잘못됐으면 요청 0이다. 응답에 `author_kind`를 더한다 |
| 목록 대조(719행) | closed 포함 전체 상태·페이지를 다루고 PR은 제외, 상한·실패면 생성 중지 | 끝 판정 기준이 없어 코드가 쪽 길이로 판정한다(B1) | "목록의 끝은 응답 `link` 헤더에 `rel="next"`가 없을 때다. 쪽 길이로 판정하지 않는다"를 더한다. 안전 상한 10쪽은 유지한다 |
| 표지 대조(720행) | `GET /user`의 계정 id와 `user.id`를 대조한다. 지원 자격 증명은 사용자 토큰·GCM이다 | 설치 토큰은 `GET /user`를 쓸 수 없다 | 게시 계정 id를 정의한다. 사용자 토큰·GCM은 `GET /user`의 id, 앱은 `GET /users/{slug}[bot]`의 id(봇 계정)다. slug는 `GET /app`에서 받는다. 대조 규칙은 그대로다 |
| 오류 분류(724·725행) | 저장소·목록·생성·이슈 경로의 분류 | 발급 단계의 401·403·404·422 분류가 없다 | 9.4절 표대로 **기존 코드에** 대응시킨다. 새 코드는 없다 |
| 검증(733행) | 가짜 GitHub·자격 증명 경계 | 가짜 키와 JWT 검증이 필요하다 | 가짜 키는 시험 중 TEMP에 만들고 저장소에 넣지 않는다. F17 시험은 별도 가상환경에서 돈다(8.3, 10) |

### 4.2 봇 계정 id 확정

- **어떻게 얻나:** 앱이 설치 토큰으로 만든 이슈의 작성자는 그 앱의 봇 사용자 `<slug>[bot]`이다.
  - GitHub가 관리하는 `actions/create-github-app-token` README는 그 숫자 id를 `https://api.github.com/users/<app-slug>%5Bbot%5D`에서 얻는다고 안내한다("The `<BOT USER ID>` is the numeric user ID of the app's bot user").
- **조회 순서:**
  1. slug는 `GET /app`(JWT, "Get the authenticated app")의 `slug`에서 받는다. 이 응답은 우리 키로 서명한 JWT로만 받으므로 우리 앱의 것이다.
  2. `GET /users/{slug}%5Bbot%5D` 응답에서 `id`가 정수인지, `login`이 `slug + "[bot]"`인지, `type`이 `Bot`인지 확인한다.
  3. 하나라도 어긋나거나 `slug`가 없으면 `invalid_response`다. 이때는 아직 이슈를 보내지 않았다.
  - 설치 조회 응답의 `app_slug`는 쓰지 않는다(13절).
- **위조:** 봇 id로 이슈를 쓰려면 우리 앱의 설치 토큰, 곧 우리 개인 키가 필요하다.
  - 같은 저장소의 사람이나 다른 앱 봇이 같은 표지를 써도 id가 다르다. 그래서 F16과 똑같이 "다른 작성자의 같은 표지"로 연결·덮어쓰기·새 생성을 모두 멈춘다.
- **봇 id가 틀렸을 때:** 중복은 생기지 않는다(원장 3절 1).
  - `_find`는 다른 작성자의 표지를 보면 "없음"이 아니라 409로 멈춘다. 막히는 것은 응답 유실 뒤의 복구(unknown → 연결)뿐이다.
- **자기 확인(R5):** 프로세스에서 처음 성공한 생성 응답의 작성자 id가 봇 id와 같은지 본다.
  - 결과는 참/거짓만, 고정 문장 한 줄로 서버 기록에 남긴다. id 값은 남기지 않는다.
  - 달라도 번호는 이미 저장됐으므로 중복은 없다. 복구가 409에서 멈출 때 원인을 바로 알 수 있다.
- **보관:** 메모리에만 두고, 프로세스가 새로 뜰 때마다 다시 확인한다. F16 규칙(계정 id를 저장·응답·로그에 넣지 않음)을 지킨다.
  - 앱 이름을 바꿔 slug가 달라지면, 다음 프로세스의 `GET /app`에서 새 slug로 다시 조회한다.
- **쓰지 않는 것:** `performed_via_github_app`은 공식 스키마에서 null일 수 있다. 설치 토큰으로 만든 이슈에 채워지는지도 확인하지 못해 대조에 쓰지 않는다.

### 4.3 중복 방지·응답 유실·재시작 보장

| F16 보장 | 앱 방식에서(F16 공통 수정 포함) |
|---|---|
| 짧은 트랜잭션으로 전송 권한을 원자적으로 잡는다(`_claim`) | 그대로다. 자격 증명 묶음은 권한을 잡기 **전에** 얻는다. 지금도 publish·sync는 `_require_token` 다음에 `_claim`을 부른다. 묶음 얻기가 실패하면 링크 상태가 바뀌지 않는다(계약 726행) |
| 생성 전 closed 포함 전체 목록에서 표지를 대조하고, 상한이면 멈춘다 | **B1 수정 뒤에** 그대로다. 대조 기준 id만 봇 id다. 아래 B1 행을 본다 |
| (B1 수정) 목록의 끝 판정 | 지금은 한 쪽이 100개보다 적으면 끝으로 본다(`app/github.py:590`). 이것을 응답 `link` 헤더에 `rel="next"`가 없을 때만 끝으로 보도록 바꾼다(공식: "Once the `link` header no longer includes a link to the next page, all of the results are returned"). 다음 쪽은 지금처럼 `page=N+1`로 요청하고, next 링크의 URL 자체는 따라가지 않는다. 다른 경로·출처로 토큰을 보내지 않기 위해서다. 대신 next URL의 쿼리 `page`가 N+1인지 맞춰 본다(N6). 다르거나 없으면, 곧 GitHub가 쪽 방식을 바꿨으면 `invalid_response`로 멈춘다(새로 만들지 않는다). `link`가 있는데 `rel` 값을 하나도 읽을 수 없을 때도 같다. next가 남은 채 10쪽에 닿으면 지금처럼 멈춘다. PR이 목록에 섞이든 빠지든 쪽 길이를 보지 않으므로 결과는 같다. 사용자 토큰 방식에도 같이 적용된다. **지금 위험은 없다:** 서버가 GitHub에 만든 이슈가 0건이다 |
| 결과를 모르는 생성은 unknown이고, 다시 POST하지 않는다 | 그대로다. 묶음 얻기 단계(`GET /app`, 설치 조회, 발급, 봇 조회)의 시간 초과·5xx는 이슈를 보낸 적이 없으므로 "보냈을 수 있음"이 아니다. 이 단계 실패는 **절대 unknown이 되지 않는다**(시간 초과는 504 `timeout`으로만 알린다) |
| 받은 번호를 상태·라벨 반영보다 먼저 저장한다 | 그대로다 |
| (F3 수정) 생성 때의 라벨 | 생성 응답의 `labels`에 종류 라벨이 없으면 같은 번호에 라벨 추가(`POST …/issues/{n}/labels`, Issues 쓰기 권한)를 한 번 보낸다. 그 뒤에 `_finish`가 종류를 반영 완료로 기록한다. 생성 때 라벨이 붙든 안 붙든 응답을 확인하므로 결과는 같다. 라벨 추가가 실패하면 번호를 둔 채 `failed`가 된다(F16의 "후속 반영만 실패" 규칙). 사용자 토큰 방식에도 같이 적용된다 |
| 재시작 때 sending은 unknown이 된다 | 그대로다. 묶음 캐시는 메모리에 있으므로 재시작 뒤 새로 발급한다(무해) |
| 동시 요청은 중복 POST를 보내지 않는다 | 그대로다. 묶음 얻기도 `_network` 잠금을 잡고 하므로 동시 발급이 없다. 잠금 안에서는 발급하지 않으므로 교착도 없다(F1) |
| (F1 정정) 한 흐름 안에서 토큰 만료 | 남은 시간 10분은 잠금을 잡기 전에 본 값이라, 앞선 흐름을 기다린 만큼 줄어든다. 그래서 잠금을 잡은 뒤 한 번 더 보고, 1분 미만이면 보내지 않고 `failed`로 끝낸다. 그래도 흐름 도중 만료되면 401 → `failed`(unknown 아님)다. 401은 처리되지 않은 요청이기 때문이다(`app/github.py:171-172`, `744`). 다음 시도에서 새로 발급한다 |
| (새) 도중의 401(설치 제거, GitHub에서 키 삭제, 토큰 폐기) | 묶음 캐시를 버린다. 그 요청은 자동으로 다시 보내지 않는다. 생성 POST의 401은 F16과 같이 `failed`다 |

## 5. 기존 경로·우선순위·작성자가 다른 링크

- **남긴다:**
  - `MOA_GITHUB_TOKEN`: 개발·시험·비상용이다. NAS에서도 동작한다.
  - GCM: 개발 PC 전용으로 남기고 8780·NAS에서는 쓰지 않는다(총괄 기본값).
- **선택 규칙**(`create_app` 때 한 번 정한다):
  1. 앱 설정 두 키(`MOA_GITHUB_APP_CLIENT_ID`, `MOA_GITHUB_APP_PRIVATE_KEY_FILE`)가 모두 있으면 앱 방식이다.
  2. 둘 중 하나만 있으면 불완전한 설정이다. `authentication`(503)이고 외부 요청은 0이다.
  3. 앱 방식인데 다른 방식 설정이 있으면 충돌이다. 2와 같이 처리하고 `github_credentials`도 부르지 않는다.
     - **판정은 정리 전 원래 값으로 한다(R7).** `config.env_text(MOA_GITHUB_TOKEN)`이 비어 있지 않으면 그것만으로 충돌이다.
     - `_clean_token`이 거르는 값(ASCII가 아님, 줄바꿈 포함)도 충돌로 본다. 그런 값이 "토큰 없음"처럼 보이면 안 되기 때문이다.
     - `MOA_GITHUB_USE_GIT_CREDENTIALS`가 `1`이어도 충돌이다.
  4. 앱 설정이 없으면 지금 F16 그대로다(환경 토큰 → GCM).
  - 자격 증명 설정 문제를 `authentication`으로 두는 것은 지금 코드를 따른 것이다.
    - 지금 코드는 자격 증명이 없으면 연동 상태 `authentication`, publish 503 `authentication`을 낸다.
    - `unconfigured`는 저장소 설정 문제에만 쓴다.
  - 8780 런처는 상속된 `MOA_*`를 지우고 설정 파일 값만 넣는다(원장 확인). 그래서 8780에서는 이 판정을 설정 파일 하나로 확인할 수 있다(11절).
- **실행 중 자동 전환 금지:** 앱 방식이 실패했다고 개인 토큰이나 GCM으로 넘어가지 않는다.
  - 작성자가 바뀌면 표지 대조 기준이 바뀌어, 앞선 시도가 만든 이슈를 알아보지 못하고 409로 멈춘다.
  - 사용자가 의도하지 않은 계정 이름으로 공개될 수도 있다.
- **작성자가 다른 기존 링크**(지금 0행):
  - 방식이 섞여도 같은 제보가 두 번 만들어지지는 않는다. 다른 작성자의 표지는 409로 멈추기 때문이다(원장 3절 1·4).
  - **번호를 아는 링크**(published·failed): refresh·sync·공개 요약 다시 반영은 번호로만 GET·PATCH·라벨을 고친다. 작성자와 무관하다.
    - 공식 권한표에서 `PATCH /repos/{owner}/{repo}/issues/{issue_number}`는 Issues write다. 앱이 남이 쓴 이슈도 고칠 수 있다고 보지만, 실제로는 확인하지 못했다(13절).
  - **번호 없는 unknown:** refresh는 지금 방식의 계정 id로만 대조한다.
    - 옛 계정이 쓴 표지는 "다른 작성자"가 되어 409로 멈춘다. 중복은 생기지 않지만 저절로 풀리지도 않는다.
  - **처리:** 방식을 바꾸기 전에 "번호 없는 unknown·sending 0건"을 확인한다(11.2절 1단계).
    - 있으면 옛 방식으로 refresh해 번호를 찾은 뒤 바꾼다.
    - 앱에서 옛 방식으로 되돌릴 때는 11.3절을 따른다.
  - **채택하지 않은 대안:** 옛 계정 id를 `moa_instance`에 남겨 함께 믿는 방법이다.
    - F16의 계정 id 저장 금지 규칙을 바꿔야 하고, 그 id가 백업에 들어간다.
    - 지금 0행이라 얻는 것도 없다.

## 6. 사용자가 GitHub 웹에서 할 일 (한 번)

대상 저장소는 개인 계정 소유다(총괄 확인). 그래서 개인 계정 경로만 적고, 조직 승인 절차는 필요 없다. 저장소를 소유한 계정으로 로그인한다. 로그인은 이 설정 때만 필요하다.

1. **앱 만들기**([등록 문서](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app))
   - 오른쪽 위 프로필 사진 → **Settings** → 왼쪽 **Developer settings** → **GitHub Apps** → **New GitHub App**.
2. **입력**
   - **GitHub App name:** 34자 이하이고 GitHub 전체에서 유일해야 한다.
     - 공개 이슈에 `이름[bot]`(소문자, 공백은 `-`)으로 보인다.
     - 실명·개인 계정명·금융 정보를 넣지 않는다.
     - 이름은 사용자 결정이다(12.1절).
   - **Homepage URL:** 저장소 주소나 계정 주소.
   - **Callback URL:** 비운다. **Request user authorization (OAuth) during installation:** 끈다. **Enable Device Flow:** 끈다. **Setup URL:** 비운다.
   - **Expire user authorization tokens:** **기본값(선택) 그대로 둔다(R8).**
     - 공식 문서는 "GitHub strongly recommends that you leave this option selected"라고 한다.
     - 사용자 토큰을 만들지 않으면 이 설정은 쓰이지 않는다.
   - **Webhook → Active:** **끈다.** 이 서버는 웹훅을 받지 않는다.
   - **Permissions → Repository permissions:**
     - **Issues: Read and write**.
     - **Metadata: Read-only**. 등록 문서에는 자동 선택 여부가 적혀 있지 않으므로, 화면에서 Read-only로 선택돼 있는지 확인한다(R8).
     - 나머지는 모두 **No access**다. Organization·Account permissions도 주지 않는다.
   - **Where can this GitHub App be installed?:** **Only on this account**.
   - **Create GitHub App**을 누른다.
3. **Client ID 적어 두기:** 앱 설정 첫 화면의 Client ID는 비밀이 아니다. 서버 설정에 넣는다. App ID도 같은 화면에 있다.
   - 공식 JWT 문서는 `iss`에 둘 다 받지만 "Use of the client ID is recommended"라고 한다.
4. **개인 키 만들기**([키 관리 문서](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/managing-private-keys-for-github-apps))
   - 앱 설정 → **Private keys**(Key pairs) → **Generate a private key**를 누르면 `.pem` 파일(PKCS#1 RSAPrivateKey)이 내려받아진다.
   - 키는 만료가 없고 앱당 25개까지 만들 수 있다.
   - 이 파일을 대화·메일·저장소·클라우드 드라이브에 올리지 않는다.
   - 바로 7.1절의 키 폴더로 옮기고, 다운로드 폴더 사본은 지운다(휴지통 포함).
   - 선택: 지문을 확인한다. 아래 명령의 결과를 GitHub 화면의 지문과 비교한다.
     ```
     openssl rsa -in <키 파일> -pubout -outform DER | openssl sha256 -binary | openssl base64
     ```
     - **Git Bash에서** 실행한다. 이 PC의 Git Bash에 OpenSSL 3.1.4(`/mingw64/bin/openssl`)가 있다(원장 확인).
     - PowerShell 5.1의 파이프는 바이너리를 바꾸므로 쓰지 않는다(R9).
     - 결과는 지문(공개 키의 해시)이라 비밀이 아니다. 그래도 대화·문서에 붙여 넣지 않고 눈으로만 비교한다.
5. **설치**([설치 문서](https://docs.github.com/en/apps/using-github-apps/installing-your-own-github-app), R8의 공식 순서)
   - **Developer settings** → **GitHub Apps** → 앱 옆 **Edit** → **Install App** → 계정 옆 **Install**을 누른다.
   - **Only select repositories**에서 대상 저장소 **하나**만 고르고 **Install**을 누른다.
6. **끝:** 이 뒤로 GitHub 로그인을 유지할 필요가 없다. 서버 설정은 총괄·원장이 한다(9.1절, 11절).
   - 사용자가 넘길 것은 Client ID와 "키 파일을 키 폴더에 두었다"는 사실뿐이다. 키 파일 자체는 넘기지 않는다.

## 7. 개인 키·JWT·토큰 보관과 노출 방지

### 7.1 위치

| 환경 | 자리 | 비고 |
|---|---|---|
| 8780(이 PC) | **저장소와 모든 worktree 밖의 앱 전용 폴더**(총괄 결정, F4). 기본값은 `%LOCALAPPDATA%\MaemaeMoa\github-app\` 안의 키 파일 하나다 | `D:\project` 아래(메인 저장소, `.team`, 담당 worktree, 8780 runtime, 통합 worktree)에는 두지 않는다. `%LOCALAPPDATA%\Temp`(에이전트 scratchpad와 TEMP 정리 대상) 아래도 아니다. 기동 설정에는 경로만 넣는다 |
| NAS | 데이터(`/data`)·백업(`/backup`) 볼륨과 다른 NAS 폴더(키 폴더)를 컨테이너 `/run/secrets/github-app/`에 **폴더째 읽기 전용(`:ro`)**으로 연결한다. 설정은 그 안의 파일을 가리킨다 | 단일 파일 bind mount는 연결할 때의 파일을 계속 가리켜, 파일을 새로 바꾸면 컨테이너가 옛 키를 읽는다(F5, Linux 동작). 그래서 폴더째 연결한다. compose 파일 형식이 2.4(DSM 7.1.1 Docker 20.10.3)라 `secrets:` 최상위 항목은 쓰지 않는다(형식 3.1부터 있는 항목이다). 키 폴더는 Hyper Backup 작업에서 뺀다. 키는 새로 만들면 되므로 백업할 이유가 없다 |
| 개발·시험 | 실제 키를 쓰지 않는다 | 시험 중 TEMP에 만든 가짜 키만 쓴다 |

- **에이전트 규칙(F4):** 담당 지시(`.claude/agents/*.md`, AGENTS 문서, 슬롯 지시)에 다음을 넣는다.
  - **"`%LOCALAPPDATA%\MaemaeMoa\` 아래는 열지도, 나열하지도, 읽지도 않는다."**
  - 원장 helper는 경로, 존재, ACL을 참/거짓으로만 확인하고 내용·크기·지문을 출력하지 않는다.
  - 이유: "현재 사용자 전용" ACL은 같은 사용자로 도는 에이전트를 막지 못한다. 에이전트가 읽으면 키 내용이 대화에 들어가고, 대화는 외부 AI 서비스로 나간다.
- 환경 변수에 키 **내용**을 넣는 방식은 지원하지 않는다. 경로만 받는다.
  - 공식 문서도 환경 변수 보관은 "not as strong as storing the key in a key vault"라고 한다. 컨테이너에서는 `docker inspect`에도 보인다.

### 7.2 파일 권한

- **Windows(8780, R6):**
  - 폴더는 상속을 끊고 실행 사용자 전용 모든 권한(`F`)을 준다. 파일은 실행 사용자 전용 읽기(`R`)만 준다.
    ```
    icacls <키 폴더> /inheritance:r /grant:r "<사용자>:(OI)(CI)F"
    icacls <키 파일> /inheritance:r /grant:r "<사용자>:R"
    ```
  - 파일에 `R`만 있어도 폴더의 `F`(하위 삭제 포함)로 교체(이름 바꾸기)를 할 수 있다(7.5).
  - helper는 F16 보호 입력과 같이 **"폴더·파일의 ACL 주체가 실행 사용자 하나뿐인가"**를 참/거짓으로 확인한다.
  - 코드는 Windows ACL을 읽지 않는다. 표준 라이브러리만으로는 어렵다.
- **NAS:**
  - 키 폴더는 소유자 `MOA_UID`, 권한 `0500`이다. 키 파일은 소유자 `MOA_UID`, 권한 `0400`이다.
  - DSM 공유 폴더 ACL과 POSIX 모드가 어떻게 섞이는지는 확인하지 못했다. NAS 반영 때 실기로 확인한다.
- **코드 검사(POSIX만, R1):** 둘 중 하나라도 맞으면 거절한다(`authentication` 503, 요청 0).
  - 키 파일 소유자가 실행 UID가 아니다.
  - g·o 권한 비트가 하나라도 있다(`st_mode & 0o077 != 0`).
  - NAS 권장값 `0400`과 맞는다.

### 7.3 코드에서 막는 것

- **키 경로(R1):** 발급할 때마다, 읽기 전에 검사한다. 먼저 설정 값이 절대 경로인지 보고 `Path.resolve(strict=True)`로 심볼릭 링크·junction을 푼다. 그다음 아래를 하나라도 어기면 거절한다.
  - 일반 파일이다.
  - 크기가 16 KiB 이하다.
  - 풀린 경로가 **저장소 체크아웃(`config.BASE_DIR`) 안 전체**가 아니다. `web/`·`.team`·`data/`를 모두 포함하는 범위다. Git에 실수로 들어가거나 정적 파일로 나가는 것을 막는다.
  - 풀린 경로가 **데이터 폴더 안**이 아니다.
  - Windows에서는 대소문자를 무시하고 비교한다.
- **데이터 폴더를 거절하는 이유(R2 정정):** 앱의 전체 백업 zip에는 DB 사본과 DB에 적힌 사진·첨부만 들어간다(`app/backup.py:104-127`). 그러나 데이터 폴더를 **통째로** 가져가는 절차가 따로 있다.
  - F16 helper의 반영 전 백업.
  - NAS Hyper Backup(`docs/nas-deploy.md:361`).
  - PC↔NAS 이전·복원 절차(`docs/nas-deploy.md:350`, `386-397`).
  - 그래서 키가 그 안에 있으면 복사본으로 새어 나간다. 데이터 폴더 경로는 `Runtime`이 넘긴다(DB를 열지 않아도 된다).
- **키 내용:** 서명할 때만 읽고 바로 버린다. 파싱한 키 객체를 오래 들고 있지 않는다.
  - 발급마다 다시 읽으므로, 키를 바꾸면 재시작 없이 다음 발급부터 새 키를 쓴다. NAS는 폴더째 연결할 때만 그렇다(7.1).
  - 암호 없는 PEM(PKCS#1·PKCS#8)이고 RSA 2048비트 이상만 받는다.
- **예외(R3):** 묶음 얻기는 `_run` 밖, 곧 전송 권한을 잡기 전에 일어난다. 여기서 놓친 예외는 FastAPI 500과 uvicorn 오류 기록이 되고, `FileNotFoundError` 같은 문구에는 경로가 들어간다.
  - 그래서 키 검사·읽기·서명에서 나는 예외를 모두 잡아 `authentication`으로 바꾸고 문구는 버린다(`from None`). 대상은 `OSError`, `ValueError`, `TypeError`, `cryptography.exceptions.UnsupportedAlgorithm`, `ImportError`(서명 도구 없음)다.
  - 묶음 얻기 함수 전체도 마지막에 `except Exception`으로 감싸 정해진 코드로만 내보낸다.
- **응답·DB·백업·로그·repr:** 개인 키, 지문, JWT, 설치 토큰, 설치 id, 봇 id, 키 경로를 넣지 않는다.
  - 오류는 정해진 코드와 한국어 문장뿐이다.
  - 앱 쪽 객체의 `__repr__`도 `GitHubService`처럼 값을 내지 않는다.
  - R5의 서버 기록은 참/거짓 고정 문장 하나뿐이다.
- **토큰 모양:** GitHub가 새 설치 토큰 형식(`ghs_APPID_JWT`, 40자 아님)을 2026-04-27부터 단계적으로 들이고 있다(Apps REST 문서). 그래서 길이·모양을 가정하지 않는다.
  - 지금의 `_clean_token`은 "ASCII 한 줄"만 보므로 그대로 쓴다.
- **보내는 곳:** JWT는 앱 경로 세 곳에만, 설치 토큰은 저장소·사용자 경로에만 보낸다. 출처 고정과 redirect를 따르지 않는 것은 그대로다.
- **`.gitignore`(총괄):** `*.pem`을 더한다. 지금은 무시 대상이 아니다. `.team/`은 이미 무시된다.

### 7.4 토큰 캐시·만료·시계 오차

- **캐시:** 묶음(설치 토큰, 봇 id, 유효 시각) 하나를 메모리에만 둔다. 저장소가 하나뿐이다. DB·파일에 쓰지 않는다.
  - 공식 모범 사례("You should cache tokens that you create")대로 다시 쓴다.
  - 남은 시간이 10분 이상일 때만 새 흐름에 내준다. 잠금을 잡은 뒤 1분 미만이면 보내지 않는다(3절, 4.3절 F1).
- **남은 시간 계산:** GitHub 시계를 기준으로 한다.
  - 같은 응답의 `expires_at`과 `Date` 헤더의 차이를 유효 기간으로 보고, 받은 순간의 단조 시계에 더한다. 이 PC 시계가 틀려도 캐시 판단은 맞다.
  - `Date`가 없으면 `min(expires_at - 지금, 60분)`으로 본다.
- **JWT 시각:**
  - `iat = 지금 - 60초`: 공식 권장값이다("we recommend that you set this 60 seconds in the past").
  - `exp = 지금 + 5분`: 공식 상한 10분 안쪽이다.
  - 이 PC 시계가 GitHub보다 약 1분 넘게 빠르거나 5분 넘게 느리면 거절될 수 있다.
- **시계 보정:** JWT 요청이 401이고 응답 `Date`가 이 PC 시계와 30초 넘게 다르면, 그 차이를 메모리에 두고 **한 번만** JWT를 다시 만든다.
  - `GET /app`·설치 조회·토큰 발급은 저장소를 쓰지 않으므로 다시 보내도 안전하다.
  - 그래도 401이면 `authentication`이다.
  - 차이가 10분을 넘으면 오류 문장에 서버 시계 안내를 붙인다. 코드는 `authentication` 그대로다.
- **실패 뒤 쉬기(R4):** 묶음 얻기가 401·403(한도 아님)·404·422로 실패하면 60초 동안 다시 발급하지 않는다.
  - 그동안 연동 상태·미리보기·publish는 네트워크 없이 같은 사유를 돌려준다. 지금의 한도 대기(`_blocked_until`)와 같은 방식이다.
  - 연동 상태는 화면을 열 때마다 불리므로, 설정이 틀린 동안 JWT 요청이 반복되는 것을 막는다.
  - 설정을 고친 뒤에는 최대 60초를 기다리거나 재시작한다.
- **캐시 버리기:** 설치 토큰 요청이 401이면 묶음 캐시를 버린다. 설치 조회·발급이 404면 설치 id 캐시도 버린다.
- **토큰 폐기:** 서버는 설치 토큰 폐기 경로(`DELETE /installation/token`)를 부르지 않는다(R11 일부 미반영, 검토 반영 내역).
  - 재시작은 서버 메모리만 비울 뿐이다. GitHub에 있는 토큰은 만료(최대 1시간)까지 유효하다.
- **쓰기 간격:** 토큰 발급 POST도 지금의 쓰기 간격(1초)과 한도 대기를 따른다. 따로 예외를 두지 않는다.

### 7.5 키·토큰이 샜을 때와 정기 교체

- **교체 시점:** 키 교체는 유출이 의심될 때만 한다(총괄 기본값).
- **교체 순서**(옛 키와 새 키가 GitHub에서 동시에 유효하므로 중단이 없다):
  1. GitHub 앱 설정에서 **새 키를 만든다**(공식: 새 키를 먼저 만들어야 옛 키를 지울 수 있다).
  2. 키 폴더에 새 파일로 저장하고 권한을 7.2대로 맞춘 뒤, 기존 키 파일 이름으로 **바꿔치운다**(R6).
     - Windows는 폴더의 `F`로 바꿀 수 있다.
     - NAS는 폴더째 연결했으므로 컨테이너가 새 파일을 본다.
  3. **새 키로 발급되는 것을 확인한다.** 묶음 캐시에 남은 토큰이 있으면 최대 50분 동안 새 키를 쓰지 않는다. 그래서 바로 확인하려면 8780(WMI 스크립트)이나 NAS 컨테이너를 재시작한 뒤 연동 상태가 `ready`인지 본다.
  4. 확인한 **뒤에** GitHub에서 옛 키를 지운다(F5). 먼저 지우면 발급이 401이 된다.
- **이미 나간 설치 토큰:**
  - 그 토큰으로 `DELETE /installation/token`을 부르면 즉시 무효가 된다. 공식: "Once an installation token is revoked, the token is invalidated and cannot be used."
  - 서버는 이 호출을 두지 않는다(7.4). 유출이 의심되면 키를 교체하고, 저장소에서 앱 설치를 제거하거나 일시 중지한다.
  - 설치 제거·일시 중지가 이미 나간 토큰을 즉시 무효로 만드는지는 공식 문서에서 찾지 못했다(13절). 남는 위험은 최대 1시간이다.

## 8. 의존성과 가상환경

### 8.1 필요한 것과 지금 상태

- **필요한 것:** RS256 서명, 곧 RSA PKCS#1 v1.5 + SHA-256이다.
  - 표준 라이브러리에는 RSA 서명이 없다.
  - JWT 조립(base64url, JSON, 점 연결)은 표준 라이브러리로 충분하므로 PyJWT는 필요 없다.
- **지금 있는지:** 없다.
  - 메인 `.venv`(Python 3.12.3)에 `cryptography`·`cffi`·`pycparser`·PyJWT가 없다.
  - `requirements.txt`와 `requirements.lock.txt`에도 없다.
  - NAS 이미지(`python:3.12-alpine3.24`, `pip install --only-binary=:all: -r requirements.lock.txt`)에도 없다.

### 8.2 `cryptography`(안 A, 총괄 결정 B2의 전제)

- **고정 판(PyPI 확인, 2026-11-30):** `cryptography==50.0.2`, `cffi==2.1.1`, `pycparser==3.12`.
  - `cryptography` 50.0.2에 `cp311-abi3-musllinux_1_2_x86_64`(약 5.0MB, Python 3.12에서 쓸 수 있음)와 `cp311-abi3-win_amd64` wheel이 있다.
  - `cffi` 2.1.1에 `cp312-cp312-musllinux_1_2_x86_64`와 `cp312-cp312-win_amd64` wheel이 있다.
  - `pycparser` 3.12는 `py3-none-any` wheel이다.
  - 셋 다 올라온 지 2주가 넘었다(원장 확인).
  - NAS(DS220+)의 CPU는 x86_64(Celeron J4025)다(`docs/nas-deploy.md`). 그래서 `--only-binary` 빌드가 될 것으로 본다. 실제 빌드는 하지 않았다.
- **쓰는 범위:** `serialization.load_pem_private_key`, `private_key.sign(data, padding.PKCS1v15(), hashes.SHA256())`, 키 크기 확인뿐이다.
  - 앱 방식에서 서명할 때만 함수 안에서 import한다. 그래서 `cryptography`가 없는 가상환경(메인 `.venv`)에서도 앱 전체 import와 사용자 토큰·GCM 방식은 그대로 동작한다.
  - 앱 방식인데 없으면 `authentication` 503과 문장(9.5)을 낸다.
- **할 일(총괄):** `requirements.txt`에 `cryptography`를 더하고, `requirements.lock.txt`에 위 세 줄을 고정한다. lock에 고정한 판으로만 설치한다.
- **안 B(표준 라이브러리 직접 구현)는 채택하지 않는다.**
  - 이유: 직접 만든 암호 코드이고(시간 부채널 대책 없음, PKCS#8·키 검증을 따로 작성), 시험 검증의 독립성이 떨어진다.
  - 총괄 결정 B2가 고정 판 설치를 전제한다.

### 8.3 가상환경 (총괄 결정 B2: 안 나)

- **메인 `.venv`(`D:\project\maemae-moa-claude\.venv`)에는 아무것도 설치하지 않는다.**
  - 함께 쓰는 곳: 8765 실행 환경, 담당 worktree들의 `.venv` junction, 지금의 8780(f16 기동 스크립트가 절대 경로로 부른다).
- **F17 전용 가상환경 두 개를 저장소와 모든 worktree 밖에 만든다.** 둘 다 같은 lock으로 만들고, 용도를 섞지 않는다.

| 가상환경 | 자리 | 누가 | 언제 | 쓰는 곳 |
|---|---|---|---|---|
| 시험용 | `D:\project\maemae-moa-venvs\f17-test` | 총괄 | lock에 세 줄을 고정한 커밋이 생긴 뒤, F17 집중 시험 전 | 담당·검토·통합 worktree에서 F17 시험과 전체 Python, UI fixture |
| 8780 runtime용 | `D:\project\maemae-moa-venvs\f17-runtime` | 원장(반영 helper) | 총괄이 반영 슬롯을 배정한 뒤, 8780을 멈추기 전(만들어도 돌고 있는 프로세스와 무관하다) | 8780 runtime과 반영 probe만. 시험은 여기서 돌리지 않는다 |

- **만드는 법**(둘 다 같다):
  1. 메인 `.venv`와 같은 기반 Python 3.12.3을 쓴다. 메인 `.venv\pyvenv.cfg`의 `home`이 가리키는 python이다. `<기반 python> -m venv <자리>`로 만든다.
  2. 설치 전 목록을 남긴다: `<자리>\Scripts\python.exe -m pip freeze` → 비어 있다(참/거짓).
  3. 설치: `<자리>\Scripts\python.exe -m pip install --no-deps --only-binary=:all: -r <F17 커밋의 requirements.lock.txt>`.
     - `--no-deps`: lock에 모든 의존성이 있으므로, 해석기가 다른 판을 끌어오지 못하게 한다.
     - pip 자체는 올리지 않는다.
  4. 설치 후 확인(참/거짓): `pip freeze`의 줄 집합(이름은 대소문자 무시)이 lock의 줄 집합과 **정확히 같다**.
  5. 메인 `.venv`의 `pip freeze`가 작업 전에 남긴 목록과 같다(참/거짓). 혹시 잘못된 곳에 설치하지 않았는지 본다.
  - 값은 출력하지 않는다. 참/거짓과 줄 수만 기록한다.
  - lock에 해시가 없으므로 `--require-hashes`는 쓰지 않는다. 해시 고정은 NAS 이미지 절차와 함께 따로 정한다.
- **시험 실행:** worktree의 `.venv` junction은 바꾸지 않는다(다른 작업과 공유한다). 슬롯 지시에서 시험용 python을 절대 경로로 부른다.
  ```
  D:\project\maemae-moa-venvs\f17-test\Scripts\python.exe -m unittest discover -s tests
  ```
  - F17 시험은 `cryptography`가 없으면 이유를 적고 skip한다("F17 시험은 f17-test 가상환경에서"). 다른 담당이 메인 `.venv`로 전체 시험을 돌려도 막히지 않게 하기 위해서다.
  - **F17 검증으로 인정하는 실행은 시험용 가상환경에서 F17 skip이 0건인 실행뿐이다.** 실행기가 skip 수를 확인한다.
- **8780이 쓰는 python은 기동 스크립트의 절대 경로가 정한다(N1, 원장 확인).**
  - `.team/start_8780_f16.ps1`은 메인 `.venv\Scripts\python.exe`를 절대 경로로 WMI 명령줄에 넣는다.
  - 런처 `.team/run_8780_f16.py`는 새 python을 띄우지 않고, 같은 인터프리터 안에서 `runpy.run_module("uvicorn")`을 부른다.
  - 그래서 runtime의 `.venv` junction(`D:\project\maemae-moa-release-8780\.venv` → 메인 `.venv`, `docs/handover.md:30`)은 8780의 python에 영향이 없다.
- **F17:** `.team/start_8780_f17.ps1`의 python을 `D:\project\maemae-moa-venvs\f17-runtime\Scripts\python.exe` **절대 경로로 고정한다.**
  - f16 스크립트를 복사해 만들 때 이 줄을 반드시 바꾼다. 그대로 두면 `cryptography`가 없는 메인 `.venv`로 뜬다.
  - 런처의 시작 전 `sys.prefix` 확인(11.1절)이 이 실수를 잡아 띄우지 않고 멈춘다.
- **runtime `.venv` junction은 바꾸지 않는다.** 메인 `.venv`를 가리킨 채로 둔다. `.tools\tessdata` junction도 그대로 둔다.
  - 그래서 반영·롤백 경로에 junction 삭제·생성 동작이 없다.
- **롤백 때 f16 런처의 python:** f16 스크립트가 메인 `.venv`를 절대 경로로 쓴다.
  - 그래서 runtime을 `0a6e93a`로 되돌리고 f16 스크립트로 띄우면, 반영 전과 같은 python(메인 `.venv`, 한 번도 설치하지 않은 상태)으로 뜬다(11.3절).
  - f16 스크립트·런처·설정은 고치지 않는다.
- **python 확인 방법(N2):** Windows의 venv `python.exe`는 기반 python을 자식 프로세스로 다시 띄운다.
  - 그래서 listener의 실행 파일은 기반 python이고, venv 경로는 그 부모(venv 런처)에만 보인다(원장 확인: 8765도 그렇다).
  - 확인은 다음 둘 중 하나로 한다(11.2절 7단계, 11.3절).
    - listener 부모의 실행 파일을 풀린 경로로 본다.
    - 런처가 시작 전에 기록한 `sys.prefix` 참/거짓을 본다.
  - listener 자신의 실행 파일로는 판정하지 않는다.
- **NAS 이미지:** lock에 세 줄이 들어가므로 이미지를 다시 빌드하면 포함된다. `deploy/Dockerfile`은 바꾸지 않는다. 빌드는 NAS 반영 때 한다.
- **메인 `.venv`와 8765:** 이번 F17 범위에서는 어느 쪽도 바뀌지 않는다. 8765를 새 코드로 올릴지와 그때의 가상환경은 별도 결정이다.

## 9. 바뀌는 것

### 9.1 설정 키 (서버 환경, `create_app` 때 한 번 읽는다)

| 키 | 값 | 비고 |
|---|---|---|
| `MOA_GITHUB_ENABLED` | `1` | 그대로 |
| `MOA_GITHUB_REPOSITORY` | `owner/repo` | 그대로. 발급 본문에는 이름 부분만 넣는다 |
| `MOA_GITHUB_APP_CLIENT_ID` (새) | 앱 Client ID | 비밀 아님. JWT `iss`로 쓴다. ASCII `[A-Za-z0-9._-]{1,64}`가 아니면 자격 증명 설정 오류다 |
| `MOA_GITHUB_APP_PRIVATE_KEY_FILE` (새) | 키 파일 절대 경로 | 키 내용이 아니다. 8780은 7.1의 앱 전용 폴더, NAS는 `/run/secrets/github-app/` 안의 파일이다 |
| `MOA_GITHUB_TOKEN`, `MOA_GITHUB_USE_GIT_CREDENTIALS` | 앱 방식이면 비운다 | 함께 있으면 충돌이다(5절, R7) |

설치 id 설정 키는 두지 않는다. 저장소로 찾는다.

### 9.2 파일과 담당

| 파일·자원 | 담당 | 내용 |
|---|---|---|
| `app/github_app.py`(새) | Backend | 설정 확인, 키 경로 검사(R1), 키 읽기·서명(R3), JWT, `GET /app`, 설치 조회, 토큰 발급·응답 확인(F2), 봇 id, 묶음 캐시, 시계 보정, 실패 뒤 쉬기(R4) |
| `app/github.py` | Backend | 자격 증명 선택(사용자 토큰·GCM·앱)과 충돌 판정(R7), 묶음을 받아 쓰는 흐름(F1), 401이면 캐시 버리기. **F16 공통:** 목록 끝 `link` 판정(B1), 생성 응답 라벨 확인(F3). 작성자 자기 확인(R5), `author_kind`, 문구 |
| `app/config.py`, `app/main.py`, `app/runtime.py` | Backend | 새 설정 키 이름, `create_app(..., github_clock=None)` 시험 경계(JWT 시각·토큰 만료용), 데이터 폴더 경로 전달 |
| `requirements.txt`, `requirements.lock.txt`, `.gitignore` | 총괄 | `cryptography`와 고정 판 세 줄(8.2), `*.pem` |
| `.claude/agents/*.md`, AGENTS 문서, 슬롯 지시 | 총괄 | "`%LOCALAPPDATA%\MaemaeMoa\` 아래는 열지 않는다"(7.1, F4). F17 시험은 시험용 가상환경으로 돌린다(8.3) |
| 가상환경 `D:\project\maemae-moa-venvs\f17-test` | 총괄 | 8.3 |
| 가상환경 `D:\project\maemae-moa-venvs\f17-runtime` | 원장 | 8.3, 11.1. runtime `.venv` junction은 바꾸지 않는다(N1) |
| `docs/api-contract.md` | 총괄 | F16 문장 수정 또는 F17 절(4.1절) |
| `web/issues-github.js` | Frontend | 문구(9.5절), 미리보기의 게시자 표시(`author_kind`) |
| `tests/` | Reviewer | F17 시험, F16 공통 수정 시험, FakeGitHub 확장(10절) |
| TEMP `f16_ui_fixture.py` | Backend | 앱 방식 선택 추가(10.3) |
| `.team/start_8780_f17.ps1`, `.team/run_8780_f17.py`, `.team/f17-demo-settings.json`(Git 밖) | 원장 | F17 전용 기동 스크립트(WMI, f17-runtime python 절대 경로)·런처(시작 전 확인·F17 로컬 검사)·설정. f16 파일은 그대로 둔다(11절, F6·N1·N5) |
| `deploy/docker-compose.yml`(또는 덮어쓰기 파일), `deploy/nas.env.example`, `docs/nas-deploy.md` | NAS | 키 폴더 `:ro` 연결(NAS 반영 때) |
| 운영 문서(반영 기록) | 원장 | 11절 순서와 결과 |

스키마(4)와 DB 구조는 바뀌지 않는다.

### 9.3 API

- 경로, 상태 코드, `reason`·`error_code` 값을 바꾸지 않는다.
- **`author_kind` 추가(총괄 기본값으로 채택):**
  - `GET /api/integrations/github`와 `POST /api/issues/{id}/github/preview` 응답에 `author_kind: "app" | "user" | null`을 더한다.
  - 값: 자격 증명 설정이 한 방식으로 정상적으로 정해졌으면 그 방식이다. 앱이면 `app`, 사용자 토큰·GCM이면 `user`다. 그 밖(연동 꺼짐, 저장소 미설정, 자격 증명 없음·불완전·충돌)은 `null`이다.
  - 설정만 보고 정하므로 네트워크 상태와 무관하다. 원격 확인이 실패해도 `app`이면 `app`이다.
  - 계정 이름·id·slug는 내지 않는다.
  - 기존 Issue 응답과 상태 객체는 그대로다.

### 9.4 묶음 얻기 단계 오류 분류

아래는 모두 이슈를 보내기 전이다. 링크 상태를 바꾸지 않고 unknown도 아니다.

| 상황 | GitHub 응답 | 코드 / HTTP | 연동 상태 reason |
|---|---|---|---|
| 앱 설정이 하나만 있음, 다른 방식과 충돌, 키 파일 없음·못 읽음·형식 오류·권한 넓음·금지 위치, 서명 도구 없음 | 요청 안 보냄 | `authentication` / 503 | `authentication` |
| JWT 거절(Client ID·키 불일치, GitHub에서 키 삭제, 보정 뒤에도 시계 오차) | `GET /app`·설치 조회·발급 401 | `authentication` / 502 | `authentication` |
| 앱이 대상 저장소에 설치되지 않음 | 설치 조회 404 | `permission` / 502 | `permission` |
| 설치가 일시 중지됨 | 발급 403(한도 신호 없음) | `permission` / 502 | `permission` |
| 요청한 권한·저장소를 설치가 주지 못함 | 발급 422, 또는 응답의 permissions·repositories 불일치 | `permission` / 502 | `permission` |
| 요청 한도 | 403·429 + 한도 신호 | `rate_limit` / 502 | `rate_limit` |
| 연결 실패 / 시간 초과 | — | `unreachable` 503 / `timeout` 504 | `unreachable` |
| GitHub 5xx·3xx(저장소 이름 변경의 301 포함) | 5xx, 3xx | `upstream` / 502 | `unreachable` |
| 응답 모양 이상(`slug` 없음, 봇 `login`·`type` 불일치 등) | 200·201 | `invalid_response` / 502 | `unreachable` |
| 위 401·403(한도 아님)·404·422 뒤 60초 이내(R4) | 요청 안 보냄 | 직전과 같은 코드 | 직전과 같은 reason |

- 일시 중지는 설치 조회 응답의 `suspended_at`이 아니라 발급 403으로 안다. 발급의 공식 상태 코드는 201·401·403·404·422다.
- 지금의 `_failure`는 5xx를 "보냈을 수 있음"으로 표시한다. 묶음 얻기 단계에서는 보낸 이슈가 없으므로 이 표시를 끈다.
- 연동 상태의 reason 대응은 지금의 `_REASONS` 표(그 밖은 `unreachable`)와 같다.

### 9.5 문구

- **서버 `MESSAGES["authentication"]`:**
  - 지금: "… 서버의 토큰 설정을 확인해 주세요."
  - 고칠 안: "… 서버의 GitHub 앱 키·토큰 설정을 확인해 주세요."
- **새 상세 문장**(코드는 `authentication` 그대로):
  - 충돌: "GitHub 앱 설정과 토큰 설정이 함께 있습니다. 하나만 남겨 주세요."
  - 키: "GitHub 앱 개인 키 파일을 쓸 수 없습니다(없음·형식·권한·위치). 서버 설정을 확인해 주세요."
  - 서명 도구: "이 서버 환경에는 GitHub 앱 서명 도구가 없습니다. 서버 설치를 확인해 주세요."
  - 시계: "서버 시계가 GitHub와 많이 어긋나 GitHub 앱 인증에 실패했습니다. 서버 시간을 맞춰 주세요."
- **`UNSUPPORTED_CREDENTIAL_MESSAGE`:**
  - 지금: "… 사용자 토큰이나 Git Credential Manager를 써 주세요."
  - 고칠 안: "… GitHub 앱 설정이나 사용자 토큰을 써 주세요."
- **앱 미설치 상세**(코드 `permission`): "GitHub 앱이 대상 저장소에 설치되어 있지 않거나 이슈 쓰기 권한이 없습니다."
- **화면 `REASON_TEXT`:**
  - `authentication`("서버의 자격 증명을 확인해 주세요")은 그대로 맞다.
  - `permission`에 "(GitHub 앱이 이 저장소에 설치됐는지 확인)"을 더할지는 Frontend가 판단한다.
- **미리보기의 게시자 표시**(`author_kind`, 공개 범위 줄 아래):
  - `app`: "게시자: 매매모아 GitHub 앱(봇 계정)".
  - `user`: "게시자: 서버에 설정된 GitHub 개인 계정(계정 이름이 공개됩니다)".
  - `null`: 표시하지 않는다.

## 10. 시험 계획

모든 시험은 합성 TEMP 데이터와 가짜 GitHub로 하고, 실제 GitHub에는 요청 0이다. 시험용 가상환경(`f17-test`)에서 돌린다(8.3).

### 10.1 준비

- **가짜 키:** 시험을 시작할 때 `cryptography`로 RSA 2048 키를 만들어 TEMP의 PEM 파일로 둔다.
  - 저장소에는 PEM을 넣지 않는다. 가짜라도 비밀 검색에 걸린다.
- **FakeGitHub 확장(Reviewer):**
  - `GET /app`, `GET /repos/{o}/{r}/installation`, `POST /app/installations/{id}/access_tokens`는 JWT를 검증한다.
    - 공개 키로 RS256 서명을 확인한다.
    - `iss`를 확인한다.
    - `iat`가 가짜 지금 이하인지, `exp - iat`가 10분 이하인지, `exp`가 지금보다 뒤인지 본다.
  - 발급은 본문을 기록하고 합성 토큰, `expires_at`, `Date`를 돌려준다.
  - `GET /users/{slug}%5Bbot%5D`를 추가한다.
  - 설치 토큰으로 만든 이슈의 `user`는 `{id: 봇 id, login: slug[bot], type: Bot}`이다.
  - 경로와 인증이 어긋나면 401이다: JWT로 저장소 경로를 부를 때, 설치 토큰으로 앱 경로를 부를 때.
  - 이슈 목록은 `link` 헤더를 붙인다. 쪽 길이를 시험마다 바꿀 수 있다(B1).
  - 생성 응답에서 라벨을 뺄 수 있다(F3).

### 10.2 경우

1. **행복 경로**
   - 등록하면 생성 POST가 1회다.
   - 발급 본문은 정확히 `{"repositories":["<저장소 이름>"],"permissions":{"issues":"write","metadata":"read"}}`다. `owner/` 없이 이름만이다(F2).
   - 이슈 경로의 인증 헤더는 설치 토큰만, 앱 경로는 JWT만이다.
   - 설정과 대소문자가 다른 `full_name` 응답도 받아들인다(F2).
2. **목록 끝(B1, 사용자 토큰·앱 두 방식 모두)**
   - 중간 쪽이 100개보다 짧아도 `rel="next"`가 있으면 다음 쪽까지 본다. 다음 쪽의 표지를 찾아 연결하고, 생성 POST는 0이다.
   - next가 남은 채 10쪽에 닿으면 생성하지 않고 멈춘다.
   - `link`에서 `rel` 값을 읽을 수 없으면 `invalid_response`로 멈추고, 생성 POST는 0이다.
   - next URL의 `page`가 N+1이 아니거나 없으면(커서 방식 등) `invalid_response`로 멈추고, 생성 POST는 0이다(N6).
   - next URL의 경로가 `/repositories/{id}/issues` 꼴이어도 `page`만 맞으면 다음 쪽(`/repos/{owner}/{repo}/issues?…&page=N+1`)을 요청한다.
   - `link` 헤더가 없는 한 쪽짜리 목록은 끝이다.
3. **생성 라벨(F3, 두 방식 모두)**
   - 생성 응답에 종류 라벨이 없으면 라벨 추가 POST가 1회 나가고, 그 뒤에 반영 완료가 된다.
   - 라벨 추가가 실패하면 번호를 둔 채 `failed`다.
   - 응답에 라벨이 있으면 라벨 요청은 0이다.
4. **잠금(F1)**
   - 묶음 캐시를 버린 직후 publish·refresh·연동 상태를 동시에 보내도, 제한 시간(예: 10초) 안에 모두 끝난다(교착 없음).
   - 발급은 1회다.
5. **캐시**
   - 1시간 안의 두 번째 등록에서는 발급이 늘지 않는다.
   - 가짜 시계로 51분이 지나면 새로 발급한다.
   - 잠금을 기다리는 동안 남은 시간이 1분 미만이 되면 보내지 않고 `failed`다(unknown 아님).
6. **시계**
   - PC 시계가 2분 빠를 때: 첫 JWT가 401(`Date` 포함)이고, 한 번 보정한 뒤 성공한다.
   - `Date`가 없으면 `authentication`이다.
   - 보정은 한 번뿐이다.
7. **표지 대조**
   - 봇이 쓴 표지는 연결한다(다시 만들지 않는다).
   - 같은 표지를 사람(User)이나 다른 앱 봇이 썼으면 409이고 POST는 0이다.
   - unknown 뒤 refresh로 봇 표지를 찾아 복구한다.
8. **작성자 자기 확인(R5)**
   - 첫 생성 응답의 작성자가 봇 id와 같으면 "일치", 다르면 "불일치" 고정 문장 한 줄이 기록된다.
   - 기록에 id 값이 없다. 불일치여도 번호는 저장된다.
9. **응답 유실**
   - 생성 POST가 시간 초과면 unknown이고, 다시 POST하지 않는다.
   - `GET /app`·설치 조회·발급·봇 조회가 시간 초과나 5xx면 링크는 바뀌지 않는다(unpublished 그대로). 응답은 504·502이고 unknown이 아니다.
10. **도중의 401:** 캐시한 토큰이 GitHub에서 폐기된 상태에서 생성 POST가 401이면 `failed`다(unknown 아님). 다음 시도에서 새로 발급한다.
11. **설정·키 오류(R1·R3·R7)**
    - 대상 설정: 앱 키 하나만, 앱+토큰, 앱+**정리하면 사라지는 토큰 값**(줄바꿈·비ASCII), 앱+GCM.
    - 키 파일: 없음, 빈 파일, 16 KiB 초과, PEM 아님, RSA 1024, 암호 걸린 PEM, 데이터 폴더 안, `BASE_DIR` 안, 저장소 밖이지만 데이터 폴더를 가리키는 심볼릭 링크·junction. POSIX에서는 소유자 다름, g 비트, o 비트.
    - `cryptography`를 import할 수 없음(가짜로 막음).
    - 모두 `authentication` 503이고, 외부 요청 0, `github_credentials` 호출 0이다.
    - HTTP 500이 없고, 서버 기록과 응답에 경로·예외 문구가 없다.
12. **실패 뒤 쉬기(R4):** 발급 401 뒤 60초 안의 연동 상태 반복 조회에서 외부 요청이 0이다. 60초 뒤에는 다시 시도한다.
13. **발급 실패 분류:** 설치 404, 발급 403(일시 중지), 422, 응답 permissions 부족·초과, repositories 불일치, `slug` 없음, 봇 `login`·`type` 불일치. 9.4절 표대로 나오고 링크는 바뀌지 않는다.
14. **방식 전환**
    - 사용자 토큰 때 만든 번호 있는 링크는 앱 방식에서도 sync가 된다(같은 번호로 PATCH).
    - 사용자 토큰 때의 번호 없는 unknown은 앱 방식 refresh에서 409이고, 자동으로 다시 만들지 않는다.
15. **`author_kind`:** 앱·사용자 토큰·GCM·없음·충돌 설정에서 `app`/`user`/`user`/`null`/`null`이다. 원격 실패와 무관하다.
16. **누출 없음**
    - 찾을 값: 키 PEM 조각, JWT, 설치 토큰, 설치 id, 봇 id, 키 경로.
    - 찾을 곳: API 응답, DB 전체 덤프, 백업 zip, 로그, 예외 문자열, `repr`, fixture 호출 기록.
17. **재시작:** sending은 unknown이 된다. 새 프로세스는 새로 발급한다.
18. **새 토큰 형식:** 40자가 넘는 합성 `ghs_` 토큰도 동작한다.
19. **가상환경:** 메인 `.venv`처럼 `cryptography`가 없는 환경에서는 F17 시험이 이유를 적고 skip하고, 나머지 시험은 통과한다. 검증 실행(`f17-test`)에서는 F17 skip이 0건이다.
20. **회귀:** 기존 F16 시험 전체가 사용자 토큰 방식으로 통과한다. B1·F3 수정 때문에 기대값이 바뀌는 F16 시험이 있으면 Reviewer가 계약 문장에 맞춰 고친다.

### 10.3 UI와 실행

- **UI:** TEMP `f16_ui_fixture.py`에 앱 방식 선택을 더한다(가짜 키를 TEMP에 만들고 `MOA_GITHUB_APP_*`를 설정). 시험용 가상환경의 python으로 띄운다. 화면 문구와 미리보기의 게시자 표시를 본다.
- **실행 순서:** 집중 시험 → 전체 Python → UI. 총괄의 슬롯 배정에 따른다.

## 11. 8780 반영과 롤백 순서

`docs/handover.md`의 8780 규칙을 따른다.
- 에이전트 셸에서 서버를 직접 띄우지 않고 WMI(`Win32_Process.Create`)로 띄운다(handover 269~270행).
- 반영 전 백업과 보존 확인을 한다(handover 181행).

### 11.1 선행 조건

1. F17 구현(F16 공통 수정 B1·F3 포함), 교차 검토, 시험용 가상환경의 집중·전체 Python(F17 skip 0), UI 통합이 모두 통과한다.
2. 총괄이 main에 병합한다.
3. **원장 helper 준비**(Git 밖 `.team`, f16 파일은 그대로 둔다):
   - `.team/f17-demo-settings.json`: f16 설정의 복사본을 고친다.
     - 더한다: `MOA_GITHUB_APP_CLIENT_ID`, `MOA_GITHUB_APP_PRIVATE_KEY_FILE`(7.1의 키 경로).
     - 뺀다: `MOA_GITHUB_USE_GIT_CREDENTIALS`, `MOA_GITHUB_TOKEN`.
     - 값은 문서·로그에 적지 않는다.
   - `.team/run_8780_f17.py`(런처): f16 런처처럼 상속된 `MOA_*`를 지우고 설정 파일 값만 넣는다. 같은 인터프리터 안에서 uvicorn을 부른다.
     - 시작 전에 아래를 참/거짓으로 확인해 실행 기록에 남긴다(값 없이). 하나라도 거짓이면 띄우지 않는다.
       - 자격 증명 키가 앱 두 키뿐인가(5절 충돌 판정).
       - `sys.prefix`가 f17-runtime(풀린 경로)인가(N2).
       - `cryptography` 판이 lock과 같은가.
     - **서버와 같은 함수로 F17 로컬 검사를 한다(N5).** 네트워크는 쓰지 않는다. 두 가지를 참/거짓으로 본다.
       - 자격 증명 방식이 `app`으로 정해지는가.
       - 키 경로·권한 검사(7.2·7.3)를 통과하는가.
       - 띄울 서버와 같은 프로세스·환경에서 보므로, probe(다른 프로세스)가 볼 수 없는 "띄운 서버의 설정"이 확인된다.
   - `.team/start_8780_f17.ps1`:
     - **python은 `D:\project\maemae-moa-venvs\f17-runtime\Scripts\python.exe` 절대 경로로 고정한다(N1).**
     - runtime HEAD가 F17 병합 커밋이고 VERSION이 F17 판인지 고정으로 확인한 뒤, WMI로 런처를 띄운다.
4. **사용자:** 6절의 GitHub 웹 설정을 하고, 키 파일을 키 폴더에 직접 둔다. Client ID를 전한다. 키 파일은 대화로 보내지 않는다.
5. **원장:** f17-runtime 가상환경을 8.3대로 만든다. 8780을 멈추기 전에 한다.

### 11.2 반영 순서 (총괄이 슬롯을 배정한 뒤)

1. **preflight**(읽기 전용, 참/거짓만, 값 출력 없음)
   - 키 폴더·파일이 있다. ACL 주체가 실행 사용자 하나뿐이다. 경로가 저장소·모든 worktree·데이터 폴더 밖이다.
   - `github_links`에 `number IS NULL AND state IN ('unknown','sending')`인 행이 0건이다(지금은 표 전체가 0행).
   - f17-runtime의 freeze가 lock과 같다. 메인 `.venv`의 freeze가 기준 목록과 같다.
   - **불변 기준을 적어 둔다(F6 마):**
     - 8765 PID와 실행 폴더.
     - 메인 폴더 HEAD, `app/`·`web/` 트리, 깨끗한지.
     - 8780 listener의 실행 폴더가 runtime인지.
     - 8780 listener 부모(venv 런처)의 풀린 경로가 메인 `.venv\Scripts\python.exe`인지(반영 전 상태, N2).
2. **probe(F6 라)**
   - **위치:** 8780 runtime이 아닌 별도 체크아웃에서 한다(예: F17 병합 커밋의 통합 worktree). runtime은 8780을 멈춘 뒤에야 F17로 바뀌기 때문이다.
   - **python:** f17-runtime.
   - **환경:** 런처와 같게 정리하고 `.team/f17-demo-settings.json`의 값만 넣는다. 서버는 띄우지 않고 DB도 열지 않는다. 연동 확인 함수를 한 번 불러 `ready` 참/거짓과 `author_kind == "app"` 참/거짓만 본다.
   - **실제 GitHub 요청 다섯 개가 나간다:**
     1. `GET /app`
     2. `GET /repos/{owner}/{repo}/installation`
     3. `POST /app/installations/{id}/access_tokens`(토큰 발급)
     4. `GET /users/{slug}[bot]`
     5. `GET /repos/{owner}/{repo}`
     - 슬롯 지시에서 이 다섯 개를 명시적으로 허용해야 한다. 저장소 쓰기와 이슈 생성은 없다.
3. **8780만 중지한다.** F16 helper 방식대로 8765 listener와 그 부모 체인이 8780 트리 밖인지 먼저 확인한다.
4. **백업(F6 나):**
   - 데이터 폴더를 백업하고 SHA로 대조한다.
   - **기준표(N4):** F16 helper의 기준표 도구를 그대로 쓴다. 표마다 행 해시를 남기고, 파일 목록을 남긴다. 세션·기기의 `last_used_at`은 바뀌는 값이라 뺀다.
     - 대상 표: 계정·세션·기기·사진·거래·제보·`github_links`.
     - 값은 출력하지 않는다.
5. **전환**(8780이 멈춰 있는 동안):
   - runtime을 F17 병합 커밋으로 바꾼다. 웹 파일을 디스크에서 바로 읽기 때문에 멈춘 동안 한다.
   - runtime `.venv` junction은 바꾸지 않는다(N1). python은 6단계 스크립트의 절대 경로가 정한다.
   - 스키마 변화는 없다.
6. **시작:** `.team/start_8780_f17.ps1`로 띄운다(WMI, f17-runtime python 절대 경로). 런처의 시작 전 확인과 F17 로컬 검사(N5)가 모두 참이어야 한다.
7. **확인(F6 다, 로그인 없이)**
   - `/api/auth/status` 200.
   - 인증이 필요한 `/api/version` 401.
   - 8780 listener의 실행 폴더가 runtime이다.
   - **python 확인(N2):** 둘 중 하나로 본다. listener 자신의 실행 파일로는 보지 않는다.
     - listener 부모(venv 런처)의 실행 파일이 풀린 경로로 `D:\project\maemae-moa-venvs\f17-runtime\Scripts\python.exe`인가.
     - 런처가 시작 전에 기록한 `sys.prefix` 확인이 참인가.
   - 런처 실행 기록의 F17 로컬 검사(방식 `app`, 키 검사 통과)가 참이다(N5). 띄운 서버와 같은 프로세스에서 본 값이다.
   - 원격 연동(GitHub 쪽 설정)은 2단계 probe(같은 코드·같은 설정)로 확인한 것으로 본다.
   - 시험 제보나 실제 이슈는 만들지 않는다. 첫 실제 등록은 사용자가 자기 제보로 한다.
   - 로그인해서 확인해야 한다면 사용자가 보호 입력으로 값을 다시 줘야 한다. 기본값은 로그인하지 않는다.
8. **보존 대조와 불변 확인:**
   - 기준표의 표별 행 해시와 파일 목록이 같다(`last_used_at` 제외, N4).
   - 1단계의 불변 기준(8765 PID·실행 폴더, 메인 폴더 HEAD·트리·깨끗함, 메인 `.venv` freeze)이 같다.
9. **기록:** 진행 기록에 값 없이 참/거짓만 남긴다.

### 11.3 롤백

1. 8780을 중지한다.
2. runtime을 `0a6e93a`로 되돌린다.
3. 기존 `.team/start_8780_f16.ps1`로 띄운다(WMI).
   - f16 설정·런처는 그대로다.
   - python은 그 스크립트의 절대 경로인 메인 `.venv`다(반영 전과 같다, N1).
   - junction은 반영 때 바꾸지 않았으므로 되돌릴 것이 없다.
4. 확인:
   - `/api/auth/status` 200, `/api/version` 401.
   - listener 부모(venv 런처)의 풀린 경로가 메인 `.venv\Scripts\python.exe`다(N2).
   - 불변 항목이 같다.
- **데이터는 복원하지 않는다(R10).**
  - 스키마가 같으므로 코드와 기동 스크립트만 되돌린다. 4단계 백업은 재해 복구용이다.
  - 백업을 복원하면 앱 방식에서 생긴 `github_links` 행이 사라진다. 그 뒤 옛 방식으로 다시 등록하면, 봇이 쓴 표지가 "다른 작성자"가 되어 409로 멈춘다. 중복은 없지만 풀리지도 않는다.
- **번호 없는 unknown이 0건이 아닐 때(R10):**
  - 앱 방식이 살아 있으면 롤백 전에 refresh로 번호를 찾는다.
  - 그래도 안 되면 그 행은 앱 방식으로 돌아올 때까지 409로 남는다. 롤백 판단 때 이 사실을 함께 본다.
- **번호 있는 링크:** 앱이 만든 번호 있는 이슈는 옛 방식에서도 번호로 계속 고칠 수 있을 것으로 본다(저장소 소유자 계정은 쓰기 권한이 있다).
- **가상환경:** f17-runtime은 롤백 뒤에도 지우지 않는다(다시 반영할 때 쓴다). 지울 때는 총괄 배정으로 한다.
- **앱을 더 쓰지 않을 때:** GitHub에서 설치를 제거하고 키를 지운 뒤, 키 폴더의 파일을 지운다.

### 11.4 NAS

- NAS 반영 때도 같은 순서로 한다: 백업, 불변 확인, 이미지 태그 전환, 롤백은 이전 태그.
- 이미지에는 lock의 세 줄이 들어간다.
- 키 폴더를 `/run/secrets/github-app/`에 `:ro`로 연결하고, `MOA_GITHUB_APP_PRIVATE_KEY_FILE=/run/secrets/github-app/<키 파일>`로 설정한다(F5).
- 키 교체는 7.5 순서이며, 컨테이너를 재시작해 새 키로 `ready`가 되는 것을 본 뒤 옛 키를 지운다.
- DSM의 NTP 시간 동기화가 켜져 있는지 확인한다.

## 12. 사용자 결정

### 12.1 사용자에게 물을 것

1. **방식:**
   - GitHub App(추천): 작성자가 봇이고, 로그인 유지가 필요 없다.
   - 개인 토큰 임시안: 코드 변경이 없지만 작성자가 개인 계정이다. B1 수정은 이 방식에도 필요하다.
2. **앱 이름:** 공개 이슈에 `이름[bot]`으로 보인다. 34자 이하이고 GitHub 전체에서 유일해야 한다. 실명·개인 계정명은 넣지 않는다.

### 12.2 총괄 기본값 (사용자에게 묻지 않는다)

| 항목 | 기본값 |
|---|---|
| GCM 경로 | 개발 PC용으로 유지한다. 8780·NAS에서는 쓰지 않는다. `MOA_GITHUB_TOKEN`도 유지한다 |
| 게시자 표시 | `author_kind`를 채택하고, 미리보기에 게시자를 표시한다(9.3, 9.5) |
| 키 교체 | 유출이 의심될 때 한다(7.5) |
| 전환 시점 | 첫 실제 등록 전에 바꾼다. 지금 0행이라 작성자가 섞이지 않는다 |
| 대상 저장소 | 개인 계정 소유다. 조직 승인은 필요 없다 |
| 의존성 | `cryptography` 고정 판 세 줄. 별도 가상환경에만 설치한다(총괄 결정 B2) |
| 8780 키 자리 | `%LOCALAPPDATA%\MaemaeMoa\github-app\`(총괄 결정 F4) |
| 앱 소유 계정 | 대상 저장소를 소유한 개인 계정이다 |

## 13. 확인하지 못한 것

실제 GitHub에서는 아무것도 시험하지 않았다(API 호출 금지). 아래는 공식 문서와 공식 action README를 근거로 한 추정이다.

- **설계가 더는 기대지 않는 전제**(남겨 둔다):
  - **B1의 전제:** Pull requests 권한이 없는 앱 토큰의 이슈 목록에 PR이 들어가는지, 그래서 쪽 길이가 짧아지는지. 끝을 `link` 헤더로 판정하므로 결과에 영향이 없다.
  - **F3의 전제:** 앱 설치 토큰으로 생성할 때 라벨이 붙는지. 생성 응답의 라벨을 늘 확인하므로 결과에 영향이 없다. 공식 문서는 "Only users with push access can set labels for new issues"라고 한다.
  - **설치 조회 응답:** `GET /repos/{owner}/{repo}/installation` 응답에 `app_slug`·`suspended_at`이 있는지. 설계는 `id`만 쓰고, slug는 `GET /app`, 일시 중지는 발급 403으로 안다.
- **봇 id:**
  - `GET /users/{slug}[bot]`의 `id`가 설치 토큰으로 만든 이슈의 `user.id`와 같은지 직접 확인하지 않았다. 첫 등록의 자기 확인(R5)이 실제 운영에서 참/거짓으로 알려 준다.
  - 앱 이름을 바꿔도 봇 id가 같은지 모른다.
- **`GET /app`의 `slug`:** 문서에 필드가 있다. 필수 표시가 있는지는 확인하지 못했다. 없으면 `invalid_response`로 멈춘다(생성 없음).
- **발급 응답의 permissions:** 요청한 두 키만 돌려주는지 모른다. 설계는 다른 키가 있으면 `permission`으로 거절한다. 실제와 다르면 첫 probe가 거짓으로 알려 준다.
- **`next` 링크와 `page` 매개변수:** 이슈 목록이 앞으로도 `page` 쪽 번호를 받는지. 지금 문서에 `page` 매개변수가 있다. 바뀌면 next URL의 `page` 대조(N6)가 멈춰 알려 준다(생성 없음).
- **`GET /user`:** 설치 토큰으로 부를 때의 정확한 상태 코드를 모른다(커뮤니티 보고는 403). 공식 목록에 없다는 것만 확인했다.
- **JWT 시계 오차:** 그때의 정확한 응답(401과 `Date` 헤더가 온다고 가정했다)을 모른다. `iat`가 미래일 때 거절하는지도 모른다.
- **남의 이슈 수정:** Issues 쓰기 권한의 설치 토큰이 다른 사람이 쓴 이슈의 제목·본문·상태·라벨을 고칠 수 있는지는 권한표로만 봤다.
- **`performed_via_github_app`:** 설치 토큰 이슈에 채워지는지 모른다. 설계에서 쓰지 않는다.
- **이미 나간 토큰:** 설치를 일시 중지하거나 제거할 때 바로 무효가 되는지 모른다.
- **의존성과 가상환경:**
  - `cryptography`·`cffi`·`pycparser` wheel의 실제 설치를 하지 않았다. 가상환경 생성과 DSM Docker 20.10.3 빌드도 하지 않았다. PyPI 파일 목록만 확인했다.
  - `pip freeze` 표기가 lock 표기(대소문자, `_`·`-`)와 그대로 맞는지는 만들 때 정규화해서 비교한다.
- **NAS:**
  - DSM에서 폴더 bind mount가 바뀐 파일을 바로 보여 주는지.
  - DSM 공유 폴더 ACL에서 POSIX 권한 검사가 맞게 동작하는지.
  - compose 형식 2.4에서 `secrets:`를 쓰지 않는다는 판단은 형식 규칙에 근거했고, DSM에서 확인하지 않았다.
- **2차 한도:** 토큰 발급이 "콘텐츠 생성" 2차 한도에 들어가는지 모른다. 시간당 1회 안팎이라 영향이 없다고 본다.
- **fine-grained 토큰:** 무기한 허용 인용(2.1)은 공식 문서 문장이다. 실제로 만들어 보지는 않았다.
- **f17-runtime의 venv 런처:** 메인 `.venv`처럼 기반 python을 자식으로 띄우는지. 같은 기반 Python 3.12.3과 같은 `venv` 모듈이라 같다고 본다(원장). 다르면 11.2 7단계의 부모 경로 확인 대신 런처의 `sys.prefix` 기록으로 본다.
- **Windows 설치:** `--only-binary=:all: -r lock` 설치가 실제로 되는지(설치 금지라 실행하지 않았다).
- **닫은 항목:**
  - 지문 확인용 openssl(Git Bash의 OpenSSL 3.1.4, R9).
  - 대상 저장소의 소유 형태(개인 계정, 총괄 확인).
  - f16 기동 스크립트의 python 호출 방식: 메인 `.venv` 절대 경로다(원장 확인, N1).

## 14. 출처 (2026-11-30 읽음)

- JWT 만들기: https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-json-web-token-jwt-for-a-github-app
- 설치 토큰 발급: https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app
- 앱 등록: https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app
- 자기 앱 설치: https://docs.github.com/en/apps/using-github-apps/installing-your-own-github-app
- 개인 키 관리: https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/managing-private-keys-for-github-apps
- 앱 모범 사례: https://docs.github.com/en/apps/creating-github-apps/about-creating-github-apps/best-practices-for-creating-a-github-app
- Apps REST(`GET /app`, `GET /repos/{owner}/{repo}/installation`, `POST /app/installations/{id}/access_tokens`, 새 토큰 형식): https://docs.github.com/en/rest/apps/apps
- 설치 REST(`DELETE /installation/token`): https://docs.github.com/en/rest/apps/installations
- 설치 토큰으로 쓸 수 있는 경로: https://docs.github.com/en/rest/authentication/endpoints-available-for-github-app-installation-access-tokens
- 앱 권한표(Issues·Metadata): https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps
- Issues REST(PR 포함, 생성 때 라벨, `performed_via_github_app` 스키마): https://docs.github.com/en/rest/issues/issues
- 페이지 넘김(`link` 헤더): https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api
- REST 한도: https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api
- 개인 토큰 관리(fine-grained 만료·사용자 종속): https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens
- `repository_dispatch`: https://docs.github.com/en/rest/repos/repos#create-a-repository-dispatch-event
- 봇 사용자 id 조회(GitHub 관리 action README): https://github.com/actions/create-github-app-token
- PyPI 파일 목록: https://pypi.org/project/cryptography/50.0.2/#files , https://pypi.org/project/cffi/2.1.1/#files , https://pypi.org/project/pycparser/
- 저장소 안: `docs/api-contract.md` F16, `app/github.py`, `app/backup.py`, `docs/reviews/f16-github-ops.md`, `docs/reviews/f17-github-app-design.md`(원장 검토), `docs/handover.md`, `docs/nas-deploy.md`, `deploy/Dockerfile`, `deploy/docker-compose.yml`
