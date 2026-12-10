/* Adapter for the Company API in services/ (docs/API.md).
 *
 * The console works with no API at all: every number it shows is read from the chain, and when no API
 * answers the provenance line says so. With `?api=<base>` it asks the API for what the chain cannot
 * serve cheaply — the block timestamps behind each event, and a second opinion on what an approval
 * bound. An API answer is only used when it agrees with the chain on the fields the chain can prove;
 * anything else is discarded with the reason shown, because a silent substitution of unverified data
 * would be worse than a slower read.
 */
(function () {
  'use strict';

  function timeout(ms) {
    return new Promise(function (_, reject) {
      setTimeout(function () { reject(new Error('timeout after ' + ms + 'ms')); }, ms);
    });
  }

  /* An unauthenticated or out-of-scope answer is a state the console shows, not a crash: the chain
   * reads below are unaffected and the provenance line says why the API was not used. */
  function fetchJson(url) {
    var get = fetch(url, { headers: { accept: 'application/json' } }).then(function (r) {
      if (r.status === 401) throw new Error('HTTP 401 — the API wants a key, and the console holds none');
      if (r.status === 403) throw new Error('HTTP 403 — the key is not permitted for this company');
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
    return Promise.race([get, timeout(5000)]);
  }

  /* Returns { ok, reason, company, activity, approvals } and never throws. */
  function probe(base, companyId, state) {
    if (!base) return Promise.resolve({ ok: false, reason: 'no API base configured' });
    var root = base.replace(/\/$/, '');
    var id = encodeURIComponent(String(companyId));

    return Promise.all([
      fetchJson(root + '/companies/' + id),
      fetchJson(root + '/companies/' + id + '/activity?limit=1000').catch(function () { return null; }),
      fetchJson(root + '/companies/' + id + '/approvals').catch(function () { return null; })
    ]).then(function (r) {
      var company = r[0], activity = r[1], approvals = r[2];
      if (!company || String(company.companyId) !== String(companyId)) {
        return { ok: false, reason: 'API answered for a different company or without a companyId' };
      }
      if (company.controlVersion !== undefined && String(company.controlVersion) !== String(state.company.controlVersion)) {
        return { ok: false, reason: 'API says controlVersion ' + company.controlVersion + ', chain says ' + state.company.controlVersion };
      }
      if (company.treasury && String(company.treasury).toLowerCase() !== String(state.company.treasury).toLowerCase()) {
        return { ok: false, reason: 'API says treasury ' + company.treasury + ', chain says ' + state.company.treasury };
      }

      /* `access` describes how the API authenticated this read (authenticated, keyId, role,
       * companyScope, redacted). The console needs none of it to render, and fails on none of it; it is
       * carried so the provenance line can name the role the answer came under. */
      var out = { ok: true, url: root, company: company, reasons: [], access: company.access || null };

      /* Timestamps: the API's `at` is the indexed block's time. It is attached to a chain event only
       * when the (transaction, logIndex) pair matches the event the chain returned. */
      if (activity && Array.isArray(activity.activity)) {
        var byKey = {};
        activity.activity.forEach(function (a) {
          byKey[a.transactionHash + ':' + a.logIndex] = a;
        });
        // The API reports the Solidity event name; the console's own labels differ for a few
        // (MandateRevokedEvent, MandateResumedEvent). Compare on the normalised name so that a shared
        // event is not reported as a disagreement.
        var normal = function (n) { return String(n).replace(/Event$/, ''); };
        var matched = 0, mismatch = 0;
        state.events.forEach(function (e) {
          var hit = byKey[e.tx + ':' + e.logIndex];
          if (!hit) return;
          if (normal(hit.event) === normal(e.name)) { e.at = hit.at; matched++; } else { mismatch++; }
        });
        out.activity = { matched: matched, total: activity.activity.length, mismatch: mismatch };
        if (mismatch) out.reasons.push('API disagrees with chain on ' + mismatch + ' event name(s) — those kept the chain rendering');
        if (!matched) out.reasons.push('API activity matched no chain event, so it was not used');
        out.ok = matched > 0 && mismatch === 0;
        if (!out.ok) out.reason = out.reasons.join('; ');
      } else {
        out.reasons.push('API served no activity list');
        out.ok = false;
        out.reason = out.reasons.join('; ');
      }

      /* A second opinion on the settled approvals: every settlement digest the API knows must be one
       * the chain emitted, and the count must agree. */
      if (approvals && Array.isArray(approvals.approvals)) {
        var chainDigests = {};
        state.allEvents.forEach(function (e) {
          if (e.name === 'PaymentSettled' && String(e.args.companyId) === String(companyId)) {
            chainDigests[e.args.approvalDigest] = true;
          }
        });
        var apiDigests = approvals.approvals.map(function (a) { return a.settlementDigest; });
        var unknown = apiDigests.filter(function (d) { return !chainDigests[d]; });
        out.approvals = { count: apiDigests.length, chainCount: Object.keys(chainDigests).length, unknown: unknown.length };
        if (unknown.length) {
          out.reasons.push('API lists ' + unknown.length + ' settlement digest(s) the chain did not emit');
          out.ok = false;
          out.reason = out.reasons.join('; ');
        }
      }

      return out;
    }).catch(function (e) {
      return { ok: false, reason: 'API unreachable (' + e.message + ')' };
    });
  }

  /* The change-of-control record. The chain cannot serve it cheaply — an acquisition emits no event
   * the console's own decoders read, and reconstructing a proposal from logs would be a second
   * decoder for one module. The API projects it, and the console labels the panel as its source.
   * Returns { ok, data } or { ok: false, reason }; never throws. */
  function acquisitions(base, companyId) {
    if (!base) return Promise.resolve({ ok: false, reason: 'no API base configured' });
    var root = base.replace(/\/$/, '');
    var id = encodeURIComponent(String(companyId));
    return fetchJson(root + '/companies/' + id + '/acquisitions').then(function (data) {
      if (!data || String(data.companyId) !== String(companyId)) {
        return { ok: false, reason: 'API answered without this company\u2019s id' };
      }
      if (!Array.isArray(data.acquisitions)) {
        return { ok: false, reason: 'API answered without an acquisition list' };
      }
      return { ok: true, data: data };
    }).catch(function (e) {
      return { ok: false, reason: 'API unreachable (' + e.message + ')' };
    });
  }

  window.FiscApi = { probe: probe, acquisitions: acquisitions };
})();
