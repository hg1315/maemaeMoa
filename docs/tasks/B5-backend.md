# B5 — 전체 백업·비밀번호 변경·PWA 제공

- 담당: **Ledger (`claude-ledger`), 브랜치 `work/ledger`**(Backend가 자동 인식 B2·B4에 묶여 있어 Lead가 넘겼다). 선행: `git merge main`.
- 충돌 주의: Backend가 `work/server`에서 `app/config.py`, `database.py`, `library.py`, `main.py`, `metadata.py`, `runtime.py`, `uploads.py`를 고치는 중이다. 이 작업은 **새 파일 위주로**(`app/backup.py` 등) 하고, 위 파일들은 등록에 필요한 줄만 더한다. `app/auth.py`·`app/security.py`·`app/guard.py`는 Backend가 건드리지 않고 있다.
- 사용자에게 보이는 결과: 사용자가 "매매모아 완성시켜줘"라고 했다. 비슷한 매매일지 앱은 기기 저장·동기화로 기록을 잃지 않게 하고, 잠금과 홈 화면 아이콘이 있다. 이 앱은 사용자의 NAS에 금융 기록을 모으는 것이므로, 기록을 통째로 내려받아 둘 수 있어야 하고 비밀번호를 바꿀 수 있어야 한다.

## 할 일

계약 "통계·보유·내보내기"의 아래 항목. 수정 범위는 `app/`.

1. `GET /api/export/backup`: DB의 일관된 사본(SQLite 백업 API, WAL 중에도 안전하게)과 원본·썸네일을 zip으로. 큰 보관함에서도 메모리에 통째로 올리지 않게 임시 파일이나 스트리밍으로 만든다(대상 NAS는 RAM 2GB, 컨테이너 768MB 제한). 응답 뒤 임시 파일을 지운다. 인증 필요, `Cache-Control: no-store`.
2. `POST /api/auth/password`: 현재 비밀번호 확인, 새 비밀번호는 가입과 같은 규칙, 성공하면 다른 세션을 모두 끊고 지금 세션만 유지. 로그인 시도 제한(기존 guard)을 이 경로에도 적용한다.
3. PWA 제공: `/manifest.webmanifest`(`application/manifest+json`), `/sw.js`(`Service-Worker-Allowed: /`, `Cache-Control: no-cache`), 아이콘. 파일은 Frontend가 `web/`에 만든다(F5). 파일이 아직 없으면 404가 나게 두고, 생기면 바로 제공되게 한다. CSP에 `manifest-src 'self'`, `worker-src 'self'`를 더한다.
4. `/api/`와 `/media/` 응답에 `Cache-Control: no-store`(또는 `private, no-store`)가 붙어 있는지 확인하고 없으면 붙인다. 서비스 워커·브라우저가 금융 정보를 캐시에 남기지 않게 하는 서버 쪽 보증이다.

## 완료 조건

1. `MOA_OCR=off`에서 기존 테스트 통과.
2. 임시 폴더와 TestClient로 직접 확인: 백업 zip을 풀어 DB가 열리고 거래·사진 수가 같은지, 사진 파일 해시가 원본과 같은지, 인증 없이 401. 비밀번호 변경: 틀린 현재 비밀번호 401, 약한 새 비밀번호 422, 성공 후 옛 비밀번호 로그인 실패·새 비밀번호 성공, 다른 세션 끊김, 반복 실패 시 제한.
3. 백업을 만드는 동안 메모리가 보관함 크기만큼 늘지 않는 것을 코드로 설명하거나 측정한다.
4. `work/ledger`에 커밋한다(제목은 한국어).

## 제외

화면(`web/`), 테스트(`tests/`), 복원 엔드포인트(복원은 수동 절차), `main` 병합과 푸시.

## 보고

변경 파일과 커밋, 2·3번 결과, 계약에서 모호했던 점.
