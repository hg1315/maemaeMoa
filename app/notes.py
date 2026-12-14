"""날짜·거래와 연결하지 않는 매매 노트. 계약 0.27.0, DB 10판."""

from __future__ import annotations

import sqlite3
import unicodedata
import uuid
from collections.abc import Mapping
from datetime import datetime, timezone
from typing import TYPE_CHECKING, Any

from fastapi import FastAPI, Request
from starlette.concurrency import run_in_threadpool
from starlette.responses import JSONResponse

from . import ledger
from .errors import ApiError
from .metadata import _integer, fold, is_storable

if TYPE_CHECKING:
    from .runtime import Runtime

COLORS = ('default', 'red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink')
FIELDS = ('title', 'body', 'color', 'pinned')
NOT_FOUND = '매매 노트를 찾을 수 없습니다.'


def _now() -> str:
    # 같은 초에 여러 노트를 저장해도 수정 순서를 구분한다.
    return datetime.now(timezone.utc).isoformat(timespec='microseconds').replace('+00:00', 'Z')


def parse_body(payload: Any, *, create: bool = False) -> dict[str, Any]:
    if not isinstance(payload, dict) or any(key not in FIELDS for key in payload):
        raise ledger.FieldError('매매 노트는 제목·본문·색상·고정 여부만 JSON 객체로 보내 주세요.', None)
    values = dict(payload)
    if create:
        values = {'body': '', 'color': 'default', 'pinned': False, **values}
        if 'title' not in values:
            raise ledger.FieldError('노트 제목을 입력해 주세요.', 'title')
    for field, limit in (('title', 120), ('body', 20000)):
        if field not in values:
            continue
        value = values[field]
        label = '제목' if field == 'title' else '본문'
        if not isinstance(value, str) or not is_storable(value) or '\x00' in value:
            raise ledger.FieldError(f'{label}은(는) 올바른 문자열로 입력해 주세요.', field)
        value = unicodedata.normalize('NFC', value).replace('\r\n', '\n').replace('\r', '\n')
        if any(unicodedata.category(char) == 'Cc' and (field == 'title' or char not in '\n\t') for char in value):
            message = '노트 제목에는 줄바꿈·제어 문자를 넣을 수 없습니다.' if field == 'title' else '본문에는 줄바꿈·탭 외의 제어 문자를 넣을 수 없습니다.'
            raise ledger.FieldError(message, field)
        if field == 'title':
            value = value.strip()
            if not value:
                raise ledger.FieldError('노트 제목을 입력해 주세요.', field)
        if len(value) > limit:
            raise ledger.FieldError(f'{label}은(는) {limit:,}자까지 입력할 수 있습니다.', field)
        values[field] = value
    if 'color' in values and (not isinstance(values['color'], str) or values['color'] not in COLORS):
        raise ledger.FieldError('정해진 노트 색상을 골라 주세요.', 'color')
    if 'pinned' in values and type(values['pinned']) is not bool:
        raise ledger.FieldError('고정 여부는 true 또는 false로 보내 주세요.', 'pinned')
    return values


def _json(row: sqlite3.Row) -> dict[str, Any]:
    return {**{key: row[key] for key in ('id', 'title', 'body', 'color', 'created_at', 'updated_at')}, 'pinned': bool(row['pinned'])}


def get_note(connection: sqlite3.Connection, note_id: str) -> dict[str, Any]:
    row = connection.execute('SELECT * FROM notes WHERE id = ?', (note_id,)).fetchone()
    if row is None:
        raise ApiError(404, NOT_FOUND)
    return _json(row)


def list_notes(connection: sqlite3.Connection, params: Mapping[str, str]) -> dict[str, Any]:
    query = unicodedata.normalize('NFC', params.get('q', '')).strip()
    if not is_storable(query) or '\x00' in query or len(query) > 200:
        raise ApiError(422, '검색어는 올바른 글자로 200자까지 입력해 주세요.')
    limit = _integer(params, 'limit', 100, 1, 500, '한 번에 볼 수')
    offset = _integer(params, 'offset', 0, 0, 2**62, '건너뛸 수')
    connection.create_function('moa_note_fold', 1, fold, deterministic=True)
    where = " WHERE instr(moa_note_fold(title || char(10) || body), ?) > 0" if query else ''
    values = [fold(query)] if query else []
    total = connection.execute(f'SELECT COUNT(*) FROM notes{where}', values).fetchone()[0]
    rows = connection.execute(
        f'SELECT * FROM notes{where} ORDER BY pinned DESC, updated_at DESC, id DESC LIMIT ? OFFSET ?',
        [*values, limit, offset],
    ).fetchall()
    return {'items': [_json(row) for row in rows], 'total': total}


def register(app: FastAPI, runtime: Runtime) -> None:
    # 인증·Origin·쓰기 보호는 기존 GuardMiddleware를 함께 거친다.
    @app.get('/api/notes')
    def list_all(request: Request) -> JSONResponse:
        with runtime.database.read() as connection:
            return JSONResponse(list_notes(connection, request.query_params))

    @app.get('/api/notes/{note_id}')
    def get_one(note_id: str) -> JSONResponse:
        with runtime.database.read() as connection:
            return JSONResponse(get_note(connection, note_id))

    @app.post('/api/notes')
    async def create(request: Request) -> JSONResponse:
        values = parse_body(await ledger._trade_body(request), create=True)

        def apply() -> dict[str, Any]:
            note_id, now = str(uuid.uuid4()), _now()
            with runtime.database.write() as connection:
                connection.execute(
                    'INSERT INTO notes (id, title, body, color, pinned, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
                    (note_id, values['title'], values['body'], values['color'], values['pinned'], now, now),
                )
                return get_note(connection, note_id)

        return JSONResponse(await run_in_threadpool(apply))

    @app.patch('/api/notes/{note_id}')
    async def update(note_id: str, request: Request) -> JSONResponse:
        values = parse_body(await ledger._trade_body(request))

        def apply() -> dict[str, Any]:
            with runtime.database.write() as connection:
                previous = get_note(connection, note_id)
                if not values:
                    return previous
                columns = ', '.join(f'{field} = ?' for field in values)
                connection.execute(f'UPDATE notes SET {columns}, updated_at = ? WHERE id = ?', [*values.values(), _now(), note_id])
                return get_note(connection, note_id)

        return JSONResponse(await run_in_threadpool(apply))

    @app.delete('/api/notes/{note_id}')
    def delete(note_id: str) -> JSONResponse:
        with runtime.database.write() as connection:
            get_note(connection, note_id)
            connection.execute('DELETE FROM notes WHERE id = ?', (note_id,))
        return JSONResponse({'ok': True})
