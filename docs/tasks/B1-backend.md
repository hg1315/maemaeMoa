# B1 — 1~3단계 서버 구현

- 담당: Backend (`claude-backend`), 브랜치 `work/server`. 선행 작업 없음.
- 사용자에게 보이는 결과: 계정을 만들고 로그인해 캡처를 올리면 원본과 썸네일이 보관되고, 날짜·종목·태그·메모로 찾을 수 있다.

## 할 일

`docs/api-contract.md`의 "HTTP 공통", "엔드포인트", "Asset", "파일 소유"를 그대로 구현한다. 수정 범위는 `app/`뿐이다.

- `app/main.py`: `app`, `create_app(data_dir=None)`. 파일을 나눠도 된다(`app/` 안에서).
- SQLite 스키마와 초기화, 인증·세션·로그인 제한, 업로드 검증과 원자적 배치 처리, 썸네일, 메타데이터 정규화, 목록·검색·달력·통계·종목·태그, 정적 파일 제공, 보안 헤더.
- `python -m uvicorn app.main:app --host 127.0.0.1 --port 8765`로 실행 가능해야 한다.

## 완료 조건

1. `.\.venv\Scripts\python.exe -c "from app.main import create_app, app"`가 데이터 폴더를 만들지 않고 성공한다.
2. 임시 폴더와 TestClient로 직접 확인한다(스크립트는 커밋하지 않아도 된다): 계정 생성 → 로그아웃 → 로그인, 미로그인 401, 여러 장 업로드, 같은 파일 재업로드가 `duplicates`로 돌아옴, 깨진 파일이 섞인 배치가 통째로 거부되고 파일이 남지 않음, PATCH로 날짜·종목·태그 수정, `q`·`date`·기간·`instrument`(대소문자 무시)·`status=undated` 검색, 달력, 통계, 썸네일·원본 응답과 캐시 헤더, 삭제.
3. 앱을 같은 `data_dir`로 다시 만들어도 계정과 사진이 유지된다.
4. `work/server`에 커밋한다.

## 제외

AI·OCR, 거래·손익, NAS·Vercel, `web/`, `tests/`. `main` 병합과 푸시.

## 보고

변경 파일과 커밋 해시, 실행한 확인과 결과, 계약에서 모호했던 점과 그때 고른 해석, 남은 문제.
