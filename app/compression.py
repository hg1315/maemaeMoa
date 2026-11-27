"""응답 압축(계약 "HTTP 공통 › 응답 압축").

클라이언트가 gzip을 받는다고 하면(`Accept-Encoding`) 1KB 이상인 JSON·CSV·HTML·CSS·JS·SVG·manifest 응답만
gzip으로 보낸다. 이미지·글꼴·zip 등 목록에 없는 형식은 손대지 않는다(이미 압축된 형식이고, 백업 zip·원본 같은
스트리밍 응답의 Content-Length를 지키기 위해서다).

- 허용 목록 방식이다. Starlette의 GZipMiddleware는 "제외할 형식" 목록이라 파비콘(image/x-icon)이나
  text/plain처럼 목록에 없는 형식까지 압축한다.
- 압축할 수 있는 형식의 응답에는 크기와 상관없이 `Vary: Accept-Encoding`을 붙인다. 304에도 붙인다
  (304에는 형식이 없지만, 같은 주소의 200이 압축될 수 있다).
- Cache-Control과 ETag는 그대로 둔다. 같은 ETag로 재검증(If-None-Match → 304)이 계속 된다.
  (압축본과 원본이 같은 ETag를 쓴다. 이 앱은 Range 요청과 공유 캐시를 쓰지 않아 문제가 되지 않는다.)
- 한 번에 오는 응답은 통째로 압축해 Content-Length를 다시 센다. 여러 조각으로 오는 응답은 조각마다
  압축해 흘려보낸다(Content-Length를 빼고, 메모리에 모으지 않는다).
- 출력이 늘 같도록 gzip 머리의 시각(mtime)은 0으로 둔다.
"""

from __future__ import annotations

import gzip
import zlib

from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

MINIMUM_SIZE = 1024
# 9는 6보다 몇 % 더 작아지지만 느린 NAS CPU에서 시간이 더 든다(측정은 docs/nas-deploy.md 2-2절).
LEVEL = 6
COMPRESSIBLE_TYPES = frozenset(
    {
        "application/json",
        "text/csv",
        "text/html",
        "text/css",
        "text/javascript",
        "application/javascript",
        "image/svg+xml",
        "application/manifest+json",
    }
)
_NO_BODY = {204, 304}


def accepts_gzip(header: str) -> bool:
    """Accept-Encoding에서 gzip을 받는지. q=0은 거절이고, gzip이 없으면 *를 본다."""
    gzip_q: float | None = None
    star_q: float | None = None
    for part in header.split(","):
        name, _, params = part.partition(";")
        name = name.strip().lower()
        quality = 1.0
        for param in params.split(";"):
            key, _, value = param.partition("=")
            if key.strip().lower() == "q":
                try:
                    quality = float(value.strip())
                except ValueError:
                    quality = 0.0
        if name in {"gzip", "x-gzip"}:
            gzip_q = quality if gzip_q is None else max(gzip_q, quality)
        elif name == "*":
            star_q = quality
    if gzip_q is not None:
        return gzip_q > 0
    return star_q is not None and star_q > 0


class CompressionMiddleware:
    def __init__(self, app: ASGIApp, minimum_size: int = MINIMUM_SIZE, level: int = LEVEL) -> None:
        self.app = app
        self.minimum_size = minimum_size
        self.level = level

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        accepts = accepts_gzip(Headers(scope=scope).get("accept-encoding", ""))
        held: Message | None = None  # 압축할지 정할 때까지 붙잡아 둔 http.response.start
        mode = "pass"
        compressor = None

        async def compressing_send(message: Message) -> None:
            nonlocal held, mode, compressor
            if message["type"] == "http.response.start":
                message.setdefault("headers", [])
                headers = MutableHeaders(scope=message)
                media_type = headers.get("content-type", "").partition(";")[0].strip().lower()
                if message["status"] == 304:
                    headers.add_vary_header("Accept-Encoding")
                compressible = (
                    media_type in COMPRESSIBLE_TYPES
                    and message["status"] not in _NO_BODY
                    and "content-encoding" not in headers
                )
                if compressible:
                    headers.add_vary_header("Accept-Encoding")
                if compressible and accepts:
                    held, mode = message, "decide"
                    return
                mode = "pass"
                await send(message)
                return
            if message["type"] != "http.response.body" or mode == "pass":
                await send(message)
                return

            body = message.get("body", b"")
            more_body = message.get("more_body", False)
            if mode == "decide":
                assert held is not None
                headers = MutableHeaders(scope=held)
                if not more_body:
                    # 한 번에 오는 응답(JSONResponse, 화면 파일, CSV).
                    mode = "pass"
                    if len(body) >= self.minimum_size:
                        body = gzip.compress(body, compresslevel=self.level, mtime=0)
                        headers["Content-Encoding"] = "gzip"
                        headers["Content-Length"] = str(len(body))
                        message = {**message, "body": body}
                    await send(held)
                    await send(message)
                    return
                # 여러 조각으로 오는 응답: 조각마다 압축해 흘려보낸다.
                mode = "stream"
                compressor = zlib.compressobj(self.level, zlib.DEFLATED, 16 + zlib.MAX_WBITS)
                headers["Content-Encoding"] = "gzip"
                del headers["Content-Length"]
                await send(held)
            assert compressor is not None
            data = compressor.compress(body) + compressor.flush(zlib.Z_SYNC_FLUSH if more_body else zlib.Z_FINISH)
            await send({"type": "http.response.body", "body": data, "more_body": more_body})

        await self.app(scope, receive, compressing_send)
