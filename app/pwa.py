"""설치(PWA) 파일 제공: /manifest.webmanifest, /sw.js, 루트 아이콘 (계약 "설치(PWA)·테마").

파일은 Frontend가 web/에 만든다. 요청 때마다 web/에서 찾으므로 파일이 없으면 404, 생기면 바로 제공된다.
로그인 없이 받을 수 있어야 한다(브라우저는 manifest를 쿠키 없이 받는다). 금융 정보는 들어 있지 않다.
매니페스트 안의 아이콘(192·512, maskable)은 /static/… 경로로 적으면 기존 화면 파일 경로가 제공한다.
"""

from __future__ import annotations

from collections.abc import Callable

from fastapi import FastAPI, Request
from starlette.responses import Response

from .config import WEB_DIR
from .errors import ApiError

# 경로 → (web/ 안의 파일 이름, Content-Type, 덧붙일 헤더). 파일 이름은 이 표에서만 온다.
_FILES: dict[str, tuple[str, str, dict[str, str]]] = {
    "/manifest.webmanifest": ("manifest.webmanifest", "application/manifest+json", {}),
    # 범위를 /로 쓸 수 있게 허락한다(루트에 있어 기본 범위도 /이지만 명시한다).
    "/sw.js": ("sw.js", "text/javascript", {"Service-Worker-Allowed": "/"}),
    "/favicon.ico": ("favicon.ico", "image/x-icon", {}),
    "/apple-touch-icon.png": ("apple-touch-icon.png", "image/png", {}),
}


def _serve(name: str, media_type: str, extra: dict[str, str]) -> Callable[[Request], Response]:
    def handler(request: Request) -> Response:
        path = WEB_DIR / name
        try:
            info = path.stat()
            content = path.read_bytes() if path.is_file() else None
        except OSError:
            content = None
        if content is None:
            raise ApiError(404, "요청한 화면 파일을 찾을 수 없습니다.")
        etag = f'"{info.st_mtime_ns:x}-{info.st_size:x}"'
        # 새 버전을 배포하면 바로 알아차리도록 매번 재검증한다(서비스 워커 갱신도 이 응답에 달려 있다).
        headers = {"Cache-Control": "no-cache", "ETag": etag, **extra}
        if request.headers.get("if-none-match") == etag:
            return Response(status_code=304, headers=headers)
        return Response(content, media_type=media_type, headers=headers)

    return handler


def register(app: FastAPI) -> None:
    for route, (name, media_type, extra) in _FILES.items():
        app.add_api_route(route, _serve(name, media_type, extra), methods=["GET"], include_in_schema=False)
