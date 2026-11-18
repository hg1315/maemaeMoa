// DOM 생성 도우미.
// 서버·사용자 값은 텍스트 노드나 setAttribute로만 들어간다. HTML 문자열을 파싱하는 경로는 두지 않는다.

function appendChildren(el, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false || child === '') continue;
    if (Array.isArray(child)) appendChildren(el, child);
    else if (child instanceof Node) el.appendChild(child);
    else el.appendChild(document.createTextNode(String(child)));
  }
}

/**
 * h('button', { class: 'btn', type: 'button', onclick: fn }, '추가')
 * - class: className
 * - value: 자식을 붙인 뒤 프로퍼티로 넣는다(select가 옵션을 찾을 수 있게).
 * - on*: 이벤트 리스너
 * - true: 값 없는 속성, false·null·undefined: 생략
 */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  let value;
  if (props) {
    for (const [key, val] of Object.entries(props)) {
      if (val === null || val === undefined || val === false) continue;
      if (key === 'class') el.className = val;
      else if (key === 'value') value = val;
      else if (key.startsWith('on') && typeof val === 'function') el.addEventListener(key.slice(2), val);
      else el.setAttribute(key, val === true ? '' : String(val));
    }
  }
  appendChildren(el, children);
  if (value !== undefined) el.value = value;
  return el;
}

let counter = 0;

export function uid(prefix = 'id') {
  counter += 1;
  return `${prefix}-${counter}`;
}
