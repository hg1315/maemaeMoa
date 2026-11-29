// F10 계약 UI 시나리오. 앱 구현을 읽지 않고 101acac의 문구·역할로 작성했다.
// 직접 실행하지 않는다. check_instrument_entry.mjs <합성 fixture> --f10에서 호출한다.
// 준비만 한 코드이며 실제 실행 결과는 별도로 기록해야 한다. seed/서버/브라우저 생성 없음.
import assert from 'node:assert/strict';

const fold = (text) => text.normalize('NFC').toLowerCase().replace(/\s/gu, '');
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const namePattern = (text) => new RegExp(`^${[...text.normalize('NFC')].filter((c) => !/\s/u.test(c)).map(escape).join('\\s*')}(?:$|[ ·])`, 'iu');
// 연도·선택 안내를 덧붙인 이름도 같은 달이다. 날짜(일) 버튼과는 구분한다.
const monthPattern = (year, month) => new RegExp(`^[^0-9]*(?:${year}년\\s*)?${month < 10 ? '0?' : ''}${month}월(?:$|[\\s·,:().]+(?![0-9]{1,2}일).*)$`);

export async function runF10Experience(ui) {
  const { cdp, find, press, type, key, api, navigate, until, fixture, fixtures,
    editor, openEditor, closeEditor, snapshot, mutations, report, check, withTradeReadFailure } = ui;
  const value = (node) => cdp.call(node, 'function(){return this.value;}');
  const text = () => cdp.eval('document.body.innerText');
  const tradeDialog = (required = true) => find(['dialog'], /거래/, null, required);
  const searchInput = () => until(() => find(['searchbox', 'textbox', 'combobox'], /검색/, null, false), '검색 화면 갱신 뒤 입력칸 없음');

  async function reloadApp() {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('페이지 로드 시간 초과')), 10000);
      cdp.on('Page.loadEventFired', () => { clearTimeout(timer); resolve(); });
      cdp.send('Page.reload').catch((error) => { clearTimeout(timer); reject(error); });
    });
    await until(() => find(['link', 'button'], /^캡처(?:$|,)/, null, false), '새로 읽은 앱의 탐색 메뉴 없음');
  }

  async function submitSearch(query) {
    const input = await searchInput();
    await type(input, query); await key('Enter', 'Enter', 13);
  }

  const storageKeysContaining = (marker) => cdp.eval(`Object.keys(localStorage).filter(key=>
    (localStorage.getItem(key)||'').includes(${JSON.stringify(marker)}))`);

  async function clearRecent() {
    await press(await find(['button'], /^전체 지우기$/));
    const confirmation = await find(['dialog'], /.*/, null, false);
    if (confirmation) await press(await find(['button'], /^(전체 지우기|지우기|확인)$/, confirmation));
  }

  async function detectLiteralArtifacts(view) {
    const found = await cdp.eval(`(() => {
      const walk=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT), found=[];
      for(let node=walk.nextNode();node;node=walk.nextNode()) {
        const word=node.textContent.trim(), e=node.parentElement;
        if(!/^(null|undefined|NaN)$/.test(word)||!e) continue;
        const r=e.getBoundingClientRect(),s=getComputedStyle(e);
        if(r.width>0&&r.height>0&&s.visibility!=='hidden'&&s.display!=='none') found.push(word);
      }
      return [...new Set(found)];
    })()`);
    if (found.length) {
      report.findings ||= [];
      report.findings.push({ code: 'F10-UI-1', view, literals: found });
      await ui.screenshot(`f10-artifact-${view}`);
      console.log(`앱 결함: ${view}의 ${found.join('/')} 문자열 노출`);
    }
  }

  async function unchanged(name, run) {
    await check(name, async () => {
      const count = mutations.length;
      const before = [];
      for (const item of fixtures) before.push(await snapshot(item.asset_id));
      await run();
      const after = [];
      for (const item of fixtures) after.push(await snapshot(item.asset_id));
      assert.deepEqual(after, before, 'UI 탐색/초안 선택이 서버 기록을 바꿨습니다.');
      assert.equal(mutations.length, count, '저장 없는 동작에서 쓰기 요청이 발생했습니다.');
    });
  }

  async function registeredNames() {
    const names = new Map();
    const add = (name) => { if (typeof name === 'string' && name.trim()) names.set(fold(name), name); };
    for (const item of (await api('/api/instruments')).items) add(item.name);
    for (let offset = 0; ; offset += 500) {
      const page = await api(`/api/trades?limit=500&offset=${offset}`);
      for (const trade of page.items) add(trade.instrument);
      if (offset + page.items.length >= page.total) break;
      assert(page.items.length && offset < 10000, '합성 거래 fixture 한도 초과');
    }
    return [...names.values()];
  }

  async function selectRegistered(dialog, names) {
    await press(await find(['button'], /^기존 종목 선택$/, dialog));
    const menu = await until(() => find(['listbox', 'menu', 'dialog'], /기존 종목/, null, false), '기존 종목 목록의 접근성 역할/이름 없음');
    if (!names.length) {
      assert.match(await cdp.call(menu, 'function(){return this.textContent;}'), /없|비어/, '빈 종목 목록 안내 없음');
      await key('Escape', 'Escape', 27);
      return null;
    }
    // 사진과 직접 거래의 후보를 모두 검사한다. 중복 역할/이름이면 find가 실패한다.
    for (const name of names) await until(() => find(['option', 'menuitem', 'button'], namePattern(name), menu, false), `기존 종목 후보 없음: ${name}`);
    const selected = names[0];
    await press(await find(['option', 'menuitem', 'button'], namePattern(selected), menu));
    if (await find(['listbox', 'menu', 'dialog'], /기존 종목/, null, false)) await key('Escape', 'Escape', 27);
    return selected;
  }

  async function cancelTrade(dialog) {
    await press(await find(['button'], /^(취소|닫기)$/, dialog));
    const discard = await find(['button'], /버리|저장하지 않/, null, false);
    if (discard) await press(discard);
    await until(async () => !await tradeDialog(false), '거래 초안 취소 후 창이 닫히지 않습니다.');
  }

  await unchanged('f10-chip-opens-single-existing-trade', async () => {
    const item = fixture('trade-one');
    const before = await snapshot(item.asset_id);
    const matches = before.trades.filter((trade) =>
      (trade.asset_id === item.asset_id || trade.asset_ids?.includes(item.asset_id)) && fold(trade.instrument || '') === fold('삼성전자'));
    assert.equal(matches.length, 1, '준비 부족: trade-one은 같은 사진/종목의 거래 정확히 1건이어야 합니다.');
    await navigate(item.url); await press(await find(['button', 'link'], /^삼성전자(?:$|\s*·\s*거래)/));
    const dialog = await until(() => find(['dialog'], /^거래 수정$/, null, false), '기존 거래 수정 창 없음');
    assert.match(dialog.name.value, /수정/, '기존 1건을 새 입력으로 열었습니다.');
    for (const [label, field] of [['수량', 'quantity'], ['단가', 'price'], ['금액', 'amount']]) {
      const control = await find(['textbox', 'spinbutton'], new RegExp(`^${label}(?:$|[ (])`), dialog);
      assert.equal((await value(control)).replaceAll(',', ''), String(matches[0][field]), `기존 거래 ${label} 불일치`);
    }
    const note = await find(['textbox'], /^메모(?:$|[ (])/, dialog);
    assert.equal(await value(note), matches[0].note);
    await selectRegistered(dialog, await registeredNames());
    assert.equal(await value(note), matches[0].note, '거래 수정의 기존 종목 선택이 메모를 지웠습니다.');
    await cancelTrade(dialog);
  });

  await unchanged('f10-chip-multiple-trades-explicit-new', async () => {
    const item = fixture('trade-many');
    const before = await snapshot(item.asset_id);
    const matches = before.trades.filter((trade) =>
      (trade.asset_id === item.asset_id || trade.asset_ids?.includes(item.asset_id)) && fold(trade.instrument || '') === fold('삼성전자'));
    assert.equal(matches.length, 2, '준비 부족: trade-many은 같은 사진/종목의 거래 2건이어야 합니다.');
    await navigate(item.url); await press(await find(['button', 'link'], /^삼성전자(?:$|\s*·\s*거래)/));
    const chooser = await until(() => tradeDialog(false), '여러 거래 선택 창 없음');
    await press(await until(() => find(['button', 'link'], /새 거래/, chooser, false), '복수 거래 조회 뒤 명시적 새 거래 동작 없음'));
    const dialog = await until(() => find(['dialog'], /^거래 입력$/, null, false), '명시적으로 새 거래를 선택한 뒤 입력 창 없음');
    const instrument = await find(['textbox', 'combobox'], /^종목(?:$|[ (])/, dialog);
    assert.equal(await value(instrument), '삼성전자');
    const quantity = await find(['textbox', 'spinbutton'], /^수량(?:$|[ (])/, dialog);
    assert.equal(await value(quantity), '', '새 거래에 기존 거래 수량을 임의로 넣었습니다.');
    await cancelTrade(dialog);
  });

  await unchanged('f10-trade-query-failure-does-not-create-duplicate', async () => {
    const item = fixture('trade-one');
    await navigate(item.url);
    await withTradeReadFailure(item.asset_id, async () => {
      await press(await find(['button', 'link'], /^삼성전자(?:$|\s*·\s*거래)/));
      await until(async () => /거래[\s\S]*(조회|불러오)[\s\S]*(실패|못|다시)|F10 합성 거래 조회 실패/.test(await text()), '거래 조회 실패 안내 없음');
      const dialog = await tradeDialog(false);
      if (dialog) assert(!await find(['textbox', 'combobox'], /^종목(?:$|[ (])/, dialog, false), '조회 실패를 새 거래 입력으로 처리했습니다.');
    });
    // 오류 창은 남아 있어도 된다. 배경의 칩을 누를 수 있다고 가정하지 않는다.
    const errorDialog = await find(['dialog'], /.*/, null, false);
    let retried = false;
    if (errorDialog) {
      const retry = await find(['button'], /다시.*(조회|시도|불러)|재조회|재시도/, errorDialog, false);
      if (retry) { await press(retry); retried = true; }
      else {
        await press(await find(['button'], /^(취소|닫기|확인)$/, errorDialog));
        await until(async () => !await find(['dialog'], /.*/, null, false), '오류 창을 명시적으로 닫지 못했습니다.');
      }
    }
    if (!retried) await press(await find(['button', 'link'], /^삼성전자(?:$|\s*·\s*거래)/));
    const recovered = await until(async () => {
      const dialog = await tradeDialog(false);
      return dialog && /수정/.test(dialog.name.value) ? dialog : null;
    }, '조회 복구 뒤 기존 거래 수정 없음');
    await cancelTrade(recovered);
  });

  for (const which of ['ocr-none', 'ocr-two']) await unchanged(`f10-photo-dropdown-${which}`, async () => {
    await navigate(fixture(which).url); await openEditor();
    const { dialog, field } = await editor();
    const selected = await selectRegistered(dialog, await registeredNames());
    if (selected) {
      const draftText = await cdp.call(dialog, 'function(){return this.textContent;}');
      assert(draftText.includes(selected) || fold(await value(field)) === fold(selected), '선택 종목이 사진 초안에 없습니다.');
    }
    await type(field, 'F10 목록 밖 직접 입력');
    assert.equal(await value(field), 'F10 목록 밖 직접 입력', '직접 입력이 제한됐습니다.');
    await closeEditor();
  });

  await unchanged('f10-trade-dropdown-draft', async () => {
    const item = fixture('ocr-two');
    await navigate(item.url);
    await press(await find(['button', 'link'], /^삼성전자(?:$|\s*·\s*거래)/));
    const dialog = await until(() => find(['dialog'], /^거래 입력$/, null, false), '종목 칩의 거래 입력 없음');
    const note = await find(['textbox'], /^메모(?:$|[ (])/, dialog);
    const amount = await find(['textbox', 'spinbutton'], /^금액(?:$|[ (])/, dialog);
    await type(note, 'F10 종목 선택 전 메모 초안'); await type(amount, '123');
    const notesBefore = await value(note), amountBefore = await value(amount);
    const selected = await selectRegistered(dialog, await registeredNames());
    const instrument = await find(['textbox', 'combobox'], /^종목(?:$|[ (])/, dialog);
    if (selected) assert.equal(fold(await value(instrument)), fold(selected));
    assert.equal(await value(note), notesBefore, '종목 선택이 메모를 지웠습니다.');
    assert.equal(await value(amount), amountBefore, '종목 선택이 금액을 지웠습니다.');
    await type(instrument, 'F10 직접 새 종목');
    assert.equal(await value(instrument), 'F10 직접 새 종목');
    await cancelTrade(dialog);
  });

  await unchanged('f10-calendar-day-month-year', async () => {
    await navigate('/#/calendar');
    const controls = ['tab', 'button', 'radio'];
    for (const unit of ['일', '월', '년']) await find(controls, new RegExp(`^${unit}$`));
    await press(await find(controls, /^월$/));
    await until(async () => /기록(?:한)? (사진|캡처)/.test(await text()), '월 종합의 기록 사진 수 이름 없음');
    for (const label of [/업로드(?:한)? (사진|캡처)/, /거래/, /실현손익/]) assert.match(await text(), label);
    await press(await find(controls, /^년$/));
    const expected = await api('/api/calendar/overview?unit=year');
    assert(expected.items.length, '준비 부족: 연도 이동을 확인할 합성 기록이 필요합니다.');
    const year = expected.items[0].period;
    const yearChoice = await until(() => find(['button', 'link'], new RegExp(`^${year}년(?:$|[\\s·,])`), null, false), '연도 종합 선택 없음');
    await detectLiteralArtifacts('year');
    await press(yearChoice);
    // 연도 선택은 월 보기, 월 선택은 일 보기로 이어져야 한다.
    const monthData = await api(`/api/calendar/overview?year=${year}`);
    const firstMonth = Number(monthData.items[0].period.slice(5));
    const monthChoice = await until(() => find(['button', 'link'], monthPattern(year, firstMonth), null, false), '월 종합 선택 없음');
    await detectLiteralArtifacts('month');
    await press(monthChoice);
    assert.match(await text(), new RegExp(`${year}년\\s*${firstMonth}월`));
    await find(controls, /^일$/);
    await ui.screenshot('f10-calendar-day-cards'); // 날짜 카드의 외곽·간격은 이 PNG로도 확인한다.
  });

  await unchanged('f10-recorded-months-green-and-label', async () => {
    await navigate('/#/calendar');
    const monthTitle = await find(['button'], /^[0-9]{4}년\s*[0-9]{1,2}월(?:$|[\s·,:().]+(?![0-9]{1,2}일).*)$/);
    const year = Number(monthTitle.name.value.match(/([0-9]{4})년/)[1]);
    const expected = await api(`/api/calendar/months?year=${year}&date_basis=record`);
    await press(monthTitle);
    const recorded = new Set(expected.months.map((item) => Number(item.month.slice(5))));
    for (let month = 1; month <= 12; month++) {
      const control = await until(async () => {
        const candidate = await find(['button', 'radio'], monthPattern(year, month), null, false);
        return candidate && !candidate.name.value.includes('확인 중') ? candidate : null;
      }, `${month}월 기록 유무 조회가 끝나지 않았습니다.`);
      const name = control.name?.value || '';
      assert.equal(name.includes('기록 있음'), recorded.has(month), `${month}월의 기록 설명 불일치`);
      if (recorded.has(month)) {
        const green = await cdp.call(control, `function() {
          return [this,...this.querySelectorAll('*')].some(e=>{
            const s=getComputedStyle(e),r=e.getBoundingClientRect();
            const c=s.backgroundColor.match(/[0-9.]+/g)?.map(Number);
            return r.width>0&&r.height>0&&c&&c[1]>c[0]+4&&c[1]>c[2]+4&&(c.length<4||c[3]>0);
          });
        }`);
        assert(green, `${month}월의 초록 음영 없음(시각 확인도 필요)`);
      }
    }
    await key('Escape', 'Escape', 27);
  });

  await unchanged('f10-recent-search-five-and-submit-only', async () => {
    await navigate('/#/captures');
    let search = await searchInput();
    const words = Array.from({ length: 6 }, (_, i) => `F10 합성 검색 ${i + 1}`);
    await type(search, 'F10 아직 실행하지 않은 조각');
    assert(!await find(['button'], /^F10 아직 실행하지 않은 조각$/, null, false), '입력 중 조각이 최근어로 저장됐습니다.');
    for (const word of words) {
      search = await searchInput();
      await type(search, word); await key('Enter', 'Enter', 13);
      await until(() => find(['button'], new RegExp(`^${escape(word)}$`), null, false), '검색 실행 후 최근어 버튼 없음');
    }
    assert(!await find(['button'], new RegExp(`^${escape(words[0])}$`), null, false), '최근어가 5개를 넘습니다.');
    const visibleOrder = await cdp.eval(`Array.from(document.querySelectorAll('button')).filter(e=>e.getBoundingClientRect().height>0)
      .map(e=>(e.getAttribute('aria-label')||e.textContent).trim()).filter(s=>${JSON.stringify(words)}.includes(s))`);
    assert.deepEqual(visibleOrder, words.slice(1).reverse(), '최근어 최신순/개수 불일치');
    await press(await find(['button'], new RegExp(`^${escape(words[2])}$`)));
    search = await searchInput();
    assert.equal(await value(search), words[2], '최근어 선택이 검색창을 채우지 않았습니다.');
  });

  await unchanged('f10-recent-normalization-and-clear', async () => {
    await navigate('/#/captures'); await clearRecent();
    await submitSearch(`  F10 ${'삼성전자'.normalize('NFD')}   eTf   `);
    await until(() => find(['button'], /^F10 삼성전자 eTf$/, null, false), 'NFC/공백 정리된 최근어 없음');
    await submitSearch('f10 삼성전자 ETF');
    await until(() => find(['button'], /^f10 삼성전자 ETF$/, null, false), '가장 최근 입력한 표기를 유지하지 않았습니다.');
    const duplicates = await cdp.eval(`Array.from(document.querySelectorAll('button')).filter(e=>e.getBoundingClientRect().height>0)
      .map(e=>(e.getAttribute('aria-label')||e.textContent).trim())
      .filter(s=>s.normalize('NFC').trim().replace(/\\s+/gu,' ').toLowerCase()==='f10 삼성전자 etf')`);
    assert.deepEqual(duplicates, ['f10 삼성전자 ETF'], 'NFC/대소문자/공백 중복이 합쳐지지 않았습니다.');
    await submitSearch('   ');
    await find(['button'], /^f10 삼성전자 ETF$/); // 빈 입력은 이전 최근어를 없애거나 새 항목을 만들지 않는다.
    assert((await storageKeysContaining('f10 삼성전자 ETF')).length, '최근어가 로컬에 보관되지 않았습니다.');
    await clearRecent();
    await until(async () => !(await storageKeysContaining('f10 삼성전자 ETF')).length, '전체 지우기가 로컬 최근어를 지우지 않았습니다.');
    assert(!await find(['button'], /^f10 삼성전자 ETF$/, null, false), '전체 지우기 뒤 최근어가 남았습니다.');
  });

  await unchanged('f10-recent-long-query-and-corrupt-storage', async () => {
    await navigate('/#/captures');
    const long = 'F10' + '긴'.repeat(198); // 201자: 검색 자체는 허용, 최근어 저장은 최대 200자.
    await ui.withSearchReadProbe(long, () => submitSearch(long));
    assert.equal(await value(await searchInput()), long, '긴 검색 자체가 잘렸습니다.');
    assert(!await find(['button'], new RegExp(`^${escape(long)}$`), null, false), '201자 최근어를 그대로 보관했습니다.');
    const marker = 'F10 저장소 손상 검증';
    await submitSearch(marker);
    await until(() => find(['button'], new RegExp(`^${escape(marker)}$`), null, false), '손상 시험용 최근어 없음');
    const keys = await storageKeysContaining(marker);
    assert(keys.length, '손상 시험 대상의 로컬 키를 찾을 수 없습니다.');
    // 앱의 키/JSON 구조를 추측하지 않는다. 이 전용 프로필에서 합성 검색어가 든 키만 바꾼다.
    await cdp.eval(`for (const key of ${JSON.stringify(keys)}) localStorage.setItem(key,'{"F10-corrupt":');`);
    await reloadApp(); await navigate('/#/captures');
    await submitSearch('F10 손상 후 새 검색');
    await until(() => find(['button'], /^F10 손상 후 새 검색$/, null, false), '손상 저장소가 검색/새 최근어 저장을 막았습니다.');
  });

  await unchanged('f10-date-range-mobile', async () => {
    for (const width of [360, 390]) for (const theme of ['light', 'dark']) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: true });
      await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
      await navigate('/#/trades');
      if (!await find(['Date', 'textbox', 'combobox'], /^시작일(?:$|[ (])/, null, false)) {
        await press(await find(['DisclosureTriangle', 'button'], /기간.*직접 지정|필터/));
        await until(() => find(['Date', 'textbox', 'combobox'], /^시작일(?:$|[ (])/, null, false), '기간 필터를 펼쳐도 시작일 없음');
      }
      const fields = [[/^시작일(?:$|[ (])/, '2026-01-02'], [/^종료일(?:$|[ (])/, '2026-11-29']];
      for (const [label, date] of fields) {
        const input = await find(['Date', 'textbox', 'combobox'], label);
        await cdp.call(input, `function(date){
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(this,date);
          this.dispatchEvent(new Event('input',{bubbles:true}));
          this.dispatchEvent(new Event('change',{bubbles:true}));
        }`, [date]);
      }
      for (const [label, date] of fields) {
        const input = await find(['Date', 'textbox', 'combobox'], label);
        const metrics = await cdp.call(input, `function(){
          const r=this.getBoundingClientRect(),s=getComputedStyle(this);
          const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
          ctx.font=s.fontStyle+' '+s.fontWeight+' '+s.fontSize+' '+s.fontFamily;
          const date=this.value.split('-').map(Number);
          const displayed=new Intl.DateTimeFormat(navigator.language,{year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(date[0],date[1]-1,date[2]));
          return {value:this.value,width:r.width,font:parseFloat(s.fontSize),overflow:s.textOverflow,scroll:this.scrollWidth,client:this.clientWidth,
            available:this.clientWidth-parseFloat(s.paddingLeft)-parseFloat(s.paddingRight)-(this.type==='date'?24:0),
            textWidth:Math.max(ctx.measureText(this.value).width,ctx.measureText(displayed).width)};
        }`);
        assert.equal(metrics.value, date, '전체 날짜를 채운 뒤 너비를 검사하지 못했습니다.');
        assert(metrics.font >= 16, '날짜 입력 글자가 16px 미만입니다.');
        assert.notEqual(metrics.overflow, 'ellipsis', '날짜가 말줄임 처리됐습니다.');
        assert(metrics.scroll <= metrics.client + 1, '날짜 입력 내용이 잘립니다.');
        assert(metrics.available >= metrics.textWidth, '전체 날짜 글자에 비해 입력 너비가 작습니다.');
        report.checks.push({ name: `f10-range-${width}-${theme}-${date}`, metrics });
      }
      assert(await cdp.eval('document.documentElement.scrollWidth <= innerWidth + 1'), '날짜 범위 화면 가로 넘침');
      await cdp.call(await find(['Date', 'textbox', 'combobox'], fields[0][0]), 'function(){this.scrollIntoView({block:"center",behavior:"instant"});}');
      await ui.screenshot(`f10-range-${width}-${theme}`);
    }
  });

  await unchanged('f10-android-ua-single-web-header', async () => {
    const originalUA = await cdp.eval('navigator.userAgent');
    const brands = () => cdp.eval(`Array.from(document.querySelectorAll('header,[role=banner]')).filter(e=>{
      const r=e.getBoundingClientRect();
      const words=e.textContent+' '+Array.from(e.querySelectorAll('img')).map(img=>img.alt).join(' ');
      return r.width>0&&r.height>0&&/매매모아/.test(words);
    }).length`);
    try {
      await navigate('/#/home');
      await until(async () => await brands() > 0, '일반 브라우저 브랜드 제목줄 없음');
      await cdp.send('Emulation.setUserAgentOverride', { userAgent: `${originalUA} MaemaeMoaAndroid/1` });
      await reloadApp();
      assert.equal(await brands(), 0, 'Android UA에서도 중복 웹 브랜드 제목줄이 보입니다.');
    } finally {
      await cdp.send('Emulation.setUserAgentOverride', { userAgent: originalUA });
      await reloadApp();
    }
  });

  await unchanged('f10-explicit-logout-clears-recent', async () => {
    await ui.withSessionActions(async () => {
      try {
        await navigate('/#/captures'); await submitSearch('F10 로그아웃 삭제 검증');
        await until(() => find(['button'], /^F10 로그아웃 삭제 검증$/, null, false), '로그아웃 전 최근어 없음');
        assert((await storageKeysContaining('F10 로그아웃 삭제 검증')).length);
        await navigate('/#/settings');
        await press(await find(['button'], /^로그아웃$/));
        const confirmation = await find(['dialog'], /.*/, null, false);
        if (confirmation) await press(await find(['button'], /^(로그아웃|확인)$/, confirmation));
        await until(async () => !(await api('/api/auth/status')).authenticated, '명시적 로그아웃 실패');
        assert.deepEqual(await storageKeysContaining('F10 로그아웃 삭제 검증'), [], '로그아웃이 로컬 최근어를 지우지 않았습니다.');
      } finally { await ui.loginTestAccount(); await reloadApp(); }
    });
    await navigate('/#/captures');
    assert(!await find(['button'], /^F10 로그아웃 삭제 검증$/, null, false), '다시 로그인한 뒤 이전 최근어가 돌아왔습니다.');
  });

  report.manual.push('F10: 빈 기존 종목/후보 조회 실패는 합성 응답으로 별도 검사 필요');
  report.manual.push('F10: 날짜 카드 외곽/간격/로딩·오류 형식과 날짜 전체 표시 PNG 육안 확인');
  report.manual.push('F10: 최근 검색어 200자 정확한 경계와 저장소 API 자체 거절은 추가 확인 필요');
  report.manual.push('F10: Native 제목줄/메뉴·권한·앱 선택은 Backend 및 실제 기기 검증');
  assert.deepEqual(report.findings || [], [], 'literal null/undefined/NaN 앱 결함이 남아 있어 최종 통과가 아닙니다.');
}
