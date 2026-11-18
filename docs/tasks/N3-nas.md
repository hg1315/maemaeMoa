# N3 — NAS 배포안에 로컬 OCR 반영

- 담당: NAS (`claude-nas`), 브랜치 `work/nas`. 선행: `git merge main`.
- 배경: 사용자가 사진 자동 인식을 요구했고, 방식은 로컬 OCR(Tesseract 한국어+영어, 외부 전송 없음)로 정했다. 계약은 `docs/api-contract.md`의 "자동 인식 (로컬 OCR)" 절.

## 할 일

1. `deploy/Dockerfile`에 Tesseract와 한국어·영어 인식 데이터를 넣는다. 이미지 크기 증가를 추정해 적는다. 인식 데이터는 `tessdata_best`와 `tessdata_fast` 중 무엇을 넣을지 근거와 함께 정한다(이 PC에서는 best를 쓰고 있다. DS220+의 CPU에서 장당 시간이 달라진다).
2. `deploy/nas.env.example`, compose에 `MOA_OCR`, `MOA_TESSERACT_CMD`, `MOA_TESSDATA_DIR`, `MOA_OCR_LANG`을 반영한다.
3. `docs/nas-deploy.md`의 메모리 계획을 고친다: 앱 프로세스 + Tesseract 자식 프로세스 1개(작업자 1개, 긴 변 2600px로 줄인 이미지)가 동시에 있을 때의 상한. 측정할 수 있는 것은 이 PC에서 측정하고 [측정]으로 표시한다.
4. NAS에서 인식이 느릴 때의 사용자 경험(올린 뒤 채워지기까지 걸리는 시간)을 문서에 적는다.

## 완료 조건

`work/nas`에 커밋(제목은 한국어). 확인하지 못한 것은 "미검증 초안"·[미확인]으로 표시한다.

## 제외

NAS 접속·설정 변경, 앱 코드 수정, 외부 OCR 서비스.

## 보고

바뀐 파일과 커밋, 이미지 크기·메모리 추정, 미확인 항목.
