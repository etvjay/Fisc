/* Optional adapter for the Company API in services/.
 *
 * The console works with no API at all: every number it shows can be read from the chain, and when
 * no API answers it reads the chain and says so. When `?api=<base>` is given, this adapter asks the
 * API for the one thing the chain cannot serve cheaply — an already-indexed activity timeline — and
 * accepts it only if it agrees with the chain on the fields the chain can prove. Anything else is
 * discarded with the reason recorded, because a silent substitution of unverified data would be
 * worse than the extra RPC calls.
 */
(function () {
  'use strict';

  function endpoint(base, path) {
    return base.replace(/\/$/, '') + path;
  }

  function timeout(ms) {
    return new Promise(function (_, reject) {
      setTimeout(function () { reject(new Error('timeout after ' + ms + 'ms')); }, ms);
    });
  }

  /* Returns { ok, source, company, activity, reason } and never throws. */
  function probe(base, companyId, state) {
    if (!base) return Promise.resolve({ ok: false, source: 'chain', reason: 'no API base configured' });
    var url = endpoint(base, '/companies/' + companyId);
    var get = fetch(url, { headers: { accept: 'application/json' } }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });

    return Promise.race([get, timeout(4000)]).then(function (body) {
      if (!body || String(body.companyId) !== String(companyId)) {
        return { ok: false, source: 'chain', reason: 'API answered for a different company or without a companyId' };
      }
      if (body.controlVersion !== undefined && String(body.controlVersion) !== String(state.company.controlVersion)) {
        return { ok: false, source: 'chain', reason: 'API says controlVersion ' + body.controlVersion +
          ', chain says ' + state.company.controlVersion };
      }
      if (body.treasury && String(body.treasury).toLowerCase() !== String(state.company.treasury).toLowerCase()) {
        return { ok: false, source: 'chain', reason: 'API says treasury ' + body.treasury + ', chain says ' + state.company.treasury };
      }
      return { ok: true, source: 'api', company: body, url: url };
    }).catch(function (e) {
      return { ok: false, source: 'chain', reason: 'API unreachable (' + e.message + ')' };
    });
  }

  window.FiscApi = { probe: probe };
})();
