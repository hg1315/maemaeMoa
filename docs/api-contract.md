# 1~3단계 구현 계약 (Claude 팀 재구현판)

범위: 본인만 쓰는 단일 소유자 로컬 앱. Python FastAPI + SQLite + Pillow, 빌드 없는 HTML/CSS/JS를 같은 출처에서 제공한다. AI·OCR 연동, 거래 원장, 손익 계산, 로고, NAS·Vercel 배포는 범위 밖이다. 화면 문구는 모두 한국어. 날짜 값은 달력 날짜이며 UTC 자정으로 변환하지 않는다.

이 문서는 Codex 팀의 1차 구현과 리뷰(R2)에서 드러난 문제를 반영해 다시 쓴 것이다. 1차 계약과 달라진 부분은 "1차 대비 변경" 절에 모았다.

## HTTP 공통

- 성공 본문은 아래에 적은 JSON. 오류는 항상 `{"detail": "한국어 설명 문장"}` (문자열 하나). FastAPI 기본 검증 오류 배열도 이 형태로 바꾼다. 내부 경로·스택·SQL은 노출하지 않는다.
- 상태 코드: 검증 실패 422, 미로그인 401, Origin 불일치 403, 없음 404, 이미 설정됨 409, 파일·배치 크기 초과 413, 지원하지 않는 이미지 415, 로그인 시도 제한 429.
- 세션: 같은 출처 쿠키 `moa_session`, HttpOnly, SameSite=Strict, Path=/, 14일. `MOA_SECURE_COOKIE=1`이면 Secure. 서버에는 토큰 해시만 저장한다.
- 쓰기 요청(POST·PATCH·DELETE)은 `Origin` 헤더가 있으면 검사한다. 허용: Origin의 host[:port]가 요청 `Host` 헤더와 같을 때, 또는 `MOA_ALLOWED_ORIGINS`(쉼표 구분 전체 origin)에 있을 때. 스킴은 비교하지 않는다(HTTPS 종단 프록시 뒤에서 막히지 않게). CORS 헤더는 내보내지 않는다.
- `/api/` 응답은 기본 `Cache-Control: no-store`. 예외: 썸네일·원본 이미지는 `private, max-age=604800, immutable`(인증은 계속 필요).
- 모든 응답에 `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, `Content-Security-Policy: default-src 'self'; img-src 'self' blob: data:; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`.
- 인증이 필요한 경로: `/api/auth/status|setup|login`을 뺀 모든 `/api/*`.

## 엔드포인트

- `GET /api/auth/status` → `{setup_required:boolean, authenticated:boolean, username:string|null}`
- `POST /api/auth/setup` JSON `{username,password}` → `{username}` + 쿠키. 한 번만 가능(이후 409). username 2~40자(앞뒤 공백 제거), password 10~200자.
- `POST /api/auth/login` JSON `{username,password}` → `{username}` + 쿠키. 사용자명·비밀번호 어느 쪽이 틀려도 같은 401 문구. 같은 IP에서 10분 안에 10회 실패하면 429, 성공하면 해당 IP 실패 기록을 지운다.
- `POST /api/auth/logout` → `{ok:true}`, 세션 폐기, 쿠키 삭제.
- `GET /api/assets` → `{items:Asset[], total:number}`. 쿼리(빈 문자열은 무시):
  - `q`: filename·title·note·text·종목명·태그 부분 일치, 대소문자 무시. `%` `_`는 글자 그대로 취급.
  - `date`: 그 날짜에 해당하는 사진. `from`, `to`: 기간(양 끝 포함). `date_basis=record|upload`(기본 record). record 기준은 연결된 기록 날짜 중 **하나라도** 범위 안에 있어야 한다(양 끝에만 날짜가 있는 사진을 중간 기간에 포함하지 않는다). upload 기준은 `upload_date`(Asia/Seoul).
  - `instrument`, `tag`: 정규화 후 대소문자 무시 **정확 일치**.
  - `kind`, `side`: 열거값. `status`: `needs_review|confirmed|undated`(`undated`는 dates가 빈 사진).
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
- 열거값: kind `trade|holdings|profit|memo|other`(기본 other), side `buy|sell|none`(기본 none), status `needs_review|confirmed`(기본 needs_review).
- `dates`: 실제 존재하는 `YYYY-MM-DD`(ASCII 숫자만)만 허용, 중복 제거 후 **오름차순**으로 저장·반환. 최대 50개.
- `instruments`, `tags`: 각 이름을 유니코드 NFC로 정규화하고 앞뒤 공백 제거, 연속 공백은 하나로. 빈 이름 제거. 대소문자만 다른 이름은 같은 것으로 보고 먼저 저장된 표기를 유지한다("NAVER"가 있으면 "naver"는 "NAVER"로 연결). 사진당 각각 최대 30개, 이름 최대 60자.
- 길이 상한: title 200, note 5000, text 20000. 넘으면 422(자르지 않는다).
- `text`는 사용자가 직접 넣는 검색용 본문이다. OCR 결과인 것처럼 표시하지 않는다.
- `uploaded_at`은 UTC `Z` 표기, `upload_date`는 Asia/Seoul 달력 날짜.
- 파일명·파일 수정일에서 기록 날짜를 추측하지 않는다. 지어낸 숫자·손익을 어디에도 넣지 않는다.

## 파일 소유

| 담당 | 소유 | 비고 |
|---|---|---|
| Backend | `app/` | `app/main.py`가 `app`과 `create_app(data_dir=None)`을 제공. 경로는 pathlib로 저장소 기준, 데이터는 `MOA_DATA_DIR` 또는 `data/`. import만으로 데이터 폴더를 만들지 않는다. |
| Frontend | `web/index.html`, `web/app.js`, `web/styles.css` (필요하면 `web/` 안에 모듈 추가) | 프레임워크·CDN·원격 글꼴 없음. 인라인 script/style·`style=""` 속성 없음(CSP). 사용자 문자열은 textContent로만 넣는다. |
| Reviewer | `tests/`, `docs/review.md` | 표준 unittest + FastAPI TestClient. pytest 의존 없음. Pillow로 만든 이미지와 임시 폴더만 사용. |
| NAS | `docs/nas-deploy.md`, `deploy/` | 설계와 배포 파일 초안. NAS 접속·설정 변경은 하지 않는다. |
| Lead | 그 밖의 루트 파일, `docs/`, `tools/`, 통합 수정, Git | |

- 서로의 파일을 고치지 않는다. 계약이 틀렸거나 모호하면 추측으로 바꾸지 말고 보고에 적는다.
- 담당별 worktree와 브랜치: Frontend `..\maemae-moa-claude-worktrees\mobile` `work/mobile`, Backend `...\server` `work/server`, Reviewer `...\review` `work/review`, NAS `...\nas` `work/nas`. 자기 브랜치에만 커밋한다. `main` 병합은 Lead만 하고, 푸시·배포는 아무도 하지 않는다. Lead가 요청하면 `git merge main`으로 통합본을 받는다.
- 의존성은 `requirements.txt`에 이미 있는 것만 쓴다(fastapi, uvicorn, python-multipart, Pillow, httpx, tzdata). 추가가 필요하면 보고한다.
- 보안: 비밀번호는 scrypt 또는 PBKDF2 + 무작위 salt. 기본 계정·비밀번호 없음. 최초 계정 생성 요청이 동시에 와도 소유자는 한 명.

## 1차 대비 변경

1. 종목·태그 이름 정규화와 대소문자 무시 일치(1차는 "삼성전자"/"삼성 전자", "NAVER"/"naver"가 갈라졌다).
2. 이미지 응답은 비공개 캐시 허용(1차는 모두 no-store라 탭을 옮길 때마다 다시 받았다).
3. Origin 검사는 Host 비교 + 허용 목록(1차의 스킴 비교는 HTTPS 프록시 뒤에서 모든 쓰기를 막는다).
4. 오류 코드와 길이·개수 상한을 숫자로 확정(1차는 미지정이라 테스트가 400/422를 모두 허용했다).
5. `dates` 오름차순 고정, `GET /api/tags` 추가, `/api/instruments`에 `latest_date` 추가(종목별 화면의 최근 기록순 정렬용).
6. 화면 요구사항을 계약에 포함(아래).

## 화면 요구사항 (Frontend)

- 구성: 하단 탭 `날짜별 / 종목별 / 검색` + 어디서나 보이는 `+ 기록`. 넓은 화면에서는 사이드바. 로그인·최초 계정 생성 화면, 사진 상세, 미분류(날짜 없음·확인 필요) 보관함.
- 날짜별: 달력에 기록 있는 날 표시, 이전·다음 달, `오늘`, 기록일/업로드일 전환(전환하면 안내문도 함께 바뀐다). 처음 열면 오늘, 비어 있으면 최근 기록 날짜로 가는 버튼.
- 종목별: 이름 검색, 최근 기록순, 종목을 누르면 그 종목 사진을 날짜순으로.
- 검색: q + 기간·종목·태그·자료 유형·매수/매도·상태 필터. 종목·태그 입력은 기존 값 제안(datalist). 통계 타일을 누르면 이전 조건을 지우고 해당 조건만 적용.
- 상세: 원본 이미지를 보여 주고(숫자가 읽혀야 한다) 누르면 확대, 다운로드, 메타데이터 수정, 확인 처리, 삭제(확인 후).
- 업로드: 여러 장 선택, 장별 진행·오류·중복 안내("이미 등록된 사진입니다. 기존 정보를 유지했습니다."), 화면을 옮겨도 대기열 유지, 진행 중 다른 행의 입력이 닫히거나 포커스를 잃지 않는다, 401이 나도 대기열을 버리지 않고 다시 로그인 후 이어서 올린다. 빈 MIME 파일은 서버 판정에 맡긴다.
- 모바일: 360px 폭에서 가로 스크롤 없음, 조작 대상 최소 44px, 입력·선택·텍스트영역 글자 16px 이상(iOS 확대 방지), safe-area 여백. 날짜 추가는 `change` 즉시 반영이 아니라 명시적 `추가` 버튼으로.
- 날짜 문자열을 `new Date('YYYY-MM-DD')`로 해석하지 않는다(하루 밀림 방지).
- 없는 값을 0이나 가짜 숫자로 채우지 않는다. 손익·거래 금액 화면은 만들지 않는다.
