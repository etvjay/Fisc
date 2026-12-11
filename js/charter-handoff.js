(function () {
  'use strict';

  function landing(url) {
    return url && (url.pathname.endsWith('/') || url.pathname.endsWith('/index.html'));
  }

  function entry(url) {
    return url && url.pathname.endsWith('/console.html') &&
      (url.hash === '#/start' || /^#\/demo(?:\/|$)/.test(url.hash));
  }

  function handoff(event, activation) {
    if (!event.viewTransition) return;
    var from = activation?.from?.url && new URL(activation.from.url);
    var to = activation?.entry?.url && new URL(activation.entry.url);
    if (matchMedia('(prefers-reduced-motion: reduce)').matches ||
        !((landing(from) && entry(to)) || (entry(from) && landing(to)))) {
      event.viewTransition.skipTransition();
      return;
    }
    var candidates = Array.from(document.querySelectorAll('[data-charter-handoff]'));
    var visible = candidates.find(function (element) {
      var bounds = element.getBoundingClientRect();
      return bounds.height > 0 && bounds.top >= 0 && bounds.bottom <= innerHeight;
    });
    if (!visible) return;
    visible.style.viewTransitionName = 'charter-handoff';
    event.viewTransition.finished.finally(function () {
      visible.style.removeProperty('view-transition-name');
    });
  }

  window.addEventListener('pageswap', function (event) { handoff(event, event.activation); });
  window.addEventListener('pagereveal', function (event) { handoff(event, window.navigation?.activation); });
})();
