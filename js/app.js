/* The shell: picks the company, loads state once, routes between the seven screens.
 *
 * `?company=1` is the revoked exhibit and the default is the live company. Both are required to keep
 * working: the exhibit is the evidence that revocation is real, and it is only evidence while the
 * same console still renders it.
 */
(function () {
  'use strict';

  var C = window.FISC;
  var chain = window.FiscChain;
  var U = window.FiscUI;

  var params = new URLSearchParams(location.search);
  var requested = params.get('company');
  var companyId = requested ? Number(requested) : C.defaultCompany;
  var apiBase = params.get('api') || C.apiBase;

  var state = null;
  var attemptsPromise = null;

  /* One line at the foot of each screen, so a first-time reader has a path through the console
   * rather than a wall of seven equal tabs. It names the screen that answers the next question. */
  var NEXT_STEPS = {
    overview: '<p class="next-step">Next: <a href="#/approvals">Approvals</a> — the recorded attempts, ' +
      'including the ones the contract refused and why.</p>',
    people: '<p class="next-step">Next: <a href="#/treasury">Treasury</a> — the balance those keys can ' +
      'reach, and the caps that bound them.</p>',
    treasury: '<p class="next-step">Next: <a href="#/obligations">Obligations</a> — what the treasury owes, ' +
      'and which of it is blocked.</p>',
    obligations: '<p class="next-step">Next: <a href="#/schedules">Schedules</a> — the standing instructions that ' +
      'materialise obligations on a calendar, or <a href="#/approvals">Approvals</a> — an approval binds one of ' +
      'these obligations to one exact payment.</p>',
    schedules: '<p class="next-step">Next: <a href="#/obligations">Obligations</a> — the debt each run created, and ' +
      'which of those have settled.</p>',
    approvals: '<p class="next-step">Next: <a href="#/activity">Activity &amp; evidence</a> — every event ' +
      'this company emitted, with the transaction that carried it.</p>',
    activity: '<p class="next-step">Next: <a href="#/overview">Company overview</a> — back to the claim, ' +
      'or <a href="index.html">the overview page</a> that summarises it.</p>'
  };

  function banner(kind, html) {
    document.getElementById('banners').innerHTML += '<div class="banner ' + kind + '">' + html + '</div>';
  }

  function currentScreen() {
    var m = /^#\/([a-z]+)$/.exec(location.hash);
    return m ? m[1] : 'overview';
  }

  function markNav(name) {
    document.querySelectorAll('#nav a').forEach(function (a) {
      var on = a.dataset.screen === name;
      a.classList.toggle('active', on);
      if (on) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
  }

  function render() {
    if (!state) return;
    var name = currentScreen();
    var screen = window.FiscScreens[name];
    markNav(name);
    if (!screen) { location.hash = '#/overview'; return; }
    var el = document.getElementById('screen');
    el.setAttribute('aria-busy', 'false');
    el.innerHTML = screen.render(state, { attempts: attemptsPromise }) + NEXT_STEPS[name];
    screen.mount && screen.mount(el, state);
    // The wallet bundle is additive: it listens for this and fills its own slot once the screen exists.
    // A page served without the bundle simply never dispatches a listener.
    document.dispatchEvent(new CustomEvent('fisc:rendered', {
      detail: { screen: name, companyId: state.company.companyId }
    }));
  }

  function wireCopy(root) {
    root.addEventListener('click', function (e) {
      var el = e.target.closest('[data-copy]');
      if (!el) return;
      navigator.clipboard && navigator.clipboard.writeText(el.dataset.copy);
    });
  }

  /* The acquisition panel has three distinct "nothing to show" states and they must not collapse:
   * no API configured, a deployment with no manager bound, and a deployment whose manager has
   * recorded nothing. The first two mean the panel cannot speak; the third is a fact about the
   * company. `no-manager` is decided from the config, so it is true even before the API answers. */
  function loadAcquisition() {
    if (!C.contracts || !C.contracts.AcquisitionManager) return Promise.resolve({ status: 'no-manager' });
    if (!apiBase) return Promise.resolve({ status: 'no-api' });
    return window.FiscApi.acquisitions(apiBase, companyId).then(function (r) {
      return r.ok ? { status: 'ok', data: r.data } : { status: 'error', reason: r.reason };
    });
  }

  function loadAttempts() {
    if (attemptsPromise) return attemptsPromise;
    // Two sources, both onchain. Every settlement names the transaction that carried its approval, so
    // those are discovered rather than listed. A refusal emits nothing, so it can only be found by
    // hash — the configured candidates are exactly those, and each is re-read before anything is said.
    var discovered = state.events.filter(function (e) { return e.name === 'PaymentSettled'; })
      .map(function (e) { return e.tx; });
    var hashes = C.candidateAttempts.concat(discovered).filter(function (h, i, all) {
      return all.indexOf(h) === i;
    });
    attemptsPromise = Promise.all(hashes.map(function (h) {
      return chain.readAttempt(h).catch(function () { return { hash: h, found: false }; });
    })).then(function (list) {
      return list.filter(function (a) {
        // An attempt belongs to this company when its approval names it, or when it names nothing
        // and the console cannot attribute it — in which case it is dropped rather than guessed at.
        return a.approval && String(a.approval.companyId) === String(state.company.companyId);
      }).sort(function (a, b) { return (a.block || 0) - (b.block || 0); });
    });
    return attemptsPromise;
  }

  function boot() {
    document.querySelectorAll('#nav a').forEach(function (a) {
      a.addEventListener('click', function (e) {
        e.preventDefault();
        location.hash = '#/' + a.dataset.screen;
        render();
      });
    });
    window.addEventListener('hashchange', render);

    // A deployment without a recorded exhibit (v4) has no exhibit link and no banner.
    if (C.exhibitCompany !== undefined && companyId === C.exhibitCompany) {
      document.getElementById('exhibitlink').textContent = 'live company →';
      document.getElementById('exhibitlink').href = '?company=' + C.defaultCompany + '#/overview';
      banner('warn', '<b>Revoked exhibit — company ' + companyId + '.</b> Its mandate was revoked and the company was ' +
        'halted onchain. The treasury is permanently immovable: this is not a paused state and no call re-arms it. ' +
        'Every screen below still reads live, which is the point — the record of what it did survives the revocation.');
    } else if (requested && companyId !== C.defaultCompany) {
      banner('warn', 'Reading company ' + companyId + ' because the URL asked for it. The default is company ' +
        C.defaultCompany + '.');
    }

    if (!Number.isInteger(companyId) || companyId < 1) {
      document.getElementById('chaindot').className = 'dot err';
      document.getElementById('chainstate').textContent = 'bad company parameter';
      var exhibitHint = C.exhibitCompany === undefined
        ? ''
        : ' or <a href="?company=' + C.exhibitCompany + '#/overview">?company=' + C.exhibitCompany + '</a>';
      document.getElementById('screen').innerHTML = '<div class="note bad"><b>“' +
        U.escapeHtml(String(requested)) + '” is not a company id.</b> The console needs a positive integer, ' +
        'e.g. <a href="?company=' + C.defaultCompany + '#/overview">?company=' + C.defaultCompany + '</a>' +
        exhibitHint + '.</div>';
      document.getElementById('screen').setAttribute('aria-busy', 'false');
      return;
    }

    chain.loadState(companyId).then(function (s) {
      state = s;
      s.acquisition = { status: 'loading' };
      loadAcquisition().then(function (acquisition) {
        s.acquisition = acquisition;
        render();
      });
      document.getElementById('chaindot').className = 'dot live';
      document.getElementById('chainstate').textContent = 'chain read at block ' + s.block;
      document.getElementById('headline').textContent = 'Aevum testnet · 44005 · ' + (s.elapsedMs / 1000).toFixed(1) + 's';
      if (s.eventFailures && s.eventFailures.length) {
        banner('warn', '<b>' + s.eventFailures.length + ' log range' + (s.eventFailures.length === 1 ? '' : 's') +
          ' could not be read.</b> The timeline and settlement figures cover the ranges that answered; the ' +
          'missing range is a gap in this page, not an empty period on chain. First failure: ' +
          U.escapeHtml(s.eventFailures[0].reason) + ' over blocks ' + s.eventFailures[0].from + '–' +
          s.eventFailures[0].to + '.');
      }
      if (s.company.halted) {
        banner('bad', '<b>Company ' + s.company.companyId + ' is halted.</b> <span class="mono">MandateRegistry.isHalted(' +
          s.company.companyId + ')</span> returned true at block ' + s.block + ': no mandate can be issued or revised, ' +
          'and the treasury holds ' + U.amount(s.company.balance, s) + ' no path can move.');
      }
      window.FiscApi.probe(apiBase, companyId, s).then(function (probe) {
        s.api = probe;
        loadAttempts().then(function () { render(); });
        render();
        wireCopy(document.body);
      });
    }).catch(function (e) {
      document.getElementById('chaindot').className = 'dot err';
      document.getElementById('chainstate').textContent = 'chain read failed';
      document.getElementById('screen').setAttribute('aria-busy', 'false');
      if (e.code === 'no-addresses') {
        document.getElementById('screen').innerHTML = '<div class="note bad"><b>“' + U.escapeHtml(C.label || C.deployment) +
          '” is not deployed yet, so this console has no address to read.</b> ' + U.escapeHtml(e.message) +
          '<br><br>The screens would rather be empty than show a figure from a guessed address. The other deployments ' +
          'still answer: <a href="?deployment=v3#/overview">v3</a> · <a href="?deployment=v2#/overview">v2</a> · ' +
          '<a href="?deployment=v1#/overview">v1</a>.</div>';
        return;
      }
      var exhibitLink = C.exhibitCompany === undefined
        ? ''
        : ' or <a href="?company=' + C.exhibitCompany + '#/overview">the revoked exhibit</a>';
      document.getElementById('screen').innerHTML = e.expected
        ? '<div class="note bad"><b>Company ' + U.escapeHtml(String(companyId)) + ' does not exist.</b> ' +
          U.escapeHtml(e.message) + '. Try <a href="?company=' + C.defaultCompany + '#/overview">company ' +
          C.defaultCompany + '</a>' + exhibitLink + '.</div>'
        : '<div class="note bad"><b>Could not read chain state.</b> ' + U.escapeHtml(e.message) +
          '<br>The console shows nothing rather than a stale or invented value.</div>';
    });
  }

  window.FiscApp = {
    get state() { return state; },
    get companyId() { return companyId; },
    loadAttempts: loadAttempts
  };

  boot();
})();
