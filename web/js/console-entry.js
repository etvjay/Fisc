(function () {
  'use strict';

  function isLocal() {
    return location.hash === '#/start' || /^#\/demo(?:\/|$)/.test(location.hash);
  }

  var local = isLocal();
  var root = document.documentElement;
  root.dataset.consoleMode = local ? 'local' : 'live';

  window.addEventListener('hashchange', function (event) {
    if (isLocal() === local) return;
    event.stopImmediatePropagation();
    root.dataset.consoleMode = 'loading';
    location.reload();
  }, true);

  document.querySelector('.skip').addEventListener('click', function (event) {
    var target = document.getElementById(local ? 'demo-title' : 'screen');
    event.preventDefault();
    target?.focus();
  });

  if (local) {
    var demo = document.createElement('script');
    demo.type = 'module';
    demo.setAttribute('blocking', 'render');
    demo.src = 'js/charter-demo.js';
    document.head.append(demo);
    return;
  }

  var styles = document.createElement('link');
  styles.rel = 'stylesheet';
  styles.href = 'dist/wallet.css';
  document.head.append(styles);
  [
    'js/keccak.js', 'js/abi.js', 'js/config.js', 'js/chain.js', 'js/api.js', 'js/ui.js',
    'js/screens/overview.js', 'js/screens/people.js', 'js/screens/treasury.js', 'js/screens/obligations.js',
    'js/screens/schedules.js', 'js/screens/approvals.js', 'js/screens/activity.js', 'js/app.js', 'dist/wallet.js'
  ].forEach(function (src) {
    var script = document.createElement('script');
    script.async = false;
    script.src = src;
    document.head.append(script);
  });
})();
