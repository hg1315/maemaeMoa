"""계약 0.27.0: 독립 매매 노트 API·검증·검색·정렬·판 올리기·전체 백업."""

import io
import json
import sqlite3
import uuid
import zipfile

from moa_testkit import MoaTestCase

KEYS = {'id', 'title', 'body', 'color', 'pinned', 'created_at', 'updated_at'}
COLORS = ('default', 'red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink')


class NotesTests(MoaTestCase):
    def make(self, **fields):
        response = self.client.post('/api/notes', json={'title': '진입 조건', **fields})
        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        self.assertEqual(set(body), KEYS)
        self.assertIs(type(body['pinned']), bool)
        uuid.UUID(body['id'])
        return body

    def test_crud_defaults_and_partial_update(self):
        first = self.make(title='  나의 원칙  ', body='  첫 줄\r\n\t다음 줄\r끝\n')
        self.assertEqual((first['title'], first['body'], first['color'], first['pinned']),
                         ('나의 원칙', '  첫 줄\n\t다음 줄\n끝\n', 'default', False))
        self.assertEqual(self.get_json(f"/api/notes/{first['id']}"), first)
        updated = self.client.patch(f"/api/notes/{first['id']}", json={'color': 'purple', 'pinned': True}).json()
        self.assertEqual((updated['title'], updated['body'], updated['created_at']),
                         (first['title'], first['body'], first['created_at']))
        self.assertEqual((updated['color'], updated['pinned']), ('purple', True))
        self.assertGreaterEqual(updated['updated_at'], first['updated_at'])
        self.assertEqual(self.client.patch(f"/api/notes/{first['id']}", json={}).json(), updated)
        self.assertEqual(self.client.delete(f"/api/notes/{first['id']}").json(), {'ok': True})
        self.assertEqual(self.get_json('/api/notes'), {'items': [], 'total': 0})
        for method in ('get', 'patch', 'delete'):
            response = getattr(self.client, method)(f"/api/notes/{first['id']}", **({'json': {'title': '수정'}} if method == 'patch' else {}))
            self.assertEqual(response.status_code, 404)
            self.assertEqual(response.json(), {'detail': '매매 노트를 찾을 수 없습니다.'})

    def test_validation_rejects_without_changing_notes(self):
        note = self.make()
        cases = [({}, 'title'), ({'title': ''}, 'title'), ({'title': '   '}, 'title'), ({'title': None}, 'title'),
                 ({'title': 3}, 'title'), ({'title': '가' * 121}, 'title'), ({'title': '첫\n둘'}, 'title'),
                 ({'title': '첫\t둘'}, 'title'), ({'title': '\ud800'}, 'title'), ({'body': None}, 'body'),
                 ({'body': 1}, 'body'), ({'body': '\x00'}, 'body'), ({'body': '\ud800'}, 'body'),
                 ({'body': '가' * 20001}, 'body'), ({'color': 'black'}, 'color'), ({'color': None}, 'color'),
                 ({'pinned': 1}, 'pinned'), ({'pinned': 'false'}, 'pinned'), ({'pinned': None}, 'pinned'),
                 ({'created_at': '직접 변경'}, None), ({'id': '직접 변경'}, None)]
        for values, field in cases:
            with self.subTest(values=list(values), field=field):
                headers = {'Content-Type': 'application/json'}
                payload = values if values == {} else {'title': '원칙', **values}
                response = self.client.post('/api/notes', content=json.dumps(payload).encode(), headers=headers)
                self.assertEqual(response.status_code, 422, response.text)
                self.assertEqual(set(response.json()), {'detail', 'field'})
                self.assertEqual(response.json()['field'], field)
                if values:
                    response = self.client.patch(f"/api/notes/{note['id']}", content=json.dumps(values).encode(), headers=headers)
                    self.assertEqual(response.status_code, 422, response.text)
                self.assertEqual(self.get_json(f"/api/notes/{note['id']}"), note)
        for value in ([], '본문만', None, True):
            self.assertEqual(self.client.post('/api/notes', json=value).status_code, 422)
        response = self.client.post('/api/notes', content=b'{bad', headers={'Content-Type': 'application/json'})
        self.assertEqual(response.status_code, 422)

    def test_limits_palette_unicode_and_literal_text(self):
        for color in COLORS:
            self.assertEqual(self.make(color=color)['color'], color)
        note = self.make(title='😀' * 120, body='글' * 20000)
        self.assertEqual((len(note['title']), len(note['body'])), (120, 20000))
        text = '<script>문자 그대로</script>\n새 줄'
        self.assertEqual(self.make(body=text)['body'], text)
        self.assertEqual(self.make(title='가')['title'], '가')

    def test_c0_c1_controls_are_rejected_in_titles_and_bodies(self):
        note = self.make()
        for field, controls in (
            ('title', '\u0085\x00\x09\x0a\x0d\x1f\x7f\x80\x9f'),
            ('body', '\u0085\x00\x01\x0b\x0c\x1f\x7f\x80\x9f'),
        ):
            for char in controls:
                with self.subTest(field=field, codepoint=f'U+{ord(char):04X}'):
                    values = {field: f'A{char}B'}
                    headers = {'Content-Type': 'application/json'}
                    for method, path, payload in (
                        ('post', '/api/notes', {'title': '제어 문자 시험', **values}),
                        ('patch', f"/api/notes/{note['id']}", values),
                    ):
                        response = getattr(self.client, method)(path, content=json.dumps(payload).encode(), headers=headers)
                        self.assertEqual(response.status_code, 422, method)
                        self.assertEqual(response.json()['field'], field)
                    self.assertEqual(self.get_json(f"/api/notes/{note['id']}"), note)
        # 제목 양끝의 제어 문자도 공백 제거로 우회하지 못한다.
        for title in ('\u0085AB', 'AB\u0085', '\tAB', 'AB\n'):
            self.assertEqual(self.client.post('/api/notes', json={'title': title}).status_code, 422)
        allowed = '첫\t줄\r\n다음 줄\r끝\n'
        self.assertEqual(self.make(body=allowed)['body'], '첫\t줄\n다음 줄\n끝\n')

    def test_pinned_updated_sort_and_pagination(self):
        a = self.make(title='첫 노트')
        b = self.make(title='둘째 노트')
        pinned = self.make(title='고정', pinned=True)
        newest = self.make(title='가장 최근')
        items = self.get_json('/api/notes')['items']
        self.assertEqual([n['id'] for n in items], [pinned['id'], newest['id'], b['id'], a['id']])
        self.client.patch(f"/api/notes/{a['id']}", json={'body': '수정'})
        page = self.get_json('/api/notes', limit=2, offset=1)
        self.assertEqual(page['total'], 4)
        self.assertEqual([n['id'] for n in page['items']], [a['id'], newest['id']])
        self.assertEqual(self.get_json('/api/notes', offset=100)['items'], [])
        self.client.patch(f"/api/notes/{pinned['id']}", json={'pinned': False})
        self.assertEqual(self.get_json('/api/notes')['items'][0]['id'], pinned['id'])

    def test_same_timestamp_uses_id_descending(self):
        notes = [self.make(title=str(n)) for n in range(3)]
        with sqlite3.connect(self.data_dir / 'moa.sqlite3') as connection:
            connection.execute("UPDATE notes SET updated_at = '2026-01-01T00:00:00+00:00'")
        self.assertEqual([n['id'] for n in self.get_json('/api/notes')['items']], sorted((n['id'] for n in notes), reverse=True))

    def test_search_title_body_case_unicode_and_wildcards(self):
        title = self.make(title='Entry 확인', pinned=True)
        body = self.make(title='다른 제목', body='가나다\nRISK_100% 체크')
        self.make(title='검색과 무관')
        for query, expected in [(' entry ', title), ('risk_100%', body), ('%', body), ('_', body), ('가나', body)]:
            with self.subTest(query=query):
                result = self.get_json('/api/notes', q=query)
                self.assertEqual(result['total'], 1)
                self.assertEqual(result['items'][0]['id'], expected['id'])
        self.assertEqual(self.get_json('/api/notes', q="' OR 1=1 --")['total'], 0)
        for params in ({'q': 'a' * 201}, {'limit': 0}, {'limit': 501}, {'limit': 'x'}, {'offset': -1}, {'offset': 2**62 + 1}):
            self.assertEqual(self.client.get('/api/notes', params=params).status_code, 422)

    def test_authentication_and_origin_protect_all_actions(self):
        note = self.make()
        bad = self.client.patch(f"/api/notes/{note['id']}", json={'title': '거절'}, headers={'Origin': 'https://outside.example'})
        self.assertEqual(bad.status_code, 403)
        self.client.post('/api/auth/logout')
        for method, path, body in [('get', '/api/notes', None), ('get', f"/api/notes/{note['id']}", None),
                                   ('post', '/api/notes', {'title': '인증 필요'}), ('patch', f"/api/notes/{note['id']}", {}),
                                   ('delete', f"/api/notes/{note['id']}", None)]:
            response = getattr(self.client, method)(path, **({'json': body} if body is not None else {}))
            self.assertEqual(response.status_code, 401)

    def test_version_9_migration_keeps_existing_data(self):
        asset = self.upload_one()
        self.server.close()
        path = self.data_dir / 'moa.sqlite3'
        with sqlite3.connect(path) as connection:
            connection.execute('DROP TABLE notes')
            connection.execute('PRAGMA user_version = 9')
        self.server = self.start_server(self.data_dir)
        self.client = self.server.client
        self.assertTrue(self.login().is_success)
        with sqlite3.connect(path) as connection:
            self.assertEqual(connection.execute('PRAGMA user_version').fetchone()[0], 10)
        self.assertEqual(self.get_asset(asset['id'])['id'], asset['id'])
        self.make()

    def test_device_token_does_not_open_notes(self):
        note = self.make()
        paired = self.client.post('/api/devices/pair', json={
            'username': self.USERNAME, 'password': self.PASSWORD, 'name': '노트 접근 시험 기기',
        })
        self.assertEqual(paired.status_code, 200)
        headers = {'Authorization': f"Bearer {paired.json()['token']}"}
        self.client.cookies.clear()
        for method, path, body in [('get', '/api/notes', None), ('get', f"/api/notes/{note['id']}", None),
                                   ('post', '/api/notes', {'title': '토큰 거절'}), ('patch', f"/api/notes/{note['id']}", {}),
                                   ('delete', f"/api/notes/{note['id']}", None)]:
            response = getattr(self.client, method)(path, headers=headers, **({'json': body} if body is not None else {}))
            self.assertEqual(response.status_code, 401)

    def test_full_backup_contains_notes(self):
        note = self.make(body='확인하고 기록하기', color='green', pinned=True)
        response = self.client.get('/api/export/backup')
        self.assertEqual(response.status_code, 200)
        path = self.data_dir / 'notes-backup-copy.sqlite3'
        with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
            path.write_bytes(archive.read('moa.sqlite3'))
        with sqlite3.connect(path) as connection:
            self.assertEqual(connection.execute('SELECT title, body, color, pinned FROM notes WHERE id = ?', (note['id'],)).fetchone(),
                             (note['title'], note['body'], 'green', 1))
