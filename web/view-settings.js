// 설정(#/settings): 테마, 거래 CSV 내보내기·가져오기, 전체 백업, 비밀번호 변경, 홈 화면 설치, 로그아웃,
// 버그 제보·기능 요청과 내 제보, 맨 아래 앱 버전.
// 계약: docs/api-contract.md "통계·보유·내보내기 › 내보내기·가져오기, 계정, 설치(PWA)·테마".

import { h, uid } from './dom.js';
import { api, DOWNLOADS } from './api.js';
import { bumpData, session } from './state.js';
import { confirmDialog, toast } from './components.js';
import { groupDigits } from './format.js';
import { formatDateTime } from './dates.js';
import { THEMES, readTheme, setTheme } from './theme.js';
import { canPromptInstall, isStandalone, onInstallChange, promptInstall, swSupported } from './pwa.js';
import { dataTable } from './table.js';
import { icon } from './icons.js';
import { getVersion, openIssueSheet, versionLabel } from './issues.js';

const ERROR_ROWS = 50;

function card(title, ...children) {
  return h('section', { class: 'card settings-card' }, h('h2', { class: 'section-title' }, title), ...children);
}

function msgLine() {
  return h('p', { class: 'form-msg', role: 'status' });
}

function say(el, text, isError = false) {
  el.textContent = text;
  el.classList.toggle('is-error', Boolean(text) && isError);
}

// ---------- 테마 ----------

function themeCard() {
  let current = readTheme();
  const note = h('p', { class: 'hint' }, '이 기기에만 저장됩니다.');
  const buttons = THEMES.map(([key, label]) =>
    h(
      'button',
      {
        type: 'button',
        class: 'seg-btn',
        'data-theme-choice': key,
        onclick: () => {
          current = key;
          const saved = setTheme(key);
          render();
          note.textContent = saved ? '이 기기에만 저장됩니다.' : '이 브라우저는 설정을 저장할 수 없어 이번 방문에만 적용됩니다.';
        },
      },
      label,
    ),
  );
  function render() {
    for (const btn of buttons) btn.setAttribute('aria-pressed', String(btn.dataset.themeChoice === current));
  }
  render();
  return card(
    '화면 테마',
    h('div', { class: 'segmented segmented-fill seg-3', role: 'group', 'aria-label': '화면 테마' }, buttons),
    note,
  );
}

// ---------- CSV ----------

function csvCard() {
  const fileIn = h('input', { type: 'file', accept: '.csv,text/csv', hidden: true });
  const pickBtn = h('button', { type: 'button', class: 'btn' }, 'CSV 파일 고르기');
  const result = h('div', { class: 'import-result', 'aria-live': 'polite' });
  let busy = false;

  pickBtn.addEventListener('click', () => {
    if (!busy) fileIn.click();
  });
  fileIn.addEventListener('change', () => {
    const file = fileIn.files && fileIn.files[0];
    fileIn.value = '';
    if (file) check(file);
  });

  function setBusy(value) {
    busy = value;
    pickBtn.disabled = value;
  }

  function errorTable(errors) {
    const shown = errors.slice(0, ERROR_ROWS);
    return h(
      'div',
      { class: 'table-box' },
      dataTable({
        caption: 'CSV 오류 줄',
        columns: [
          { label: '줄', cell: (e) => (Number.isInteger(e.row) ? `${groupDigits(e.row)}번째 줄` : '—') },
          { label: '열', cell: (e) => (typeof e.field === 'string' && e.field ? e.field : '—') },
          { label: '내용', cell: (e) => (typeof e.message === 'string' ? e.message : '') },
        ],
        rows: shown,
      }),
      errors.length > shown.length ? h('p', { class: 'hint' }, `외 ${groupDigits(errors.length - shown.length)}줄`) : null,
    );
  }

  async function check(file) {
    setBusy(true);
    result.replaceChildren(h('p', { class: 'hint' }, `‘${file.name}’을(를) 검사하는 중…`));
    let res;
    try {
      res = await api.importTrades(file, true);
    } catch (err) {
      setBusy(false);
      result.replaceChildren(h('p', { class: 'form-msg is-error', role: 'alert' }, err.message));
      return;
    }
    setBusy(false);
    const rows = Number.isInteger(res.rows) ? res.rows : 0;
    const valid = Number.isInteger(res.valid) ? res.valid : 0;
    const errors = Array.isArray(res.errors) ? res.errors.filter((e) => e && typeof e === 'object') : [];
    if (errors.length) {
      result.replaceChildren(
        h(
          'p',
          { class: 'form-msg is-error', role: 'alert' },
          `${groupDigits(rows)}줄 중 오류가 있는 줄이 ${groupDigits(errors.length)}개 있습니다. 한 줄이라도 틀리면 아무것도 가져오지 않으니, CSV를 고친 뒤 다시 고르세요.`,
        ),
        errorTable(errors),
      );
      return;
    }
    if (valid === 0) {
      result.replaceChildren(h('p', { class: 'hint' }, '가져올 거래가 없습니다. 머리글 아래에 거래 줄이 있는지 확인하세요.'));
      return;
    }
    const goBtn = h('button', { type: 'button', class: 'btn btn-primary' }, `${groupDigits(valid)}건 가져오기`);
    const cancelBtn = h('button', { type: 'button', class: 'btn', onclick: () => result.replaceChildren() }, '취소');
    goBtn.addEventListener('click', () => run(file, goBtn, cancelBtn));
    result.replaceChildren(
      h('p', null, `‘${file.name}’ ${groupDigits(rows)}줄을 검사했습니다. 오류가 없고 ${groupDigits(valid)}건을 가져올 수 있습니다.`),
      h('p', { class: 'hint' }, '가져온 거래는 직접 입력한 거래(확인됨)로 저장되고 근거 캡처는 연결되지 않습니다.'),
      h('div', { class: 'empty-actions' }, cancelBtn, goBtn),
    );
  }

  async function run(file, goBtn, cancelBtn) {
    if (busy) return;
    setBusy(true);
    goBtn.disabled = true;
    cancelBtn.disabled = true;
    goBtn.textContent = '가져오는 중…';
    let res;
    try {
      res = await api.importTrades(file, false);
    } catch (err) {
      setBusy(false);
      result.replaceChildren(h('p', { class: 'form-msg is-error', role: 'alert' }, err.message));
      return;
    }
    setBusy(false);
    const errors = Array.isArray(res.errors) ? res.errors : [];
    if (errors.length || !(res.created > 0)) {
      // 검사 뒤에 거래가 바뀌는 등으로 실패하면 아무것도 저장되지 않았다(전부 아니면 전무).
      // replaceChildren에 null을 넘기면 "null" 글자가 찍히므로 있는 것만 넘긴다.
      result.replaceChildren(
        ...[h('p', { class: 'form-msg is-error', role: 'alert' }, '가져오지 못했습니다. 아무것도 저장하지 않았습니다.'), errors.length ? errorTable(errors) : null].filter(Boolean),
      );
      return;
    }
    bumpData();
    toast(`거래 ${groupDigits(res.created)}건을 가져왔습니다.`);
    result.replaceChildren(
      h('p', { class: 'done-note', role: 'status' }, `거래 ${groupDigits(res.created)}건을 가져왔습니다.`),
      h('a', { class: 'btn', href: '#/trades' }, '거래 내역 보기'),
    );
  }

  return card(
    '거래 CSV',
    h('p', { class: 'hint' }, '모든 거래를 날짜순 CSV로 받습니다. 열: 날짜, 종목, 구분, 수량, 단가, 금액, 실현손익, 상태, 태그, 메모.'),
    h('a', { class: 'btn', href: DOWNLOADS.tradesCsv, download: '' }, 'CSV로 내보내기'),
    h('h3', { class: 'block-title' }, '가져오기'),
    h(
      'p',
      { class: 'hint' },
      '내보내기와 같은 열의 CSV를 받습니다(UTF-8·CP949, 1MB·5000줄까지). 먼저 검사 결과를 보여 드리고, 한 줄이라도 틀리면 아무것도 저장하지 않습니다.',
    ),
    pickBtn,
    fileIn,
    result,
  );
}

// ---------- 백업 ----------

function backupCard() {
  const msg = msgLine();
  const btn = h('button', { type: 'button', class: 'btn' }, '전체 백업 받기');
  btn.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: '전체 백업을 받을까요?',
      message:
        '사진 원본·썸네일, 거래 기록과 계정의 비밀번호 해시가 들어 있는 zip 파일입니다. 안전한 곳에만 보관하고 다른 사람에게 보내지 마세요.',
      confirmLabel: '받기',
    });
    if (!ok) return;
    const link = h('a', { href: DOWNLOADS.backup, download: '', hidden: true });
    document.body.append(link);
    link.click();
    link.remove();
    say(msg, '백업 파일을 받기 시작했습니다. 사진이 많으면 시간이 걸립니다.');
  });
  return card(
    '전체 백업',
    h('p', { class: 'notice notice-soft' }, '백업 파일에는 비밀번호 해시가 들어 있으니 안전한 곳에만 보관하세요.'),
    h('p', { class: 'hint' }, '사진과 거래 기록을 통째로 zip으로 받습니다. 복원은 서버를 멈추고 파일을 풀어 넣는 수동 절차입니다.'),
    btn,
    msg,
  );
}

// ---------- 비밀번호 ----------

function passwordCard() {
  const fieldOf = (label, autocomplete, hint) => {
    const input = h('input', { type: 'password', class: 'input', id: uid('pw'), autocomplete, maxlength: 200, required: true });
    const msg = h('p', { class: 'field-msg is-error', id: uid('err'), role: 'alert' });
    const hintEl = hint ? h('p', { class: 'field-hint', id: uid('hint') }, hint) : null;
    input.setAttribute('aria-describedby', [msg.id, hintEl ? hintEl.id : null].filter(Boolean).join(' '));
    input.addEventListener('input', () => {
      msg.textContent = '';
      input.removeAttribute('aria-invalid');
    });
    return {
      input,
      msg,
      el: h('div', { class: 'field' }, h('label', { class: 'field-label', for: input.id }, label), input, hintEl, msg),
      error(text) {
        msg.textContent = text;
        input.setAttribute('aria-invalid', 'true');
      },
    };
  };
  const cur = fieldOf('현재 비밀번호', 'current-password');
  const next = fieldOf('새 비밀번호', 'new-password', '10자 이상');
  const again = fieldOf('새 비밀번호 다시 입력', 'new-password');
  const formMsg = msgLine();
  const submit = h('button', { type: 'submit', class: 'btn btn-primary' }, '비밀번호 바꾸기');
  const fieldset = h('fieldset', { class: 'fieldset' }, cur.el, next.el, again.el);
  const form = h('form', { class: 'form', novalidate: true }, fieldset, formMsg, submit);
  let saving = false;

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return;
    say(formMsg, '');
    const current = cur.input.value;
    const value = next.input.value;
    if (!current) {
      cur.error('현재 비밀번호를 입력하세요.');
      cur.input.focus();
      return;
    }
    if ([...value].length < 10) {
      next.error('새 비밀번호는 10자 이상으로 입력하세요.');
      next.input.focus();
      return;
    }
    if (value !== again.input.value) {
      again.error('새 비밀번호가 서로 다릅니다.');
      again.input.focus();
      return;
    }
    saving = true;
    fieldset.disabled = true;
    submit.disabled = true;
    try {
      await api.changePassword(current, value);
      form.reset();
      say(formMsg, '비밀번호를 바꿨습니다. 다른 기기의 로그인은 모두 끊겼습니다.');
      toast('비밀번호를 바꿨습니다.');
    } catch (err) {
      if (err.status === 401) {
        // 현재 비밀번호가 틀린 401은 세션 만료가 아니다(계약). 로그인 화면으로 보내지 않는다.
        cur.error('현재 비밀번호가 올바르지 않습니다.');
        cur.input.focus();
      } else if (err.status === 429) {
        const minutes = err.retryAfter ? Math.max(1, Math.ceil(err.retryAfter / 60)) : null;
        say(formMsg, minutes ? `시도가 너무 많습니다. ${minutes}분 뒤에 다시 시도하세요.` : err.message, true);
      } else if (err.status === 422) {
        next.error(err.message);
        next.input.focus();
      } else {
        say(formMsg, err.message, true);
      }
    } finally {
      saving = false;
      fieldset.disabled = false;
      submit.disabled = false;
    }
  });

  return card('비밀번호 변경', h('p', { class: 'hint' }, '바꾸면 이 기기를 뺀 다른 기기의 로그인이 모두 끊깁니다.'), form);
}

// ---------- 설치 ----------

function installCard() {
  const body = h('div', { class: 'settings-body' });
  const render = () => {
    // 갤럭시 '공유'로 바로 올리기는 홈 화면에 설치한 앱(HTTPS)에서만 된다(manifest share_target).
    const shareNote = isStandalone()
      ? h('p', { class: 'hint share-note' }, '스크린샷을 찍은 뒤 공유 → 매매모아를 고르면 바로 올라갑니다.')
      : h('p', { class: 'hint share-note' }, '스크린샷을 공유로 바로 올리려면 홈 화면에 설치하세요.');
    if (isStandalone()) {
      body.replaceChildren(h('p', { class: 'hint' }, '홈 화면 앱으로 열려 있습니다.'), shareNote);
      return;
    }
    if (canPromptInstall()) {
      body.replaceChildren(
        h('p', { class: 'hint' }, '홈 화면에 아이콘을 두고 앱처럼 열 수 있습니다. 기록은 서버에만 있고 기기에는 화면 파일만 저장됩니다.'),
        h(
          'button',
          {
            type: 'button',
            class: 'btn',
            onclick: async () => {
              const ok = await promptInstall();
              if (ok) toast('홈 화면에 설치했습니다.');
              render();
            },
          },
          '홈 화면에 설치',
        ),
        shareNote,
      );
      return;
    }
    body.replaceChildren(
      h(
        'p',
        { class: 'hint' },
        swSupported()
          ? '브라우저 메뉴의 ‘홈 화면에 추가’(iPhone은 공유 → ‘홈 화면에 추가’)로 설치할 수 있습니다.'
          : '이 주소에서는 설치할 수 없습니다. HTTPS 주소로 열면 홈 화면에 추가할 수 있습니다.',
      ),
      shareNote,
    );
  };
  render();
  const stop = onInstallChange(() => {
    if (!body.isConnected) {
      stop();
      return;
    }
    render();
  });
  return card('홈 화면에 설치', body);
}

// ---------- 연결된 기기(갤럭시 앱) ----------

/** 이름·마지막 사용·올린 장수, 기기마다 '연결 해제'(확인받기). 폰을 잃어버렸을 때 웹에서 끊는다. */
function devicesCard() {
  const body = h('div', { class: 'devices' }, h('p', { class: 'list-status', role: 'status' }, '불러오는 중…'));
  const msg = msgLine();
  const empty = () =>
    h('p', { class: 'hint' }, '연결된 기기가 없습니다. 갤럭시용 앱에서 이 서버 주소로 연결하면 여기에 나타납니다.');

  function row(device) {
    const last = formatDateTime(device.last_used_at);
    const uploads = typeof device.uploads === 'number' ? `올린 캡처 ${groupDigits(device.uploads)}장` : '';
    const sub = [last ? `마지막 사용 ${last}` : '아직 쓰지 않음', uploads].filter(Boolean).join(' · ');
    const btn = h('button', { type: 'button', class: 'btn btn-small btn-danger' }, '연결 해제');
    const el = h(
      'div',
      { class: 'device-row' },
      h('span', { class: 'row-avatar', 'aria-hidden': 'true' }, icon('phone', { size: 22 })),
      h('span', { class: 'row-main' }, h('span', { class: 'row-title' }, device.name || '이름 없는 기기'), h('span', { class: 'row-sub' }, sub)),
      btn,
    );
    btn.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: `‘${device.name || '이 기기'}’ 연결을 해제할까요?`,
        message: '이 기기의 자동 올리기가 바로 멈춥니다. 다시 쓰려면 앱에서 다시 연결해야 합니다. 올린 캡처는 지워지지 않습니다.',
        confirmLabel: '연결 해제',
        danger: true,
      });
      if (!ok) return;
      btn.disabled = true;
      say(msg, '');
      try {
        await api.deleteDevice(device.id);
        el.remove();
        if (!body.querySelector('.device-row')) body.replaceChildren(empty());
        toast(`‘${device.name || '기기'}’ 연결을 해제했습니다.`);
      } catch (err) {
        btn.disabled = false;
        say(msg, err.message, true);
      }
    });
    return el;
  }

  api
    .listDevices()
    .then((res) => {
      const items = (Array.isArray(res.items) ? res.items : []).filter((d) => d && d.id !== undefined);
      body.replaceChildren(...(items.length ? items.map(row) : [empty()]));
    })
    .catch((err) => {
      body.replaceChildren(h('p', { class: 'hint' }, err.status === 404 ? '이 서버는 아직 기기 연결을 지원하지 않습니다.' : `기기 목록을 불러오지 못했습니다. ${err.message}`));
    });
  return card('연결된 기기', body, msg);
}

// ---------- 제보·버전 ----------

function reportCard() {
  return card(
    '버그 제보·기능 요청',
    h('p', { class: 'hint' }, '쓰다가 이상한 것을 보거나 있었으면 하는 기능이 있으면 알려 주세요. 이 서버에만 저장됩니다.'),
    h(
      'div',
      { class: 'settings-actions' },
      h('button', { type: 'button', class: 'btn', onclick: () => openIssueSheet({}) }, icon('report', { size: 20 }), '버그 제보·기능 요청'),
      h('a', { class: 'btn', href: '#/issues' }, icon('list', { size: 20 }), '내 제보 보기'),
    ),
  );
}

/** 설정 맨 아래: '버전 0.7.0 · 0806c27'(GET /api/version). 모르면 줄을 숨긴다. */
function versionLine() {
  const line = h('p', { class: 'version-line', hidden: true });
  getVersion()
    .then((v) => {
      const label = versionLabel(v);
      if (!label) return;
      line.textContent = `버전 ${label}`;
      line.hidden = false;
    })
    .catch(() => {});
  return line;
}

// ---------- 화면 ----------

export async function renderSettings(container, route, ctx) {
  const logoutBtn = h('button', { type: 'button', class: 'btn btn-danger', onclick: () => ctx.logout() }, '로그아웃');
  container.replaceChildren(
    h(
      'section',
      { class: 'view settings' },
      h(
        'header',
        { class: 'view-head is-sub' },
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': '뒤로', onclick: () => ctx.back('#/home') }, icon('back')),
        h('h1', { class: 'view-title' }, '설정'),
      ),
      themeCard(),
      csvCard(),
      backupCard(),
      passwordCard(),
      installCard(),
      devicesCard(),
      card(
        '계정',
        h('p', { class: 'hint' }, session.username ? `‘${session.username}’(으)로 로그인했습니다.` : '로그인했습니다.'),
        logoutBtn,
      ),
      reportCard(),
      versionLine(),
    ),
  );
}
