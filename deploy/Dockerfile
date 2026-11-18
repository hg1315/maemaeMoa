# 매매모아 NAS 이미지. 미검증 초안이다(docs/nas-deploy.md "배포 파일" 참고).
#
# 빌드 컨텍스트는 저장소 루트이고, git archive로 만든 깨끗한 사본을 쓴다
# (data/, .venv/ 가 이미지에 들어가지 않게 한다).
#   docker build -f deploy/Dockerfile -t maemae-moa:<태그> .
#
# BuildKit 전용 문법은 쓰지 않는다. DSM 7.1.1의 Docker 엔진은 20.10.3이다.
# 기반 이미지를 Alpine으로 둔 이유는 docs/nas-deploy.md 1절 "조심할 것".
ARG BASE_IMAGE=python:3.12-alpine
FROM ${BASE_IMAGE}

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_ROOT_USER_ACTION=ignore \
    MOA_DATA_DIR=/data

WORKDIR /opt/moa

# 컴파일러가 없는 이미지다. 휠이 없는 패키지가 있으면 여기서 바로 실패하게 한다.
COPY requirements.lock.txt ./
RUN python -m pip install --only-binary=:all: -r requirements.lock.txt

COPY app ./app
COPY web ./web
COPY deploy/entrypoint.py deploy/backup_db.py ./deploy/

# 실행 때는 루트 파일 시스템이 읽기 전용이고 root가 아닌 UID로 돈다.
# 그 UID가 읽을 수 있게 권한을 맞추고, 바이트코드는 지금 만들어 둔다.
RUN chmod -R a+rX /opt/moa && python -m compileall -q app deploy

EXPOSE 8765

# 기본값은 nobody. 실제 실행 때는 NAS 전용 계정의 UID:GID로 덮어쓴다.
USER 65534:65534

ENTRYPOINT ["python", "/opt/moa/deploy/entrypoint.py"]
