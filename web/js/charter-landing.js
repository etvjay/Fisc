(function () {
  'use strict';

  var returning = performance.getEntriesByType('navigation')[0]?.type === 'back_forward';
  if (!returning) {
    document.documentElement.setAttribute('data-charter-arrival', '');
    window.addEventListener('pagehide', function () {
      document.documentElement.removeAttribute('data-charter-arrival');
    }, { once: true });
    if ('IntersectionObserver' in window && matchMedia('(min-width: 901px) and (prefers-reduced-motion: no-preference)').matches) {
      var observer = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          entry.target.setAttribute('data-revealed', '');
          observer.unobserve(entry.target);
        });
      }, { threshold: .18 });
      document.addEventListener('DOMContentLoaded', function () {
        document.querySelectorAll('[data-reveal]').forEach(function (element) { observer.observe(element); });
      }, { once: true });
    }
  }

  function openEvidence() {
    var evidence = document.getElementById('technical-record');
    var target = document.getElementById(location.hash.slice(1));
    if (!evidence.open && evidence.contains(target) && target !== evidence) {
      evidence.open = true;
      target.scrollIntoView();
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    window.addEventListener('hashchange', openEvidence);
    openEvidence();
  }, { once: true });
})();
