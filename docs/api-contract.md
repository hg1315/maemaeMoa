# 1~3단계 구현 계약 (Claude 팀 재구현판)

범위: 본인만 쓰는 단일 소유자 로컬 앱. Python FastAPI + SQLite + Pillow, 빌드 없는 HTML/CSS/JS를 같은 출처에서 제공한다. 사진 자동 인식은 로컬 OCR로 한다("자동 인식" 절). 거래 원장과 대시보드를 둔다("거래와 대시보드" 절). 승률·보유 같은 계산값과 내보내기·설치는 "통계·보유·내보내기" 절에 있다. 외부 AI 연동, 시세 연동, 로고, NAS·Vercel 배포는 범위 밖이다. 화면 문구는 모두 한국어. 날짜 값은 달력 날짜이며 UTC 자정으로 변환하지 않는다.

이 문서는 Codex 팀의 1차 구현과 리뷰(R2)에서 드러난 문제를 반영해 다시 쓴 것이다. 1차 계약과 달라진 부분은 "1차 대비 변경" 절에 모았다.

## HTTP 공통

- 성공 본문은 아래에 적은 JSON. 오류는 항상 `{"detail": "한국어 설명 문장"}` (문자열 하나). FastAPI 기본 검증 오류 배열도 이 형태로 바꾼다. 내부 경로·스택·SQL은 노출하지 않는다.
- 상태 코드: 검증 실패 422, 미로그인 401, Origin 불일치 403, 없음 404, 이미 설정됨 409, 파일·배치 크기 초과 413, 지원하지 않는 이미지 415, 로그인 시도 제한 429.
- 세션: 같은 출처 쿠키 `moa_session`, HttpOnly, SameSite=Strict, Path=/, 14일. `MOA_SECURE_COOKIE=1`이면 Secure. 서버에는 토큰 해시만 저장한다.
- 쓰기 요청(POST·PATCH·DELETE)은 `Origin` 헤더가 있으면 검사한다. 허용: Origin의 host[:port]가 요청 `Host` 헤더와 같을 때, 또는 `MOA_ALLOWED_ORIGINS`(쉼표 구분 전체 origin)에 있을 때. 스킴은 비교하지 않는다(HTTPS 종단 프록시 뒤에서 막히지 않게). CORS 헤더는 내보내지 않는다.
- `/api/` 응답은 기본 `Cache-Control: no-store`. 예외: 썸네일·원본 이미지는 `private, max-age=604800, immutable`(인증은 계속 필요).
- 모든 응답에 `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, `Content-Security-Policy: default-src 'self'; img-src 'self' blob: data:; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`.
- 인증이 필요한 경로: `/api/auth/status|setup|login`과 `/api/devices/pair`를 뺀 모든 `/api/*`.
- `MOA_ALLOWED_HOSTS`(쉼표로 구분한 `host[:port]`)가 있으면 요청의 `Host`가 그 목록에 없을 때 400으로 거절한다(DNS 재바인딩 방지). 없으면 검사하지 않는다.
- 응답 압축: 클라이언트가 `Accept-Encoding: gzip`을 보내면 1KB 이상인 JSON·CSV·HTML·CSS·JS·SVG·manifest 응답을 gzip으로 보낸다(`Vary: Accept-Encoding`). 이미지·글꼴·zip은 압축하지 않는다. 휴대폰 회선에서 큰 목록(대시보드·캡처 목록 150KB 안팎)의 전송 시간을 줄이려는 것이다.

## 엔드포인트

- `GET /api/auth/status` → `{setup_required:boolean, authenticated:boolean, username:string|null}`
- `POST /api/auth/setup` JSON `{username,password,setup_code}` → `{username}` + 쿠키. 한 번만 가능(이후 409). username 2~40자(앞뒤 공백 제거), password 10~200자.
  - **첫 계정 보호**: 계정이 없는 서버는 시작할 때 한 번용 설정 코드(숫자 8자리)를 만들어 서버 로그에만 찍는다. 같은 PC(접속 주소가 127.0.0.1·::1)에서 온 요청은 코드 없이 되고, 그 밖의 주소에서는 `setup_code`가 맞아야 한다(없거나 틀리면 403, 5번 틀리면 코드를 새로 만들어 다시 로그에 찍는다). 밖에 열린 서버에 먼저 닿은 사람이 주인이 되는 것을 막는다.
  - `GET /api/auth/status`에 `setup_code_required:boolean`을 더한다(계정이 없고 이 요청의 주소에서는 코드가 필요할 때 true).
- `POST /api/auth/login` JSON `{username,password}` → `{username}` + 쿠키. 사용자명·비밀번호 어느 쪽이 틀려도 같은 401 문구. 같은 IP에서 10분 안에 10회 실패하면 429, 성공하면 해당 IP 실패 기록을 지운다. IPv6는 앞 64비트가 같으면 같은 IP로 센다. 여기에 더해 **서버 전체**에서 10분 안에 실패가 100회 쌓이면 그 10분이 지날 때까지 로그인·기기 연결·비밀번호 변경 시도를 모두 429로 막는다(주소를 바꿔 가며 치는 것을 늦춘다. 성공으로 풀리지 않는다).
- `POST /api/auth/logout` → `{ok:true}`, 세션 폐기, 쿠키 삭제.
- `GET /api/assets` → `{items:Asset[], total:number}`. 쿼리(빈 문자열은 무시):
  - `q`: filename·title·note·text·종목명·태그 부분 일치, 대소문자 무시. `%` `_`는 글자 그대로 취급.
  - `date`: 그 날짜에 해당하는 사진. `from`, `to`: 기간(양 끝 포함). `date_basis=record|upload`(기본 record). record 기준은 연결된 기록 날짜 중 **하나라도** 범위 안에 있어야 한다(양 끝에만 날짜가 있는 사진을 중간 기간에 포함하지 않는다). upload 기준은 `upload_date`(Asia/Seoul).
  - `instrument`, `tag`: 정규화 후 대소문자와 공백을 무시한 **정확 일치**("kodex200"으로 "KODEX 200"을 찾는다).
  - `kind`, `side`: 열거값. `side=buy`는 `buy`와 `both`, `side=sell`은 `sell`과 `both`, `side=both`는 `both`만, `side=none`은 `none`만 찾는다. `status`: `needs_review|confirmed|undated`(`undated`는 dates가 빈 사진).
  - `limit`(기본 60, 1~200), `offset`(0 이상). 범위를 벗어나거나 열거값·날짜 형식이 틀리면 422.
  - 정렬: record 기준은 가장 최근 기록 날짜 내림차순, 날짜 없는 사진은 맨 뒤. upload 기준은 uploaded_at 내림차순. 동률은 uploaded_at 내림차순, 그다음 등록 순서 내림차순.
- `POST /api/assets` multipart: `files`(1개 이상), 선택 `metadata`(편집 가능 필드의 JSON 문자열, 새로 생긴 사진에만 적용) → `{items:Asset[], duplicates:Asset[]}`.
  - 제한: 요청당 20개, 파일당 15MB, 이미지당 4천만 화소, JPEG·PNG·WebP. 확장자·MIME이 아니라 실제 디코딩한 형식으로 판정한다.
  - 한 파일이라도 잘못되면 **배치 전체를 거부**하고 아무것도 남기지 않는다(파일·DB 모두).
  - SHA-256이 같은 파일은 새로 만들지 않고 기존 Asset을 `duplicates`에 그대로 돌려준다(기존 메타데이터 불변). 같은 배치 안의 중복도 1개만 만든다.
  - 원본 바이트는 그대로 보관. 썸네일은 EXIF 방향을 적용한 WebP, 긴 변 최대 480px.
  - 업로드 파일명은 표시용으로만 저장하고 파일 경로로 쓰지 않는다. `data/`는 정적으로 공개하지 않는다.
- `GET /api/assets/{id}` → Asset
- `PATCH /api/assets/{id}` JSON 편집 가능 필드 → Asset. 배열은 통째로 교체, 생략한 필드는 그대로. 알 수 없는 필드는 422.
- `DELETE /api/assets/{id}` → `{ok:true}`. 이 사진의 DB 행과 원본·썸네일 파일만 지운다.
- `GET /api/assets/{id}/thumbnail`, `GET /api/assets/{id}/original` → 이미지 바이트. `original?download=1`이면 `Content-Disposition: attachment`(파일명은 안전하게 인코딩).
- `GET /api/instruments` → `{items:[{name, count, latest_date:string|null}]}`. count는 그 종목이 연결된 사진 수, latest_date는 그 사진들의 가장 최근 기록 날짜. 정렬: latest_date 내림차순(null 맨 뒤), 그다음 이름.
- `GET /api/tags` → `{items:[{name, count}]}` count 내림차순, 그다음 이름.
- `GET /api/calendar?month=YYYY-MM&date_basis=record|upload` → `{days:[{date:"YYYY-MM-DD", count}]}` 날짜 오름차순, 날짜별 **서로 다른 사진 수**, 0건인 날은 생략.
- `GET /api/stats` → `{assets, instruments, undated, needs_review, latest_date:string|null}`. latest_date는 연결된 기록 날짜 중 최신. 빈 DB는 0과 null.
- `GET /` → `web/index.html`, `GET /static/*` → `web/` 파일. `web/`이 없어도 API는 동작한다.

## Asset

```json
{
  "id": "uuid", "filename": "capture.jpg", "title": "기아 매수 기록",
  "uploaded_at": "2026-11-18T11:22:33Z", "upload_date": "2026-11-18",
  "dates": ["2026-02-02"], "instruments": ["기아"], "tags": ["분할매수"],
  "kind": "trade", "side": "buy", "status": "needs_review",
  "note": "", "text": "", "width": 1008, "height": 1425, "size": 130390,
  "thumbnail_url": "/api/assets/uuid/thumbnail", "original_url": "/api/assets/uuid/original"
}
```

- 편집 가능: `title, dates, instruments, tags, kind, side, status, note, text`.
- 열거값: kind `trade|holdings|profit|memo|other`(기본 other), side `buy|sell|both|none`(기본 none, `both`는 한 장에 매수와 매도가 함께 있는 캡처), status `needs_review|confirmed`(기본 needs_review).
- `dates`: 실제 존재하는 `YYYY-MM-DD`(ASCII 숫자만)만 허용, 중복 제거 후 **오름차순**으로 저장·반환. 최대 50개.
- `instruments`, `tags`: 각 이름을 유니코드 NFC로 정규화하고 앞뒤 공백 제거, 연속 공백은 하나로. 빈 이름 제거. 대소문자나 공백만 다른 이름은 같은 것으로 보고 먼저 저장된 표기를 유지한다("NAVER"가 있으면 "naver"는 "NAVER"로, "KODEX 200"이 있으면 "KODEX200"·"kodex  200"은 "KODEX 200"으로 연결). 같은 것인지 비교할 때는 NFC 정규화 후 대소문자와 **모든 공백**을 무시한다. 사진당 각각 최대 30개, 이름 최대 60자.
- 길이 상한: title 200, note 5000, text 20000. 넘으면 422(자르지 않는다).
- `text`는 검색용 본문이다. 사용자가 직접 넣거나 자동 인식이 채운다. 자동 인식이 채운 경우(`analysis.applied`에 `text`)에만 그렇게 표시한다.
- `uploaded_at`은 UTC `Z` 표기, `upload_date`는 Asia/Seoul 달력 날짜.
- 파일명 자체에서 기록 날짜를 추측하지 않는다. 사진 메타데이터에 따른 기본 날짜는 "사진 메타데이터 기본 날짜" 절을 따른다. 지어낸 숫자·손익을 어디에도 넣지 않는다.

## 파일 소유

| 담당 | 소유 | 비고 |
|---|---|---|
| Backend | `app/` | `app/main.py`가 `app`과 `create_app(data_dir=None)`을 제공. 경로는 pathlib로 저장소 기준, 데이터는 `MOA_DATA_DIR` 또는 `data/`. import만으로 데이터 폴더를 만들지 않는다. |
| Frontend | `web/index.html`, `web/app.js`, `web/styles.css` (필요하면 `web/` 안에 모듈 추가) | 프레임워크·CDN·원격 글꼴 없음. 인라인 script/style·`style=""` 속성 없음(CSP). 사용자 문자열은 textContent로만 넣는다. |
| Reviewer | `tests/`, `docs/review.md` | 표준 unittest + FastAPI TestClient. pytest 의존 없음. Pillow로 만든 이미지와 임시 폴더만 사용. |
| Ledger | `app/ledger.py`와 `app/ledger_*.py` | 거래 원장·대시보드 API. `app/`의 다른 파일은 연결에 필요한 몇 줄만 고친다. |
| NAS | `docs/nas-deploy.md`, `deploy/` | 설계와 배포 파일 초안. NAS 접속·설정 변경은 하지 않는다. |
| Lead | 그 밖의 루트 파일, `docs/`, `tools/`, 통합 수정, Git | |

- 서로의 파일을 고치지 않는다. 계약이 틀렸거나 모호하면 추측으로 바꾸지 말고 보고에 적는다.
- 담당별 worktree와 브랜치: Frontend `..\maemae-moa-claude-worktrees\mobile` `work/mobile`, Backend `...\server` `work/server`, Reviewer `...\review` `work/review`, NAS `...\nas` `work/nas`. 자기 브랜치에만 커밋한다. `main` 병합은 Lead만 하고, 푸시·배포는 아무도 하지 않는다. Lead가 요청하면 `git merge main`으로 통합본을 받는다.
- 의존성은 `requirements.txt`에 이미 있는 것만 쓴다(fastapi, uvicorn, python-multipart, Pillow, httpx, tzdata, pytesseract). 추가가 필요하면 보고한다.
- 보안: 비밀번호는 scrypt 또는 PBKDF2 + 무작위 salt. 기본 계정·비밀번호 없음. 최초 계정 생성 요청이 동시에 와도 소유자는 한 명.

## 1차 대비 변경

1. 종목·태그 이름은 대소문자와 공백을 무시하고 같은 것으로 본다(1차는 "삼성전자"/"삼성 전자", "NAVER"/"naver"가 갈라졌다. 실제 캡처에서도 "KODEX 200"과 "KODEX200"이 갈라지는 것을 R2가 확인했다).
2. 이미지 응답은 비공개 캐시 허용(1차는 모두 no-store라 탭을 옮길 때마다 다시 받았다).
3. Origin 검사는 Host 비교 + 허용 목록(1차의 스킴 비교는 HTTPS 프록시 뒤에서 모든 쓰기를 막는다).
4. 오류 코드와 길이·개수 상한을 숫자로 확정(1차는 미지정이라 테스트가 400/422를 모두 허용했다).
5. `dates` 오름차순 고정, `GET /api/tags` 추가, `/api/instruments`에 `latest_date` 추가(종목별 화면의 최근 기록순 정렬용).
6. 화면 요구사항을 계약에 포함(아래).

## 화면 요구사항 (Frontend)

- 구성: 하단 탭 `날짜별 / 종목별 / 검색` + 어디서나 보이는 `+ 기록`. 넓은 화면에서는 사이드바. 로그인·최초 계정 생성 화면, 사진 상세, 미분류(날짜 없음·확인 필요) 보관함.
- 날짜별: 달력에 기록 있는 날 표시, 이전·다음 달, `오늘`, 기록일/업로드일 전환(전환하면 안내문도 함께 바뀐다). 처음 열면 오늘, 비어 있으면 최근 기록 날짜로 가는 버튼.
- 종목별: 이름 검색, 최근 기록순, 종목을 누르면 그 종목 사진을 날짜순으로.
- 0.27.2(앱 제보 78, 서비스 워커 `moa-shell-v78`): 종목 첫 글자 동그라미는 공통 `instrument-avatar` 클래스와 `--instrument-avatar-bg`·`--instrument-avatar-ink` 토큰으로 종목 목록(이름 검색 결과 포함)·홈 종목별 목록에서 노란색으로 통일한다. 라이트는 부드러운 노랑·진한 글자, 다크는 어두운 노랑·밝은 글자로 글자 대비 4.5:1 이상이며 기존 크기·동작·aria는 그대로다.
- 0.28.0(앱 제보 79, 서비스 워커 `moa-shell-v79`): 홈 본문의 좌우 밀기로 요약→통계→보유(왼쪽 밀기), 역순(오른쪽 밀기)으로 이웃 보기만 전환하며 끝에서는 멈춘다. 가로 60px 이상·세로 이동의 2배 이상인 한 손가락 밀기만 인정하고 화면 가장자리 24px·세로 스크롤·가로 스크롤 영역(표·차트·칩 줄 포함)·입력칸·버튼·편집 영역·시트에서는 시작하지 않는다. 분할 단추와 밀기는 같은 전환 함수를 사용하여 기간·집계 범위·주소·선택 표시·기존 홈 탭의 방문 기억을 함께 유지한다. 공통 `attachSegmentSwipe`를 홈에만 적용하고, 손을 뗄 때 기존 화면 이동 효과로 넘기며 `prefers-reduced-motion`이면 효과를 생략한다. 짧은 밀기·취소·두 손가락·마우스 끌기에는 전환하지 않고 밀기와 그 뒤 생성되는 클릭에는 진동하지 않는다. 분할 단추의 클릭·키보드·보조키 링크 동작은 유지한다. API·계산 규칙은 바꾸지 않는다.
- 0.28.1(앱 제보 80, 서비스 워커 `moa-shell-v80`): 홈 보유 중·정리된 종목 카드는 공통 `makeLinkPressable`로 카드 본문 어디를 눌러도 기존 종목 화면을 연다. 종목명 기본 링크의 이름·Tab·Enter와 목록·본문 의미를 유지하고 Space로도 열며, 누름 배경·키보드 초점 테두리를 표시한다. 수정·맞춤 지우기·증권사 기준으로 맞추기 단추는 자기 동작만 하고 클릭 전파를 차단한다. 탭과 같은 12ms 진동을 설정에 따라 한 번만 주며, 홈 밀기 뒤 생성되는 클릭은 기존 캡처 단계 차단을 거쳐 이동·진동하지 않는다. API·계산·카드 순서는 그대로다.
- 0.28.2(앱 제보 81·82, 서비스 워커 `moa-shell-v81`): 앱 전체의 행·칸 이동용 장식 화살표는 공통 CSS(`row-chevron`·`nav-chevron`·`cell-link::after`)와 `pressAction` helper로 없앤다. 홈의 거래 수·배당금·이자·시장 일지·월별 투자수익 칸, 통계·보유의 종목 칸, 월별 투자수익·시장 일지 카드·달력 누적 배당금 칸은 공통 `makeLinkPressable`로 전체에서 기존 목적지·기록 시트를 연다. 종목 목록·캡처 유형 선택·도움말·시장 일지의 목록 이동 등 이미 전체를 누르는 행도 같은 화살표 숨김 규칙을 쓴다. 누름 배경·접근성 이름·Tab/Enter/Space 진입점과 내부 단추·총수익 기간 선택·밀기 뒤 클릭 차단을 유지한다. 뒤로가기·기간/다음 기록 이동·펼침 등 기능 아이콘과 안내 문장 내 경로 구분자는 대상이 아니다. 홈 카드 순서·API·계산 규칙은 바꾸지 않는다.
- 0.28.3(앱 제보 83·84, 서비스 워커 `moa-shell-v82`): 홈 날짜별 목록은 날짜·실현손익 아래 `거래 N건`, 매수·매도 금액을 각각 한 줄로 보이며 금액은 오른쪽·고정폭 숫자로 정렬한다. 대시보드 `by_date`·`by_month` 행에 `buy_count`·`sell_count`·`return_rate`를 추가한다. 건수가 0인 매수·매도 줄은 생략하고 `sell_count`가 0이면 오른쪽 손익 자리도 비운다. 매도가 있으나 금액·손익이 없으면 해당 값은 기존처럼 `—`이며, 숫자 손익 옆 수익률은 서버의 공통 `_return_rate` 계산값을 공통 `formatPercent(rate, 2)`로 괄호 안에 표시하고 null이면 생략한다. 금액·손익이 함께 있는 매도만 수익률 계산 대상이며 청산 매도가 없으면 null이다. 프런트에서 새로 계산하지 않고 전체 줄의 달력 이동·누름·키보드·밀기 차단은 유지한다. 360·411px·라이트·다크에서 겹침과 가로 넘침이 없어야 한다.
- 0.28.4(앱 제보 87, 서비스 워커 `moa-shell-v83`): 월별 투자수익·시장 일지의 해 고르기를 포함한 앱 전체 `.chip-btn[aria-pressed="true"]`·`.chip-btn[aria-current="page"]`는 공통 `--chip-selected-bg`·`--chip-selected-ink` 토큰으로 노란 바탕·검정 계열 글씨를 쓰며 건수 글씨에도 적용한다. 라이트·시스템 다크·직접 고른 다크 모두 글자 대비 4.5:1 이상이고 고르지 않은 칩과 분명히 구분한다. `.toggle-btn` 선택 색과 포커스 테두리·44px 누름 영역·기존 동작은 유지하며 360·411px에서 넘치지 않는다. 화면만 변경하고 API·계산 규칙은 그대로다.
- 검색: q + 기간·종목·태그·자료 유형·매수/매도·상태 필터. 종목·태그 입력은 기존 값 제안(datalist). 통계 타일을 누르면 이전 조건을 지우고 해당 조건만 적용.
- 상세: 원본 이미지를 보여 주고(숫자가 읽혀야 한다) 누르면 확대, 다운로드, 메타데이터 수정, 확인 처리, 삭제(확인 후).
- 업로드: 여러 장 선택, 장별 진행·오류·중복 안내("이미 등록된 사진입니다. 기존 정보를 유지했습니다."), 화면을 옮겨도 대기열 유지, 진행 중 다른 행의 입력이 닫히거나 포커스를 잃지 않는다, 401이 나도 대기열을 버리지 않고 다시 로그인 후 이어서 올린다. 빈 MIME 파일은 서버 판정에 맡긴다.
- 모바일: 360px 폭에서 가로 스크롤 없음, 조작 대상 최소 44px, 입력·선택·텍스트영역 글자 16px 이상(iOS 확대 방지), safe-area 여백. 날짜 추가는 `change` 즉시 반영이 아니라 명시적 `추가` 버튼으로.
- 날짜 문자열을 `new Date('YYYY-MM-DD')`로 해석하지 않는다(하루 밀림 방지).
- 없는 값을 0이나 가짜 숫자로 채우지 않는다. 손익·거래 금액 화면은 "거래와 대시보드", "통계·보유·내보내기" 절을 따른다.

## 자동 인식 (로컬 OCR)

사용자 결정(2026-11-18): 사진을 올리면 날짜·종목·자료 유형·매수/매도·검색용 본문이 **자동으로 채워진다.** 인식은 이 PC·NAS 안의 Tesseract(한국어+영어)로만 하고, 캡처를 외부 서비스로 보내지 않는다. 거래 행(수량·금액·손익)을 읽어 거래를 만드는 것은 "거래와 대시보드" 절에 있다.

### 동작

1. 업로드는 지금처럼 즉시 저장하고 응답한다. 새 사진의 `analysis.state`는 `pending`이다(인식을 쓸 수 없으면 `skipped`).
2. 백그라운드 작업자 **1개**가 한 장씩 처리한다(`running` → `done` 또는 `failed`). 서버가 재시작되면 `pending`·`running`이던 사진을 다시 처리한다. 실패해도 원본과 기존 메타데이터는 그대로다.
3. 인식 결과에서 제안값(`suggested`)을 만들고, **사용자가 아직 정하지 않은 필드에만** 자동 반영한다. 반영한 필드 이름은 `analysis.applied`에 남긴다.
   - "정하지 않은 필드": `dates`·`instruments`가 빈 배열, `kind`가 `other`, `side`가 `none`, `text`가 빈 문자열. 업로드 `metadata`나 이전 PATCH로 값이 들어간 필드는 덮어쓰지 않는다.
   - 자동 반영해도 `status`는 `needs_review` 그대로다. 사용자가 확인해야 `confirmed`가 된다.
   - 사용자가 PATCH로 어떤 필드를 고치면 그 필드는 `applied`에서 빠진다.
4. `POST /api/assets/{id}/analyze`로 다시 인식할 수 있다. 다시 인식해도 위 3번 규칙은 같다(사용자가 정한 값은 유지, 이전에 자동 반영한 필드는 새 결과로 교체).

### Asset 추가 필드

```json
"analysis": {
  "state": "pending | running | done | failed | skipped",
  "engine": "tesseract 5.4.0 (kor+eng)",
  "analyzed_at": "2026-11-18T12:00:00Z",
  "error": null,
  "applied": ["dates", "instruments", "kind", "side", "text"],
  "suggested": {
    "kind": "trade", "side": "buy",
    "dates": ["2026-02-02"],
    "date_candidates": [{"text": "2/3", "date": "2026-02-03"}],
    "instruments": ["기아"],
    "text": "인식한 글자 전체"
  }
}
```

- `engine`, `analyzed_at`, `error`, `suggested`는 해당 없으면 `null`. `applied`는 항상 배열. `error`는 한국어 문장이고 내부 경로를 담지 않는다.
- `skipped`: 인식 엔진이 없거나 `MOA_OCR=off`.

### 제안 규칙

- **text**: 인식한 글자를 줄 단위로 정리한 것(앞뒤 공백 제거, 빈 줄 제거, 최대 20000자에서 자름 — 사용자 입력이 아니므로 여기서는 422가 아니라 자른다).
- **dates**(자동 반영 대상): 연도가 드러난 날짜만. `YYYY.MM.DD`, `YYYY-MM-DD`, `YYYY/MM/DD`, `YYYY년 M월 D일`, 그리고 `YY.MM.DD`·`YY/MM/DD`·`YY-MM-DD`(20YY로 해석). 실제 달력 날짜여야 하고, 2000-01-01 이전이거나 업로드일(Asia/Seoul)보다 뒤인 날짜는 버린다. 중복 제거·오름차순, 최대 50개.
- **date_candidates**(자동 반영하지 않음): 연도 없는 날짜(`M/D`, `MM.DD`, `M월 D일`). `date`는 업로드일 이전의 가장 가까운 해로 계산한 값이다. 화면에서 사용자가 눌러서 추가한다. 이미 `dates`에 있는 날짜와 겹치면 뺀다.
- **instruments**: 종목명 사전(`app/data/`의 KRX 상장 종목·ETF 이름 목록 + 이 DB에 이미 있는 종목명)과 대조해 찾는다. 공백을 무시하고 긴 이름부터 맞춘다. 두 글자 이하 이름은 앞뒤가 글자·숫자가 아닐 때만 인정한다. 결과 표기는 사전의 표기(이미 DB에 있으면 그 표기)다. 사전에 없는 이름은 지어내지 않는다. 최대 30개.
- **kind**: 화면에 보이는 낱말로 판정한다. 실현손익·매매손익 화면은 `profit`, 잔고·보유·평가금액 화면은 `holdings`, 체결·거래내역·매수/매도 주문 화면은 `trade`, 판정할 수 없으면 `other`(자동 반영하지 않음).
- **side**: `trade`일 때만. 매수만 보이면 `buy`, 매도만 보이면 `sell`, 둘 다 보이면 `both`, 어느 쪽도 안 보이면 `none`(자동 반영하지 않음).
- 숫자(수량·금액·손익)는 체결 내역 화면에서 거래를 만들 때만 읽는다("거래와 대시보드" 절). 계산값을 만들지 않는다.

### 엔드포인트 추가

- `GET /api/analysis/status` → `{enabled:boolean, engine:string|null, pending:number, reason:string|null}`. `enabled:false`일 때 `reason`에 한국어 이유("Tesseract를 찾을 수 없습니다" 등). `pending`은 `pending`+`running` 사진 수.
- `POST /api/assets/{id}/analyze` → Asset(`analysis.state`는 `pending`). 인식을 쓸 수 없으면 409.
- `POST /api/analysis/run` JSON `{target}` → `{queued: 수}`. `target`은 `unrecognized`(기본. `analysis.state`가 `skipped`·`failed`인 사진 전부), `all`(모든 사진). 해당 사진을 `pending`으로 바꿔 작업자가 한 장씩 처리한다. 다시 인식의 규칙(사용자가 정한 값과 손댄 거래는 유지)은 그대로다. 인식을 쓸 수 없으면 409. 예전에 올렸거나 인식이 꺼져 있을 때 올린 캡처를 한 번에 읽히는 길이다.
- `GET /api/analysis/status`에 `unrecognized`(`skipped`·`failed` 사진 수)를 더한다.
- `GET /api/assets`에 `analysis=pending|done|failed|skipped` 필터 추가(`pending`은 `running` 포함).

### 구성

- `create_app(data_dir=None, ocr=None, sync_analysis=False)`.
  - `ocr`: 테스트용 주입. `(image_path: pathlib.Path) -> str` 호출 가능 객체. 주면 Tesseract 대신 쓴다. 예외를 던지면 그 사진은 `failed`.
  - `sync_analysis=True`: 업로드·재인식 응답을 보내기 전에 인식을 끝낸다(테스트용). 기본은 백그라운드.
- 환경변수: `MOA_OCR=auto|off`(기본 auto), `MOA_TESSERACT_CMD`(실행 파일 경로), `MOA_TESSDATA_DIR`(인식 데이터 폴더), `MOA_OCR_LANG`(기본 `kor+eng`).
- 실행 파일을 찾는 순서: `MOA_TESSERACT_CMD` → PATH의 `tesseract` → Windows 기본 설치 경로(`%ProgramFiles%\Tesseract-OCR\tesseract.exe`). 인식 데이터: `MOA_TESSDATA_DIR` → 저장소의 `.tools/tessdata`(있을 때) → Tesseract 기본값.
- 의존성 `pytesseract` 추가. 큰 이미지는 인식 전에 긴 변 2600px 이하로 줄여 메모리를 아낀다(원본 파일은 건드리지 않는다). 한 장 인식 제한 시간 60초.

### 화면

- 업로드 목록: 저장 직후 `인식 중…`, 끝나면 자동으로 채워진 날짜·종목·유형을 보여 준다(상태가 정해질 때까지 그 사진만 주기적으로 다시 읽는다). 실패하면 "자동 인식에 실패했습니다. 직접 입력해 주세요."
- 카드·상세: 자동으로 채운 값에는 `자동` 표시를 붙이고, 사용자가 고치거나 확인하면 표시가 사라진다. 상세에 `다시 인식` 버튼.
- 상세: 연도 없는 날짜 후보를 "2/3 → 2026-02-03 추가" 같은 버튼으로 보여 준다. 누르면 날짜에 추가된다.
- 미분류(확인 필요): 자동으로 채워진 사진을 카드에서 바로 `확인`할 수 있다.
- 검색용 본문이 자동 인식 결과일 때는 "자동 인식한 글자입니다. 틀린 글자가 있을 수 있습니다."라고 알린다.
- `GET /api/analysis/status`가 `enabled:false`면 기록 올리기 화면에 이유를 한 줄로 보여 준다(업로드는 그대로 된다).

### 사진을 보며 종목 간편 입력 (2026-11-28 사용자 요청)

- 사진을 보다가 종목을 확인했을 때 바로 종목 입력으로 이어지게 한다. 기본 대상은 캡처의 `instruments` 지정·수정이며 거래 생성은 기존 `거래 추가` 동작을 사용한다.
- 캡처 상세와 거래 확인 화면은 사진 바로 아래에 `종목 입력`(이미 연결된 종목이 있으면 `종목 수정`)을 둔다. 이 버튼과 원본 확대의 같은 버튼은 사진의 종목 편집으로 연결한다. 인식된 종목 칩은 2026-11-29 사용자 결정에 따라 아래 "인식 결과와 거래 입력"의 거래 창으로 연결한다. 기존 확대 동작은 유지한다.
- 입력 시트에는 해당 사진 미리보기와 현재 연결된 종목을 보여 준다. 사용자가 알아본 종목 이름을 바로 적고 추가·제거할 수 있다. 인식이 실패·건너뜀·미완료여도 직접 입력은 가능하다.
- 자동 인식이 제안한 종목과 기존 등록 종목을 로컬 후보로 제시한다. 같은 이름은 기존 정규화 규칙으로 중복을 없애고, 후보를 누르면 편집 중 목록에 넣는다. 입력하지 않은 종목을 추측하거나 외부 서비스에서 조회하지 않는다.
- 저장 전에는 서버를 변경하지 않는다. 저장은 기존 `PATCH /api/assets/{id}`에 `instruments`만 보내고, 최대 30개·이름 최대 60자·정규화 등 기존 계약을 따른다. 다른 메타데이터·거래·확인 상태는 임의로 바꾸지 않는다.
- 저장 성공 뒤에는 원래 사진·확인 위치로 돌아가 서버가 반환한 종목을 즉시 반영한다.
- 기존 정보 수정 폼의 다른 미저장 입력도 유지한다. 종목 자체를 다른 폼에서 이미 편집 중이라면 그 초안을 버리지 않도록 해당 입력으로 안내하거나 같은 초안을 사용한다.
- 취소·닫기·뒤로 가기는 저장하지 않고 원래 위치로 돌아간다. 변경 중이면 기존 미저장 입력 확인 규칙을 따른다. 저장 실패 시 입력을 유지하고 한국어로 이유와 재시도 동작을 보여 준다. 저장 중 중복 요청을 막는다.
- 키보드 조작·닫은 뒤 초점 복귀·360px 화면·44px 조작 대상·16px 입력·동작 줄이기 설정을 지원한다. 자동 인식 결과 갱신이나 서버 오류가 편집 중인 종목을 덮어쓰지 않는다.

## 거래와 대시보드

사용자 결정(2026-11-18): 이 앱의 첫 화면은 **대시보드**다. 사용자가 처음부터 요구한 것은 "캡처를 올리면 거래 내용과 매매차익 실현 현황을 날짜별·종목별로 간편하게 보여 주는 것"이다. 사진 보관·조회는 그 근거 자료다.

숫자의 출처는 캡처뿐이다. 화면에 보이는 값만 저장하고, 계산해서 만들어 넣지 않는다.

### Trade

```json
{
  "id": "uuid", "asset_id": "uuid 또는 null",
  "date": "2026-02-02", "instrument": "기아", "side": "buy",
  "quantity": 10, "price": 152300, "amount": 1523000, "realized_pnl": null,
  "status": "needs_review", "source": "auto", "note": "",
  "created_at": "2026-11-18T12:00:00Z", "updated_at": "2026-11-18T12:00:00Z"
}
```

- `date`: 실제 달력 날짜, 필수. `side`: `buy|sell`, 필수.
- `instrument`: 종목 이름 또는 `null`(화면에서 종목명이 안 보이는 거래). 이름 정규화와 같은 종목 판정은 사진의 종목과 같은 규칙·같은 목록을 쓴다.
- `quantity`: 주 수, 1 이상 정수 또는 `null`. `price`: 체결 단가(원), 0 이상 정수 또는 `null`. `amount`: 체결 금액(원), 0 이상 정수 또는 `null`. `realized_pnl`: 실현손익(원), 부호 있는 정수 또는 `null`. 매수 거래의 `realized_pnl`은 항상 `null`이다(값을 주면 422).
- **`null`과 0은 다르다.** 화면에 값이 없으면 `null`이다. `amount`를 `price × quantity`로 채우지 않는다.
- 숫자 상한: 각 값의 절댓값 10^13 미만. `note` 최대 1000자.
- `status`: `needs_review|confirmed`. `source`: `manual|auto`(읽기 전용). 사용자가 직접 만든 거래는 기본 `confirmed`·`manual`, 자동 인식이 만든 거래는 `needs_review`·`auto`.
- `asset_id`: 근거 캡처. 그 사진을 지우면 거래는 남고 `asset_id`만 `null`이 된다.

### 엔드포인트

- `GET /api/trades` → `{items: Trade[], total}`. 쿼리: `date`, `from`, `to`, `instrument`(사진과 같은 일치 규칙, `instrument=`에 빈 값은 무시), `no_instrument=1`(종목 없는 거래만), `no_amount=1`(금액 없는 거래만, 0.21.1), `no_pnl=1`(실현손익 없는 매도만, 0.21.1), `side`, `status`, `asset_id`, `limit`(기본 100, 1~500), `offset`. 정렬: 날짜 내림차순, 같은 날은 만든 시각 내림차순.
- `POST /api/trades` JSON → Trade. `PATCH /api/trades/{id}` → Trade(생략한 필드 유지, 알 수 없는 필드·`source`·`id`는 422). `DELETE /api/trades/{id}` → `{ok:true}`. 거래 검증 오류(422)의 본문에는 `detail`(한국어 문장)과 함께 `field`(문제가 된 필드 이름, 예: `quantity`. 특정할 수 없으면 `null`)가 있다. 화면은 `field`로 칸을 찾는다.
- `POST /api/trades/confirm` JSON `{ids:[...]}` 또는 `{asset_id:"..."}` → `{updated: 수}`. 해당 거래를 `confirmed`로 바꾼다.
- `GET /api/dashboard` 쿼리 `from`, `to`(둘 다 선택, 양 끝 포함), `scope=all|confirmed`(기본 all) →

```json
{
  "range": {"from": null, "to": null, "first_date": "2026-01-16", "last_date": "2026-05-06"},
  "totals": {
    "trades": 27, "buy_count": 22, "sell_count": 5, "instruments": 6,
    "buy_amount": 0, "sell_amount": 0, "realized_pnl": 0,
    "unconfirmed": 12, "missing_amount": 1, "missing_pnl": 2
  },
  "by_month": [{"month": "2026-01", "trades": 9, "buy_amount": 0, "sell_amount": 0, "realized_pnl": null}],
  "by_date": [{"date": "2026-02-02", "trades": 6, "buy_amount": 0, "sell_amount": 0, "realized_pnl": null}],
  "by_instrument": [{"name": "기아", "trades": 2, "buy_quantity": 0, "buy_amount": 0, "sell_quantity": null, "sell_amount": null, "realized_pnl": null, "last_date": "2026-02-02"}],
  "recent": [],
  "assets": {"total": 15, "undated": 7, "needs_review": 8, "analysis_pending": 0}
}
```

  - 위 예시의 0은 자리 표시다. 실제 값은 범위 안 거래에서 더한다.
  - **합계는 더할 값이 하나도 없으면 `null`이다**(0이 아니다). 일부만 `null`이면 있는 값만 더하고, 빠진 건수를 `missing_amount`(금액 없는 거래 수)·`missing_pnl`(실현손익 없는 매도 수)에 알린다.
  - `scope=confirmed`면 `confirmed` 거래만 집계한다. `unconfirmed`는 scope와 무관하게 범위 안의 `needs_review` 거래 수다.
  - `range.first_date`·`last_date`: scope·기간 필터와 무관하게 전체 거래의 가장 이른·늦은 날짜(없으면 `null`).
  - `by_month`·`by_date`: 오름차순, 거래 없는 달·날은 생략. `by_instrument`: `last_date` 내림차순, 그다음 이름. 종목 없는 거래는 `name: null` 한 줄로 모으고 맨 뒤.
  - `recent`: 범위 안 거래 중 `GET /api/trades` 정렬로 앞 10건.
  - `assets`: 사진 통계(전체, 날짜 없음, 확인 필요, 인식 대기).
  - 기간 내 순매수 수량, 평균 단가, 수익률, 현재 보유량은 이 응답에서 **계산하지 않는다.** 계산값은 아래 "통계·보유·내보내기" 절의 응답에만 있고, 화면에서 계산값임을 밝힌다.
  - 실현손익은 매도 거래에 적힌 값의 합이다. 손익 요약 캡처(`kind: profit`)의 숫자를 여기에 더하지 않는다(이중 집계 방지).

### 자동 인식으로 거래 만들기

- 체결 내역 화면(`kind: trade`)에서 행마다 거래 후보를 읽는다: 날짜, 매수/매도, 수량, 단가, 금액, 실현손익, 종목(화면에 있을 때).
- 날짜와 매수/매도가 읽히고 단가·수량·금액이 서로 맞는(`|단가×수량 − 금액| < 수량`) 행만 거래로 만든다. 숫자에 다른 글자가 섞였거나 쉼표 자리가 맞지 않거나 세 값이 어긋나면 그 행은 만들지 않는다. 추측으로 보정하지 않는다. 틀린 값이 들어가는 것보다 빠지는 것이 낫다.
- 만들지 못한 행 수는 `analysis.suggested.skipped_rows`(정수, 없으면 0)에 남긴다. 화면은 "읽지 못한 거래 행 N개가 있습니다"와 직접 입력 버튼을 보여 준다.
- 매도의 실현손익은 화면의 수익률과 맞고 부호가 일치할 때만 넣고, 아니면 `null`이다. 연도가 화면에 없는 날짜의 행은 거래로 만들지 않고 후보로만 남긴다.
- 인식이 끝나면 `source: auto`, `status: needs_review`, `asset_id`가 그 사진인 거래를 만들고, `analysis.suggested.trades`에 같은 내용을 남긴다. `analysis.applied`에 `trades`가 들어간다.
- 다시 인식하면 그 사진의 `auto`·`needs_review` 거래 중 **사용자가 고치지 않은 것만** 새 결과로 바꾼다. 사용자가 고쳤거나 확인한 거래는 그대로 두고, 같은 행을 또 만들지 않는다. 사용자가 지운 자동 거래도 다시 만들지 않는다. 사용자가 손댄 것(고침·확인·삭제)은 다시 인식이 건드리지 않는다. 손대지 않은 자동 거래는 다시 인식해도 같은 `id`를 유지한다(값만 바뀐다). 거래 행은 사진의 `kind`가 `trade`일 때만 읽는다(자동 판정이든 사용자가 정했든). 사용자가 `kind`를 다른 값으로 정한 사진에서는 거래를 만들지 않는다.

### 같은 거래를 두 번 세지 않기

갤럭시 앱이 증권 앱 스크린샷을 찍을 때마다 올리면, 같은 종목의 체결 화면이 여러 번 들어온다. 그 화면은 지난 거래까지 다 보여 주므로 행마다 거래를 새로 만들면 **합계가 캡처 수만큼 부풀려진다.** 그래서:

- 자동 인식이 읽은 행이 이미 있는 거래와 **같은 거래**면 새로 만들지 않고, 그 거래의 근거에 이 캡처를 덧붙인다. 같은 거래의 기준은 종목·날짜·매수/매도·수량·단가·금액이 모두 같은 것이다(종목이 둘 다 `null`인 경우 포함). 직접 입력한 거래와 같아도 마찬가지다(직접 입력한 거래가 남고 근거만 붙는다).
- 종목·날짜·매수/매도는 같은데 수량·단가·금액이 다를 때(체결 화면의 한 줄은 그날의 합계라, 장중에 찍은 캡처와 장이 끝난 뒤 찍은 캡처가 다를 수 있다):
  - 기존 거래가 **손대지 않은 자동 거래**이고 새 캡처가 더 나중 것(`origin.captured_at`, 없으면 올린 시각)이면 새 값으로 바꾸고 근거에 덧붙인다. 더 예전 캡처면 근거만 붙이고 값은 그대로 둔다. 시각이 같으면(한 번에 올린 캡처들) 나중 것으로 보지 않고 기존 값을 그대로 둔다.
  - 사용자가 **고쳤거나 확인한 거래**면 바꾸지 않는다. 새 행은 `needs_review` 거래로 만들고 `conflict_with`에 기존 거래의 id를 적는다. 화면이 "같은 날 같은 종목에 값이 다른 거래가 있습니다"라고 알리고 사용자가 고른다(하나로 합치기 / 둘 다 두기).
  - 종목이 `null`인 행에는 이 규칙을 쓰지 않는다(완전히 같을 때만 같은 거래로 본다. 종목을 모르면 같은 날의 다른 종목일 수 있다).
- Trade에 읽기 전용 `asset_ids`(근거 캡처 전부. 첫 번째가 `asset_id`)와 `conflict_with`(거래 id 또는 `null`)를 더한다. `GET /api/trades?asset_id=`는 근거에 그 캡처가 든 거래를 모두 돌려준다. 근거 캡처 하나를 지우면 근거에서만 빠지고, 근거가 하나도 안 남아도 거래는 남는다. `asset_ids`의 순서는 근거가 붙은 순서이고, 다시 인식해도 바뀌지 않는다.
- `analysis.suggested.updated_trades`(배열, 없으면 `[]`): 이 캡처 때문에 값이 바뀐 거래마다 `{trade_id, changes: {필드: {from, to}}}`. 화면이 "지난 캡처보다 수량이 늘었습니다"를 보여 주는 데 쓴다. 화면은 "이미 있는 거래 N건과 같습니다"라고 보여 준다.
- `POST /api/trades/{id}/merge` JSON `{into}` → 남는 거래(`into`). `id`의 근거를 `into`에 합치고 `id`를 지운다. `into`가 없는 거래면 404, 자기 자신이거나 빠졌으면 422. `POST /api/trades/{id}/keep-both` → 그 거래의 `conflict_with`를 `null`로(둘 다 맞는 거래라는 뜻).
- 대시보드 `totals`에 `conflicts`(`conflict_with`가 있는 거래 수)를 더한다. 이 거래들도 합계에는 들어간다(확인 전 거래와 같다). 화면은 "값이 다른 같은 날 거래 N건을 확인해 주세요"라고 알린다.
### 화면

- 로그인 후 첫 화면과 첫 번째 탭은 `대시보드`다. 탭: 대시보드 / 날짜별 / 종목별 / 검색, 그리고 `+ 기록`.
- 대시보드:
  - 기간 선택: 전체(기본) / 이번 달 / 최근 3개월 / 올해.
  - 요약: 매수 금액, 매도 금액, 실현손익, 거래 수. 실현손익은 이익이면 빨강·`+`, 손실이면 파랑·`-`(국내 증권 화면 관례). 색에만 의존하지 않게 부호를 함께 쓴다.
  - 확인 전 거래가 있으면 "자동 인식 N건이 확인 전입니다"와 `확인된 것만 보기` 전환.
  - 금액·손익이 빠진 거래가 있으면 "금액 없는 거래 N건은 합계에서 빠졌습니다"처럼 알린다.
  - 월별 추이: 매수·매도 금액 막대(SVG, 라이브러리 없음, 인라인 style 없음). 값은 표로도 읽을 수 있게 한다.
  - 종목별 표: 종목, 매수 금액, 매도 금액, 실현손익. 누르면 그 종목의 거래와 사진.
  - 날짜별 목록: 날짜, 그날의 매수·매도·실현손익. 누르면 날짜별 화면의 그날.
  - 최근 거래: 화면에는 `recent` 중 앞 **5건**만 보인다(API는 10건 그대로). 아래에 `전체 보기`(거래 내역). 범위 안 거래가 5건보다 많으면 `전체 보기 (N건)`으로 실제 거래 수를 함께 보인다. 줄을 누르면 수정 시트(모든 거래 줄이 같다). 사용자 결정 2026-11-30: "최근 거래는 상위 5개만 보이게 해줘".
  - 모든 거래 줄은 맨 앞에 매수/매도를 보인다. 자동 인식이든 직접 입력이든, 근거 캡처가 있든 없든 같다(사용자 결정 2026-11-30, 앱 제보 1).
  - **거래 목록 줄에는 캡처 썸네일을 보이지 않는다.** 자동 인식이든 직접 입력이든, 고친 거래든 같다(사용자 결정 2026-11-30, 앱 제보 1: "캡처 화면 자체도 안 보여야 한다"). 대시보드 최근 거래·거래 내역·날짜 상세·종목 상세 모두 같다. 근거 캡처는 줄을 눌러 여는 수정 시트의 근거 캡처 링크와 그날·그 종목의 사진 목록에서 본다. '자동 인식' 표시는 그대로 둔다. (0.11.1의 "자동 인식 거래에만 썸네일"을 대신한다.)
  - 거래가 없으면 0을 늘어놓지 않고 "캡처를 올리면 거래가 자동으로 채워집니다" 안내와 캡처 올리기·거래 직접 입력 버튼(지금 화면에 맞춤, 총괄 2026-11-30).
- 사진 상세: 이 캡처에 연결된 거래 목록. 추가·수정·삭제, 한 건씩 확인, `모두 확인`.
- 날짜별·종목별 화면: 그날·그 종목의 거래를 사진 목록 위에 보여 준다.
- 숫자 표시: 천 단위 쉼표와 `원`·`주`. `null`은 `—`. 입력은 `inputmode="numeric"`.
## 통계·보유·내보내기

사용자 결정(2026-11-26): 비슷한 매매일지 앱과 같은 수준까지 만든다. 그래서 "계산하지 않는다"던 승률·수익률·보유를 제공한다. 원칙은 둘이다. **저장하는 값은 여전히 캡처나 사용자가 적은 값뿐**이고, 계산값은 응답에서만 만들어 화면에 "기록된 거래로 계산"이라고 밝힌다. 계산에 필요한 값이 없으면 추측하지 않고 `null`과 사유를 준다.

### Trade 추가 필드

- `tags`: 문자열 배열, 기본 `[]`. 최대 10개, 각 1~20자. 앞뒤 공백 제거, 대소문자·공백 무시로 같은 태그는 첫 번째만 남기고 순서를 유지한다. 쉼표·세미콜론·줄바꿈이 든 태그는 422(CSV에서 태그를 `;`로 잇는다).
- `GET /api/trades`에 `tag`(정확히 일치, 대소문자·공백 무시) 필터 추가. `GET /api/trades/tags` → `{items: [{name, trades}]}`(많이 쓴 순, 그다음 이름). 사진 태그 목록인 `GET /api/tags`와는 다른 경로다.

### `GET /api/trades/stats`

사진 통계인 `GET /api/stats`와는 다른 경로다. 쿼리는 대시보드와 같다(`from`, `to`, `scope`, 기본은 확인 전 거래 포함). 대상은 범위 안의 **실현손익이 적힌 매도**("청산 거래")다. 순서는 날짜 오름차순, 같은 날은 만든 시각 오름차순.

```json
{
  "range": {"from": null, "to": null, "first_date": "2026-01-16", "last_date": "2026-05-06"},
  "closed": 0, "wins": 0, "losses": 0, "even": 0,
  "win_rate": null, "gross_profit": null, "gross_loss": null, "profit_factor": null,
  "avg_win": null, "avg_loss": null, "payoff_ratio": null, "return_rate": null,
  "best": null, "worst": null,
  "streak": {"current_kind": null, "current_length": 0, "max_win": 0, "max_loss": 0},
  "equity": [{"date": "2026-02-02", "realized_pnl": 0, "cumulative": 0}],
  "max_drawdown": null,
  "by_weekday": [{"weekday": 0, "trades": 0, "closed": 0, "wins": 0, "losses": 0, "realized_pnl": null}],
  "by_instrument": [{"name": "기아", "closed": 0, "wins": 0, "losses": 0, "win_rate": null, "realized_pnl": null, "return_rate": null}]
}
```

- `wins`: 실현손익 > 0, `losses`: < 0, `even`: = 0. `win_rate` = wins ÷ (wins + losses). 분모가 0이면 `null`.
- `gross_profit`: 이익의 합(양수), `gross_loss`: 손실의 합(음수, 부호 유지). 해당 거래가 없으면 `null`. `profit_factor` = gross_profit ÷ |gross_loss|, 둘 중 하나라도 `null`이면 `null`.
- `avg_win`·`avg_loss`: 평균(원). `payoff_ratio` = avg_win ÷ |avg_loss|(반올림하기 전의 평균끼리 나눈다).
- `return_rate`(실현 수익률): 금액과 실현손익이 모두 있는 매도만으로 Σ실현손익 ÷ Σ(금액 − 실현손익). 분모가 0 이하면 `null`.
- 비율은 소수 넷째 자리까지 반올림한 수(0.6667), 평균은 원 단위 정수. 반올림은 모두 0.5를 0에서 먼 쪽으로.
- `best`·`worst`: `{trade_id, date, instrument, realized_pnl}`. 실현손익이 가장 큰·작은 청산 거래, 같으면 앞선 것. 청산 거래가 없으면 `null`.
- `streak`: `even`은 연속을 끊지 않고 건너뛴다. `current_kind`는 `win|loss|null`.
- `equity`: 청산 거래가 있는 날만, 오름차순. `cumulative`는 범위 첫날부터의 누적. `max_drawdown`: 날짜 단위(`equity`)로, 누적 손익이 앞선 최고점(시작값 0 포함)에서 가장 많이 내려간 폭(0 이하 정수), `equity`가 비면 `null`.
- `by_weekday`: 항상 7줄, `weekday` 0=월 … 6=일. `trades`는 그 요일의 모든 거래 수.
- `by_instrument`: 청산 거래가 있는 종목만, 실현손익 내림차순, 그다음 이름. 종목 없는 거래는 `name: null` 한 줄로 맨 뒤.

### `GET /api/holdings`

쿼리 `scope`(기본 all), `as_of`(선택, 그날까지의 거래만).

```json
{
  "as_of": null,
  "items": [{"name": "기아", "quantity": 10, "avg_price": 152300, "cost": 1523000,
             "buy_quantity": 10, "sell_quantity": 0, "first_date": "2026-02-02", "last_date": "2026-02-02",
             "complete": true, "issues": []}],
  "excluded": {"no_instrument": 0}
}
```

- 종목이 있는 거래만, 종목별로 날짜 오름차순·만든 시각 오름차순으로 **이동평균법** 계산.
  - 매수: 수량을 더하고, 원가에 `amount`(없으면 `price × quantity`)를 더한다.
  - 매도: 직전 평균 단가 × 수량만큼 원가를 빼고 수량을 뺀다.
- `issues`(있으면 `complete: false`): `missing_quantity`(수량 없는 거래가 있어 건너뜀), `missing_price`(금액·단가가 모두 없는 매수가 지금 보유분에 섞여 있음 → `avg_price`·`cost`는 `null`. 그 뒤 수량이 0이 되면 원가를 다시 알 수 있으므로 사유를 지우고 그때부터 다시 계산한다), `sell_exceeds_buy`(기록된 보유보다 많이 팔았음 → 수량·원가를 0으로 두고 계속).
- `avg_price`: 원 단위 반올림 정수. 수량이 0이거나 원가를 모르면 `null`. 수량이 0인 종목의 `cost`는 0.
- 정렬: 수량 > 0인 종목 먼저, 그다음 `last_date` 내림차순, 이름. 수량이 0인 종목(정리됨)도 포함한다.
- 현재가·평가손익은 없다(시세를 받지 않는다).

### 내보내기·가져오기

- `GET /api/export/trades.csv`: `GET /api/trades`와 같은 필터(`limit`·`offset` 없음, 전부). `text/csv; charset=utf-8`, BOM 포함, `Content-Disposition: attachment; filename="maemae-moa-trades-YYYYMMDD.csv"`. 날짜 오름차순.
  - 열: `날짜,종목,구분,수량,단가,금액,실현손익,상태,태그,메모`. 구분은 `매수|매도`, 상태는 `확인|확인 전`, 태그는 `;`로 잇는다. 빈 값은 빈 칸.
  - 글자 열(종목·태그·메모)이 `=`, `+`, `-`, `@`, 탭, 줄바꿈(CR·LF)으로 시작하면 앞에 `'`를 붙인다(수식 주입 방지).
- `POST /api/import/trades`: multipart `file`(CSV, 1MB·5000행 이하, UTF-8/UTF-8 BOM/CP949), 쿼리 `dry_run=1` 선택 → `{rows, valid, created, errors: [{row, field, message}]}`.
  - 위 내보내기 형식을 그대로 받는다. `상태`·`태그`·`메모` 열은 없어도 된다. 내보낼 때 붙인 `'`는 떼고 읽는다.
  - **전부 아니면 전무**: 오류가 한 줄이라도 있으면 아무것도 저장하지 않고 `created: 0`. `dry_run=1`이면 검사만 한다. `row`는 머리글 다음 줄이 1.
  - 저장되는 거래는 `source: manual`, `asset_id: null`. 검증 규칙은 `POST /api/trades`와 같다. 숫자의 천 단위 쉼표(`"1,200"`)는 받고 소수점은 받지 않는다.
  - 줄 단위 오류는 200에 `errors`로 준다(`field`는 CSV 열 이름). 인코딩·머리글 오류와 알 수 없는 열은 422, 1MB(1,000,000바이트)·5000행 초과는 413.
  - 알려진 한계: 원래 `'=`로 시작하던 메모는 왕복하면 앞의 `'`가 떨어진다.
- `GET /api/export/backup` → 전체 백업 zip(`application/zip`, 파일 이름 `maemae-moa-backup-YYYYMMDD-HHMM.zip`): DB의 일관된 사본과 원본·썸네일 파일. 안의 모양은 데이터 폴더와 같다(`moa.sqlite3`, `originals/`, `thumbnails/`, 빠진 파일이 있으면 `missing-files.txt`). 계정의 비밀번호 해시가 들어 있으므로 화면에서 "안전한 곳에만 보관"이라고 알린다. 복원은 서버를 멈추고 파일을 풀어 넣는 수동 절차(`docs/nas-deploy.md`)다. 백업은 한 번에 하나만 만들고 보낸다. 진행 중에 또 요청하면 409("백업을 만드는 중입니다").

### 계정

- `POST /api/auth/password` JSON `{current_password, new_password}` → `{ok: true}`. 현재 비밀번호가 틀리면 401, 새 비밀번호는 가입과 같은 규칙. 성공하면 다른 세션은 모두 끊고 지금 세션만 남긴다. 현재 비밀번호가 틀린 401은 세션 만료가 아니므로 화면은 로그인 화면으로 보내지 않고 칸 옆에 "현재 비밀번호가 올바르지 않습니다."를 보여 준다. 실패 횟수는 로그인 시도와 함께 세고, 넘으면 429와 `Retry-After`.

### 설치(PWA)·테마

- `GET /manifest.webmanifest`(이름 `매매모아`, `display: standalone`, 아이콘 192·512 PNG와 maskable), `GET /sw.js`(범위 `/`). 서비스 워커는 **앱 껍데기(HTML·CSS·JS·아이콘)만** 캐시한다. `/api/` 아래(JSON과 캡처 이미지 모두)는 절대 캐시하지 않는다(금융 정보가 서비스 워커 캐시에 남지 않게). 아이콘은 `/static/` 아래 경로로 적는다. `/favicon.ico`, `/apple-touch-icon.png`도 `web/`에 파일이 있으면 제공한다. CSP는 그대로다(`default-src 'self'`가 같은 출처의 manifest와 서비스 워커를 허용한다). 캡처 이미지의 브라우저 HTTP 캐시(`private, max-age=604800, immutable`)는 "HTTP 공통" 절대로 유지한다. 오프라인이면 "서버에 연결할 수 없습니다" 화면.
- 다크 모드: `prefers-color-scheme`를 따르고 설정에서 `시스템/밝게/어둡게`를 고를 수 있다(기기에만 저장). 이익 빨강·손실 파랑은 두 테마 모두 대비 4.5:1 이상.

### 화면

- `+ 기록`은 `캡처 올리기`와 `거래 직접 입력` 둘 중 고르게 한다.
- 거래 입력·수정 시트: 날짜, 종목(기존 종목 자동완성), 매수/매도, 수량, 단가, 금액, 실현손익(매도만), 태그, 메모. 수량과 단가를 넣으면 금액 칸 옆에 `수량×단가 = N원 채우기` 버튼(자동으로 채우지 않는다). 매도이고 그 종목의 보유 계산이 `complete`면 `평균 단가 N원 기준 예상 손익 M원 채우기` 버튼.
- 거래 내역 화면(`#/trades`): 기간·종목·매수/매도·확인 전·태그 필터, 날짜별 묶음, 무한 스크롤 또는 `더 보기`. 대시보드의 거래 수와 `최근 거래`의 `전체 보기`에서 들어온다.
- 날짜별 화면은 **월 달력**이 기본이다: 날마다 실현손익(부호와 색)과 거래 수. 달 이동, 그 달의 합계(매수·매도·실현손익·승/패). 날을 누르면 그날의 거래와 사진. 기존 목록 보기도 남긴다.
- 대시보드 위쪽에 `요약 / 통계 / 보유` 전환.
  - 통계: 승률(승·패·무), 손익비, 평균 이익·손실, 실현 수익률, 누적 실현손익 곡선(SVG)과 최대 낙폭, 요일별 막대, 종목별 승률 표, 최고·최저 거래.
  - 보유: "기록된 거래로 계산한 추정"이라는 안내, 종목별 수량·평균 단가·원가, `complete: false`면 사유. 정리된 종목은 접어 둔다.
- 설정 화면(대시보드 오른쪽 위 톱니): 테마, CSV 내보내기·가져오기(먼저 `dry_run`으로 결과를 보여 주고 확인받는다), 전체 백업 받기, 비밀번호 변경, 로그아웃.

## 캡처 보관함과 모음

사용자 결정(2026-11-28): 올린 캡처를 분류해서 볼 수 있게, 아이폰의 스크린샷 정리 앱처럼 만든다(캡처 그리드가 홈이고, 캡처가 저절로 묶인 "모음"이 있고, 캡처마다 `모음에 추가`가 있는 구조). 구조와 사용 흐름을 참고하되 그 앱의 이름·아이콘·그림·문구는 가져오지 않는다. 묶는 근거는 외부 AI가 아니라 이 앱의 로컬 인식 결과다.

### 모음

- **자동 모음**(서버가 그때그때 계산, 저장하지 않음):
  - 유형: `kind:trade` 체결 내역, `kind:holdings` 보유 현황, `kind:profit` 실현손익, `kind:memo` 메모, `kind:other` 기타.
  - 종목: `instrument:<이름>` — 그 종목이 연결된 캡처.
  - 월: `month:YYYY-MM` — 기록 날짜가 그 달에 하나라도 있는 캡처.
  - 상태: `state:needs_review` 확인 필요, `state:undated` 날짜 없음.
- **내 모음**: 사진 태그 하나가 모음 하나다(`tag:<이름>`). 모음에 넣기 = 태그 붙이기, 빼기 = 태그 떼기. 캡처 하나가 여러 모음에 들어갈 수 있다. 빈 모음은 없다(마지막 캡처를 빼면 모음도 사라진다).
- `GET /api/collections` →

```json
{
  "total": 15,
  "groups": [
    {"key": "user", "title": "내 모음", "items": [
      {"id": "tag:분할매수", "name": "분할매수", "count": 5, "covers": ["asset-id", "asset-id"],
       "latest_date": "2026-02-02", "query": {"tag": "분할매수"}}
    ]},
    {"key": "kind", "title": "유형", "items": []},
    {"key": "instrument", "title": "종목", "items": []},
    {"key": "month", "title": "월", "items": []},
    {"key": "state", "title": "정리할 것", "items": []}
  ]
}
```

  - 그룹은 항상 위 다섯 개가 이 순서로 온다. `items`는 캡처가 1장 이상인 모음만.
  - `covers`: 그 모음의 캡처 id를 `GET /api/assets` 정렬(record 기준)로 앞에서 최대 4개. 화면은 `/api/assets/{id}/thumbnail`로 표지를 만든다.
  - `query`: 그 모음의 캡처 목록을 받을 때 `GET /api/assets`에 그대로 넘기는 쿼리다(`{"kind":"trade"}`, `{"instrument":"기아"}`, `{"from":"2026-02-01","to":"2026-02-28"}`, `{"status":"undated"}`).
  - 정렬: 내 모음은 캡처 수 내림차순·이름, 유형은 위에 적은 순서, 종목은 `latest_date` 내림차순·이름, 월은 최신 달부터.
  - `latest_date`: 그 모음 캡처들의 가장 최근 기록 날짜(없으면 `null`).
- `POST /api/assets/bulk` JSON `{ids: [1~200개], add_tags: [], remove_tags: [], kind, status}` → `{updated: 수}`. `ids`를 뺀 필드는 모두 선택이고 하나 이상 있어야 한다. 검증은 `PATCH /api/assets/{id}`와 같고, **전부 아니면 전무**다(없는 id가 하나라도 있으면 404, 태그가 30개를 넘는 사진이 생기면 422, 아무것도 바꾸지 않는다). 사용자가 `kind`를 정한 것으로 치므로 그 사진의 `analysis.applied`에서 `kind`가 빠진다.
- `POST /api/collections/rename` JSON `{from, to}` → `{updated}`: 내 모음 이름 바꾸기(그 태그가 붙은 모든 사진에서 교체, `to`가 이미 있으면 합친다). `POST /api/collections/delete` JSON `{name}` → `{updated}`: 내 모음 지우기(태그만 떼고 캡처는 남는다). 없는 모음이면 404.
- `DELETE /api/assets/bulk`는 없다. 여러 장 삭제는 화면이 한 장씩 `DELETE`를 부른다(되돌릴 수 없으므로 확인을 받는다).

### 화면 구조 (전체 개편)

- 하단 탭(떠 있는 둥근 막대): `홈` / `달력` / **`+`**(가운데, 캡처 올리기·거래 직접 입력) / `캡처` / `종목`. 검색은 `캡처` 안으로 들어가고, 설정은 홈 오른쪽 위에 둔다.
- `홈`: 지금의 대시보드(`요약 / 통계 / 보유`). 맨 위에 실현손익을 가장 큰 숫자로.
- `캡처`: 위쪽에 검색 칸과 `전체 / 모음` 전환.
  - 전체: 세로로 긴 썸네일의 **3열 그리드**(캡처 비율 유지), 월별 구분선, 무한 스크롤. 칸 귀퉁이에 확인 필요·날짜 없음 표시.
  - 모음: 그룹별 모음 카드(표지 썸네일 최대 4장을 겹치거나 2×2로, 이름, 장수). 누르면 그 모음의 그리드.
  - 길게 누르거나 `선택`으로 여러 장 고르기 → `모음에 추가`, `유형 바꾸기`, `확인`, `삭제`.
  - 검색: 인식한 글자·종목·태그·파일 이름(`q`). 결과도 같은 그리드.
- **자동 인식이 이 앱의 주 기능이다. 인식 상태와 결과, `다시 인식`은 어느 화면에서든 스크롤 없이 닿아야 한다.**
- 캡처 상세: 캡처 그림 바로 아래에 자동 인식 판을 둔다 — 상태 한 줄("거래 3건을 읽었습니다" 등)과 `다시 인식`, 읽은 값 칩과 날짜 후보, 읽은 거래, 주 버튼 `모두 맞아요`(캡처와 거래를 한 번에 확인). 그 아래에 `모음에 추가`, 정보 고치기, 파일·삭제.
- 캡처 탭 맨 위: 인식되지 않은 캡처가 있으면 "자동 인식 안 된 캡처 N장"과 `지금 인식`. 홈: 확인 전 거래 안내의 주 버튼은 `확인하기`.
- `종목`: 종목별 거래·손익·캡처(지금의 종목별 화면).
- `달력`: 지금의 날짜별 화면.
- 주소는 `#/home`, `#/calendar`, `#/captures`, `#/instruments`를 쓰고, 예전 주소(`#/dashboard`, `#/dates`, `#/search`)는 새 주소로 넘긴다.

## 이슈 (버그 제보·요청)

사용자 결정(2026-11-28): 앱에 버그 제보·요청을 두고 원문과 첨부는 이 서버의 DB·데이터 폴더에 보관한다. 사용자 결정(2026-11-30, F16): GitHub Issues 연동을 구현한다. 아래 F16에 따라 사용자가 별도로 작성하고 미리 확인한 공개용 제목·기술 요약만 GitHub에 등록한다. 원문·처리 메모·첨부·연결 캡처·context·계정 정보는 자동으로 외부에 보내지 않는다. 로컬 Markdown 내보내기는 Git 밖 또는 무시된 로컬 경로에만 두고 공개 저장소에 원문을 커밋하지 않는다.

### 버전

- 저장소 루트의 `VERSION` 파일(한 줄, `0.7.0` 꼴)이 앱 버전이다. Lead가 올린다.
- `GET /api/version` → `{version, commit}`. `commit`은 짧은 커밋 해시(7자) 또는 `null`. 찾는 순서: 환경변수 `MOA_COMMIT` → 저장소의 `.git`을 **파일로 읽어서**(git 실행 파일을 부르지 않는다. NAS 컨테이너에는 git이 없다) → `null`. 서버 시작 때 한 번 읽는다. 인증이 필요하다.

### Issue

```json
{
  "id": 12, "kind": "bug", "title": "달력에서 5월이 안 넘어가요", "body": "…",
  "status": "open", "resolution": "", "fixed_in": null,
  "context": {"route": "#/calendar", "viewport": "390x844", "user_agent": "…", "theme": "dark"},
  "app_version": "0.7.0", "app_commit": "0806c27", "asset_id": null,
  "attachments": [{"id": "uuid", "url": "/api/issues/12/attachments/uuid", "width": 1170, "height": 2532}],
  "created_at": "2026-11-28T03:00:00Z", "updated_at": "2026-11-28T03:00:00Z", "closed_at": null
}
```

- `id`: 1부터 늘어나는 정수(화면에서는 `제보 12`). 지운 번호를 다시 쓰지 않는다. GitHub 번호는 별도 `GitHub #34`로 구별한다.
- `kind`: `bug|request`. `status`: `open|in_progress|question|done|wontfix`(기본 open, `question`은 F38 확인 필요). `done`·`wontfix`가 되면 `closed_at`이 채워지고, 다시 열면 `null`.
- `title` 1~120자, `body` 0~5000자, `resolution` 0~2000자(처리 내용), `fixed_in` 40자 이하(고친 커밋 해시나 버전) 또는 `null`.
- `context`: 화면이 함께 보내는 진단 정보. 허용 키는 `route`, `viewport`, `user_agent`, `theme`뿐이고 값은 300자 이하 문자열이다. 그 밖의 키는 422. **화면 내용·금액·종목은 자동으로 넣지 않는다.**
- `app_version`·`app_commit`: 접수할 때 서버가 채운다(읽기 전용).
- `asset_id`: 어떤 캡처에 대한 제보일 때. 그 캡처를 지우면 `null`이 된다.

### 엔드포인트

- `POST /api/issues` JSON `{kind, title, body, context, asset_id}` → Issue.
- `GET /api/issues` 쿼리 `status`(위 다섯 값 또는 `active` = open+in_progress), `kind`, `limit`(기본 50, 1~200), `offset` → `{items, total, counts: {open, in_progress, question, done, wontfix}}`. 최신순. `counts`는 필터와 무관한 전체 수.
- `GET /api/issues/{id}` → Issue. `PATCH /api/issues/{id}`(`kind, title, body, status, resolution, fixed_in`) → Issue. `DELETE /api/issues/{id}` → `{ok:true}`(첨부 파일도 지운다).
- `POST /api/issues/{id}/attachments` multipart `file` 하나 → Issue. 이슈당 3장, 장당 5MB·4천만 화소, JPEG·PNG·WebP(캡처 업로드와 같은 판정). 원본 그대로 `data/issues/` 아래에 보관하고 정적으로 공개하지 않는다. `GET /api/issues/{id}/attachments/{aid}` → 이미지(`Cache-Control: private, no-store`). `DELETE …/attachments/{aid}` → Issue.
- 전체 백업 zip에 이슈와 첨부도 들어간다.

### 개발 쪽 도구 `tools/issues.py`

서버를 거치지 않고 데이터 폴더의 DB를 직접 읽는다(로그인 비밀번호가 필요 없다). `list`·`show`는 `--data <폴더>` → `MOA_DATA_DIR` → 저장소 `data/` 순서다. F16부터 `sync`·`close`·`start`·`reopen`은 명시한 `--data` 또는 비어 있지 않은 `MOA_DATA_DIR`가 없으면 종료 코드 2로 거절한다. 실제 자료를 추측해 고르지 않는다.

- `list [--status active]`, `show <id>`: 읽기 전용으로 연다.
- `sync [--out <로컬 폴더>]`: 기본 출력은 저장소의 Git 밖 `.team/issues/`다. 이슈마다 `0012-bug.md`를 만들거나 고친다. 앞머리(front matter)에 id·kind·status·created·app_version·app_commit·fixed_in, 본문에 제목·내용·처리 내용. 첨부 이미지는 옮기지 않고 장수만 적는다. 저장소 내부 출력은 Git에서 무시하는 `.team/` 또는 종전 `issues/` 아래만 허용하고, 그 밖의 저장소 내부 경로는 거절한다. 저장소 밖 명시 경로는 허용한다. 임시 파일을 쓴 뒤 교체해 중간에 잘린 파일을 남기지 않는다. 이 출력은 GitHub 공개 게시물이 아니다.
- `close <id> --fixed-in <커밋> [--note "<처리 내용>"]`, `start <id>`, `reopen <id>`: 상태를 바꾼다. 서버가 켜져 있어도 안전하게(짧은 트랜잭션, busy timeout). `--note`를 생략하면 기존 처리 내용을 유지한다. 명시한 빈 문자열은 처리 내용을 비운다. 이 명령들은 GitHub에 자동 전송하지 않는다.
- 커밋에서 로컬 제보는 `(앱 제보 12)`, 실제 GitHub 번호는 `(#34)`로 구별한다.

### 화면

- **제보 버튼**: 홈 상단 바에 설정 옆 `제보` 아이콘 버튼(모든 탭에서 보인다), 설정 화면에 `버그 제보·기능 요청`과 `내 제보 보기`, 오류 화면("문제가 생겼습니다")에 `이 문제 제보하기`.
- **제보 시트**: `버그 / 요청` 전환, 제목, 내용(버그: "무엇을 했는지 · 무엇이 나왔는지 · 무엇을 기대했는지" 안내), 스크린샷 첨부(선택, 3장까지), "함께 보내는 정보" 펼침(화면 주소, 화면 크기, 브라우저, 테마, 앱 버전 — 무엇이 가는지 그대로 보여 주고 끌 수 있다). 보내면 "#12로 접수했습니다"와 `보기`.
- **내 제보**(`#/issues`): `열림 / 처리됨` 전환과 건수, 번호·종류·제목·상태 칩·날짜. 상세에서 내용, 처리 내용과 고친 버전, 고치기·지우기·다시 열기.
- **설정 맨 아래**: `버전 0.7.0 · 0806c27`.
- 오프라인이면 보내지 않고 "연결되면 다시 보내 주세요"라고 알린다(기기에 저장해 두지 않는다).

## 종목 지도

사용자 결정(2026-11-28): 내 기록에 있는 종목들을 주식 시장 지도(트리맵 히트맵)처럼 한눈에 본다. 칸의 **크기**는 그 종목에 들어간 돈, **색**은 그 종목에서 번 돈이다. 이 앱은 시세를 받지 않으므로 색은 "오늘 등락"이 아니라 **내 실현 손익**이다. 화면에 그 점을 밝힌다.

### `GET /api/instruments/map`

쿼리 `from`, `to`, `scope`(대시보드와 같다).

```json
{
  "range": {"from": null, "to": null},
  "items": [
    {"name": "기아", "market": "KOSPI", "type": "stock", "group": "KOSPI 주식",
     "trades": 2, "buy_amount": 0, "sell_amount": null, "realized_pnl": null, "return_rate": null,
     "quantity": 22, "cost": 0, "avg_price": 0, "complete": true, "last_date": "2026-02-02"}
  ],
  "groups": [{"name": "KOSPI 주식", "instruments": 4}],
  "excluded": {"no_instrument": 8}
}
```

- 종목이 있는 거래만. `trades`·`buy_amount`·`sell_amount`·`realized_pnl`·`return_rate`는 기간(`from`~`to`) 안의 거래로 계산하고, 규칙은 대시보드·통계와 같다(더할 값이 없으면 `null`).
- `quantity`·`cost`·`avg_price`·`complete`는 보유 추정(`GET /api/holdings`)과 같은 계산이고 기준일은 `to`(없으면 오늘)다. 계산할 수 없으면 `null`.
- `market`·`type`·`group`: 종목명 사전에서 찾는다(이름·별칭, 공백과 대소문자 무시). `group`은 `KOSPI 주식`, `KOSDAQ 주식`, `ETF`, 사전에 없으면 `기타`(`market`·`type`은 `null`).
- 정렬: `cost` 내림차순(`null`은 뒤), 그다음 `buy_amount` 내림차순, 이름. `groups`는 종목 수 내림차순.

### 화면

- `종목` 탭 맨 위에 `지도 / 목록` 전환. 종목이 둘 이상이면 지도가 기본이다.
- 지도는 트리맵이다(SVG, 라이브러리 없음). 묶음(`group`)별로 구획하고 묶음 이름을 구획 위에 작게 쓴다.
- **크기 기준**: `보유 원가`(기본) / `매수 금액` / `거래 수`. 기준 값이 없거나 0인 종목은 지도에서 빠지고, 지도 아래에 "지도에 없는 종목 N개"로 이름을 적는다.
- **색 기준**: `실현 수익률`(기본) / `실현손익`. 이익은 빨강, 손실은 파랑, 값이 없으면 회색. 크기에 따라 진해지는 5단계 이상의 색이고 범례를 둔다. 색에만 기대지 않게 칸 안에 부호 있는 값을 쓴다.
- 칸 안: 종목 이름과 색 기준 값. 칸이 작으면 이름만, 더 작으면 글자를 뺀다. 누르면 그 종목 화면. 길게 누르거나 초점을 주면 매수 금액·보유 수량·평균 단가·실현손익을 보여 준다.
- 종목 지도의 기간 선택은 아래 F14의 `오늘 / 이번 달 / 올해 / 누적`을 따른다. 홈과 거래 내역의 기존 기간 선택은 유지한다.
- 지도 아래 안내: "크기는 기록된 거래로 계산한 값이고, 색은 시세가 아니라 내 실현 손익입니다."
- **설정 기억(사용자 결정 2026-11-30: "지도의 경우 최근 내가 설정한 세팅이 유지되게", "서버에서 기억하는게 아닌 앱 자체에서 기억하게"):** 지도에서 마지막으로 고른 기간·크기 기준·색 기준·범위를 **이 기기의 브라우저 저장소(localStorage)**에 기억한다. 서버에는 저장하지 않는다. 주소에 이 값이 없이 지도를 열면(하단 탭·홈·다른 화면에서 들어올 때) 기억한 값으로 연다. 주소에 값이 있으면 주소가 우선하고, 그 값을 새로 기억한다. 모르는 값·깨진 기억은 버리고 기본값으로 연다. 저장소를 못 쓰면(예외·사생활 모드) 기억 없이 지금처럼 동작한다. 종목 화면의 지도/목록 전환도 같은 방식으로 기억한다. (F19와 함께 0.13.0)
- **지도 주소 쿼리(검증 질문 답):** `#/instruments?view=map|list&period=today|month|year|all&size=cost|buy|trades&color=rate|pnl&scope=all|confirmed`. 칩(기간·크기 기준·색 기준)을 바꾸면 기본값까지 모든 값을 주소에 싣는다. 범위(scope)는 지도에 칩이 없고 다른 화면의 링크로 정해지며, `confirmed`이면 지도 위에 '확인된 거래만 · 전체 거래로 보기'를 보인다. **모르는 값**(예: 예전 `period=3m`)은 그 칸이 주소에 없는 것으로 보고 기억한 값, 기억도 없으면 기본값으로 연다(F14의 '누적으로 연다'를 이 규칙으로 바꾼다). 로그아웃해도 지도·정렬 기억은 지우지 않는다.
- 같은 내용은 `목록` 보기에서 표로 읽을 수 있다.

## 기기 연결 (안드로이드 앱)

사용자 결정(2026-11-28): 갤럭시용 앱을 만든다. 앱은 NAS의 이 서버에 연결하고, 사진 권한을 받아 스크린샷 폴더에 새 파일이 생기면 증권 앱에서 찍은 것만 자동으로 올린다. 화면은 이 웹앱을 앱 안에 그대로 띄운다. 앱 소스는 저장소의 `android/`에 둔다.

### 기기 토큰

- 앱은 비밀번호를 보관하지 않는다. 처음 한 번 로그인해 **기기 토큰**을 받고, 그 뒤에는 토큰만 쓴다. 서버에는 토큰의 해시만 저장한다.
- `POST /api/devices/pair` JSON `{username, password, name}` → `{device: Device, token}`. 인증 없이 부를 수 있고, 로그인과 같은 시도 제한·같은 401 문구를 쓴다. `name`은 1~40자(예: "갤럭시 S24"). `token`은 이 응답에서 한 번만 보인다(32바이트 이상 무작위, URL-safe). 기기는 10대까지(넘으면 409).
- Device: `{id, name, created_at, last_used_at, uploads}`. `uploads`는 그 기기가 올린 사진 수.
- `GET /api/devices` → `{items: Device[]}`(세션 필요). `DELETE /api/devices/{id}` → `{ok:true}`: 연결 해제(그 토큰은 즉시 401). 비밀번호를 바꾸면 모든 기기 토큰도 폐기한다.
- 토큰으로 부를 수 있는 것(`Authorization: Bearer <token>`)은 아래뿐이다. 그 밖의 경로에 토큰만 들고 오면 401.
  - `GET /api/devices/me` → Device(연결 확인).
  - `POST /api/devices/session` → `{username}` + 세션 쿠키. 앱이 웹 화면을 띄우기 전에 불러 로그인된 상태로 만든다(세션 규칙은 로그인과 같다).
  - `POST /api/assets`(올리기), `GET /api/assets/{id}`(자기가 올린 사진의 인식 상태 확인), `GET /api/trades?asset_id=`(그 사진에서 읽은 거래 수 알림용), `GET /api/analysis/status`, `GET /api/version`.
- 토큰 요청에는 `Origin` 검사를 하지 않는다(브라우저가 아니다). 쿠키와 토큰이 함께 오면 쿠키를 따른다.

### 올린 곳 기록

- `POST /api/assets` multipart에 선택 필드 `origin`(JSON 문자열): `{"app": "M-STOCK", "captured_at": "2026-11-28T02:15:00+09:00", "path": "DCIM/Screenshots"}`. 허용 키는 이 셋, 값은 200자 이하 문자열, `captured_at`은 ISO 8601. 틀리면 422.
- Asset에 읽기 전용 `origin: {device, app, captured_at, path} | null`이 생긴다. `device`는 토큰으로 올렸을 때 서버가 채우는 기기 이름이다. 웹에서 올린 사진은 `null`.
- `captured_at`은 스크린샷을 찍은 시각이며, 2026-11-29 사용자 결정에 따라 사진 기본 날짜의 메타데이터 후보로 사용한다("사진 메타데이터 기본 날짜"). 체결 행의 실제 거래 날짜를 이 시각으로 바꾸지는 않는다. 화면에는 올린 기기와 찍은 시각을 보여 준다.
- 같은 파일을 다시 올리면 지금처럼 `duplicates`로 돌아오고 `origin`은 바뀌지 않는다.

### 앱 (`android/`)

- Kotlin, 최소 Android 8.0(API 26), 대상 API 35. 화면은 셋: 연결(서버 주소·사용자 이름·비밀번호·기기 이름), 본 화면(WebView), 자동 올리기 설정.
- 권한: 인터넷, 사진 읽기(13 이상 `READ_MEDIA_IMAGES`, 그 아래 `READ_EXTERNAL_STORAGE`), 알림(13 이상). 14 이상에서 "선택한 사진만"을 고르면 자동 감지가 되지 않으므로 그 사실과 설정으로 가는 길을 화면에 알린다.
- 자동 감지: 이미지 저장소(MediaStore)에서 `DCIM/Screenshots`와 `Pictures/Screenshots`(하위 폴더 포함)의 새 이미지를 찾는다. 그 밖의 폴더(`Download/Screenshots` 등)는 올리지 않는다. 앱이 꺼져 있어도 돌도록 WorkManager(저장소 변경 트리거 + 15분 주기 보조)를 쓴다. 연결한 시점 이후의 스크린샷만 대상으로 한다(예전 스샷을 한꺼번에 올리지 않는다. 설정에서 "지난 스샷도 올리기"를 따로 누를 수 있다).
- 고르기: 갤럭시는 파일 이름이 `Screenshot_YYYYMMDD_HHMMSS_앱이름.jpg`다. 설정의 "올릴 앱"에 든 앱의 스샷만 올린다. 처음에는 아무 앱도 선택되어 있지 않고, 최근 스샷에서 보인 앱 이름 목록에서 사용자가 고른다. 앱 이름이 없는 파일 이름(다른 제조사·구버전)은 "앱 이름 없음"으로 묶어 고를 수 있게 한다.
- 올리기: 토큰으로 `POST /api/assets`, 실패하면 간격을 늘려 다시 시도, 대기열은 기기에 저장. 설정: 자동 올리기 켜기/끄기, Wi-Fi에서만. 401이면 연결이 끊겼다고 알리고 멈춘다.
- 알림: 올린 사진의 인식이 끝나면 "거래 N건을 읽었습니다"(또는 "거래를 찾지 못했습니다")와 그 캡처로 가는 길. 금액은 알림에 쓰지 않는다(잠금 화면에 보인다).
- 서버 주소: `https://`를 권하고, `http://`는 사설 주소(10.x, 172.16~31.x, 192.168.x.x), Tailscale 대역(100.64.0.0/10), IPv6 사설 주소(fc00::/7), `localhost`일 때만 경고와 함께 허용한다.
- WebView는 연결한 서버의 출처 밖으로 나가지 않는다(다른 주소는 기본 브라우저로). 파일 선택(수동 올리기)이 동작해야 한다.
- 자동 올리기를 켜기 전, 올릴 앱을 고르기 전에 찍은 스크린샷은 나중에 켜도 자동으로 올리지 않는다("지난 스샷도 올리기"로만). 앱 이름은 대소문자까지 같아야 같은 앱이다. "Wi-Fi에서만"은 데이터 요금이 나가지 않는 네트워크를 뜻한다.
- 앱에서 연결을 해제하면 서버의 기기 기록도 지운다. 웹 설정 화면에도 `연결된 기기` 목록(이름·마지막 사용·올린 장수)과 `연결 해제`가 있다(폰을 잃어버렸을 때 웹에서 끊는다).
- 배포: APK 직접 설치. 지금은 디버그 서명이고, 스토어에 올리지 않는다.

## F10 실사용 흐름 개선 (사용자 결정 2026-11-29)

이 절의 변경은 위의 날짜·인식 칩·갤럭시 화면 규칙에 우선한다. `종목`을 `모음`으로 바꾸는 명칭·구조 변경과 LAN 서버 자동 찾기는 사용자 정정으로 취소됐다. 기존 종목과 모음의 의미를 유지한다.

### 사진 메타데이터 기본 날짜

- 새 사진의 `dates` 기본값 우선순위는 사용자가 보낸 `metadata.dates`(빈 배열 포함) → 유효한 EXIF 촬영일 → `origin.captured_at` → 파일 수정일 → 기존 OCR 날짜 제안이다. 메타데이터와 OCR 모두 날짜를 알 수 없으면 빈 배열로 남기고 확인을 요청한다. 업로드 시각이나 파일 이름으로 날짜를 만들어 넣지 않는다.
- EXIF는 `DateTimeOriginal`을 우선하고 없으면 `DateTimeDigitized`, `DateTime`을 본다. `YYYY:MM:DD HH:MM:SS`의 실제 존재하는 날짜·시각이어야 한다. 오프셋 없는 EXIF는 사진에 기록된 달력 날짜를 그대로 쓴다. 손상된 EXIF는 업로드를 실패시키지 않고 다음 후보를 사용한다.
- `origin.captured_at`과 파일 수정 시각은 Asia/Seoul 달력 날짜로 해석한다. 자동 기본값은 1900-01-01 이상이며 업로드일보다 미래인 날짜는 쓰지 않는다. 원본 바이트와 SHA-256은 그대로다.
- Android의 `origin.captured_at`도 파일 이름에서 만들지 않는다. 이미지 저장소의 유효한 `DATE_TAKEN`을 우선하고 없으면 `DATE_ADDED`를 쓴다. 새로 발견한 사진의 시각은 대기열에 보존하며 기존 대기열은 저장된 `DATE_ADDED`로 호환한다. 이 시각은 사진 기본 날짜의 후보일 뿐 체결 행의 실제 날짜를 바꾸지 않는다.
- `POST /api/assets` multipart에 선택 필드 `file_metadata`를 추가한다. JSON 배열이며 파일과 같은 순서·같은 개수다. 항목은 `null` 또는 `{last_modified: 정수|null}`이고 `last_modified`는 Unix epoch 밀리초다. 키는 이것만 허용한다. null·0은 정보 없음, 음수·불리언·소수·범위 초과·잘못된 JSON·개수 불일치는 422 한국어 오류다. 상한은 253402300799999이며 날짜 변환이 불가능하면 422다. 기존 본문/파일 제한과 배치 전체 거부 규칙을 유지한다.
- 웹은 사용자가 고른 File의 유효한 `lastModified`를 이 필드로 보낸다. 서버가 EXIF 우선순위를 적용하도록, 기본값을 사용자 지정 `metadata.dates`인 것처럼 보내지 않는다. 명시적으로 날짜를 적은 경우만 `metadata.dates`를 보낸다. 합성 File/Blob에 원래 시각이 없는 붙여넣기는 시각을 지어내지 않는다.
- 기본 날짜는 사진의 기록 날짜이며 사용자가 기존 편집 화면에서 변경할 수 있다. 사용자가 지정·수정·비운 날짜는 OCR 완료·재인식이 덮어쓰거나 다시 채우지 않는다. 명시적으로 비운 `[]`도 보호한다. 이 보호 정보는 내부에 저장해 서버 재시작 후에도 유지한다.
- 기존 사진의 날짜는 일괄 변경하지 않는다. 중복 파일 재업로드도 기존 날짜·메타데이터를 유지한다. 체결 행에서 읽은 실제 거래 날짜는 사진 기본 날짜로 치환하지 않는다. 사진 시각만으로 거래 날짜의 연도를 추측하지 않는다.

### 인식 결과와 거래 입력

- 사진 상세·거래 확인 화면에서 인식 결과를 여러 줄 칩으로 모두 표시한다. 종목·기록 날짜·유형·매수/매도와 이미 붙인 태그를 표시하고, `외 N개`로 숨기거나 가로 밀기에 의존하지 않는다. 내용이 많으면 같은 결과 판을 세로로 읽는다.
- 종목 칩을 누르면 그 종목과 근거 사진, 사진의 기록 날짜, 명확히 읽힌 매수/매도가 채워진 거래 창으로 연결한다. 가격·수량·금액·손익은 추측해서 넣지 않는다. 종목 편집은 별도 `종목 입력/수정` 버튼으로 유지한다.
- 해당 사진에 같은 종목의 거래가 정확히 한 건 있으면 그 거래 수정 창을 연다. 여러 건이면 기존 거래를 고르거나 명시적으로 새 거래를 추가하게 한다. 조회 실패를 거래 없음으로 간주해 중복 거래를 만들지 않는다.
- 기존 태그/테마 칩은 그 태그가 채워진 거래 입력으로 연결한다. 사진에 종목이 하나뿐이면 함께 채우고 여러 개면 임의로 고르지 않는다. 새 산업 테마를 추론하거나 외부에서 찾지 않는다. 거래 태그의 기존 개수·길이 규칙을 지킨다.
- 칩을 누르는 것만으로 서버 기록·확인 상태를 바꾸지 않는다. 저장·취소·실패 시 초안 유지·원래 사진 복귀와 중복 제출 방지는 기존 거래 입력 규칙을 따른다. 작성 중인 다른 폼을 버리게 하지 않는다.

### 기록 있는 달 표시

- 달력의 월 제목을 눌러 연도와 12개 달을 고르는 화면을 연다. 기록이 있는 달은 초록색 음영과 `기록 있음` 설명으로 표시한다. 선택 상태·초점과 손익의 빨강/파랑은 구분하고, 밝게/어둡게·44px 조작 영역·키보드를 지원한다.
- `GET /api/calendar/months?year=YYYY&date_basis=record|upload` → `{months:[{month:"YYYY-MM", assets:정수, trades:정수}]}`. 인증 필요. year는 필수 ASCII 4자리 1900~9999, date_basis 기본 record이며 잘못된 값은 422 한국어 오류다.
- 사진은 record이면 연결된 날짜, upload이면 업로드일로 센다. 같은 사진의 날짜가 한 달에 여러 개여도 그 달에는 1장이다. 거래는 항상 거래 날짜로 세며 직접 입력·자동 인식 거래 모두 포함한다. 사진 또는 거래가 있는 달만 오름차순으로 반환한다. 빈 DB는 `months:[]`다.
- 저장·수정·삭제 후 표시를 갱신하고 다른 연도로 이동할 때 이전 응답을 잘못 적용하지 않는다. 조회 실패는 빈 달로 단정하지 않고 재시도 안내를 보여 준다.

### 갤럭시 연결·제목줄·사진 권한·올릴 앱

- 연결 화면의 서버 주소는 저장된 이전 주소를 우선하고, 없으면 빌드 시 주입한 `DEFAULT_SERVER_URL`을 미리 채운다. 사용자가 수정할 수 있고 작성 중인 주소를 늦게 덮어쓰지 않는다. 자동 검색·포트 스캔·NSD/mDNS는 추가하지 않는다. 실제 IP는 Git 밖 로컬 빌드 설정으로 주입한다. 비밀번호는 저장하지 않는다.
- 본 화면은 제목 표시줄 하나만 사용한다. Android WebView의 UA에 `MaemaeMoaAndroid/1`을 붙이고 웹은 이 마커에서 중복 브랜드 헤더를 숨긴다. 일반 브라우저의 제목줄은 유지한다. 네이티브 설정 메뉴에서 `자동 올리기 설정`, 웹 `앱 설정`과 `제보`에 접근할 수 있어야 한다. 내부 웹 이동은 알려진 같은 출처 경로만 사용하고 JavaScript 브리지를 추가하지 않는다.
- 앱을 열거나 다시 전면으로 가져올 때 사진 권한을 확인한다. 없거나 Android 14 이상의 선택한 사진만 상태이면 필요한 권한을 요청한다. 권한 창 복귀·onResume 반복으로 요청이 무한히 뜨지 않게 전면 진입 한 번당 한 차례로 제한한다. 영구 거절은 앱 설정에서 허용할 수 있게 안내한다. 허용 후에는 안내와 스캔 예약을 갱신한다.
- 사진 권한이 없으면 자동 스캔·전송을 쉬며 이 사유를 안내한다. 권한 문제를 서버 연결 실패로 오인하거나 재시도 횟수를 계속 늘리지 않는다. 권한 복구 후 기존 정책에 따라 재개한다.
- `올릴 앱 선택`을 별도 화면으로 분리한다. 설정에는 선택 개수와 진입 버튼을 둔다. 목록은 기존 스크린샷에서 파악한 앱과 이미 고른 앱을 사용하고, 검색·체크·저장·취소를 제공한다. 설치된 전체 앱 조회 권한을 추가하지 않는다.
- 저장 전 취소는 기존 선택을 바꾸지 않는다. 한 번에 적용하고 기존에 고른 앱의 선택 시각은 보존하며 새로 고른 앱만 현재 시각을 기록한다. 사진 목록에서 사라진 기존 선택도 임의로 해제하지 않는다. 기본 미선택·Screenshots 폴더·연결/활성화/선택 시각 이후 규칙은 유지한다.
- 자동 올리기를 끄거나 앱을 선택 해제하면 아직 보내지 않은 사진에도 적용한다. 대기열은 임의로 버리지 않고 재개 시 현재 업로드 정책을 확인한다. 이미 전송을 시작한 요청을 되돌렸다고 주장하지 않는다.

### 시험 데이터 분리

- 개발·자동 검증 데이터는 임시 서버와 임시 저장소에서만 만든다. 실사용 서버에 fixture/seed를 자동 실행하거나 APK에 계정·사진·거래 예제를 넣지 않는다.
- 사용자가 직접 앱을 열어 기록할 환경은 시험 데이터와 분리한다. 기존 시험 자료 정리는 출처를 확인하고 복구 가능한 백업을 만든 뒤 시험 자료만 대상으로 한다. 직접 등록한 자료와 구분되지 않으면 추측으로 지우지 않는다.

### 일·월·년 종합 보기와 날짜 카드

- 달력에 `일 / 월 / 년` 전환을 둔다. 일 보기는 기존 달력과 해당 날짜의 상세, 월 보기는 선택한 해의 월별 종합, 년 보기는 기록이 있는 연도별 종합이다. 월·년에서는 기록한 사진 수·거래 수·실현손익을 한눈에 보여 준다(업로드한 사진 수는 F19부터 보이지 않는다. 올린 사진은 캡처 탭 '올린 순'). 연도 선택은 월 보기로, 월 선택은 해당 월의 일 보기로 이어진다.
- `GET /api/calendar/overview?unit=month|year&year=YYYY` → `{unit, year:정수|null, totals:Overview, items:[OverviewPeriod]}`. 인증 필요. unit 기본 month. month는 year 필수, year는 ASCII 4자리 1900~9999다. year 단위는 전체 연도를 반환하고 year 필드를 null로 돌려준다. 잘못된 unit/year는 422 한국어 오류다.
- `Overview`의 필드는 `record_assets, uploaded_assets, trades, buy_amount, sell_amount, realized_pnl, missing_amount, missing_pnl`이다. `OverviewPeriod`는 여기에 `period`(`YYYY-MM` 또는 `YYYY`)를 더한다. counts는 0 이상 정수, 금액·손익은 더할 값이 없으면 null이다. 빠진 금액/손익 건수는 기존 대시보드 규칙대로 알린다. 통화 합계를 화면에서 계산하지 않는다.
- 기록한 사진 수는 해당 기간의 `asset_dates`로 사진을 중복 제거해 세고, 업로드한 사진 수는 upload_date로 센다. 거래와 금액·실현손익은 trade.date 기준이다. 같은 사진이 한 해 여러 달에 연결돼 있어도 그해 totals.record_assets는 한 번만 센다. 월의 합으로 연도 사진 수를 계산하지 않는다.
- month의 totals는 선택한 해, year의 totals는 전체 기간이다. 자료가 있는 기간만 items에 넣고 month는 오름차순, year는 내림차순이다. 빈 DB는 items:[]와 건수 0·통화 null의 totals다. 월 화면에서 비어 있는 달을 그리면 건수 0과 `기록 없음`, 통화는 `—`로 표시한다.
- 기록이 있는 달의 초록 음영과 선택·초점 표시를 유지한다. 기록일/업로드일은 서로 다른 의미임을 화면에 이름으로 표시한다. 조회 중·오류·빈 상태를 구분하고, 저장·삭제 후 종합 보기의 캐시도 갱신한다.
- `이날의 거래`와 `이날의 캡처`는 같은 카드 외곽·제목·건수·추가 버튼 배치와 여백을 사용한다. 거래 목록과 사진 그리드의 특성은 유지하며 빈 상태·불러오는 중·오류 안내도 같은 형식으로 맞춘다.
- 시작일·종료일은 휴대폰에서도 전체 날짜가 보여야 한다. 좁은 화면에서는 날짜 입력을 충분한 너비로 세로 배치하고, 입력 글자를 16px 미만으로 줄이거나 날짜를 말줄임 처리하지 않는다. 범위 요약 문구도 잘리지 않게 줄바꿈한다.

### 캡처 최근 검색어

- 캡처 검색창 아래에 최근 검색어를 최대 5개, 최신순으로 표시한다. 누르면 해당 검색어를 채우고 다시 검색한다. 빈 문자열은 저장하지 않고 NFC·앞뒤 공백·연속 공백·대소문자를 정리해 중복을 합친다. 가장 최근 입력한 표기를 유지한다.
- 검색 실행(Enter·검색 버튼·최근 검색어 선택)을 기준으로 기록하고 입력 중 글자 조각을 계속 저장하지 않는다. 기존 실시간 필터가 있어도 이 규칙은 별개다. 검색 전체를 한 항목으로 취급하며 단어별로 나누지 않는다.
- 이 기기의 로컬 저장소에만 보관하고 서버·로그·외부 서비스로 보내지 않는다. 전체 지우기를 제공하며 명시적 로그아웃 시 지운다. 저장소 오류·손상된 값이 검색을 막지 않아야 한다. 보관할 문자열은 최대 200자이며 긴 검색도 검색 자체는 막지 않는다.

### 기존 종목 드롭다운

- 거래 입력·수정과 사진 종목 입력·수정의 이름 입력칸에는 `기존 종목 선택` 드롭다운 버튼을 둔다. HTML datalist의 숨겨진 제안에만 의존하지 않는다. 버튼을 누르면 현재 등록된 종목을 볼 수 있고 선택하면 해당 입력/편집 초안에 반영한다. 선택만으로 저장하지 않는다.
- 사진과 거래에 등록된 종목을 함께 사용하고 NFC·대소문자·공백 차이로 중복 표시하지 않는다. 등록된 종목이 없어도 직접 입력은 가능하며 빈 목록임을 알린다. 새 이름 입력을 기존 목록으로 제한하지 않는다.
- 모바일에서 메뉴가 화면 밖으로 잘리지 않고 키보드·취소·초점 복귀를 지원한다. 종목 선택이 날짜·메모·금액 등 다른 초안을 지우거나 폼을 제출하지 않는다.

## F11 ETF 종목 오독 교정 (2026-11-29)

- 확인된 오독 `TIGER O|2S&P500`은 `TIGER 미국S&P500`으로 인식한다. 로컬 사전에 실제로 있는 `TIGER 미국S&P500` 및 동일 접두어의 파생 상품에만 이 고정 OCR 별칭을 적용한다. 대소문자·공백은 기존 규칙을 따르고 `(H)` 등 알려진 긴 상품명은 구별한다. 보이지 않는 글자를 추측하거나 일반 유사도 매칭으로 다른 종목을 만들지 않는다.
- 오독 별칭 뒤에 공백 없이 모르는 상품 접미사·괄호·말줄임이 붙어 있으면 기본 상품으로 단정하지 않는다. 정상 이름과 오독 별칭이 함께 있어도 같은 종목은 처음 나온 순서로 한 번만 반환하며 DB에 이미 등록된 동일 종목의 표기를 우선한다. 줄을 넘어 이름을 이어 붙이지 않는다.
- 기본 OCR 본문·금액·수량·손익·날짜 판독 규칙과 사용자 수정 보호는 유지한다. 외부 OCR·AI·새 의존성을 추가하지 않으며 기존 사진을 일괄 재인식하거나 사용자 기록을 자동 수정하지 않는다. 서버 수정 버전은 0.8.1이며 Android APK 재빌드는 필요 없다.

## F12 달력 확대·축소 구현

사용자가 `docs/design/calendar-zoom-spec.md` 검토 후 구현을 승인했다. 이 절이 F10의 월·년 화면 규칙에 우선한다. 기존 집계 API의 응답·정렬·totals 의미는 변경하지 않는다.

- 기존 `일 / 월 / 년` 버튼을 유지한다. 일은 현재 월 달력과 선택일의 거래·캡처, 월은 한 해의 12개월을 3열 4행, 년은 선택 연도가 속한 10년(예: 2020~2029)을 3열 4행으로 표시한다. 년의 마지막 두 칸은 비우고 조작·초점 대상에서 제외한다. 빈 기간도 격자에 표시한다.
- 월·년 칸에는 명칭만 보이게 하고 데이터 유무는 초록 음영, 선택은 별도 테두리로 표시한다. 칸 안에 건수·금액·손익·긴 종합 카드를 넣지 않는다. 접근성 이름에는 기간·기록 유무·선택 상태를 전달한다.
- 초록색은 사진 또는 거래가 한 건 이상 있는 일·월·년에 적용한다. 거래는 실제 거래일, 사진은 선택한 기록일/업로드일 기준이다. 기존 거래 보기의 사진 기준은 record, 사진 보기에서는 고른 basis를 상위 단계에도 이어 쓴다. 손익 숫자의 색은 유지하되 기록 있는 칸의 배경은 초록으로 통일한다. 조회 중·실패를 빈 기간으로 표시하지 않는다.
- 하단은 **선택일·선택월·선택연도**의 상세·종합이다. 월 하단은 `2026년 5월 종합`, 년 하단은 `2026년 종합`처럼 기간을 명시한다. 격자에 보이는 해 전체·10년 전체 합계를 선택 기간 요약으로 쓰지 않는다. `/api/calendar/overview`의 해당 `items`를 사용하고 금액이나 여러 기간의 사진 수를 화면에서 더하지 않는다. 없는 기간은 건수 0·통화 null의 빈 항목으로 표시한다.
- 연도 칸은 해당 연도의 월 보기, 월 칸은 해당 월의 일 보기로 확대한다. 월 진입 시 그 달의 마지막 선택일을 복원하고, 이력이 없으면 해당 사진 기준과 거래일을 합친 최근 기록일을 선택한다. 기록도 없으면 **현재 달은 오늘, 다른 달은 1일**을 사용한다(미응답 항목에 대한 총괄 구현 기본값). 명시적인 날짜 링크는 유지한다. 기록 조회가 실패하면 임의로 빈 달이라 단정해 날짜를 바꾸지 않고 재시도를 제공한다.
- 선택일 이력은 이 기기의 로컬 저장소에 날짜만 저장하고 명시적 로그아웃 시 지운다. 손상·저장소 거절은 화면 사용을 막지 않는다. 선택값은 실제 존재하는 날짜인지 확인하고 다른 달의 이력을 잘못 적용하지 않는다.
- 마지막으로 보던 날짜에는 월 진입 시 자동으로 정한 최근 기록일·빈 달 대체일과 명시적 날짜 링크로 실제 일 화면에서 본 날짜도 포함한다. 다른 달을 거쳐 돌아올 때 새 기록 때문에 그 날짜가 바뀌지 않는다. 앱 첫 진입의 기본 '오늘'은 기존 월별 기억을 덮거나 월 진입 시 그 기억을 가리지 않는다. 조회 중·실패로 아직 확정하지 못한 날짜는 새 이력으로 저장하지 않는다.
- 이전/다음은 일에서 한 달, 월에서 한 해, 년에서 10년 단위로 표시 범위를 이동한다. 유효 범위는 1900~9999다. 표시 범위 이동만으로 선택 기간을 바꾸지 않고 요약 제목은 실제 선택 기간을 가리킨다.
- 일→월에서는 달력판이 선택 월 칸으로, 월→년에서는 12개월판이 선택 연도 칸으로 축소되는 모션을 제공한다. 역방향은 선택 칸에서 판으로 확대한다. 상단 전환 버튼과 달력 영역 위치를 유지하고, 단순한 목록 교체나 페이드만으로 대체하지 않는다. 빠른 연속 전환·화면 이탈·크기 변경 후 잔상·중복 조작·잘못된 마지막 선택이 남지 않아야 한다. 모션 줄이기 설정에서는 확대·축소를 생략한다.
- 추가·수정·삭제 후 일·월·년의 초록 표시와 선택 기간 요약을 갱신한다. 360/390px·밝게/어둡게·44px 조작 영역·16px 입력·키보드·초점 복귀를 지킨다. 기존 일 보기·거래 입력·사진 편집·드롭다운을 보존한다.

## F13 로컬 관리자 계정 추가

사용자의 추가 관리자 계정 생성 요청이다. 하나의 자료 공간을 여러 관리자 계정이 같은 권한으로 관리한다. 기존 계정을 교체하거나 자료를 분리하지 않는다. 실제 요청 ID·비밀번호는 계약·예제·테스트·로그에 넣지 않는다.

- 기존 소유자와 세션·기기·자료를 보존한 채 추가 관리자를 지원한다. 로그인은 입력한 사용자명을 조회하고 세션·기기에서 해당 관리자 신원을 유지한다. 비밀번호 변경은 해당 계정의 비밀번호만 바꾸고 그 계정의 다른 세션·기기 토큰만 폐기한다. 다른 관리자의 계정·세션·기기는 보존한다.
- 최초 계정 설정 API는 기존처럼 계정이 하나라도 있으면 409이며 공개 가입·계정 추가 API를 열지 않는다. 기존 로그인 제한·Origin/Host·토큰 허용 경로·기기별 사진 접근 제한·해시 저장을 유지한다.
- 기존 단일 계정 스키마는 안전하게 마이그레이션한다. 기존 사용자 ID/표기/비밀번호 해시와 세션·기기 연결을 보존하며 외래키 무결성을 검사한다. 빈 DB의 기존 최초 설정 흐름은 유지한다.
- 추가는 로컬 전용 `tools/admin_user.py --data <기존 데이터 디렉터리> --username <이름> --password-stdin`으로 수행한다. 기존 소유자가 없는 경로·잘못된 입력·동일 사용자명은 한국어 오류와 종료 코드 2로 거절하고 기존 계정을 재설정하지 않는다. 성공은 종료 코드 0이다. 비밀번호는 stdin 또는 비노출 입력만 받고 명령행 인수·출력·로그에 넣지 않는다.
- 일반 추가 비밀번호는 기존 10~200자 규칙을 따른다. 사용자가 지정한 짧은 비밀번호는 신뢰하는 로컬 운영자의 명시적 `--allow-short-password`에서만 6~200자를 허용한다. 공개 최초 설정·비밀번호 변경 규칙은 완화하지 않는다. 실제 운영 계정은 사용자 요청값으로 한 번만 생성하고 임시 로그인 세션은 확인 후 정리한다.
- 기존 사용자명 규칙인 NFC 정규화·앞뒤 공백 제거·대소문자 구별을 유지한다. NFKC나 casefold로 서로 다른 기존 사용자명을 합치지 않는다. 같은 정규화 결과의 이름만 중복으로 거절한다.
- 같은 관리자 권한의 기기 목록과 명시적 연결 해제는 전체 자료 공간에 공유하며 기기 한도 10대도 전체 기준을 유지한다. 연결한 관리자 신원과 비밀번호 변경에 따른 본인 기기 폐기는 별개다. 토큰의 자기 사진 접근 제한은 계속 기기별로 적용한다.
- 비노출 터미널 입력은 비TTY·echo 제어 실패 시 일반 입력으로 대체하지 않고 한국어 오류·종료 코드 2로 거절한다. 표준 입력을 통한 암호 전달은 명시적 `--password-stdin`만 허용한다. 성공 출력은 계정 정보 없는 일반 완료 문구로 한다.
- 마이그레이션과 실제 계정 추가는 운영자가 서버를 중지하고 백업한 뒤 수행하고 다시 시작해 검증한다. 백업은 반영 운영 절차이며 앱 시작의 자동 백업이나 실행 중인 서버에 대한 계정 추가 동작을 새로 요구하지 않는다.

## F14 종목 기간 선택

사용자 결정: 종목 화면의 기간 선택을 **오늘 / 이번 달 / 올해 / 누적** 순서로 표시한다. 누적은 기존 전체와 같다.

- 오늘은 기존 `todayYmd()`의 서울 날짜로 `from=to=오늘`을 조회한다. 이번 달·올해는 기존 해당 달 1일~말일·해당 해 1월 1일~12월 31일 범위를 유지한다. 누적은 기존 전체처럼 날짜 제한을 보내지 않는다.
- 기존 기본값 전체는 이름만 누적으로 바꾸어 기본값을 유지한다. 종목 화면에서 최근 3개월 선택지는 제거하며 기존 `period=3m` 링크는 유효하지 않은 종목 기간으로 보고 누적으로 처리한다.
- 종목 범위에 적용한다. 공용 기간 배열을 바꿔 홈·거래 내역의 선택지까지 함께 변경하지 않는다. 기존 크기·색·확인 상태 필터와 종목 이동 동작을 유지한다.
- 기존 집계 API·금액 계산·기록은 변경하지 않는다. 날짜 경계와 실제 요청의 기간 조건, 선택 문구·순서를 확인하고 통합 시 서비스 워커 캐시도 갱신한다.

## F16 GitHub Issues 연동

사용자 결정(2026-11-30): 제보의 GitHub Issues 연동을 구현한다. 앱 상세에서 공개용 기술 요약을 별도로 작성·미리 확인하고 명시적으로 등록한다. 아래 범위가 기존 외부 전송 금지의 예외다. 검토 문서의 개발 PC 도구안에 한정하지 않고, 이번 구현은 **앱 화면 → 이 서버 → 고정 GitHub 저장소**다.

### 공개 범위와 자격 증명

- 외부에는 별도로 입력한 공개 제목·공개 요약, 종류에 따른 `bug`/`enhancement`, 공개된 앱 버전·커밋과 대응용 임의 표지만 보낸다. 원래 제보 제목·본문·resolution·context·asset_id·첨부·계정·서버 주소를 자동 복사하거나 전송하지 않는다. 별도 공개 입력의 초기값은 빈 값이다.
- 제목은 trim 뒤 1~120자, 요약은 trim 뒤 1~5000자다. 화면은 저장소와 공개 범위를 표시하고 금융·계정 정보를 제외한 기술 설명만 적도록 안내한다. 원문 검토·편집과 공개 요약 편집은 다른 동작이다.
- `MOA_GITHUB_ENABLED=1`일 때만 활성화한다. 대상은 서버의 `MOA_GITHUB_REPOSITORY=owner/repo` 하나이며 클라이언트가 URL·대상을 바꿀 수 없다. 유효하지 않은 저장소 표기는 거절한다. API 출처는 `https://api.github.com`으로 고정한다.
- 자격 증명은 서버 프로세스의 `MOA_GITHUB_TOKEN`, 또는 `MOA_GITHUB_USE_GIT_CREDENTIALS=1`로 명시 활성화한 로컬 Git Credential Manager에서 읽는다. 환경 토큰이 우선이다. Git 도구는 비대화형·시간 제한으로 실행하고 로그인 창을 열지 않는다. Git 없는 환경에서도 환경 토큰으로 동작한다.
- 토큰·인증 헤더·도구 출력은 UI·DB·백업·로그·커밋에 넣지 않는다. 자격 증명·GitHub 전송 경계는 독립 테스트에서 가짜로 주입할 수 있어야 한다. 다른 출처로의 HTTP redirect를 따라 토큰을 보내지 않는다.
- 기존 세션 인증·Host/Origin 검증을 적용하고 기기 토큰에는 경로를 열지 않는다. GitHub 오류 본문과 토큰·내부 경로를 오류 응답에 그대로 내지 않는다. 기존 한국어 `detail` 오류 형식을 유지한다.

### 저장·대응·상태

- 스키마 4로 올리고, DB마다 이름·주소와 무관한 임의 UUID를 한 번 만들어 보존한다. 원래 제보·계정·세션·기기·사진·거래·첨부는 그대로 둔다. 백업·복원 때 UUID와 대응표도 유지한다.
- 대응 키는 **DB 공간 UUID + 로컬 제보 id + 저장소**다. 다른 DB의 제보 1을 같은 건으로 취급하지 않는다. 공개 본문 끝에 `<!-- maemaemoa:<uuid>:<id> -->` 표지를 넣는다.
- 대응표에는 원격 번호·구성한 GitHub URL·원격 상태/닫힌 이유·사용자가 승인한 공개 제목/요약·최근 반영 종류/상태·시각·전송 상태·안전한 오류 코드만 둔다. 토큰이나 원문 사본을 넣지 않는다.
- 전송 상태는 `unpublished|sending|published|failed|unknown`이다. 알려진 링크는 다시 생성하지 않는다. 연동 후 설정 저장소가 바뀌면 기존 링크를 다른 저장소에 잘못 전송하지 않고 409로 알린다.
- 상태 대응: local `open|in_progress|question` → GitHub open, `done` → closed/completed, `wontfix` → closed/not_planned. `bug|request` → `bug|enhancement`. 다른 GitHub 라벨은 보존한다.
- 로컬 상태 변경만으로 외부 쓰기를 하지 않는다. 사용자의 명시적 `GitHub에 상태 반영`으로 상태·종류만 반영한다. 원래 제목·본문·처리 메모는 이때도 보내지 않는다. 공개 요약을 고치려면 다시 미리 확인한 뒤 같은 원격 이슈에 반영한다.
- GitHub에서 바꾼 상태는 새로 확인해 캐시에 표시하되 로컬 제보 상태를 자동으로 덮지 않는다. 로컬에서 제보를 지워도 GitHub 글을 자동으로 지우거나 닫지 않는다. 연결된 제보 삭제 화면은 이 차이를 알린다.
- 전송 중인 제보의 로컬 삭제는 409로 막는다. 삭제가 먼저 끝났으면 새 전송을 시작하지 않는다. 미확인 상태를 삭제할 때도 GitHub에 글이 남아 있을 수 있음을 알린다.

### 엔드포인트

기존 Issue 응답 필드는 바꾸지 않는다. GitHub 정보는 별도 경로에서 조회한다. 모든 POST는 JSON이며 모르는 입력 키를 거절한다.

- `GET /api/integrations/github` → `{enabled, available, repository, visibility, reason}`. 저장소·자격 증명을 읽기 전용으로 확인한다. visibility는 `public|private|null`, reason은 `ready|disabled|unconfigured|authentication|permission|rate_limit|unreachable|issues_disabled` 중 하나다. 값·경로·인증 계정은 반환하지 않는다. 설정이 없거나 외부가 꺼져 있어도 기존 제보는 동작한다.
- `GET /api/issues/{id}/github` → `{state, repository, number, url, remote_state, remote_state_reason, title, summary, needs_sync, error_code, synced_at}`. 없는 링크는 unpublished, 번호·URL·원격 상태·시각은 null, 공개 입력은 빈 문자열이다. 기존 링크에는 승인한 공개 입력을 돌려준다. 조회만으로 외부 쓰기를 하지 않는다.
- `remote_state`는 `open|closed|null`, `desired_state`는 `open|closed`다. 닫힌 이유는 `completed|not_planned|null`이다. `error_code`는 null 또는 `disabled|unconfigured|authentication|permission|rate_limit|not_found|gone|validation|unreachable|timeout|issues_disabled|repository_changed|unknown|invalid_response|upstream` 중 하나이며 외부 응답 원문이 아니다. sending 중 거절된 다른 요청이 진행 중인 원래 전송의 상태를 덮지 않는다.
- `POST /api/issues/{id}/github/preview` 입력 `{title, summary}` → `{repository, visibility, title, body, preview_hash, desired_state, desired_state_reason}`. 보낼 본문과 상태를 미리 만든다. 숨은 대응 표지를 제외한 공개 내용과 버전 정보가 화면의 미리보기와 같아야 한다. 원문·첨부는 넣지 않는다. GitHub 쓰기와 공개 입력 저장을 하지 않는다.
- 미리보기는 로컬 준비 기능이다. 연동이 활성화되고 대상 표기가 유효하면 자격 증명이 없거나 원격 확인이 실패해도 200으로 본문을 준비할 수 있으며 visibility는 null이다. 이 경우 자격 증명 없는 외부 요청은 보내지 않는다. 실제 publish·sync는 자격 증명이 없으면 503이고 외부 쓰기와 전송 권한 획득을 하지 않는다. 설정 비활성·잘못된 대상은 미리보기에서도 503이다.
- `POST /api/issues/{id}/github/publish` 입력 `{title, summary, preview_hash, confirm:true}` → 위 GitHub 상태 객체. 서버가 현재 저장소·제보 종류/상태·공개 입력으로 미리보기 해시를 다시 대조한다. 확인 누락/false는 422, 바뀐 미리보기는 409이며 외부 쓰기를 하지 않는다. 새 등록 또는 기존 링크의 공개 입력·상태 반영을 수행한다.
- `POST /api/issues/{id}/github/refresh` 입력 `{}` → 상태 객체. 알려진 번호의 원격 상태를 GET으로 확인한다. unknown이면 표지로 대조해 링크를 복구한다. 번호가 없는 unpublished를 새로 만들지는 않는다.
- `POST /api/issues/{id}/github/sync` 입력 `{confirm:true}` → 상태 객체. 이미 연결된 이슈에 현재 로컬 종류·상태만 반영한다. 공개 내용·원문을 새로 보내지 않는다. 미등록·설정 저장소 불일치는 409다.
- 존재하지 않는 제보는 404, 잘못된 입력은 422, 전송 중·미확인·미리보기 불일치는 409, 연결 불가/미설정은 503, 외부의 기타 실패는 502, 시간 초과는 504다. 응답의 안전한 오류와 별개로 상태 객체에 실패/미확인 상태를 남긴다.

### 중복·오류·재시작

- 생성 전에 대응표와 원격 표지를 확인한다. GitHub 이슈 목록은 closed 포함 전체 상태·페이지를 다루고 PR은 제외한다. 안전한 조회 상한에 걸리거나 조회가 실패하면 새 생성을 중지한다.
- 표지 대조는 인증된 게시 계정이 작성한 이슈만 신뢰한다. GitHub의 인증 계정 ID를 읽기 전용으로 확인하고 원격 `user.id`와 대조한다. 다른 작성자의 동일 표지는 기존 이슈로 연결하거나 덮어쓰지 않고 새 생성도 멈춰 확인 필요로 알린다. 인증 계정 ID·응답은 공개 본문·앱 응답·로그에 넣지 않는다. 지원 자격 증명은 이 계정 확인이 가능한 사용자 토큰 또는 GCM이다.
- DB에서 한 건의 전송 권한을 원자적으로 잡은 뒤 요청한다. 동시 요청은 중복 POST를 보내지 않는다. 네트워크를 기다리는 동안 DB 쓰기 잠금을 오래 잡지 않는다.
- 생성 직후 결과를 기록하기 전에 응답이 끊기거나 5xx·시간 초과·프로세스 종료가 나면 unknown으로 보존한다. 같은 생성 요청을 맹목적으로 다시 POST하지 않는다. refresh로 표지가 발견되면 원격 번호를 연결한다. 찾지 못해도 unknown을 유지하고 자동 재생성하지 않는다.
- 재시작 때 끝나지 않은 sending은 안전한 unknown으로 전환한다. 알려진 링크의 PATCH 재시도는 같은 번호로만 한다. 등록은 성공하고 후속 상태 반영만 실패한 경우에도 번호를 보존한다.
- 401·403·429·404·410·422는 안전한 한국어 사유로 알린다. 권한/제한/삭제/입력 오류를 무한 재시도하지 않는다. 알려진 번호가 사라졌어도 대신 새 이슈를 만들지 않는다.
- 저장소·목록·신규 생성 경로의 404는 `permission`(대상이 없거나 접근할 수 없음), 410은 `issues_disabled`로 분류한다. 이미 알고 있는 이슈 번호 경로의 404·410은 각각 `not_found`·`gone`이다. GitHub는 접근 권한 부족을 404로 숨길 수 있고, 이슈 기능이 꺼진 저장소의 생성은 410이다([오류 진단](https://docs.github.com/en/rest/using-the-rest-api/troubleshooting-the-rest-api#404-not-found-for-an-existing-resource), [이슈 생성](https://docs.github.com/en/rest/issues/issues#create-an-issue)).
- 잘못된 입력·설정·자격 증명·동시 요청처럼 외부 쓰기 권한 획득 전 거절한 경우는 기존 링크 상태를 바꾸지 않는다. 전송을 시작한 뒤의 실패·미확인은 해당 전송의 상태로 남긴다.

### 화면과 검증

- 제보 상세에 `제보 12`와 `GitHub #34`·외부 링크·전송 상태를 구별한다. 미등록은 `등록`(사용자 결정 2026-11-30, 실패 뒤는 `다시 등록`), 등록 후에는 공개 요약 변경·상태 반영·원격 상태 확인을 제공한다. 전송 중 이중 누름을 막고 성공/실패/미확인을 구별한다.
- 설정과 제보 작성 시트는 원문이 서버에 저장되고 별도 공개 요약만 수동으로 GitHub에 올릴 수 있다고 알린다. 기존 로컬 접수·첨부 일부 실패·오프라인 동작은 유지한다.
- 서버 미설정/연결 불가 시 이유를 안내하고 기존 제보는 계속 쓸 수 있다. 작은 화면·키보드·초점 복귀·취소 시 로컬/원격 무변경을 확인한다. 서비스 워커를 v24로 갱신한다.
- API·마이그레이션·CLI·전송 검증은 합성 TEMP 데이터와 가짜 GitHub/자격 증명 경계에서 한다. 원문·첨부·context 누출, 다른 DB의 같은 번호, 동시·중복·페이지 넘김·오류·응답 유실·재시작을 확인한다. 실제 GitHub에 시험 이슈나 앱 시험 제보를 남기지 않는다.

## F17 GitHub App 설치 토큰 (로그인 없이 등록)

사용자 결정(2026-11-30): "github 로그인 안해도 등록할 수 있게". 사용자가 GitHub App `maemae-moa-bot`을 만들어 대상 저장소 하나에만 설치했다. 서버는 사람의 GitHub 로그인(GCM·개인 토큰) 없이 앱 개인 키로 설치 토큰을 받아 F16 등록을 수행한다. 상세 근거는 `docs/design/github-app-no-login.md` 3판과 원장 검토 `docs/reviews/f17-github-app-design.md`다. 이 절은 F16을 아래처럼 고치고 더한다. 여기 없는 F16 규칙은 그대로다.

### 자격 증명 (F16 688·689행을 고친다)

- 방식은 셋이다. **앱**(`MOA_GITHUB_APP_CLIENT_ID` + `MOA_GITHUB_APP_PRIVATE_KEY_FILE`), 사용자 토큰(`MOA_GITHUB_TOKEN`), GCM(`MOA_GITHUB_USE_GIT_CREDENTIALS=1`). `create_app` 때 한 번 정한다.
  - 앱 두 키가 모두 있으면 앱 방식이다. 하나만 있거나, 앱과 다른 방식 설정이 함께 있으면 자격 증명 설정 오류(`authentication` 503, 외부 요청 0)다. 충돌 판정은 정리 전 원래 값으로 한다(`MOA_GITHUB_TOKEN`이 비어 있지 않으면 충돌).
  - 앱 설정이 없으면 F16 그대로다(환경 토큰 → GCM). 실행 중 다른 방식으로 자동 전환하지 않는다.
- 키는 **파일 경로로만** 받는다. 키 내용을 환경 변수로 받지 않는다. 경로는 절대 경로이고 `resolve(strict=True)` 뒤 일반 파일·16 KiB 이하여야 하며, 데이터 폴더와 저장소 체크아웃(`BASE_DIR`) 안이면 거절한다. POSIX에서는 소유자가 실행 UID이고 g·o 비트가 없어야 한다. 암호 없는 RSA 2048비트 이상 PEM(PKCS#1·PKCS#8)만 받는다.
- 비밀 대상에 더한다: 개인 키 내용과 지문, JWT, 설치 토큰, 설치 id, 봇 id, 키 파일 경로. UI·DB·백업·로그·커밋·오류 응답·예외 문구·`repr`에 넣지 않는다. 키 읽기·서명 예외는 모두 `authentication`으로 바꾸고 원래 문구를 버린다.
- 앱 방식 흐름(설계 3절): JWT(RS256, `iss`=Client ID, `iat`=지금-60초, `exp`=지금+5분) → `GET /app`(slug) → `GET /repos/{owner}/{repo}/installation`(설치 id) → `POST /app/installations/{id}/access_tokens` 본문 `{"repositories":["<이름 부분>"],"permissions":{"issues":"write","metadata":"read"}}` → 응답의 permissions가 정확히 그 둘이고 repositories가 대상 하나(`full_name` 대소문자 무시 일치)인지 확인 → `GET /users/{slug}%5Bbot%5D`(설치 토큰)로 봇 id(`login`==slug+`[bot]`, `type`==`Bot`).
  - JWT는 앱 경로에만, 설치 토큰은 저장소·사용자 경로에만 보낸다. 출처 고정·redirect 불허·`github_transport` 시험 경계는 F16과 같다.
  - 토큰·봇 id·유효 시각을 한 묶음으로 메모리에만 캐시한다. 남은 시간 10분 이상만 다시 쓴다. 유효 시간은 응답 `Date`와 `expires_at`의 차로 계산한다. JWT 401이고 `Date`가 30초 넘게 어긋나면 한 번만 보정해 다시 만든다. 401·403(한도 아님)·404·422 실패 뒤, 그리고 토큰을 받은 뒤의 실패(응답 permissions·repositories 불일치, 봇 조회 실패·응답 이상) 뒤 60초는 발급하지 않는다(원장 코드 검토 C1). 설치 토큰 401이면 묶음을 버린다.
  - 묶음은 **전송 권한(`_claim`)을 잡기 전에** 얻는다. `_network` 잠금은 그 단계 안에서 잡았다 놓고, 흐름이 잠금을 잡은 뒤에는 발급하지 않는다. 잠금 뒤 남은 시간이 1분 미만이면 보내지 않고 `failed`다. 묶음 얻기 단계의 실패는 이슈를 보내기 전이므로 링크를 바꾸지 않고 **unknown이 되지 않는다**.
  - 발급 단계 오류는 새 코드를 만들지 않고 기존 코드에 대응한다(설계 9.4): 설정·키 문제·JWT 401 → `authentication`, 미설치 404·일시 중지 403·422·권한/저장소 불일치 → `permission`, 한도 → `rate_limit`, 연결·시간 초과 → `unreachable`/`timeout`, 5xx·3xx → `upstream`, 응답 모양 이상 → `invalid_response`.

### 게시 계정과 표지 대조 (F16 720행을 고친다)

- 게시 계정 id는 방식별로 정한다. 사용자 토큰·GCM은 `GET /user`의 id, 앱은 봇 id다. 대조 규칙(그 계정이 쓴 표지만 신뢰, 다른 작성자의 같은 표지는 연결·덮어쓰기·새 생성 모두 멈춤)은 그대로다. 봇 id는 메모리에만 두고 저장·응답·로그에 넣지 않는다.
- 프로세스에서 처음 성공한 생성 응답의 작성자 id가 봇 id와 같은지 참/거짓만 고정 문장으로 서버 기록에 남긴다.

### F16 공통 수정 (모든 방식에 적용)

- 719행에 더한다: 이슈 목록의 끝은 응답 `link` 헤더에 `rel="next"`가 없을 때다. 쪽 길이로 판정하지 않는다. 다음 쪽은 `page=N+1`로 요청하고 next URL은 따라가지 않되, next URL의 `page`가 N+1이 아니거나 `rel`을 읽을 수 없으면 `invalid_response`로 멈춘다(생성 없음). 상한 10쪽은 그대로다.
- 698행에 더한다: 생성 응답의 `labels`에 종류 라벨이 없으면 같은 번호에 라벨 추가를 한 번 보낸 뒤에 종류를 반영 완료로 기록한다. 라벨 추가가 실패하면 번호를 둔 채 `failed`다.

### API (F16 707·710행에 더한다)

- `GET /api/integrations/github`와 `POST /api/issues/{id}/github/preview` 응답에 `author_kind: "app"|"user"|null`을 더한다. 설정으로 정해진 방식만 보고 정한다(앱 `app`, 토큰·GCM `user`, 그 밖 `null`). 계정 이름·id·slug는 내지 않는다. 경로·상태 코드·`reason`·`error_code` 값과 스키마 4는 바꾸지 않는다.
- 707행의 "읽기 전용 확인"은 "저장소 내용은 쓰지 않는다. 앱 방식의 설치 토큰 발급은 자격 증명 확인으로 본다"로 읽는다.
- 화면은 미리보기의 공개 범위 아래에 게시자를 표시한다: 앱 "게시자: 매매모아 GitHub 앱(봇)", 사용자 "게시자: 서버에 설정된 GitHub 개인 계정(계정 이름이 공개됩니다)". 문구는 설계 9.5를 따른다.

### 의존성·시험·운영

- 새 의존성은 `cryptography`(고정: `cryptography==50.0.2`, `cffi==2.1.1`, `pycparser==3.12`)다. 앱 방식일 때만 함수 안에서 import한다. PyJWT는 쓰지 않는다.
- 메인 `.venv`(8765가 쓰는 환경)에는 설치하지 않는다. F17 시험은 `D:\project\maemae-moa-venvs\f17-test`, 8780은 `D:\project\maemae-moa-venvs\f17-runtime`을 쓴다. `cryptography`가 없으면 F17 시험은 이유를 적고 skip하며, F17 검증은 f17-test에서 F17 skip 0건인 실행만 인정한다.
- 시험은 TEMP에 만든 가짜 키와 JWT를 검증하는 가짜 GitHub로만 한다. 저장소에 PEM을 넣지 않는다. 실제 GitHub에는 요청하지 않는다.
- 실제 키는 저장소·worktree 밖 `%LOCALAPPDATA%\MaemaeMoa\github-app\`에 있다. **에이전트는 `%LOCALAPPDATA%\MaemaeMoa\` 아래를 열지도, 나열하지도, 읽지도 않는다.** 운영 확인은 경로·존재·ACL 참/거짓만 본다.
- 목표 서버·웹 버전은 0.11.0이다. 8780 반영은 설계 11절 순서로 총괄이 별도 배정한다. 8765·NAS는 그대로 둔다.

## F18 앱 업데이트 알림

사용자 결정(2026-11-30): "서버에 업데이트 기능을 넣을 수 있나? 새로운 apk 나오면 받으라고" → "진행해, 0.11.0부터 진행하자". 새 APK가 나오면 서버가 앱 안에서 알리고, 같은 서버에서 APK를 내려받게 한다. 설치는 Android 설치 확인 화면에서 사용자가 직접 누른다(조용한 자동 설치는 하지 않는다). 외부 서비스로 요청하지 않는다.

### 대상과 앱 버전

- Android 앱 0.11.0부터 WebView 사용자 에이전트에 `MaemaeMoaAndroid/1`과 함께 `MaemaeMoaApp/<versionName>` 토큰이 있다(`docs/tasks/apk-0.11.0-release.md`). 이 토큰이 있는 앱에서만 알림을 보인다. 토큰이 없는 예전 앱(0.9.0 이하)과 일반 브라우저에는 알림·받기 단추를 보이지 않는다.
- 버전 비교는 `major.minor.patch` 세 자리 숫자(ASCII)로 한다. 형식이 다르면 비교하지 않고 알리지 않는다. 최신 판이 앱 판보다 높을 때만 알린다.

### 최신 APK 정보 (서버)

- 서버 설정 `MOA_APK_DIR`(절대 경로)이 있을 때만 켠다. 없으면 기능이 꺼지고 다른 동작은 그대로다. 폴더는 Git 밖이다(8780은 메인 폴더의 Git 무시 `dist\`).
- 그 폴더의 `latest.json`: `{"version_name": "0.11.0", "version_code": 4, "file": "maemae-moa-0.11.0-debug.apk", "sha256": "<64자 소문자 hex>", "size": <바이트>, "published_at": "<ISO 8601 UTC>"}`. 모르는 키는 무시한다. `file`은 경로 구분자·`..` 없는 파일 이름이고 `.apk`로 끝난다.
- 서버는 파일이 그 폴더 안 일반 파일이고(`resolve` 뒤 포함 관계 확인), 크기가 `size`와 같고 200 MiB 이하이며, SHA-256이 `sha256`과 같을 때만 "있음"으로 본다. 해시는 파일 크기·수정 시각·파일 id(`st_ino`)가 모두 같을 때만 다시 계산하지 않고, 연 파일 하나로 계산한다. 내려주기 때는 캐시와 관계없이 연 파일 하나로 SHA-256을 다시 계산해 `sha256`과 같을 때만 같은 핸들에서 검증한 크기만큼 보내고, 다르면 404다(원장 F18 코드 검토 C1·C2, 총괄 결정). 조회(`GET /api/app/android`)는 캐시를 쓰므로, 같은 자리에 같은 크기로 덮어쓰고 수정 시각까지 되돌린 경우에는 잠시 "있음"으로 보일 수 있으나 내려받기는 막힌다. 어느 하나라도 어긋나면 "없음"으로 보고 서버 기록에 고정 문장 한 줄(경로·값 없이)만 남긴다.
- 릴리스 때 원장이 APK 복사와 함께 `latest.json`을 임시 파일 → 교체로 쓴다. 서버는 요청 때 읽으므로 재시작이 필요 없다.

### API (세션 인증, 기기 토큰에는 열지 않는다)

- `GET /api/app/android` → `{"available": bool, "latest": {"version_name", "version_code", "size", "sha256", "published_at"} | null}`. 꺼져 있거나 "없음"이면 `available:false`, `latest:null`. 경로·폴더는 내지 않는다.
- `GET /api/app/android/apk` → 있을 때 APK 본문. `Content-Type: application/vnd.android.package-archive`, `Content-Disposition: attachment; filename="<file>"`, `Content-Length`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`. 없으면 404 `{"detail": "받을 수 있는 앱 파일이 없습니다."}`. 클라이언트가 파일 이름·판을 고를 수 없다.
- 기존 Host/Origin 검증과 오류 형식을 따른다.

### 화면

- 앱 안(토큰 있음)에서 `latest`가 앱 판보다 높으면 홈 위쪽에 알림 띠: "새 앱 <판> 버전이 나왔습니다." + **받기** + **나중에**.
  - **받기**는 같은 출처 `/api/app/android/apk` 링크다. 앱의 내려받기(DownloadManager, 세션 쿠키 포함)로 저장되고, 안내 문장 "내려받기가 끝나면 알림을 눌러 설치하세요. 처음 한 번은 '이 출처 허용'을 켜야 할 수 있습니다."를 보인다.
  - **나중에**는 그 판을 이 기기에 기억해(브라우저 저장소, 실패해도 동작) 같은 판으로는 띠를 다시 띄우지 않는다. 더 높은 판이 나오면 다시 띄운다.
- 설정 화면에 "앱 버전 <앱 판>" 줄을 두고, 새 판이 있으면 "최신 <판> · 받기"를 함께 보인다(나중에와 무관하게 늘 보인다). 앱 밖 브라우저에서는 이 줄을 보이지 않는다.
- 오프라인·조회 실패면 띠를 보이지 않고 기존 화면은 그대로다.

### 시험·운영

- 시험은 TEMP의 가짜 APK 파일과 `latest.json`으로 한다(실제 APK를 저장소에 넣지 않는다). 크기·해시 불일치, 폴더 밖 파일, 경로 구분자, 형식이 다른 판, 꺼짐, 인증 없음·기기 토큰을 확인한다.
- 목표 서버·웹 버전 0.12.0, 서비스 워커 캐시는 그때의 다음 번호(0.11.1이 v26을 쓰면 v27). 8780 반영 때 설정에 `MOA_APK_DIR`를 더한다. 8765·NAS는 그대로 둔다.

### 해석 확정 (총괄, 2026-11-30 구현 보고 뒤)

- **`latest.json` 필수 키:** `version_name`·`version_code`·`file`·`sha256`·`size`·`published_at` 모두 필수다. 하나라도 빠지거나 형식이 다르면 "없음"이다. 서버도 판 형식(ASCII 숫자 세 칸, 칸마다 1~9자리)을 확인한다. `sha256`은 소문자 64자만(대문자는 "없음"), `version_code`·`size`는 양의 정수(불리언 아님), `published_at`은 UTC이고 확장 ISO 8601 형식으로 `Z` 또는 `+00:00`으로 끝난다(`-00:00`·기본 형식은 "없음"). `latest.json`은 64 KiB 이하 UTF-8(BOM 허용).
- **`file` 이름:** 영문·숫자·`.`·`_`·`-`만 쓰고 `.apk`로 끝난다. 이름 어디에도 `..`가 있으면 안 된다.
- **`MOA_APK_DIR`:** 서버 시작 때 한 번 읽는다. 상대 경로면 끄고 경고 한 줄. `latest.json`과 APK는 요청 때 읽는다.
- **서버 기록:** 어긋난 상태는 WARNING 한 줄(이유 종류만, 경로·이름·해시·크기 값 없음), 같은 상태는 되풀이하지 않는다. `latest.json`이 없을 때도 같다.
- **링크 고리:** 파일이나 `MOA_APK_DIR`가 링크·junction 고리여도 500 없이 "없음"이고 기록에 경로가 없다(원장 K1).
- **내려받기:** Range는 무시하고 전체를 보낸다. HEAD는 열지 않는다(405). 연 파일의 크기·수정 시각이 검증 때와 다르면 404.
- **화면:** 앱 판별은 `MaemaeMoaApp/` 토큰만 본다. 토큰이 없거나 앱 판 형식이 깨졌으면 띠·설정 줄 모두 보이지 않는다. 설치 안내는 받기를 누른 뒤 띠 안에 보인다. 조회 결과는 5분 동안 다시 쓴다(새 릴리스가 열린 화면에 최대 5분 늦게 보인다). 나중에는 그 판만 숨긴다.

## F19 달력 하나로 합치기

사용자 결정(2026-11-30): "거래와 사진 / 기록일 업로드일이 각각 선택할 수 있는 이유를 모르겠어. UX가 떨어지는데" → 총괄 정리안 두 가지에 "둘다 해줘". 이 절은 날짜별 화면 요구(100행), F12 달력(621·649행)의 거래/사진·기록일/업로드일 전환을 대신한다. 서버 API는 바꾸지 않는다.

### 달력 (일·월·년 모두)

- **거래/사진 전환과 기록일/업로드일 전환을 없앤다.** 달력의 사진은 기록일(`date_basis=record`) 기준만 쓴다.
- 일 보기 칸: 지금 거래 보기처럼 그날 실현손익 줄임값과 거래 수를 보인다. 거래 없이 사진만 있는 날은 칸 안에 작은 점을 보인다(접근성 이름에 "사진 N장"). 거래와 사진이 모두 있는 날은 거래 표시를 우선하고 사진 점을 함께 둘 수 있다(칸이 좁으면 점만). 기록 있는 칸의 초록 음영(거래 또는 사진)은 그대로다.
- 날을 고르면 그날의 **거래(위)와 그날 사진(아래, 기록일 기준)**을 함께 보인다. 없는 쪽은 짧은 빈 안내만 둔다.
- 월·년 보기: 초록은 거래(거래일) 또는 사진(기록일)이 있는 기간이다. 월 선택 시트도 기록일 기준 하나다.
- 예전 주소의 `view=photos`·`basis=upload` 쿼리는 무시하고 같은 날짜·단계로 연다(링크 호환). 저장된 예전 전환 상태도 무시한다.
- 일·월·년 확대·축소, 선택 날짜 기억, 오늘 표시, 조회 중·실패 구분 등 F12·F15 동작은 그대로다.

### 캡처 탭 '올린 순'

- 캡처 탭 '전체'에 정렬 전환 **기록 날짜순 | 올린 순**을 둔다(기본 기록 날짜순). 올린 순은 `GET /api/assets?date_basis=upload`의 정렬(uploaded_at 내림차순)을 그대로 쓰고, 월별 구분선은 올린 달(한국 시간) 기준이다. 검색·자세히 찾기 조건과 함께 쓸 수 있다.
- 고른 정렬은 이 기기에 기억한다(브라우저 저장소, 실패해도 동작). 주소에도 반영해 뒤로 가기·새로 고침에 유지한다.
- 날짜가 없거나 확인이 필요한 사진은 지금처럼 모음의 '정리할 것'에서 찾는다.

### 버전

- 목표 서버·웹 0.13.0(서버 코드 변경 없음, VERSION과 화면만). 서비스 워커는 그때의 다음 번호.

## F20 캡처 분류하기 (폰 스크린샷 정리)

사용자 결정(2026-11-30): "앱 Clutter 처럼 스크린샷 정리라고 하는 걸 추가해줘. screenshot 폴더의 전체 개수를 세고 50개 단위로 정리하게", "+ 버튼에서 캡처 올리기 밑에 캡처 분류하기". 분류 버튼은 **매매모아 유형으로 올리기와 폰 안 태그 둘 다**, 삭제는 **휴지통으로**, 미정리 개수는 **아직 분류하지 않은 것만**. 참고 화면의 느낌(큰 굵은 글씨, 둥근 카드, 한 장씩 넘기는 흐름, 마지막 확인)을 따르되 다른 앱의 이름·그림·상표는 쓰지 않고 매매모아 디자인(글꼴·색·로고, 밝게·어둡게)으로 만든다.

### 원칙

- 폰의 스크린샷 폴더(`DCIM/Screenshots`, `Pictures/Screenshots`)만 다룬다. 사진은 **폰 안에서만** 보여 준다. **'정리 적용하기'를 누르기 전에는 아무것도 서버로 보내지 않고 폰에서 지우지도 않는다.** 적용할 때도 '올리기'로 고른 사진만 서버로 간다. 폴더 분류는 폰 안에서만 하고 서버로 보내지 않는다.
- 기능은 안드로이드 앱(네이티브)에 있다. 서버 API는 바꾸지 않는다. 올리기는 기존 기기 토큰의 `POST /api/assets`(metadata `kind`)와 기존 올리기 대기열을 쓴다.

### 들어가는 곳

- 웹 `+` 메뉴의 `캡처 올리기` 바로 아래에 `캡처 분류하기`. 앱 판(`MaemaeMoaApp/<판>`)이 이 기능이 들어간 APK 판 이상일 때만 보이고, 누르면 앱 전용 이동(웹이 앱 전용 주소를 열고 앱이 가로채 네이티브 분류 화면을 연다. 서버에 새 경로를 만들지 않는다)을 한다. 그보다 낮은 앱에서는 같은 자리에 "새 앱이 필요합니다"와 F18 받기를 보이고, 일반 브라우저에서는 메뉴를 보이지 않는다.
- 앱 오른쪽 위 메뉴에도 `캡처 분류하기`를 둘 수 있다.

### 화면 (네이티브)

1. **첫 화면:** 제목 `캡처 분류하기`, 안내 문장, 카드 "미정리 스크린샷 **N**"(스크린샷 폴더 전체에서 이미 분류한 것과 매매모아에 이미 올린 것을 뺀 수), 정렬 `최신순 / 오래된순`, 단추 `50장 정리 시작 →`(50장보다 적으면 `N장 정리 시작`). 0장이면 "정리할 스크린샷이 없어요". 사진 권한이 '선택한 사진만'이면 일부만 보인다고 알리고 권한 화면으로 가는 단추. 보관함(폴더별 장수, 누르면 그 폴더의 사진 격자) 입구.
2. **한 장씩:** 위에 `중단`, `k / 50`, `결과`, 진행 막대, 안내 "선택은 '정리 적용' 전까지 언제든 바꿀 수 있어요." 가운데 큰 사진(누르면 확대). 사진 카드 오른쪽 아래에 둥근 아이콘 단추 둘 — **돋보기**(확대 보기)와 **네 모서리 사각형**(자르기·틀 조절) — 를 겹쳐 둔다(아래 절). 아래 단추: `삭제`, `나중에`, **올리기 유형** `거래 / 보유 현황 / 손익 / 기타`(서버 `kind` trade·holdings·profit·other), **폴더** 칩(폰의 `maemaemoa` 폴더 안 하위 폴더. 사용자가 `+`로 만들고 이름을 바꾸거나 지울 수 있음, 한 장에 폴더 하나). 삭제·나중에·올리기 유형 중 하나를 고르면 다음 장으로 넘어간다(폴더만 고르면 넘어가지 않는다). 이전 장으로 돌아가 바꿀 수 있다. 삭제와 올리기는 함께 고를 수 없다.
3. **결과:** "N장 분류 완료", "적용하기 전 마지막으로 확인해 주세요." 올리기(유형별)·폴더(폴더별)·삭제·나중에 묶음별 장수와 작은 사진, 누르면 그 장으로 돌아가 바꿀 수 있다. 고른 것이 없으면 "선택한 항목이 없어요."와 비활성 `정리 적용하기`.
4. **적용:** `정리 적용하기 →` → 올리기로 고른 사진을 고른 유형으로 대기열에 넣고(Wi-Fi 설정과 무관하게 지금 올리기 시도, 실패는 대기열이 다시 시도), 삭제로 고른 사진은 Android 휴지통 이동 요청(`MediaStore.createTrashRequest`, 시스템 확인 창 1번)으로 보낸다. 사용자가 확인 창에서 취소하면 그 사진들은 지우지 않고 미정리로 남긴다. 결과 요약(올림 N·휴지통 N·나중에 N)을 보인다. 휴지통 이동은 Android 11 이상에서만 하고, 그 아래에서는 삭제 단추를 숨긴다.

### 상태 (폰 안)

- 분류 상태(올림·휴지통·폴더·나중에)와 폴더 목록은 앱 안 저장소에 MediaStore id와 파일 크기·수정 시각으로 기억한다. 서버에는 보내지 않는다.
- '나중에'는 미정리로 남고 다음 묶음에서 다시 나온다(같은 묶음 정렬 기준의 뒤쪽). 폴더로 분류한 사진도 미정리에서 빠진다.
- 이미 매매모아에 올린 사진(자동 올리기·수동·이 기능)은 기존 올린 기록으로 판별해 미정리에서 뺀다.
- 묶음 중간에 `중단`하면 그 묶음의 선택은 이 기기에 남아 다시 들어오면 이어서 할 수 있고, 적용 전에는 아무것도 바뀌지 않는다.

### 폰 안 `maemaemoa` 폴더 (사용자 결정 2026-11-30: "maemaemoa 폴더라는 걸 휴대폰 내부에 만들어서 분류하게", 참고 화면의 '캡처 후 바로 정리하기'·'정리한 원본은 어디에 있나요?')

- 앱이 폰의 `Documents/maemaemoa/` 아래에 사용자가 만든 폴더 이름으로 하위 폴더를 만든다(MediaStore `RELATIVE_PATH`). `Documents/maemaemoa/`에는 `.nomedia`를 두어 갤러리에 보이지 않게 한다. 폴더 이름은 파일 이름에 쓸 수 없는 글자·`..`·앞뒤 공백을 거르고 40자 이하.
- **정리 방식**(앱 설정, 기본 `매매모아로 이동`):
  - `원본 유지`: 폴더에 사본을 저장하고 원본은 갤러리 원래 자리에 둔다.
  - `매매모아로 이동`: 원본을 `Documents/maemaemoa/<폴더>/`로 옮겨 갤러리에는 보이지 않게 한다. 스크린샷 앱이 만든 파일이므로 Android 쓰기 허가 확인 창(`MediaStore.createWriteRequest`)을 한 번 띄운 뒤 옮긴다. 취소하면 옮기지 않고 미정리로 남긴다. 옮기지 못하는 기기에서는 사본 저장 후 원본을 휴지통 요청으로 보내는 방식으로 대신하고, 그것도 취소되면 사본만 남긴다.
- **보관함**: 폴더 목록(장수) → 사진 격자 → 사진 보기. 사진 보기에서 `갤러리에 사본 저장`(갤러리에 보이는 `Pictures/maemaemoa/`에 사본), `다른 폴더로`, `매매모아에 올리기`(유형 고르기), `휴지통으로`.
- **캡처 후 바로 정리하기(공유)**: 앱을 Android 공유 대상(사진 한 장·여러 장)으로 등록한다. 공유 목록에서 매매모아를 고르면 정리 시트가 열려 폴더 고르기·매매모아에 올리기 유형을 고른다(둘 다 가능). 사용자가 직접 보낸 것이므로 결과 확인 화면 없이 바로 적용하고, 원본이 스크린샷 폴더의 사진이면 정리 방식 설정을 따른다. 공유받은 사진도 올리기로 고른 것만 서버로 간다.
- **안내**: 앱 설정 화면에 접는 카드 두 개를 둔다. "캡처 후 바로 정리하기"(1. 캡처 뒤 공유 단추 2. 공유 목록에서 매매모아 3. 저장할 폴더 고르기)와 "정리한 원본은 어디에 있나요?"(원본 유지/매매모아로 이동의 차이, 이동한 원본의 위치 `Documents/maemaemoa`, 보관함의 '갤러리에 사본 저장').
- 앱을 지워도 `Documents/maemaemoa`의 파일은 폰에 남는다(안내 문서에 적는다).
- 시험에 더한다: 폴더 만들기·이름 거르기, 원본 유지(사본)·이동(쓰기 허가 취소 포함)·대체 경로, `.nomedia`, 공유 받기(한 장·여러 장, 스크린샷 폴더 밖 사진), 보관함 사본 저장.

### 한 장씩 보기의 확대·자르기·틀 조절 (사용자 결정 2026-11-30: "한장 씩 보기에서는 확대도 하고 레이아웃을 자르고 틀을 수정하는 화면 기능", "한장씩 보기의 돋보기랑 사각형 버튼이 그 기능에 해당돼")

- **확대(돋보기 단추):** 돋보기를 누르면 사진을 화면 가득 확대 보기로 연다(닫기 단추). 그 안과 한 장씩 보기 모두에서 두 손가락으로 벌려 확대·이동, 두 번 눌러 확대/원래 크기. 확대 중에는 장 넘김 몸짓이 사진 이동과 섞이지 않는다.
- **편집 화면(네 모서리 사각형 단추):** 사각형 단추 → 자르기 화면. 사진 위에 자르기 틀을 두고 네 모서리·네 변을 끌어 틀을 고친다(틀 안을 끌면 틀 이동). 비율 칩 `자유 / 원래 비율 / 1:1 / 4:3 / 16:9`, `90° 회전`, `처음으로`(편집 없앰), `취소`, `완료`. 틀은 사진 밖으로 나가지 않고 최소 크기가 있다. 밝게·어둡게, 360px 폭에서 단추가 겹치지 않는다.
- **적용 전에는 파일을 바꾸지 않는다.** 편집은 그 장의 선택에 자르기 영역·회전 값으로만 붙어 있고, 한 장씩 보기·결과 화면은 편집본 미리보기를 보인다(결과 화면에 `편집함` 표시). 다시 열어 바꾸거나 없앨 수 있다.
- **정리 적용 때:** 편집한 장은 편집본을 새 이미지 파일로 만든다(원본 형식 유지: PNG는 PNG, JPEG는 품질 95 이상).
  - 매매모아에 올리기: 편집본만 서버로 보낸다(원본은 보내지 않는다).
  - 폴더 분류: 편집본을 폴더에 저장한다. 원본은 정리 방식에 따라 `원본 유지`면 갤러리 그대로, `매매모아로 이동`이면 원본을 옮기지 않고 휴지통 요청으로 보낸다(30일 복구, 확인 창은 적용 때 한 번에 묶는다).
  - 삭제·나중에를 고른 장의 편집은 버린다.
- 편집하지 않은 장은 지금 규칙 그대로다. 이 편집은 폰 안에서만 하고 원본 바이트는 적용 전까지 그대로다.
- 시험에 더한다: 자르기 영역·회전 계산(비율 고정, 경계, 최소 크기), 편집본 생성 크기·형식, 올리기는 편집본만, 폴더+이동에서 원본 휴지통 요청, 편집 없앰, 삭제·나중에서 편집 버림.

### 구현 확정 (총괄, 2026-11-30 백엔드 803564d 보고 뒤)

- **앱 전용 이동 주소:** 웹은 `maemaemoa://classify`를 연다. 본 화면 WebView만 이 주소를 가로채 분류 화면을 열고, 매니페스트에는 이 주소를 받는 설정을 두지 않는다(다른 앱·브라우저는 열 수 없다).
- **Android 판별:** 9 이하는 폴더 기능(폴더 칩·보관함·공유의 폴더 저장)을 숨기고 올리기·나중에만. 10은 폴더를 원본 유지(사본)로만. 11 이상에서 휴지통과 이동. 새 권한은 더하지 않는다.
- **이동:** 쓰기 허가 뒤 앱 소유 사본을 만들고 SHA-256이 같으면 원본을 지운다(경로 변경 대신). 지우지 못해 휴지통 요청으로 넘겼는데 취소되면 사본은 폴더에, 원본은 갤러리에 남고 분류한 것으로 친다. 편집한 장의 원본 휴지통 요청을 취소한 경우도 같다.
- **폴더:** 지우기는 빈 폴더만. 이름 바꾸기는 그 폴더 파일도 새 이름 폴더로 옮긴다. 보관함 목록은 앱이 남긴 색인으로 만든다.
- **올리기:** 분류·공유·보관함에서 고른 올리기는 자동 올리기 설정(켜기·앱 선택·시각)과 무관하게 보낸다. 분류 직후 한 번은 Wi-Fi 설정과 무관하게 보낸다(자동 올리기 항목의 Wi-Fi 전용은 그대로). 서버에 연결하지 않았으면 올리기 유형 칩을 숨기고 안내만 보인다.
- **공유:** content:// 이미지만, 한 번에 50장까지. 갤러리 밖 사진은 사본으로 다룬다. 폴더 없이 올리기만 고르면 앱 전용 임시 사본으로 보내고, 대기열에서 빠진 뒤 1시간 지나 지운다.
- **비율 칩:** 4:3·16:9는 가로:세로 그대로(세로형 칩 없음).
- **알려진 한계:** 시스템 확인 창이 떠 있는 동안 앱 프로세스가 죽으면 이미 만든 사본이 상태에 기록되지 않을 수 있다(화면 회전으로는 다시 만들지 않는다). 안내 문서에 적는다.
- **웹 `+` 메뉴:** `MaemaeMoaApp/` 판이 0.14.0 이상이면 `캡처 분류하기`(→ `maemaemoa://classify`), 0.11.0 이상 0.14.0 미만이면 같은 자리에 "새 앱(0.14.0 이상)이 필요합니다"와 F18 받기(서버 최신 APK 판이 **0.14.0 이상**일 때만 받기 단추. 그보다 낮으면 안내만 — 받아도 분류하기를 쓸 수 없기 때문). F18 띠의 '나중에'와 무관하게 이 받기는 남는다. 앱 판 형식이 깨진 토큰은 메뉴 항목 없음, 토큰 없는 예전 앱·일반 브라우저는 메뉴 항목 없음.

### 시험·버전

- 안드로이드 단위 시험(Robolectric): 셈(폴더·이미 올림·이미 분류 제외), 50장 묶음과 정렬, 선택 바꾸기, 적용(가짜 MediaStore·가짜 올리기: 고른 것만 올리고 폴더 정보는 안 보냄, 휴지통 요청 취소 시 남김), 권한 '선택한 사진만'. 실제 폰 사진은 쓰지 않는다.
- 웹: `+` 메뉴 항목의 앱 판 조건(새 앱/예전 앱/브라우저).
- APK 0.14.0(versionCode 5), 서버·웹 0.14.0. F18로 0.11.0 앱에 새 APK 알림이 간다. 릴리스 때 `dist\latest.json`과 README 링크를 함께 갱신한다.

## F22 거래 내역 정렬 전환

사용자 결정(2026-12-01): "거래 내역에서 오름차순 내림차순 토글 버튼이 있으면 좋겠어", 앱 제보 5 "거래순서를 날짜순으로 볼수 있게 해주세요".

- `GET /api/trades`에 `order=desc|asc`를 더한다(기본 `desc`, 지금 정렬 그대로: 날짜 내림차순, 같은 날은 만든 시각 내림차순). `asc`는 날짜 오름차순, 같은 날은 만든 시각 오름차순. 모르는 값은 422. `limit`·`offset`·`total`·다른 조건은 그대로이고, 이어 불러오기도 같은 순서를 따른다. 대시보드 `recent`는 바꾸지 않는다(늘 최신순).
- 화면: 거래 내역 목록 위에 전환 단추 `최신순 ↓ / 오래된순 ↑`(한 단추로 번갈아, 접근성 이름에 지금 순서). 날짜 묶음 머리글도 같은 순서. 고른 순서는 주소(`order=asc`)와 이 기기에 기억한다(브라우저 저장소, 실패해도 동작). 기간·매수/매도·확인 상태 등 기존 거른 조건과 함께 쓴다.

## F23 종목 탭 개별주·ETF 나누기

사용자 결정(2026-12-01): 앱 제보 4 "종목란을 개별주와 ETF 나눠서 만들어 주세요", 제보 6 "표로 보기도 개별주와 ETF 분리해 주세요".

- **구분 정하기(서버, 네트워크 없음):** 종목 이름을 기존 종목명 사전 `app/data/krx_names.tsv`(구분 열 `stock|etf`)에 기존 이름 대조 규칙(정규화·별칭)으로 맞춰 `etf` 또는 `stock`. 사전에 없으면 사전 ETF 이름들의 첫 낱말(운용사 상표, 예: KODEX·TIGER 같은 것)로 시작하거나 이름에 `ETF`·`ETN`이 있으면 `etf`, 그 밖은 `stock`. 사전은 바꾸지 않는다.
- **API:** `GET /api/instruments`와 종목 지도 API(`/api/instruments/map`)의 각 종목에 `category: "stock"|"etf"`를 더하고, 쿼리 `category=stock|etf`로 거를 수 있게 한다(없으면 전체, 모르는 값 422). 합계·기간·범위 규칙은 거른 종목에 그대로 적용한다.
- **화면:** 종목 탭 위에 `전체 / 개별주 / ETF` 전환. 지도와 목록(표) 보기 모두 같은 전환을 따른다. 개별주·ETF로 거르면 지도 칸 크기·색도 거른 종목들끼리 다시 계산한다. 전체 보기의 목록(표)은 `개별주`·`ETF` 두 묶음으로 나눠 보인다(묶음마다 머리글과 종목 수). 고른 전환은 주소(`category`)와 이 기기에 기억한다(F19 지도 설정 기억과 같은 방식, 로그아웃해도 유지).
- ETN은 `ETF` 쪽에 넣고 화면 이름은 `ETF`로 둔다(사용자가 다르게 원하면 바꾼다).

### 버전

- F22·F23 함께 서버·웹 0.15.0(APK 변경 없음). 끝나면 앱 제보 4·5·6을 닫는다.

## F24 배당금 기록

사용자 결정(2026-12-03): 앱 제보 7 "배당금 추가 — 종목, 수량, 금액 추가해 주세요", "올라와 있는 모든 이슈를 해결하고 배포해". 배당금은 거래(매수·매도)가 아니므로 거래와 따로 저장하고, 실현손익·매수·매도 합계에 섞지 않는다. 저장하는 값은 사용자가 적은 값뿐이다(계산해서 채우지 않는다).

### Dividend

```json
{"id": "uuid", "date": "2026-04-20", "instrument": "기아", "quantity": 10, "amount": 0, "note": "",
 "created_at": "2026-12-03T12:00:00Z", "updated_at": "2026-12-03T12:00:00Z"}
```

- `date`: 받은 날(실제 달력 날짜), 필수. `instrument`: 종목 이름, 필수(빈 값 422). 이름 정규화와 같은 종목 판정은 거래와 같은 규칙·같은 목록이다.
- `quantity`: 배당을 받은 주 수, 1 이상 정수 또는 `null`(선택). `amount`: 받은 배당금(원), 0 이상 정수, 필수. 숫자 상한은 거래와 같다(절댓값 10^13 미만). `note` 최대 1000자.
- 주당 배당금·수익률은 저장하지도 응답에 넣지도 않는다.

### 엔드포인트 (세션 인증, 기기 토큰에는 열지 않는다)

- `GET /api/dividends` → `{items: Dividend[], total, total_amount}`. 쿼리: `from`, `to`(양 끝 포함), `instrument`(거래와 같은 일치 규칙, 빈 값 무시), `order=desc|asc`(기본 `desc`: 날짜 내림차순, 같은 날은 만든 시각 내림차순. `asc`는 둘 다 오름차순. 모르는 값 422), `limit`(기본 100, 1~500), `offset`. `total`은 조건에 맞는 전체 건수, `total_amount`는 조건에 맞는 전체(페이지가 아니라)의 `amount` 합이고 한 건도 없으면 `null`.
- `POST /api/dividends` JSON → Dividend(200, 거래와 같다). `PATCH /api/dividends/{id}` → Dividend(생략한 필드 유지, `date`·`instrument`·`amount`를 `null`로 바꾸면 422, 알 수 없는 필드·`id`는 422). `DELETE /api/dividends/{id}` → `{ok:true}`. 없는 id는 404 "배당금 기록을 찾을 수 없습니다." 검증 오류(422) 본문은 거래와 같이 `detail`과 `field`.
- `GET /api/dashboard`의 `totals`에 `dividends`(범위 안 배당금 건수)와 `dividend_amount`(범위 안 `amount` 합, 없으면 `null`)를 더한다. `scope`와 무관하다(배당금에는 확인 상태가 없다). 다른 합계는 그대로다.
- 백업 zip은 DB 사본이므로 배당금도 들어간다. 거래 CSV 내보내기·가져오기는 바꾸지 않는다(배당금은 들어가지 않는다).

### 화면

- `+ 기록` 메뉴에 `배당금 입력`. 시트: 받은 날(기본 오늘), 종목(거래 입력과 같은 기존 종목 고르기), 수량(주, 선택), 받은 금액(원, 필수), 메모. 저장하면 토스트 "배당금을 기록했습니다".
- 배당금 목록 `#/dividends`: 위에 합계(`total_amount`, 건수)와 기간 전환(전체 / 올해 / 지난해), F22와 같은 `최신순 ↓ / 오래된순 ↑` 단추. 줄: 날짜·종목·수량·금액. 줄을 누르면 고치기·지우기 시트. 비었으면 "받은 배당금을 기록해 보세요"와 `배당금 입력`.
- 들어가는 곳: 대시보드 요약에 `dividend_amount`가 있을 때 `배당금` 칸(누르면 `#/dividends`, 실현손익과 따로), 거래 내역 화면 머리의 `배당금` 링크, 종목 상세에 그 종목의 배당금 묶음(있을 때만, 합계와 줄).
- 금액은 손익이 아니므로 빨강·파랑을 쓰지 않는다.

## F25 종목 목록 거래 날짜순 전환

사용자 결정(2026-12-03): 앱 제보 8 "날짜를 최근거래순, 처음 거래순 두 종류로 확인할 수 있게 해 주세요". 거래 내역의 날짜 순서는 F22로 이미 바꿀 수 있으므로, 같은 전환을 종목 쪽에도 준다.

- 대시보드 `by_instrument`의 각 줄에 `first_date`(범위 안 그 종목의 가장 이른 거래 날짜)를 더한다. 정렬과 다른 값은 그대로다.
- 종목 탭 목록 보기 위에 `최근 거래순 / 처음 거래순` 전환(한 단추로 번갈아, 접근성 이름에 지금 순서). 최근 거래순은 지금 정렬 그대로(가장 늦은 날짜 내림차순). 처음 거래순은 처음 거래한 날(`first_date`) 오름차순이고, 거래 없이 사진만 있는 종목은 뒤에 사진 날짜 오름차순, 날짜가 없으면 맨 뒤, 같으면 이름. 머리 문구 `최근순`도 지금 순서를 따른다. 개별주·ETF 묶음(F23) 안에서도 같은 순서다. 고른 순서는 주소(`sort=first`, 최근 거래순은 주소에 싣지 않는다)와 이 기기에 기억한다. 지도 보기는 바꾸지 않는다.
- 종목 상세의 거래 목록에도 F22와 같은 `최신순 ↓ / 오래된순 ↑` 단추(`GET /api/trades?instrument=&order=`). 거래 내역과 같은 기억 값을 쓴다.

## F26 처음 쓰는 사람을 위한 안내

사용자 결정(2026-12-03): "제3자가 앱을 깔고 어떻게 해야 하는지 알 수 있게 짜줘". 앱을 처음 받은 사람이 운영자 도움 없이도 설치 → 연결 → 올리기 → 보기까지 갈 수 있어야 한다. 화면 문구에 실제 금액·계정·주소를 넣지 않는다(예시 주소는 `example`).

- **사용 설명서 `docs/guide.md`**(총괄): 받을 것(서버 주소와 계정은 운영자에게), APK 설치(출처를 알 수 없는 앱 허용), 연결, 올릴 증권 앱 고르기·자동 올리기, 캡처 분류하기, 자동 인식 확인, 직접 입력(거래·배당금), 보기(대시보드·달력·종목·거래 내역 정렬), 백업, 문제 알리기, 자주 묻는 것. README 맨 위에서 링크한다.
- **웹 `#/help` 사용 안내:** 로그인 없이도 열리는 정적 화면(API를 부르지 않는다). 위 설명서와 같은 차례를 짧게, 단계마다 그 화면으로 가는 링크(로그인 전에는 링크 대신 글만). 들어가는 곳: 로그인 화면 아래 `처음 쓰시나요? 사용 안내`, 설정 맨 위 `사용 안내`.
- **첫 화면 시작 안내:** 대시보드 위에 `처음 오셨나요?` 카드(1 캡처 올리기 또는 갤럭시 앱 연결, 2 자동 인식 결과 확인, 3 대시보드·달력에서 보기)와 `사용 안내`·`닫기`. 닫으면 이 기기에 기억해 다시 보이지 않는다(저장소 실패 시 이번 화면에서만 닫힘). 거래·사진이 하나도 없을 때의 기존 빈 화면 안내는 그대로 둔다.
- **갤럭시 앱 연결 화면:** NAS 전제 문구를 일반 문구로 바꾸고, 연결 칸 위에 3단계 안내(① 운영자에게 서버 주소와 아이디·비밀번호를 받습니다 ② 아래에 적고 `연결` ③ 연결 뒤 올릴 증권 앱과 자동 올리기를 고릅니다)와 "자세한 사용 안내는 연결 뒤 앱의 설정 › 사용 안내에서 볼 수 있습니다". 연결 동작은 바꾸지 않는다.

### 버전

- F24·F25·F26 함께 서버·웹 0.16.0, APK 0.16.0(versionCode 7, 연결 화면 문구). 끝나면 앱 제보 7·8을 닫는다.
## F27 달력 '누적' 보기

사용자 결정(2026-12-04): 앱 제보 9 "거래내역에 연도별 다음에 누적 추가해 주세요". 달력의 `일 / 월 / 년` 다음에 처음부터 지금까지를 한 번에 보는 `누적`을 더한다(총괄 해석: '연도별' = 달력의 `년` 단계).

- **API:** `GET /api/calendar/overview?unit=year`의 각 `items`에 `cumulative_realized_pnl`을 더한다: 가장 이른 해부터 **그해까지(그해 포함)** 모든 해의 `realized_pnl` 합. 더할 값이 하나도 없으면 `null`. `unit=month` 응답과 다른 필드·정렬·`totals`는 바꾸지 않는다(year의 `totals`는 이미 전체 기간이다).
- **화면:** 전환이 `일 / 월 / 년 / 누적`이 된다. 누적은 격자 없이 아래를 보인다(값은 서버 응답 그대로, 통화를 화면에서 더하지 않는다).
  - `전체 기간 종합`: `unit=year`의 `totals`(거래 수, 매수·매도 금액, 실현손익, 기록한 사진 수, 빠진 금액·손익 알림은 기존 규칙). 배당금은 대시보드 `totals.dividend_amount`가 있을 때 따로 한 줄(실현손익에 더하지 않는다).
  - `연도별 누적` 표: 연도 오름차순으로 연도, 거래 수, 그해 실현손익, 누적 실현손익(`cumulative_realized_pnl`). 값이 없으면 `—`. 연도를 누르면 그해의 `월` 보기. 표로 읽을 수 있게 하고(머리글·접근성), 손익 색·부호는 기존 규칙.
  - 기록이 없으면 "아직 기록이 없습니다"와 캡처 올리기·거래 직접 입력.
- 주소는 `unit=all`(다른 단계와 같은 방식). 누적으로 가고 오는 전환에는 확대·축소 모션이 없어도 된다(바로 바꿈). 다른 단계의 동작·기억은 그대로다. 저장·삭제 뒤 갱신도 다른 단계와 같다.

### 버전

- 서버·웹 0.16.1(APK 변경 없음). 끝나면 앱 제보 9를 닫는다.
## F28 자동 인식 정확도 개선 (여러 번 읽기)

사용자 결정(2026-12-04): "캡처 인식이 매번 결과가 다르고, 인식이 안 돼 직접 입력한 비율이 많다. 올라간 데이터 전체를 보고 인식을 최적화하라." 총괄 확인(데모 데이터, 값은 기록하지 않음): 거래 125건 중 직접 입력 68건, 자동 57건 중 28건을 사용자가 고쳤다. 같은 사진·같은 설정이면 Tesseract 결과는 매번 같다. 달라지는 것은 화면 모양(스크롤 위치·잘린 행·테마)과, 숫자 검산을 통과하지 못해 버려지는 행(`skipped_rows`)이다. 한 캡처는 거래처럼 보이는 행 9개를 하나도 만들지 못했다.

### 측정(총괄 도구, Git에 결과를 넣지 않는다)

- `tools/ocr_eval.py --data <데이터 폴더> [--folder <캡처 폴더>] [--json <결과 파일>]`: 데이터 폴더의 원본(`originals/`)과 선택한 캡처 폴더(읽기만)를 지금 코드로 다시 인식해 **개수만** 낸다. DB와 원본을 쓰지 않는다(SQLite는 `mode=ro`).
  - 사진별: 화면 유형, 만든 거래 행 수, `skipped_rows`, 읽은 횟수(아래 `passes`), 걸린 시간.
  - 합계: 거래 행 수, 건너뛴 행 수, **일치율**(만든 행 중 DB의 최종 거래 — 직접 입력·수정 포함 — 와 날짜·매수/매도·수량·단가·금액이 모두 같은 행의 비율), **틀린 행 수**(같은 날짜·매수/매도의 최종 거래가 있는데 값이 다른 행).
  - 종목명·금액·수량·본문을 출력하지 않는다. 디버깅용 `--shape`는 숫자를 `9`로, 한글 낱말을 `가`로 바꾼 행 모양만 보인다.
- 완료 조건: 이 도구로 잰 **건너뛴 행 수가 줄고, 틀린 행 수는 늘지 않는다**(0 유지가 목표). 바꾸기 전·후 수치를 보고에 적는다.

### 동작 변경

1. 첫 번째 읽기는 지금과 같다(회색조, 긴 변 2600px, 어두운 화면 반전, `--oem 1 --psm 6`).
2. 화면 유형이 `trade`이고 `skipped_rows > 0`이면(또는 거래처럼 보이는 행이 있는데 만든 행이 0이면) **추가 읽기**를 정해진 순서로 한다. 예: 2배 확대, 이진화(대비), `psm 4`. 구체적인 변형과 순서는 측정 결과로 고르고 `app/ocr.py`에 상수로 둔다. 읽기 횟수 상한은 `MOA_OCR_PASSES`(기본 4, 1이면 지금과 같다). 각 읽기에 기존 한 장 제한 시간이 적용된다.
3. 합치기: 행마다 **검산(`|단가×수량 − 금액| < 수량`)을 통과한 읽기만** 쓴다. 같은 행을 두 읽기가 다른 값으로 통과시키면 그 행은 만들지 않는다(건너뛴 행으로 센다). 추측으로 보정하지 않는다는 원칙은 그대로다. 숫자 칸 안의 흔한 오인식(`O`→`0`, `l`·`I`→`1`, 쉼표 자리에 찍힌 `.`)을 바로잡는 것은 그 결과가 검산을 통과할 때만 쓴다.
4. 검색용 본문(`text`)·날짜·종목·유형·매수/매도는 첫 번째 읽기 기준이다(바뀌면 화면이 흔들린다). 추가 읽기는 거래 행에만 쓴다.
5. `analysis.suggested.passes`(정수, 실제로 읽은 횟수, 1 이상)를 더한다. `engine` 문구와 다른 필드는 바꾸지 않는다.
6. 같은 사진·같은 설정·같은 DB 상태면 결과가 같아야 한다(변형 순서 고정, 무작위 없음).
7. 거래 행 파서(`app/trade_rows.py`)가 실제 화면 모양에서 놓치는 행이 있으면 함께 고친다. 단, 기존 계약 시험이 그대로 통과해야 하고, 고친 규칙마다 지어낸 숫자로 만든 시험을 더한다(실제 캡처·본문을 시험에 넣지 않는다).

### NAS

- `deploy/`의 기본 `MOA_OCR_PASSES`는 2로 둔다(느린 CPU). 반영은 NAS 작업 때 한다.

### 버전

- 서버 0.17.0(웹·APK 변경 없음). 데모 반영 뒤 `POST /api/analysis/run`(`target: all`)으로 다시 인식할지는 사용자에게 묻는다(사용자가 고친 값은 기존 규칙대로 유지된다).
## F29 캡처 정보 수정 버튼 (앱 제보 10)

사용자 결정(2026-12-04): 앱 제보 10 "캡처에서 내려서 정보를 수정하는 게 아니라 종목 수정 옆에 별도의 버튼을 만들어서 누르면 정보를 수정할 수 있게. 필요한 정보가 한눈에 보여야 한다."

- **버튼:** 캡처 상세의 사진 아래 `종목 수정`(또는 `종목 입력`) 버튼 옆에 `정보 수정` 버튼을 둔다(같은 줄, 같은 크기, 아이콘 `edit`). 원본 크게 보기 창의 종목 버튼 줄에도 같은 버튼을 둔다. 확인 화면(`view-review`)의 사진 아래 종목 버튼 옆에도 둔다.
- **시트:** 누르면 페이지를 내려가지 않고 아래에서 올라오는 시트(기존 `openModal`·종목 시트와 같은 방식)가 열린다.
  - 맨 위에 사진 작은 미리보기(누르면 원본 크게 보기는 하지 않아도 된다)와 현재 값 요약 한 줄: 기록 날짜 · 종목 · 유형 · 매수/매도(없으면 `—`).
  - 그 아래 기존 정보 수정 폼(`metaForm`)의 모든 필드: 제목, 기록 날짜, 종목, 태그, 자료 유형·매수/매도(한 줄), 상태, 메모, 검색용 본문. 자동 표시('자동')와 저장 규칙(바뀐 필드만 PATCH)은 그대로다. 검색용 본문은 기본 접힘(`details`)으로 두어 한 화면(384×724)에 나머지 필드와 저장 버튼이 스크롤 거의 없이 보이게 한다.
  - 저장하면 시트를 닫고 상세 화면(제목·자동 인식 판·칩·모음)을 새 값으로 갱신하고 `저장했습니다` 토스트. 저장하지 않은 변경이 있을 때 닫으면 기존 종목 시트와 같은 확인을 묻는다. 닫으면 포커스는 `정보 수정` 버튼으로 돌아간다.
- **아래쪽 접힌 `정보 고치기`는 없앤다.** 자동 인식 판의 `고치기` 버튼도 같은 시트를 연다. 종목 시트와 정보 시트를 동시에 열지 않는다(기존 "입력 중인 종목" 안내 대신 하나만 열림).
- 서버·API 변경 없음. 버전은 F28과 함께 0.17.0, 서비스 워커 캐시 이름을 올린다. 끝나면 앱 제보 10을 닫는다.
## F30 입력은 기록하기(+) 한 곳으로 (사용자 요청)

사용자 결정(2026-12-04): "거래 입력, 배당금 입력 같이 입력이 한군데에 모아져 있어야지. 입력 버튼이 여기저기 있어 UX가 별로". 새로 기록하는 입구는 아래 탭(넓은 화면은 옆 메뉴)의 `기록하기(+)` 하나로 모은다. 서버·API는 바꾸지 않는다(웹만).

- **기록하기(+) 메뉴**(`무엇을 기록할까요?`): 지금처럼 `캡처 올리기`(크게), (앱) `캡처 분류하기`, `거래 직접 입력`, `배당금 입력`. 열린 화면에 맞춰 기본값을 채운다: 달력에서 고른 날짜(거래·배당금 모두, 지금과 같음), 종목 상세(`#/instruments/{이름}`)에서 열면 거래·배당금 모두 그 종목. 저장하면 보고 있던 화면을 다시 불러온다(달력의 이날 목록·종목 상세·거래 내역·배당금 목록·홈 모두 새 기록이 보이게).
- **없애는 단추**(새 기록을 만드는 독립 입구): 홈 요약의 `거래 입력`, 달력 이날의 거래의 `거래 입력`, 종목 상세 거래 묶음의 `거래 입력`, 거래 내역 머리의 `거래 입력`, 배당금 목록 머리의 `배당금 입력`, 달력 이날의 캡처의 `캡처 추가`. 그 자리의 다른 단추(거래 내역, 순서, 배당금 목록 링크 등)는 그대로.
- **빈 화면 안내:** 기록이 없을 때의 큰 단추(`캡처 올리기`, 배당금 목록의 `배당금 입력` 등)는 하나의 `기록하기` 단추로 바꾸고 누르면 같은 기록하기 메뉴가 열린다(위 기본값 규칙 그대로). 안내 문구는 "아래 + 기록하기에서 캡처를 올리거나 직접 입력하세요"처럼 입구를 알려 준다(넓은 화면은 "왼쪽 기록하기").
- **그대로 두는 것:** 캡처 상세·자동 인식 확인 화면의 `거래 추가`/`거래 직접 입력`(그 캡처에 붙는 거래를 고치는 일이라 캡처 안에 둔다), 기존 거래·배당금 줄을 눌러 고치기·지우기, `캡처 올리기` 화면(#/upload) 자체, 사용 안내(#/help)의 링크.
- 사용 안내(`#/help`)와 `docs/guide.md`의 직접 입력 설명을 "기록하기(+) > 거래 직접 입력 / 배당금 입력"으로 맞춘다.
- 서비스 워커 판을 올린다. 서버 0.18.0(웹만 바뀜), APK 그대로.

## F31 입력 위치 변경 안내 (한 번만)

사용자 결정(2026-12-05): "이제 입력은 여기서만 하라는 공지 같은 걸 띄워줘". F30으로 입력 입구가 `기록하기(+)` 하나가 된 것을 알린다. 웹만, 서버·API는 바꾸지 않는다.

- 로그인한 뒤 본 화면(홈·달력·캡처·종목·거래 내역 등 탭 화면)을 처음 열 때 한 번 시트(대화 상자)로 보인다. 로그인 화면·사용 안내(`#/help`)·캡처 올리기 화면·다른 시트가 열려 있을 때는 띄우지 않고 다음 본 화면에서 띄운다.
- 내용: 제목 "입력은 이제 + 한 곳에서". 본문 "거래·배당금·캡처 입력 단추를 아래 가운데 + 기록하기 하나로 모았습니다."(넓은 화면은 "왼쪽 기록하기") 그리고 세 줄 안내 `+ > 거래 직접 입력`, `+ > 배당금 입력`, `+ > 캡처 올리기`, 끝으로 "달력에서 날짜를, 종목 화면에서 종목을 고른 채로 누르면 그 값이 미리 채워집니다." 단추는 `확인`(닫기) 하나와 `지금 기록하기`(닫고 기록하기 메뉴를 연다).
- 닫는 방법(확인·지금 기록하기·뒤로·바깥 누름) 모두 이 기기의 브라우저 저장소에 본 것으로 기억해 다시 보이지 않는다. 저장에 실패하면 이번 화면 동안만 다시 띄우지 않는다. 로그아웃해도 기억은 남는다.
- 시트가 열려 있는 동안 아래 탭의 `+`가 눈에 띄게(테두리 강조 등, 움직임 줄이기 설정이면 움직이지 않게) 보인다.
- 처음 쓰는 사람의 `처음 오셨나요?` 카드(F26)와 함께 나와도 된다. 사용 안내(`#/help`)의 직접 입력 설명은 F30에서 맞춘 그대로.
- 서비스 워커 판을 올린다. 서버·웹 0.18.1, APK 그대로.
## F32 홈 기간: 전체 / 이번 달 / 월별 / 연도별 (앱 제보 11)

사용자 결정(2026-12-05, 앱 제보 11 "수익 분류: 전체 / 이번 달 / 월별 / 연도별, 3개월은 필요없음"). 홈(요약·통계·보유 공용)의 기간 칩만 바꾼다. 서버는 그대로(기존 `from`·`to`를 쓴다). 거래 내역·종목 지도의 기간 전환은 바꾸지 않는다.

- 칩: `전체`(기본) / `이번 달` / `월별` / `연도별`. `최근 3개월`은 없앤다.
- `월별`: 칩 아래에 `‹ 2026년 11월 ›` 이동 줄(이전·다음 달 단추, 접근성 이름 "이전 달"·"다음 달"). 처음 고르면 이번 달. 미래 달로는 가지 않는다(다음 단추 비활성). 범위는 그 달 1일~말일.
- `연도별`: 같은 모양의 `‹ 2026년 ›`(이전·다음 해). 처음 고르면 올해, 미래 해로는 가지 않는다. 범위는 그 해 1월 1일~12월 31일.
- 주소: `period=month`(이번 달, 그대로), `period=m&month=YYYY-MM`, `period=y&year=YYYY`. 형식이 틀리거나 미래면 이번 달·올해로 고친다. 옛 주소 `period=year`는 `period=y`(올해)로, `period=3m`은 `전체`로 연다.
- 기간 글(`2026-11-01 ~ 2026-11-30`)과 빈 화면 `전체 기간 보기`, 거래 내역·배당금 링크는 고른 범위를 따른다. 배당금 링크: 연도별이 올해면 `period=year`, 지난해면 `period=lastyear`, 그 밖은 기간 없이(F33 이후에는 F33 주소를 쓴다).
- 서버·웹 0.19.0에 함께 낸다. 서비스 워커 판을 올린다.

## F33 배당금 지도와 연도별·월별 보기 (앱 제보 12)

사용자 결정(2026-12-05, 앱 제보 12 "종목 지도 같은 화면에 종목별 배당금을 적을 수 있게, 월별로 기록, 확인은 연도별·월별로 나눠서"). 총괄 해석: 기록은 지금의 배당금 입력(받은 날짜가 있어 달이 정해진다)을 그대로 쓰고, 배당금 화면에 종목별 지도와 연도별·월별 나눠 보기를 더한다. 배당금 입력 입구는 F30대로 `기록하기(+)` 하나다.

### API (원장)

- `GET /api/dividends/summary` 쿼리 `from`, `to`(양 끝 포함, 둘 다 선택, 형식은 `GET /api/dividends`와 같고 틀리면 422) → `{total_amount, count, by_instrument: [{instrument, amount, count}], by_month: [{month: "YYYY-MM", amount, count}], by_year: [{year: "YYYY", amount, count}]}`. `by_instrument`는 금액 내림차순, 같으면 이름. `by_month`·`by_year`는 오름차순이고 기록이 있는 달·해만 넣는다. 한 건도 없으면 `total_amount: null`, `count: 0`, 배열은 빈 배열. 세션 인증(기기 토큰 불가). 종목 이름은 저장된 그대로(같은 종목 판정은 거래와 같은 규칙).

### 화면 `#/dividends`

- 맨 위 기간 전환을 `전체 / 연도별 / 월별`로 바꾼다(지금의 `전체 / 올해 / 지난해` 대신). `연도별`·`월별`은 F32와 같은 `‹ 2026년 ›`·`‹ 2026년 11월 ›` 이동 줄. 주소 `period=y&year=YYYY`, `period=m&month=YYYY-MM`. 옛 `period=year`·`lastyear`는 올해·지난해 `연도별`로 연다.
- 그 아래 보기 전환 `지도 / 목록`(종목 지도와 같은 모양, 이 기기에 기억, 기본 지도).
  - **지도:** 종목별 배당금 트리맵(`web/treemap.js` 재사용). 칸 크기는 받은 금액, 색은 손익이 아니므로 한 가지 중립 색 단계(빨강·파랑 금지). 칸에는 종목 이름과 금액, 누르면 그 기간·그 종목으로 거른 목록(`#/dividends?view=list&instrument=…` 기간 유지). 표로 보기(종목·금액·건수)도 둔다.
  - **목록:** 지금의 배당금 목록(순서 단추·더 보기·줄 눌러 고치기 그대로), 종목으로 걸렀으면 위에 `종목: 이름 ×`.
- 합계 줄(총액·건수) 아래에 나눠 보기:
  - `전체`일 때 `연도별 합계` 표(해, 금액, 건수, 누르면 그 해 연도별).
  - `연도별`일 때 `월별 합계` 막대(1~12월, 기록 없는 달은 0)와 표(누르면 그 달 월별).
  - `월별`일 때는 나눠 보기 없음.
- 빈 화면은 F30 그대로(`기록하기`).
- 서버·웹 0.19.0. 끝나면 앱 제보 11·12를 닫는다.
## F34 CMA 이자 기록 (앱 제보 13)

사용자 결정(2026-12-06, 앱 제보 13 "CMA 계좌 이자를 연도별·월별로 기록, 지도에서도 확인", "제보에 들어온 건 항상 수정해", "UX와 UI가 좋아지는 방향"). 총괄 해석: 이자는 배당금과 같은 '받은 돈' 기록이라 따로 화면을 만들지 않고 F24·F33 배당금 기록에 종류를 더한다. 입력 입구는 F30대로 `기록하기(+)` 하나, 확인은 F33 화면(지도·연도별·월별)을 그대로 쓴다. 실현손익·매수·매도 합계에는 섞지 않는다.

### 기록 (원장)

- Dividend에 `kind`: `"dividend"`(배당금) | `"interest"`(이자)를 더한다. 기존 기록은 모두 `"dividend"`. POST에서 생략하면 `"dividend"`, 모르는 값은 422(`field: "kind"`). PATCH로 바꿀 수 있고 `null`은 422.
- `kind: "interest"`일 때 `instrument`는 계좌 이름(예: `CMA`)이다. 필수·정규화 규칙은 종목과 같지만 종목 목록에 없어도 된다(배당금도 같다). `quantity`는 `null`만 허용(숫자를 주면 422 `field: "quantity"`). 이자로 바꾸는 PATCH에서 기존 수량이 있으면 `null`로 비운다.
- `GET /api/dividends`, `GET /api/dividends/summary`에 쿼리 `kind=dividend|interest`(생략·빈 값은 둘 다, 모르는 값 422). 응답 항목마다 `kind`. `total_amount`는 조건에 맞는 전체 합 그대로.
- summary의 `by_instrument` 항목에 `kind`를 더하고, 묶음은 `(kind, instrument)`다(같은 이름이라도 배당금과 이자는 따로). summary 최상위에 `dividend_amount`, `interest_amount`(조건 안 각각의 합, 없으면 `null`)를 더한다. `by_month`·`by_year`는 둘을 합친 값 그대로이고, 각 항목에 `dividend_amount`·`interest_amount`(없으면 0)를 더한다.
- `GET /api/dashboard` `totals`의 `dividends`·`dividend_amount`는 배당금만 센다(이자 제외, 기존 의미 유지). `interest`(범위 안 이자 건수)와 `interest_amount`(합, 없으면 `null`)를 더한다.

### 화면

- `기록하기(+)` 메뉴의 `배당금 입력`을 `배당금·이자 입력`으로 바꾼다. 시트 맨 위에 `배당금 | 이자` 전환(마지막으로 고른 것을 이 기기에 기억, 처음은 배당금).
  - 배당금: 지금 그대로(받은 날, 종목, 수량, 금액, 메모).
  - 이자: 받은 날(기본 오늘), 계좌(글 입력, 기본값 `CMA`, 전에 쓴 계좌 이름을 고를 수 있게 칩으로 보여 준다), 받은 금액, 메모. 수량 칸은 없다. 저장 토스트 "이자를 기록했습니다".
  - 고치기 시트도 같은 전환을 쓴다.
- `#/dividends` 화면 제목을 `배당·이자`로 바꾸고, 기간 전환 아래(지도/목록 전환 옆이나 위)에 종류 전환 `전체 / 배당금 / 이자`(주소 `kind=dividend|interest`, 기본 전체). 합계 줄은 `전체`일 때 `배당금 n원 · 이자 m원`을 함께 보인다.
  - 지도: 이자 칸은 계좌 이름 옆에 `이자` 꼬리표를 붙이고 배당금과 다른 중립 색 계열(빨강·파랑 금지)로 칠한다. 범례 `배당금 / 이자`. 누르면 그 종류·그 이름으로 거른 목록.
  - 목록 줄: 이자는 작은 `이자` 꼬리표, 수량 자리는 비운다.
  - 연도별 `월별 합계` 막대는 배당금·이자를 쌓아 보이고(두 중립 색), 표에 배당금·이자·합계 열을 둔다. `연도별 합계` 표도 같다.
  - 비었을 때 문구 "받은 배당금이나 이자를 기록해 보세요".
- 홈 요약: `interest_amount`가 있으면 `배당금` 칸 옆에 `이자` 칸(누르면 같은 기간의 `#/dividends?kind=interest`). 홈과 거래 내역 머리의 `배당금` 링크 글은 `배당·이자`.
- 종목 상세의 배당금 묶음(F24)은 `kind=dividend`로만 부른다.
- 옛 서버(`kind`를 모름)면 이자 전환을 숨기고 지금처럼 동작한다.

## F35 종목별 수익에 배당금 (앱 제보 14)

사용자 결정(2026-12-06, 앱 제보 14 "종목별 수익에서 배당금 수익도 확인, 표에 추가"). 서버 변경 없이 F33 summary(`kind=dividend`)를 화면에서 붙인다.

- 종목 상세 요약 카드(`실현손익 (전체 기간)`): 줄 `배당금`(그 종목 전체 기간 배당금 합, 없으면 `—`)을 `매도 금액` 아래에 더한다. 배당금이 있으면 맨 아래에 `실현손익 + 배당금` 줄(손익 색 규칙 그대로)을 더한다. 큰 숫자는 실현손익 그대로.
- 종목 지도 `표로 보기`에 `배당금` 열(지도와 같은 기간의 그 종목 배당금 합, 없으면 `—`), 지도 칸을 눌렀을 때 뜨는 상세 시트에 `배당금` 줄. 지도 칸 크기·색 기준은 바꾸지 않는다.
- 같은 종목 판정은 거래와 같은 이름 접기 규칙. summary가 없거나 실패하면 배당금 줄·열만 숨긴다.

### 버전 (F34·F35)

- 서버·웹 0.20.0, 서비스 워커 판을 올린다. 0.19.0(F32·F33)과 함께 낸다. 끝나면 앱 제보 13·14를 닫는다.

## F36 제보 답변을 보기 쉽게 (사용자 요청)

사용자 결정(2026-12-06: "제보 창에서 제보 UI가 좀 보기 쉽게", "답변도 비개발자도 알 수 있는 가독성 있게"). 서버·저장 형식은 그대로(`resolution`은 평문). 화면만 바꾸고, 총괄이 쓰는 답변 글을 아래 형식으로 맞춘다.

### 답변 글 형식 (총괄이 `issues.py close --note`로 쓴다)

- 빈 줄로 문단을 나눈다. 개발 용어·파일 이름·커밋은 쓰지 않는다.
- `- `로 시작하는 줄은 글머리 목록.
- `경로: 홈 > 요약 > 월별`처럼 `경로: `로 시작하는 줄은 화면 가는 길.
- `무엇이 바뀌었나요`, `어디서 쓰나요`, `알아 둘 점`처럼 20자 이하이고 문장 부호로 끝나지 않는 한 줄 문단은 작은 제목.
- 옛 답변(`[0.16.1 반영] …`, `사용법: A > B`)도 읽을 수 있어야 한다: 맨 앞 `[x.y.z 반영]`은 버전 꼬리표로 떼어 내고, `사용법: `은 `경로: `와 같이 다룬다.

### 제보 상세 `#/issues/{id}`

- 순서: 제보 내용 → **답변** → 스크린샷 → GitHub → 함께 보낸 정보.
- 답변 카드 제목은 `답변`. 맨 위에 상태 한 줄(아이콘+글): 처리됨이면 "반영했어요 · 0.16.1부터"(버전 없으면 "반영했어요"), 처리 중이면 "고치고 있어요", 열림이면 "확인하기 전이에요", 처리 안 함이면 "이번에는 반영하지 않기로 했어요". 색은 상태 배지와 같은 계열.
- 본문은 위 형식대로 그린다: 문단, 작은 제목, 목록, 경로는 단계마다 둥근 칩을 `›`로 이은 줄(좁은 화면에서 줄바꿈, 접근성 이름 "화면 가는 길: 홈, 요약, 월별"). 글은 반드시 textContent로 넣는다(HTML 해석 금지). 줄 간격을 넉넉히(본문 1.6 안팎), 글자 크기는 본문과 같게.
- 답변이 없으면 상태 한 줄 아래에 "답변이 오면 여기에 보여요".
- `함께 보낸 정보`는 접힌 상태(`<details>`, 제목 "함께 보낸 정보(기술 정보)")로 둔다.

### 제보 목록 `#/issues`

- 줄마다 제목 아래에 상태를 쉬운 말로: 처리됨 줄은 답변 첫 문단의 첫 줄(꼬리표·제목 줄 제외, 40자에서 `…`)을 회색 한 줄로 보인다. 처리 중은 "고치고 있어요". 열림은 지금처럼 번호·종류·날짜.
- 처리됨 탭이 있는 경우 그대로 둔다.

### 버전

- 0.20.0(F34·F35와 함께), 서비스 워커 판은 F34·F35와 같은 판을 쓴다.

## F37 NAS로 서버 옮기기와 새 소식 (사용자 요청)

사용자 결정(2026-12-06): "nas에 tailscale 설치하고 다음 앱 release할때 공지로 변경사항을 알려주고 변경 적용하기 버튼을 통해서 nas로 서버 입력하게 해줘", "원클릭으로 사용자가 nas랑 연결되게 해줘". 비밀번호를 앱·코드·공지에 넣지 않는다. 데이터(기기 토큰 포함)를 그대로 옮기므로 앱은 **지금 기기 토큰으로 새 주소에 다시 연결**하면 된다(로그인·다시 짝짓기 없음).

### 서버: 이전 모드 (`MOA_MOVE_TO`)

- 설정 `MOA_MOVE_TO`: 새 서버의 출처. `https://` + 호스트(+ 선택 포트)만. 경로·쿼리·조각·사용자 정보가 있거나 `https`가 아니면 끄고 경고 한 줄(값 없이). 시작 때 한 번 읽는다. 없으면 지금과 똑같다.
- `GET /api/server/move` (세션 또는 기기 토큰) → `{"move_to": "<출처>" | null, "app_min": "0.20.0"}`. `app_min`은 원클릭 전환이 들어간 앱 판(상수).
- 켜져 있으면 **쓰기를 막는다:** `/api/` 아래 `POST`·`PUT`·`PATCH`·`DELETE`는 409 `{"detail": "서버를 옮겼어요. 새 서버에서 이어서 기록해 주세요.", "code": "server_moved", "move_to": "<출처>"}`. 예외(그대로 동작): 로그인·로그아웃·세션 발급 등 `/api/auth/` 아래, 기기 토큰으로 웹 세션 쿠키를 받는 경로. 읽기(GET)는 모두 그대로. 옮긴 뒤 옛 서버에 새 기록이 쌓여 두 서버가 갈라지는 것을 막기 위해서다.
- 안드로이드 올리기 대기열은 409를 이미 "다시 시도"로 다룬다. 전환 뒤에는 새 주소로 올라간다(대기열 유지).

### 안드로이드 앱 0.20.0 (versionCode 8): 원클릭 전환

- WebView가 `maemaemoa://move-server?to=<URL 인코딩한 출처>`를 가로챈다(F20 `maemaemoa://classify`와 같은 방식, 연결한 서버 화면에서만 열린다).
- `to` 검사: `https`, 호스트 있음, 경로 없음(`/`만 허용)·쿼리·조각·사용자 정보 없음, 지금 출처와 다름. 어긋나면 아무것도 바꾸지 않고 "새 서버 주소가 올바르지 않아요" 알림.
- 추가 확인 창 없이(웹에서 이미 `변경 적용하기`를 눌렀다) 진행 표시 "새 서버에 연결하는 중…" → 같은 기기 토큰으로 새 출처의 `me`를 확인. 성공하면 `Connection`의 `origin`만 바꿔 저장(토큰·기기 정보 그대로), 새 출처로 웹 세션을 받아 홈을 연다. 알림 "새 서버로 옮겼어요". 백그라운드 올리기도 다음 실행부터 새 출처를 쓴다.
- 실패(연결 안 됨·401·인증서 오류 등)면 지금 연결을 그대로 두고 "새 서버에 연결하지 못했어요. 휴대폰에서 Tailscale이 켜져 있는지 확인하고 다시 눌러 주세요." 401이어도 연결 끊김(`disconnected`)으로 바꾸지 않는다.
- 진단 화면의 서버 주소 줄은 새 주소를 보인다. 비밀값은 기록·화면에 내지 않는다.

### 웹: 새 소식 시트와 `변경 적용하기`

- 로그인 뒤 본 화면에서 `GET /api/server/move`가 `move_to`를 주면 시트를 띄운다(F31 시트와 같은 모양, F31보다 먼저).
  - 제목 "매매모아가 새 서버로 옮겨요". 본문 "더 안정적으로 쓰도록 집의 NAS로 옮겼어요. 기록은 모두 그대로 옮겨 두었어요. 아래 단추를 한 번 누르면 바로 새 서버로 연결돼요."
  - 작은 제목 "이번 판에서 바뀐 것" + 목록(웹 상수, 판별 새 소식): `이자 기록: 기록하기(+) > 배당금 입력에서 '이자'를 고르면 CMA 이자를 적을 수 있어요`, `배당·이자 화면에서 배당금과 이자를 나눠 보거나 함께 볼 수 있어요`, `종목 화면에 그 종목의 배당금과 '실현손익 + 배당금'이 보여요`, `제보 답변이 읽기 쉬워졌어요`.
  - 단추 `변경 적용하기`(주 단추), `나중에`.
  - 앱 판 ≥ `app_min`: `변경 적용하기` → `maemaemoa://move-server?to=<move_to>`.
  - 앱 판 < `app_min`(또는 판 토큰은 있으나 형식이 깨짐): 단추 자리에 "먼저 새 앱(0.20.0)으로 업데이트해 주세요" + F18 받기(서버 최신 APK가 `app_min` 이상일 때만). 설치 뒤 다시 열면 `변경 적용하기`가 보인다.
  - 일반 브라우저: `변경 적용하기`는 새 출처를 같은 창에서 연다(그쪽에서 로그인).
  - `나중에`: 시트를 닫고 홈 위에 띠 "서버를 옮겼어요 · 변경 적용하기"를 남긴다(이 판에서는 숨길 수 없다). 다음에 앱을 열면 시트를 다시 띄운다.
- 쓰기에서 409 `server_moved`를 받으면 기존 오류 알림 대신 같은 시트를 연다.
- 새 서버(`move_to` 없음)에서는 이 판을 처음 열 때 한 번 "새로워진 점" 시트(같은 목록, 단추 `확인`). 본 판은 브라우저 저장소에 기억(F31과 같은 규칙). 8780에서 이전 시트를 이미 본 사람도 새 서버에서 한 번 본다(저장소는 출처마다 다르다).
- 글은 textContent로만 넣는다. 서비스 워커 판을 0.20.0 안에서 한 번 더 올린다.

### 운영 (총괄)

- NAS: Tailscale(컨테이너, 호스트 이름 `maemae-nas`) + `tailscale serve`로 `https://maemae-nas.<tailnet>.ts.net` → `127.0.0.1:8765`. NAS `.env`: `MOA_SECURE_COOKIE=1`, `MOA_ALLOWED_HOSTS`·`MOA_ALLOWED_ORIGINS`에 그 주소, `MOA_APK_DIR=/apk`(같은 APK와 `latest.json` 복사).
- 전환 순서: 8780 멈춤 → DB 스냅샷 + 파일 복사 → NAS 데이터 교체·검증 → NAS 0.20.0 시작 → 8780을 0.20.0 + `MOA_MOVE_TO`로 다시 시작. 8765는 건드리지 않는다.
- 시험: 서버는 꺼짐/켜짐, 잘못된 값, 쓰기 409와 예외 경로, 기기 토큰 조회. 안드로이드는 `to` 검사, 성공 시 origin만 바뀜, 실패 시 그대로(401 포함). 웹은 앱 판 세 경우·브라우저·409 처리.

## 0.20.1 고침 (앱 제보 16·17·19·20)

- 제보 16(2026-12-06): 배당금 지도의 색은 F33의 "중립 색" 대신 종목 지도의 이익(빨강) 단계를 쓴다(밝게·어둡게 모두). 받은 금액이 클수록 진한 빨강이고, 진한 칸의 글자는 흰색, 옅은 칸은 어두운 글자다. 파랑은 쓰지 않는다.
- 제보 17(2026-12-06): 웹 상단 제목 `매매모아` 바로 뒤에 작은 흐린 글씨로 판(`v0.20.1`)을 보인다. 앱(WebView, `MaemaeMoaApp/<판>`) 안이면 앱 판, 브라우저면 `GET /api/version`의 서버 판이고, 모르거나 형식이 다르면 보이지 않는다. 좁은 화면에서는 말줄임·숨김으로 오른쪽 단추를 밀지 않는다. 앱 셸의 네이티브 제목줄(`올릴 앱을 고르세요`·설정 단추)은 앱 코드라 이 판에서 바꾸지 않는다.
- 제보 17 앱 쪽(2026-12-06): 앱 0.20.1(versionCode 9)의 네이티브 제목줄에도 `매매모아` 뒤에 작은 흐린 글씨로 `v` + versionName을 보인다. 좁으면 상태 줄이 먼저 말줄임된다.
- 제보 19(2026-12-06): 캡처 분류하기(F20)의 입구를 모두 뺀다. 웹 `+` 메뉴 항목·사용 안내 문장, 앱 설정 메뉴의 `캡처 분류하기`, `maemaemoa://classify` 가로채기(이제 막기만 한다), 앱 설정의 정리 방식·안내 카드, Android 공유 대상(사진 한 장·여러 장)을 뺀다. 서버 API와 이미 올린 캡처·폰 안 `Documents/maemaemoa` 파일은 그대로다. F20의 다른 글은 이력으로 남긴다.
- 제보 20(2026-12-06): 이자 지도(`kind=interest`)는 계좌×해마다 칸 하나다(`CMA 2026년`). 색은 진하기 대신 해마다 정해진 색(해 % 6)이고, 지도 아래에 해 범례를 둔다. 기간이 전체면 `by_year`의 해마다 `GET /api/dividends/summary?from&to&kind=interest`를 따로 읽어 나누고(서버 변경 없음), 칸을 누르면 그 해 그 계좌의 이자 목록(`period=y&year=`)으로 간다. 해마다 읽기에 실패하면 예전처럼 계좌마다 한 칸이다.
- 서버·웹 0.20.1, 서비스 워커 v40. 안드로이드 앱 0.20.1(versionCode 9).

## 0.20.2 고침 (앱 제보 21·23)

- 제보 21(2026-12-06): 배당·이자 화면에서 종류가 이자(`kind=interest`)인 목록은 날짜 대신 달 제목(`2026년 11월`) 아래에 묶고, 줄에는 날짜·요일을 적지 않는다. 순서 바꾸기(최신순·오래된순)는 그대로다. 배당금·전체 목록은 날짜 제목 그대로.
- 제보 23(2026-12-06): 0.20.1 제보 20의 이자 지도 해 색을 파랑 계열로 바꾼다. 지도에 나온 해를 최근 해부터 가장 진한 파랑으로 놓고 옛 해일수록 옅어진다(최대 6단계, 더 옛 해는 가장 옅은 색). 진한 칸은 흰 글자, 옅은 칸은 어두운 글자이고 밝게·어둡게 모두 맞춘다. 범례도 같은 색이다.
- 서버·웹 0.20.2, 서비스 워커 v41. 안드로이드 앱은 0.20.1 그대로.


## 0.20.3 고침 (앱 제보 24)

- 제보 24(2026-12-06): 배당금·이자 입력 시트에서 종류가 이자면 `받은 날`(날짜) 대신 `받은 달`(`input type=month`, `YYYY-MM`)만 고른다. 저장하는 `date`는 그 달 1일(`YYYY-MM-01`)이고, 고칠 때 달을 바꾸지 않으면 원래 날짜를 그대로 둔다. 서버 API·배당금 입력은 그대로.
- 서버·웹 0.20.3, 서비스 워커 v42. 안드로이드 앱은 0.20.1 그대로.

## 0.20.4 고침 (앱 제보 26)

- 제보 26(2026-12-06): 배당금 목록·홈의 `배당` 동그라미(`.div-avatar`) 바탕을 하늘색(밝은 테마 `#e0f2fe`/글자 `#0369a1`, 어두운 테마 `#0c3a52`/`#bae6fd`)으로 바꾼다. `이자` 동그라미 색은 그대로.
- 서버·웹 0.20.4, 서비스 워커 v43. 안드로이드 앱은 0.20.1 그대로.

## F38 되묻기(확인 필요) (사용자 요청)

사용자 결정(2026-12-06): 제보가 사용자의 입력 실수에서 온 것 같으면 총괄이 고치지 않고 되묻는다. 사용자는 앱에서 그것을 분명히 보고 답할 수 있다.

### 상태 `question`

- 이슈 `status`에 `question`(화면 이름 "확인 필요")을 더한다. 닫힌 상태가 아니다(`closed_at`은 `null`).
- `GET /api/issues`: `status=question`으로 거를 수 있다. `active`는 그대로 open+in_progress(사용자 답을 기다리는 `question`은 빠진다). `counts`에 `question`이 생긴다.
- 되묻는 말은 처리 내용(`resolution`)에 쓴다(F36 답변 글 형식).
- DB 5판: `issues`의 상태 CHECK 제약이 `question`을 받는다. 4판 이하 DB는 서버 시작 때 표를 다시 만들어 올린다. 모든 행·id·첨부·GitHub 대응을 그대로 두고, 지운 번호를 다시 쓰지 않는 규칙도 유지한다.
- GitHub(F16): `question` → open(닫힌 이유 없음). 라벨은 바꾸지 않는다.

### 도구 (총괄)

- `python tools/issues.py --data <폴더> ask N --note "<물어볼 말>"`: 상태를 `question`으로, `--note`를 처리 내용으로(빈 글 거절, 2000자 이하). `list`·`show`의 상태 이름은 "확인 필요". 5판 전 DB면 고치지 않고 서버를 새 판으로 한 번 켜라고 알린다.

### 웹

- 상태 배지 "확인 필요"는 진한 주황 바탕(눈에 띄게). 답변 카드 상태 한 줄은 "확인이 필요해요. 아래에 답을 남겨 주세요".
- 목록 `#/issues`: `열림` 탭에 확인 필요 제보를 맨 위에 함께 보이고(개수도 `열림` 수에 더한다), 목록 위에 "확인이 필요한 제보가 N건 있어요. 열어서 답을 남겨 주세요." 줄. 줄의 쉬운 말은 되물은 말의 첫 줄(없으면 "확인이 필요해요").
- 상세: `question`이면 답변 카드 아래에 `답하기` 카드(입력칸 + `답 보내기`). 보내면 PATCH 한 번으로 `body`에 `\n\n— 답변 (YYYY-MM-DD)\n<답>`(기기의 오늘 날짜)을 붙이고 `status`를 `open`으로 돌린다. 합친 내용이 5000자를 넘으면 보내지 않고 "내용은 답까지 합쳐 5000자까지 보낼 수 있어요. N자 줄여 주세요." 빈 답·오프라인도 보내지 않는다.
- 홈·설정에는 제보 알림 표시가 없어 이 판에서 더하지 않는다.

### 버전

- 서버·웹 0.21.0, 서비스 워커 v44. 안드로이드 앱은 0.20.1 그대로.

## 0.21.1 고침 (앱 제보 27)

- 제보 27(2026-12-06): 홈·날짜 화면의 "금액 없는 거래 N건은 … 합계에서 빠졌습니다." 안내만으로는 어떤 거래인지 알 수 없다. 안내를 그 거래 목록으로 바로 잇는다.
- `GET /api/trades`와 `GET /api/export/trades.csv`에 거르기 두 개를 더한다. 값 규칙은 `no_instrument`와 같다(`1`·`true`면 켜고, `0`·`false`·빈 값이면 끈다, 그 밖의 값은 422).
  - `no_amount=1`: 금액(`amount`)이 없는 거래만.
  - `no_pnl=1`: 실현손익(`realized_pnl`)이 없는 매도만(매수는 빠진다).
  - 다른 조건(기간·`status`·`side`·종목 등)과 함께 쓰면 모두 만족하는 거래만이고, `total`도 거른 건수다. 대시보드·달력 종합의 `missing_amount`·`missing_pnl`은 같은 기간·범위에서 이 거르기의 `total`과 같다.
- 웹: 홈(대시보드), 날짜 화면의 달 합계, 달력 기간 종합의 빠진 거래 안내마다 `금액 없는 거래 N건 보기`·`실현손익 없는 매도 N건 보기` 단추를 둔다. 누르면 지금 보는 기간(홈은 확인된 것만 보기 범위도)을 그대로 넘긴 거래 내역(`#/trades?…&no_amount=1` 또는 `no_pnl=1`)으로 간다. 거래 내역은 이 거르기를 켜면 목록 위에 `금액 없는 거래만`·`실현손익 없는 매도만` 칩을 보이고, 칩의 ×로 그 거르기만 푼다. 제보 화면 주소의 안전한 조건 이름에 `no_amount`·`no_pnl`을 더한다.
- 서버·웹 0.21.1, 서비스 워커 v45. 안드로이드 앱은 0.20.1 그대로.

## 0.21.2 답을 기다리는 제보 알리기 (앱 제보 28·29)

- 제보 28·29(2026-12-06): 총괄이 F38로 되물은 제보(`question`, "확인 필요")를 사용자가 알아채지 못하고 같은 내용을 새 제보로 다시 냈다. 답을 기다리는 제보를 놓치기 어렵게 한다. 서버·API는 바꾸지 않는다(웹만).
- 웹은 `GET /api/issues?status=question`으로 답을 기다리는 제보를 읽는다. 요청이 실패하면(`question`을 모르는 옛 서버의 422 포함) 아무것도 보이지 않고 화면은 그대로 쓴다.
- 홈(`#/home`, 모든 홈 보기): 1건 이상이면 화면 맨 위에 눈에 띄는 알림 카드 "답을 기다리는 제보 N건이 있어요"와 첫 제보의 짧은 제목(24자 넘으면 `…`, 2건 이상이면 "‘제목’ 외 N-1건"), 단추 `답하러 가기`. 1건이면 그 제보 상세(`#/issues/<id>`), 여러 건이면 내 제보 목록(`#/issues`)으로 간다. 홈의 다른 내용은 이 요청을 기다리지 않는다.
- 제보 단추 배지: 상단 바의 제보 단추와 넓은 화면 옆 메뉴의 `제보`에 답을 기다리는 제보 수(99 넘으면 `99+`)를 작은 배지로 보인다. 0이거나 모르면 숨긴다. 앱 공통 표시를 새로 읽을 때(로그인·자료 변경)와 답을 보낸 뒤 다시 읽는다. 설정의 `내 제보 보기`에는 "답 기다림 N"을 붙인다.
- 새 제보 시트: 답을 기다리는 제보가 있으면 입력칸 위에 "먼저 답을 기다리는 제보가 있어요. 같은 내용이면 새로 쓰지 말고 거기에 답해 주세요." 안내와 링크(1건이면 `그 제보에 답하기` → 상세, 여러 건이면 `답을 기다리는 제보 N건 보기` → 목록). 링크를 누르면 시트를 닫고(쓰던 내용이 있으면 버릴지 먼저 묻는다) 그곳으로 간다. 고치기 시트에는 보이지 않는다.
- 서버·웹 0.21.2, 서비스 워커 v46. 안드로이드 앱은 0.20.1 그대로.

## 0.21.3 종목 이름 밑줄 없애기·이자 초록색 (앱 제보 30·31)

- 제보 30: 종목 화면 표(`표로 보기`, 좁은 화면에서는 카드처럼 보이는 표)의 종목 이름 링크는 밑줄 없이 굵은 강조색 글자로 보인다(`.map-name-link`). 키보드로 초점이 가면 밑줄이 다시 보인다. 누르면 전과 같이 그 종목 화면으로 간다.
- 제보 31: 이자 동그라미와 이자 꼬리표의 바탕·글자색(`--int-soft`·`--int-ink`)을 초록 계열로 바꾼다(밝은 화면 `#dcfce7`/`#166534`, 어두운 화면 `#12391f`/`#86efac`). 이자 지도 칸 색은 그대로.
- 서버·API는 바뀌지 않는다. 웹 0.21.3, 서비스 워커 v47. 안드로이드 앱은 0.20.1 그대로.

## 0.21.4 총수익 합계 칸·달력 연도를 첫 기록 해부터 (앱 제보 32·33)

- 제보 32(2026-12-08): 홈 요약 카드의 `배당금 (N건)`·`이자 (N건)` 칸 아래에 줄 전체를 쓰는 `총수익` 칸을 더한다. 총수익 = 실현손익 + 배당금 + 이자이고, 값이 있는 것만 더한다(셋 다 없으면 `—`). 색은 실현손익과 같다(이익 빨강 `+`, 손실 파랑 `-`). 아래에 그 기간의 세 값(`실현손익 · 배당금 · 이자`)과 짧은 설명 "실현손익·배당금·이자를 더한 값입니다."를 보인다.
  - 칸 머리에 기간 선택(`누적` / 기록이 있는 해, 최근 해부터)을 둔다. 홈 기간이 `전체`면 처음 값은 `누적`, `연도별`이면 그 해, `이번 달`·`월별`이면 맨 앞에 그 달(`2026년 12월`)을 더해 처음 값으로 한다. 고르면 이 칸만 바뀌고 홈 주소·다른 칸은 그대로다.
  - 값은 기존 API 그대로다(서버 변경 없음). `누적`은 `GET /api/dashboard?scope=`(기간 없음), 해는 `GET /api/dashboard?from=YYYY-01-01&to=YYYY-12-31&scope=`의 `totals.realized_pnl`·`dividend_amount`·`interest_amount`. 홈의 집계 범위(`scope=confirmed`)를 그대로 따른다(배당금·이자는 범위와 무관).
  - 고를 수 있는 해는 `GET /api/calendar/overview?unit=year`에서 거래가 있는 해와 `GET /api/dividends/summary`의 `by_year`를 합친 것이다. 둘 다 읽지 못하면 `누적`(과 지금 기간)만 고른다. 고른 기간을 읽지 못하면 값은 `—`와 오류 한 줄.
  - 옛 서버라 `totals`에 `dividend_amount`가 없으면 칸을 보이지 않는다. 거래가 없어 요약 카드가 없는 기간에는 칸도 없다.
- 제보 33(2026-12-08): 달력 `년` 판은 10년 단위(2020~2029) 대신 **기록(사진 기록일 또는 거래)이 있는 가장 이른 해부터** 10해씩 보인다(예: 2025~2034, 다음 판 2035~2044). 가장 이른 해는 `GET /api/calendar/overview?unit=year`의 `items` 중 사진·거래가 한 건 이상인 해의 최솟값이다. 첫 판에서는 `‹`(이전 10년)를 누를 수 없다. 고른 날이 그보다 이른 해면 그 해까지는 갈 수 있다.
  - `월` 판의 `‹`(이전 해)도 같은 가장 이른 해(또는 고른 해)보다 앞으로 가지 않는다. `일` 판과 달 선택 시트는 그대로다.
  - 기록이 하나도 없거나 읽지 못하면 예전처럼 10년 단위(2020~2029)이고 이전 해로 갈 수 있다. 주소의 `decade`는 판의 첫 해다.
- 서버·API는 바뀌지 않는다. 웹 0.21.4, 서비스 워커 v48. 안드로이드 앱은 0.20.1 그대로.

## F39 / 0.22.0 시장 일지 (앱 제보 34)

사용자 결정(2026-12-08): 하루에 한 번 코스피·코스닥 지수 캡처를 올리고, 그날의 투자수익과 누적 수익을 적어 둔다. 실현손익과는 다른 매매 참고용 기록이다(증권사 앱이 보여 주는 평가 기준 수익을 사람이 직접 옮겨 적는다).

### 자료

- 날짜마다 한 건(`date`가 열쇠). 모든 칸은 비워 둘 수 있지만 한 건에 적힌 것이 하나는 있어야 한다(지수 값·투자자 순매수·수익·메모·캡처 중 하나).
- `kospi`·`kosdaq`(같은 모양의 객체): `close`(종가, 0 초과 100만 미만, 소수 둘째 자리까지), `change`(전일 대비, 절댓값 100만 미만), `change_pct`(등락률 %, 절댓값 1000 미만), `individual`·`foreign`·`institution`(개인·외국인·기관 순매수, 억원 정수, 절댓값 1000만 미만). 없는 값은 `null`.
- `today_profit`(오늘의 투자수익, 원 정수, 음수 가능), `total_profit`(누적 수익, 원 정수, 음수 가능). 절댓값은 10^13 미만. 실현손익·배당금·총수익 합계에 더하지 않는다.
- `memo`(1000자 이하, 앞뒤 공백을 지운다. 빈 글은 `null`).
- `assets`: 붙인 캡처(최대 10장, 순서 유지). 캡처는 기존 사진(`assets`)이다. 캡처를 지우면 일지에서도 빠지고, 일지를 지워도 캡처는 캡처 보관함에 남는다.
- 숫자 칸은 JSON 숫자만 받는다(문자열·참거짓은 422).

### API (로그인 세션 전용, 기기 토큰으로는 열리지 않는다)

- `GET /api/market-journal?from=&to=&order=desc|asc&limit=&offset=` → `{items, total}`. 기본은 최신 날짜부터(`desc`). `limit` 기본 100, 최대 500.
- `GET /api/market-journal/{date}` → 한 건. 없으면 404 "시장 일지를 찾을 수 없습니다.". 날짜 형식이 틀리면 422.
- `PUT /api/market-journal/{date}` → 그 날짜의 일지를 통째로 쓴다(없으면 만들고 있으면 바꾼다). 몸: `{kospi, kosdaq, today_profit, total_profit, memo, asset_ids}`. 빠진 키는 비운다. 모르는 키·틀린 값은 422 `{detail, field}`. 아무것도 없으면 422 "기록할 내용을 하나 이상 입력해 주세요.". 없는 캡처 id도 422.
- `DELETE /api/market-journal/{date}` → `{ok: true}`(없으면 404).
- `GET /api/market-journal/suggest?asset_id=` → 그 캡처의 글자 인식 결과에서 읽어 낸 값 `{kospi, kosdaq, today_profit, total_profit, state}`(못 읽은 칸은 `null`, `state`는 캡처의 인식 상태). 저장하지 않는다. 캡처가 없으면 404.
- 한 건 모양: `{date, kospi:{…}, kosdaq:{…}, today_profit, total_profit, memo, assets:[{id, thumbnail_url, original_url}], created_at, updated_at}`.

### DB 6판

- 표 `market_journal`(날짜 열쇠, 지수·순매수·수익·메모 칸)과 `market_journal_assets`(날짜·캡처·순서, 둘 다 지우면 함께 지워진다)를 더한다. 5판 DB는 서버 시작 때 두 표를 만들고 `user_version`을 6으로 올린다. 다른 자료는 그대로다.
- 백업 묶음은 DB 전체를 담으므로 일지도 들어간다(캡처 파일도 기존 사진처럼 들어간다).

### 인식 (가능한 만큼)

- 캡처는 기존 사진 올리기(`POST /api/assets`)로 올린다. 메타데이터는 `dates=[그 날짜]`, `kind=memo`(거래를 자동으로 만들지 않는다), 꼬리표 `시장 일지`, 제목 `시장 일지 캡처`.
- 글자 인식이 켜져 있으면 인식이 끝난 뒤 `suggest`로 읽은 값을 **비어 있는 칸에만** 채우고 "캡처에서 읽은 값을 채웠어요. 맞는지 확인해 주세요."를 보인다. 저장은 사람이 누른다. 인식이 꺼져 있거나 못 읽으면 "자동으로 읽지 못했어요. 직접 입력해 주세요."
- 읽는 규칙: `코스피`/`KOSPI`·`코스닥`/`KOSDAQ` 줄 아래에서 첫 소수(100 이상)가 종가, 다음 수가 전일 대비, `%`가 붙은 수가 등락률(▼·`-`면 내림). `개인`·`외국인`·`기관` 뒤의 부호 있는 수가 순매수. `오늘`과 `수익`이 든 줄(또는 다음 줄)의 원 금액이 오늘의 투자수익, `누적`과 `수익`이 든 줄의 금액이 누적 수익.

### 웹

- 기록하기(+) 메뉴에 `시장 일지 기록`(설명 "지수 캡처와 오늘·누적 수익(평가 기준)"). 달력에서 열면 고른 날짜가 기본이고, 그 밖에는 오늘.
- 시트: 날짜, 캡처 올리기(여러 장, 썸네일과 빼기), 코스피·코스닥 칸(종가·전일 대비·등락률·개인·외국인·기관), 수익 칸 묶음(제목 "평가 기준 수익, 직접 입력", 안내 "실현손익과 따로 적는 참고 기록입니다. 합계에 더하지 않습니다."), 메모. 고칠 때 `삭제`. 그 날짜에 이미 일지가 있으면 불러와 고친다.
- 숫자 칸 단위(리뷰 반영): 쉼표·▲▼·+/-를 받는다. 지수 칸은 `%`·`p`, 순매수 칸(억원)은 `억`·`억원`을 떼기만 한다. 수익 칸(원)은 `원`, `만`(×10⁴), `억`(×10⁸)을 받아 원으로 바꾼다(예: `1.5억` → 150,000,000, `-2억원` → -200,000,000). 칸에 맞지 않는 단위는 오류다.
- 목록 `#/journal`(홈 탭 아래 화면): 최신 날짜부터. 줄마다 날짜, 지수 두 줄(오름 빨강 ▲, 내림 파랑 ▼), 오늘의 투자수익·누적 수익, 썸네일. 누르면 고치기 시트. 홈 화면 아래에 `시장 일지` 링크.
- 달력 일 보기: `이날의 시장 일지` 카드(그날 일지가 있으면 같은 모양, 없으면 "이 날짜에 시장 일지가 없습니다." + `시장 일지 기록`).
- 글은 textContent로만 넣는다. 좁은 화면(411px)·밝게·어둡게.

### 버전

- 서버·웹 0.22.0, 서비스 워커 v49, DB 6판. 안드로이드 앱은 0.20.1 그대로.

## 0.22.1 총수익 칸의 배당금·이자를 한 줄씩 (앱 제보 35)

- 홈 총수익 칸의 구성(실현손익·배당금·이자)은 한 줄에 이어 쓰지 않고, 큰 합계 아래에 `실현손익`, `배당금`, `이자`를 한 줄씩 왼쪽 이름·오른쪽 금액으로 적는다(`dl.sum-total-parts` > `.sum-total-part`). 실현손익만 +빨강/−파랑, 배당금·이자는 본문 색. 이자 값을 모르는 옛 서버면 이자 줄은 뺀다.
- 서버·API는 바뀌지 않는다. 웹 0.22.1, 서비스 워커 v50.

## 0.22.2 시장 일지: 오르내림 색·수익/손실 고르기·홈 칸 (앱 제보 36·37·38)

- 제보 36(2026-12-09): 시장 일지 시트의 코스피·코스닥 묶음마다 `▲ 상승` / `▼ 하락` 고르기(`.mj-dir`, 처음 값 상승)를 둔다. 전일 대비·등락률 칸에는 부호 없는 수를 적고, 고른 방향이 두 값의 부호가 된다(저장 값은 지금처럼 부호 있는 수, 0은 부호 없이 0). 칸에 `-`·`▼`를 앞에 붙여 적으면 하락으로, `+`·`▲`면 상승으로 바꾸고 부호는 지운다. 고른 방향에 따라 그 묶음의 종가·전일 대비·등락률 칸 글자색과 고르기 단추가 빨강(상승)·파랑(하락)으로 바로 바뀐다.
  - 고칠 때는 저장된 `change`(0이거나 없으면 `change_pct`)의 부호로 방향을 고른다. 둘 다 없거나 0이면 상승.
  - 캡처 인식으로 빈 전일 대비·등락률 칸을 채울 때 읽은 값이 음수면 하락으로 바꾼다. 양수거나 읽지 못하면 방향은 그대로다. 서버의 읽기 규칙에 하나를 더한다: 지수 묶음 안에서 `%` 등락률을 읽은 줄에 `하락`이 있고 `상승`이 없으면 내림으로 본다(▼·`-`와 같다).
  - 보이는 곳(목록·달력 일 카드·홈 칸)의 지수 변동은 지금처럼 오름 빨강 ▲·내림 파랑 ▼, 투자자 순매수는 + 빨강·− 파랑이다.
- 제보 37(2026-12-09): 오늘의 투자수익·누적 수익 칸 옆에 각각 `수익` / `손실` 고르기(처음 값 수익)를 둔다. 금액 칸은 부호 없는 금액(원·만·억 단위 그대로)이고, 손실이면 음수로 저장한다. 앞에 `-`를 적으면 손실로 바꾸고 `-`를 지운다(`+`면 수익). 0은 `-0`이 아니라 0으로 저장·표시한다. 고칠 때는 저장 값의 부호로 고른다. 표시는 지금처럼 수익 빨강 `+`·손실 파랑 `-`.
- 제보 38(2026-12-09): 홈 요약 카드의 `배당금 (N건)`·`이자 (N건)` 칸 뒤에 같은 모양의 `시장 일지 (N건)` 칸을 더한다. 값은 가장 최근 일지의 날짜(`12. 8.(월)` 꼴)와 그날의 오늘의 투자수익(수익 빨강·손실 파랑), 수익이 없으면 코스피 전일 대비(▲ 빨강·▼ 파랑)다. 누르면 시장 일지 목록(`#/journal`)으로 간다. 값은 `GET /api/market-journal?limit=1`(`total`이 N)이고 홈 기간과 무관하다.
  - 일지가 한 건도 없으면 제목 `시장 일지`, 값은 `기록하기 ›`(누르면 오늘 날짜로 시장 일지 기록 시트)다. 옛 서버(404·405)거나 읽지 못하면 칸을 보이지 않는다. 홈 아래의 `시장 일지` 줄은 그대로 둔다.
- 서버 API·DB는 바뀌지 않는다(인식 규칙 한 줄만 더한다). 서버·웹 0.22.2, 서비스 워커 v51. 안드로이드 앱은 0.20.1 그대로.

## 0.22.3 시장 일지 입력 칸 줄이기 (앱 제보 39)

- 제보 39(2026-12-09): 시장 일지 시트는 날짜, 코스피·코스닥 묶음(각각 `▲ 상승`/`▼ 하락` 고르기, `지수` 칸, `등락률(%)` 칸), 그 바로 아래 수익 묶음(`오늘의 손익`·`누적 수익`, 각각 `수익`/`손실` 고르기), 메모만 보인다. 전일 대비(`change`), 개인·외국인·기관 순매수, 캡처 올리기 묶음은 시트에서 뺀다(캡처 인식으로 채우기도 시트에서는 하지 않는다).
  - 자료·API·DB는 그대로다(칸을 지우지 않는다). 계약 F39의 `PUT`은 통째로 쓰므로, 시트는 고치는 날짜에 이미 있는 일지의 숨긴 값(`change`, `individual`·`foreign`·`institution`, 붙인 캡처 `asset_ids` 순서 그대로)을 그대로 실어 보낸다. 단 `change`의 부호는 시트에서 고른 그 지수의 방향을 따른다(절댓값은 그대로, 0은 0). 새 일지(그 날짜에 일지가 없음)는 숨긴 값이 모두 `null`·빈 목록이다.
  - 숨긴 값만 있는 옛 일지도 보이는 칸을 모두 비운 채 저장할 수 있다(숨긴 값이 남으므로 "기록할 내용을 하나 이상 입력해 주세요."가 아니다).
  - 숨긴 값을 옮길 "기존 일지"는 서버가 그 날짜에 대해 확인해 준 것만 쓴다. 날짜를 바꾼 뒤 읽기가 아직 끝나지 않았거나 실패했으면 저장할 때 그 날짜를 다시 읽고, 서버가 일지가 없다고 답했을 때만 숨긴 값을 비운다. 다시 읽기도 실패하면 저장하지 않고 "이 날짜의 기존 일지를 확인하지 못해 저장하지 않았습니다. 연결을 확인한 뒤 저장을 다시 누르세요."를 보인다.
  - 보기(목록·달력 일 카드)는 그대로 모든 값을 보인다(옛 일지의 전일 대비·순매수·캡처도). 이름만 시트와 같게 `오늘의 투자수익` → `오늘의 손익`으로 바꾼다.
  - 홈 시장 일지 칸의 값: 오늘의 손익, 없으면 코스피 등락률(`코스피 +0.50%` 꼴, 오름 빨강·내림 파랑), 그것도 없으면 코스피 전일 대비(▲·▼).
  - 기록하기(+) 메뉴·홈 아래 줄의 설명은 "코스피·코스닥 지수와 오늘·누적 수익(평가 기준)"으로 바꾼다.
- 서버·API는 바뀌지 않는다. 서버·웹 0.22.3, 서비스 워커 v52. 안드로이드 앱은 0.20.1 그대로.

## 0.22.4 누적 수익은 부호 있는 금액으로 (앱 제보 40)

- 제보 40(2026-12-09): 시장 일지 시트의 `누적 수익(원)` 칸 옆 `수익`/`손실` 고르기를 뺀다. 칸은 그냥 금액 칸이다(원·만·억 단위 그대로). 부호 없이 적으면 0 이상, 앞에 `-`(또는 `−`·`▼`)를 적으면 음수로 저장한다(`+`·`▲`는 양수). 부호는 칸에 그대로 남고 지우지 않는다. 적은 값의 부호에 따라 칸 글자색이 + 빨강·− 파랑으로 바로 바뀐다. `-0`은 0으로 저장한다.
  - 고칠 때 칸에는 저장 값을 부호 그대로 넣는다(음수면 `-1,234`, 0이면 `0`, 양수면 부호 없이). 그대로 저장하면 같은 값이 된다.
  - `오늘의 손익`은 0.22.2의 `수익`/`손실` 고르기를 그대로 둔다.
- 보이는 곳(목록·달력 일 카드의 `누적 수익`, 오늘의 손익도 같이)은 앱의 실현손익과 같은 표시 규칙(`formatPnl`)을 쓴다: 양수 `+1,234원` 빨강, 음수 `-1,234원` 파랑, 0은 부호 없이 `0원`. 홈 시장 일지 칸의 오늘의 손익도 같은 규칙이다(칸이 보이는 값의 순서는 0.22.3 그대로).
- 서버·API·DB는 바뀌지 않는다(`total_profit`은 지금처럼 부호 있는 정수). 서버·웹 0.22.4, 서비스 워커 v53. 안드로이드 앱은 0.20.1 그대로.

## 0.22.5 시장 일지 목록 순서 바꾸기 (앱 제보 41)

- 제보 41(2026-12-09): 시장 일지 목록(`#/journal`)의 `일지 N건` 줄 오른쪽에 F22와 같은 전환 단추 `최신순 ↓ / 오래된순 ↑`를 둔다(한 단추로 번갈아, 접근성 이름에 지금 순서와 바뀔 순서). 처음 값은 최신순(날짜 내림차순, 지금 그대로)이고, 오래된순은 날짜 오름차순이다. 제보의 "최근순"은 앱의 다른 목록과 같은 이름 `최신순`으로 적는다.
  - 고른 순서는 주소(`#/journal?order=asc`, 최신순이면 `order`를 싣지 않는다)와 이 기기(브라우저 저장소 `moa-journal-order`, 거래 내역·배당금과 따로)에 기억한다. 주소에 `order`가 있으면 그 값을 쓰고 기억도 바꾼다. 없으면 기억한 값, 그것도 없거나 모르는 값이면 최신순. 저장소를 못 써도 주소로 동작한다.
  - 목록은 계약 F39의 `GET /api/market-journal?order=desc|asc&limit=30&offset=`로 읽고, `더 보기`도 같은 `order`로 이어 읽는다(같은 날짜가 두 번 나오거나 빠지지 않는다). 순서를 바꾸면 목록을 처음부터 다시 읽는다. 기록·고치기·지우기 뒤 다시 읽을 때도 지금 순서를 지킨다.
  - 홈 시장 일지 칸(늘 가장 최근 일지)·달력 일 카드는 바뀌지 않는다.
- 서버·API는 바뀌지 않는다(`order`는 0.22.0부터 받는다). 서버·웹 0.22.5, 서비스 워커 v54. 안드로이드 앱은 0.20.1 그대로.

## 0.23.0 시장 일지 캡처 다시 올리기·월별 보기·월별 투자수익 (앱 제보 42·43·44)

### 제보 42: 시장 일지 시트의 캡처 올리기

- 시장 일지 시트에 `캡처 올리기` 묶음을 다시 둔다(날짜 바로 아래). 캡처는 계약 F39의 인식 절과 같이 올린다(`kind=memo`, 꼬리표 `시장 일지`, 제목 `시장 일지 캡처`, `dates=[시트의 날짜]`). 올린 캡처는 미리보기로 보이고 `×`로 뺄 수 있다. 저장할 때 붙인 캡처는 `asset_ids`로 보낸다(그 날짜 기존 일지의 캡처 다음에, 순서 유지, 최대 10장). 숨긴 값(전일 대비·순매수)은 0.22.3 그대로 기존 일지의 것을 옮기고, 캡처에서 읽은 전일 대비·순매수는 싣지 않는다.
- 인식이 끝나면 `suggest`로 읽은 값 중 **시트에 보이는 칸만**, 그리고 **비어 있는 칸에만** 채운다: 코스피·코스닥 `지수`(`close`)·`등락률`(`change_pct`, 음수면 그 지수를 `▼ 하락`으로), `오늘의 손익`(음수면 `손실`), `누적 수익`(부호 그대로). 날짜는 읽은 `date`가 있고 시트가 새 일지(그 날짜에 일지가 없음)이며 아직 손대지 않은 칸이 없을 때만 그 날짜로 바꾼다(바꾼 날짜에 일지가 있으면 그 일지를 불러온다). 채운 뒤 "캡처에서 읽은 값 N칸을 채웠어요. 맞는지 확인해 주세요."를 보이고 저장은 사람이 누른다.
- `GET /api/market-journal/suggest`의 응답에 `date`(`YYYY-MM-DD` 또는 `null`)를 더한다. 나머지 모양은 그대로다.
- 읽는 규칙(F39에 더하고 고친다):
  - 날짜: `현황`이 든 줄의 `N월 D일`(예: `10월 30일 투자 현황 요약`). 연도가 적혀 있으면(`2026년 10월 30일`) 그 연도, 없으면 서버의 오늘(서울) 기준으로 그 월·일이 오늘이거나 지난 가장 가까운 해(예: 오늘이 1월 5일이면 `12월 30일`은 지난해). 없는 날(2월 30일 등)은 `null`.
  - 오늘의 손익: `투자수익`과 `오늘`이 든 줄(`오늘의 투자수익은`)의 원 금액, 그 줄에 없으면 다음 줄이 원 금액만 있는 줄일 때 그 금액. 이것을 못 읽었을 때만 `오늘의 수익 -1,234원 (0.12%)` 같은 `오늘`·`수익` 줄의 원 금액을 쓴다(괄호 안 `%`는 읽지 않는다).
  - 누적 수익: `누적`과 `수익`이 든 줄(`누적 수익 : 1,234원`)의 원 금액(그 줄에 없으면 다음 줄이 원 금액만 있을 때).
  - 수익 줄 다음의 큰 잔고 금액(원 금액만 있는 줄), `총 입금액`, 그 밖의 원 금액은 읽지 않는다. 다음 줄 금액은 그 줄이 원 금액만 있을 때만 쓴다(뒤에 붙은 수익률 괄호 `+1,234원 (0.5%)`는 허용, 앞에 글이 붙은 `총 입금액 : 5,555원`은 아니다).
  - 지수: 지수 값 뒤에 붙은 `▼`(예: `1,234.56 ▼`)도 내림이다.

### 제보 43: 시장 일지 월별 보기

- 시장 일지 화면(`#/journal`)의 목록 머리에 `목록 / 월별` 고르기를 둔다. 고른 보기는 주소(`view=month`, 목록이면 싣지 않는다)와 이 기기(`moa-journal-view`)에 기억한다. 주소의 값이 먼저고, 없으면 기억한 값, 그것도 없으면 `목록`. 최신순·오래된순(0.22.5)은 두 보기에 함께 쓰인다(주소 `order=asc`).
- 월별 보기는 한 번에 한 달을 본다(달 넘기기). 주소 `month=YYYY-MM`이 그 달이고, 없으면 가장 최근 일지의 달(일지가 없거나 그 달이 이번 달보다 뒤면 이번 달). 머리의 `‹`·`›`로 앞뒤 달로 간다(홈과 같은 이동 줄, 순서와 상관없이 `‹`가 지난달, 이번 달 뒤로는 가지 않는다). 그 안에서 일지는 고른 순서(최신순·오래된순)로 놓인다. 그 달의 일지는 `GET /api/market-journal?from=첫날&to=끝날&order=…&limit=500` 한 번으로 모두 받는다(한 달은 31건을 넘지 않아 더 보기가 없다).
- 달 머리 카드: `2026년 12월 · N건`, `오늘의 손익 합계`(그 달 일지의 `today_profit` 합, 적은 일지가 없으면 `—`), `마지막 누적 수익`(그 달에서 가장 늦은 날짜 중 `total_profit`이 있는 일지의 값, 없으면 `—`), `월별 투자수익`(제보 44의 그달 기록 금액, 누르면 고치는 시트. 없으면 `기록하기` 단추로 그달 시트를 연다). 금액은 모두 실현손익과 같은 `formatPnl` 표시다. 옛 서버라 월별 투자수익을 못 읽으면 그 줄만 뺀다.
- 그 달에 일지가 없으면 "이 달에는 시장 일지가 없습니다."를 보인다. 목록 보기는 0.22.5 그대로(30건씩 더 보기)다.
### 제보 44: 월별 투자수익 기록 (DB 7판)

사용자 결정(2026-12-09): 증권 앱의 `월별` 투자수익(시간평잔 기준) 화면을 달마다 한 건 적어 둔다. 시장 일지처럼 실현손익과 따로 두는 참고 기록이다.

- 자료: 달마다 한 건(`month`가 열쇠, `YYYY-MM`, 1900-01부터 9999-12까지). `amount`(그달 투자수익, 원 정수, 음수 가능, 절댓값 10^13 미만, 꼭 있어야 한다), `memo`(1000자 이하, 앞뒤 공백을 지운다, 빈 글은 `null`), `asset`(붙인 캡처 한 장 또는 `null`). 수익률(%)은 적지 않는다. 실현손익·배당금·시장 일지 합계에 더하지 않는다.
- 한 건 모양: `{month, amount, memo, asset: {id, thumbnail_url, original_url} | null, created_at, updated_at}`.
- API(로그인 세션 전용, 기기 토큰으로는 열리지 않는다):
  - `GET /api/monthly-profit?from=YYYY-MM&to=YYYY-MM&order=desc|asc` → `{items, total, years}`. 기본은 최신 달부터(`desc`). 페이지 없이 범위 안의 모든 달을 준다. `years`는 범위 안의 해별 묶음 `[{year, amount, count}]`(`amount`는 그해 기록의 합, `items`와 같은 순서). 형식이 틀린 `from`·`to`·`order`는 422.
  - `GET /api/monthly-profit/{month}` → 한 건. 없으면 404 "월별 투자수익 기록을 찾을 수 없습니다.". 형식이 틀리면 422(`field: "month"`).
  - `PUT /api/monthly-profit/{month}` → 그달 기록을 통째로 쓴다(없으면 만들고 있으면 바꾼다, 달마다 한 건). 몸: `{amount, memo, asset_id}`. `amount`가 없거나 정수가 아니면 422(`field: "amount"`). 빠진 `memo`·`asset_id`는 비운다. 모르는 키는 422, 없는 캡처 id는 422(`field: "asset_id"`).
  - `DELETE /api/monthly-profit/{month}` → `{ok: true}`(없으면 404).
  - `GET /api/monthly-profit/suggest?asset_id=` → `{month, amount, state}`. 저장하지 않는다. 캡처가 없으면 404.
- 읽는 규칙(가능한 만큼): 달은 `2026.12`·`2026년 12월`·`2026-12` 꼴의 첫 연월(뒤에 일이 붙은 `2026.12.03`은 아니다). 금액은 수익 라벨(`투자수익`·`평가손익`·`투자손익`, 띄어 써도 된다. `투자수익률`은 아니다)이 든 첫 줄에서 읽는다. 그 줄에 숫자가 있으면 라벨 뒤 글 전체(앞의 `:`와 공백은 뺀다)가 잘 짜인 원 금액 하나(`투자수익 -1,234원`, 뒤 `(-0.58%)` 허용)일 때만 그 금액이고, 아니면(`-12.345원`, `1,2345원`, `2026.11 원`, 라벨 앞에만 숫자가 있는 줄) 다음 줄로 넘어가지 않고 `null`. 그 줄에 숫자가 없으면 다음 줄(숫자 없는 `시간평잔 기준` 같은 기준 안내 줄은 건너뛴다)이 원 금액만 있을 때(뒤 `(-0.58%)` 허용) 그 금액. 라벨이 없거나 두 줄 모두 금액이 없으면 `amount`는 `null`이다(잔고를 잘못 채우기보다 비워 둔다). 라벨 앞의 줄(`총자산` 같은 잔고)은 쓰지 않는다. `%` 수익률은 읽지 않는다.
- DB 7판: 표 `monthly_profit(month 열쇠, amount, memo, asset_id → assets(id) ON DELETE SET NULL, created_at, updated_at)`. 6판 DB는 서버 시작 때 표를 만들고 `user_version`을 7로 올린다. 다른 자료는 그대로다. 캡처를 지우면 기록의 `asset`만 `null`이 되고 기록은 남는다. 기록을 지워도 캡처는 남는다. 백업 묶음에도 들어간다.
- 화면 `#/monthly`(홈에서 들어오는 하위 화면, 제목 `월별 투자수익`):
  - 해별 묶음(최신 해부터, 해 안에서는 최신 달부터). 묶음 머리 `2026년 · N개월`과 그해 합계(실현손익과 같은 `formatPnl` 표시: + 빨강·- 파랑·0원). 줄마다 `12월`, 금액(같은 표시), 메모, `고치기` 단추.
  - `월별 투자수익 기록` 단추와 시트: `달`(`input type="month"`, 지원하지 않는 브라우저에서는 `2026-12`·`2026.12` 꼴 글), `투자수익(원)`(부호 그대로 적는 금액 칸, 원·만·억 단위, 앞에 `-`면 손실, `-0`은 0, 적은 부호에 따라 글자색), `메모`, `캡처 올리기`(한 장, 인식이 끝나면 빈 달·금액 칸만 채우고 확인을 부탁한다), 고칠 때 `이 달의 기록 지우기`. 달을 바꾸면 그달 기록을 읽어 손대지 않은 시트면 불러온다. 저장할 때 그달에 시트가 불러오지 않은 기록이 있으면 바꿀지 먼저 묻는다.
  - 들어가는 곳: 기록하기(+) 메뉴의 `월별 투자수익 기록`(바로 시트), 시장 일지 화면의 `월별 투자수익 ›` 단추, 홈 아래 시장 일지 줄 밑의 `월별 투자수익` 줄.
  - 옛 서버(404·405)면 "이 서버는 아직 월별 투자수익을 지원하지 않습니다. 서버를 0.23.0 이상으로 올리면 쓸 수 있습니다."

## 0.23.1 캡처 읽기: 손글씨 표시 지우기·지수 범위·월별 금액 잡티 (앱 제보 42·44 실제 인식)

실제 캡처(사용자가 붉은 펜으로 동그라미를 친 화면)에서 지수 값과 월별 금액·달을 놓치거나 전일 대비 값을 지수로 읽던 것을 고친다. API 모양과 DB는 그대로다(DB 7판).

- 캡처용 읽기: 꼬리표 `시장 일지`·`월별 투자수익`(공백은 무시)이 붙은 사진은 첫 번째 읽기 다음에 읽기를 더 한다. 순서는 표시 지운 이미지(psm 6), 표시 지운 이미지(psm 4), 원본 회색조(psm 4)이고, 첫 번째 읽기를 포함해 `MOA_OCR_PASSES`(기본 4)번을 넘지 않는다(1이면 더 읽지 않는다). 읽기마다 한 장 제한 시간이 따로 걸리고, 실패하면 그때까지 읽은 것만 쓴다. 읽은 글자는 `analysis.suggested.capture_texts`(문자열 배열, 없으면 키가 없다)에 둔다. 거래 행·`text`·`passes`는 이 읽기로 바뀌지 않는다.
- 표시 지운 이미지: 색을 보고 붉은 기운(R − max(G, B))이 40 이상인 화소와 그 둘레 한 화소를 흰색으로 지우고, 파란 글자(B − R이 60 이상)는 검게 한다. 노란 형광 밑줄은 그대로다. 어두운 화면은 뒤집는다. 앱의 붉은 글자도 함께 지워지지만 그 값은 다른 읽기에 남는다.
- 합치기: `GET /api/market-journal/suggest`와 `GET /api/monthly-profit/suggest`는 첫 번째 읽기(`suggested.text`, 없으면 사진 본문) 다음에 `capture_texts`를 차례로 읽어 칸마다 처음 읽힌 값을 쓴다. 시장 일지의 `오늘의 수익` 줄(보조)은 어느 읽기에서도 `오늘의 투자수익`을 못 읽었을 때만 쓴다. 합친 전일 대비의 부호는 합친 등락률의 부호를 따른다(등락률이 0이거나 없으면 그대로).
- 시장 일지 지수 값(`close`):
  - 코스피는 1000 이상 20000 미만, 코스닥은 300 이상 5000 미만일 때만 받는다. 범위 밖이면 `null`(다른 읽기의 값을 기다린다).
  - 소수점을 놓친 다섯 자리 이상의 구분 기호 없는 수(`573074`)는 100으로 나눈 값이 범위 안일 때만 그 값으로 받는다.
  - `+`·`-`가 붙은 수는 지수가 아니다. 지수 값을 아직 못 읽었을 때 부호 없고 범위 안인 수는 지수 값이다(`2,634.70 +0.47%`). 지수 값을 이미 읽었으면 다음 수는 전일 대비로 본다. 지수 값을 읽기 전의 부호 없는 범위 밖 수는 등락률(%)이 있는 줄의 % 아닌 유일한 수일 때만(`206.92 (-3.48%)`의 206.92) 전일 대비이고, 아니면(`71.23 ▼5.20 -0.72%`의 71.23, 시각 `15:30`) 버린다.
  - 전일 대비(`change`)는 그 시장의 가장 낮은 지수 값의 절반(코스피 500, 코스닥 150)보다 작고, 지수 값을 읽었으면 그 30%보다 작을 때만 받는다. 아니면 `null`. 여러 읽기를 합친 뒤에도 합친 지수 값으로 30%를 다시 확인한다.
  - 이름을 못 읽은 순매수 줄(% 없이 `+`·`-` 붙은 수가 둘 이상)은 건너뛴다(방향도 정하지 않는다).
- 월별 투자수익 금액: 라벨 다음 줄은 줄 전체가 금액 하나여야 한다(0.23.0 그대로). 거기에 더해
  - 앞의 인식 잡티(기호 1~2개, 붙어도 된다. 또는 한글 한 글자와 공백: `© -1,234원`, `_-1.234.567원`, `대 -1,234원`)와 뒤의 기호 1~2개는 무시한다.
  - 점 묶음(`1.234.567원`)은 묶음이 둘 이상일 때만 받는다. 점 하나(`12.345원`)와 콤마·점을 섞은 수(`1,234.567원`)는 아니다(라벨 줄도 같다).
  - `원`을 `24`·`74`·`!`·`H!`로 읽은 줄(`-1,234,56724`)은 콤마 묶음이 바르게 끝난 바로 뒤에 그 글자만 있을 때 받는다(다음 줄에서만).
  - 라벨이 없거나, 숫자 있는 라벨 줄이 금액 하나가 아니거나, 다음 줄이 금액이 아니면 `null`인 것은 그대로다.

## 0.23.2 월별 카드 줄이기·홈 월별 투자수익 칸·붉은 글자 캡처 (앱 제보 45·46·47)

API 모양과 DB는 그대로다(DB 7판).

- 시장 일지 월별 보기의 달 카드(제보 45): `오늘의 손익 합계`·`마지막 누적 수익` 줄을 뺀다. 제목 `2026년 11월 · N건`과 `월별 투자수익` 줄(기록이면 금액 단추, 없으면 `기록하기`, 옛 서버면 줄 없음)만 남는다.
- 홈 요약 카드의 월별 투자수익 칸(제보 46): 시장 일지 칸 바로 다음, 같은 모양.
  - 제목 `월별 투자수익 (N건)`, 값은 가장 최근 달(`2026년 12월`)과 그 금액(실현손익과 같은 `formatPnl` 표시: + 빨강·- 파랑·0원). 기록이 없으면 제목 `월별 투자수익`과 `기록하기 ›`.
  - 어느 쪽이든 누르면 `#/monthly`. `GET /api/monthly-profit?order=desc`를 못 읽으면(옛 서버 404·405, 실패) 칸을 숨긴다.
  - 0.23.0의 홈 아래 `월별 투자수익` 줄은 없앤다(시장 일지 줄은 그대로). 기록하기(+) 메뉴와 시장 일지 화면의 `월별 투자수익 ›` 단추는 그대로다.
- 캡처 읽기(제보 47, 오른 날 화면은 앱 글자가 붉다):
  - 표시 지운 이미지: 붉은 기운(R − max(G, B))이 120 이상이고 G·B가 모두 72 미만인 진한 빨강을 펜 심으로 보고(색은 뒤집기 전 원래 색이다. 어두운 화면에서는 R도 220 이상이어야 한다. 어두운 배경과 섞인 붉은 글자 가장자리가 펜 심이 되지 않게), 펜 심과 그 둘레 두 화소 안의 붉은 화소(붉은 기운 40 이상)만 흰색으로 지운다. 펜 심에서 떨어진 붉은 화소(앱의 붉은 글자, 분홍 펜)와 파란 글자(B − R이 60 이상)는 검게 한다. 노란 형광 밑줄과 어두운 화면 뒤집기는 그대로다. 읽기 순서·횟수는 0.23.1 그대로다.
  - `오늘의 투자수익` 라벨 줄에 금액이 없어 다음 줄을 읽을 때는 `+`·`-` 부호가 붙은 금액(또는 0원)만 받는다. 펜 표시에 손익 글자가 가려지면 바로 아래의 부호 없는 큰 잔고가 다음 줄이 되기 때문이다. 라벨과 금액 사이에 숫자 없는 1~3글자 잡티 줄(`o`, `@`, 펜 동그라미 조각) 하나가 끼면 그 줄은 건너뛴다. 라벨 줄 안의 금액과 `누적 수익`은 0.23.1 그대로다.
  - 원 금액은 앞에 숫자·점·콤마가 붙어 있으면 금액으로 보지 않는다(`+15.477,365원`에서 `477,365`를 읽지 않는다). 시장 일지의 모든 원 금액 줄(오늘의 투자수익·오늘의 수익·누적 수익)에 쓴다.
  - 합친 등락률이 0이 아닌데 합친 전일 대비가 0이면 전일 대비는 `null`이다.

## 0.23.3 나란한 지수 카드 캡처 읽기 (앱 제보 48)

API 모양과 DB는 그대로다(DB 7판). 화면 변경은 없다.

- 시장 일지 캡처는 두 모양을 읽는다. 지금까지의 앱 화면(코스피 카드 위, 코스닥 카드 아래)과, 그 화면을 띄운 노트 앱 화면(머리에 `2026년 8월`·`15/23`, 코스피·코스닥 카드가 좌우로 나란히, 아래에 썸네일)이다.
- 나란한 화면 알아보기: 어느 읽기에 코스피·코스닥 라벨(한글·영문)이 한 줄에 함께 있고 라벨 밖의 글자가 공백 빼고 2글자 이하인 줄이 있으면 나란한 화면이다(`코스피·코스닥 지수 요약` 같은 제목 줄은 아니다).
- 카드 나눠 읽기(캡처용 읽기, 꼬리표 `시장 일지`·`월별 투자수익`): 캡처용 읽기 중 처음으로 나란한 줄이 보인 읽기 바로 다음에, 같은 이미지의 글자 상자에서 같은 높이(라벨 높이의 절반 안)에 떨어져 있는 두 시장 라벨 중 맨 위 한 쌍을 찾는다. 오른쪽 라벨 왼쪽 끝에서 라벨 높이의 절반만큼 왼쪽을 경계로, 라벨 위 1배부터 아래 12배 높이까지의 띠를 왼쪽·오른쪽으로 잘라 따로 읽는다(psm 6). 머리줄 `[moa:columns]` 다음에 카드마다 그 카드 라벨의 시장 줄(`[moa:column kospi]`·`[moa:column kosdaq]`)과 읽은 글자를 이어 `capture_texts`의 한 항목으로 둔다. 한 사진에 한 번만 하며 `MOA_OCR_PASSES` 횟수에 한 번으로 센다(기본 4면 표시 지운 psm 6, 나눠 읽기, 표시 지운 psm 4). 라벨 쌍을 못 찾으면 항목을 더하지 않는다. 나란한 줄이 없는 캡처의 읽기 순서·횟수는 그대로다.
- 합치기: 어느 읽기에든 나란한 줄이나 `[moa:columns]` 항목이 있으면, 지수 칸(지수 값·전일 대비·등락률·순매수)은 `[moa:columns]` 항목에서만 받는다. 그 항목에서 시장 줄 아래 글자는 그 시장 칸에만 넣는다(글자 안의 라벨을 잘못 읽거나 다른 시장 라벨이 보여도 시장을 바꾸지 않는다). 시장 줄 없는 글자는 쓰지 않고, 이 항목에서는 손익·날짜를 읽지 않는다. 거기서 못 읽은 칸은 `null`이다(섞인 줄에서 다른 카드의 값을 받지 않는다). 오늘의 투자수익·누적 수익·날짜는 모든 읽기에서 그대로 읽는다. 한 읽기 안에서도 나란한 라벨 줄 아래 줄은 어느 시장에도 넣지 않는다.
- 소수점을 놓친 전일 대비: 전일 대비 칸이 비었고 같은 줄에 등락률과 부호 없는 정수(콤마·점 없음)가 있을 때, 그 정수 ÷ 100이 `지수 값 × |등락률| ÷ (100 + 등락률)`과 `지수 값 × 0.006% + 0.01` 안에서 맞으면 그 값을 전일 대비로 받는다(`827.15`·`1382`·`+1.70%`면 13.82). 지수 값이나 등락률을 모르면 고치지 않는다.
- 순매수는 라벨이 붙은 줄만 읽는 규칙 그대로다(나란한 화면의 라벨 없는 숫자 줄은 비워 둔다).
- 거래 캡처의 첫 번째 읽기·추가 읽기와 월별 투자수익 읽기는 바뀌지 않는다.

## 0.23.4 배당금·이자 금액은 수익 색 (앱 제보 49)

API 모양과 DB는 그대로다(DB 7판).

- 제보 49: 배당금·이자는 받은 돈(수익)이므로 금액을 실현손익과 같은 색으로 보인다. 양수 빨강, 음수 파랑(되돌려 낸 돈 등 음수 기록이 있으면 일반 부호 규칙), 0은 본문 색, 값이 없으면(`—`) 흐린 색. 글자는 그대로 `1,234원`(`+`를 붙이지 않는다). F24의 "금액은 손익이 아니므로 빨강·파랑을 쓰지 않는다"와 0.22.1 총수익 칸의 "배당금·이자는 본문 색"을 이 규칙으로 바꾼다.
- 바뀌는 곳(웹 `incomeNode`):
  - 홈 요약 카드: `배당금 (N건)`·`이자 (N건)` 칸의 금액, `총수익` 칸 아래 `배당금`·`이자` 줄, 거래가 없을 때 보이는 `배당·이자` 줄(끝 합계와 아래 줄의 배당금·이자).
  - 배당·이자 화면(`#/dividends`): 위 합계 금액과 그 아래 `배당금 … · 이자 …`, 목록 줄 금액(종목 상세의 배당금 묶음도 같은 줄), 표로 보기·월별/연도별 합계 표의 금액 열.
  - 종목 상세 요약의 `배당금` 줄, 종목 지도 상세의 `배당금` 줄과 표의 `배당금` 열, 달력 누적 보기의 `배당금` 줄.
- 그대로인 곳: 지도·막대의 칸 색(0.20.1 제보 16의 배당금 빨강 단계, 이자 색 계열), 배당·이자 동그라미(아바타)·`이자` 꼬리표 색, 읽기용 이름(aria)·막대 설명 글.

## 0.23.5 월별 투자수익 해 고르기·순서 바꾸기 (앱 제보 50)

API 모양과 DB는 그대로다(DB 7판). `GET /api/monthly-profit`로 한 번에 받아 웹에서 나누고 늘어세운다.

- 제보 50(2026-12-09): 월별 투자수익 화면(`#/monthly`)을 해마다 나눠 보고, 최신순/오래된순을 고를 수 있게 한다.
  - 소개 카드 아래 `N개월`(해가 둘 이상이면 `N년 · M개월`) 줄 오른쪽에 시장 일지(0.22.5)와 같은 전환 단추 `최신순 ↓ / 오래된순 ↑`를 둔다(한 단추로 번갈아, 접근성 이름에 지금 순서와 바뀔 순서).
  - 기록이 있는 해가 둘 이상이면 그 아래에 해 칩(`2026년` …, 누른 칩은 `aria-pressed="true"`)을 두고 한 번에 한 해의 카드만 보인다. 처음엔 가장 늦은 해. 해가 하나면 칩 없이 그해 카드만, 기록이 없으면 지금처럼 빈 안내만 보인다(단추·칩 없음).
  - 해 카드는 그대로 `YYYY년 · N개월`과 그해 합계(실현손익 색), 달 줄과 `고치기`.
  - 순서는 해 안의 달과 해 칩의 차례에 함께 쓴다: 최신순은 늦은 달·해부터, 오래된순은 이른 달·해부터.
  - 고른 순서는 주소(`#/monthly?order=asc`, 최신순이면 `order`를 싣지 않는다)와 이 기기(브라우저 저장소 `moa-monthly-order`, 시장 일지와 따로)에 기억한다. 주소에 `order`가 있으면 그 값을 쓰고 기억도 바꾼다. 없으면 기억한 값, 그것도 없거나 모르는 값이면 최신순. 저장소를 못 써도 주소로 동작한다.
  - 고른 해는 주소 `year=YYYY`에만 싣는다(기억하지 않는다). 주소의 해가 기록이 없는 해이거나 잘못된 값이면 가장 늦은 해를 보인다. 순서·해를 바꿀 때는 다시 받지 않고 주소만 바꾼다. 기록·고치기·지우기 뒤에는 지금 주소대로 다시 읽는다.
- 홈 월별 투자수익 칸·시장 일지 월별 보기는 바뀌지 않는다. 서버·웹 0.23.5, 서비스 워커 v59. 안드로이드 앱은 그대로.

## 0.23.6 하단 탭에서 캡처 칸 빼기 (앱 제보 51)

API 모양과 DB는 그대로다(DB 7판). 캡처·거래 데이터와 `/api/assets` 등 API는 바뀌지 않는다.

- 제보 51(2026-12-09): 아래 메뉴(넓은 화면은 옆 메뉴)는 `홈 · 달력 · + 기록하기 · 종목` 네 칸이다. `캡처` 칸과 그 점(정리할 캡처 있음)을 뺀다. 휴대폰의 떠 있는 막대는 네 칸을 같은 너비로 나눠 +가 셋째 칸 가운데에 온다.
- 캡처 화면(`#/captures`, `?view=collections`, `#/captures/c/<모음>`)은 주소로 그대로 열린다. 이제 홈의 하위 화면이다: 위에 `뒤로` 단추(돌아갈 곳이 없으면 `#/home`)와 제목 `캡처`, 상단 바(로고·제보·설정)는 숨기고, 아래 메뉴는 `홈`을 강조한다. 캡처 화면에서 연 사진 상세도 `홈`을 강조한다.
- 들어가는 곳: 홈의 `캡처 N장` 줄(확인 필요·날짜 없음·인식 대기 수, 탭의 점을 대신한다), 사용 안내의 `캡처 보기`, 사진 상세·거래의 근거 캡처 등 특정 캡처를 여는 링크는 그대로다. 캡처 올리기는 `+ 기록하기 > 캡처 올리기`(F30) 그대로.
- 예전 주소 `#/search`는 지금처럼 `#/captures`로 옮긴다. 서버·웹 0.23.6, 서비스 워커 v60. 안드로이드 앱은 그대로.

## 0.23.7 월별 투자수익 해 카드에서 그해 합계 빼기 (앱 제보 52)

API 모양과 DB는 그대로다(DB 7판).

- 제보 52(2026-12-09): 월별 투자수익 기록(#/monthly)의 해 카드 머리는 `YYYY년 · N개월`만 보인다. 오른쪽의 그해 합계 금액은 뺀다(0.23.0·0.23.5의 '그해 합계' 표시를 대신한다). 달 줄·`고치기`·연도 단추·최신순/오래된순은 그대로. 서버·웹 0.23.7, 서비스 워커 v61. 안드로이드 앱은 그대로.

## 0.23.8 시장 일지 해 고르기·건수 글 빼기 (앱 제보 53·54·55)

DB는 그대로다(DB 7판). API는 GET /api/market-journal/years 하나를 더한다(아래).

- 제보 53: 시장 일지 목록 보기(`#/journal`, 월별 보기는 아님)도 월별 투자수익(0.23.5)처럼 해 칩을 둔다.
  - 일지가 있는 해가 둘 이상일 때만 순서 단추 아래에 해 칩(`2026년` …, 누른 칩은 `aria-pressed="true"`)을 보인다. 처음엔 가장 늦은 해. 해가 하나거나 일지가 없으면 칩 없이 지금처럼 전체를 읽는다.
  - 고른 해는 주소 `year=YYYY`에만 싣는다(기억하지 않는다, 예: `#/journal?order=asc&year=2025`). 일지가 없는 해나 잘못된 값이면 가장 늦은 해. 월별 보기로 바꾸면 `year`는 빠진다.
  - 해 안의 목록은 계약 F39의 `GET /api/market-journal?from=YYYY-01-01&to=YYYY-12-31&order=&limit=30&offset=`로 읽고 `더 보기`도 같은 범위·순서로 잇는다. 최신순/오래된순은 해 안의 날짜와 해 칩 차례에 함께 쓴다. 순서를 바꿔도 고른 해는 그대로다.
  - 해 목록은 새 경로 `GET /api/market-journal/years`(세션 인증, 기기 토큰은 안 됨) 한 번으로 읽는다. 답은 `{"years": ["2024", "2026"]}`: 일지가 있는 해(`date`의 앞 네 글자)를 한 번씩, 오름차순 네 자리 글자로. 일지가 없으면 `[]`. 잘못 적은 해(`0026`, `2926` 등)도 그대로 넣어 칩으로 찾아 고칠 수 있게 한다(칩 글은 `0026년`, 주소는 `year=0026`). 이 경로가 없는 옛 서버(`/{date}`로 읽혀 422)나 실패면 칩 없이 전체를 보인다.
- 제보 54: 월별 투자수익(`#/monthly`)의 `N년 · M개월`(`N개월`) 글을 빼고 순서 단추만 오른쪽에 둔다. 해 카드 제목은 `2026년`(개월 수 없음).
- 제보 55: 시장 일지 월별 보기의 달 카드 제목은 `2026년 12월`(건수 없음). 순서 단추 옆 `일지 N건` 글은 월별·목록 보기 모두에서 뺀다(단추는 오른쪽 그대로). `더 보기 (남은 N건)`과 빈 안내는 그대로.
- 서버·웹 0.23.8, 서비스 워커 v62. 안드로이드 앱은 그대로.

## 0.23.9 시장 일지 카드에서 '평가 기준 수익, 직접 입력' 글 빼기·눌러서 고치기 (앱 제보 57·59)

API 모양과 DB는 그대로다(DB 7판).

- 제보 57(2026-12-09): 시장 일지 카드(목록·월별·날짜 화면)의 오늘의 손익·누적 수익 칸 아래 작은 글 `평가 기준 수익, 직접 입력`을 뺀다. 일지 화면 위 안내와 기록 시트의 묶음 제목은 그대로. 서버·웹 0.23.9, 서비스 워커 v63. 안드로이드 앱은 그대로.
- 제보 59(2026-12-10): 시장 일지 카드(목록·월별·날짜 화면, 날짜 머리 포함)와 월별 투자수익(`#/monthly`) 연도 카드의 월 행에서 `고치기` 단추를 뺀다. 카드·행을 통째로 누르면 그 단추가 열던 고치기 시트가 열린다. 카드 안 썸네일(캡처 링크)은 누르면 그대로 캡처로 가고 시트는 열지 않는다. 누를 수 있는 단서로 오른쪽에 작은 `›`와 눌림·hover 면 색을 보인다. 접근성: 카드·행 자체는 역할·이름·탭 멈춤 없이 클릭만 받아(내용은 그대로 읽히고 `li`는 목록 항목, 썸네일 링크도 따로 닿는다), 키보드·화면낭독기는 머리 오른쪽 `›` 단추(진짜 `button`, 포커스 링)로 연다. 단추와 카드 클릭은 한 번만 연다. 단추 aria-label은 `2026년 12월 10일 (목) 시장 일지 고치기`·`2026년 12월 투자수익 고치기` 식. 눌림 처리는 웹 `components.js`의 `makePressable`·`pressChevron` 한 곳에서 하며, 같은 패턴의 다른 목록도 앞으로 이 통로를 쓴다. 월별 보기 달 카드의 월별 투자수익 줄(금액 단추)은 그대로. API·DB 그대로.

## 0.24.0 증권사 기준으로 맞추기 (앱 제보 58)

DB 8판: 새 표 `holding_baselines`(종목별 보유 기준점). 다른 표와 지난 거래는 바뀌지 않는다. 서버·웹 0.24.0, 서비스 워커 v64. 안드로이드 앱은 그대로.

- 제보 58(2026-12-10): 보유 수량은 증권사와 같은데 평균 단가가 다르다(일부 거래 단가 오류 추정). 거래를 고치지 않고 증권사 앱이 보여 주는 보유 수량·평균 단가를 그날의 "기준점"으로 적어 두면, 보유 추정이 그 값에서 이어 계산한다.
- 기준점: 종목(`instrument_key`, 종목 이름 열쇠)과 날짜마다 하나. 한 종목에 날짜가 다른 기준점이 여러 개 있을 수 있다. 같은 종목·같은 날짜로 다시 쓰면 바꾼다(`created_at`은 그대로).

### `GET /api/holdings/baselines`

세션 인증(기기 토큰은 안 됨). 쿼리 `instrument`(선택, 그 종목만). 종목 이름 → 날짜 오름차순.

```json
{"items": [{"instrument": "TIGER 200", "date": "2026-12-10", "quantity": 120, "avg_price": 35210.5,
            "cost": 4225260, "created_at": "2026-12-10T08:00:00Z", "updated_at": "2026-12-10T08:00:00Z"}]}
```

- `instrument`: 표시 이름(사진 종목 목록 → 거래의 첫 표기 → 보낸 표기 순, 거래와 같은 규칙). `cost`: `quantity × avg_price`를 원 단위로 반올림한 정수.

### `PUT /api/holdings/baselines`

세션 인증. 본문 `{"instrument": "TIGER 200", "date": "2026-12-10", "quantity": 120, "avg_price": 35210.5}` → 200, 위 항목 하나.

- `instrument`: 빈칸이 아닌 글자(거래 종목과 같은 길이 제한). `date`: `YYYY-MM-DD`. `quantity`: 0 이상 정수. `avg_price`: 0 이상 숫자, 소수 둘째 자리까지. `quantity > 0`이면 `avg_price > 0`이어야 한다. 다른 항목은 받지 않는다.
- 오류는 422 `{"detail", "field"}`(`field`는 `instrument`·`date`·`quantity`·`avg_price`, 본문 꼴이 틀리면 `null`).

### `DELETE /api/holdings/baselines?instrument=TIGER%20200&date=2026-12-10`

세션 인증. → `{"ok": true}`. 없으면 404 `{"detail": "보유 기준점을 찾을 수 없습니다."}`. `instrument`·`date`가 없거나 틀리면 422.

### 보유 계산(`GET /api/holdings`, `GET /api/instruments/map`)

- 종목마다 거래를 날짜 순으로 이동평균 계산하다가, 기준점 날짜의 거래까지 모두 반영한 뒤 수량을 기준점 `quantity`로, 원가를 `quantity × avg_price`로 덮는다. 그 뒤 거래는 그 값에서 이동평균으로 이어 간다. 기준점이 여럿이면 날짜 순으로 차례로 덮는다. `as_of`(지도는 `to`)보다 늦은 기준점은 쓰지 않는다.
- 덮을 때 그때까지의 `issues`(`missing_quantity`·`missing_price`·`sell_exceeds_buy`)는 지운다. 기준점 뒤 거래에서 생긴 사유는 그대로 적는다.
- 거래가 없는 종목에 기준점만 있으면 그 기준점으로 항목을 만든다(`buy_quantity`·`sell_quantity` 0, `first_date`·`last_date`는 기준점 날짜).
- 항목에 `adjusted_at`(가장 최근에 덮은 기준점 날짜, 없으면 `null`)을 더한다. `buy_quantity`·`sell_quantity`·`first_date`·`last_date`는 거래 그대로. 범위(`scope`)와 상관없이 기준점은 쓴다.
- 거래별 실현손익(`realized_pnl`), 통계, 달력, 대시보드 손익은 바뀌지 않는다.

### 웹

- 보유 추정 종목 카드(대시보드 보유)와 종목 지도의 종목 상세에서 같은 시트 "증권사 기준으로 맞추기"를 연다: 날짜(기본 오늘), 보유 수량, 평균 단가(원). 지금 추정 값이 미리 채워진다.
- 맞춘 종목에는 "증권사 기준 맞춤 (날짜)"를 보이고, "맞춤 지우기"로 가장 최근 기준점을 지운다(확인 후). 옛 서버(경로 없음)면 저장할 때 업데이트 안내를 보인다.

## 0.24.1 달력 옆으로 밀어 넘기기 (앱 제보 60)

- 서버·API 변경 없음. 서비스 워커 캐시 `moa-shell-v65`.
- 달력 화면의 판을 손가락으로 옆으로 밀면 ‹ › 단추와 같은 이전·다음 기간으로 넘어간다.
  - 일: 이전·다음 달. 월: 이전·다음 해. 년: 이전·다음 10년. 누적: 기간 이동이 없어 밀기도 없음.
  - 왼쪽으로 밀면 다음, 오른쪽으로 밀면 이전. 단추가 막힌 쪽(범위 끝)은 넘어가지 않는다.
- 판은 손가락을 따라 움직이고, 놓았을 때 판 너비의 18%(최소 48px) 이상 밀었거나 24px 이상을 빠르게 튕기면 옆으로 미끄러져 넘어간다. 아니면 제자리로 돌아온다.
- 가로로 더 많이 움직일 때만 밀기로 본다. 세로로 움직이면 페이지 스크롤 그대로, 날짜 칸 누르기도 그대로. 화면 가장자리 24px 안에서 시작한 밀기, 두 손가락, 마우스 끌기는 무시한다.
- 움직임 줄이기(prefers-reduced-motion)를 켜면 판이 따라 움직이지 않고 바로 넘어간다.
- ‹ ›·오늘 단추와 일·월·년·누적 단추는 그대로 둔다. 예전(F15) 판 밀기로 단계(일→월→년)를 바꾸던 동작은 이 기간 넘기기로 바뀌었다. 단계는 단추로만 바꾼다.
- 터치 화면에서 달력을 처음 열 때 한 번만 "옆으로 밀어서 이전·다음으로 넘길 수 있어요" 알림을 띄운다(기기 저장 `moa-swipe-hint`).
- 공통 도우미 `attachSwipe`(web/components.js)로 만들었다. 날짜 상세의 이전·다음 날, 홈·배당금·시장 일지 월별의 기간 이동 등 다른 ‹ › 화면에는 이번에 붙이지 않았다.

## 0.24.2 달력 일요일·공휴일 빨강, 토요일 파랑 (앱 제보 62)

- 서버·API 변경 없음. 서비스 워커 캐시 `moa-shell-v66`(새 파일 `/static/holidays.js`를 미리 받아 둔다).
- 공통 도우미 `web/holidays.js` 하나로 날짜 색을 정한다.
  - `holidayName('YYYY-MM-DD')`: 공휴일 이름(예: "추석", "대체공휴일") 또는 null.
  - `dayTone(date)`: 'holiday' | 'sun' | 'sat' | null. 공휴일이 먼저다(토요일 공휴일도 빨강).
  - `dayToneClass(date)`: 'is-holiday' | 'is-sun' | 'is-sat' | null.
- 공휴일 표는 외부 의존성 없이 web 쪽 정적 표다: 2015~2027년 관공서 공휴일(설·추석 연휴, 부처님오신날, 대체공휴일, 선거일·임시공휴일 확정분, 2026년부터 노동절·제헌절). 출처는 매년 6월 나오는 다음 해 「월력요항」과 정부 임시공휴일 발표이고, 해마다 한 해씩 더한다. 표에 없는 해는 일요일·토요일 색만 쓴다.
- 적용 화면:
  - 달력 일 보기 월 격자의 날짜 숫자. 일요일·공휴일 빨강, 토요일 파랑. 오늘 동그라미가 겹치면 동그라미를 그 색으로 칠하고 숫자는 바탕색.
  - 요일 머리(일·토): 날짜 숫자와 같은 클래스·색.
  - 날짜 상세 제목(‹ 2026년 12월 25일 (금) ›): 같은 색, 공휴일이면 제목 아래 작은 글씨로 이름.
  - 공휴일 날짜 칸은 접근성 이름과 title에 공휴일 이름이 들어간다(예: "2026년 9월 25일 (금), 추석, …").
- 색은 손익 숫자와 같은 빨강(`--up`)·파랑(`--down`) 토큰이다. 거래 손익 숫자(+빨강/−파랑)는 그대로이고 날짜 숫자만 바뀐다.
- 기록 시트·거래 목록 기간 등의 날짜 고르기는 기기 기본 날짜 입력(input type=date)이라 앱이 색을 칠하지 않는다. 월·년 고르기 판은 날짜 숫자가 없어 대상이 아니다.

## 0.24.3 보유 카드 기록 줄 나누기·상태 표시 회색 (앱 제보 63·64)

- 서버·API 변경 없음. 서비스 워커 캐시 `moa-shell-v67`.
- 보유 추정 종목 카드의 기록 줄을 두 줄로 나눈다: 첫 줄 "기록: 매수 N주 · 매도 M주", 그 아래 줄에 기간("YYYY-MM-DD ~ YYYY-MM-DD", 하루면 그 날짜). 종목 지도 상세에는 이 기록 줄이 없다.
- 상태 표시(무엇인지 알려 주기만 하고 누를 수 없는 표시)는 공통 도우미 `statusBadge(text)`(web/components.js, 클래스 `badge badge-status`) 하나로 그리고 중립 회색(`--fill` 바탕, `--text-2` 글자)이다. 강조색(파랑 `--accent`)은 누르는 단추에만 쓴다.
  - 거래 목록 줄과 거래 수정 시트의 "자동 인식"(예전 파랑).
  - 보유 추정 카드·종목 지도 상세의 "증권사 기준 맞춤 (날짜)"(예전 파랑 바탕 상자). 옆 "맞춤 지우기"는 회색 밑줄 글자 단추로 그대로 둔다.
  - 캡처 카드의 "인식 중…"(예전 파랑).
- 경고 표시("확인 전", "인식 실패", "값이 다른 같은 날 거래 있음")는 주의가 필요해 노랑 그대로, 매수·매도 표시는 빨강·파랑 그대로, 배당 "이자" 표시도 그대로다. 제보 화면의 상태 표시(진행 중·GitHub 번호 등)는 이번에 바꾸지 않았다.

## 0.24.4 홈 ETF·개별주 매수금액 합계, 홈 노란 확인 상자 빼기 (앱 제보 65)

- 서버·API 변경 없음. 서비스 워커 캐시 `moa-shell-v68`.
- 홈 요약 카드의 "거래 내역" 단추 바로 아래에 "보유 매수금액" 카드를 둔다(토스증권 자산 요약처럼 라벨 왼쪽·금액 오른쪽).
  - "ETF 매수금액 합계", "개별주 매수금액 합계" 두 줄과 그 아래 "합계" 한 줄.
  - 값은 지금 보유 중인(수량 > 0) 종목의 원가(이동평균 수량×평균 단가, 증권사 기준 맞춤 반영)를 개별주·ETF로 나눠 더한 것이다. 팔면 줄고 사면 는다. 기간 칩과 상관없이 오늘 기준이며, 홈의 집계 범위(전체·확인된 것만)는 따른다.
  - 계산을 새로 하지 않는다: 종목 지도 `GET /api/instruments/map`(from·to 없이, scope는 홈과 같게)의 `quantity`·`cost`·`category`를 그대로 더한다. 보유 추정·종목 지도와 같은 `ledger_stats.positions`, 같은 개별주·ETF 구분(F23)이다.
  - 원가를 모르는 보유 종목(`cost` null)은 합계에서 빼고 "원가를 모르는 종목 N개는 빠졌습니다"로 알린다. 그 구분의 보유 종목이 모두 원가를 모르면 금액은 "—".
  - 카드를 누르면 홈 "보유" 보기(보유 추정)로 간다. 보유 종목이 없거나, 지도 응답에 `category`가 없거나(옛 서버), 불러오지 못하면 카드를 숨긴다.
- 홈의 노란 확인 상자("자동 인식 등 확인 전 거래 N건이 합계에 들어 있습니다 / 값이 다른 같은 날 거래 N건을 확인해 주세요" · 확인된 것만 보기 · 확인하기)를 홈에서 뺀다.
  - 같은 상자를 거래 내역 화면(#/trades) 목록 위로 옮긴다(한 통로). 수는 전체 기간 대시보드 합계(`totals.unconfirmed`·`totals.conflicts`)이고, "확인하기"는 확인 화면(#/review), "확인된 것만 보기"는 거래 내역의 확인 상태 거르기(status=confirmed)다. 이미 확인된 것만 보고 있으면 상자를 보이지 않는다.
  - 홈을 "확인된 것만"(scope=confirmed)으로 연 경우의 안내와 "전체 보기"는 그대로 둔다. 거래 줄의 "값이 다른 같은 날 거래 있음" 표시와 올리기 요약 안내도 그대로다.

## 0.24.5 증권사 원가로 보유 맞추기 (앱 제보 66, 2026-12-10)

- `PUT /api/holdings/baselines`: `instrument`, `date`, `quantity`와 함께 `avg_price` 또는 `cost` 중 정확히 하나를 보낸다. 기존 `avg_price` 요청과 응답 항목은 유지한다.
- `cost`: 원 단위 0 이상 정수(문자열·불리언·소수 불가). 수량이 있으면 원가도 양수여야 하고, 수량이 0이면 원가도 0이어야 한다. 원가 입력 예: `{"instrument":"가상종목","date":"2026-01-06","quantity":3,"cost":100}`.
- 원가 입력은 합계를 그대로 저장한다. 응답 `cost`는 입력한 정수이며 `avg_price`는 `cost / quantity`(수량 0이면 0)다. 보유 추정·종목 지도 평균 단가는 기존처럼 원 단위 반올림한다. 평균 단가로 원가를 역산하거나 중간 반올림하지 않는다. 이후 매수·매도는 정확한 원가에서 기존 이동평균법으로 이어 계산한다.
- 기존 행과 평균 단가 입력은 `quantity × avg_price`를 그대로 사용한다. 같은 날짜에 평균 단가로 다시 맞추면 저장된 원가를 지우고 기존 방식으로 바꾼다. 삭제하면 거래 기반 계산으로 돌아간다. 홈 보유 매수금액 합계도 종목 지도의 `cost`를 더하므로 입력한 원가가 반영된다.
- 검증 오류는 기존 422 `{"detail","field"}`이며 `field`에 `cost`가 추가된다. 둘 다 보내거나 모두 생략하면 `field: null`. 단, 수량·평균 단가·원가 또는 수량×평균 단가가 `10^13` 이상인 거대값은 400 `{"detail":"한국어 문장"}`으로 거절한다(정수 자릿수가 매우 커도 500을 내지 않는다).
- DB 9판: `holding_baselines.cost INTEGER`(nullable) 추가. 기존 행은 `NULL`을 유지하며 다른 자료는 바꾸지 않는다. 기존 이주와 같은 트랜잭션에서 수행한다.
- 같은 맞추기 시트에서 `평균 단가` / `원가(매입금액)` 세그먼트로 선택한다. 선택한 값 하나만 입력하고 다른 값은 자동 계산 미리보기로 보인다. 원가 입력 시 평균 단가는 원 단위 반올림 미리보기다. 전환 전 입력은 보존하며 수량 변경 시 미리보기를 갱신한다.
- 홈 보유 추정·종목 지도 상세의 원가 줄을 누르면 같은 시트가 원가 모드로 열린다. 기존 맞추기 단추는 평균 단가 모드로 열린다. 현재 수량·원가를 미리 채우되 값을 모르면 빈칸으로 둔다. 별도 수정 화면은 만들지 않는다.
- 서버·웹 버전 `0.24.5`, 서비스 워커 캐시 `moa-shell-v69`. 안드로이드 변경 없음.

## 0.24.6 홈 보유 매수금액 카드 머리 이동 글씨 숨기기 (앱 제보 68, 2026-12-10)

- 화면만 변경한다. 서버·API·보유 원가 계산은 바꾸지 않는다.
- 홈 "보유 매수금액" 카드 머리에는 제목만 보인다. 오른쪽의 보유 보기 이동 글씨와 화살표는 표시하지 않는다.
- 카드 전체를 누르면 기존과 같은 홈 "보유" 보기로 이동한다. 고른 기간·집계 범위를 유지하고 기존 공통 `makePressable` 도우미를 사용한다.
- 카드 전체를 덮는 글씨 없는 기본 HTML 링크 하나를 두고 접근성 이름은 "보유 추정 보기"로 한다. Tab으로 초점을 옮기고 Enter로 이동할 수 있으며 초점 테두리와 44px 이상 조작 영역을 유지한다. 카드 제목·금액·안내는 화면낭독기에 계속 읽힌다.
- 다른 카드 머리의 공통 `card-head-link`는 그대로 둔다. 라이트·다크 테마를 지원한다.
- 서버·웹 버전 `0.24.6`, 서비스 워커 캐시 `moa-shell-v70`. 안드로이드 변경 없음.

## 0.24.7 보유 항목 기준선 정렬·계산에서 빠진 거래 날짜 (앱 제보 69·70, 2026-12-10)

- 화면만 변경한다. 서버·API·보유 계산은 바꾸지 않는다. 버전 `0.24.7`, 서비스 워커 캐시 `moa-shell-v71`.
- 보유 카드의 수량·평균 단가·원가와 원가 수정 글씨를 공통 `holding-metric` 클래스로 기준선 정렬한다. 360px에서 항목이 다음 줄로 넘어가도 라벨·값·수정 글씨의 기준선과 줄 높이를 유지한다. 종목 지도 상세의 같은 항목에도 적용하며 원가 수정 조작 영역은 44px 이상이다.
- 보유 추정·종목 지도의 종목 없는 거래 안내는 공통 `excludedTradesNote` 도우미 하나로 만든다. 안내 전체가 `tradesHash({no_instrument:true, ...조건})`로 가는 기본 링크이며 날짜 아래까지 누를 수 있다(44px 이상, Tab·Enter·초점 테두리 지원).
- 제외된 거래가 있을 때만 `GET /api/trades?no_instrument=1&limit=5`로 최신 거래 최대 5건의 날짜를 읽어 `YYYY-MM-DD (요일)`로 안내 아래에 나열한다. 같은 날짜의 거래도 각각 표시하며, 남은 거래는 `외 N건`으로 쓴다. 날짜는 기존 `formatDateWeekday`를 사용한다.
- 보유 추정은 기간 제한 없이 현재 집계 범위에 맞춰 조회·이동한다(`scope=confirmed`이면 `status=confirmed`). 종목 지도는 고른 시작·종료일과 확인 범위를 조회·이동에 함께 적용한다. 개별주·ETF 구분은 종목 없는 거래에 적용하지 않는다.
- 날짜를 읽는 동안은 불러오는 중 안내, 실패하거나 유효한 날짜가 없으면 거래 내역에서 확인하라는 안내를 보인다. 제외 건수와 거래 내역 이동 링크는 유지한다. 제외 건수가 0이면 안내·추가 조회가 없다. 라이트·다크 테마를 지원한다.

## 0.24.8 배당금·이자 행의 중복 종류 배지 제거 (앱 제보 71, 2026-12-10)

- 화면만 변경한다. 서버·API·금액 계산은 바꾸지 않는다. 버전 `0.24.8`, 서비스 워커 캐시 `moa-shell-v72`.
- 공통 `dividendRow`에서 왼쪽 종류 아바타와 중복되는 이름 옆 종류 알약 배지를 표시하지 않는다. 이자 목록의 초록 종류 배지도 이 규칙을 따른다. 같은 도우미를 쓰는 배당금 목록·종목 상세 등에도 함께 적용한다.
- 왼쪽 아바타, 계좌·종목 이름, 날짜·수량·메모, 금액·색과 "받은 이자"·"받은 배당금" 설명, 누르면 수정하는 동작은 유지한다. 자동 인식 등 다른 의미의 배지는 바꾸지 않는다.

## 0.24.9 하단 생성 버튼 오른쪽 끝·사진 보기 화면 맞춤 (사용자 직접 요청, 2026-12-11)

- 화면만 변경한다. 서버·API 변경 없음. 버전 `0.24.9`, 서비스 워커 캐시 `moa-shell-v73`.
- 공통 하단 메뉴를 "홈 · 달력 · 종목 · +" 순서로 배치한다. 세 탐색 탭은 같은 너비로 나누고 생성(기록하기) 원형 버튼은 오른쪽 끝에 둔다. 버튼의 기존 52px 크기·강조색·기록 선택 시트 동작·남은 사진 배지는 유지한다.
- DOM 순서도 같은 순서로 바꾸어 Tab 순서와 화면낭독기의 읽기 순서를 맞춘다. 기존 접근성 이름·현재 탭 표시·이동 경로는 유지한다. 360·411px, 라이트·다크, 하단 제스처 안전영역을 지원한다. 넓은 화면도 같은 공통 메뉴를 사용한다.
- 공통 원본 사진 보기(`openViewer`)는 처음에 상단 조작 줄·하단 안전영역을 제외한 가로·세로 안에 원본 전체가 들어오는 화면 맞춤(contain)으로 연다. 캡처 상세·확인 화면 등 모든 호출처에 함께 적용한다.
- 확대는 +·두 번 탭/더블클릭·두 손가락 벌리기로만 한다. 한 번 누르기는 확대하지 않는다. −·두 손가락 오므리기는 화면 맞춤보다 작아지지 않으며, 맞춤 상태에서는 축소 단추를 비활성화한다. 기존 "화면 맞춤", "1.5배", "2배", "3배", "4배" 표시를 유지하고 두 손가락 조작 중에는 배율을 표시한다(맞춤을 100%로 표시하지 않는다).
- 맞춤 상태에서 사진 로딩 완료·회전·창 크기 변경이 발생하면 다시 맞춘다. 확대 상태의 사진은 밀어서 볼 수 있고 두 번 탭/더블클릭으로 맞춤으로 돌아온다. 닫기·초점 복귀·종목/정보 수정 진입점은 유지한다.

## Android 0.21.0 햅틱 진동 권한 (사용자 요청, 2026-12-11)

- Android 앱은 `versionName 0.21.0`, `versionCode 10`이며 웹 0.25.0의 햅틱 설정과 짝을 이룬다. 서버 API는 바뀌지 않는다.
- 웹의 `navigator.vibrate()`로 짧은 햅틱 진동을 낼 수 있도록 매니페스트에 `android.permission.VIBRATE`만 추가한다. 설치 때 자동 허용되는 일반 권한이며 별도 권한 창은 없다. 이 권한이 없으면 진동만 나지 않는다.
- JavaScript 다리(`addJavascriptInterface` 등)는 추가하지 않으며 기존 WebView 보안 계약(A-9)을 유지한다.

## 0.25.0 / Android 0.21.0 일시키기 (사용자 요청, 2026-12-11)

- 서버·웹 판은 `0.25.0`, Android 앱은 `0.21.0 / versionCode 10`이다. 웹 파일을 변경하지 않으면 서비스 워커 캐시는 바꾸지 않는다.
- `POST /api/issues/wake`: 본문 없이 제보 확인을 요청한다. 로그인 세션과 기기 토큰을 모두 허용하며, CSRF·출처 검사는 기존 규칙을 따른다. 미인증·잘못된 토큰은 401, 세션을 사용한 허용되지 않은 출처의 쓰기는 403이다. 오류는 기존 `{"detail":"한국어 문장"}` 형식이다.
- 수락하면 200 `{"accepted":true,"requested_at":"ISO8601 UTC"}`를 반환하며 `<data>/wake.json`에 `{"seq":정수,"requested_at":"ISO8601 UTC"}`만 기록한다. 최초 순번은 1이고 수락할 때마다 1씩 증가한다. 임시 파일을 쓴 뒤 replace하여 원자적으로 교체하며, 동시 요청도 한 번만 수락한다. 제보 내용·개인정보는 넣지 않는다.
- 마지막 수락 후 60초 미만이면 순번·파일을 바꾸지 않고 200 `{"accepted":false,"requested_at":"직전 수락 시각"}`를 반환한다. 정확히 60초가 되면 다시 수락할 수 있다. 세션·기기와 서버 재시작을 가로질러 같은 파일의 제한을 적용한다.
- 앱 윗줄 상태에서 올릴 앱이 0개인 경우의 `올릴 앱을 고르세요`만 빈 문자열로 바꾸며, 다른 상태 문구의 우선순위·표시는 유지한다. 설정 아이콘 바로 왼쪽에 강조색의 작은 텍스트 버튼 `일시키기`를 두며 터치 영역은 48dp 이상, 접근성 설명은 `제보 바로 확인 요청`이다. 연결되지 않은 상태에서는 숨긴다.
- 버튼은 백그라운드에서 기기 토큰으로 위 API를 호출하고, 누를 때 `Vibrator`로 20ms 진동한다(진동 실패는 무시). 수락 시 `제보 확인을 요청했습니다. 곧 처리를 시작합니다`, 중복 제한 시 `방금 요청했습니다. 잠시 뒤 다시 눌러 주세요`, 오류 시 `요청하지 못했습니다. 연결을 확인해 주세요`를 Toast로 보인다. JavaScript 다리는 추가하지 않는다.
- 버튼 폭은 88dp로 고정한다. 누르면 글자 대신 벡터 톱니바퀴가 한 바퀴 0.5초 속도로 회전한다(0.6초 이하). 최소 3초 동안 표시하고 응답이 더 늦으면 응답까지, 최대 10초까지만 표시한다. 이 동안 버튼을 비활성화하며, 완료·시간 초과 후 원래 글자와 누를 수 있는 상태로 복귀한다. 시간 초과는 위 오류 Toast로 알리며, 뒤늦은 응답으로 안내를 바꾸지 않는다. 사용자 정정에 따라 애니메이션 줄이기 설정 분기 없이 항상 움직이는 그림을 사용한다. 외부 이미지·라이브러리는 추가하지 않는다.
- 노트북에서 순번을 읽어 총괄을 깨우는 감시 스크립트는 총괄 담당이며 서버·앱에 포함하지 않는다.

## 0.25.0 햅틱 설정

- 웹 화면만 변경하며 새 API는 추가하지 않는다. 서비스 워커 캐시 `moa-shell-v74`. VERSION 변경은 백엔드 작업에서 함께 처리한다.
- 설정에 `햅틱(진동)` 스위치와 `누를 때 짧게 진동합니다. 앱 0.21.0 이상에서 동작` 설명을 둔다. 기본은 켜짐이며 기기 저장소 `moa.haptics`에 `on` / `off`로 저장한다. 저장소를 사용할 수 없으면 이번 방문에만 적용한다. 스위치는 키보드·화면낭독기를 지원하고 조작 영역은 44px 이상이다.
- 모든 웹 진동은 `web/components.js`의 공통 `vibrate(ms)`만 거친다. 꺼짐이면 패턴과 관계없이 호출하지 않으며, 진동 API가 없거나 호출이 실패하면 조용히 넘어간다. 켜는 순간에는 12ms 한 번 진동한다.
- 하단 메뉴·생성 단추, 세그먼트·기간 전환 단추, 저장 성공, 삭제 확인, 캡처 길게 누르기에는 10~15ms 한 번, 사용자 동작 실패·경고에는 `[15,60,15]` 두 번 진동한다. 기존 확인 동작의 진동은 유지하고 같은 동작에 성공 진동을 중복하지 않는다.
- 스크롤·손가락 이동·백그라운드 조회·자동 갱신에는 진동하지 않는다. 밀기 동작에는 진동하지 않는다. 기존에 없는 당겨서 새로고침 동작은 새로 추가하지 않는다.

## 0.26.0 실현손익 옆 수익률 (앱 제보 75)

- 버전 `0.26.0`, 서비스 워커 캐시 `moa-shell-v75`. 수익률은 저장하지 않는 읽기 전용 계산값이다. DB·거래 쓰기 필드·CSV·캡처 인식 규칙은 바꾸지 않는다.
- 모든 Trade 응답(생성·수정·목록·근거 캡처별 목록·대시보드 최근 거래)에 `return_rate`를 추가한다. 매도이고 금액과 실현손익이 모두 있을 때 `실현손익 ÷ (금액 − 실현손익)`으로 계산한다. 기준금액이 0 이하이거나 필요한 값이 없거나 매수이면 `null`. 비율은 기존 통계처럼 소수 넷째 자리까지 0.5를 0에서 먼 쪽으로 반올림한다.
- 대시보드 `by_instrument`에도 `return_rate`를 추가한다. 기간·scope 안에서 금액과 실현손익이 모두 있는 매도만으로 `Σ손익 ÷ Σ(금액 − 손익)`을 계산한다. 기존 통계 `by_instrument`·지도와 같은 공통 계산 함수를 사용하며, 거래별 수익률을 평균 내지 않는다. 합계 손익에는 기존처럼 금액 없는 매도의 손익도 포함하지만 수익률 계산에서는 제외한다.
- 거래 카드·수정 시트·캡처 확인 및 충돌 비교·종목 상세 누적 실현손익·종목별 손익·지도 상세와 표는 공통 표시 helper를 사용한다. 예: `+120원 (+12.00%)`. 소수 둘째 자리까지, 금액과 같은 손익 색·부호로 표시한다. 수익률이 `null`이면 괄호를 생략하고 손익도 없으면 `—`만 표시한다. 종목별 통계·지도 상세·표의 별도 수익률 줄/열은 중복되지 않게 합친다. 다른 통계 비율·배당금 합산 손익에는 거래 수익률을 붙이지 않는다.
- 인식된 매도도 저장된 금액·손익에서 계산하여 같은 미리보기·확인 화면으로 보여 준다. OCR에서 수익률을 별도로 저장하거나 기존 손익 검산을 완화하지 않는다.
- 거래 입력·수정 시트의 매도 손익 옆에 금액·손익에 따른 수익률을 실시간 표시하고, 선택적인 `수익률로 손익 입력(%)` 보조칸을 둔다. 입력하면 `손익 = 금액 × r / (1+r)`을 원 단위로 반올림(음수의 정확한 반도 0에서 먼 쪽)하여 기존 손익 칸과 이익/손실 선택에 채운다. `r`은 백분율을 100으로 나눈 값이다. 저장은 기존 금액·손익만 한다.
- 보조칸을 사용하는 동안 금액을 바꾸면 손익도 다시 계산한다. 손익이나 부호를 직접 고치면 보조칸을 비우고 직접 입력값을 우선한다. 보조칸이 비어 있으면 기존 손익을 바꾸지 않는다. 금액이 양수가 아니거나, 수익률이 숫자가 아니거나 -100% 이하이거나, 계산한 손익의 절댓값이 10조 이상이거나, 반올림 뒤 기준금액이 0 이하이면 적용·저장하지 않고 칸 옆에 안내한다. 보조칸은 최대 소수 6자리와 부호를 허용한다. 매수에는 보조칸을 보이지 않는다. 360·411px·라이트·다크·키보드·aria를 지원한다.

## 0.27.0 매매 노트 (앱 제보 76)

- 버전 `0.27.0`, 서비스 워커 캐시 `moa-shell-v76`(새 `/static/view-notes.js` 포함). 날짜·거래와 연결하지 않는 매매 원칙·전략 메모장이다. 기존 시장 일지·거래 메모·손익 계산은 바꾸지 않는다. 기존 자료 공간을 함께 관리하는 로그인 사용자에게만 열리며 기기 토큰에는 열리지 않는다.
- DB 10판: `notes(id, title, body, color, pinned, created_at, updated_at)` 표와 정렬 색인 추가. 기존 계정·세션·캡처·거래 등은 그대로 유지하고 판 올리기는 기존 트랜잭션 안에서 수행한다. `id`는 서버가 만든 UUID, 시각은 기존 UTC ISO 형식이다. 전체 백업 zip의 DB 사본에 노트도 들어간다. 거래 CSV의 열과 내용은 그대로다.
- `GET /api/notes` → `{items: [Note], total}`. `pinned` 내림차순(고정 먼저), `updated_at` 내림차순, 시각이 같으면 `id` 내림차순. `q`는 제목·본문의 부분 문자열 검색으로 NFC·대소문자를 무시하고 앞뒤 공백을 제거한다. `%`·`_`도 글자 그대로 찾으며 최대 200자다. `limit` 기본 100, 1~500; `offset` 기본 0, 0~2^62. total은 검색 조건에 맞는 전체 건수, 검색·쪽 나누기에도 정렬은 같다.
- `GET /api/notes/{id}` → Note. `POST /api/notes` → 새 Note(200), `PATCH /api/notes/{id}` → 바뀐 Note(200, 빠진 필드는 유지, 빈 객체는 변경 없음), `DELETE /api/notes/{id}` → `{ok:true}`(200). 없는 id는 모두 404 `{"detail":"매매 노트를 찾을 수 없습니다."}`. Note는 위 7개 필드만 담으며 pinned는 JSON 불리언이다.
- 쓰기 본문은 `title`, `body`, `color`, `pinned`만 받는다. 제목은 필수 문자열, NFC·앞뒤 공백 제거 후 1~120자이며 공백 제거 전에도 줄바꿈·C0·DEL·C1 제어 문자는 불가. 본문은 문자열 최대 20,000자, 기본 빈 문자열, NFC·줄바꿈 LF 정규화(여러 줄·들여쓰기·빈 줄 유지) 후 LF·탭 외의 C0·DEL·C1 제어 문자와 짝 없는 서로게이트는 거절한다. 색상은 `default|red|orange|yellow|green|blue|purple|pink`(기본 default), pinned는 엄격한 불리언(기본 false). 알 수 없는 필드·잘못된 JSON·타입·길이·색상은 422 `{"detail":"한국어 문장","field":"title|body|color|pinned 또는 null"}`. 목록 쿼리 검증 오류는 기존처럼 422 `{detail}`이다. 다른 오류·인증·Origin·본문 크기 보호는 기존 규칙을 따른다.
- `#/notes`는 홈 하위 화면(`TAB_OF.home`)이다. 뒤로·제목 `매매 노트`, 제목·본문 검색, `새 노트` 단추, 노트 카드 목록·더 보기를 둔다. 카드는 2열, 400px 미만에서는 1열이며 색상별 연한 바탕·제목·본문 4줄 미리보기·수정일·고정 핀을 보인다. 전체 카드를 Tab·Enter·Space로 열 수 있고 누르는 영역·색 선택·고정 스위치는 44px 이상이다. 360·411px, 라이트·다크, 긴 본문과 안전한 텍스트 출력을 지원한다.
- 공통 `openModal`·`confirmDialog`·초점 도우미로 편집 시트를 만든다. 제목, 자동 높이 본문, 이름·선택 상태가 읽히는 8색 동그라미, `상단에 고정` 스위치, 저장·취소·삭제 확인을 둔다. 빈 제목·길이 오류는 해당 칸으로 안내한다. 저장 실패 시 초안 유지, 중복 저장 방지, 미저장 변경이 있으면 닫기 전에 확인한다. 성공·실패·삭제 확인은 기존 공통 햅틱 설정을 따른다.
- 비어 있을 때 `나만의 매매 원칙을 적어 보세요`와 `손절 기준이나 매수 전 확인할 일을 정리해 보세요.` 같은 안내를 보인다. 예시는 저장된 노트로 만들지 않는다. 검색 결과가 없을 때는 노트가 없다는 안내와 구분한다. 홈 하위 화면 목록의 시장 일지 다음에 `매매 노트` 링크 하나, 기록하기(+) 선택지에 노트 작성 하나, 도움말에 안내·이동 링크를 더한다.

## 0.27.1 하단 노트 탭 (앱 제보 77)

- 화면만 변경한다. 버전 `0.27.1`, 서비스 워커 캐시 `moa-shell-v77`. API·DB·노트 저장 규칙은 그대로다.
- 공통 하단 메뉴의 DOM·Tab 순서는 `홈 · 달력 · 노트 · 종목 · +`. 노트는 기존 notebook 아이콘과 `노트` 라벨을 쓰며 `#/notes`로 간다. 네 탐색 탭은 같은 너비, 오른쪽 생성 단추는 기존 52px 크기·색·선택 시트 동작을 유지한다. 360·411px·라이트·다크·하단 안전영역에서 겹치거나 라벨이 잘리지 않고 조작 영역은 44px 이상이다. 넓은 화면도 같은 메뉴를 쓴다.
- `notes`는 기존 홈 하위 화면에서 독립 탭으로 바뀐다. 다른 탭과 같은 선택 표시(`aria-current`), 마지막 방문 주소 기억·다시 누르면 탭 처음으로, 화면 전환·브라우저 뒤로가기·공통 햅틱을 사용한다. 노트의 홈 복귀용 뒤로 단추는 일반 탭 화면과 같은 머리글로 바꾼다. 편집 시트의 뒤로가기·초안 보존은 그대로다.
- 홈의 시장 일지 아래 `매매 노트` 줄과 기록하기(+)의 노트 작성 선택지는 유지한다. 도움말의 기본 이동 경로에 노트 탭을 안내한다.
