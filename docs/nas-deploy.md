# NAS 서버 구축 방안 (N1)

대상: Synology DS220+, RAM 2GB, DSM 7.1.1. 설계 문서다. NAS에는 접속하지 않았고 아무 설정도 바꾸지 않았다.

근거 표기: **[공식]** 공식 문서에서 확인(출처는 문서 끝), **[저장소]** 이 저장소에서 확인, **[측정]** 로컬 측정, **[추정]** 근거는 있으나 확인하지 못함, **[미확인]** NAS에서 직접 봐야 아는 것.

## 배포 파일

`deploy/`에 있다. 로컬 PC에 Docker가 없어 이미지 빌드와 컨테이너 실행은 해 보지 못했다.

| 파일 | 역할 | 검증 상태 |
|---|---|---|
| `deploy/Dockerfile` | 앱 이미지. 기반 `python:3.12-alpine`, root가 아닌 UID로 실행. | **미검증 초안.** 빌드해 보지 못했다. 잠금 파일의 모든 패키지에 Python 3.12·musl·x86_64용 휠이 있다는 것만 PyPI에서 확인했다. |
| `deploy/docker-compose.yml` | 실행 정의: UID, 읽기 전용 루트, 메모리 상한, 연결 폴더 2개, 상태 점검. | **미검증 초안.** YAML 문법과 `.env` 변수 이름 대조만 했다. DSM의 docker-compose로 실행해 보지 못했다. |
| `deploy/nas.env.example` | compose가 읽는 설정 예시. 비밀값 없음. | compose의 변수 14개와 이름이 일치함을 확인. |
| `deploy/entrypoint.py` | 컨테이너 시작 스크립트. 데이터 폴더 확인, 업로드 임시 폴더 지정, uvicorn 실행. | **로컬 검증**(Windows, 실제 앱, 포트 8774). 컨테이너 안에서는 미검증. |
| `deploy/backup_db.py` | DB 스냅샷(`snapshot`)과 기록·파일 대조(`verify`). | **로컬 검증**(Windows, 실제 앱). 컨테이너 안에서는 미검증. |

로컬 검증 내용(임시 폴더, 합성 이미지, 일회용 계정으로 31개 항목 통과): 데이터 폴더가 없거나 DB 없이 비어 있으면 시작을 거부한다. 1MB가 넘는 업로드의 임시 파일이 `data/.spool`에 생겼다가 사라진다. 업로드가 진행되는 중에 뜬 스냅샷이 무결성 검사를 통과한다. 원본·썸네일과 스냅샷만 새 폴더로 옮겨 앱을 띄우면 같은 계정으로 로그인되고 `/api/stats`가 같으며 원본이 열린다. 원본이 없거나 잘리거나(`--hash`를 주면) 내용이 바뀐 경우 `verify`가 실패한다.

## 1. 추천안

**Docker 패키지 위에 앱 컨테이너 1개를 올린다. 관리자가 아닌 전용 계정의 UID로 실행하고, 내장 볼륨의 전용 공유 폴더 하나만 연결하고, 메모리 상한 768MB·uvicorn 워커 1개로 제한한다. 집 안에서 HTTP로 검증한 뒤 외부 접속은 포트를 열지 않는 VPN(Tailscale)으로 한다. 외장 하드는 백업 대상으로만 쓴다.**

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

- **엔진이 20.10.3으로 오래됐다.** Docker는 20.10.10에서야 기본 seccomp 정책에 `clone3`을 넣었다 [공식 8]. 최신 Debian 기반 Python 이미지는 스레드 생성에 `clone3`을 쓰므로 20.10.3에서 "can't start new thread"로 실패할 수 있다 [추정]. 그래서 기반 이미지는 Alpine(`python:3.12-alpine`)을 기본으로 하고, 구축 순서 5단계에서 실제로 스레드가 도는지 먼저 시험한다. 실패하면 DSM을 7.2 이상으로 올리는 것이 정석이고, `seccomp=unconfined`는 격리를 낮추는 차선이다.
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

- 컨테이너 메모리 상한 **768MB**(`--memory 768m`, 스왑 포함 같은 값). 4000만 화소 WebP 한 장(약 630MB + 기본 45MB)을 버티는 최소치다. 1단계에서 잰 여유가 1GB 미만이면 512MB로 낮추고, 그 경우 4000만 화소 PNG·WebP는 컨테이너가 OOM으로 재시작될 수 있음을 감수한다.
- uvicorn 워커 **1개**. SQLite 쓰기가 하나이고, 로그인 시도 제한이 프로세스 메모리에 있어 워커마다 따로 세게 된다.
- 이미지 디코딩 **동시 1건**. 앱이 이미 한 번에 한 배치만 처리하고 [저장소: `app/uploads.py:69-70,88`], JPEG는 썸네일 크기로 줄여 디코딩한다 [저장소: `app/images.py:82-84`]. 그래서 위 표에서 실제로 걸리는 값은 JPEG 32MB, PNG 330MB, WebP 629MB다.
- 업로드 임시 파일은 메모리가 아니라 디스크에. Starlette는 1MB를 넘는 파트를 임시 파일로 넘기고 [저장소: `.venv/.../starlette/formparsers.py:135,218`], 위치는 `TMPDIR`을 따른다. 시작 스크립트가 `TMPDIR`을 `data/.spool`로 지정한다. `/tmp`는 tmpfs 16MB로만 둔다(tmpfs는 메모리 상한에 포함된다).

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

- `MOA_SECURE_COOKIE=1`. 이 값을 켜면 HTTP 주소로는 로그인이 유지되지 않으므로 접속 주소를 HTTPS 하나로 통일한다.
- `MOA_ALLOWED_ORIGINS=https://<접속 호스트>`. 프록시가 `Host`를 바꿔 전달하면 계약의 Origin 검사(`docs/api-contract.md:12`)가 모든 쓰기를 403으로 막으므로 항상 넣는다.
- 프록시 헤더: uvicorn은 `FORWARDED_ALLOW_IPS`에 있는 주소에서 온 `X-Forwarded-For`만 믿는다(기본 127.0.0.1) [공식 20]. 프록시를 쓸 때는 컨테이너에서 보이는 프록시 주소(Docker 브리지 게이트웨이)만 넣고, 게시 주소를 `127.0.0.1:8765`로 좁힌다. `*`는 쓰지 않는다(로그인 시도 제한을 우회할 수 있다).
- 업로드 크기: 계약상 요청당 최대 20×15MB = 300MB. uvicorn에는 본문 크기 제한이 없고 [공식 20] 앱이 받는 도중에 막는다 [저장소: `app/guard.py:72-79`]. 프록시를 쓰면 프록시의 본문 제한·시간 제한이 300MB 업로드를 통과시키는지 시험한다 [미확인].
- `.env`에서는 `MOA_SECURE_COOKIE`, `MOA_ALLOWED_ORIGINS`, `MOA_TRUSTED_PROXY`(프록시 주소), `MOA_BIND`(게시 주소)가 이 설정들이다 [저장소: `deploy/nas.env.example`].
- Tailscale 위에서 HTTPS가 필요하면 `tailscale serve`로 tailnet 안에서만 HTTPS를 제공할 수 있다 [공식 21]. Synology 패키지에서의 동작과 전달 헤더는 [미확인].

## 6. 최초 계정 선점 방지

앱은 처음 접속한 사람이 소유자가 된다(`docs/api-contract.md:20`). 외부에 열기 전에 끝낸다.

1. **권장: PC에서 계정을 먼저 만든 데이터 폴더를 NAS로 옮긴다.** 이미 PC에서 쓰던 `data/`가 있으면 앱을 끄고 `moa.sqlite3`, `originals/`, `thumbnails/`를 그대로 복사한다. NAS에서는 처음부터 `setup_required:false`라 선점할 틈이 없다. DB에는 사진 ID와 형식만 있고 절대 경로가 없어서 옮겨도 된다 [저장소: `app/database.py:25-43`, `app/uploads.py:72-76`]. 옮긴 뒤 `verify`로 대조한다(7절).
2. NAS에서 새로 시작한다면: 외부 접속 수단(Tailscale, 포트포워딩)이 전혀 없는 상태에서 `.env`의 `MOA_ALLOW_EMPTY_DATA=1`로 컨테이너를 띄우고 곧바로 계정을 만든다. 만든 뒤 `0`으로 되돌리고 `up -d`를 다시 한다.
3. 어느 쪽이든 `GET /api/auth/status`가 `setup_required:false`이고 내 계정으로 로그인되는지 확인한 뒤에만 다음 단계로 간다. 내가 만들 때 409가 나오면 컨테이너를 멈추고 데이터 폴더를 비운 뒤 다시 한다.

**빈 DB로 다시 열리는 것 막기:** 공유 폴더가 연결되지 않은 채(폴더 삭제, 암호화 폴더 미마운트 등) 컨테이너가 뜨면 앱은 빈 DB를 새로 만들고, 계정 만들기가 다시 열린다. 그래서 시작 스크립트는 `MOA_ALLOW_EMPTY_DATA=0`일 때 데이터 폴더에 `moa.sqlite3`이 없으면 시작하지 않는다 [저장소: `deploy/entrypoint.py`].

## 7. 백업과 복구

- **DB:** 실행 중인 SQLite 파일을 그냥 복사하면 깨진 사본이 될 수 있고, 저널·WAL 파일을 빼고 복사해도 안 된다 [공식 7]. `deploy/backup_db.py snapshot`이 SQLite 백업 API(Python `sqlite3.Connection.backup`)로 한 시점의 사본을 만들고, `PRAGMA integrity_check`를 통과한 것만 `backup/moa-날짜-시각.sqlite3`으로 남긴다. 기본 14개를 보관한다.
- **순서:** DB 스냅샷 → 파일 백업. 반대로 하면 DB에는 있는데 파일이 없는 사진이 생길 수 있다.
- **원본·썸네일:** Hyper Backup으로 전용 공유 폴더(`data`, `backup`)를 외장 USB 드라이브에 여러 버전으로 백업한다. 암호화를 켠다 [공식 22]. 암호를 잃으면 복구할 수 없다. Hyper Backup이 함께 가져가는 `data/moa.sqlite3`은 쓰는 도중에 찍혔을 수 있으므로 복구 때는 쓰지 않고 `backup/`의 스냅샷을 쓴다.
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

## 8. 업데이트와 되돌리기

1. 업데이트 전에 DB 스냅샷을 만들고(7절 명령) `/api/stats` 숫자를 적어 둔다.
2. PC에서 깨끗한 사본을 만들어 NAS의 `/volume1/docker/maemae-moa/src-<해시>/`에 올려 푼다. 저장소 폴더를 통째로 올리지 않는다(`data/`, `.venv` 유입 방지).

   ```powershell
   git archive --format=zip -o maemae-moa-<해시>.zip <해시>
   ```

3. 새 태그로 이미지를 빌드한다. 이전 태그 이미지는 지우지 않는다.

   ```sh
   cd /volume1/docker/maemae-moa/src-<해시> && sudo docker build -f deploy/Dockerfile -t maemae-moa:<해시> .
   ```

4. `.env`의 `MOA_IMAGE_TAG`를 새 해시로 바꾸고 `sudo docker-compose up -d`. 데이터는 연결한 폴더에 있으므로 유지된다.
5. 확인: `sudo docker ps`의 상태, 로그인, `/api/stats` 숫자 일치, 사진 열기, 업로드 한 장.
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
| 5 | 기반 이미지 시험: `sudo docker run --rm python:3.12-alpine python -c "import threading as t; x=t.Thread(target=print,args=('ok',)); x.start(); x.join()"` | `ok`가 나온다. 오류면 1절 "조심할 것"대로 |
| 6 | 8절 2~3번대로 소스 사본을 올리고 이미지를 빌드한다. (`sudo docker rmi maemae-moa:<해시>`) | `sudo docker images`에 태그가 보인다 |
| 7 | `/volume1/docker/maemae-moa/`에 `deploy/docker-compose.yml`을 복사하고, `deploy/nas.env.example`을 `.env`로 복사해 채운다(`id moa`로 UID·GID 확인, 태그, 처음이면 `MOA_ALLOW_EMPTY_DATA=1`). 그 폴더에서 `sudo docker-compose up -d`. (`sudo docker-compose down`) | `sudo docker ps`에 Up, `sudo docker exec maemae-moa id`가 moa의 UID(0이 아님). 시작을 거부하면 `sudo docker logs maemae-moa`에 사유가 나온다 |
| 8 | 6절대로 소유자 계정을 확정한다. | `http://<NAS IP>:8765/api/auth/status`가 `setup_required:false` |
| 9 | 집 안 검증: 휴대폰(Wi-Fi)으로 로그인, 여러 장 업로드, 검색, 원본 확대. 그동안 리소스 모니터와 `sudo docker stats`를 본다. | 11절 조건 1·5(내부망) |
| 10 | 격리 확인. | 11절 조건 2 |
| 11 | 백업 일정과 Hyper Backup 작업을 만들고 복구 연습을 한 번 한다. | 11절 조건 4 |
| 12 | 컨테이너를 지우고 같은 명령으로 다시 만든다. NAS도 한 번 재시작한다. | 11절 조건 3 |
| 13 | 외부 접속: NAS와 휴대폰에 Tailscale을 설치하고 같은 계정으로 로그인, 관리 콘솔에서 NAS의 키 만료를 끈다. (패키지 제거) | 11절 조건 5(외부망) |

`.env`는 NAS에서 편집한다. Windows 메모장으로 고쳐 올리면 줄바꿈(CRLF) 때문에 값 끝에 보이지 않는 문자가 붙을 수 있다.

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

## 11. 4단계 완료 조건 확인 방법

`docs/roadmap.md:46-52`의 다섯 가지.

| 조건 | 확인 방법 |
|---|---|
| 1. 업로드·검색 중 메모리와 응답성 측정 | 휴대폰으로 20장 묶음 업로드, 검색, 원본 열기를 하면서 `sudo docker stats maemae-moa`의 MEM USAGE 최대값과 DSM 리소스 모니터의 메모리·스왑을 적는다. 큰 사진(1200만 화소 이상) 한 장도 올려 본다. `sudo docker inspect maemae-moa --format '{{.State.OOMKilled}} {{.RestartCount}}'`가 `false 0`. 분석(3단계)은 이번 범위 밖이라 측정 대상이 없다. |
| 2. 앱 계정이 다른 공유 폴더에 접근하지 않음 | `sudo docker inspect maemae-moa --format '{{json .Mounts}}'`에 `data`, `backup` 둘뿐. `sudo docker exec maemae-moa id`가 moa의 UID. `sudo docker exec maemae-moa ls /volume1`이 실패. `sudo -u moa ls /volume1/<다른 공유 폴더>`가 권한 거부 [미확인: DSM에서 `sudo -u` 동작]. |
| 3. 재배포 후 원본·DB 유지 | 재배포 전후 `/api/stats` 숫자가 같고, 같은 사진의 원본이 열리고, 로그인 계정이 그대로다. NAS 재시작 뒤에도 컨테이너가 스스로 올라온다. |
| 4. 새 저장 위치에 복구 | 7절 복구 연습. `backup_db.py verify --hash`가 "모든 기록의 원본과 썸네일이 있습니다"로 끝나고, 복원한 폴더로 띄운 앱의 `/api/stats`가 운영본과 같고 원본·썸네일이 보인다. |
| 5. 내부망·외부망 접속 | 내부망: 집 Wi-Fi에서 `http://<NAS IP>:8765`. 외부망: Wi-Fi를 끄고 LTE + Tailscale 켠 상태에서 tailnet 주소로 로그인·업로드. 추가로 LTE + Tailscale 끈 상태에서는 **접속되지 않아야** 한다(인터넷에 노출되지 않았다는 확인). |

## 12. 앱에 필요한 변경(Lead에게)

병합된 앱 코드를 읽고 확인했다. 배포의 전제 다섯 가지는 이미 충족되어 있어 변경이 필요 없다.

| 전제 | 확인 |
|---|---|
| 모든 영속 데이터가 `MOA_DATA_DIR` 아래, DB에 절대 경로 없음 | `moa.sqlite3`, `originals/`, `thumbnails/`, `tmp/` [저장소: `app/runtime.py:46-54`]. 경로는 ID와 형식으로 만든다 [저장소: `app/uploads.py:72-76`]. |
| 업로드를 메모리에 통째로 올리지 않음, 데이터 폴더 밖에 쓰지 않음 | 파일을 하나씩 읽고 임시 배치는 `data/tmp/` [저장소: `app/uploads.py:106-111,127`]. Starlette 임시 파일은 `TMPDIR`을 따르므로 시작 스크립트가 지정한다. |
| 이미지 디코딩 동시 1건, 화소 수는 디코딩 전에 검사 | [저장소: `app/uploads.py:88`, `app/images.py:56-58,82-84`] |
| 로그인 제한의 IP는 `request.client.host`만 사용 | [저장소: `app/main.py:76-77`]. uvicorn이 신뢰하는 프록시의 헤더만 반영된다. |
| 본문 크기 제한을 받는 도중에 적용 | [저장소: `app/guard.py:72-79,123-125`] |

남은 요구사항:

- **R1 (계약 검토)** WebP는 4000만 화소 한 장에 약 630MB를 쓴다 [측정]. WebP 화소 상한을 1600만(약 260MB)으로 낮추면 컨테이너 상한을 512MB로 줄일 수 있다. 그대로 두면 상한 768MB가 필요하다.
- **R2 (되돌리기 안전)** `Database.initialize()`가 시작할 때마다 `PRAGMA user_version = 1`을 다시 쓴다 [저장소: `app/database.py:79,94-96`]. 나중에 DB 구조 버전 2가 생기면, 되돌린 구버전 앱이 버전 표시를 1로 덮어써 신·구 구조를 구분할 수 없게 된다. 구조를 바꾸는 버전을 낼 때 "기존 버전이 더 높으면 덮어쓰지 않고 명확한 오류로 멈춘다"로 고쳐야 한다. 지금은 버전이 1뿐이라 문제가 없다.
- **R3 (권장)** 루트에 `.dockerignore`(`data/`, `.venv/`, `.git/`, `tests/`)를 둔다. 루트 파일이라 Lead 소유다. 없어도 `git archive` 사본으로 빌드하면 같은 효과다.
- **알림** `deploy/backup_db.py verify`와 `deploy/entrypoint.py`는 DB 파일 이름(`moa.sqlite3`), `assets` 표의 `id·format·size·sha256` 열, 원본·썸네일 파일 이름 규칙에 의존한다. Backend가 이를 바꾸면 함께 고쳐야 한다. 구조가 다르면 `verify`는 추측하지 않고 실패한다.

## 확인하지 못한 것

- NAS의 실제 메모리 여유, 내장 볼륨 구성, 외장 하드 파일 시스템.
- 이미지 빌드와 컨테이너 실행 전체(로컬에 Docker 없음). 엔진 20.10.3에서 `python:3.12-alpine`이 문제없이 도는지, compose 파일의 옵션(`mem_limit`, `memswap_limit`, 고정 서브넷, `tmpfs`)을 DSM의 Docker가 모두 받아들이는지.
- DSM 7.1.1 Docker 패키지에 `docker-compose`가 들어 있는지, 컨테이너 UID에 공유 폴더 ACL이 기대대로 적용되는지.
- 시작 스크립트와 백업 스크립트는 Windows에서만 돌려 봤다. 리눅스 컨테이너 안에서의 동작(파일 권한, `docker exec`으로 실행)은 NAS에서 확인해야 한다.
- Synology용 Tailscale 패키지에서 `tailscale serve` 동작과 전달 헤더, DSM 리버스 프록시의 업로드 크기 제한.
- 메모리 측정은 Windows에서 한 것이다. 리눅스 컨테이너에서도 화소 버퍼 크기는 같지만 수치는 NAS에서 다시 잰다.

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
