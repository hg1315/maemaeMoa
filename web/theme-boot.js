// 첫 화면을 그리기 전에 이 기기에 저장한 테마(밝게·어둡게)를 적용한다. 저장 공간을 못 쓰면 시스템 설정을 따른다.
// 모듈이 아닌 일반 스크립트라 <head>에서 바로 실행된다(CSP: script-src 'self').
(function () {
  var saved = null;
  try {
    saved = window.localStorage.getItem('moa-theme');
  } catch (e) {
    saved = null;
  }
  if (saved === 'light' || saved === 'dark') {
    document.documentElement.setAttribute('data-theme', saved);
    var color = saved === 'dark' ? '#171a1f' : '#ffffff';
    var metas = document.querySelectorAll('meta[name="theme-color"]');
    for (var i = 0; i < metas.length; i += 1) metas[i].setAttribute('content', color);
  }
})();
