# NAS 서버 구축 방안 (N1)

대상: Synology DS220+, RAM 2GB, DSM 7.1.1. 설계 문서다. NAS에는 접속하지 않았고 아무 설정도 바꾸지 않았다.

근거 표기: **[공식]** 공식 문서에서 확인(출처는 문서 끝), **[저장소]** 이 저장소에서 확인, **[측정]** 로컬 측정, **[추정]** 근거는 있으나 확인하지 못함, **[미확인]** NAS에서 직접 봐야 아는 것.

`deploy/`의 Dockerfile·compose·백업 스크립트 초안은 이 문서 다음 커밋에서 추가한다. 아래 명령과 Dockerfile 초안은 모두 **미검증 초안**이다(로컬 PC에 Docker가 없어 빌드해 보지 못했다).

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
- `docker-compose` 명령이 7.1.1 패키지에 들어 있는지는 [미확인]. 없어도 되도록 아래 순서는 `docker run`으로 적었다.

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
- uvicorn 워커 **1개**. SQLite 쓰기가 하나이고, 로그인 시도 제한이 프로세스 메모리에 있으면 워커마다 따로 세게 된다.
- 이미지 디코딩 **동시 1건**(앱 요구사항 R3). 두 장이 동시에 풀리면 상한을 넘는다.
- 업로드 임시 파일은 메모리가 아니라 디스크에. Starlette는 1MB를 넘는 파트를 임시 파일로 넘기고 [저장소: `.venv/.../starlette/formparsers.py:135,218`], 위치는 `TMPDIR`을 따른다. 컨테이너에서 `TMPDIR`을 데이터 폴더 아래로 지정하고 `/tmp`를 tmpfs로 크게 잡지 않는다(tmpfs는 메모리 상한에 포함된다).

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
- 업로드 크기: 계약상 요청당 최대 20×15MB = 300MB. uvicorn에는 본문 크기 제한이 없으므로 [공식 20] 앱이 지켜야 하고(R5), 프록시를 쓰면 프록시의 본문 제한·시간 제한이 300MB 업로드를 통과시키는지 시험한다 [미확인].
- Tailscale 위에서 HTTPS가 필요하면 `tailscale serve`로 tailnet 안에서만 HTTPS를 제공할 수 있다 [공식 21]. Synology 패키지에서의 동작과 전달 헤더는 [미확인].

## 6. 최초 계정 선점 방지

앱은 처음 접속한 사람이 소유자가 된다(`docs/api-contract.md:20`). 외부에 열기 전에 끝낸다.

1. **권장: PC에서 계정을 먼저 만든 데이터 폴더를 NAS로 옮긴다.** 이미 PC에서 쓰던 `data/`가 있으면 앱을 끄고 그대로 복사한다. NAS에서는 처음부터 `setup_required:false`라 선점할 틈이 없다. (조건: DB에 절대 경로가 없어야 한다, R1.)
2. NAS에서 새로 시작한다면: 외부 접속 수단(Tailscale, 포트포워딩)이 전혀 없는 상태에서 컨테이너를 띄우고 곧바로 계정을 만든다.
3. 어느 쪽이든 `GET /api/auth/status`가 `setup_required:false`이고 내 계정으로 로그인되는지 확인한 뒤에만 다음 단계로 간다. 내가 만들 때 409가 나오면 컨테이너를 멈추고 데이터 폴더를 비운 뒤 다시 한다.

## 7. 백업과 복구

- **DB:** 실행 중인 SQLite 파일을 그냥 복사하면 깨진 사본이 될 수 있고, WAL 파일을 빼고 복사해도 안 된다 [공식 7]. SQLite 백업 API(Python `sqlite3.Connection.backup`)로 스냅샷을 만들고 `PRAGMA integrity_check`를 통과한 것만 `backup/` 폴더에 남긴다. 스크립트는 `deploy/`에 추가 예정.
- **순서:** DB 스냅샷 → 파일 백업. 반대로 하면 DB에는 있는데 파일이 없는 사진이 생길 수 있다.
- **원본·썸네일:** Hyper Backup으로 전용 공유 폴더를 외장 USB 드라이브에 여러 버전으로 백업한다. 암호화를 켠다 [공식 22]. 암호를 잃으면 복구할 수 없다.
- **일정:** 작업 스케줄러의 사용자 정의 스크립트로 매일 스냅샷, 그 뒤에 Hyper Backup. 비정상 종료 때만 메일을 받게 할 수 있다 [공식 23].
- **복구 연습:** 백업을 PC의 새 폴더로 복원 [공식 24] → DB 스냅샷을 앱의 DB 파일 이름으로 놓기 → `MOA_DATA_DIR`을 그 폴더로 두고 PC에서 앱 실행 → 로그인해 `/api/stats` 숫자와 사진 몇 장(원본 확대)을 운영본과 대조한다. 분기에 한 번.

## 8. 업데이트와 되돌리기

1. 업데이트 전에 DB 스냅샷을 만들고 `/api/stats` 숫자를 적어 둔다.
2. PC에서 `git archive`로 만든 깨끗한 사본을 NAS에 올린다(저장소 폴더를 통째로 올리지 않는다: `data/`, `.venv` 유입 방지).
3. 새 태그(커밋 해시)로 이미지를 빌드한다. 이전 태그 이미지는 지우지 않는다.
4. 컨테이너를 새 태그로 다시 만든다. 데이터는 연결한 폴더에 있으므로 유지된다.
5. 확인: 상태 응답, 로그인, `/api/stats` 숫자 일치, 사진 열기, 업로드 한 장.
6. 실패하면 이전 태그로 다시 만든다. 새 버전이 DB 구조를 바꿨다면 1의 스냅샷으로 DB를 되돌린다(업데이트 이후 변경은 잃는다).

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
| 6 | 소스 사본을 `/volume1/docker/maemae-moa/src/`에 올리고 빌드: `sudo docker build -f deploy/Dockerfile -t maemae-moa:<해시> .` (`sudo docker rmi`) | `sudo docker images`에 태그가 보인다 |
| 7 | `id moa`로 UID·GID를 확인하고 아래 명령으로 실행한다. (`sudo docker rm -f maemae-moa`) | `sudo docker ps`에 Up, `sudo docker exec maemae-moa id`가 moa의 UID(0이 아님) |
| 8 | 6절대로 소유자 계정을 확정한다. | `http://<NAS IP>:8765/api/auth/status`가 `setup_required:false` |
| 9 | 집 안 검증: 휴대폰(Wi-Fi)으로 로그인, 여러 장 업로드, 검색, 원본 확대. 그동안 리소스 모니터와 `sudo docker stats`를 본다. | 11절 조건 1·5(내부망) |
| 10 | 격리 확인. | 11절 조건 2 |
| 11 | 백업 일정과 Hyper Backup 작업을 만들고 복구 연습을 한 번 한다. | 11절 조건 4 |
| 12 | 컨테이너를 지우고 같은 명령으로 다시 만든다. NAS도 한 번 재시작한다. | 11절 조건 3 |
| 13 | 외부 접속: NAS와 휴대폰에 Tailscale을 설치하고 같은 계정으로 로그인, 관리 콘솔에서 NAS의 키 만료를 끈다. (패키지 제거) | 11절 조건 5(외부망) |

7단계 실행 명령(미검증 초안, `<>`는 채울 값):

```sh
sudo docker run -d --name maemae-moa --restart unless-stopped \
  --user <UID>:<GID> --read-only --cap-drop ALL --security-opt no-new-privileges \
  --memory 768m --memory-swap 768m \
  -e MOA_DATA_DIR=/data -e MOA_SECURE_COOKIE=0 -e TMPDIR=/data/.tmp -e TZ=Asia/Seoul \
  -v /volume1/maemae-moa/data:/data -v /volume1/maemae-moa/backup:/backup \
  -p 8765:8765 maemae-moa:<해시>
```

Dockerfile 초안(미검증, `deploy/Dockerfile`로 추가 예정):

```dockerfile
ARG BASE_IMAGE=python:3.12-alpine
FROM ${BASE_IMAGE}
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 MOA_DATA_DIR=/data
WORKDIR /opt/moa
COPY requirements.lock.txt ./
RUN python -m pip install --only-binary=:all: -r requirements.lock.txt
COPY app ./app
COPY web ./web
RUN python -m compileall -q app
EXPOSE 8765
USER 65534:65534
CMD ["python", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8765", "--workers", "1", "--no-server-header"]
```

`TMPDIR=/data/.tmp` 폴더는 미리 만들어 두어야 한다(없으면 Python이 `/tmp`로 넘어가는데 읽기 전용 루트라 실패한다). 다음 커밋의 시작 스크립트가 이를 대신한다.

DSM 7.2 이상이면: 4단계가 Container Manager 설치로 바뀌고, 5단계 문제가 사라지며(엔진 20.10.23 이상 [공식 4]), 7단계를 Project 화면의 compose로 할 수 있다.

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
| 4. 새 저장 위치에 복구 | 7절 복구 연습. 복원한 폴더로 띄운 앱의 `/api/stats`가 운영본과 같고 원본·썸네일이 보인다. |
| 5. 내부망·외부망 접속 | 내부망: 집 Wi-Fi에서 `http://<NAS IP>:8765`. 외부망: Wi-Fi를 끄고 LTE + Tailscale 켠 상태에서 tailnet 주소로 로그인·업로드. 추가로 LTE + Tailscale 끈 상태에서는 **접속되지 않아야** 한다(인터넷에 노출되지 않았다는 확인). |

## 12. 앱에 필요한 변경(Lead에게)

앱 코드가 아직 이 브랜치에 없어 구현을 보지 못했다. 이미 그렇게 되어 있으면 변경은 필요 없다.

- **R1 (필수)** 모든 영속 데이터가 `MOA_DATA_DIR` 아래에만 있고, DB에 절대 경로를 저장하지 않는다. DB 파일 이름과 폴더 구조를 문서로 남긴다. 복구·이전의 전제다.
- **R2 (필수)** 업로드 임시 파일을 메모리에 통째로 올리지 않고 `TMPDIR` 또는 데이터 폴더 아래에 쓴다. 데이터 폴더 밖에는 아무것도 쓰지 않는다(읽기 전용 루트, 임의의 비root UID).
- **R3 (필수)** 이미지 디코딩 동시 1건. JPEG는 썸네일을 먼저 만들고(디코더 축소) 회전은 그 뒤에. 화소 수는 디코딩 전에 헤더로 검사.
- **R4 (필수)** 로그인 제한의 IP는 `request.client.host`만 쓴다. `X-Forwarded-For`를 앱에서 직접 읽지 않는다(uvicorn이 신뢰할 프록시만 반영한다).
- **R5 (필수)** 크기 제한(파일 15MB, 요청 20개)을 `Content-Length`가 아니라 받는 도중에 적용한다.
- **R6 (계약 검토)** WebP는 4000만 화소 한 장에 약 630MB를 쓴다. WebP 화소 상한을 1600만(약 260MB)으로 낮추면 컨테이너 상한을 512MB로 줄일 수 있다.
- **R7 (권장)** DB 구조 버전을 기록하고, 구버전 앱이 신버전 DB를 만나면 명확한 오류로 멈춘다(되돌리기 안전).
- **R8 (권장)** 루트에 `.dockerignore`(`data/`, `.venv/`, `.git/`, `tests/`)를 둔다. 루트 파일이라 Lead 소유.

## 확인하지 못한 것

- NAS의 실제 메모리 여유, 내장 볼륨 구성, 외장 하드 파일 시스템.
- Dockerfile·실행 명령 전체(로컬에 Docker 없음). 엔진 20.10.3에서 `python:3.12-alpine`이 문제없이 도는지, 잠금 파일의 모든 패키지에 musl용 휠이 있는지.
- DSM 7.1.1 Docker 패키지에 `docker-compose`가 들어 있는지, 컨테이너 UID에 공유 폴더 ACL이 기대대로 적용되는지.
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
