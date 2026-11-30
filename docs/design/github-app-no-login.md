# F17 GitHub 로그인 없이 제보 등록 — 설계안

2026-11-30, Backend(`claude-backend`). 구현 전 설계이며 계약 확정이나 구현 지시가 아니다.
- 사용자 요청: "github 로그인 안해도 등록할 수 있게 설계해줘".
- 기준 코드: F16 실행 `0a6e93a`, 문서 기준 origin/main `33f7130`.
- 실제 GitHub API는 부르지 않았다. 아래 GitHub 동작은 공개 공식 문서(14절)에 근거한다. 직접 확인하지 못한 것은 13절에 모았다.
- 다음 단계: `claude-ledger`의 보안·운영 교차 검토 → 총괄의 계약 반영 → 사용자 결정(12절).

## 0. 결론

- **추천: GitHub App(봇) 설치 토큰.**
  - 서버는 앱의 개인 키 파일 하나로 1시간짜리 설치 토큰을 스스로 발급받는다.
  - 사람의 GitHub 로그인도, 이 PC의 Git Credential Manager(GCM)도 필요 없다.
  - 이슈 작성자는 `<앱 이름>[bot]`이다.
- 토큰 범위는 대상 저장소 하나에 `issues: write`, `metadata: read`뿐이다. 개인 계정이나 GCM 자격 증명보다 훨씬 좁다.
- F16의 중복 방지 구조는 그대로 둔다:
  - 원자적 전송 권한, 생성 전 표지 대조.
  - 결과를 모르는 생성은 다시 POST하지 않음, 받은 번호를 먼저 저장, 재시작 때 unknown 전환.
- 바뀌는 것은 둘뿐이다.
  - 토큰을 어디서 얻는가: 환경·GCM에 더해 앱 키로 발급.
  - 게시 계정 id를 어떻게 아는가: `GET /user` 대신 봇 계정 조회.
- 스키마는 4 그대로다. API 경로, 응답 키, 상태 코드, `reason`·`error_code` 값도 바꾸지 않는다. 선택 항목 `author_kind` 하나만 사용자 결정이다.
- 새 의존성은 `cryptography` 하나다(RS256 서명용). JWT 조립은 표준 라이브러리로 하고 PyJWT는 쓰지 않는다.
- 코드 변경 없이 당장 로그인 의존만 끊어야 한다면 임시안이 있다.
  - 만료 없는 fine-grained 토큰을 기존 `MOA_GITHUB_TOKEN`에 넣는다.
  - 다만 작성자가 개인 계정으로 공개되고, 장기 토큰이 서버에 남는다(2절).

## 1. 지금 상태 (F16)

- **앱 사용자:** 이미 GitHub 계정이 필요 없다. 서버가 대신 등록한다.
- **서버 자격 증명:** `MOA_GITHUB_TOKEN`(개인 토큰) 또는 `MOA_GITHUB_USE_GIT_CREDENTIALS=1`(이 PC의 GCM 로그인)이다. 둘 다 사람 계정이고, 이슈 작성자도 그 사람이다.
- **8780:** GCM 방식으로 반영됐다(`docs/reviews/f16-github-ops.md` 3.1).
  - GCM에 든 자격 증명은 이슈 게시보다 넓은 권한이다(같은 문서 4절 3).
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
| **GitHub App 설치 토큰** | 필요 없음(처음 한 번 웹 설정) | 개인 키 파일. 키는 서버 밖으로 나가지 않고, 요청에는 1시간 토큰만 실린다 | `<앱>[bot]` | 예(F16 그대로) | 중간(새 모듈 하나, 의존성 하나) | **추천** |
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
서버 시작(create_app 때 한 번): 저장소, 앱 Client ID, 키 파일 경로를 읽는다. 키 내용은 아직 읽지 않는다.

처음 필요할 때, 그 뒤에는 캐시한 토큰의 남은 시간이 10분 미만이 될 때:
 1. 키 파일을 읽어 RSA 키를 만든다(이번 서명에만 쓰고 버린다).
 2. JWT를 만든다: alg RS256, iat = 지금 - 60초, exp = 지금 + 5분, iss = Client ID.
 3. GET  /repos/{owner}/{repo}/installation              (JWT)  → 설치 id, app_slug, suspended_at
 4. POST /app/installations/{설치 id}/access_tokens       (JWT)
       본문 {"repositories": ["<repo>"], "permissions": {"issues": "write", "metadata": "read"}}
       → token, expires_at, permissions, repositories
 5. 응답을 확인한다: permissions가 요청과 같은가, repositories가 대상 저장소 하나뿐인가. 맞으면 메모리에 캐시한다.
 6. GET  /users/{app_slug}%5Bbot%5D                       (설치 토큰) → id, login == app_slug + "[bot]", type == "Bot"
       → 게시 계정 id(메모리에만 둔다)

그 뒤의 F16 흐름은 그대로다. 같은 설치 토큰으로 GET /repos, 이슈 목록, 생성 POST, PATCH, 라벨 추가·제거를 한다.
```

- 모든 요청은 지금의 `_network` 잠금 안에서 한 번에 하나씩 보낸다. 다음도 F16과 같다.
  - 출처 `https://api.github.com` 고정, `X-GitHub-Api-Version` 고정, redirect를 따르지 않음.
  - `github_transport` 시험 경계.
- JWT는 3·4단계의 앱 경로 두 곳에만 보낸다. 설치 토큰은 저장소·사용자 경로에만 보낸다.
- 설치 id는 저장소로 찾는다(공식 문서가 안내하는 `GET /repos/{owner}/{repo}/installation`). 그래서 사용자가 설치 id를 찾아 적을 필요가 없다. 찾은 id는 메모리에 캐시하고, 404가 나면 버린 뒤 다시 찾는다.
- 토큰 발급 본문으로 저장소와 권한을 좁힌다.
  - 공식 문서에 따르면 설치가 받지 않은 저장소·권한은 토큰에 줄 수 없다.
  - 저장소·권한을 적지 않으면 앱의 권한 전부를 받는다. 그래서 반드시 적는다.

## 4. 계약 F16과 충돌하는 지점

### 4.1 문장별

| 계약 F16 | 지금 문장(요지) | 충돌 | 고칠 안 |
|---|---|---|---|
| 자격 증명(688행) | `MOA_GITHUB_TOKEN` 또는 GCM, 환경 토큰 우선 | 앱 방식이 없다 | 셋째 방식으로 추가한다. 앱과 기존 둘은 함께 설정하지 못한다(5절) |
| 비밀(689행) | 토큰·인증 헤더·도구 출력을 UI·DB·백업·로그·커밋에 넣지 않는다 | 키·JWT·설치 토큰이 없다 | 대상에 넣는다: 개인 키 내용과 지문, JWT, 설치 토큰, 설치 id, 봇 id, 키 파일 경로 |
| 연동 상태(707행) | 저장소·자격 증명을 **읽기 전용으로** 확인한다 | 앱은 자격 증명을 확인하려면 설치 토큰을 발급해야 한다(`POST …/access_tokens`) | "저장소 내용은 쓰지 않는다. 설치 토큰 발급은 자격 증명 확인으로 본다"로 고친다 |
| 미리보기(711행) | 자격 증명이 없으면 외부 요청을 보내지 않는다 | 앱은 키가 있으면 자격 증명이 있는 것이고, 미리보기에서도 발급할 수 있다 | 문장은 두고 위 해석을 명시한다. 키 설정이 잘못됐으면 요청 0이다 |
| 표지 대조(720행) | `GET /user`의 계정 id와 `user.id`를 대조한다. 지원 자격 증명은 사용자 토큰·GCM이다 | 설치 토큰은 `GET /user`를 쓸 수 없다 | 게시 계정 id를 정의한다. 사용자 토큰·GCM은 `GET /user`의 id, 앱은 `GET /users/{app_slug}[bot]`의 id(봇 계정)다. 대조 규칙은 그대로다 |
| 오류 분류(724·725행) | 저장소·목록·생성·이슈 경로의 분류 | 발급 단계의 401·403·404·422 분류가 없다 | 9.4절 표대로 **기존 코드에** 대응시킨다. 새 코드는 없다 |
| 검증(733행) | 가짜 GitHub·자격 증명 경계 | 가짜 키와 JWT 검증이 필요하다 | 가짜 키는 시험 중 TEMP에 만든다. 저장소에는 넣지 않는다(10절) |

### 4.2 봇 계정 id 확정

- **어떻게 얻나:** 앱이 설치 토큰으로 만든 이슈의 작성자는 그 앱의 봇 사용자 `<slug>[bot]`이다.
  - GitHub가 관리하는 `actions/create-github-app-token` README는 그 숫자 id를 `GET /users/<app-slug>[bot]`로 얻는다고 안내한다("The `<BOT USER ID>` is the numeric user ID of the app's bot user").
- **조회 순서:**
  1. `app_slug`는 3단계 설치 조회의 응답에서 받는다. 이 응답은 우리 키로 서명한 JWT로만 받을 수 있으므로 우리 앱의 것이다.
  2. 6단계 응답에서 `id`가 정수인지, `login`이 `app_slug + "[bot]"`인지, `type`이 `Bot`인지 확인한다.
  3. 하나라도 어긋나면 `invalid_response`다. 이때는 아직 이슈를 보내지 않았다.
- **위조:** 봇 id로 이슈를 쓰려면 우리 앱의 설치 토큰, 곧 우리 개인 키가 필요하다.
  - 같은 저장소의 사람이나 다른 앱 봇이 같은 표지를 써도 id가 다르다. 그래서 F16과 똑같이 "다른 작성자의 같은 표지"로 연결·덮어쓰기·새 생성을 모두 멈춘다.
- **보관:** 메모리에만 두고, 프로세스가 새로 뜰 때마다 다시 확인한다. F16 규칙(계정 id를 저장·응답·로그에 넣지 않음)을 지킨다.
  - 앱 이름을 바꿔 slug가 달라지면, 다음 발급 때 받은 새 `app_slug`로 다시 조회한다.
- **쓰지 않는 것:** `performed_via_github_app`은 공식 스키마에서 null일 수 있다. 설치 토큰으로 만든 이슈에 채워지는지도 확인하지 못해 대조에 쓰지 않는다.

### 4.3 중복 방지·응답 유실·재시작 보장

| F16 보장 | 앱 방식에서 |
|---|---|
| 짧은 트랜잭션으로 전송 권한을 원자적으로 잡는다(`_claim`) | 그대로다. 토큰 발급은 권한을 잡기 **전에** 끝낸다. 지금도 publish·sync는 `_require_token` 다음에 `_claim`을 부른다. 발급이 실패하면 링크 상태가 바뀌지 않는다(계약 726행) |
| 생성 전 closed 포함 전체 목록에서 표지를 대조하고, 상한이면 멈춘다 | 그대로다. 대조 기준 id만 봇 id다 |
| 결과를 모르는 생성은 unknown이고, 다시 POST하지 않는다 | 그대로다. 발급·설치 조회·봇 조회 단계의 시간 초과·5xx는 이슈를 보낸 적이 없으므로 "보냈을 수 있음"이 아니다. 이 단계 실패는 **절대 unknown이 되지 않는다**(시간 초과는 504 `timeout`으로만 알린다) |
| 받은 번호를 상태·라벨 반영보다 먼저 저장한다 | 그대로다 |
| 재시작 때 sending은 unknown이 된다 | 그대로다. 토큰 캐시는 메모리에 있으므로 재시작 뒤 새로 발급한다(무해) |
| 동시 요청은 중복 POST를 보내지 않는다 | 그대로다. 발급과 캐시 접근도 `_network` 잠금 안에서 하므로 동시 발급이 없다 |
| (새) 한 흐름 안에서 토큰 만료 | 남은 시간이 10분 이상인 토큰만 쓴다. 한 흐름은 최악이 목록 10쪽에 쓰기 몇 번(요청마다 10초 제한)이라 몇 분 안에 끝난다. 흐름 도중에는 만료되지 않는다 |
| (새) 도중의 401(설치 제거, GitHub에서 키 삭제, 토큰 폐기) | 캐시를 버린다. 그 요청은 자동으로 다시 보내지 않는다. 생성 POST의 401은 처리되지 않은 것이므로 F16과 같이 `failed`(unknown 아님)다. 다음 사용자 동작에서 새로 발급한다 |

## 5. 기존 경로·우선순위·작성자가 다른 링크

- **남긴다:**
  - `MOA_GITHUB_TOKEN`: 개발·시험·비상용이다. NAS에서도 동작한다.
  - GCM: 개발 PC 전용으로 남기고 8780·NAS에서는 쓰지 않는다. 없앨지는 사용자 결정이다(12절).
- **선택 규칙**(`create_app` 때 한 번 정한다):
  1. 앱 설정 두 키(`MOA_GITHUB_APP_CLIENT_ID`, `MOA_GITHUB_APP_PRIVATE_KEY_FILE`)가 모두 있으면 앱 방식이다.
  2. 둘 중 하나만 있으면 불완전한 설정이다. `authentication`(503)이고 외부 요청은 0이다.
  3. 앱 방식인데 `MOA_GITHUB_TOKEN`이 비어 있지 않거나 `MOA_GITHUB_USE_GIT_CREDENTIALS=1`이면 충돌이다. 2와 같이 처리하고 `github_credentials`도 부르지 않는다.
  4. 앱 설정이 없으면 지금 F16 그대로다(환경 토큰 → GCM).
  - 자격 증명 설정 문제를 `authentication`으로 두는 것은 지금 코드를 따른 것이다. 지금 코드는 자격 증명이 없으면 연동 상태 `authentication`, publish 503 `authentication`을 낸다. `unconfigured`는 저장소 설정 문제에만 쓴다.
- **실행 중 자동 전환 금지:** 앱 방식이 실패했다고 개인 토큰이나 GCM으로 넘어가지 않는다.
  - 작성자가 바뀌면 표지 대조 기준이 바뀌어, 앞선 시도가 만든 이슈를 알아보지 못하고 새로 만들 수 있다.
  - 사용자가 의도하지 않은 계정 이름으로 공개될 수도 있다.
- **작성자가 다른 기존 링크**(지금 0행):
  - **번호를 아는 링크**(published·failed): refresh·sync·공개 요약 다시 반영은 번호로만 GET·PATCH·라벨을 고친다. 작성자와 무관하다.
    - 공식 권한표에서 `PATCH /repos/{owner}/{repo}/issues/{issue_number}`는 Issues write다. 앱이 남이 쓴 이슈도 고칠 수 있다고 보지만, 실제로는 확인하지 못했다(13절).
  - **번호 없는 unknown:** refresh는 지금 방식의 계정 id로만 대조한다.
    - 옛 계정이 쓴 표지는 "다른 작성자"가 되어 409로 멈춘다. 중복은 생기지 않지만 저절로 풀리지도 않는다.
  - **처리:** 방식을 바꾸기 전에 "번호 없는 unknown·sending 0건"을 확인한다(11절 2단계).
    - 있으면 옛 방식으로 refresh해 번호를 찾은 뒤 바꾼다.
    - 앱에서 옛 방식으로 되돌릴 때도 같다.
  - **채택하지 않은 대안:** 옛 계정 id를 `moa_instance`에 남겨 함께 믿는 방법이다.
    - F16의 계정 id 저장 금지 규칙을 바꿔야 하고, 그 id가 백업 zip에 들어간다.
    - 지금 0행이라 얻는 것도 없다.

## 6. 사용자가 GitHub 웹에서 할 일 (한 번)

대상 저장소를 소유한 계정으로 로그인한다. 로그인은 이 설정 때만 필요하다. 저장소가 조직 소유이면 조직 설정에서 하며, 조직 소유자이거나 앱 관리 권한이 있어야 한다.

1. **앱 만들기**([등록 문서](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app))
   - 개인 계정: 오른쪽 위 프로필 사진 → **Settings** → 왼쪽 **Developer settings** → **GitHub Apps** → **New GitHub App**.
   - 조직: 프로필 사진 → **Your organizations** → 그 조직의 **Settings** → **Developer settings** → **GitHub Apps** → **New GitHub App**.
2. **입력**
   - **GitHub App name:** 34자 이하이고 GitHub 전체에서 유일해야 한다.
     - 공개 이슈에 `이름[bot]`(소문자, 공백은 `-`)으로 보인다.
     - 실명·개인 계정명·금융 정보를 넣지 않는다.
   - **Homepage URL:** 저장소 주소나 계정 주소.
   - **Callback URL:** 비운다. **Request user authorization (OAuth) during installation:** 끈다. **Enable Device Flow:** 끈다. **Setup URL:** 비운다. 사용자 토큰을 쓰지 않으므로 **Expire user authorization tokens**는 상관없다.
   - **Webhook → Active:** **끈다.** 이 서버는 웹훅을 받지 않는다.
   - **Permissions → Repository permissions:**
     - **Issues: Read and write**.
     - **Metadata: Read-only**(필수 항목, 자동으로 선택된다).
     - 나머지는 모두 **No access**다. Organization·Account permissions도 주지 않는다.
   - **Where can this GitHub App be installed?:** **Only on this account**.
   - **Create GitHub App**을 누른다.
3. **Client ID 적어 두기:** 앱 설정 첫 화면의 Client ID는 비밀이 아니다. 서버 설정에 넣는다. App ID도 같은 화면에 있다.
   - 공식 JWT 문서는 `iss`에 둘 다 받지만 "Use of the client ID is recommended"라고 한다.
4. **개인 키 만들기**([키 관리 문서](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/managing-private-keys-for-github-apps))
   - 앱 설정 → **Private keys**(Key pairs) → **Generate a private key**를 누르면 `.pem` 파일(PKCS#1 RSAPrivateKey)이 내려받아진다.
   - 키는 만료가 없고 앱당 25개까지 만들 수 있다.
   - 이 파일을 대화·메일·저장소·클라우드 드라이브에 올리지 않는다.
   - 바로 7.1절의 자리로 옮기고, 다운로드 폴더 사본은 지운다(휴지통 포함).
   - 선택: 아래 명령의 결과를 GitHub 화면의 지문과 비교한다.
     ```
     openssl rsa -in <키 파일> -pubout -outform DER | openssl sha256 -binary | openssl base64
     ```
5. **설치**([설치 문서](https://docs.github.com/en/apps/using-github-apps/installing-your-own-github-app))
   - 앱 설정 → **Install App** → 저장소 소유 계정 옆 **Install**을 누른다.
   - **Only select repositories**에서 대상 저장소 **하나**만 고르고 **Install**을 누른다.
6. **끝:** 이 뒤로 GitHub 로그인을 유지할 필요가 없다. 서버 설정은 총괄·원장이 한다(9.1절, 11절).
   - 사용자가 넘길 것은 Client ID와 키 파일을 둔 자리뿐이다. 키 파일 자체는 넘기지 않는다.

## 7. 개인 키·JWT·토큰 보관과 노출 방지

### 7.1 위치

| 환경 | 자리 | 비고 |
|---|---|---|
| 8780(이 PC) | 메인 저장소의 Git 무시 폴더 `.team\secrets\` 아래 키 파일(총괄 안) | 8780 실행 폴더(`maemae-moa-release-8780`) 밖, 데이터 폴더(`.demo\data-auto`) 밖이다. 기동 설정 JSON에는 경로만 넣는다 |
| 8780 대안 | 저장소 밖 전용 폴더(예: `%LOCALAPPDATA%` 아래) | `.team`은 메인 저장소 작업 트리 안이라, 그 폴더에서 일하는 도구·에이전트가 읽을 수 있고 `git clean -x`에 지워진다. 사용자 결정이다 |
| NAS | 데이터(`/data`)·백업(`/backup`) 볼륨과 다른 NAS 폴더의 키 파일 하나를 컨테이너 `/run/secrets/github-app.pem`에 **읽기 전용**으로 연결한다 | compose 파일 형식이 2.4(DSM 7.1.1 Docker 20.10.3)라 `secrets:` 최상위 항목을 쓰지 않는다(이 항목은 형식 3.1부터다). 단일 파일 bind mount `:ro`로 한다. 그 NAS 폴더는 Hyper Backup 작업에서 뺀다. 키는 새로 만들면 되므로 백업할 이유가 없다 |
| 개발·시험 | 실제 키를 쓰지 않는다 | 시험 중 TEMP에 만든 가짜 키만 쓴다 |

- 환경 변수에 키 **내용**을 넣는 방식은 지원하지 않는다. 경로만 받는다.
  - 공식 문서도 환경 변수 보관은 환경에 접근한 공격자가 읽을 수 있어 약하다고 한다. 컨테이너에서는 `docker inspect`에도 보인다.

### 7.2 파일 권한

- **Windows(8780):** 상속을 끊고 8780을 돌리는 사용자만 읽게 한다. 폴더도 같이 한다.
  ```
  icacls <키 파일> /inheritance:r /grant:r "<사용자>:(R)"
  ```
  - 원장 helper가 이전 보호 입력처럼 "현재 사용자 전용 ACL"을 참/거짓으로 확인한다.
  - 코드는 Windows ACL을 읽지 않는다. 표준 라이브러리만으로는 어렵다.
- **NAS:** 키 파일 소유자는 `MOA_UID`, 권한은 `0400`, 폴더는 `0500`이다.
  - DSM 공유 폴더 ACL과 POSIX 모드가 어떻게 섞이는지는 확인하지 못했다. NAS 반영 때 실기로 확인한다.
- **코드 검사(POSIX만):** 다른 사용자(o) 권한 비트가 하나라도 있으면 거절한다(`authentication` 503, 요청 0).

### 7.3 코드에서 막는 것

- **키 경로:** 절대 경로, 일반 파일, 16 KiB 이하여야 한다.
  - 데이터 폴더 안이면 거절한다. 전체 백업 zip에 들어간다.
  - `web/` 안이면 거절한다. 정적 파일로 나갈 수 있다.
  - 이 검사는 데이터 폴더를 아는 `Runtime.ensure_ready` 때 한다.
- **키 내용:** 서명할 때만 읽고 바로 버린다. 파싱한 키 객체를 오래 들고 있지 않는다.
  - 발급마다 다시 읽으므로, 키를 바꾸면 재시작 없이 다음 발급부터 새 키를 쓴다.
  - 암호 없는 PEM(PKCS#1·PKCS#8)이고 RSA 2048비트 이상만 받는다.
- **응답·DB·백업·로그·repr:** 개인 키, 지문, JWT, 설치 토큰, 설치 id, 봇 id, 키 경로를 넣지 않는다.
  - 오류는 정해진 코드와 한국어 문장뿐이다. `cryptography`의 예외 문구도 버린다(`from None`).
  - 앱 쪽 객체의 `__repr__`도 `GitHubService`처럼 값을 내지 않는다.
- **토큰 모양:** GitHub가 새 설치 토큰 형식(`ghs_APPID_JWT`, 40자 아님)을 단계적으로 들이고 있다(Apps REST 문서). 그래서 길이·모양을 가정하지 않는다.
  - 지금의 `_clean_token`은 "ASCII 한 줄"만 보므로 그대로 쓴다.
- **보내는 곳:** JWT는 앱 경로 두 곳에만, 설치 토큰은 저장소·사용자 경로에만 보낸다. 출처 고정과 redirect를 따르지 않는 것은 그대로다.
- **`.gitignore`(총괄):** `*.pem`을 더하기를 권한다. `.team/`은 이미 무시된다.

### 7.4 토큰 캐시·만료·시계 오차

- **캐시:** 메모리에 하나만 둔다(저장소가 하나다). DB·파일에 쓰지 않는다.
  - 공식 모범 사례("You should cache tokens that you create")대로 다시 쓴다.
  - 남은 시간이 10분 이상일 때만 다시 쓴다.
- **남은 시간 계산:** GitHub 시계를 기준으로 한다.
  - 같은 응답의 `expires_at`과 `Date` 헤더의 차이를 유효 기간으로 보고, 받은 순간의 단조 시계에 더한다. 이 PC 시계가 틀려도 캐시 판단은 맞다.
  - `Date`가 없으면 `min(expires_at - 지금, 60분)`으로 본다.
- **JWT 시각:**
  - `iat = 지금 - 60초`: 공식 권장값이다("we recommend that you set this 60 seconds in the past").
  - `exp = 지금 + 5분`: 공식 상한 10분 안쪽이다.
  - 이 PC 시계가 GitHub보다 약 1분 넘게 빠르거나 5분 넘게 느리면 거절될 수 있다.
- **시계 보정:** JWT 요청이 401이고 응답 `Date`가 이 PC 시계와 30초 넘게 다르면, 그 차이를 메모리에 두고 **한 번만** JWT를 다시 만든다.
  - 설치 조회·토큰 발급은 저장소를 쓰지 않으므로 다시 보내도 안전하다.
  - 그래도 401이면 `authentication`이다.
  - 차이가 10분을 넘으면 오류 문장에 서버 시계 안내를 붙인다. 코드는 `authentication` 그대로다.
- **캐시 버리기:** 설치 토큰 요청이 401이면 토큰 캐시를 버린다. 설치 조회·발급이 404면 설치 id 캐시도 버린다.
- **폐기 경로:** 설치 토큰 폐기 경로는 부르지 않는다. 1시간 뒤 저절로 끝나고, 종료 때 부르면 종료가 네트워크에 묶인다.
- **쓰기 간격:** 토큰 발급 POST도 지금의 쓰기 간격(1초)과 한도 대기를 따른다. 따로 예외를 두지 않는다.

### 7.5 키가 샜을 때

1. GitHub 앱 설정에서 새 키를 만든 뒤 옛 키를 지운다(공식: 새 키를 먼저 만들어야 옛 키를 지울 수 있다).
2. 서버의 키 파일을 새 키로 바꾼다. 발급마다 파일을 읽으므로 재시작은 필요 없다.
3. 이미 나간 설치 토큰은 최대 1시간 유효하다. 급하면 저장소에서 앱 설치를 제거한다. 이미 나간 토큰이 그 즉시 무효가 되는지는 확인하지 못했다.

## 8. 의존성

- **필요한 것:** RS256 서명, 곧 RSA PKCS#1 v1.5 + SHA-256이다.
  - 표준 라이브러리에는 RSA 서명이 없다.
  - JWT 조립(base64url, JSON, 점 연결)은 표준 라이브러리로 충분하므로 PyJWT는 필요 없다.
- **지금 있는지:** 없다.
  - `.venv`(Python 3.12.3)에 `cryptography`·PyJWT·`cffi`가 없다.
  - `requirements.txt`와 `requirements.lock.txt`에도 없다.
  - NAS 이미지(`python:3.12-alpine3.24`, `pip install --only-binary=:all: -r requirements.lock.txt`)에도 없다.
- **안 A(추천): `cryptography`를 더한다.**
  - **PyPI 확인(2026-11-30):**
    - `cryptography` 50.0.2에 `cp311-abi3-musllinux_1_2_x86_64` wheel(약 5.0MB, Python 3.12에서 쓸 수 있음)과 `cp311-abi3-win_amd64` wheel이 있다.
    - 의존성은 `cffi>=2.0.0`과 `pycparser`(순수 Python)다. `cffi` 2.1.1에는 `cp312-cp312-musllinux_1_2_x86_64`와 `cp312-cp312-win_amd64` wheel이 있다.
    - NAS(DS220+)의 CPU는 x86_64(Celeron J4025)다(`docs/nas-deploy.md`).
    - 그래서 `--only-binary` 빌드가 될 것으로 본다. 실제 빌드는 하지 않았다.
  - **쓰는 범위:** `serialization.load_pem_private_key`, `private_key.sign(data, padding.PKCS1v15(), hashes.SHA256())`, 키 크기 확인뿐이다.
    - 앱 방식일 때만 함수 안에서 import한다. 다른 방식이나 기존 시험은 메모리를 더 쓰지 않는다.
  - **할 일(총괄):**
    - `requirements.txt`에 `cryptography`를 더한다.
    - lock에 `cryptography`·`cffi`·`pycparser`를 고정한다.
    - `.venv`에 설치하고 NAS 이미지를 다시 빌드한다.
- **안 B: 표준 라이브러리로 직접 구현한다.**
  - 할 일: PEM을 DER로 풀고 PKCS#1의 정수 9개를 파싱한다. EMSA-PKCS1-v1_5(SHA-256 DigestInfo)로 부호화해 `pow(m, d, n)`으로 서명하고, `pow(s, e, n)`으로 스스로 검증한다.
  - 크기: 80~120줄이다.
  - 장점: 의존성이 0이다.
  - 단점:
    - 직접 만든 암호 코드다. Python 정수 연산은 일정 시간이 아니어서 시간 부채널 대책이 없다. 서명은 한 시간에 한 번 안팎이라 위험은 낮다고 본다.
    - PKCS#8과 키 검증을 따로 써야 한다.
    - 시험의 서명 검증도 같은 계열 코드가 되어 독립성이 떨어진다.
  - 비추천이다. 의존성을 늘릴 수 없을 때만 쓴다.

## 9. 바뀌는 것

### 9.1 설정 키 (서버 환경, `create_app` 때 한 번 읽는다)

| 키 | 값 | 비고 |
|---|---|---|
| `MOA_GITHUB_ENABLED` | `1` | 그대로 |
| `MOA_GITHUB_REPOSITORY` | `owner/repo` | 그대로 |
| `MOA_GITHUB_APP_CLIENT_ID` (새) | 앱 Client ID | 비밀 아님. JWT `iss`로 쓴다. ASCII `[A-Za-z0-9._-]{1,64}`가 아니면 자격 증명 설정 오류다 |
| `MOA_GITHUB_APP_PRIVATE_KEY_FILE` (새) | 키 파일 절대 경로 | 키 내용이 아니다 |
| `MOA_GITHUB_TOKEN`, `MOA_GITHUB_USE_GIT_CREDENTIALS` | 앱 방식이면 비운다 | 함께 있으면 충돌(5절) |

설치 id 설정 키는 두지 않는다. 저장소로 찾는다.

### 9.2 파일과 담당

| 파일 | 담당 | 내용 |
|---|---|---|
| `app/github_app.py`(새) | Backend | 설정 확인, 키 읽기·서명, JWT, 설치 조회, 토큰 발급·캐시, 봇 id, 시계 보정 |
| `app/github.py` | Backend | 자격 증명 선택(사용자 토큰·GCM·앱)을 하나로 정리, `_account`를 방식별로, 401이면 캐시 버리기, 문구 |
| `app/config.py`, `app/main.py`, `app/runtime.py` | Backend | 새 설정 키 이름, `create_app(..., github_clock=None)` 시험 경계(JWT 시각·토큰 만료용), 키 경로 위치 검사 |
| `requirements.txt`, `requirements.lock.txt`, `.gitignore` | 총괄 | `cryptography`(8절), `*.pem` |
| `docs/api-contract.md` | 총괄 | F16 문장 수정 또는 F17 절(4.1절) |
| `web/issues-github.js` | Frontend | 문구(9.5절), `author_kind`를 받기로 하면 게시자 표시 |
| `tests/` | Reviewer | F17 시험, FakeGitHub 확장(10절) |
| `deploy/docker-compose.yml`, `deploy/nas.env.example`, `docs/nas-deploy.md` | NAS | 비밀 파일 연결(NAS 반영 때) |
| 8780 helper, 운영 문서 | Ledger | 11절 순서 |

스키마(4)와 DB는 바뀌지 않는다.

### 9.3 API

- 경로, 응답 키, 상태 코드, `reason`·`error_code` 값을 바꾸지 않는다.
- **선택(사용자 결정):** `GET /api/integrations/github`와 미리보기 응답에 `author_kind: "app" | "user" | null`을 더한다.
  - 등록 전에 화면에서 누구 이름으로 공개되는지(봇인지 개인 계정인지)를 알릴 수 있다.
  - 계정 이름·id는 내지 않는다.

### 9.4 발급 단계 오류 분류

아래는 모두 이슈를 보내기 전이다. 링크 상태를 바꾸지 않고 unknown도 아니다.

| 상황 | GitHub 응답 | 코드 / HTTP | 연동 상태 reason |
|---|---|---|---|
| 앱 설정이 하나만 있음, 다른 방식과 충돌, 키 파일 없음·못 읽음·형식 오류·권한 넓음·금지 위치 | 요청 안 보냄 | `authentication` / 503 | `authentication` |
| JWT 거절(Client ID·키 불일치, GitHub에서 키 삭제, 보정 뒤에도 시계 오차) | 401 | `authentication` / 502 | `authentication` |
| 앱이 대상 저장소에 설치되지 않음 | 설치 조회 404 | `permission` / 502 | `permission` |
| 설치가 일시 중지됨 | `suspended_at` 값 있음, 또는 발급 403 | `permission` / 502 | `permission` |
| 요청한 권한·저장소를 설치가 주지 못함 | 발급 422, 또는 응답의 permissions·repositories 불일치 | `permission` / 502 | `permission` |
| 요청 한도 | 403·429 + 한도 신호 | `rate_limit` / 502 | `rate_limit` |
| 연결 실패 / 시간 초과 | — | `unreachable` 503 / `timeout` 504 | `unreachable` |
| GitHub 5xx·3xx(저장소 이름 변경의 301 포함) | 5xx, 3xx | `upstream` / 502 | `unreachable` |
| 응답 모양 이상(봇 `login`·`type` 불일치 등) | 200·201 | `invalid_response` / 502 | `unreachable` |

- 지금의 `_failure`는 5xx를 "보냈을 수 있음"으로 표시한다. 발급 단계에서는 보낸 이슈가 없으므로 이 표시를 끈다.
- 연동 상태의 reason 대응은 지금의 `_REASONS` 표(그 밖은 `unreachable`)와 같다.

### 9.5 문구

- **서버 `MESSAGES["authentication"]`:**
  - 지금: "… 서버의 토큰 설정을 확인해 주세요."
  - 고칠 안: "… 서버의 GitHub 앱 키·토큰 설정을 확인해 주세요."
- **새 상세 문장**(코드는 `authentication` 그대로):
  - 충돌: "GitHub 앱 설정과 토큰 설정이 함께 있습니다. 하나만 남겨 주세요."
  - 키: "GitHub 앱 개인 키 파일을 쓸 수 없습니다(없음·형식·권한·위치). 서버 설정을 확인해 주세요."
  - 시계: "서버 시계가 GitHub와 많이 어긋나 GitHub 앱 인증에 실패했습니다. 서버 시간을 맞춰 주세요."
- **`UNSUPPORTED_CREDENTIAL_MESSAGE`:**
  - 지금: "… 사용자 토큰이나 Git Credential Manager를 써 주세요."
  - 고칠 안: "… GitHub 앱 설정이나 사용자 토큰을 써 주세요."
- **앱 미설치 상세**(코드 `permission`): "GitHub 앱이 대상 저장소에 설치되어 있지 않거나 이슈 쓰기 권한이 없습니다."
- **화면 `REASON_TEXT`:**
  - `authentication`("서버의 자격 증명을 확인해 주세요")은 그대로 맞다.
  - `permission`에 "(GitHub 앱이 이 저장소에 설치됐는지 확인)"을 더할지는 Frontend가 판단한다.
- **`author_kind`를 채택하면** 미리보기의 공개 범위 줄 아래에 게시자를 표시한다.
  - 앱: "게시자: 매매모아 GitHub 앱(봇)".
  - 사용자: "게시자: 서버에 설정된 GitHub 개인 계정(계정 이름이 공개됩니다)".

## 10. 시험 계획

모든 시험은 합성 TEMP 데이터와 가짜 GitHub로 하고, 실제 GitHub에는 요청 0이다.

### 10.1 준비

- **가짜 키:** 시험을 시작할 때 `cryptography`로 RSA 2048 키를 만들어 TEMP의 PEM 파일로 둔다.
  - 저장소에는 PEM을 넣지 않는다. 가짜라도 비밀 검색에 걸린다.
- **FakeGitHub 확장(Reviewer):**
  - `GET /repos/{o}/{r}/installation`과 `POST /app/installations/{id}/access_tokens`는 JWT를 검증한다.
    - 공개 키로 RS256 서명을 확인한다.
    - `iss`를 확인한다.
    - `iat`가 가짜 지금 이하인지, `exp - iat`가 10분 이하인지, `exp`가 지금보다 뒤인지 본다.
  - 발급은 본문을 기록하고 합성 토큰, `expires_at`, `Date`를 돌려준다.
  - `GET /users/{slug}%5Bbot%5D`를 추가한다.
  - 설치 토큰으로 만든 이슈의 `user`는 `{id: 봇 id, login: slug[bot], type: Bot}`이다.
  - 경로와 인증이 어긋나면 401이다: JWT로 저장소 경로를 부를 때, 설치 토큰으로 앱 경로를 부를 때.

### 10.2 경우

1. **행복 경로**
   - 등록하면 생성 POST가 1회다.
   - 발급 본문은 정확히 `{"repositories":[repo],"permissions":{"issues":"write","metadata":"read"}}`다.
   - 이슈 경로의 인증 헤더는 설치 토큰만, 앱 경로는 JWT만이다.
2. **캐시**
   - 1시간 안의 두 번째 등록에서는 발급이 늘지 않는다.
   - 가짜 시계로 51분이 지나면 새로 발급한다.
   - 흐름 도중에는 만료되지 않는다.
3. **시계**
   - PC 시계가 2분 빠를 때: 첫 JWT가 401(`Date` 포함)이고, 한 번 보정한 뒤 성공한다.
   - `Date`가 없으면 `authentication`이다.
   - 보정은 한 번뿐이다.
4. **표지 대조**
   - 봇이 쓴 표지는 연결한다(다시 만들지 않는다).
   - 같은 표지를 사람(User)이나 다른 앱 봇이 썼으면 409이고 POST는 0이다.
   - unknown 뒤 refresh로 봇 표지를 찾아 복구한다.
5. **응답 유실**
   - 생성 POST가 시간 초과면 unknown이고, 다시 POST하지 않는다.
   - 발급·설치 조회·봇 조회가 시간 초과나 5xx면 링크는 바뀌지 않는다(unpublished 그대로). 응답은 504·502이고 unknown이 아니다.
6. **도중의 401:** 캐시한 토큰이 GitHub에서 폐기된 상태에서 생성 POST가 401이면 `failed`다(unknown 아님). 다음 시도에서 새로 발급한다.
7. **설정 오류**
   - 대상 설정: 앱 키 하나만, 앱+토큰, 앱+GCM.
   - 키 파일: 없음, 빈 파일, 16 KiB 초과, PEM 아님, RSA 1024, 암호 걸린 PEM, 데이터 폴더 안, `web/` 안, (POSIX) o 권한.
   - 모두 `authentication` 503이고, 외부 요청 0, `github_credentials` 호출 0이다.
8. **발급 실패 분류:** 설치 404, 일시 중지, 403, 422, 응답 permissions 부족, repositories 불일치, 봇 `login`·`type` 불일치. 9.4절 표대로 나오고 링크는 바뀌지 않는다.
9. **방식 전환**
   - 사용자 토큰 때 만든 번호 있는 링크는 앱 방식에서도 sync가 된다(같은 번호로 PATCH).
   - 사용자 토큰 때의 번호 없는 unknown은 앱 방식 refresh에서 409이고, 자동으로 다시 만들지 않는다.
10. **누출 없음**
    - 찾을 값: 키 PEM 조각, JWT, 설치 토큰, 설치 id, 봇 id, 키 경로.
    - 찾을 곳: API 응답, DB 전체 덤프, 백업 zip, 로그, 예외 문자열, `repr`, fixture 호출 기록.
11. **재시작:** sending은 unknown이 된다. 새 프로세스는 새로 발급한다.
12. **새 토큰 형식:** 40자가 넘는 합성 `ghs_` 토큰도 동작한다.
13. **동시 요청:** 두 요청이 동시에 처음 발급하려 해도 발급은 1회다.
14. **회귀:** 기존 F16 시험 전체가 사용자 토큰 방식으로 그대로 통과한다.

### 10.3 UI와 실행

- **UI:** TEMP `f16_ui_fixture.py`에 앱 방식 선택을 더한다(가짜 키를 TEMP에 만들고 `MOA_GITHUB_APP_*`를 설정). 화면 문구와 (채택하면) 게시자 표시를 본다.
- **실행 순서:** 집중 시험 → 전체 Python → UI. 총괄의 슬롯 배정에 따른다.

## 11. 8780 반영과 롤백 순서

### 11.1 선행 조건

1. F17 구현, 교차 검토, 전체 Python, UI 통합이 모두 통과한다.
2. 총괄이 main에 병합한다.
3. `.venv`에 `cryptography`를 설치한다.
   - 새 패키지를 더하는 것뿐이다.
   - 지금 돌고 있는 8765·8780 코드는 이것을 import하지 않는다.

### 11.2 반영 순서

1. **사용자:** 6절의 GitHub 웹 설정을 한다. Client ID를 전하고, 키 파일은 정한 자리에 직접 둔다. 키 파일은 대화로 보내지 않는다.
2. **원장 preflight**(읽기 전용, 참/거짓만):
   - 키 파일이 있다.
   - ACL이 현재 사용자 전용이다.
   - 키 파일이 데이터·실행·`web` 폴더 밖이다.
   - `github_links`에 `number IS NULL AND state IN ('unknown','sending')`인 행이 0건이다(지금 0행).
   - 8765 PID와 실행 폴더를 기준으로 적어 둔다.
3. **설정 새 판:** `.team`에 f16 기동 설정의 복사본을 만든다.
   - `MOA_GITHUB_APP_CLIENT_ID`와 `MOA_GITHUB_APP_PRIVATE_KEY_FILE`을 더하고 `MOA_GITHUB_USE_GIT_CREDENTIALS`를 뺀다.
   - 옛 판은 롤백용으로 그대로 둔다. 값은 문서·로그에 적지 않는다.
4. **원장 probe**(배정된 슬롯에서만):
   - 서버를 띄우지 않고, 같은 코드의 연동 확인 함수를 같은 설정으로 한 번 부른다. `ready` 참/거짓만 본다.
   - 이때 실제 GitHub에 다음을 보낸다: 설치 조회, 토큰 발급, 봇 조회, 저장소 GET.
   - 저장소 쓰기는 없다.
5. **전환:** 8780만 중지한다. 서버가 멈춘 동안 실행 폴더를 F17 커밋으로 바꾼다(웹 파일을 디스크에서 바로 읽기 때문이다). 새 설정으로 다시 시작한다. 스키마 변화는 없다.
6. **verify:** 로그인 → `GET /api/integrations/github`가 `available: true`, `reason: ready` → 로그아웃.
   - 시험 제보나 실제 이슈는 만들지 않는다.
   - 첫 실제 등록은 사용자가 자기 제보로 한다.

### 11.3 롤백과 해제

- **롤백:**
  1. 8780을 중지한다.
  2. 실행 폴더를 `0a6e93a`로 되돌리고 옛 기동 설정으로 시작한다.
  3. 스키마가 같으므로 DB 복원은 필요 없다.
  - 앱 방식에서 생긴 번호 없는 unknown은 옛 방식에서 풀리지 않는다. 롤백 전에 2단계와 같은 확인을 한다.
  - 앱이 만든 번호 있는 이슈는 옛 방식에서도 번호로 계속 고칠 수 있을 것으로 본다(저장소 소유자 계정은 쓰기 권한이 있다).
- **앱을 더 쓰지 않을 때:** GitHub에서 설치를 제거하고 키를 지운 뒤, 서버의 키 파일을 지운다.

### 11.4 NAS

- NAS 반영 때도 같은 순서로 한다.
- 이미지에 `cryptography`를 넣고, 키 파일을 bind mount(`:ro`)로 연결한다. 설정은 `MOA_GITHUB_APP_PRIVATE_KEY_FILE=/run/secrets/github-app.pem`이다.
- DSM의 NTP 시간 동기화가 켜져 있는지 확인한다.

## 12. 사용자 결정

1. **방식:** GitHub App(추천), fine-grained 토큰 임시안 먼저, 또는 토큰 임시안 뒤 App 중에서 고른다.
2. **앱:** 이름(공개되며 `이름[bot]`, 34자 이하)과 소유 계정을 정한다. 소유 계정은 대상 저장소의 소유자와 같게 하기를 권한다.
3. **의존성:** `cryptography` 추가(추천)와 표준 라이브러리 직접 구현 중에서 고른다.
4. **GCM 경로:** 개발 PC용으로 남길지(추천), 없앨지 정한다. `MOA_GITHUB_TOKEN`은 남긴다.
5. **키 자리:**
   - 8780: `.team\secrets\`(총괄 안)와 저장소 밖 전용 폴더 중에서 고른다.
   - NAS: 별도 폴더에 두고 Hyper Backup에서 빼기를 권한다.
6. **`author_kind`:** 등록 전에 게시자 종류(봇·개인 계정)를 보여 줄지 정한다.
7. **전환 시점:** 첫 실제 등록 전에 App으로 바꾸기를 권한다. 지금 0행이라 작성자가 섞이지 않는다.
8. **키 교체 주기:** 새었다고 의심될 때만 할지, 정기적으로(예: 1년마다) 할지 정한다.
9. **조직 저장소일 때:** 조직의 앱 설치 승인 절차를 거친다.

## 13. 확인하지 못한 것

실제 GitHub에서는 아무것도 시험하지 않았다(API 호출 금지). 아래는 공식 문서와 공식 action README를 근거로 한 추정이다.

- **봇 id:**
  - `GET /users/{slug}[bot]`의 `id`가 설치 토큰으로 만든 이슈의 `user.id`와 같은지 직접 확인하지 않았다.
  - 앱 이름을 바꿔도 봇 id가 같은지 모른다.
- **`GET /user`:** 설치 토큰으로 부를 때의 정확한 상태 코드를 모른다(커뮤니티 보고는 403). 공식 목록에 없다는 것만 확인했다.
- **JWT 시계 오차:** 그때의 정확한 응답(401과 `Date` 헤더가 온다고 가정했다)을 모른다. `iat`가 미래일 때 거절하는지도 모른다.
- **남의 이슈 수정:** Issues 쓰기 권한의 설치 토큰이 다른 사람이 쓴 이슈의 제목·본문·상태·라벨을 고칠 수 있는지는 권한표로만 봤다.
- **`performed_via_github_app`:** 설치 토큰 이슈에 채워지는지 모른다. 설계에서 쓰지 않는다.
- **의존성 설치:** `cryptography`·`cffi` wheel의 실제 설치와 DSM Docker 20.10.3 빌드를 하지 않았다. PyPI 파일 목록만 확인했다.
- **NAS 권한:** DSM 공유 폴더 ACL에서 POSIX 권한 검사가 맞게 동작하는지 모른다.
- **compose `secrets:`:** 형식 2.4에서 쓰지 않는다는 판단은 compose 형식 규칙에 근거했고, DSM에서 확인하지 않았다.
- **대상 저장소:** 개인 소유인지 조직 소유인지 모른다. 설정 값을 읽지 않았다.
- **설치 제거:** 이미 나간 설치 토큰이 즉시 무효가 되는지 모른다.
- **2차 한도:** 토큰 발급이 "콘텐츠 생성" 2차 한도에 들어가는지 모른다. 시간당 1회 안팎이라 영향이 없다고 본다.
- **openssl:** 이 PC에 지문 확인용 `openssl`이 있는지 보지 않았다(선택 단계).

## 14. 출처 (2026-11-30 읽음)

- JWT 만들기: https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-json-web-token-jwt-for-a-github-app
- 설치 토큰 발급: https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app
- 앱 등록: https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app
- 자기 앱 설치: https://docs.github.com/en/apps/using-github-apps/installing-your-own-github-app
- 개인 키 관리: https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/managing-private-keys-for-github-apps
- 앱 모범 사례: https://docs.github.com/en/apps/creating-github-apps/about-creating-github-apps/best-practices-for-creating-a-github-app
- Apps REST(`GET /repos/{owner}/{repo}/installation`, `POST /app/installations/{id}/access_tokens`, 새 토큰 형식): https://docs.github.com/en/rest/apps/apps
- 설치 토큰으로 쓸 수 있는 경로: https://docs.github.com/en/rest/authentication/endpoints-available-for-github-app-installation-access-tokens
- 앱 권한표(Issues·Metadata): https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps
- Issues REST(`performed_via_github_app` 스키마): https://docs.github.com/en/rest/issues/issues
- REST 한도: https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api
- 개인 토큰 관리(fine-grained 만료·사용자 종속): https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens
- `repository_dispatch`: https://docs.github.com/en/rest/repos/repos#create-a-repository-dispatch-event
- 봇 사용자 id 조회(GitHub 관리 action README): https://github.com/actions/create-github-app-token
- PyPI 파일 목록: https://pypi.org/project/cryptography/50.0.2/#files , https://pypi.org/project/cffi/2.1.1/#files
- 저장소 안: `docs/api-contract.md` F16, `app/github.py`, `docs/reviews/f16-github-ops.md`, `docs/nas-deploy.md`, `deploy/Dockerfile`, `deploy/docker-compose.yml`
