// 첫 화면을 그리기 전에 이 기기에 저장한 테마(밝게·어둡게)를 적용한다. 저장 공간을 못 쓰면 시스템 설정을 따른다.
// 모듈이 아닌 일반 스크립트라 <head>에서 바로 실행된다(CSP: script-src 'self').
(function () {
  // Android 셸이 명시한 마커만 쓴다. 같은 주소를 연 일반 브라우저에는 적용하지 않는다.
  if (/(?:^|\s)MaemaeMoaAndroid\/1(?=\s|$)/.test(navigator.userAgent || '')) {
    document.documentElement.setAttribute('data-android-shell', '1');
  }
  var saved = null;
  try {
    saved = window.localStorage.getItem('moa-theme');
  } catch (e) {
    saved = null;
  }
  if (saved === 'light' || saved === 'dark') {
    document.documentElement.setAttribute('data-theme', saved);
    var color = saved === 'dark' ? '#0e1013' : '#f2f3f5';
    var metas = document.querySelectorAll('meta[name="theme-color"]');
    for (var i = 0; i < metas.length; i += 1) metas[i].setAttribute('content', color);
  }
})();
