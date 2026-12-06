#!/bin/sh
# 매매모아 NAS 설치·업데이트 스크립트(POSIX sh). 미검증 초안이다(docs/nas-deploy.md "실제 이관 절차").
#
# NAS에서 관리자 계정으로, 올려 둔 소스 사본 안에서 실행한다. 여러 번 실행해도 된다.
#   sudo sh /volume1/docker/maemae-moa/src/deploy/nas-install.sh [커밋 해시]
#   sudo sh .../nas-install.sh --import-zip /volume1/homes/<관리자>/maemae-moa-backup.zip   # PC 데이터 옮기기
#
# 하는 일
#   1. 전용 계정(moa)이 있고 관리자가 아닌지 확인한다. 없으면 DSM에서 만드는 방법을 알려 주고 멈춘다.
#   2. 공유 폴더 안의 data·backup·apk·secrets 폴더를 만들고 소유자를 moa로 맞춘다.
#   3. 이미지 maemae-moa:<커밋 7자>를 빌드한다(이미 있으면 건너뛴다. 다시 빌드: --rebuild).
#   4. /volume1/docker/maemae-moa/ 에 docker-compose.yml 을 두고 .env 를 만든다(있으면 MOA_IMAGE_TAG만 바꾼다).
#   5. (--import-zip) 앱의 "전체 백업 받기" zip을 빈 data 폴더에 moa 소유로 풀고 기록과 파일을 대조한다.
#   6. docker compose(또는 docker-compose)로, 둘 다 없으면 같은 설정의 docker run으로 컨테이너를 띄운다.
#   7. http://127.0.0.1:<포트>/api/auth/status 로 상태를 확인한다.
#
# 커밋 해시는 인자로 주거나, 없으면 소스 사본의 .moa-commit 파일(push-to-nas.ps1이 만든다)에서 읽는다.
# 환경변수로 바꿀 수 있는 것: MOA_USER(기본 moa), MOA_SHARE(기본 /volume1/maemae-moa),
# MOA_INSTALL_DIR(기본 /volume1/docker/maemae-moa).

set -eu

APP_USER=${MOA_USER:-moa}
SHARE=${MOA_SHARE:-/volume1/maemae-moa}
INSTALL_DIR=${MOA_INSTALL_DIR:-/volume1/docker/maemae-moa}
PROJECT=maemae-moa
CONTAINER=maemae-moa
IMAGE=maemae-moa
FALLBACK_NETWORK=maemae-moa-net

# DSM의 sudo는 PATH가 짧다. Docker 패키지(7.1)와 Container Manager(7.2+)의 실행 파일 위치를 더한다.
PATH=$PATH:/usr/local/bin:/usr/local/sbin:/var/packages/ContainerManager/target/usr/bin:/var/packages/Docker/target/usr/bin
export PATH

say() { printf '[매매모아 설치] %s\n' "$*"; }
warn() { printf '[매매모아 설치] 경고: %s\n' "$*" >&2; }
die() { printf '[매매모아 설치] 중단: %s\n' "$*" >&2; exit 1; }

usage() {
    cat <<'EOF'
사용법: sudo sh deploy/nas-install.sh [--rebuild] [--import-zip <zip 경로>] [커밋 해시]
  커밋 해시     이미지 태그로 쓸 커밋(7자 이상). 없으면 소스 사본의 .moa-commit 을 읽는다.
  --rebuild     같은 태그의 이미지가 있어도 다시 빌드한다.
  --import-zip  앱 설정 화면의 "전체 백업 받기" zip 을 빈 data 폴더에 풀고 대조한다(처음 이관할 때 한 번).
EOF
}

COMMIT=""
IMPORT_ZIP=""
REBUILD=0
while [ $# -gt 0 ]; do
    case "$1" in
        --import-zip)
            [ $# -ge 2 ] || die "--import-zip 뒤에 zip 파일 경로를 적으세요."
            IMPORT_ZIP=$2
            shift 2
            ;;
        --rebuild) REBUILD=1; shift ;;
        -h|--help) usage; exit 0 ;;
        -*) usage >&2; die "알 수 없는 옵션입니다: $1" ;;
        *)
            [ -z "$COMMIT" ] || die "커밋 해시는 하나만 줄 수 있습니다."
            COMMIT=$1
            shift
            ;;
    esac
done

[ "$(id -u)" = 0 ] || die "관리자 권한이 필요합니다. 'sudo sh deploy/nas-install.sh' 로 실행하세요."

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
SRC=$(cd "$SCRIPT_DIR/.." && pwd)
for need in deploy/Dockerfile deploy/docker-compose.yml deploy/nas.env.example VERSION app/main.py requirements.lock.txt; do
    [ -f "$SRC/$need" ] || die "소스 사본에 $need 가 없습니다($SRC). push-to-nas.ps1 로 다시 올리세요."
done

# ── 1. 커밋 → 이미지 태그 ─────────────────────────────────────────
if [ -z "$COMMIT" ] && [ -f "$SRC/.moa-commit" ]; then
    COMMIT=$(tr -d ' \t\r\n' < "$SRC/.moa-commit")
fi
[ -n "$COMMIT" ] || die "커밋 해시를 알 수 없습니다. 인자로 주거나 push-to-nas.ps1 로 올려 $SRC/.moa-commit 을 만드세요."
case "$COMMIT" in
    *[!0-9a-fA-F]*) die "커밋 해시가 16진수가 아닙니다: $COMMIT" ;;
esac
[ "${#COMMIT}" -ge 7 ] && [ "${#COMMIT}" -le 64 ] || die "커밋 해시는 7~64자여야 합니다: $COMMIT"
TAG=$(printf '%s' "$COMMIT" | cut -c1-7 | tr 'A-F' 'a-f')
say "소스 $SRC, 앱 버전 $(head -n 1 "$SRC/VERSION" | tr -d '\r'), 이미지 태그 $TAG"

# ── 2. 전용 계정 ──────────────────────────────────────────────────
if ! id "$APP_USER" >/dev/null 2>&1; then
    cat >&2 <<EOF
[매매모아 설치] 중단: 전용 계정 '$APP_USER' 이 없습니다. DSM에서 먼저 만드세요.
  1. 제어판 > 사용자 및 그룹 > 사용자 > 생성
  2. 이름: $APP_USER, 비밀번호는 길고 무작위로(로그인에 쓰지 않는다)
  3. 그룹: users 만. administrators 에 넣지 않는다
  4. 공유 폴더 권한: maemae-moa 만 읽기/쓰기, 나머지는 모두 접근 금지
  5. 응용 프로그램 권한: 모두 거부
그다음 이 명령을 다시 실행하세요.
EOF
    exit 1
fi
MOA_UID=$(id -u "$APP_USER")
MOA_GID=$(id -g "$APP_USER")
[ "$MOA_UID" != 0 ] && [ "$MOA_GID" != 0 ] || die "'$APP_USER' 의 UID 또는 GID 가 0(root)입니다. 다른 일반 계정을 쓰세요."
if id -Gn "$APP_USER" | tr ' ' '\n' | grep -qx administrators; then
    die "'$APP_USER' 이 administrators 그룹에 있습니다. 제어판 > 사용자 및 그룹에서 그룹을 users 만 남기고 다시 실행하세요."
fi
say "전용 계정 $APP_USER (UID $MOA_UID, GID $MOA_GID)"

# ── 3. Docker ─────────────────────────────────────────────────────
command -v docker >/dev/null 2>&1 || die "docker 명령이 없습니다. 패키지 센터에서 Container Manager(DSM 7.2 이상) 또는 Docker(DSM 7.1)를 설치하세요."
docker info >/dev/null 2>&1 || die "Docker 엔진에 연결할 수 없습니다. 패키지 센터에서 Container Manager(Docker)가 실행 중인지 보세요."
say "Docker 엔진 $(docker version --format '{{.Server.Version}}' 2>/dev/null || echo '(판 모름)')"
if docker compose version >/dev/null 2>&1; then
    COMPOSE="docker compose"
elif command -v docker-compose >/dev/null 2>&1; then
    COMPOSE="docker-compose"
else
    COMPOSE=""
fi
say "실행 방식: ${COMPOSE:-docker run (compose 없음)}"

# ── 4. 공유 폴더와 .env ───────────────────────────────────────────
if [ ! -d "$SHARE" ]; then
    die "공유 폴더 $SHARE 가 없습니다. 제어판 > 공유 폴더 > 생성에서 내장 볼륨(volume1)에 'maemae-moa' 를 만들고(휴지통·암호화 끔 권장) 다시 실행하세요."
fi

mkdir -p "$INSTALL_DIR"
chmod 700 "$INSTALL_DIR" 2>/dev/null || true
cp "$SRC/deploy/docker-compose.yml" "$INSTALL_DIR/docker-compose.yml"
ENV_FILE=$INSTALL_DIR/.env

envget() { sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1 | tr -d '\r'; }
envor() {
    _value=$(envget "$1")
    if [ -n "$_value" ]; then printf '%s' "$_value"; else printf '%s' "$2"; fi
}
envset() {
    if grep -q "^$1=" "$ENV_FILE"; then
        sed -i "s|^$1=.*|$1=$2|" "$ENV_FILE"
    else
        printf '%s=%s\n' "$1" "$2" >> "$ENV_FILE"
    fi
}

if [ ! -f "$ENV_FILE" ]; then
    tr -d '\r' < "$SRC/deploy/nas.env.example" > "$ENV_FILE.new"
    chmod 600 "$ENV_FILE.new"
    mv "$ENV_FILE.new" "$ENV_FILE"
    envset MOA_UID "$MOA_UID"
    envset MOA_GID "$MOA_GID"
    envset MOA_DATA_PATH "$SHARE/data"
    envset MOA_BACKUP_PATH "$SHARE/backup"
    envset MOA_APK_PATH "$SHARE/apk"
    envset MOA_SECRETS_PATH "$SHARE/secrets"
    say ".env 를 새로 만들었습니다: $ENV_FILE (필요하면 NAS에서 vi 로 고칩니다)"
else
    sed -i 's/\r$//' "$ENV_FILE"
    for key in MOA_UID MOA_GID; do
        [ -n "$(envget "$key")" ] || envset "$key" "$(eval echo "\$$key")"
    done
    [ "$(envget MOA_UID)" = "$MOA_UID" ] && [ "$(envget MOA_GID)" = "$MOA_GID" ] \
        || die ".env 의 MOA_UID·MOA_GID($(envget MOA_UID):$(envget MOA_GID))가 '$APP_USER'($MOA_UID:$MOA_GID)와 다릅니다. .env 를 고치고 다시 실행하세요."
    PREVIOUS_TAG=$(envget MOA_IMAGE_TAG)
    if [ -n "$PREVIOUS_TAG" ] && [ "$PREVIOUS_TAG" != "$TAG" ]; then
        say "이전 이미지 태그: $PREVIOUS_TAG (되돌릴 때 .env 의 MOA_IMAGE_TAG 를 이 값으로 바꾸고 다시 실행)"
    fi
fi

DATA_PATH=$(envor MOA_DATA_PATH "$SHARE/data")
BACKUP_PATH=$(envor MOA_BACKUP_PATH "$SHARE/backup")
APK_PATH=$(envor MOA_APK_PATH "$SHARE/apk")
SECRETS_PATH=$(envor MOA_SECRETS_PATH "$SHARE/secrets")

for folder in "$DATA_PATH" "$BACKUP_PATH" "$APK_PATH" "$SECRETS_PATH"; do
    mkdir -p "$folder"
done
# data·backup 안의 파일은 모두 moa 것이어야 한다(옮겨 온 파일 포함). apk·secrets 는 폴더만 맞춘다.
chown -R "$MOA_UID:$MOA_GID" "$DATA_PATH" "$BACKUP_PATH"
chown "$MOA_UID:$MOA_GID" "$APK_PATH" "$SECRETS_PATH"
# 공유 폴더가 Windows ACL 방식이면 chmod 가 거절될 수 있다. 그때는 DSM의 공유 폴더 권한이 기준이다.
chmod 750 "$DATA_PATH" "$BACKUP_PATH" 2>/dev/null || warn "data·backup 권한(750)을 바꾸지 못했습니다. DSM 공유 폴더 권한을 확인하세요."
chmod 755 "$APK_PATH" 2>/dev/null || true
chmod 700 "$SECRETS_PATH" 2>/dev/null || warn "secrets 권한(700)을 바꾸지 못했습니다."
say "데이터 $DATA_PATH, 백업 $BACKUP_PATH (소유자 $APP_USER)"

# ── 5. 이미지 ─────────────────────────────────────────────────────
if [ "$REBUILD" = 1 ] || ! docker image inspect "$IMAGE:$TAG" >/dev/null 2>&1; then
    say "이미지 $IMAGE:$TAG 빌드를 시작합니다. 처음에는 기반 이미지·패키지·인식 데이터를 받느라 10~30분 걸릴 수 있습니다."
    docker build -f "$SRC/deploy/Dockerfile" --build-arg "MOA_COMMIT=$TAG" -t "$IMAGE:$TAG" "$SRC" \
        || die "이미지 빌드에 실패했습니다. 위 출력의 마지막 오류를 보세요(인터넷 연결, 'can't start new thread' 면 문서 1절 '조심할 것')."
else
    say "이미지 $IMAGE:$TAG 이 이미 있어 빌드를 건너뜁니다(다시 빌드: --rebuild)."
fi
envset MOA_IMAGE_TAG "$TAG"

# 이미지 안의 Python으로 data 폴더를 다루는 일회용 컨테이너(네트워크 없음, moa UID).
run_tool() {
    docker run --rm --network none --user "$MOA_UID:$MOA_GID" --read-only --tmpfs /tmp:size=16m \
        --cap-drop ALL --security-opt no-new-privileges:true \
        -v "$DATA_PATH:/data" --entrypoint python "$@"
}

stop_existing() {
    if docker container inspect "$CONTAINER" >/dev/null 2>&1; then
        say "기존 컨테이너 $CONTAINER 를 멈추고 지웁니다(데이터는 공유 폴더에 그대로 있습니다)."
        docker stop -t 30 "$CONTAINER" >/dev/null 2>&1 || true
        docker rm "$CONTAINER" >/dev/null
    fi
}

# ── 6. (선택) PC 데이터 가져오기 ──────────────────────────────────
if [ -n "$IMPORT_ZIP" ]; then
    [ -f "$IMPORT_ZIP" ] || die "zip 파일이 없습니다: $IMPORT_ZIP"
    case "$IMPORT_ZIP" in /*) ;; *) IMPORT_ZIP=$(cd "$(dirname "$IMPORT_ZIP")" && pwd)/$(basename "$IMPORT_ZIP") ;; esac
    [ ! -e "$DATA_PATH/moa.sqlite3" ] || die "$DATA_PATH 에 이미 moa.sqlite3 이 있습니다. 덮어쓰지 않습니다. 컨테이너를 멈추고 data 를 옆으로 옮긴 뒤(예: data-before-import) 빈 data 로 다시 실행하세요."
    for entry in "$DATA_PATH"/* "$DATA_PATH"/.[!.]*; do
        [ -e "$entry" ] || continue
        case "$(basename "$entry")" in
            tmp|.spool) ;;
            *) die "$DATA_PATH 가 비어 있지 않습니다($(basename "$entry")). 빈 폴더에만 풉니다." ;;
        esac
    done
    stop_existing
    say "zip 을 $DATA_PATH 에 풉니다(소유자 $APP_USER)."
    run_tool -v "$IMPORT_ZIP:/import.zip:ro" "$IMAGE:$TAG" -c '
import sys, zipfile
from pathlib import PurePosixPath
allowed_dirs = {"originals", "thumbnails", "issues"}
allowed_files = {"moa.sqlite3", "missing-files.txt"}
with zipfile.ZipFile("/import.zip") as archive:
    names = archive.namelist()
    if "moa.sqlite3" not in names:
        sys.exit("zip 맨 위에 moa.sqlite3 이 없습니다. 앱의 \"전체 백업 받기\" zip 인지 확인하세요.")
    for name in names:
        path = PurePosixPath(name)
        if path.is_absolute() or ".." in path.parts or "\\" in name:
            sys.exit("zip 안에 이상한 경로가 있습니다: " + name)
        top = path.parts[0] if path.parts else ""
        if not (name in allowed_files or top in allowed_dirs):
            sys.exit("zip 안에 데이터 폴더에 없는 항목이 있습니다: " + name)
    archive.extractall("/data")
print("풀기 완료: 항목 %d개" % len(names))
' || die "zip 을 풀지 못했습니다. data 폴더를 비우고 다시 실행하세요."
    say "기록과 파일을 대조합니다(원본 SHA-256 포함, 사진이 많으면 몇 분 걸립니다)."
    if ! run_tool "$IMAGE:$TAG" /opt/moa/deploy/backup_db.py verify --data /data --hash; then
        warn "대조에 실패했습니다. missing-files.txt 에 적힌 파일(백업 당시 이미 없던 것)이면 그대로 써도 됩니다."
        die "확인한 뒤 --import-zip 없이 다시 실행하면 시작합니다."
    fi
fi

if [ ! -f "$DATA_PATH/moa.sqlite3" ] && [ "$(envget MOA_ALLOW_EMPTY_DATA)" != 1 ]; then
    cat >&2 <<EOF
[매매모아 설치] 멈춤: $DATA_PATH 에 moa.sqlite3 이 없어 시작하지 않습니다(빈 DB로 열려 계정이 선점되는 것을 막는다).
  - PC 데이터를 옮기려면: 문서 "PC 데이터 옮기기"대로 zip 을 올리고 --import-zip <zip> 으로 다시 실행
  - 정말 새로 시작하려면: $ENV_FILE 의 MOA_ALLOW_EMPTY_DATA=1 로 바꾸고 다시 실행, 계정을 만든 뒤 0 으로 되돌리고 다시 실행
EOF
    exit 2
fi

# ── 7. 실행 ───────────────────────────────────────────────────────
if [ -n "$COMPOSE" ]; then
    # docker run 으로 만든 같은 이름의 컨테이너가 있으면 compose 가 충돌하므로 먼저 지운다.
    if docker container inspect "$CONTAINER" >/dev/null 2>&1; then
        owner=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$CONTAINER" 2>/dev/null || true)
        [ "$owner" = "$PROJECT" ] || stop_existing
    fi
    (cd "$INSTALL_DIR" && $COMPOSE -p "$PROJECT" up -d) || die "compose 로 시작하지 못했습니다."
else
    stop_existing
    if ! docker network inspect "$FALLBACK_NETWORK" >/dev/null 2>&1; then
        docker network create --driver bridge \
            --subnet "$(envor MOA_SUBNET 172.30.87.0/24)" --gateway "$(envor MOA_GATEWAY 172.30.87.1)" \
            "$FALLBACK_NETWORK" >/dev/null
    fi
    MEM=$(envor MOA_MEM_LIMIT 768m)
    # docker-compose.yml 과 같은 설정이다. 한쪽을 고치면 다른 쪽도 맞춘다.
    docker run -d --name "$CONTAINER" --restart unless-stopped \
        --user "$MOA_UID:$MOA_GID" --read-only --tmpfs /tmp:size=16m \
        --cap-drop ALL --security-opt no-new-privileges:true \
        --memory "$MEM" --memory-swap "$MEM" \
        --network "$FALLBACK_NETWORK" \
        -p "$(envor MOA_BIND 0.0.0.0):$(envor MOA_PORT 8765):8765" \
        -e MOA_DATA_DIR=/data \
        -e "MOA_SECURE_COOKIE=$(envor MOA_SECURE_COOKIE 0)" \
        -e "MOA_ALLOWED_ORIGINS=$(envget MOA_ALLOWED_ORIGINS)" \
        -e "MOA_ALLOWED_HOSTS=$(envget MOA_ALLOWED_HOSTS)" \
        -e "MOA_ALLOW_EMPTY_DATA=$(envor MOA_ALLOW_EMPTY_DATA 0)" \
        -e "FORWARDED_ALLOW_IPS=$(envor MOA_TRUSTED_PROXY 127.0.0.1)" \
        -e TZ=Asia/Seoul \
        -e "MOA_OCR=$(envor MOA_OCR auto)" \
        -e "MOA_TESSERACT_CMD=$(envor MOA_TESSERACT_CMD /opt/moa/deploy/tesseract-low)" \
        -e "MOA_TESSDATA_DIR=$(envor MOA_TESSDATA_DIR /opt/tessdata/fast)" \
        -e "MOA_OCR_LANG=$(envor MOA_OCR_LANG kor+eng)" \
        -e "OMP_THREAD_LIMIT=$(envor MOA_OCR_THREADS 1)" \
        -e "MOA_OCR_PASSES=$(envget MOA_OCR_PASSES)" \
        -e "MOA_APK_DIR=$(envget MOA_APK_DIR)" \
        -e "MOA_GITHUB_ENABLED=$(envor MOA_GITHUB_ENABLED 0)" \
        -e "MOA_GITHUB_REPOSITORY=$(envget MOA_GITHUB_REPOSITORY)" \
        -e "MOA_GITHUB_APP_CLIENT_ID=$(envget MOA_GITHUB_APP_CLIENT_ID)" \
        -e "MOA_GITHUB_APP_PRIVATE_KEY_FILE=$(envget MOA_GITHUB_APP_PRIVATE_KEY_FILE)" \
        -v "$DATA_PATH:/data" -v "$BACKUP_PATH:/backup" \
        -v "$APK_PATH:/apk:ro" -v "$SECRETS_PATH:/secrets:ro" \
        --health-cmd "python -c \"import urllib.request as u, sys; sys.exit(0 if u.urlopen('http://127.0.0.1:8765/api/auth/status', timeout=5).status == 200 else 1)\"" \
        --health-interval 5m --health-timeout 10s --health-retries 3 --health-start-period 30s \
        --stop-timeout 30 \
        "$IMAGE:$TAG" >/dev/null || die "docker run 으로 시작하지 못했습니다."
fi

# ── 8. 상태 확인 ──────────────────────────────────────────────────
BIND=$(envor MOA_BIND 0.0.0.0)
case "$BIND" in 0.0.0.0|'') CHECK_HOST=127.0.0.1 ;; *) CHECK_HOST=$BIND ;; esac
URL="http://$CHECK_HOST:$(envor MOA_PORT 8765)/api/auth/status"

fetch() {
    if command -v curl >/dev/null 2>&1; then
        curl -fsS --max-time 5 "$1"
    elif command -v wget >/dev/null 2>&1; then
        wget -q -T 5 -O - "$1"
    else
        docker exec "$CONTAINER" python -c "import urllib.request as u; print(u.urlopen('http://127.0.0.1:8765/api/auth/status', timeout=5).read().decode())"
    fi
}

say "상태 확인: $URL"
tries=0
until body=$(fetch "$URL" 2>/dev/null); do
    tries=$((tries + 1))
    running=$(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null || echo false)
    if [ "$running" != true ] || [ "$tries" -ge 40 ]; then
        warn "응답이 없습니다. 컨테이너 로그 마지막 부분:"
        docker logs --tail 40 "$CONTAINER" 2>&1 || true
        die "시작하지 못했습니다. 위 로그의 '[매매모아] 시작하지 않습니다' 줄을 보세요."
    fi
    sleep 3
done

inside_uid=$(docker exec "$CONTAINER" id -u 2>/dev/null || echo '?')
[ "$inside_uid" = "$MOA_UID" ] || die "컨테이너가 UID $inside_uid 로 돌고 있습니다($APP_USER=$MOA_UID 이어야 함). 멈추고 .env 를 확인하세요."
docker logs "$CONTAINER" 2>&1 | grep '\[매매모아\] 버전' | tail -n 1 || true
say "응답: $body"
case "$body" in
    *'"setup_required":true'*|*'"setup_required": true'*)
        say "아직 계정이 없습니다. 설정 코드: sudo docker logs $CONTAINER 2>&1 | grep '설정 코드' | tail -1"
        say "계정을 만든 뒤 .env 의 MOA_ALLOW_EMPTY_DATA 를 0 으로 되돌리고 이 스크립트를 다시 실행하세요."
        ;;
esac
if [ "$(envget MOA_ALLOW_EMPTY_DATA)" = 1 ] && [ -f "$DATA_PATH/moa.sqlite3" ]; then
    warn ".env 의 MOA_ALLOW_EMPTY_DATA=1 입니다. 계정을 만들었으면 0 으로 되돌리고 다시 실행하세요."
fi
say "완료: 컨테이너 $CONTAINER (이미지 $IMAGE:$TAG, UID $inside_uid). 집 안에서 http://<NAS IP>:$(envor MOA_PORT 8765) 로 엽니다."
