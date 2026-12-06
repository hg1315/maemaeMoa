# NAS 서버 구축 방안 (N1, N3, L4 갱신)

대상: Synology DS220+, RAM 2GB, DSM 7.1.1. 설계 문서다. NAS에는 접속하지 않았고 아무 설정도 바꾸지 않았다.

2026-11-28(L4): 자동 인식(B2·B4)·통계·전체 백업·글꼴·PWA·버전이 들어온 지금 앱에 맞춰 고쳤다. 대량 데이터 조회 시간(2-2절), 데이터 폴더와 여유 공간(4절), HTTPS와 홈 화면 설치(5절)를 더했고, 낡은 줄 번호 참조는 함수·표 이름으로 바꿨다.

2026-12-06: 사용자 결정 "NAS에 이관", "별도의 계정으로 서버를 돌리고 싶어"에 따라 실제 이관을 준비했다. 대상 NAS는 192.168.50.94(DSM 판 미확인, DS220+로 추정). 앱 0.19.0 기준으로 `deploy/`를 다시 대조하고(제보 첨부 `issues/`, 앱 업데이트 알림 `MOA_APK_DIR`, GitHub 등록 F16·F17, 다시 읽기 횟수 `MOA_OCR_PASSES`), 설치 스크립트 `deploy/nas-install.sh`와 PC 쪽 올리기 도구 `deploy/push-to-nas.ps1`을 더했다. 절차는 맨 앞 "실제 이관 절차 (2026-12-06)"다.

근거 표기: **[공식]** 공식 문서에서 확인(출처는 문서 끝), **[저장소]** 이 저장소에서 확인, **[측정]** 로컬 측정, **[추정]** 근거는 있으나 확인하지 못함, **[미확인]** NAS에서 직접 봐야 아는 것.

## 실제 이관 절차 (2026-12-06)

PC의 실제 서버(8765)는 이관이 끝날 때까지 그대로 둔다. PC 쪽에서 하는 일은 앱 화면에서 백업 zip을 받는 것과 소스 사본을 올리는 것뿐이고, PC의 `data/`를 직접 고치지 않는다. 앱은 NAS에서 Docker 컨테이너로, **관리자가 아닌 전용 계정 `moa`의 UID**로 돈다. 설치는 SSH로 관리자 계정이 한다.

### A. DSM에서 사용자가 누를 것 (한 번만)

1. **제어판 > 정보 센터**에서 DSM 판과 모델을 적는다(7.2 이상이면 Container Manager, 7.1이면 Docker 패키지).
2. **제어판 > 공유 폴더 > 생성**: 이름 `maemae-moa`, 위치 볼륨 1(내장). 휴지통은 꺼도 된다. 암호화는 켜지 않는다(꺼진 동안 컨테이너가 빈 폴더로 뜨는 것을 막기 위해. 6절).
3. **제어판 > 사용자 및 그룹 > 사용자 > 생성**: 이름 `moa`, 비밀번호는 길고 무작위로(로그인에 쓰지 않는다).
   - 그룹: `users`만. **`administrators`에 넣지 않는다.**
   - 공유 폴더 권한: `maemae-moa`만 읽기/쓰기, 나머지는 모두 접근 금지.
   - 응용 프로그램 권한: **모두 거부**(SSH·File Station·SMB 포함).
4. **제어판 > 사용자 및 그룹 > 고급 > 사용자 홈 서비스 활성화**를 켠다. 관리자 계정의 `~/.ssh/authorized_keys`가 홈 폴더에 있어야 키로 로그인된다.
5. **패키지 센터**에서 **Container Manager**(DSM 7.2 이상) 또는 **Docker**(DSM 7.1)를 설치한다.
6. **제어판 > 터미널 및 SNMP > 터미널 > SSH 서비스 활성화**를 켠다(포트 22 그대로). 공유기에 22번 포트포워딩이 없는지 본다.
7. 관리자 계정에 PC의 공개 키를 등록한다. PC에서(처음 한 번은 비밀번호로 들어간다):

   ```powershell
   Get-Content $HOME\.ssh\nas_ed25519.pub | ssh <관리자>@192.168.50.94 "mkdir -p ~/.ssh && chmod 700 ~/.ssh && cat >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys"
   ssh -i $HOME\.ssh\nas_ed25519 <관리자>@192.168.50.94 "id moa; sudo docker version --format '{{.Server.Version}}'"
   ```

   키로 들어가지지 않으면 홈 폴더 권한이 문제인 경우가 많다: NAS에서 `chmod 755 ~` 후 다시 시도한다 [추정: DSM sshd의 StrictModes]. 두 번째 줄은 `moa`의 UID와 Docker 엔진 판을 보여 준다(엔진이 20.10.3이면 9절 5단계의 스레드 시험을 먼저 한다).

### B. PC 데이터 옮기기(읽기만)

PC 8765의 데이터(`D:\project\maemae-moa-claude\data`)는 건드리지 않고, 앱이 만드는 한 시점의 사본을 쓴다.

1. PC 브라우저로 `http://localhost:8765`에 로그인해 **설정 > 전체 백업 받기**로 zip을 받는다. 앱이 SQLite 백업 API로 DB 사본을 만들고 무결성 검사를 통과한 것만 담는다(`originals/`, `thumbnails/`, `issues/` 포함, 7절). zip은 실제 금융 기록이므로 저장소 폴더에 두지 않고, 옮긴 뒤 지운다.
2. 받은 뒤부터 이관이 끝날 때까지 PC 앱에는 새 캡처를 올리지 않는다(올리면 NAS로 가지 않는다).
3. zip을 관리자 홈 폴더에 올린다:

   ```powershell
   scp -i $HOME\.ssh\nas_ed25519 <받은 zip> <관리자>@192.168.50.94:maemae-moa-backup.zip
   ```

4. C의 설치 때 `--import-zip /volume1/homes/<관리자>/maemae-moa-backup.zip`을 붙인다. 설치 스크립트가 이미지 안의 Python으로, **`moa` UID로** 빈 `data` 폴더에 풀고(소유자가 처음부터 `moa`), `backup_db.py verify --hash`로 기록과 파일을 대조한다. `data`에 이미 `moa.sqlite3`이 있거나 폴더가 비어 있지 않으면 덮어쓰지 않고 멈춘다. 끝나면 NAS의 zip을 지운다(`rm ~/maemae-moa-backup.zip`).

zip 대신 직접 복사하려면(대안): PC 서버를 멈출 수 없으므로 DB 파일을 그대로 복사하지 않는다. `deploy\backup_db.py snapshot --data <PC data> --out <저장소 밖 폴더> --keep 0`으로 DB 사본을 만들고(원본 DB는 읽기 전용으로 연다), `originals\`, `thumbnails\`, `issues\`를 복사해 함께 올린 뒤 NAS에서 `sudo chown -R <moa UID>:<moa GID> /volume1/maemae-moa/data`를 한다. zip 방식이 더 단순하다.

### C. 소스 올리기와 설치

1. PC에서(저장소 루트, 올릴 커밋 지정):

   ```powershell
   .\deploy\push-to-nas.ps1 -Host 192.168.50.94 -User <관리자> -Commit <커밋>
   ```

   `git archive`로 그 커밋의 추적 파일만 tar로 묶어(`data/`·`.venv/`·`.git` 없음) 관리자 홈에 올리고, NAS에서 sudo로 `/volume1/docker/maemae-moa/src`에 푼다(이전 사본은 `src.prev`). `src/.moa-commit`에 커밋 해시를 적는다. sudo 비밀번호를 한 번 묻는다. `-Install`을 붙이면 이어서 설치 스크립트까지 실행한다.
2. NAS에서(SSH):

   ```sh
   sudo sh /volume1/docker/maemae-moa/src/deploy/nas-install.sh --import-zip /volume1/homes/<관리자>/maemae-moa-backup.zip
   ```

   스크립트가 하는 일: `id moa` 확인(없거나 관리자 그룹이면 멈추고 DSM에서 할 일을 알려 준다) → `/volume1/maemae-moa/{data,backup,apk,secrets}` 생성·소유자 `moa` → 이미지 `maemae-moa:<커밋 7자>` 빌드(있으면 건너뜀) → `/volume1/docker/maemae-moa/`에 `docker-compose.yml`과 `.env`(없을 때만 생성, 있으면 `MOA_IMAGE_TAG`만 교체) → (zip을 주면) 풀기·대조 → `docker compose`/`docker-compose`, 둘 다 없으면 같은 설정의 `docker run` → `http://127.0.0.1:8765/api/auth/status` 확인과 컨테이너 UID 확인. 여러 번 실행해도 된다. 업데이트는 1·2를 새 커밋으로 반복하면 되고(`--import-zip` 없이), 되돌리기는 `.env`의 `MOA_IMAGE_TAG`를 이전 태그로 바꾸고 스크립트를 커밋 인자로 그 태그를 주어 다시 실행한다.
3. 확인: 집 Wi-Fi의 휴대폰에서 `http://192.168.50.94:8765`로 PC에서 쓰던 계정으로 로그인, 대시보드 숫자와 사진 원본이 PC와 같은지, 사진 한 장 올리기가 되는지 본다. 그다음 9절 9~12단계(검증·격리·백업 일정·재시작)를 한다.
4. 확인이 끝나면 PC 앱을 끄고(사용자), 갤럭시 앱의 서버 주소를 NAS로 바꾼다. PC의 `data/`는 한동안 지우지 않고 둔다.

### NAS에 접속해야 확인되는 것

- DSM 판, Docker 엔진 판, `docker compose`·`docker-compose` 유무, 20.10.3에서 Alpine 이미지의 스레드(9절 5단계).
- 빌드: 잠금 파일의 휠(특히 `cryptography`·`cffi`·`pydantic_core`의 musllinux 휠) 설치, 인식 데이터 내려받기, 이미지 크기.
- 공유 폴더 ACL 위에서 `chown`·`chmod`가 먹는지, `moa` UID 컨테이너가 `data`에 쓰는지(설치 스크립트의 시작 점검이 실패하면 로그에 나온다).
- sudo의 PATH에 `docker`가 있는지(스크립트가 패키지 경로를 더한다), `curl` 유무(없으면 `wget`이나 컨테이너 안 Python으로 확인).
- 메모리(`docker stats`), 자동 인식 시간(9-1단계).

## 배포 파일

`deploy/`에 있다. 로컬 PC에 Docker가 없어 이미지 빌드와 컨테이너 실행은 해 보지 못했다.

| 파일 | 역할 | 검증 상태 |
|---|---|---|
| `deploy/Dockerfile` | 앱 이미지. 기반 `python:3.12-alpine3.24`, Tesseract 5.5.2와 인식 데이터(fast·best), `VERSION`·`app/`(종목명 사전 `app/data/` 포함)·`web/`(글꼴 `web/fonts/`·아이콘·manifest·서비스 워커 포함), 빌드 인자 `MOA_COMMIT`, root가 아닌 UID로 실행. 앱이 실행 중에 읽는 파일이 빠지면 빌드를 멈춘다. | **미검증 초안.** 빌드해 보지 못했다. 잠금 파일의 모든 패키지에 Python 3.12·musl·x86_64용 휠이 있음(pytesseract·packaging 포함)을 PyPI에서, Alpine 3.24에 `tesseract-ocr` 5.5.2가 있고 실행 파일이 `/usr/bin/tesseract`이며 busybox에 `nice`가 있음을 Alpine 패키지에서 확인했다. |
| `deploy/docker-compose.yml` | 실행 정의: UID, 읽기 전용 루트, 메모리 상한, 연결 폴더 4개(`data`·`backup`, 읽기 전용 `apk`·`secrets`), 상태 점검, 자동 인식·앱 업데이트 알림·GitHub 등록(기본 꺼짐) 설정. | **미검증 초안.** YAML 문법과 `.env` 변수 이름 대조만 했다. DSM의 docker-compose로 실행해 보지 못했다. |
| `deploy/nas.env.example` | compose가 읽는 설정 예시. 비밀값 없음. | compose의 변수 28개와 이름이 일치함을 확인(2026-12-06). |
| `deploy/entrypoint.py` | 컨테이너 시작 스크립트. 버전·커밋 한 줄 기록, 데이터 폴더 확인, 임시 폴더 지정, 자동 인식 설정 점검, uvicorn 실행. | **로컬 검증**(Windows, 실제 앱, 포트 8774). 컨테이너 안에서는 미검증. |
| `deploy/backup_db.py` | DB 스냅샷(`snapshot`)과 기록·파일 대조(`verify`). | **로컬 검증**(Windows, 실제 앱). 컨테이너 안에서는 미검증. |
| `deploy/fetch_tessdata.py` | 빌드 때 인식 데이터(best·fast, 한국어·영어)를 고정한 커밋에서 받아 SHA-256 확인. | **로컬 검증**: 실제로 받아 해시 일치, 다시 실행하면 건너뜀, 해시가 다르면 실패하고 파일을 남기지 않음. |
| `deploy/tesseract-low` | Tesseract를 낮은 CPU 우선순위(nice 10)로 실행하는 감싸기. | **미검증 초안.** Windows에서는 돌려 볼 수 없다. |
| `deploy/nas-install.sh` | NAS 설치·업데이트(POSIX sh, sudo). `moa` 계정 확인, 폴더 생성·소유자, 이미지 빌드, `.env`, (선택) 백업 zip 가져오기, compose 또는 `docker run`, 상태 확인. | **미검증 초안.** WSL(Ubuntu)에서 `sh -n`·`dash -n` 통과, 가짜 `docker`·`id`·`curl`로 네 경우(계정 없음, DB 없음, 첫 실행, 새 태그 재실행)를 돌려 봤다. zip 검사 코드는 정상·`moa.sqlite3` 없음·`..` 경로·모르는 항목 네 경우를 확인했다. 실제 DSM에서는 실행해 보지 못했다. |
| `deploy/push-to-nas.ps1` | PC에서 `git archive` tar를 SSH 키로 올려 NAS의 `src`에 푼다. | **미검증 초안.** Windows PowerShell 5.1·7 구문 검사만 했다. |

로컬 검증 내용(임시 폴더, 합성 이미지, 일회용 계정으로 31개 항목 통과): 데이터 폴더가 없거나 DB 없이 비어 있으면 시작을 거부한다. 1MB가 넘는 업로드의 임시 파일이 `data/.spool`에 생겼다가 사라진다. 업로드가 진행되는 중에 뜬 스냅샷이 무결성 검사를 통과한다. 원본·썸네일과 스냅샷만 새 폴더로 옮겨 앱을 띄우면 같은 계정으로 로그인되고 `/api/stats`가 같으며 원본이 열린다. 원본이 없거나 잘리거나(`--hash`를 주면) 내용이 바뀐 경우 `verify`가 실패한다. 자동 인식 설정 점검은 다섯 경우(정상, `MOA_OCR=off`, 실행 파일 없음, 언어 데이터 없음, 정해 둔 스레드 수 유지)를 확인했고, 시작할 때 남은 임시 파일 정리가 pytesseract의 `tess_*` 파일도 지운다.

L4 대조(Docker 없이 파일만 대조, 55개 항목 통과) [저장소]:
- `COPY` 대상(`requirements.lock.txt`, `deploy/fetch_tessdata.py`, `VERSION`, `app`, `web`, `deploy/entrypoint.py`, `deploy/backup_db.py`, `deploy/tesseract-low`)이 모두 Git에 추적되어 `git archive` 사본에 들어간다. 종목명 사전, `web/fonts/*.woff2`, 아이콘, `web/manifest.webmanifest`, `web/sw.js`도 추적된다.
- 앱이 실행 중에 찾는 경로가 이미지 안 경로와 같다: `app/config.py`의 `BASE_DIR`(=`/opt/moa`), `WEB_DIR`, `NAMES_FILE`, 그리고 `VERSION`.
- `entrypoint.py`의 DB 파일 이름이 `app/runtime.py`의 `DATABASE_NAME`과 같고, 임시 폴더 `.spool`이 앱이 시작할 때 비우는 `tmp/`와 다르며, uvicorn 대상 `app.main:app`이 있다. 상태 점검 경로 `/api/auth/status`는 로그인 없이 열린다.
- compose의 `environment:`로 넘기는 `MOA_*`는 모두 앱이나 시작 스크립트가 읽는다(`MOA_COMMIT`은 시작 스크립트와 앱의 `GET /api/version`이 읽는다). `MOA_OCR_THREADS`는 `OMP_THREAD_LIMIT`로, `MOA_TRUSTED_PROXY`는 uvicorn의 `FORWARDED_ALLOW_IPS`로 넘어간다. `nas.env.example`의 변수 19개와 compose의 변수 19개가 같다.
- `backup_db.py`가 기대하는 저장 규칙(DB 이름, `assets`의 `id·format·size·sha256` 열, `originals/<id>.<확장자>`·`thumbnails/<id>.webp`, 확장자 표)이 앱과 같다.
- 잠금 파일이 앱·배포 스크립트가 쓰는 외부 패키지(fastapi, starlette, Pillow, pytesseract, tzdata)를 모두 담고, 설치본과 판이 같다.
- 빌드해 보지 못했으므로 Alpine 안에서의 실행(셸 문법, `nice`, 휠 설치)은 여전히 [미확인]이다.

## 1. 추천안

**Docker 패키지 위에 앱 컨테이너 1개를 올린다. 관리자가 아닌 전용 계정의 UID로 실행하고, 내장 볼륨의 전용 공유 폴더 하나만 연결하고, 메모리 상한 768MB·uvicorn 워커 1개로 제한한다. 집 안에서 HTTP로 검증한 뒤 외부 접속은 포트를 열지 않는 VPN(Tailscale)으로 한다. 외장 하드는 백업 대상으로만 쓴다. 자동 인식은 같은 컨테이너 안의 Tesseract(인식 데이터 fast, 스레드 1개, 낮은 우선순위)로 하고 캡처를 NAS 밖으로 보내지 않는다(2-1절).**

먼저 결정할 것이 하나 있다. **DSM 7.1은 DS220+에서 보안 업데이트 기간이 끝났다.** Synology 수명 주기 문서(2026-10-13판)에 DSM 7.1의 유지보수 종료는 2024-06, 연장 지원(2025-06)은 목록에 있는 구형 모델만이고 DS220+는 그 목록에 없다 [공식 1]. DS220+는 DSM 7.4까지 릴리스 노트에 올라 있고 [공식 2], DSM 7.3(LTS)은 2027-10까지 유지보수된다 [공식 1]. 금융 캡처를 담는 서버이므로 **배포 전에 DSM을 올릴지 사용자가 먼저 정하는 것을 권한다.** DSM 업데이트는 되돌릴 수 없고 [공식 2], 이 설계 범위 밖의 NAS 변경이므로 여기서 결정하지 않는다. 아래 설계는 7.1.1 그대로일 때를 기준으로 쓰고, 7.2 이상일 때 달라지는 점을 따로 적었다.

### 실행 방식 비교

| 방식 | DSM 7.1.1 / 2GB에서 | 판정 |
|---|---|---|
| **Docker 패키지의 컨테이너** | DSM 7 계열용 "Docker" 패키지 최신은 20.10.3-1308(2022-08), 엔진 20.10.3 [공식 3]. 이름이 Container Manager로 바뀌고 compose 화면(Project)이 생긴 것은 DSM 7.2 이상 [공식 4]. | **추천** |
| DSM에 Python 직접 설치 | 공식 "Python 3.9" 패키지는 3.9.x이고 7.1에서 받을 수 있는 것은 3.9.14 [공식 5]. 이 앱의 잠금 파일은 Python 3.11 이상을 요구한다(fastapi 0.163.1, pillow 13.0.0, starlette 1.10.0) [저장소: `requirements.lock.txt`, 설치본 메타데이터]. | 탈락: 버전이 맞지 않는다. 비공식 Python을 올리면 DSM 업데이트 때 깨질 수 있고, 메모리 상한·폴더 격리·자동 재시작을 직접 만들어야 한다. |
| Virtual Machine Manager | VM 하나에 게스트 메모리 + 오버헤드가 통째로 필요하다 [공식 6]. | 탈락: 2GB에서 DSM과 VM을 함께 돌릴 여유가 없다 [추정]. |
| Web Station의 Python | WSGI 방식 [추정]. 이 앱은 ASGI(uvicorn)다. | 탈락: 실행 모델이 맞지 않는다. |
| NAS는 저장만, 앱은 PC에서 | SQLite를 네트워크 공유에 두게 된다. SQLite 문서가 네트워크 파일 시스템의 잠금과 WAL을 신뢰하지 말라고 한다 [공식 7]. | 탈락: DB 손상 위험, PC가 항상 켜져 있어야 한다. |

컨테이너를 고른 이유: Python 버전을 DSM과 무관하게 고정할 수 있고, 연결한 폴더 밖은 아예 보이지 않으며, 메모리 상한을 걸 수 있고, 이미지 태그만 바꿔 되돌릴 수 있다.

### DSM 7.1.1의 Docker에서 조심할 것

- **엔진이 20.10.3으로 오래됐다.** Docker는 20.10.10에서야 기본 seccomp 정책에 `clone3`을 넣었다 [공식 8]. 최신 Debian 기반 Python 이미지는 스레드 생성에 `clone3`을 쓰므로 20.10.3에서 "can't start new thread"로 실패할 수 있다 [추정]. 그래서 기반 이미지는 Alpine(`python:3.12-alpine3.24`, 판 고정)을 기본으로 하고, 구축 순서 5단계에서 실제로 스레드가 도는지 먼저 시험한다. 실패하면 DSM을 7.2 이상으로 올리는 것이 정석이고, `seccomp=unconfined`는 격리를 낮추는 차선이다.
- **화면에서 이미지 빌드·compose를 할 수 없다.** 7.1의 Docker 화면은 레지스트리에서 받은 이미지로 컨테이너를 만드는 마법사다 [공식 9]. 이 앱은 공개 레지스트리에 올리지 않으므로 SSH로 빌드·실행한다. SSH는 관리자 그룹 계정만 쓸 수 있다 [공식 10].
- `docker-compose` 명령이 7.1.1 패키지에 들어 있는지는 [미확인]. 없을 때를 위해 9절에 같은 내용의 `docker run` 명령을 함께 적었다.

## 2. 메모리 계획

DS220+는 2GB 내장, 최대 6GB(2GB+4GB) [공식 11]. DSM과 기본 서비스가 실제로 얼마를 쓰는지는 [미확인]이므로 구축 순서 1단계에서 먼저 잰다.

로컬 측정(Windows, Python 3.12.3, Pillow 13.0.0, 합성 그라데이션 이미지, 방식마다 새 프로세스의 최대 작업 집합) [측정]:

| 이미지 크기 | JPEG 썸네일 먼저 | JPEG 전체 디코딩 | JPEG 회전 먼저 | PNG(RGBA) 썸네일 | WebP 디코딩 |
|---|---|---|---|---|---|
| 460만 화소(1440×3200, 휴대폰 캡처) | 40MB | 37MB | 55MB | 58MB | 90MB |
| 1200만 화소 | 35MB | 65MB | 111MB | 116MB | 203MB |
| 4000만 화소(계약 상한) | 32MB | 172MB | 325MB | 330MB | **629MB** |

앱 기본(fastapi·uvicorn·Pillow import)은 약 45MB [측정]. Pillow는 RGB도 화소당 4바이트로 잡고, RGBA 축소와 EXIF 회전은 전체 크기 버퍼를 하나 더 만들며, WebP 디코더는 그보다 더 쓴다.

제한값 제안:

- 컨테이너 메모리 상한 **768MB**(`--memory 768m`, 스왑 포함 같은 값). 4000만 화소 WebP 한 장(약 630MB + 기본 45MB)을 버티는 최소치다. 1단계에서 잰 여유가 1GB 미만이면 512MB로 낮추고, 그 경우 4000만 화소 PNG·WebP는 컨테이너가 OOM으로 재시작될 수 있음을 감수한다. 자동 인식(Tesseract 프로세스)을 더한 계산은 2-1절에 있다.
- uvicorn 워커 **1개**. SQLite 쓰기가 하나이고, 로그인 시도 제한이 프로세스 메모리에 있어 워커마다 따로 세게 된다.
- 이미지 디코딩 **동시 1건**. 앱이 이미 한 번에 한 배치만 처리하고 [저장소: `app/uploads.py`의 `UploadService._lock`, `store`], JPEG는 썸네일 크기로 줄여 디코딩한다 [저장소: `app/images.py`의 `_decode_small`]. 그래서 위 표에서 실제로 걸리는 값은 JPEG 32MB, PNG 330MB, WebP 629MB다.
- 업로드 임시 파일은 메모리가 아니라 디스크에. Starlette는 1MB를 넘는 파트를 임시 파일로 넘기고 [저장소: `.venv/.../starlette/formparsers.py`의 `MultiPartParser`], 위치는 `TMPDIR`을 따른다. 시작 스크립트가 `TMPDIR`을 `data/.spool`로 지정한다. pytesseract가 인식할 이미지를 잠깐 저장하는 곳도 같은 `TMPDIR`이다 [저장소: `.venv/.../pytesseract/pytesseract.py`의 `save`]. `/tmp`는 tmpfs 16MB로만 둔다(tmpfs는 메모리 상한에 포함된다).
- 나중에 들어온 기능의 메모리는 작다 [측정·저장소]:
  - 전체 백업(`GET /api/export/backup`): DB 사본과 zip을 `data/tmp/`(디스크)에 쓰고 64KB씩 흘려보낸다. 335MB짜리 백업을 만드는 동안 프로세스 메모리 증가는 0.2MB였다(B5, 이 PC). 대신 디스크 여유가 필요하다(4절).
  - CSV 가져오기는 파일 1MB·5000줄까지라 수 MB 안에서 끝난다. 통계·보유·대시보드는 거래 5,000건을 한 번 읽어 계산하고, 응답 JSON은 수십~150KB다(2-2절).
  - 그래서 2-1절의 메모리 계산(사진 디코딩과 인식이 대부분)은 그대로다.

## 2-1. 자동 인식(로컬 OCR)

계약의 "자동 인식 (로컬 OCR)" 절을 NAS에서 돌리는 설계다(`docs/api-contract.md`). 작업자 1개, 인식 전에 긴 변을 2600px 이하로 줄이고, 한 장 제한 시간은 60초다.

앱 쪽 구현(B2·B4)은 병합되었다(L4에서 코드로 확인) [저장소: `app/ocr.py`의 `prepare_image`·`TesseractEngine`, `app/config.py`의 `OCR_MAX_EDGE`·`OCR_TIMEOUT_SECONDS`]:
- 한 장을 **한 번만** 인식한다. 페이지 분할은 `--oem 1 --psm 6`(표·목록을 한 덩어리 블록으로 읽기)이고, 확대나 여러 모드 반복은 하지 않는다. 화면이 어두우면(평균 밝기 기준) 반전만 한다.
- 전처리는 원본을 열어 바로 회색조로 바꾼 뒤 원본 디코딩 결과를 닫고, 긴 변 2600px로 줄인다. JPEG는 회색조·축소 디코딩(`draft`)으로 연다. 동시에 들고 있는 것은 원본 디코딩 1장과 회색조 1장이다.
- 제한 시간은 60초로 고정이고 환경변수로 바꿀 수 없다(12절 R5).
- 아래 시간 측정은 Tesseract 기본 페이지 분할(psm 3)로 한 것이라, 앱의 psm 6에서 시간이 얼마나 다른지는 [미확인]이다.

### 엔진과 인식 데이터 후보

- 엔진: Alpine 3.24의 `tesseract-ocr` 5.5.2 [공식 27]. 이 PC는 5.4.0이다. Alpine 패키지는 OpenMP(`libgomp`)에 연결되어 있어 [공식 27] 그대로 두면 코어를 모두 쓴다. `OMP_THREAD_LIMIT=1`로 묶는다.
- 인식 데이터 후보 세 가지 [공식 28]:

| 세트 | 공식 설명 | 한국어+영어 크기 |
|---|---|---|
| `tessdata_best` | 가장 정확, 가장 느림, float 모델 | 27.9MB |
| `tessdata` | legacy와 LSTM을 함께 담음. LSTM은 best를 정수화한 것으로 best보다 빠르고 약간 덜 정확 | 38.8MB |
| `tessdata_fast` | 가장 빠름, 가장 덜 정확, best보다 작은 망 | 5.8MB |

  이 PC의 `.tools/tessdata`는 `tessdata_best`와 같은 파일이다. Alpine의 `tesseract-ocr-data-kor` 패키지 안의 파일은 `tessdata`와 같은 파일이다(둘 다 SHA-256 일치) [측정].

### 로컬 측정 [측정]

조건: 합성 이미지(맑은 고딕으로 그린 한국어·영어 화면 낱말, 상장사 이름, 날짜·시각. 금액·수량은 넣지 않았고 실제 캡처는 쓰지 않았다), Tesseract 5.4.0, `-l kor+eng`, 기본 페이지 분할, 스레드 1개, CPU 1개 고정. 같은 PC에서 다른 팀 세션이 함께 돌고 있어 시간이 흔들렸다(같은 조건 3회: best 17.8~20.1초, fast 6.6~9.5초). 메모리는 Tesseract 프로세스의 최대 작업 집합이다.

| 이미지 | best | tessdata (Alpine 데이터) | fast |
|---|---|---|---|
| 휴대폰 화면 1080×2400, 37줄 | 17.8~20.1초 / 92MB | 11.5초 / 126MB | 6.6~9.5초 / 76MB |
| 같은 화면을 1170×2600으로 확대 | 26.1초 / 98MB | 12.9초 / 126MB | 10.8초 / 82MB |
| 빽빽한 화면 1170×2600, 55줄 | 30.0초 / 106MB | 19.1초 / 126MB | 13.8초 / 86MB |
| 계약 상한 2600×2600, 두 단 110줄 | 33.3초 / **149MB** | (재지 않음) | 6.5초 / 130MB |

2600×2600에서 fast의 6.5초는 다른 측정과 맞지 않아 이상치로 본다. 메모리만 쓴다.

정확도(합성 화면이라 참고용):

- 날짜·종목 찾기는 세 세트가 비슷했다. 휴대폰 화면에서 종목 8/12, 날짜 7~8/8. 빽빽한 화면에서 날짜 10~11/11.
- 줄 전체가 정확히 맞은 줄 수(빽빽한 화면): best 32/55, fast 25/55, tessdata 4/55.
- `tessdata`(Alpine 데이터)는 한국어를 음절마다 띄어 썼고("주 문 일 자"), 빽빽한 화면 55줄을 183줄로 쪼갰으며, `--oem 1`을 주면 결과가 달라졌다. 그래서 탈락시켰다.

CPU 특성:

- DS220+의 Celeron J4025는 2코어 2.0~2.9GHz이고 SSE4.2까지만 있으며 AVX가 없다 [공식 29]. `-c dotproduct=sse`로 AVX 없는 CPU를 흉내 내면 best는 0.94~1.33배 느려졌다. 정수 모델(fast, tessdata)은 이 방법으로 흉내 내면 엉뚱한 글자가 나와 재지 못했다(가중치를 AVX2용으로 배치한 뒤 계산 경로만 바꿔서 생긴 일로 추정).
- 스레드 제한을 풀면 이 PC(16스레드)에서 2배, CPU 2개로 묶으면 1.25배 빨라졌다(best).

### NAS에서의 장당 시간 [추정]

추정식: PC 단일 스레드 측정 × SIMD 보정 1.0~1.35 × CPU 차이 2.5~3.7. CPU 차이의 상한 3.7은 Geekbench 5 단일 코어 점수(i7-1370P 1872, J4025 500, 제3자 자료 [30])다. 이 PC는 i7-1360P이고 부하 중 최고 클럭을 유지하지 못한 것으로 보인다(P코어와 E코어로 추정한 논리 CPU 0번과 15번에서 시간이 같았다). 그래서 하한을 2.5로 잡았다.

| 화면 | fast | best |
|---|---|---|
| 휴대폰 화면(37줄) | 약 17~47초 | 약 45~100초 |
| 빽빽한 화면(55줄) | 약 35~70초 | 약 75~150초 |

계약의 한 장 제한 시간 60초를 best는 대부분 넘기고, fast도 빽빽한 화면에서는 넘길 수 있다. 넘기면 그 사진은 `failed`가 되고 아무것도 채워지지 않는다. 앱은 한 장을 한 번만 인식하므로(위 구현 확인) 여러 번 인식해서 시간이 곱절이 되는 일은 없다. 참고로 확대는 이 PC 측정에서 best를 1.35배, fast를 1.1~1.6배 느리게 했는데, 앱은 확대하지 않는다.

### 인식 데이터 결정: NAS 기본은 fast

1. **시간.** best는 NAS에서 60초 제한을 넘길 가능성이 높다. 넘기면 아무것도 채워지지 않으므로 "사진을 보면 자동으로 채워져야 한다"는 요구를 지킬 수 없다.
2. **정확도.** 합성 화면에서 날짜·종목 찾기는 best와 같았고, 줄 단위 정확도는 best보다 낮았다(25 대 32/55). 실제 캡처에서의 차이는 [미확인]이다. 이 작업에서는 실제 캡처를 열지 않았다. Backend가 best로 맞춘 규칙을 fast로도 확인해야 한다(12절 R6).
3. **메모리.** 가장 적다(상한 130MB).

best도 이미지에 넣어 둔다(27.9MB). NAS 실측이 충분히 빠르면 `.env`의 `MOA_TESSDATA_DIR=/opt/tessdata/best`로 바꾸고 `up -d`만 하면 된다. 다시 빌드할 필요가 없다. Alpine 데이터 패키지는 위 측정 결과로 쓰지 않는다.

### 이미지 크기 증가 [추정]

Alpine 3.24 패키지 색인의 설치 크기 합 [공식 27]과 데이터 파일 크기다. 레이어 오버헤드는 넣지 않았다.

| 항목 | 설치 크기 | 내려받기 |
|---|---|---|
| Tesseract 5.5.2와 새로 들어오는 의존 패키지 39개(glib, icu, leptonica, cairo, pango 등) | 36.6MB | 14.6MB |
| 인식 데이터 fast(kor 1.7 + eng 4.1) | 5.8MB | 5.8MB |
| 인식 데이터 best(kor 12.5 + eng 15.4) | 27.9MB | 27.9MB |
| pytesseract, packaging | 약 0.5MB | 0.15MB |
| **합계** | **약 71MB** | **약 48MB** |

best를 빼고 빌드하면(`--build-arg TESSDATA_SETS=fast`) 약 43MB가 는다. 기반 이미지에 이미 있는 라이브러리와 겹치면 조금 줄어든다. 실제 크기는 빌드 뒤 `docker images`로 확인한다 [미확인]. 빌드할 때 NAS가 `raw.githubusercontent.com`에 접속할 수 있어야 한다.

### 메모리 상한(앱 + Tesseract 1개)

컨테이너 메모리 상한에는 앱 프로세스와 Tesseract 자식 프로세스가 함께 들어간다. 인식 전처리 값은 "원본 열기 → 긴 변 2600px로 줄이기(JPEG는 축소 디코딩) → 회색조 PNG 저장"을 흉내 내어 잰 것이다 [측정].

| 구성 요소 | 일상(휴대폰 캡처, 460만 화소 이하) | 최악(계약 상한 4000만 화소) |
|---|---|---|
| 앱 기본 | 45MB | 45MB |
| 업로드 디코딩(한 번에 한 배치) | 약 40MB | 약 610MB(WebP), 310MB(PNG) |
| 인식 전처리 | 약 62MB | 약 610MB(WebP), 380MB(PNG), 86MB(JPEG) |
| Tesseract 프로세스 | 76~92MB | 130MB(fast), 149MB(best) |

- 일상: 모두 겹쳐도 45 + 40 + 62 + 92 ≈ 240MB.
- 최악, 업로드 디코딩과 인식 전처리가 동시에 일어나면 약 1.4GB. 어떤 상한에서도 OOM이다.
- 최악, 둘이 같은 잠금을 쓰면(큰 디코딩은 한 번에 1건, Tesseract만 겹침) 45 + 610 + 150 + 15 ≈ 820MB. 768MB를 조금 넘는다.
- 12절 R1(PNG·WebP 화소 상한 1600만)까지 적용하면 45 + 260 + 150 + 15 ≈ 470MB.

제안: 상한 768MB를 유지하고, 앱이 R4(인식 전처리를 업로드 디코딩과 같은 잠금 안에서)를 지키게 한다. R1이 없으면 4000만 화소 WebP·PNG 업로드가 인식과 겹칠 때 OOM 재시작이 날 수 있다. 막으려면 `MOA_MEM_LIMIT=1g`로 올린다(1단계에서 잰 여유가 1.3GB 이상일 때만). OOM으로 재시작되면 업로드 중이던 요청은 실패하지만 배치가 원자적이라 반쯤 남지 않는다 [저장소: `app/uploads.py:126-217`]. `pending`·`running` 사진은 재시작 뒤 다시 인식된다(계약).

CPU: Tesseract 하나가 2코어 중 하나를 인식 시간 내내 쓴다. 스레드 1개와 낮은 우선순위(`deploy/tesseract-low`, nice 10)로 다른 코어를 DSM과 앱 응답에 남긴다. 인식 중 앱 응답이 실제로 느려지는지는 9단계에서 잰다 [미확인].

### 인식이 느릴 때의 사용자 경험

작업자가 1개라 k번째 사진은 k × (장당 시간) 뒤에 채워진다. fast, 휴대폰 캡처 장당 17~47초로 추정하면:

| 한 번에 올린 장수 | 마지막 사진이 채워지기까지 |
|---|---|
| 1장 | 약 20초~1분 |
| 5장 | 약 1.5~4분 |
| 20장 | 약 6~16분 |
| 기존 캡처 200장 | 약 1~3시간 |

- 업로드는 지금처럼 바로 끝나고 사진도 바로 보인다. 하지만 날짜가 채워지기 전에는 `달력`과 `종목` 탭에 나오지 않고 `캡처` 탭의 모음 `정리할 것 › 날짜 없음`에 있다가, 인식이 끝나면 옮겨 간다. 사용자는 "올렸는데 안 보인다"고 느낄 수 있다. 업로드 화면의 `인식 중…`과 `/api/analysis/status`의 `pending` 수로 알린다(계약). 남은 장수 × 장당 시간으로 "약 N분 남음"을 보여 주면 더 낫다(Frontend 제안, 선택).
- 기다리지 않고 직접 입력한 필드는 인식이 끝나도 덮어쓰지 않는다(계약 3번).
- 제한 시간을 넘긴 사진에는 "자동 인식에 실패했습니다. 직접 입력해 주세요."가 뜬다. NAS에서 이 문구가 자주 보이면 R5(제한 시간)부터 확인한다.
- **처음 대량 등록은 PC에서 한다.** NAS에서 수백 장을 인식하면 몇 시간 동안 한 코어를 쓴다. PC에서 등록·인식(best, 휴대폰 화면 장당 약 10~20초 [측정, 합성 화면])을 끝낸 뒤 데이터 폴더를 NAS로 옮긴다(6절 1번과 같은 절차). 인식 결과는 DB에 있으므로 함께 옮겨진다.
- NAS가 재시작되면 하던 인식을 처음부터 다시 한다(계약). 재부팅 직후 잠시 CPU 사용이 오른다.

## 2-2. 대량 데이터 조회 시간 (L4)

몇 년 쓴 뒤의 규모를 흉내 낸 합성 데이터로 화면이 부르는 조회를 쟀다 [측정]. 지금까지의 확인(캡처 15장·거래 25건)으로는 알 수 없던 것이다.

- 데이터: `tools/perf_seed.py seed`로 만든 거래 5,000건(종목 80개, 4년, 거래가 있는 날 1,416일), 캡처 3,000장(9×16 합성 이미지, 장마다 인식 본문 평균 470자와 "인식 완료" 상태), 거래 태그 30개, 내 모음(사진 태그) 40개. 숫자와 이름은 모두 지어낸 값이다. DB는 12.6MB.
- 방법: `tools/perf_seed.py measure`. 별도 서버 없이 한 프로세스 안에서 TestClient로, 조회마다 한 번 데운 뒤 30회. 인증·미들웨어·JSON 직렬화는 포함하고 네트워크는 뺐다. 이 PC는 i7-1360P, Windows 11, Python 3.12.3. 두 번 재서 비슷했다(아래는 첫 번째, 괄호는 두 번째 중앙값).

| 조회 | 중앙값 ms | 최대 ms | 응답 크기 | NAS 추정 중앙값 ms |
|---|---:|---:|---:|---:|
| 대시보드 전체 | 23.8 (23.1) | 28.6 | 156KB | 약 60~90 |
| 대시보드 이번 달 | 14.0 (12.7) | 22.6 | 15KB | 약 35~50 |
| 대시보드 확인된 것만 | 25.2 (22.7) | 38.6 | 153KB | 약 60~95 |
| 거래 통계 | 36.2 (21.9) | 51.2 | 78KB | 약 55~135 |
| 보유 추정 | 32.6 (27.5) | 56.3 | 17KB | 약 70~120 |
| 거래 목록 기본 | 10.0 (8.3) | 14.4 | 33KB | 약 20~40 |
| 거래 목록 필터(종목·매도·기간) | 7.3 (7.2) | 20.4 | 4KB | 약 20~30 |
| 거래 목록 태그 | 9.4 (10.9) | 13.1 | 27KB | 약 25~40 |
| 거래 태그 목록 | 6.8 (7.6) | 8.3 | 1KB | 약 15~30 |
| 캡처 목록 기본 | 20.6 (19.7) | 31.4 | 140KB | 약 50~75 |
| 캡처 `q` 검색 | 30.0 (27.4) | 42.2 | 142KB | 약 70~110 |
| 캡처 종목 | 17.8 (15.5) | 25.3 | 86KB | 약 40~65 |
| 캡처 월 | 18.8 (14.6) | 32.1 | 139KB | 약 35~70 |
| **모음 목록** | **71.6 (61.2)** | 107.0 | 50KB | **약 150~265** |
| 달력 | 6.5 (5.6) | 7.8 | 1KB | 약 15~25 |
| 종목 목록 | 8.9 (8.9) | 18.7 | 5KB | 약 20~35 |
| CSV 내보내기 | 50.5 (52.1) | 78.2 | 317KB | 약 125~195 |

- **NAS 추정은 실측이 아니다.** 2-1절의 CPU 차이(J4025가 이 PC보다 단일 코어 2.5~3.7배 느림, 제3자 벤치마크 기반)를 곱했을 뿐이다. 메모리 대역폭·디스크·인식 작업과의 경쟁은 넣지 않았다. 9단계에서 실제로 잰다.
- 이 PC에서는 모든 조회의 중앙값이 200ms 아래라 고친 것이 없다. 조회마다 6ms 안팎은 요청마다 DB 연결을 열고 세션을 확인하는 고정 비용이다(달력·거래 태그 목록이 그 정도).
- NAS에서 200ms를 넘길 수 있는 것은 **모음 목록**(캡처 탭의 `모음`)이다. 시간은 거의 전부 SQL 한 번이고, 모음 멤버 약 1.2만 행에 요청마다 자동 인덱스를 만들고 창 함수로 정렬하는 데 쓴다(조인 순서만 바꾸면 10%쯤 준다). 고치는 쪽은 Backend다(12절 R10).
- CSV 내보내기는 NAS에서 200ms 가까이 걸릴 수 있지만, 사용자가 가끔 누르는 내려받기라 화면이 멈춘 것처럼 보이지는 않는다.
- 응답 크기: 대시보드 전체(156KB)와 캡처 목록(140KB)은 휴대폰 회선(Tailscale·LTE)에서 전송 시간이 처리 시간보다 길 수 있다. 앱은 응답을 압축하지 않는다(12절 R11).
- 다시 재려면(PC, 임시 폴더):

  ```powershell
  .\.venv\Scripts\python.exe tools\perf_seed.py seed --data $env:TEMP\moa-perf
  .\.venv\Scripts\python.exe tools\perf_seed.py measure --data $env:TEMP\moa-perf
  Remove-Item -Recurse -Force $env:TEMP\moa-perf
  ```

## 3. 계정과 권한

- DSM에서 전용 로컬 사용자(예: `moa`)를 만든다. `administrators` 그룹에 넣지 않고, 공유 폴더는 전용 폴더만 읽기/쓰기, 나머지는 모두 "접근 금지", 응용 프로그램 권한은 모두 거부한다 [공식 12]. 권한 우선순위는 접근 금지 > 읽기/쓰기 > 읽기 전용이다 [공식 13].
- 이 계정은 **컨테이너 프로세스의 UID로만** 쓴다. Docker를 실행하는 것은 관리자(root)이고, 계정을 만들었다고 실행 권한이 분리되지는 않는다. `--user <UID>:<GID>`를 명시하고 실행 후 확인한다.
- 컨테이너에는 전용 공유 폴더의 `data`, `backup` 두 하위 폴더만 연결한다. Docker 소켓은 연결하지 않고, `--cap-drop ALL`, `no-new-privileges`, 읽기 전용 루트, 특권 모드 끔.
- 격리는 두 겹이다: 컨테이너가 연결된 폴더 밖을 볼 수 없고, 설령 벗어나도 그 UID는 다른 공유 폴더에 권한이 없다.
- Synology 공유 폴더는 Windows ACL 방식이다 [공식 13]. 컨테이너 UID에 ACL이 그대로 적용되는지는 [추정]이므로 7단계에서 쓰기 시험으로 확인한다.

## 4. 저장 위치

**DB·원본·썸네일 모두 내장 볼륨의 전용 공유 폴더에 둔다. 외장 하드는 백업 대상이다.**

외장 하드에 운영 데이터를 두지 않는 이유:

- 외장 드라이브의 공유 폴더(`usbshare`)는 꺼내면 자동으로 사라지고 [공식 14], Windows ACL 권한 관리를 쓸 수 없다 [공식 13]. 계정별 격리가 약해진다.
- 드라이브가 빠진 상태로 컨테이너가 뜨면 Docker가 빈 경로를 새로 만들어 앱이 빈 DB로 시작할 수 있다 [추정].
- USB 드라이브는 절전을 지원하는 것만 절전된다 [공식 15]. 깨어나는 동안 요청이 멈춘다 [추정].
- SQLite 문서는 소비자용 저장 장치가 sync를 지키지 않는 경우와 USB 분리로 인한 손상을 경고한다 [공식 7]. NTFS·exFAT이면 POSIX 권한도 없다.
- 용량은 문제가 되지 않는다. 캡처 한 장이 수백 KB~수 MB이므로 1만 장이어도 수십 GB 이하다 [추정].

내장 볼륨에 여유가 없으면 차선은 "DB·썸네일은 내장, 원본만 ext4 외장"이지만 위 위험이 남는다. 내장 볼륨 구성은 [미확인]이므로 10절 질문 2로 묻는다.

### 데이터 폴더(`data`) 안에 생기는 것

| 경로 | 내용 | 크기 |
|---|---|---|
| `moa.sqlite3` | 계정(비밀번호 해시)·세션·사진 정보·인식 결과·거래·태그·제보 | 거래 5,000건·캡처 3,000장에 12.6MB(2-2절). 인식 본문 길이에 비례한다. |
| `originals/` | 올린 원본 그대로 | 캡처 한 장 수백 KB~수 MB |
| `thumbnails/` | WebP 썸네일(긴 변 480px) | 장당 수십 KB [추정] |
| `tmp/` | 업로드 배치를 잠깐 두는 곳, **전체 백업 zip을 만드는 곳**. 앱이 시작할 때 비운다. | 평소 0. 백업 중에는 아래 |
| `.spool/` | 시작 스크립트가 지정한 `TMPDIR`(1MB 넘는 업로드 조각, Tesseract 입력 이미지) | 평소 0. 업로드 중 최대 약 300MB |
| `issues/` | 버그 제보·요청의 첨부 이미지(계약 "이슈", 이슈 하나에 3장·장당 5MB까지). | 제보 수 × 최대 15MB |

필요한 여유 공간:
- **전체 백업을 받을 때**(설정 화면 `전체 백업 받기`): `tmp/`에 DB 사본 + 원본 + 썸네일 크기의 zip이 다 만들어진 뒤 내려보낸다. 그만큼 여유가 있어야 하고, 모자라면 백업이 실패한다(데이터는 그대로). 예를 들어 캡처 3,000장이 장당 0.5MB면 약 1.5GB.
- **업로드**: 한 번에 최대 20장 × 15MB가 `.spool/`과 `tmp/`를 거쳐 `originals/`로 간다. 약 300MB.
- **DB 스냅샷**(7절): `backup/` 폴더에 DB 크기 × 14개.
- 여유 공간은 1단계에서 보고, 9단계에서 백업을 한 번 받아 시간과 크기를 적는다.

## 5. 접속

**집 안(검증 단계):** `http://<NAS IP>:8765`. `MOA_SECURE_COOKIE=0`. 공유기 포트포워딩·DMZ·UPnP는 켜지 않는다.

**외부 접속 비교:**

| 방식 | 포트 개방 | 평가 |
|---|---|---|
| **Tailscale** | 없음 [공식 16] | **추천.** 인터넷에 로그인 화면이 노출되지 않는다. 대가: 외부 서비스(Tailscale 계정)에 의존, 휴대폰에 앱 필요, NAS 노드의 키 만료(기본 180일)를 꺼야 한다 [공식 17]. DSM 7용 패키지는 Tailscale 사이트에서 받아 수동 설치한다 [공식 16]. |
| Synology VPN Server(OpenVPN) | 공유기에서 1개 | 차선. 외부 서비스 의존이 없지만 공유기 설정을 바꿔야 하고 VPN 포트가 인터넷에 보인다. PPTP는 쓰지 않는다 [공식 18]. |
| DSM 리버스 프록시 + 인증서 | 443 | 탈락(기본안으로는). 앱 로그인 화면이 인터넷 전체에 공개된다. 보안 업데이트가 끝난 DSM 7.1.1의 웹 서버를 인터넷에 내놓게 된다. |
| QuickConnect | 없음 | 탈락. Synology 자체 패키지용이고 [공식 19] 임의 컨테이너 포트는 대상이 아니다 [추정]. DSM 관리 화면을 앱 주소로 쓰지 않는다는 원칙에도 어긋난다. |
| Cloudflare Tunnel 등 | 없음 | 탈락. TLS가 제3자에서 풀리고 업로드 크기 제한이 있다 [미확인]. |

**HTTPS일 때 앱 설정(계약과 맞춤):**

- `MOA_SECURE_COOKIE=1`. **집 밖에서 열 때는 반드시 켠다**(보안 점검 P7). 이 값을 켜면 HTTP 주소로는 로그인이 유지되지 않으므로 접속 주소를 HTTPS 하나로 통일한다.
- **HSTS**: HTTPS를 끝내는 앞단에서 `Strict-Transport-Security`를 켜 브라우저가 HTTP로 내려가지 않게 한다. 앱은 이 헤더를 보내지 않는다(HTTP로 검증하는 단계까지 막지 않으려고). DSM 역방향 프록시에는 HSTS 켜기 항목이 있다고 알려져 있고, `tailscale serve`에는 헤더를 붙이는 설정이 없다 [미확인: 둘 다 직접 보지 못했다]. `*.ts.net` 이름은 tailnet 안에서만 풀리므로 HSTS가 없어도 위험이 작다.
- `MOA_ALLOWED_HOSTS=<접속 호스트>[,<집 안 주소:포트>]`: 목록 밖 `Host`로 온 요청은 400으로 거절한다(DNS 재바인딩 방지, 보안 점검 P5). 브라우저가 기본 포트로 열면 `Host`에 포트가 없으니 적지 않는다. 컨테이너 상태 점검이 쓰는 `127.0.0.1`·`localhost`는 늘 통과한다 [저장소: `app/security.py`의 `host_allowed`].
- `MOA_ALLOWED_ORIGINS=https://<접속 호스트>`. 프록시가 `Host`를 바꿔 전달하면 계약의 Origin 검사(`docs/api-contract.md:12`)가 모든 쓰기를 403으로 막으므로 항상 넣는다.
- 프록시 헤더: uvicorn은 `FORWARDED_ALLOW_IPS`에 있는 주소에서 온 `X-Forwarded-For`만 믿는다(기본 127.0.0.1) [공식 20]. 프록시를 쓸 때는 컨테이너에서 보이는 프록시 주소(Docker 브리지 게이트웨이)만 넣고, 게시 주소를 `127.0.0.1:8765`로 좁힌다. `*`는 쓰지 않는다(로그인 시도 제한을 우회할 수 있다).
- `MOA_TRUSTED_PROXY`에는 **`X-Forwarded-For`를 덧붙이는** 프록시(받은 헤더 뒤에 실제 접속 주소를 붙인다. nginx의 `proxy_add_x_forwarded_for` 같은 것)의 주소만 넣는다. 받은 헤더를 그대로 넘기는 터널을 믿으면 밖에서 보낸 가짜 주소가 접속 주소가 되어 로그인 시도 제한을 끝없이 넘을 수 있다(보안 점검 D2·P1). PC의 `start.ps1`은 프록시 헤더를 아예 믿지 않는다(`--no-proxy-headers`).
- 업로드 크기: 계약상 요청당 최대 20×15MB = 300MB. uvicorn에는 본문 크기 제한이 없고 [공식 20] 앱이 받는 도중에 막는다 [저장소: `app/guard.py`의 `limited_receive`]. 프록시를 쓰면 프록시의 본문 제한·시간 제한이 300MB 업로드를 통과시키는지 시험한다 [미확인].
- `.env`에서는 `MOA_SECURE_COOKIE`, `MOA_ALLOWED_ORIGINS`, `MOA_ALLOWED_HOSTS`, `MOA_TRUSTED_PROXY`(프록시 주소), `MOA_BIND`(게시 주소)가 이 설정들이다 [저장소: `deploy/nas.env.example`].
- Tailscale 위에서 HTTPS가 필요하면 `tailscale serve`로 tailnet 안에서만 HTTPS를 제공할 수 있다 [공식 21]. Synology 패키지에서의 동작과 전달 헤더는 [미확인].

### HTTPS와 홈 화면 설치(PWA)

앱에는 홈 화면 설치(manifest)와 오프라인 안내 화면(서비스 워커 `/sw.js`)이 있다. **서비스 워커는 보안 컨텍스트에서만 동작한다.** HTTPS이거나 `http://localhost`·`127.0.0.1`일 때만 그렇고 [공식 31], 집 안에서 `http://192.168.x.x:8765`로 열면 보안 컨텍스트가 아니다(사설 주소는 목록에 없다 [공식 31]). 그래서 HTTP로 열면 이렇게 된다.

- 로그인, 업로드, 조회, 거래 입력, 백업 등 앱 기능은 모두 그대로 된다.
- 설치 안내가 뜨지 않고, 서버에 연결할 수 없을 때 오프라인 안내 대신 브라우저 오류 화면이 나온다. 브라우저 메뉴의 "홈 화면에 추가"로 바로가기를 만들 수는 있지만 일반 웹 페이지로 열린다 [추정].

선택지(무엇을 고를지는 사용자가 정한다):

| 방식 | 포트 개방 | 장점 | 대가·위험 |
|---|---|---|---|
| **A. Tailscale HTTPS + `tailscale serve`** | 없음 | 인증서는 Let's Encrypt가 `<기기 이름>.<tailnet 이름>.ts.net`으로 발급한다 [공식 21]. tailnet 안에서만 열린다 [공식 21]. 외부 접속(5절 추천안)과 같은 길이라 설정이 하나로 끝난다. | 휴대폰이 집 안에서도 Tailscale을 켜고 ts.net 주소로 들어와야 설치된 앱이 동작한다. **기기 이름과 tailnet 이름이 인증서 투명성(CT) 공개 기록에 실린다** [공식 21]. 기기 이름에 실명·민감한 낱말을 쓰지 않는다. Let's Encrypt 인증서는 90일짜리다. `tailscale cert`로 받은 파일은 직접 갱신해야 하고 [공식 21], `serve`가 알아서 갱신하는지는 [미확인]. Synology용 Tailscale 패키지에서 `serve`가 되는지도 [미확인]. |
| B. DSM 역방향 프록시 + Let's Encrypt | 보통 80·443 [추정] | 집 안 주소 그대로 HTTPS. | 도메인이 필요하고, 발급·갱신에 인터넷에서 NAS로 들어오는 연결이 필요하다고 알려져 있다 [미확인: DSM 인증서 도움말을 읽지 못했다]. 로그인 화면과 보안 업데이트가 끝난 DSM 7.1.1의 웹 서버가 인터넷에 노출된다(5절 비교에서 탈락시킨 이유와 같다). |
| C. DSM 역방향 프록시 + 자체 서명 인증서 | 없음 | 집 안에서만 HTTPS. | 휴대폰마다 인증서를 신뢰하도록 직접 설치해야 한다. 신뢰하지 않은 인증서에서는 서비스 워커 등록이 막힌다 [추정]. 인증서를 잃거나 바꾸면 다시 설치해야 한다. |
| D. 집 안 HTTP 그대로 | 없음 | 설정이 없다. | 설치·오프라인 안내가 안 된다(위). 나머지 기능은 된다. |

**권고: 지금은 D로 집 안 검증을 끝내고(9단계), 외부 접속을 붙일 때(13단계) A로 옮긴다.** 근거는 세 가지다.
1. A는 5절 추천안(포트를 열지 않는 Tailscale)과 같은 길이라 새로 노출되는 것이 없다. 금융 기록을 담은 서버라 이 점이 가장 중요하다.
2. B는 앱과 DSM을 인터넷에 내놓는다.
3. C는 휴대폰마다 인증서를 관리해야 하고, 설치 기능 하나를 위해 들이는 수고가 크다.

A로 옮길 때의 앱 설정(14단계):
- `MOA_SECURE_COOKIE=1`
- `MOA_ALLOWED_ORIGINS=https://<기기 이름>.<tailnet 이름>.ts.net`
- `MOA_ALLOWED_HOSTS=<기기 이름>.<tailnet 이름>.ts.net`
- `MOA_BIND=127.0.0.1`: 같은 NAS의 `tailscale serve`만 앱 포트에 닿게 한다. Tailscale 문서도 백엔드를 localhost에만 열라고 권한다 [공식 21].
- `MOA_TRUSTED_PROXY=172.30.87.1`(compose 네트워크의 게이트웨이)
- `tailscale serve`가 `X-Forwarded-For`를 넣는지는 Tailscale 문서에 없다 [공식 21, 미확인]. 넣지 않으면 앱의 로그인 시도 제한이 모든 접속을 한 주소로 센다. 다른 사람이 10번 틀리면 소유자도 10분 동안 로그인할 수 없지만, tailnet 안에서만 열리므로 실제 위험은 작다.

## 6. 최초 계정 선점 방지

계정이 없는 서버에서는 계정을 만든 사람이 소유자가 된다. 밖에 열린 서버에 먼저 닿은 사람이 주인이 되지 않도록, 앱은 **설정 코드**를 요구한다(계약 "엔드포인트 › setup", 보안 점검 P2) [저장소: `app/setup_code.py`].

- 계정이 없는 서버는 시작할 때 숫자 8자리 코드를 만들어 **서버 로그에만** 찍는다(응답·파일·DB에는 없다). 같은 PC(접속 주소가 127.0.0.1·::1이고 프록시 헤더가 없는 요청)에서는 코드 없이 계정을 만들 수 있고, 그 밖에서는 계정 만들기 화면에 코드를 넣어야 한다.
- 코드를 5번 틀리면 새 코드를 만들어 다시 찍는다. 서버를 재시작해도 새 코드다. 계정이 생기면 코드는 더는 쓰이지 않는다(그 뒤 계정 만들기는 409).
- **NAS 컨테이너에서는 늘 코드가 필요하다.** 컨테이너 안에서 보면 요청이 Docker 브리지 게이트웨이(예: 172.30.87.1)에서 오므로, NAS 자신의 브라우저도 "같은 PC"가 아니다. 코드는 SSH에서 이렇게 읽는다:

  ```sh
  sudo docker logs maemae-moa 2>&1 | grep '설정 코드' | tail -1
  ```

- 남는 한계: 같은 PC에 헤더를 붙이지 않는 TCP 터널(ssh -L, socat 등)을 두고 밖에 열면, 밖의 요청도 접속 주소가 127.0.0.1이라 "같은 PC"로 보인다. 그런 구성에서는 열기 전에 계정을 먼저 만든다. 판정 근거는 `docs/security.md` P2.

설정 코드가 있어도 아래 순서는 그대로 권한다(외부에 열기 전에 계정을 끝낸다).

1. **권장: PC에서 계정을 먼저 만든 데이터 폴더를 NAS로 옮긴다.** 이미 PC에서 쓰던 `data/`가 있으면 앱의 설정 화면에서 `전체 백업 받기`로 zip을 받아 NAS의 빈 `data` 폴더에 푼다(7절 "앱에서 받은 전체 백업 zip으로 복원"과 같은 절차). 앱을 끄고 `moa.sqlite3`, `originals/`, `thumbnails/`(있으면 `issues/`도)를 그대로 복사해도 된다. NAS에서는 처음부터 `setup_required:false`라 선점할 틈이 없다. DB에는 사진 ID와 형식만 있고 절대 경로가 없어서 옮겨도 된다 [저장소: `app/database.py`의 `assets` 표, `app/uploads.py`의 `original_path`·`thumbnail_path`]. 옮긴 뒤 `verify`로 대조한다(7절).
2. NAS에서 새로 시작한다면: 외부 접속 수단(Tailscale, 포트포워딩)이 전혀 없는 상태에서 `.env`의 `MOA_ALLOW_EMPTY_DATA=1`로 컨테이너를 띄우고, 위 명령으로 설정 코드를 읽어 곧바로 계정을 만든다. 만든 뒤 `0`으로 되돌리고 `up -d`를 다시 한다.
3. 어느 쪽이든 `GET /api/auth/status`가 `setup_required:false`이고 내 계정으로 로그인되는지 확인한 뒤에만 다음 단계로 간다. 내가 만들 때 409가 나오면 컨테이너를 멈추고 데이터 폴더를 비운 뒤 다시 한다.

**빈 DB로 다시 열리는 것 막기:** 공유 폴더가 연결되지 않은 채(폴더 삭제, 암호화 폴더 미마운트 등) 컨테이너가 뜨면 앱은 빈 DB를 새로 만들고, 계정 만들기가 다시 열린다. 그래서 시작 스크립트는 `MOA_ALLOW_EMPTY_DATA=0`일 때 데이터 폴더에 `moa.sqlite3`이 없으면 시작하지 않는다 [저장소: `deploy/entrypoint.py`].

## 7. 백업과 복구

- **DB:** 실행 중인 SQLite 파일을 그냥 복사하면 깨진 사본이 될 수 있고, 저널·WAL 파일을 빼고 복사해도 안 된다 [공식 7]. `deploy/backup_db.py snapshot`이 SQLite 백업 API(Python `sqlite3.Connection.backup`)로 한 시점의 사본을 만들고, `PRAGMA integrity_check`를 통과한 것만 `backup/moa-날짜-시각.sqlite3`으로 남긴다. 기본 14개를 보관한다.
- **순서:** DB 스냅샷 → 파일 백업. 반대로 하면 DB에는 있는데 파일이 없는 사진이 생길 수 있다.
- **DB 안에 있는 것:** 계정·세션·사진 정보·인식 결과뿐 아니라 거래·태그·제보도 모두 `moa.sqlite3` 한 파일에 있다. 스냅샷 하나로 함께 보존된다.
- **원본·썸네일:** Hyper Backup으로 전용 공유 폴더(`data`, `backup`)를 외장 USB 드라이브에 여러 버전으로 백업한다. `data` 폴더째 백업하므로 제보 첨부(`data/issues/`)도 들어간다. `backup_db.py verify`는 사진의 원본·썸네일과 제보 첨부(크기)를 대조한다. 암호화를 켠다 [공식 22]. 암호를 잃으면 복구할 수 없다. Hyper Backup이 함께 가져가는 `data/moa.sqlite3`은 쓰는 도중에 찍혔을 수 있으므로 복구 때는 쓰지 않고 `backup/`의 스냅샷을 쓴다.
- **일정:** 작업 스케줄러에서 root의 사용자 정의 스크립트로 매일(예: 03:30) 아래 명령을 돌리고, Hyper Backup은 그 뒤(예: 04:00)로 잡는다. "비정상 종료 때만 실행 결과 메일"을 켠다 [공식 23]. 스크립트는 실패하면 종료 코드 1을 낸다.

  ```sh
  docker exec maemae-moa python /opt/moa/deploy/backup_db.py snapshot
  ```

- **복구 연습**(분기에 한 번, PC에서):
  1. Hyper Backup에서 `maemae-moa` 폴더를 새 위치로 복원한다 [공식 24]. PC로 옮긴다.
  2. 기록과 파일을 대조한다. 실패하면 어느 사진이 빠졌는지 나온다.

     ```powershell
     .\.venv\Scripts\python.exe deploy\backup_db.py verify --data <복원한 data 폴더> --db <복원한 backup 폴더>\moa-<최신>.sqlite3 --hash
     ```

  3. 그 스냅샷을 `<복원한 data 폴더>\moa.sqlite3`으로 복사하고(기존 `moa.sqlite3`, `moa.sqlite3-journal`은 지운다) `$env:MOA_DATA_DIR`을 그 폴더로 두고 `.\start.ps1 -Port 8774`로 띄운다.
  4. 운영 계정으로 로그인해 `/api/stats` 숫자와 사진 몇 장(원본 확대)을 운영본과 비교한다.

  `--hash` 없이는 크기만 비교하므로 크기가 같은 내용 손상은 잡지 못한다. 복구 연습에서는 `--hash`를 쓴다.

- **앱에서 받은 전체 백업 zip으로 복원**(설정 화면의 `전체 백업 받기`, `GET /api/export/backup`): Hyper Backup 없이 zip 하나만 있을 때, 또는 PC와 NAS 사이에 옮길 때 쓴다.
  - zip 안은 데이터 폴더와 같은 모양이다: `moa.sqlite3`(백업 API로 만든 한 시점의 사본, 무결성 검사 통과), `originals/`, `thumbnails/`, 그리고 백업 당시 이미 없던 파일이 있으면 그 이름을 적은 `missing-files.txt`. 계정의 비밀번호 해시도 들어 있으므로 **복원하면 백업 당시의 계정·비밀번호로 돌아간다.** zip은 데이터와 같은 수준으로 보관한다.
  - 백업 이후에 올린 사진·고친 거래는 복원하면 사라진다. 지금 데이터가 살아 있으면 먼저 지금 상태의 zip을 한 번 더 받아 둔다.
  - 기기 연결(안드로이드 앱)의 토큰 해시도 DB에 들어 있어서, **복원하면 백업 당시 연결돼 있던 앱이 다시 연결하지 않아도 계속 통한다.** 그사이 잃어버린 휴대폰이 있으면 복원 뒤 설정 화면에서 그 기기를 해제하거나 비밀번호를 바꾼다(비밀번호를 바꾸면 모든 기기 토큰이 폐기된다).

  1. **서버를 멈춘다.** NAS: `/volume1/docker/maemae-moa/`에서 `sudo docker-compose stop`(없으면 `sudo docker stop maemae-moa`). PC: `start.ps1` 창에서 Ctrl+C. 서버가 도는 중에 DB를 바꾸면 깨진다.
  2. **지금 데이터 폴더를 옆으로 옮긴다.** 덮어쓰지 않고 이름을 바꿔 남겨 둔다(예: `data` → `data-before-restore-20261128`). 복원이 확인되면 나중에 지운다. 그리고 같은 이름의 빈 `data` 폴더를 만든다. 빈 폴더에 풀어야 백업 이후에 생긴 파일이 섞이지 않는다.
  3. **zip을 빈 데이터 폴더에 푼다.** 폴더 바로 아래에 `moa.sqlite3`, `originals\`, `thumbnails\`가 오게 한다(한 단계 더 들어간 폴더가 생기면 안쪽 내용을 위로 올린다).
     - PC:

       ```powershell
       Expand-Archive -Path <받은 zip> -DestinationPath <data 폴더>
       ```

     - NAS: File Station에서 zip을 `maemae-moa/data`에 올리고 압축 풀기를 쓰거나, SSH에서 `7z x <zip> -o/volume1/maemae-moa/data`를 실행한다 [미확인: DSM 7.1.1에서 File Station의 압축 풀기 메뉴 이름과 `7z` 포함 여부].
  4. **남은 저널·WAL 파일을 지운다.** 데이터 폴더에 `moa.sqlite3-journal`, `moa.sqlite3-wal`, `moa.sqlite3-shm`이 있으면 지운다. zip에는 들어 있지 않지만, 빈 폴더가 아닌 곳에 풀었다면 이전 DB의 것이 남아 있을 수 있다. 남겨 두면 SQLite가 복원한 DB에 다른 DB의 기록을 덧대어 깨뜨린다 [공식 7]. `missing-files.txt`는 앱이 읽지 않으니 확인용으로 두어도 된다.
  5. **NAS에서는 소유자를 컨테이너 계정으로 맞춘다.** 압축을 푼 계정이 파일의 주인이 되므로 컨테이너 UID가 쓰지 못할 수 있다. `.env`의 `MOA_UID`·`MOA_GID`로 `sudo chown -R <UID>:<GID> /volume1/maemae-moa/data` [추정: 공유 폴더 ACL만으로 충분한지는 9절 7단계의 쓰기 시험처럼 확인한다].
  6. **기록과 파일을 대조한다**(PC에서, 또는 NAS의 데이터 폴더를 PC로 가져와서). `missing-files.txt`에 적힌 파일은 백업 당시에 이미 없던 것이라 여기서도 빠졌다고 나온다.

     ```powershell
     .\.venv\Scripts\python.exe deploy\backup_db.py verify --data <data 폴더> --hash
     ```

  7. **서버를 시작한다.** NAS: `sudo docker-compose up -d`(또는 `sudo docker start maemae-moa`). PC: `$env:MOA_DATA_DIR`을 그 폴더로 두고 `.\start.ps1`.
  8. **확인한다.** 백업 당시의 계정·비밀번호로 로그인하고, 대시보드 거래 수와 `/api/stats`의 사진 수가 백업 시점과 같은지, 사진 몇 장의 원본(확대)이 열리는지, 사진 한 장을 올려 쓰기가 되는지 본다. 이상하면 서버를 멈추고 2에서 옮겨 둔 폴더를 `data`로 되돌린다.

## 8. 업데이트와 되돌리기

2026-12-06부터는 아래 2~4를 `deploy/push-to-nas.ps1`과 `deploy/nas-install.sh`가 한다("실제 이관 절차" C). 사본 위치는 `src-<해시>/` 대신 `/volume1/docker/maemae-moa/src`(이전 것은 `src.prev`) 하나이고, 이미지 태그로 판을 구분한다. 아래는 손으로 할 때의 같은 내용이다.

1. 업데이트 전에 DB 스냅샷을 만들고(7절 명령) `/api/stats` 숫자를 적어 둔다.
2. PC에서 깨끗한 사본을 만들어 NAS의 `/volume1/docker/maemae-moa/src-<해시>/`에 올려 푼다. 저장소 폴더를 통째로 올리지 않는다(`data/`, `.venv` 유입 방지). `<해시>`는 짧은 커밋 해시 7자(`git rev-parse --short=7 HEAD`)로 맞춘다. 앱이 화면에 보여 주는 커밋과 같은 꼴이다.

   ```powershell
   git -c core.autocrlf=false archive --format=zip -o maemae-moa-<해시>.zip <해시>
   ```

   `core.autocrlf=false`를 붙이는 이유: 이 PC는 `core.autocrlf=true`라 그냥 `git archive`를 하면 `.gitattributes`로 LF를 정하지 않은 파일을 CRLF로 바꿔 담는다. `VERSION`이 `0.7.0\r\n`으로 들어가는 것을 확인했고, 붙이면 `0.7.0\n`이다 [측정]. `deploy/`는 `deploy/.gitattributes`로 LF가 고정되어 있어 어느 쪽이든 LF다 [측정]. Python·HTML은 CRLF여도 동작하지만, 저장소와 같은 바이트로 빌드하는 편이 안전하다.

3. 새 태그로 이미지를 빌드한다. 이전 태그 이미지는 지우지 않는다. 같은 해시를 `MOA_COMMIT`으로 넘겨 이미지에 커밋을 새긴다(컨테이너에는 `.git`이 없다).

   ```sh
   cd /volume1/docker/maemae-moa/src-<해시> && sudo docker build -f deploy/Dockerfile --build-arg MOA_COMMIT=<해시> -t maemae-moa:<해시> .
   ```

   빌드 중 `빌드 중단: … 가 없습니다`가 나오면 사본에 앱 파일(`VERSION`, 종목명 사전, 화면 파일, 글꼴)이 빠진 것이다. 사본을 다시 만든다.

4. `.env`의 `MOA_IMAGE_TAG`를 새 해시로 바꾸고 `sudo docker-compose up -d`. 데이터는 연결한 폴더에 있으므로 유지된다.
5. 확인: `sudo docker ps`의 상태, `sudo docker logs maemae-moa`의 `[매매모아] 버전 <VERSION> · <해시>` 줄(새 해시인지), 로그인, `/api/stats` 숫자 일치, 사진 열기, 업로드 한 장. 설정 화면 맨 아래(`GET /api/version`)에도 같은 버전·커밋이 보여야 한다.
6. 실패하면 `MOA_IMAGE_TAG`를 이전 해시로 되돌리고 `up -d`. 새 버전이 DB 구조를 바꿨다면 컨테이너를 멈추고 1의 스냅샷을 `data/moa.sqlite3`으로 되돌린 뒤 올린다(업데이트 이후 변경은 잃는다).

## 9. 구축 순서

각 단계는 사용자가 직접 한다. 괄호는 되돌리는 방법.

| # | 할 일 | 확인 |
|---|---|---|
| 0 | DSM을 올릴지 정한다(10절 질문 1). 올린다면 이 순서 전에 한다. | 제어판 > 정보 센터의 DSM 버전 |
| 1 | 리소스 모니터에서 평소 메모리 사용량을 본다. 내장 볼륨의 파일 시스템과 여유 공간을 본다. | 여유 메모리 1GB 이상이면 상한 768MB, 아니면 512MB |
| 2 | 내장 볼륨에 공유 폴더 `maemae-moa`를 만들고 그 안에 `data`, `backup` 폴더를 만든다. (공유 폴더 삭제) | File Station에 보인다 |
| 3 | 사용자 `moa`를 만든다: 관리자 그룹 제외, `maemae-moa`만 읽기/쓰기, 나머지 접근 금지, 응용 프로그램 모두 거부. (사용자 삭제) | 사용자 편집 화면의 권한 미리보기 |
| 4 | 패키지 센터에서 Docker를 설치하고, 제어판 > 터미널에서 SSH를 켠다. 공유기에 22번 포트포워딩이 없는지 본다. (SSH 끄기, 패키지 제거) | `ssh <관리자>@<NAS IP>` 후 `sudo docker version`에 엔진 버전이 나온다 |
| 5 | 기반 이미지 시험: `sudo docker run --rm python:3.12-alpine3.24 python -c "import threading as t; x=t.Thread(target=print,args=('ok',)); x.start(); x.join()"` | `ok`가 나온다. 오류면 1절 "조심할 것"대로 |
| 6 | 8절 2~3번대로 소스 사본을 올리고 이미지를 빌드한다. 빌드 중에 인식 데이터를 GitHub에서 받는다. (`sudo docker rmi maemae-moa:<해시>`) | `sudo docker images`에 태그가 보이고 크기가 2-1절 추정(기존 + 약 71MB)과 비슷하다 |
| 7 | `/volume1/docker/maemae-moa/`에 `deploy/docker-compose.yml`을 복사하고, `deploy/nas.env.example`을 `.env`로 복사해 채운다(`id moa`로 UID·GID 확인, 태그, 처음이면 `MOA_ALLOW_EMPTY_DATA=1`). 그 폴더에서 `sudo docker-compose up -d`. (`sudo docker-compose down`) | `sudo docker ps`에 Up, `sudo docker exec maemae-moa id`가 moa의 UID(0이 아님). `sudo docker logs maemae-moa`에 `[매매모아] 자동 인식: …` 줄이 있다. 시작을 거부하거나 인식 경고가 있으면 같은 로그에 사유가 나온다 |
| 8 | 6절대로 소유자 계정을 확정한다. | `http://<NAS IP>:8765/api/auth/status`가 `setup_required:false` |
| 9 | 집 안 검증: 휴대폰(Wi-Fi)으로 로그인, 여러 장 업로드, 검색, 원본 확대. 그동안 리소스 모니터와 `sudo docker stats`를 본다. | 11절 조건 1·5(내부망) |
| 9-1 | 자동 인식 시간 재기: 평소 캡처 5장을 한 번에 올리고 마지막 사진이 채워질 때까지 시간을 잰다. 그동안 다른 화면(검색)을 열어 응답을 본다. 인식 데이터별 한 장 시간은 아래 명령으로 잰다. | 장당 시간이 제한 시간(60초, R5 적용 후 그 값)의 절반 이하면 그대로. best가 절반 이하면 best로 바꾸는 것을 검토한다. `OOMKilled`는 `false` |
| 10 | 격리 확인. | 11절 조건 2 |
| 11 | 백업 일정과 Hyper Backup 작업을 만들고 복구 연습을 한 번 한다. | 11절 조건 4 |
| 12 | 컨테이너를 지우고 같은 명령으로 다시 만든다. NAS도 한 번 재시작한다. | 11절 조건 3 |
| 13 | 외부 접속: NAS와 휴대폰에 Tailscale을 설치하고 같은 계정으로 로그인, 관리 콘솔에서 NAS의 키 만료를 끈다. (패키지 제거) | 11절 조건 5(외부망) |
| 14 | (홈 화면 설치를 쓰기로 했을 때) 5절 "HTTPS와 홈 화면 설치"의 A: 관리 콘솔에서 HTTPS를 켜고, NAS에서 `tailscale serve`로 `127.0.0.1:8765`를 내보낸다. `.env`를 그 절의 값으로 바꾸고 `up -d`. (`tailscale serve`를 끄고 `.env` 되돌리기) | 휴대폰에서 `https://<기기 이름>.<tailnet 이름>.ts.net`으로 로그인, 브라우저의 설치 안내 또는 "홈 화면에 추가" 뒤 앱이 주소창 없이 열린다. 서버를 멈추면 오프라인 안내가 나온다. `http://<NAS IP>:8765`로는 접속되지 않는다(`MOA_BIND=127.0.0.1`) |

`.env`는 NAS에서 편집한다. Windows 메모장으로 고쳐 올리면 줄바꿈(CRLF) 때문에 값 끝에 보이지 않는 문자가 붙을 수 있다.

9-1단계에서 인식 데이터별 한 장 시간을 재는 명령(미검증 초안). `<사진 ID>.<확장자>`는 `data/originals/`에 있는 실제 파일 이름이다. 결과 글자는 버리고 걸린 시간만 본다.

```sh
for set in fast best; do
  echo "== $set"
  sudo docker exec -e TESSDATA_PREFIX=/opt/tessdata/$set maemae-moa \
    sh -c 'time /opt/moa/deploy/tesseract-low /data/originals/<사진 ID>.<확장자> stdout -l kor+eng > /dev/null'
done
```

앱은 인식 전에 긴 변을 2600px 이하로 줄이므로, 이 명령으로 잰 시간은 휴대폰 캡처에서는 앱과 비슷하고 큰 사진에서는 앱보다 길게 나온다.

7단계에서 `docker-compose` 명령이 없으면 같은 내용을 `docker run`으로 실행한다(미검증 초안, `<>`는 채울 값):

```sh
sudo docker run -d --name maemae-moa --restart unless-stopped \
  --user <UID>:<GID> --read-only --tmpfs /tmp:size=16m \
  --cap-drop ALL --security-opt no-new-privileges:true \
  --memory 768m --memory-swap 768m \
  -e MOA_DATA_DIR=/data -e MOA_SECURE_COOKIE=0 -e MOA_ALLOW_EMPTY_DATA=<처음만 1> -e TZ=Asia/Seoul \
  -v /volume1/maemae-moa/data:/data -v /volume1/maemae-moa/backup:/backup \
  -p 8765:8765 maemae-moa:<해시>
```

자동 인식 설정(`MOA_OCR`, `MOA_TESSERACT_CMD`, `MOA_TESSDATA_DIR`, `MOA_OCR_LANG`, `OMP_THREAD_LIMIT`)은 이미지에 기본값이 들어 있어 이 명령에서는 생략했다. 바꿀 때만 `-e`로 넘긴다. compose와 같은 설정 전체(네트워크, `apk`·`secrets` 읽기 전용 연결, 상태 점검, F16·F17·F18 환경변수)는 `deploy/nas-install.sh`의 `docker run`이 기준이다.

DSM 7.2 이상이면: 4단계가 Container Manager 설치로 바뀌고, 5단계 문제가 사라지며(엔진 20.10.23 이상 [공식 4]), 7단계를 Project 화면에서 같은 compose 파일로 할 수 있다.

## 10. 사용자에게 물어야 할 것

1. **DSM을 7.3(LTS) 이상으로 올릴 것인가?** 7.1.1은 DS220+에서 보안 업데이트가 끝났다. 올리면 되돌릴 수 없다. 답에 따라 Docker 패키지와 구축 순서가 달라진다.
2. **내장 드라이브 구성:** 베이에 드라이브가 몇 개, 볼륨의 파일 시스템(Btrfs/ext4)과 여유 공간은? DS220+는 Btrfs를 지원한다 [공식 25].
3. **외장 하드:** 파일 시스템(NTFS/exFAT/ext4)과 현재 용도는? 백업 대상으로 써도 되는가, 항상 연결해 두는가?
4. **외부 접속이 필요한가?** 필요하면 Tailscale 계정(외부 서비스)을 써도 되는가, 아니면 공유기 설정을 바꾸는 Synology VPN Server 쪽인가?
5. **집 안에서도 VPN을 켠 채로 쓸 것인가?** 그렇다면 최종 상태에서 LAN의 평문 HTTP 포트를 닫을 수 있다.
6. **PC에서 이미 쓰던 `data/`가 있는가?** 있으면 NAS로 옮기는 것으로 시작한다.
7. **NAS에서 지금 돌리는 다른 패키지**(Photos, Drive 등)가 있는가? 메모리 여유가 달라진다.
8. **RAM 증설(4GB 추가)** 의향이 있는가? 필수는 아니다.
9. SSH와 명령줄을 직접 쓸 수 있는가? 어렵다면 작업 스케줄러에서 스크립트를 실행하는 절차로 바꿔 쓴다.
10. **NAS에서 자동 인식이 장당 20초~1분 걸려도 괜찮은가?** 20장을 올리면 다 채워지기까지 15분 안팎이다(2-1절 추정). 괜찮지 않으면 NAS에서는 인식을 끄고(`MOA_OCR=off`) PC에서 인식한 데이터를 옮기는 방식도 있다.
11. **기존 캡처의 대량 등록을 PC에서 끝내고 NAS로 옮겨도 되는가?** NAS에서 하면 수백 장에 몇 시간이 걸린다.
12. **홈 화면 설치(앱처럼 열기)와 오프라인 안내가 필요한가?** 필요하면 HTTPS가 있어야 한다. 권고는 Tailscale HTTPS(5절 A)다. 이 경우 NAS의 Tailscale 기기 이름이 공개 인증서 기록에 실리므로 실명·민감한 낱말이 없는 이름을 정한다. 필요 없으면 집 안 HTTP 그대로 써도 기능은 모두 된다.

## 11. 4단계 완료 조건 확인 방법

`docs/roadmap.md:46-52`의 다섯 가지.

| 조건 | 확인 방법 |
|---|---|
| 1. 업로드·검색 중 메모리와 응답성 측정 | 휴대폰으로 20장 묶음 업로드, 검색, 원본 열기를 하면서 `sudo docker stats maemae-moa`의 MEM USAGE 최대값과 DSM 리소스 모니터의 메모리·스왑을 적는다. 큰 사진(1200만 화소 이상) 한 장도 올려 본다. `sudo docker inspect maemae-moa --format '{{.State.OOMKilled}} {{.RestartCount}}'`가 `false 0`. 분석은 9-1단계: 5장을 올려 마지막 사진이 채워질 때까지의 시간, 그동안의 MEM USAGE 최대값(2-1절 일상 추정 약 240MB와 비교), 인식 중 검색 화면 응답 시간을 적는다. 조회 시간은 2-2절 추정과 비교한다: PC 브라우저의 개발자 도구(네트워크 탭)로 홈(`/api/dashboard`), 캡처 탭의 모음(`/api/collections`), 캡처 목록(`/api/assets`)의 응답 시간을 인식이 멈춰 있을 때와 돌고 있을 때 각각 적는다. |
| 2. 앱 계정이 다른 공유 폴더에 접근하지 않음 | `sudo docker inspect maemae-moa --format '{{json .Mounts}}'`에 `data`, `backup` 둘뿐. `sudo docker exec maemae-moa id`가 moa의 UID. `sudo docker exec maemae-moa ls /volume1`이 실패. `sudo -u moa ls /volume1/<다른 공유 폴더>`가 권한 거부 [미확인: DSM에서 `sudo -u` 동작]. |
| 3. 재배포 후 원본·DB 유지 | 재배포 전후 `/api/stats` 숫자가 같고, 같은 사진의 원본이 열리고, 로그인 계정이 그대로다. NAS 재시작 뒤에도 컨테이너가 스스로 올라온다. |
| 4. 새 저장 위치에 복구 | 7절 복구 연습. `backup_db.py verify --hash`가 "모든 기록의 원본과 썸네일이 있습니다"로 끝나고, 복원한 폴더로 띄운 앱의 `/api/stats`가 운영본과 같고 원본·썸네일이 보인다. |
| 5. 내부망·외부망 접속 | 내부망: 집 Wi-Fi에서 `http://<NAS IP>:8765`. 외부망: Wi-Fi를 끄고 LTE + Tailscale 켠 상태에서 tailnet 주소로 로그인·업로드. 추가로 LTE + Tailscale 끈 상태에서는 **접속되지 않아야** 한다(인터넷에 노출되지 않았다는 확인). |

## 12. 앱에 필요한 변경(Lead에게)

병합된 앱 코드를 읽고 확인했다(L4에서 다시 확인). 배포의 전제 다섯 가지는 이미 충족되어 있어 변경이 필요 없다.

| 전제 | 확인 |
|---|---|
| 모든 영속 데이터가 `MOA_DATA_DIR` 아래, DB에 절대 경로 없음 | `moa.sqlite3`, `originals/`, `thumbnails/`, `tmp/` [저장소: `app/runtime.py`의 `Runtime.ensure_ready`]. 경로는 ID와 형식으로 만든다 [저장소: `app/uploads.py`의 `original_path`·`thumbnail_path`]. 전체 백업도 `tmp/` 안에서 만든다 [저장소: `app/backup.py`의 `build_archive`]. |
| 업로드를 메모리에 통째로 올리지 않음, 데이터 폴더 밖에 쓰지 않음 | 파일을 하나씩 읽고 임시 배치는 `data/tmp/` [저장소: `app/uploads.py`의 `_read`·`_store_batch`]. Starlette 임시 파일은 `TMPDIR`을 따르므로 시작 스크립트가 지정한다. |
| 이미지 디코딩 동시 1건, 화소 수는 디코딩 전에 검사 | [저장소: `app/uploads.py`의 `UploadService._lock`, `app/images.py`의 `inspect`(`MAX_PIXELS`)·`_decode_small`] |
| 로그인 제한의 IP는 `request.client.host`만 사용 | [저장소: `app/main.py`의 `_client_ip`, `app/account.py`(비밀번호 변경)]. uvicorn이 신뢰하는 프록시의 헤더만 반영된다. |
| 본문 크기 제한을 받는 도중에 적용 | [저장소: `app/guard.py`의 `limited_receive`·`_reject`] |

남은 요구사항(L4에서 상태를 다시 확인했다):

- **R1 (계약 검토, 미반영)** WebP는 4000만 화소 한 장에 약 630MB를 쓴다 [측정]. WebP 화소 상한을 1600만(약 260MB)으로 낮추면 컨테이너 상한을 512MB로 줄일 수 있다. 지금도 `MAX_PIXELS`는 4000만이라 상한 768MB가 필요하다 [저장소: `app/config.py`].
- **R2 (되돌리기 안전, 일부 반영)** 지금 앱은 DB 구조 판을 2로 두고, 시작할 때 판을 낮추지 않는다 [저장소: `app/database.py`의 `Database.initialize`, `SCHEMA_VERSION`]. 남은 문제는 두 가지다. 하나는 이 앱이 아는 것보다 높은 판의 DB를 만나도 멈추지 않는다는 것이다. 다른 하나는 1판 시절 이미지로 되돌리면 그 앱이 판을 1로 덮어쓴다는 것이다(다시 올리면 이전이 처음부터 돈다. 이전 자체는 여러 번 돌아도 결과가 같게 짜여 있다). 판을 올리는 업데이트 전에는 8절 1번의 스냅샷을 꼭 남긴다. 거래 원장 표(`trades`, `trade_tags`)는 판 번호 없이 없는 표만 만드는 방식이라 되돌려도 깨지지 않는다 [저장소: `app/ledger.py`의 `initialize`].
- **R3 (권장, 미반영)** 루트에 `.dockerignore`(`data/`, `.venv/`, `.git/`, `tests/`, `.tools/`, `.demo/`)를 둔다. 루트 파일이라 Lead 소유다. 없어도 `git archive` 사본으로 빌드하면 같은 효과다.

자동 인식(N3)으로 생긴 요구사항. 처음에는 계약을 보고 썼고, L4에서 병합된 구현(B2·B4)과 대조했다.

- **R4 (필수, 메모리, 일부 반영)** 인식 전처리가 회색조로 먼저 바꾸고 원본 디코딩 결과를 바로 닫아 한 장의 메모리는 줄었다 [저장소: `app/ocr.py`의 `prepare_image`]. 하지만 인식 작업자(`app/analysis.py`의 `_process`)는 업로드 디코딩과 다른 잠금에서 돈다. 그래서 4000만 화소 WebP 업로드 디코딩(약 610MB)과 다른 큰 사진의 인식 전처리가 겹치면 768MB를 넘을 수 있다. 전처리의 원본 디코딩을 업로드 디코딩과 같은 잠금 안에서 하거나, R1로 화소 상한을 낮춘다.
- **R5 (필수, 계약 변경, 미반영)** 한 장 제한 시간을 환경변수로 바꿀 수 있게 한다(예: `MOA_OCR_TIMEOUT`, 기본 60). NAS에서는 180으로 둔다. 지금은 `OCR_TIMEOUT_SECONDS = 60`으로 고정이다 [저장소: `app/config.py`]. DS220+에서는 fast도 빽빽한 화면에서 60초를 넘길 수 있다(2-1절 추정). 정해지면 `deploy/`에 반영한다.
- **R6 (확인 요청)** B2에서 실제 캡처로 규칙을 맞출 때 best를 썼다면, 같은 캡처를 fast(`deploy/fetch_tessdata.py`로 받을 수 있다)로도 돌려 채워지는 비율을 비교해 달라. 크게 떨어지면 NAS 기본을 best로 바꾸고 R5의 제한 시간을 더 늘려야 한다. 비교 결과는 이 문서에서 확인하지 못했다 [미확인].
- **R7 (해결)** 앱은 한 장을 한 번만 인식한다(psm 6, 어두운 화면만 반전, 확대 없음) [저장소: `app/ocr.py`]. 여러 번 인식해서 시간이 곱절이 되는 문제는 없다.
- **R8 (권장, 미반영)** `analysis.engine`에 인식 데이터 이름을 넣는다(예: `tesseract 5.5.2 (kor+eng, fast)`). 지금은 `tesseract <판> (<언어>)`뿐이다 [저장소: `app/ocr.py`의 `_probe`]. PC와 NAS의 결과를 구분하고, 나중에 best로 다시 인식할 사진을 고를 수 있다.
- **R9 (계약 검토, 미반영)** 긴 변 2600px 기준 축소는 세로로 긴 스크롤 캡처의 글자를 읽을 수 없게 만든다. 예를 들어 1080×8000은 351×2600이 되어 글자 높이가 1/3로 준다. 총 화소 기준 축소나 세로 분할을 검토해 달라. Tesseract 메모리는 입력 화소가 많을수록 늘었으므로(260만 화소 92MB → 676만 화소 149MB, best) 상한도 화소 수로 두는 것이 메모리 계획과 맞다.

L4(대량 데이터)로 생긴 요구사항:

- **R10 (권장, Backend)** 모음 목록(`GET /api/collections`)이 NAS에서 200ms를 넘길 수 있다(2-2절 추정 약 150~265ms). 원인은 `app/collections_api.py`의 `_COLLECTIONS_SQL` 한 번이다. 모음 멤버 약 1.2만 행(캡처 3,000장)에 요청마다 자동 인덱스를 만들고, 창 함수로 세 번 정렬한다. 단계별로 재면 멤버 만들기 14ms, `ranked` 조인 +17ms, 창 함수 +30ms다(이 PC). 조인 순서를 바꾸는 것(`CROSS JOIN`)만으로는 62→56ms로 10%쯤 준다. 고칠 방법은 두 가지다.
  1. 결과를 캐시하고, 사진·태그·종목이 바뀔 때 무효로 한다. 모음은 캡처를 올리거나 고칠 때만 바뀐다.
  2. 사진을 순위대로 한 번 읽어(3,000행) 파이썬에서 모음별로 나눈다. 앞 4장만 고르면 되므로 정렬이 한 번으로 준다.
- **R11 (검토, Lead)** 응답 압축이 없다. 대시보드 전체 156KB, 캡처 목록 140KB(2-2절)는 휴대폰 회선에서 처리 시간보다 전송이 길 수 있다. Starlette의 `GZipMiddleware`를 붙이면 JSON은 대개 몇 분의 1로 준다 [추정]. 다만 압축된 응답에 비밀과 사용자 입력이 섞이면 BREACH류 공격이 문제가 되므로, 붙일 범위(예: 큰 목록 JSON만)를 계약으로 정한다.
- **R12 (B7과 함께)** 이슈 기능이 들어오면 `tools/issues.py`(데이터 폴더의 DB를 직접 읽는 개발 도구)를 NAS DB에 어떻게 쓸지 정한다. 이미지에 넣어 `sudo docker exec maemae-moa python /opt/moa/tools/issues.py list`로 쓰거나, 스냅샷을 PC로 가져와 쓴다. 지금 `Dockerfile`은 `tools/`를 넣지 않는다(아직 없는 파일을 `COPY`하면 빌드가 실패한다). 앱의 `VERSION` 읽기는 끝의 줄바꿈(CRLF 포함)을 떼야 한다(8절 2번).

- **참고** pytesseract의 `nice` 인자를 쓰면 `deploy/tesseract-low` 없이도 우선순위를 낮출 수 있다 [저장소: `.venv/.../pytesseract/pytesseract.py`의 `run_tesseract`]. 앱이 그렇게 하면 감싸기 스크립트는 빼도 된다(둘 다 있어도 문제는 없다).
- **알림** `deploy/backup_db.py verify`와 `deploy/entrypoint.py`는 DB 파일 이름(`moa.sqlite3`), `assets` 표의 `id·format·size·sha256` 열, 원본·썸네일 파일 이름 규칙에 의존한다. Backend가 이를 바꾸면 함께 고쳐야 한다. 구조가 다르면 `verify`는 추측하지 않고 실패한다. L4에서 다시 대조했고 지금 앱과 맞는다.

## 확인하지 못한 것

- NAS의 실제 메모리 여유, 내장 볼륨 구성, 외장 하드 파일 시스템.
- 이미지 빌드와 컨테이너 실행 전체(로컬에 Docker 없음). 엔진 20.10.3에서 `python:3.12-alpine3.24`가 문제없이 도는지, compose 파일의 옵션(`mem_limit`, `memswap_limit`, 고정 서브넷, `tmpfs`)을 DSM의 Docker가 모두 받아들이는지.
- DSM 7.1.1 Docker 패키지에 `docker-compose`가 들어 있는지, 컨테이너 UID에 공유 폴더 ACL이 기대대로 적용되는지.
- 시작 스크립트와 백업 스크립트는 Windows에서만 돌려 봤다. 리눅스 컨테이너 안에서의 동작(파일 권한, `docker exec`으로 실행)은 NAS에서 확인해야 한다.
- Synology용 Tailscale 패키지에서 `tailscale serve` 동작과 전달 헤더, DSM 리버스 프록시의 업로드 크기 제한.
- 메모리 측정은 Windows에서 한 것이다. 리눅스 컨테이너에서도 화소 버퍼 크기는 같지만 수치는 NAS에서 다시 잰다.
- 자동 인식: 컨테이너 안 Tesseract 5.5.2(Alpine, musl)의 시간과 메모리, `deploy/tesseract-low`(busybox `nice`)의 동작, DS220+에서의 실제 장당 시간. 2-1절의 NAS 시간은 모두 추정이다.
- 정수 모델(fast)이 AVX 없는 CPU에서 얼마나 느려지는지(이 PC에서 흉내 낼 수 없었다).
- 실제 캡처에서 fast와 best의 정확도 차이. 이 작업에서는 실제 캡처를 열지 않았고 합성 화면으로만 비교했다.
- 앱의 인식 구현(B2): 코드는 L4에서 대조했다(2-1절). 앱의 페이지 분할(psm 6)에서의 장당 시간은 재지 않았다(2-1절 측정은 psm 3).
- 이미지 빌드 때 NAS에서 `raw.githubusercontent.com`에 접속할 수 있는지.
- (L4) 새로 더한 빌드 확인 줄(`for need in …`, `ls web/fonts/*.woff2`)과 `ARG/ENV MOA_COMMIT`이 Alpine의 `sh`와 Docker 20.10.3에서 그대로 도는지. 문법은 POSIX 셸 범위로 썼지만 빌드해 보지 못했다. 시작 스크립트의 버전 한 줄은 Windows에서만 돌려 봤다.
- (L4) 2-2절의 NAS 조회 시간은 CPU 비율을 곱한 추정이다. 실제 DS220+에서, 그리고 인식이 돌고 있는 동안의 조회 시간은 9단계에서 잰다.
- (L4) 5절 "HTTPS와 홈 화면 설치": Synology용 Tailscale 패키지에서 `tailscale serve`와 인증서 자동 갱신, `X-Forwarded-For` 전달. DSM 인증서 도움말(Let's Encrypt 발급 조건)은 본문을 읽지 못해 확인하지 못했다. 자체 서명 인증서에서 휴대폰 브라우저가 서비스 워커를 등록하는지.
- (L4) 전체 백업 zip을 만들 때 NAS 디스크에서 걸리는 시간. 이 PC에서는 335MB에 6~7초였다(B5).

## 출처

1. Synology Software Life Cycle Policy (2026-10-13): https://global.download.synology.com/download/Document/Software/WhitePaper/Os/DSM/All/enu/Software_Life_Cycle_Policy_enu.pdf
2. DSM 릴리스 노트(모델 DS220+ 선택): https://www.synology.com/en-global/releaseNote/DSM
3. Docker 패키지 릴리스 노트: https://www.synology.com/en-global/releaseNote/Docker
4. Container Manager 릴리스 노트: https://www.synology.com/en-global/releaseNote/ContainerManager
5. Python 3.9 패키지 릴리스 노트: https://www.synology.com/en-global/releaseNote/Python3.9
6. VMM 메모리 계산: https://kb.synology.com/en-global/DSM/tutorial/How_many_virtual_machines_can_I_run_on_my_Synology_NAS
7. SQLite: https://www.sqlite.org/howtocorrupt.html , https://www.sqlite.org/wal.html
8. Docker Engine 20.10 릴리스 노트: https://docs.docker.com/engine/release-notes/20.10/
9. Docker 패키지 도움말(컨테이너 만들기): https://kb.synology.com/en-us/DSM/help/Docker/docker_container
10. 터미널(SSH): https://kb.synology.com/en-global/DSM/help/DSM/AdminCenter/system_terminal?version=7
11. DS220+ 제품 사양(검색 요약으로 확인): https://global.download.synology.com/download/Document/Hardware/ProductSpec/DiskStation/20-year/DS220+/enu/Product_Spec_DS220+_enu.pdf
12. 사용자 만들기: https://kb.synology.com/en-global/DSM/help/DSM/AdminCenter/file_user_create?version=7
13. 공유 폴더 권한: https://kb.synology.com/en-global/DSM/help/DSM/AdminCenter/file_share_privilege?version=7
14. 외부 장치: https://kb.synology.com/en-global/DSM/help/DSM/AdminCenter/system_externaldevice_devicelist?version=7
15. 드라이브 절전: https://kb.synology.com/en-global/DSM/help/DSM/AdminCenter/system_hardware_hibernation?version=7
16. Tailscale on Synology: https://tailscale.com/kb/1131/synology
17. Tailscale 키 만료: https://tailscale.com/kb/1028/key-expiry
18. VPN Server: https://kb.synology.com/en-global/DSM/help/VPNCenter/vpn_setup?version=7
19. QuickConnect: https://kb.synology.com/en-us/DSM/help/DSM/AdminCenter/connection_quickconnect?version=7
20. uvicorn 설정: https://uvicorn.dev/settings/
21. Tailscale Serve: https://tailscale.com/kb/1312/serve , HTTPS: https://tailscale.com/kb/1153/enabling-https
22. Hyper Backup 대상: https://kb.synology.com/en-global/DSM/help/HyperBackup/data_backup_destination?version=7
23. 작업 스케줄러: https://kb.synology.com/en-global/DSM/help/DSM/AdminCenter/system_taskscheduler?version=7
24. Hyper Backup 복원: https://kb.synology.com/en-global/DSM/help/HyperBackup/restore?version=7
25. Btrfs 지원 모델: https://kb.synology.com/en-global/DSM/tutorial/Which_Synology_NAS_models_support_the_Btrfs_file_system
26. 리버스 프록시(로그인 포털 고급): https://kb.synology.com/en-global/DSM/help/DSM/AdminCenter/system_login_portal_advanced?version=7
27. Alpine 3.24 패키지 색인(x86_64 main·community `APKINDEX`, `tesseract-ocr` 5.5.2-r0와 의존성·설치 크기): https://dl-cdn.alpinelinux.org/alpine/v3.24/ , Python 이미지 태그: https://hub.docker.com/_/python
28. Tesseract 인식 데이터 설명: https://tesseract-ocr.github.io/tessdoc/Data-Files.html , 저장소: https://github.com/tesseract-ocr/tessdata_best , https://github.com/tesseract-ocr/tessdata_fast , https://github.com/tesseract-ocr/tessdata
29. Intel Celeron J4025 사양: https://www.intel.com/content/www/us/en/products/sku/197307/intel-celeron-processor-j4025-4m-cache-up-to-2-90-ghz/specifications.html , Synology 모델별 CPU 표: https://kb.synology.com/en-global/DSM/tutorial/What_kind_of_CPU_does_my_NAS_have
30. Geekbench 5 단일 코어 비교(제3자 자료): https://technical.city/en/cpu/Celeron-J4025-vs-Core-i7-1370P
31. 서비스 워커와 보안 컨텍스트(MDN): https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API , https://developer.mozilla.org/en-US/docs/Web/Security/Secure_Contexts
