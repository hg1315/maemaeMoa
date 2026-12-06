# 매매모아 NAS 이미지. 미검증 초안이다(docs/nas-deploy.md "배포 파일" 참고).
#
# 빌드 컨텍스트는 저장소 루트이고, git archive로 만든 깨끗한 사본을 쓴다
# (data/, .venv/, .tools/ 가 이미지에 들어가지 않게 한다).
#   docker build -f deploy/Dockerfile --build-arg MOA_COMMIT=<해시> -t maemae-moa:<해시> .
# 보통은 deploy/nas-install.sh 가 이 명령으로 빌드한다(push-to-nas.ps1 로 올린 src 사본에서).
#
# BuildKit 전용 문법은 쓰지 않는다. DSM 7.1.1의 Docker 엔진은 20.10.3이다.
# 기반 이미지를 Alpine으로 둔 이유는 docs/nas-deploy.md 1절 "조심할 것".
# Alpine 판을 고정한다. 판이 바뀌면 Tesseract 판도 바뀌어 인식 결과가 달라질 수 있다.
ARG BASE_IMAGE=python:3.12-alpine3.24
FROM ${BASE_IMAGE}

# 넣을 인식 데이터 세트(deploy/fetch_tessdata.py). fast가 NAS 기본, best는 PC와 같은 데이터다.
# 빌드 때 GitHub에서 받고 SHA-256을 확인한다. 2-1절 "인식 데이터 고르기".
ARG TESSDATA_SETS="fast best"

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_ROOT_USER_ACTION=ignore \
    MOA_DATA_DIR=/data \
    MOA_OCR=auto \
    MOA_TESSERACT_CMD=/opt/moa/deploy/tesseract-low \
    MOA_TESSDATA_DIR=/opt/tessdata/fast \
    MOA_OCR_LANG=kor+eng \
    OMP_THREAD_LIMIT=1

# Tesseract 엔진(Alpine 3.24: 5.5.2, 의존 패키지 포함 설치 약 37MB).
# Alpine의 언어 데이터 패키지(tesseract-ocr-data-kor 등)는 넣지 않는다. 한국어를 음절마다 띄어 쓰고
# 빽빽한 화면에서 줄을 잘게 쪼갰다(로컬 측정, 2-1절).
RUN apk add --no-cache "tesseract-ocr~5.5"

WORKDIR /opt/moa

# 컴파일러가 없는 이미지다. 휠이 없는 패키지가 있으면 여기서 바로 실패하게 한다.
COPY requirements.lock.txt ./
RUN python -m pip install --only-binary=:all: -r requirements.lock.txt

# 인식 데이터. 앱 코드보다 먼저 두어 코드만 바뀔 때는 다시 받지 않게 한다.
COPY deploy/fetch_tessdata.py ./deploy/
RUN python deploy/fetch_tessdata.py /opt/tessdata ${TESSDATA_SETS} && chmod -R a+rX /opt/tessdata

# app/ 안에 종목명 사전(app/data/krx_names.tsv)이, web/ 안에 글꼴(web/fonts/)·아이콘·manifest·서비스 워커가 있다.
# VERSION은 앱 버전(계약 "이슈 › 버전"). 앱은 저장소 루트(/opt/moa)에서 읽는다.
COPY VERSION ./VERSION
COPY app ./app
COPY web ./web
COPY deploy/entrypoint.py deploy/backup_db.py deploy/tesseract-low ./deploy/

# 실행 때는 루트 파일 시스템이 읽기 전용이고 root가 아닌 UID로 돈다.
# 그 UID가 읽고 실행할 수 있게 권한을 맞추고, 바이트코드는 지금 만들어 둔다.
# 앱이 실행 중에 읽는 파일이 빠졌으면 여기서 빌드를 멈춘다(빠진 채로 배포되면 화면이나 인식이 조용히 망가진다).
RUN for need in VERSION app/data/krx_names.tsv web/index.html web/manifest.webmanifest web/sw.js; do \
      test -s "$need" || { echo "빌드 중단: $need 가 없습니다" >&2; exit 1; }; \
    done \
 && ls web/fonts/*.woff2 > /dev/null \
 && chmod -R a+rX /opt/moa \
 && chmod 755 deploy/tesseract-low \
 && python -m compileall -q app deploy

# 이미지에 들어간 커밋(짧은 해시 7자). 컨테이너에는 .git이 없어서 앱이 이 값으로 커밋을 알린다.
#   docker build --build-arg MOA_COMMIT=<해시> ...
# 코드보다 뒤에 두어 해시가 바뀌어도 앞 단계(패키지·인식 데이터)는 다시 만들지 않는다.
ARG MOA_COMMIT=
ENV MOA_COMMIT=${MOA_COMMIT}

EXPOSE 8765

# 기본값은 nobody. 실제 실행 때는 NAS 전용 계정의 UID:GID로 덮어쓴다.
USER 65534:65534

ENTRYPOINT ["python", "/opt/moa/deploy/entrypoint.py"]
