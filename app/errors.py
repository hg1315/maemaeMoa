"""오류 응답은 언제나 {"detail": "한국어 문장"} 한 가지 형태다."""

from __future__ import annotations

from collections.abc import Mapping

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.responses import JSONResponse

STATUS_MESSAGES = {
    400: "요청을 처리할 수 없습니다.",
    401: "로그인이 필요합니다.",
    403: "허용되지 않은 출처에서 온 요청입니다.",
    404: "요청한 항목을 찾을 수 없습니다.",
    405: "지원하지 않는 요청 방식입니다.",
    409: "이미 계정이 만들어져 있습니다.",
    413: "요청 크기가 너무 큽니다.",
    415: "지원하지 않는 이미지입니다.",
    422: "요청 값이 올바르지 않습니다.",
    429: "로그인 시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.",
    500: "서버에서 오류가 발생했습니다.",
}


class ApiError(Exception):
    """사용자에게 그대로 보여 줄 한국어 문장과 상태 코드."""

    def __init__(self, status_code: int, detail: str, headers: Mapping[str, str] | None = None) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail
        self.headers = dict(headers) if headers else None


def status_message(status_code: int) -> str:
    if status_code in STATUS_MESSAGES:
        return STATUS_MESSAGES[status_code]
    return STATUS_MESSAGES[500 if status_code >= 500 else 400]


def error_response(
    status_code: int, detail: str | None = None, headers: Mapping[str, str] | None = None
) -> JSONResponse:
    return JSONResponse(
        {"detail": detail or status_message(status_code)},
        status_code=status_code,
        headers=dict(headers) if headers else None,
    )


def install_error_handlers(app: FastAPI) -> None:
    async def api_error(request: Request, exc: ApiError) -> JSONResponse:
        return error_response(exc.status_code, exc.detail, exc.headers)

    async def http_error(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        # 프레임워크가 만든 영어 detail(Not Found 등)은 버리고 상태 코드별 한국어 문장을 쓴다.
        return error_response(exc.status_code, None, exc.headers)

    async def validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
        return error_response(422)

    app.add_exception_handler(ApiError, api_error)
    app.add_exception_handler(StarletteHTTPException, http_error)
    app.add_exception_handler(RequestValidationError, validation_error)
