# F21 글자 인식 엔진 비교 (평가만, Claude 검증)

2026-12-01, Reviewer(`claude-reviewer`), 브랜치 `work/claude-f21-ocr-eval`(origin/main `79c3bfd`). 작업 지시 `docs/tasks/F21-ocr-eval.md`.

## 요약

- 실제 캡처 15장에서는 **세 엔진의 앱 기준 결과가 같다.** 지금 Tesseract, 손질판 셋(psm4·색 대비·2배 확대), RapidOCR(PP-OCRv5 한국어) 모두 기존 정답표 25건과 비교해 거래 25/25를 숫자까지 맞게 만든다. 빠진 행과 정답에 없는 행은 0이다.
- **RapidOCR로 바꿔서 얻는 것은 이 자료에서 보이지 않았다.** 비용은 크다.
  - 장당 시간 2.2배(1.89초 대 0.85초), 최대 메모리 약 3.3배(387MB 대 117MB).
  - 패키지 +277MB, 모델 +17.5MB.
  - NAS(python:3.12-alpine)에는 **onnxruntime 휠이 없어 설치할 수 없다.**
- **추천:** 지금은 엔진을 바꾸지 않는다(Tesseract 유지). "인식이 안 된다"의 원인은 엔진보다 다른 곳에 있을 가능성이 크다.
  - 이 15장은 앱 규칙을 맞출 때 쓴 바로 그 자료다(B2·B4·R2·R4).
  - 거래 화면 밖 7장(보유·손익·기타)은 원래 거래로 만들지 않는다.
  - 다음 단계는 사용자가 "안 됐다"고 느낀 새 캡처로 다시 재는 것이다(4절).
- 손질판 가운데 **psm 11은 행 구조를 깨서 거래 0건**이다. **2배 확대는 종목·실현손익을 더 놓쳤다.** psm 4와 색 대비는 지금과 같았다.

## 1. 자료와 개인 정보 처리

- **자료:** `D:\Downloads\주식캡처` 15장, 읽기 전용.
  - 모두 JPEG 1008×1425이다. 어두운 테마는 0장이다(앱 `prepare_image` 기준: 회색조 평균 < 110).
  - 앱 판정 유형은 체결 내역(trade) 8장, 보유(holdings) 4장, 손익(profit) 2장, 기타 1장이다. 모든 엔진이 같았다.
- **에이전트는 캡처를 이미지 도구로 열지 않았다.** 모든 처리는 이 PC의 스크립트(`tests/ocr_eval/`)로만 했다.
  - 장은 파일 이름 SHA-256 앞 8자로만 가리켰다.
  - 스크립트 출력은 숫자·장 id·유형 이름뿐이다. 예외도 종류 이름만 남겼다.
- **읽기 전용 확인:** 시작 때 15장의 크기·수정 시각·내용 SHA-256을 떠 두었다. 끝에 다시 재니 15장 모두 같았다. 새로 생긴 파일도 0이다.
- **중간 결과:** 인식 글자와 상자는 `%TEMP%\moa-f21`에만 두었다가 끝나고 지웠다(133개 → 11개).
  - 남은 것은 숫자만 든 `metrics.json` 8개, `score.json`, pip 목록 둘이다.
  - `score.json`에 한글 조각·날짜·쉼표 숫자가 0개임을 확인했다.
- **정답표:** 새로 만들지 않았다. B4·R4 때 사람이 화면을 보고 옮긴 기존 정답표 `D:\project\maemae-moa-claude\.demo\trades_truth.json`(25건, Git 밖)을 썼다.
  - 스크립트가 읽어 일치 수만 냈고, 값은 어디에도 적지 않았다.
- **네트워크:** 모델은 인식 전에 따로 내려받았다. 인식 중에는 소켓 연결·이름 풀이를 막고 시도를 셌는데, 모든 실행에서 0이었다.
  - RapidOCR는 모델을 첫 인식 때 불러온다. 따라서 모델 읽기와 인식 모두 네트워크 없이 끝났다.

## 2. 비교한 엔진

| 이름 | 엔진·설정 |
|---|---|
| `tess_app` | **지금 앱 그대로.** Tesseract 5.4.0(Windows), `tessdata_best` kor+eng(메인 `.tools/tessdata`), `--oem 1 --psm 6`, `app.ocr.prepare_image`(회색조, 긴 변 2600px, 어두우면 뒤집기) |
| `tess_psm4` | 같은 전처리, psm 4 |
| `tess_psm11` | 같은 전처리, psm 11 |
| `tess_x2` | 같은 전처리 뒤 2배 확대(LANCZOS), psm 6 |
| `tess_color` | 색 글자 대비: RGB 중 가장 어두운 채널(어두운 화면이면 가장 밝은 채널을 뒤집음), autocontrast, psm 6 |
| `rapid_v5_a` / `_b` | **RapidOCR 3.10.0**, ONNX Runtime 1.32.0 CPU. 검출 `ch_PP-OCRv5_det_mobile`(4.6MB), 인식 `korean_PP-OCRv5_rec_mobile`(12.9MB), 방향 분류 끔. 원본 색 이미지(EXIF 방향 적용)를 준다. 줄 묶기 A = 세로 중심이 줄 중심에서 상자 높이 중앙값의 0.5배 안, B = 세로 겹침이 작은 쪽 높이의 50% 이상 |

RapidOCR 모델:

- 출처는 `https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv5/…`다. 내려받은 파일의 SHA-256이 패키지 목록(`default_models.yaml`)과 같다.
  - det `4d97c44a…c6ae78ae`, rec `cd6e2ea5…25773c9b`.
- 한국어 인식은 **PP-OCRv5 mobile이 가장 최신**이다. 패키지의 PP-OCRv6 인식 모델은 중국어·번체·영어만 지원하고, 한국어 server 판은 없다.
- 라이선스: RapidOCR는 Apache-2.0이다(패키지 메타데이터). 모델은 PaddleOCR(Apache-2.0) 모델을 RapidAI가 ONNX로 바꾼 것이다. 모델별 라이선스 문서는 열어 보지 않았다.

## 3. 결과

### 3.1 앱 기준 결과 (앱의 `suggest` → 유형이 trade이면 `trade_rows.read_trades`, 업로드 날짜 2026-12-01 고정)

| 엔진 | 날짜 찾은 장 | 종목 찾은 장 | 거래 행 | 숫자 일치 행 | 읽지 못한 행 | 거래 나온 장 | 종목 붙은 행 | 실현손익 붙은 행 |
|---|---|---|---|---|---|---|---|---|
| `tess_app`(지금) | 8 | 11 | 25 | 25 | 0 | 7 | 17 | 3 |
| `tess_psm4` | 8 | 11 | 25 | 25 | 0 | 7 | 17 | 3 |
| `tess_color` | 8 | 11 | 25 | 25 | 0 | 7 | 17 | 3 |
| `tess_x2` | 8 | 10 | 25 | 25 | 0 | 7 | **14** | **2** |
| `tess_psm11` | 8 | 11 | **0** | **0** | 0 | **0** | 0 | 0 |
| `rapid_v5_a` | **7** | 11 | 25 | 25 | 0 | 7 | 17 | 3 |
| `rapid_v5_b` | **7** | 11 | 25 | 25 | 0 | 7 | 17 | 3 |

- 유형을 trade로 정했다고 치고 읽어도 같았다(`forced_*`). trade가 아닌 7장에서는 거래 행이 나오지 않는다.

### 3.2 기존 정답표(25건) 대비

| 엔진 | 다섯 값(날짜·구분·수량·단가·금액) 일치 | 종목까지 일치 | 빠짐 | 정답에 없는 행 | 실현손익 일치 |
|---|---|---|---|---|---|
| `tess_app` | 25/25 | 25/25 | 0 | 0 | 3/3 |
| `tess_psm4` | 25/25 | 25/25 | 0 | 0 | 3/3 |
| `tess_color` | 25/25 | 25/25 | 0 | 0 | 3/3 |
| `tess_x2` | 25/25 | 22/25 | 0 | 0 | 2/3 |
| `tess_psm11` | 0/25 | 0/25 | 25 | 0 | 0/3 |
| `rapid_v5_a`·`_b` | 25/25 | 25/25 | 0 | 0 | 3/3 |

정답표에서도 8건은 종목이 비어 있다. 그래서 '종목 붙은 행' 17과 '종목까지 일치' 25가 함께 성립한다.

### 3.3 엔진 사이 일치 (`tess_app` 대비, 값은 적지 않음)

| 엔진 | 유형 같은 장 | 첫 날짜 같은 장 | 종목 묶음 같은 장 | 거래 행(행 키로 짝) 수량·단가·금액 같음 | 거래 화면 숫자 덩어리 일치 | 그 밖 화면 숫자 덩어리 일치 |
|---|---|---|---|---|---|---|
| `tess_psm4` | 15/15 | 15/15 | 15/15 | 25/25 | 0.990 | 0.779 |
| `tess_color` | 15/15 | 15/15 | 15/15 | 25/25 | 0.954 | 0.878 |
| `tess_x2` | 15/15 | 15/15 | 14/15 | 25/25 | 0.955 | 0.879 |
| `tess_psm11` | 15/15 | 15/15 | 15/15 | 0/0 | 0.884 | 0.829 |
| `rapid_v5_a` | 15/15 | 14/15 | 13/15 | 25/25 | 0.959 | **0.688** |

- **숫자 덩어리 일치**는 두 엔진이 읽은 숫자·쉼표·마침표 묶음의 교집합 ÷ 합집합이다(장마다 다중 집합으로 비교).
  - 순서로 짝지은 거래 행(다섯 값)과 행 묶음 교집합÷합집합도 RapidOCR와 25/25·1.0으로 같았다.
- **거래 화면 밖 7장**에서는 Tesseract와 RapidOCR가 읽은 숫자가 약 31% 다르다.
  - RapidOCR가 읽은 숫자 덩어리가 더 적다(166 대 202). 대신 쉼표 자리가 틀린 숫자 조각은 0이다(지금 Tesseract는 3).
  - 이 화면들은 정답표가 없어 어느 쪽이 맞는지 모른다. 거래로 만들지 않으므로 앱에 보이는 영향은 검색 글자·날짜·종목 제안뿐이다.
- RapidOCR 상자 504개의 인식 신뢰도는 중앙값 0.999다. 0.9 미만 4개, 0.8 미만 3개, 0.6 미만 1개다.
- RapidOCR 줄 묶기 A·B는 15장 모두 같은 글자를 만들었다. 이 화면에서는 묶기 방식이 결과를 바꾸지 않았다.

### 3.4 비용

이 PC: 논리 코어 16, Windows. 장당 시간은 첫 장을 뺀 중앙값이다. 첫 장 시간에는 RapidOCR 모델 읽기가 들어간다.

| 엔진 | 장당 시간 | 첫 장 | 15장 합계 | 최대 메모리 |
|---|---|---|---|---|
| `tess_app` | 0.85초 | 0.64초 | 12.7초 | 파이썬 40.6MB + tesseract.exe 76.7MB |
| `tess_app` 1스레드(`OMP_THREAD_LIMIT=1`, NAS 설정과 같음) | 0.85초 | 0.60초 | 12.7초 | 39.8 + 76.9MB(글자는 15장 모두 같음) |
| `tess_psm4` / `tess_color` / `tess_psm11` | 0.91 / 0.88 / 0.89초 | | | 자식 71~75MB |
| `tess_x2` | 1.14초 | | 16.5초 | 47.7 + 92.5MB |
| `rapid_v5` | 1.89초 | 1.75초 | 27.6초 | 387.1MB(한 프로세스) |
| `rapid_v5` 1스레드(intra/inter op 1) | 2.07초 | 2.37초 | 31.0초 | 381.5MB(글자·상자는 15장 모두 같음) |

설치 크기와 새 의존성:

- **Tesseract(지금):**
  - Windows 설치 폴더 237.9MB, `tessdata_best` kor+eng 26.6MB.
  - NAS 설계(`deploy/Dockerfile`)는 Alpine 3.24 apk `tesseract-ocr~5.5`에 `tessdata_fast`(기본)·`best`다. 새 의존성은 없다.
- **RapidOCR:**
  - 새 파이썬 패키지 17개, 합계 **276.8MB**. 큰 것은 opencv-python-headless 126.0, onnxruntime 52.3, numpy 51.7, rapidocr 31.7, shapely 6.4MB다.
  - 모델은 쓰는 것만 17.5MB다.
  - 처음 쓸 때 패키지가 기본 모델(PP-OCRv6 det/rec small, cls)까지 30.4MB를 더 받았다. 모델을 미리 넣어 두면 피할 수 있다.

| 새 의존성(판) | 라이선스 | NAS `python:3.12-alpine` x86_64 휠 |
|---|---|---|
| onnxruntime 1.32.0 | MIT | **없음(휠·소스 모두 PyPI에 없음) → 설치 불가** |
| opencv-python-headless 5.1.0.95 | Apache-2.0 | **없음(소스만, 빌드 무거움)** |
| pyclipper 1.4.0 | MIT | **없음(소스만, 컴파일러 필요)** |
| numpy 2.5.5 · shapely 2.2.0 · PyYAML 6.0.4 | BSD·BSD-3·MIT | 있음(musllinux) |
| rapidocr 3.10.0 · omegaconf 2.4.0 · protobuf 7.36.2 · flatbuffers 25.12.19 · colorlog · tqdm · requests · urllib3 · charset-normalizer · colorama · six | Apache-2.0·BSD·MIT·MPL-2.0+MIT 등 | 순수 파이썬 |

- psutil 7.2.2는 이 평가에서 메모리를 재려고만 넣었다(앱에는 필요 없음).
- NAS에 RapidOCR를 쓰려면 기반 이미지를 glibc 계열(예: `python:3.12-slim`)로 바꿔야 한다. 그러면 `deploy/Dockerfile`의 Alpine 고정·apk Tesseract 설계도 바뀐다.
- NAS 메모리 한도 768MB 안에서 RapidOCR 387MB + 앱은 들어갈 수는 있지만 여유가 적다. Tesseract는 약 117MB다.

## 4. 추천과 근거

1. **엔진을 바꾸지 않는다(Tesseract `tessdata_best`, psm 6 유지).**
   - 앱이 실제로 쓰는 결과(거래 행·숫자 검사·종목·실현손익)가 이 자료에서 RapidOCR와 같다. 정답표 기준 둘 다 25/25다.
   - RapidOCR는 시간 2.2배, 메모리 약 3.3배, 패키지 277MB가 들고, NAS Alpine에는 설치할 수 없다.
2. **손질판도 지금은 넣지 않는다.**
   - psm 4·색 대비는 결과가 같아 얻는 것이 없다.
   - 2배 확대는 종목 3건·손익 1건을 더 놓쳤고, psm 11은 거래를 모두 잃었다.
3. **"인식이 왜 이리 안 될까"를 가르려면 그 캡처가 필요하다.**
   - 이 15장은 앱 규칙(B2)과 거래 해석(B4·R4)을 맞출 때 쓴 바로 그 자료다. 그래서 지금 엔진에 유리하게 치우쳐 있을 수 있다.
   - 15장 모두 같은 크기(1008×1425)의 JPEG이고 어두운 테마가 없다. 휴대폰 원본 스크린샷(PNG, 더 큰 해상도), 어두운 테마, 다른 증권사 화면은 들어 있지 않다.
   - 사용자가 안 된다고 느낀 화면이 보유·손익 화면이라면 사정이 다르다. 그 화면은 원래 거래로 만들지 않고(검색 글자·날짜·종목 제안만), 거기서는 두 엔진이 읽은 숫자가 약 31% 달랐다.
   - 제안: 사용자가 "안 됐다"고 느낀 캡처 10~20장(갤럭시 앱 자동 올리기로 들어온 원본 포함)을 같은 방식으로 다시 잰다. 정답은 사용자가 확인한 거래로 한다.
     - 거기서 RapidOCR가 확실히 낫다면, 그때 '이 PC에서만 RapidOCR, NAS는 Tesseract' 같은 선택지를 따로 검토한다.
     - 대안으로 NAS 기반 이미지를 바꾸는 방법도 있다.

## 5. 확인하지 못한 것

- **정답:** 거래 25건 말고는 정답이 없다. 보유·손익 화면의 숫자, 검색용 글자, 날짜·종목 제안의 정오는 엔진 사이 일치로만 보았다.
- **표본:**
  - 15장(체결 8·보유 4·손익 2·기타 1)이고, 모두 같은 크기의 JPEG이며 어두운 테마가 0장이다.
  - 앱 규칙을 맞출 때 쓴 자료라 일반화하기 어렵다.
  - 휴대폰 원본 PNG·다른 증권사·어두운 테마는 없다.
- **NAS:**
  - NAS 실기기의 시간·메모리는 재지 않았다(이 PC 16코어에서 1스레드로만 흉내 냄).
  - NAS 기본 인식 데이터 `tessdata_fast`는 이번 비교에 넣지 않았다. 이 PC에 파일이 없고, 지시의 비교 대상이 아니다.
- **RapidOCR 다른 판:** 검출 모델 PP-OCRv6 small·server 판, 방향 분류 켬, 어두운 화면 뒤집기, 확대는 보지 않았다.
- **모델:** 모델 라이선스 문서와 모델 카드 원문은 열어 보지 않았다.

## 6. 다시 돌리는 방법

```powershell
# 평가 환경(이번에 새로 만듦): 앱 requirements.lock.txt + rapidocr 3.10.0 + onnxruntime 1.32.0 (+ 측정용 psutil)
$PY='D:\project\maemae-moa-venvs\ocr-eval\Scripts\python.exe'
cd tests\ocr_eval
& $PY -B inventory.py snapshot                 # 장수·크기·어두운 테마, 읽기 전용 확인용 상태
foreach ($e in 'tess_app','tess_x2','tess_psm4','tess_psm11','tess_color') { & $PY -B run_engine.py $e }
& $PY -B run_engine.py rapid_v5 --download     # 모델만(캡처 안 씀)
& $PY -B run_engine.py rapid_v5                # 인식 중 네트워크 차단·시도 수 기록
$env:MOA_F21_THREADS='1'; & $PY -B run_engine.py tess_app; & $PY -B run_engine.py rapid_v5; Remove-Item Env:MOA_F21_THREADS
& $PY -B score.py tess_app tess_x2 tess_psm4 tess_psm11 tess_color rapid_v5
& $PY -B costs.py $env:TEMP\moa-f21\pkgs-before.txt $env:TEMP\moa-f21\pkgs-after.txt
& $PY -B inventory.py verify
# 끝나면 %TEMP%\moa-f21 아래 장별 .txt/.json(인식 글자)을 지운다.
```
