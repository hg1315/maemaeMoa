# F17 GitHub App 독립 코드 검토 (원장, 보안·운영)

- **대상:** `work/claude-f17-github-app-server` `6ea3c87`(기준 `4ec7994`). 바뀐 파일:
  - 새 파일 `app/github_app.py`.
  - `app/github.py`, `app/config.py`, `app/main.py`, `app/runtime.py`.
  - 합계 701줄 추가, 61줄 삭제.
- **기준 문서:**
  - 계약 F17(main `5685b1d`, `docs/api-contract.md:736-775`).
  - 설계 3판(`docs/design/github-app-no-login.md`).
  - 원장 설계 검토(`docs/reviews/f17-github-app-design.md`).
- **방법:** 구현자 보고는 보지 않고, 코드를 읽어 계약 문장과 줄 단위로 대조했다. 그다음 f17-test python으로 짧은 확인을 두 번 돌렸다(4절).
  - 환경: Python 3.12.3, cryptography 50.0.2, httpx 0.28.1, uvicorn 0.54.0.
  - 가짜 키는 TEMP에 두었다.
  - 가짜 GitHub는 RS256 서명과 `iss`·`iat`·`exp`를 검증한다.
- **하지 않은 것:** 실제 GitHub 요청, `%LOCALAPPDATA%\MaemaeMoa\` 접근, 설치, 전체 Python·UI 시험, 코드 수정, 8765·8780·NAS·메인 폴더 변경.
- 줄 번호는 모두 `6ea3c87` 기준이다.

## 1. 결론

- **막음 0, 고쳐야 함 2, 권고 4, 계약 의문 1.**
- **지키는 것:**
  - 중복 방지·응답 유실·재시작 보장(F16), 잠금 순서, unknown 분류.
  - JWT와 설치 토큰이 가는 경로, 출처 고정·redirect 불허.
  - 비밀 대상 여섯 가지(키, JWT, 설치 토큰, 설치 id, 봇 id, 키 경로)의 비노출.
  - 충돌 판정(R7)과 키 경로 검사(R1, junction 포함).
  - 시계 보정 한 번, 60초 쉬기, 401 때 캐시 버리기.
  - 계약대로 들어갔고, 가짜 GitHub 확인 25개가 모두 통과했다.
- **고쳐야 함 두 건:**
  - **K1:** `link` 해석에서 따옴표 없는 `rel`을 읽지 못한다.
  - **K2:** 작성자 자기 확인의 "일치" 기록이 실제 서버 기록에 남지 않는다.
  - 둘 다 지금의 실제 GitHub에서 중복이나 누출을 만들지는 않는다. 다만 계약 문장(760·756행)을 어기고, 고치는 데 몇 줄이면 된다. 8780 반영 전에 고친다.

## 2. 지적

### 고쳐야 함

#### K1. `rel` 값을 따옴표 없이 쓴 항목을 읽지 못하고, 그 항목이 next면 목록 끝으로 본다 (`app/github.py:222`, `238`, `244-253`)

- **원인:** `_LINK_REL`은 `"([^"]*)"|([^\s;,"]+)` 둘 중 하나를 잡는다. 그런데 `re.findall`은 잡지 않은 쪽 묶음을 `None`이 아니라 빈 문자열로 돌려준다.
  - 그래서 `quoted if quoted is not None else bare`(238행)는 따옴표 없는 `rel=next`에서 늘 빈 문자열을 고른다.
- **재현**(`_has_next`, page=1):

  | `link` | 결과 |
  |---|---|
  | `<…page=2>; rel="next", <…page=5>; rel="last"` | `True` (맞음) |
  | `<…page=2>; rel=next` | `invalid_response` (안전 쪽) |
  | `<…page=2>; rel=next, <…page=5>; rel="last"` | **`False` = 목록 끝** |
  | `<…page=%C2%B2>; rel="next"` | **`ValueError`** |

- **영향:**
  - 셋째 줄에서는 읽지 못한 next를 끝으로 받는다. 표지가 다음 쪽에 있으면 새로 만든다. 곧 B1이 막으려던 중복이다.
  - 계약 760행("`rel`을 읽을 수 없으면 `invalid_response`로 멈춘다")과도 다르다.
  - RFC 8288은 따옴표 없는 `rel`을 허용한다. GitHub는 지금 따옴표를 쓰므로 당장의 위험은 없다.
- **같은 자리의 작은 문제:** `isdigit()`(253행)는 `²` 같은 위첨자 숫자를 참으로 보지만, `int()`는 실패한다.
  - 생성 경로에서는 이 `ValueError`가 `_run`의 `except BaseException`(871-876행)으로 가서, 아무것도 보내지 않았는데 **unknown**이 된다.
  - refresh에서는 500이 된다.
  - 실제로 일어날 일은 아니지만, 고치는 자리가 같다.
- **고칠 안:**
  - 238행을 `quoted or bare`로 바꾼다.
  - 읽을 수 있는 `rel` 토큰이 하나도 없는 항목이 있으면 그것만으로 `invalid_response`로 한다.
  - 253행은 ASCII 숫자만 받는다(`re.fullmatch(r"[0-9]{1,6}", …)`).
- **시험에 더할 것:** 표의 셋째·넷째 줄이 각각 "다음 쪽 요청 또는 `invalid_response`", "`invalid_response`"이고, 두 경우 모두 생성 POST가 0인지 본다.

#### K2. 작성자 자기 확인(R5)의 "일치" 문장은 실제 서버 기록에 남지 않는다 (`app/github_app.py:386`)

- **원인:** 일치는 `logger.info`, 불일치는 `logger.warning`(388행)으로 남긴다.
  - 앱에는 기록 설정이 없다. `basicConfig`·`dictConfig`가 없고, `moa` 기록기에 처리기도 없다.
  - uvicorn 기본 설정(`LOGGING_CONFIG`)은 `uvicorn*` 기록기만 설정하고 루트는 그대로 둔다.
  - 그래서 `moa`의 유효 수준은 WARNING이고, INFO는 버려진다.
  - 8780 기동 인수(`.team/f16-deploy-pin.json`의 `launch_args`: `--host --port --no-proxy-headers --no-access-log`)에도 기록 설정이 없다.
- **재현:** uvicorn `LOGGING_CONFIG`를 적용한 뒤 stderr를 받았다. "일치" 출력은 거짓, "불일치" 출력은 참이고, `moa` 유효 수준은 WARNING이었다.
  - 가짜 GitHub 확인(4절 1-7)에서는 루트에 DEBUG 수집기를 달아서 일치 문장이 보였다. 이것은 시험 환경에서만 그렇다.
- **영향:**
  - 계약 756행("참/거짓만 고정 문장으로 서버 기록에 남긴다")에서 "참"이 남지 않는다.
  - 첫 실제 등록 뒤 8780 stderr 기록을 볼 때 "일치"와 "아직 생성 없음"을 구별하지 못한다. R5의 목적은 봇 id 가정을 첫 등록에서 확인하는 것인데, 그 확인이 성공 쪽에서 비어 버린다.
- **고칠 안:**
  - 두 문장을 모두 WARNING 이상으로 남긴다. 고정 문장이라 값은 없다.
  - 루트 수준을 INFO로 올려서 고치지는 않는다(권고 C3).
  - 시험은 `assertLogs`가 아니라 기본 기록 설정에서 stderr에 나오는지로 본다.

### 권고

- **C1. 토큰을 받은 뒤의 실패는 쉬지 않아, 조회할 때마다 설치 토큰을 새로 만든다**(`app/github_app.py:53`, `392-396`, `452-456`, `469-474`, `492-496`)
  - 60초 쉬기는 상태 코드 401·403·404·422에만 걸린다. 이것은 계약 749행 문장과 같다.
  - 그런데 다음 실패는 토큰 발급이 **성공한 뒤** 난다. 그런데도 쉬지 않는다.
    - 발급 응답의 권한·저장소 불일치(`_accept`).
    - 봇 조회 응답의 모양 이상(`invalid_response`).
    - 봇 조회 5xx.
  - **재현:** 연동 상태를 세 번 조회하면 발급 POST가 세 번 나갔다. 봇 `type` 이상일 때와 권한 초과일 때 모두 그랬다.
    - 실제 GitHub에서는 화면을 열 때마다 1시간짜리 설치 토큰이 하나씩 생기고, 폐기 없이 버려진다.
  - **고칠 안:** `_accept`·`_bot_id`의 실패도 `_pause_on`에 넣는다. 계약 749행의 쉬기 목록에 "토큰 발급 뒤 확인 실패"를 더할지는 총괄이 정한다.
- **C2. `_fresh`가 쓰는 오류 코드**(`app/github.py:587-592`)
  - 잠금 뒤 남은 시간이 1분 미만이면 `unreachable` 503과 "남은 시간이 짧아" 문장을 낸다. `failed`이고 unknown이 아니어서 계약 750행에 맞다.
  - 다만 상태 객체에는 `error_code = unreachable`이 남는다. 화면은 이 값을 "GitHub에 연결하지 못했습니다"로 보인다(`web/issues-github.js:43`, 프런트 브랜치).
  - 계약에는 이 경우의 코드가 없다(6절).
- **C3. httpx의 INFO 기록에는 설치 id가 든 URL이 들어간다**(`app/github.py:417`, httpx `_client.py:1025` `HTTP Request: %s %s …`)
  - 지금 기록 설정에서는 나가지 않는다. 루트가 WARNING이고, `httpx` 유효 수준도 WARNING인 것을 확인했다.
  - 누가 루트를 INFO로 올리면 `POST …/app/installations/{설치 id}/access_tokens`가 서버 기록에 남는다. 설치 id는 계약 746행의 비밀 대상이다.
  - **고칠 안:** `https_transport`가 있는 모듈에서 `logging.getLogger("httpx")` 수준을 WARNING으로 고정한다. 또는 운영 문서에 "루트 INFO 금지"를 적는다. K2를 루트 INFO로 고치면 바로 이 문제가 생긴다.
- **C4. 키 경로 검사는 풀린 경로만 본다**(`app/github_app.py:160-168`). 8780에서 `BASE_DIR`는 runtime worktree다.
  - 계약 745행대로 `resolve(strict=True)` 뒤에만 대조한다. 그래서 다음 경로는 받는다.
    - 저장소 안의 junction을 거쳐 저장소 밖을 가리키는 경로. 예: runtime의 `.venv` junction 아래.
  - 8780의 `BASE_DIR`는 `D:\project\maemae-moa-release-8780`이다. 그래서 메인 폴더(`.team` 포함)는 거절 범위 밖이다. F4가 피하려던 자리다.
  - **코드 쪽:** 원래 절대 경로와 풀린 경로를 둘 다 대조하면 앞의 경우가 막힌다.
  - **운영 쪽(원장, 반영 슬롯 때):** 8780 런처·helper가 설정된 키 경로를 경로 문자열만으로 본다. 풀린 경로가 `%LOCALAPPDATA%\MaemaeMoa\github-app\` 아래인지 참/거짓으로 확인한다. 폴더는 열지 않는다.

## 3. 요청 항목별 대조

| 항목 | 판단 | 근거 |
|---|---|---|
| 비밀(키·JWT·설치 토큰·설치 id·봇 id·키 경로)이 응답·DB·로그·예외·`repr`로 나가는 경로 | 막혀 있음. 잠재 하나(C3) | 아래 1 |
| 묶음 얻기와 `_claim`·`_network` 순서(교착·unknown 오분류) | 계약대로 | 아래 2 |
| B1 `link` 판정, N6 `page` 대조 | 따옴표 있는 `rel`은 맞음. 따옴표 없는 `rel`은 K1 | `app/github.py:225-255`, `676-706` |
| F3 생성 라벨 보강·실패 처리 | 계약대로 | 아래 3 |
| 충돌 판정(R7) | 계약대로 | 아래 4 |
| 키 경로 검사(R1, junction·심볼릭 링크) | 계약대로(junction 확인). 심볼릭 링크는 확인 못 함(5절) | 아래 5, C4 |
| 시계 보정이 한 번뿐인지 | 발급 한 번에 한 번 | 아래 6 |
| 60초 쉬기 | 계약대로. 발급 뒤 실패는 빠짐(C1) | 아래 7 |
| 401 때 캐시 버리기 | 계약대로 | `app/github.py:636-637`, `app/github_app.py:371-375` |
| JWT는 앱 경로에만, 설치 토큰은 저장소·사용자 경로에만 | 계약대로 | 아래 8 |
| redirect·출처 고정 | 바뀌지 않음 | `https_transport`(`app/github.py:408-426`)가 기준 커밋과 글자 하나까지 같다. `_rejected` 3xx → `upstream`(따라가지 않음) |

1. **비밀:**
   - **`repr`:** `Choice`(`app/github_app.py:89-90`)는 kind와 문제 여부만 보인다. `GitHubApp`(345-346)은 빈 이름, `Credential`(`app/github.py:270-271`)도 빈 이름이다. `GitHubError`의 문자열은 코드뿐이다(`app/github.py:169`).
   - **키 검사·읽기·서명·JWT 예외:** 플래그만 세우고 `except` 밖에서 고정 예외를 낸다(`check_key_path` 173-176, `_read_key` 190-193, `_signer` 226-229·236-239, `make_jwt` 259-262). 그래서 원래 예외가 문맥(`__context__`)으로도 이어지지 않는다. `KeyRejected` 문장에는 경로가 없다(135-139).
   - **묶음 얻기 전체:** `except Exception`으로 `authentication`만 낸다(364-367).
   - **DB:** 쓰는 열은 오류 코드뿐이다.
   - **기록:** 서버 기록은 R5의 고정 문장 둘뿐이다.
   - **확인:** 가짜 GitHub 확인에서 응답·미리보기·상태 객체, DB 두 곳의 `github_links`·`moa_instance` 행, 루트 DEBUG 기록, 예외·`repr`을 모아 여섯 가지 값을 찾았다. 모두 없었다.
2. **잠금 순서:**
   - `_credential`(572-585)은 앱 방식일 때 `bundle`에만 `_network`를 잡았다 놓는다. 다섯 흐름 모두 이것을 잠금 밖에서, `_claim`보다 먼저 부른다(integration 989, preview 1013, publish 1033, sync 1042, refresh 1057).
   - 잠금 안의 `_account`는 앱 방식이면 묶음의 봇 id만 돌려주고 네트워크를 쓰지 않는다(661-662).
   - DB 쓰기 잠금(`_claim`)을 잡은 채 `_network`를 잡는 곳이 없다. 그래서 순서는 늘 `_network` → DB이고, 거꾸로 가지 않는다.
   - **확인:**
     - 캐시를 버린 직후 publish·refresh·연동 상태를 스레드 셋으로 동시에 보냈다. 10초 안에 모두 끝났고 새 발급은 1회였다.
     - 발급 POST가 시간 초과일 때 publish는 링크 행이 없었다(unpublished 그대로).
     - 잠금 뒤 남은 시간 30초에서는 요청 0으로 `failed`였다(unknown 아님).
   - 발급 단계 오류는 `_rejected`(302-312)에서 `maybe_sent`가 없다. 계약 751행 분류와도 맞다.
3. **F3:**
   - 번호를 먼저 저장한 뒤(906행), 생성 응답에 종류 라벨이 없으면 라벨 추가를 한 번 보낸다(909-919).
   - 실패하면 `_failure(status, "issue")`가 나고, 번호가 있으므로 `failed`가 된다(`_fail` 853-854).
   - **확인:** 라벨을 뺀 생성 응답에서 라벨 POST가 1회 나갔고, 상태는 published였다.
4. **R7:**
   - 정리 전 원래 값으로 본다(`app/github_app.py:104-110`). `MOA_GITHUB_TOKEN`이 비어 있지 않거나 `MOA_GITHUB_USE_GIT_CREDENTIALS`가 `1`이면 충돌이다.
   - 충돌이면 `_credential`이 네트워크와 `github_credentials` 앞에서 503을 낸다.
   - **확인:** 앱 설정에 각각 줄바꿈 토큰, 공백 토큰, GCM `1`을 더했다. 세 경우 모두 다음과 같았다.
     - 연동 상태 `authentication`.
     - 외부 요청 0, 자격 증명 도구 호출 0.
     - `author_kind`가 null, 미리보기 visibility가 null.
   - 공백만 있는 토큰도 충돌로 본다. 이것은 설계 5절의 `env_text`(trim) 표현보다 엄격하지만, 계약 743행 "비어 있지 않으면"에는 맞는다.
5. **R1:**
   - 절대 경로 → `resolve(strict=True)` → 일반 파일, 0 < 크기 ≤ 16 KiB → `BASE_DIR`·데이터 폴더 밖 순서로 본다. Windows는 대소문자를 무시한다(`app/github_app.py:142-177`). POSIX에서는 소유자와 g·o 비트도 본다.
   - 데이터 폴더는 `Runtime._root`가 넘긴다(`app/runtime.py:57-59`).
   - **확인:** 아래는 모두 거절했고, 거절 문장에 경로가 없었다. 저장소 밖 일반 파일은 받았다.
     - 데이터 폴더 안, 상대 경로, 빈 파일, 16 KiB 초과, 폴더, 없는 파일.
     - junction → 데이터 폴더 안의 파일, junction → `BASE_DIR` 안의 파일.
     - 8.3 짧은 이름으로 준 데이터 폴더.
6. **시계:**
   - `corrected`는 발급마다 새로 시작하는 지역 값이라, 보정은 발급 한 번에 한 번이다(`app/github_app.py:404`, `419-424`).
   - 보정 값 `_offset`은 프로세스에 남는다(336, 421). 그래서 다음 발급은 처음부터 보정한 시계로 서명한다.
   - **확인:**
     - PC 시계가 2분 빠를 때 401은 1회였고, 보정 뒤 ready가 됐다.
     - 키가 맞지 않을 때(늘 401)는 JWT 요청이 2회 나가고 `authentication`이었다.
7. **쉬기:**
   - 401·403(한도 아님)·404·422 뒤 60초 동안은 같은 코드를 요청 없이 돌려준다(`app/github_app.py:53`, `355-358`, `392-396`). 한도 403·429는 `_call`의 `_blocked_until`이 먼저 처리한다.
   - **확인:** 60초 안의 반복 조회에서 요청은 0이었다. 61초 뒤에는 다시 시도했다.
8. **경로별 인증:**
   - `app_call`(407-426)이 JWT로 부르는 곳은 셋뿐이다: `GET /app`, `GET /repos/{o}/{r}/installation`, `POST /app/installations/{id}/access_tokens`.
   - 봇 조회(489)와 F16 흐름은 설치 토큰을 쓴다.
   - 발급 본문은 이름 부분만 넣는다(444-445). 응답의 `full_name`은 대소문자를 무시해 대조한다(473).
   - **확인:** 가짜 GitHub 기록에서 처음 다섯 요청은 JWT 셋 다음 설치 토큰 둘이었다. 등록 경로의 요청은 모두 설치 토큰이었다. 발급 본문은 `{"repositories":["repo"],"permissions":{"issues":"write","metadata":"read"}}`였다.

**설계 검토 지적의 코드 반영:**
- 계약대로 들어감: F1(묶음·잠금), F2(이름·대소문자), F3, R1, R3, R4, R7, B1, N5(`local_check`, 값 없이 참/거짓 둘).
- 고쳐야 할 것이 남음: B1은 K1, R4는 C1, R5는 K2.
- 코드 밖의 지적(F4, F5, F6, R2, R6, R8~R12, N1~N4)은 이번 검토 대상이 아니다.

## 4. 실행한 확인

- **실행 환경:**
  - f17-test python(`D:\project\maemae-moa-venvs\f17-test\Scripts\python.exe -I`)으로 돌렸다.
  - 대상은 `6ea3c87`의 `app/`를 TEMP에 풀어 놓은 사본이다.
  - 스크립트와 가짜 키는 저장소에 넣지 않았다.
- **가짜 GitHub 흐름(25개 모두 통과):**
  - 행복 경로: 연동 상태, 등록, 발급 재사용, 경로별 인증, 발급 본문, F3, R5(루트 DEBUG 수집).
  - B1: 30개짜리 짧은 쪽 + `rel="next"`. 쪽 2의 봇 표지에 연결했고 생성은 0이었다.
  - 잠금: 동시 세 요청.
  - 잠금 뒤 1분 미만, 발급 시간 초과.
  - 시계 보정, 쉬기.
  - 충돌 세 가지.
  - 누출 여섯 가지.
- **관찰만 한 것:** 발급 뒤 실패의 반복 발급(C1)과, 남은 시간 1분 미만의 `error_code = unreachable`(C2).
- **단위:**
  - `_has_next` 9가지(K1 표 포함).
  - `check_key_path` 12가지(5 참고). 파일 심볼릭 링크는 만들지 못했다.
  - uvicorn 기본 기록 설정에서 R5 출력(K2)과 기록기 수준(C3).
  - `choose` 6가지.
    - `USE_GIT=true`는 F16처럼 꺼짐으로 보아 앱 방식이다.
    - `USE_GIT=' 1 '`은 충돌이다.
    - 공백 Client ID와 토큰이 함께 있으면 충돌이다.

## 5. 확인 못 한 것

- **POSIX 소유자·g·o 비트 검사:** Windows라 실행하지 못하고 코드만 읽었다(`app/github_app.py:169-172`).
- **파일 심볼릭 링크:** 이 PC 권한으로는 만들 수 없었다(`OSError`). junction만 확인했고, 같은 `resolve(strict=True)`를 거친다.
- **실제 GitHub 응답 형식:** 설치 토큰 응답, 봇 조회, `link` 헤더, `Date`가 실제로 어떤 모양인지 보지 못했다. 공식 문서와 설계에 적힌 형식을 가짜로 흉내 냈을 뿐이다. 실제 `httpx` 전송도 타지 않았다(가짜 transport).
- **시험 범위:**
  - 동시성은 스레드 셋으로 한 번만 확인했다.
  - 검증 담당의 F17 시험과 전체 Python·UI는 돌리지 않았다(총괄 슬롯).

## 6. 계약 의문

- **잠금 뒤 남은 시간이 1분 미만일 때의 `error_code`**(계약 750행): 계약은 "보내지 않고 `failed`"만 정하고 코드는 정하지 않았다. 구현은 `unreachable`이다(C2).
  - 화면은 "연결하지 못했습니다"를 보인다. 실제 원인은 토큰 만료가 가까운 것이고, 다시 누르면 새로 발급해 성공한다.
  - 기존 코드 가운데 고를지(`unreachable` 유지·문구 보강, 또는 다른 값), 15개 값 밖의 새 코드를 둘지는 총괄이 정한다. 새 코드는 계약 751행의 "새 코드를 만들지 않는다"와 부딪힌다.
