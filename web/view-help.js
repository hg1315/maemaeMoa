// 사용 안내(#/help, 계약 F26): 처음 쓰는 사람을 위한 정적 화면. API를 부르지 않고 로그인 없이도 열린다.
// 차례는 사용 설명서(docs/guide.md)와 같다. 로그인했으면 단계마다 그 화면으로 가는 링크, 로그인 전에는 글만.
// 실제 금액·계정·주소는 넣지 않는다(예시 주소는 example).

import { h } from './dom.js';
import { icon } from './icons.js';

// [제목, 문단들, [링크 주소, 링크 글]?]
const SECTIONS = [
  [
    '받을 것',
    [
      '매매모아는 운영자가 따로 띄운 서버에 기록을 모읍니다. 쓰기 전에 운영자에게 서버 주소(예: https://moa.example.com)와 아이디·비밀번호를 받으세요.',
      '갤럭시 휴대폰에서 캡처를 자동으로 올리려면 운영자에게 매매모아 앱(APK) 파일도 받으세요. 웹 화면만 써도 됩니다.',
    ],
  ],
  [
    'APK 설치',
    [
      '받은 APK 파일을 휴대폰에서 엽니다. "출처를 알 수 없는 앱" 설치를 물으면 이 파일을 연 앱(내 파일·브라우저 등)에 허용한 뒤 설치합니다.',
      '설치가 끝나면 허용은 다시 꺼도 됩니다.',
    ],
  ],
  [
    '연결',
    [
      '앱을 열고 서버 주소와 아이디·비밀번호를 적은 뒤 연결을 누릅니다.',
      '웹에서는 같은 서버 주소를 브라우저로 열고 로그인합니다.',
    ],
  ],
  [
    '증권 앱 고르기·자동 올리기',
    [
      '연결한 뒤 앱에서 캡처를 올릴 증권 앱을 고르고 자동 올리기를 켭니다. 고른 증권 앱 화면을 캡처하면 알아서 서버로 올라갑니다.',
      '웹에서는 캡처 사진을 직접 골라 올릴 수 있습니다.',
    ],
    ['#/upload', '캡처 올리기'],
  ],
  [
    '캡처 모아 보기',
    ['올라온 캡처는 캡처 화면에서 모음·유형별로 모아 보고, 필요 없는 사진은 지울 수 있습니다.'],
    ['#/captures', '캡처 보기'],
  ],
  [
    '자동 인식 확인',
    [
      '캡처에서 읽어 낸 거래는 "확인 전"으로 들어옵니다. 날짜·종목·수량·단가가 맞는지 보고 확인하거나 고치세요.',
      '자동 인식은 틀릴 수 있으니 확인한 거래만 믿고 쓰는 것이 좋습니다.',
    ],
    ['#/trades?status=needs_review', '확인 전 거래 보기'],
  ],
  [
    '직접 입력(거래·배당금·이자)',
    [
      '새 기록은 모두 아래 기록하기(+)(넓은 화면은 왼쪽 기록하기) 한 곳에서 시작합니다.',
      '캡처가 없는 거래는 기록하기(+) > 거래 직접 입력으로 적습니다. 달력에서 날짜를 고른 채로 열면 그 날짜가, 종목 화면에서 열면 그 종목이 미리 채워집니다.',
      '받은 배당금과 CMA 같은 계좌의 이자는 기록하기(+) > 배당금·이자 입력으로 적습니다. 시트 맨 위에서 배당금과 이자를 고릅니다. 둘 다 실현손익·매수·매도 합계에 더하지 않고 따로 모입니다.',
      '그날의 코스피·코스닥 지수 캡처와 오늘의 투자수익·누적 수익은 기록하기(+) > 시장 일지 기록으로 적습니다. 증권 앱이 보여 주는 평가 기준 수익을 직접 옮겨 적는 참고 기록이라 실현손익과 따로 둡니다.',
    ],
    ['#/dividends', '배당·이자 보기'],
    ['#/journal', '시장 일지 보기'],
  ],
  [
    '보기',
    [
      '대시보드에서 기간별 매수·매도·실현손익을, 달력에서 날짜별 거래를 봅니다.',
      '종목 탭에서는 종목별로 모아 보고, 목록 보기에서 최근 거래순·처음 거래순을 바꿀 수 있습니다. 거래 내역은 최신순·오래된순으로 바꿀 수 있습니다.',
    ],
    ['#/home', '대시보드'],
    ['#/calendar', '달력'],
    ['#/instruments', '종목'],
    ['#/trades', '거래 내역'],
  ],
  [
    '백업',
    ['설정에서 전체 백업을 받아 두세요. 기록과 사진이 한 파일에 담깁니다. 거래는 CSV로도 내보낼 수 있습니다.'],
    ['#/settings', '설정'],
  ],
  [
    '문제 알리기',
    ['이상한 점이나 바라는 점은 화면 머리의 제보 단추로 알려 주세요. 처리 상황은 설정 › 내 제보에서 봅니다.'],
    ['#/issues', '제보 보기'],
  ],
  [
    '자주 묻는 것',
    [
      '비밀번호를 잊었어요: 운영자에게 다시 정해 달라고 하세요.',
      '캡처가 안 올라가요: 앱에서 올릴 증권 앱과 자동 올리기가 켜져 있는지, 서버에 연결되어 있는지 확인하세요.',
      '숫자가 틀려요: 거래 내역에서 그 거래를 눌러 고치면 됩니다.',
    ],
  ],
];

/**
 * 사용 안내 화면을 그린다.
 * loggedIn: 링크를 보일지. onBack: 뒤로 단추를 눌렀을 때.
 */
export function renderHelpPage(container, { loggedIn = false, onBack } = {}) {
  const sections = SECTIONS.map(([title, paras, ...links], i) =>
    h(
      'section',
      { class: 'card help-section', 'aria-labelledby': `help-s${i}` },
      h('h2', { class: 'help-title', id: `help-s${i}` }, h('span', { class: 'help-step num', 'aria-hidden': 'true' }, String(i + 1)), title),
      paras.map((text) => h('p', { class: 'help-text' }, text)),
      loggedIn && links.length
        ? h(
            'p',
            { class: 'help-links' },
            links.map(([href, label]) => h('a', { class: 'btn btn-small', href }, label, h('span', { 'aria-hidden': 'true' }, ' ›'))),
          )
        : null,
    ),
  );
  container.replaceChildren(
    h(
      'section',
      { class: 'view help-view' },
      h(
        'header',
        { class: 'view-head is-sub' },
        onBack ? h('button', { type: 'button', class: 'icon-btn', 'aria-label': '뒤로', onclick: onBack }, icon('back')) : null,
        h('h1', { class: 'view-title', tabindex: '-1' }, '사용 안내'),
      ),
      h(
        'p',
        { class: 'hint' },
        loggedIn
          ? '설치부터 보기까지 차례대로 적었습니다. 단계마다 그 화면으로 갈 수 있습니다.'
          : '설치부터 보기까지 차례대로 적었습니다. 로그인하면 단계마다 그 화면으로 갈 수 있습니다.',
      ),
      sections,
    ),
  );
}

export function renderHelp(container, route, ctx) {
  renderHelpPage(container, { loggedIn: true, onBack: () => ctx.back('#/settings') });
}
