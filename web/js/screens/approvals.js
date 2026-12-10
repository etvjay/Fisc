/* Screen 05 — Approvals.
 *
 * An approval in this build is an EIP-712 payload signed by the controller and carried in the calldata
 * of the transaction that submits it. There is no approval registry to page through, so the console
 * decodes the tuple back out of each recorded attempt and shows the policy outcome beside it —
 * including the refusals, with the exact revert the contract produced.
 */
(function () {
  'use strict';

  var U = window.FiscUI;
  var chain = window.FiscChain;

  /* The loading state occupies the geometry of the cards it will become: a slow RPC must not make
   * the page jump when the attempts land. The sentence stays on screen (and in innerText) so the
   * check, and a reader, can tell "still reading" from "read nothing". */
  var SKELETON = '<div class="card tight">' +
    '<p class="sk-line h1" aria-hidden="true"></p>' +
    '<p class="sk-line lede" aria-hidden="true"></p>' +
    '<p class="sk-line w70" aria-hidden="true"></p>' +
    '<p class="skeleton" style="margin-top:16px">Reading recorded attempts…</p></div>';

  function tupleRows(a, state, attempt) {
    var sym = state.company.asset.symbol;
    var rows = [
      ['recipient', U.addrLink(a.recipient) + ' <span style="color:var(--dim)">— who is paid</span>'],
      ['asset', U.addrLink(a.asset) + ' <span style="color:var(--dim)">— ' + U.escapeHtml(sym) + ', 6 decimals</span>'],
      ['amount', '<span class="mono">' + U.units(a.amount) + ' ' + U.escapeHtml(sym) + '</span> <span style="color:var(--dim)">— exactly, not a range</span>'],
      ['obligation', '<span class="mono">#' + a.obligationId + '</span> <span style="color:var(--dim)">— the debt this discharges</span>'],
      ['request id', '<span class="mono">' + a.requestId + '</span>'],
      ['mandate version', '<span class="mono">#' + a.mandateId + ' v' + a.mandateVersion + '</span>'],
      ['control version', '<span class="mono">' + a.controlVersion + '</span> <span style="color:var(--dim)">— the epoch it was signed under</span>'],
      ['category', attempt.approval.layout === 'v2'
        ? (a.category && a.category !== '0x' + '0'.repeat(64)
          ? '<span class="mono">' + a.category + '</span> <span style="color:var(--dim)">— which cap bucket this draws on</span>'
          : '<span style="color:var(--dim)">none set — the category cap does not apply</span>')
        : '<span style="color:var(--dim)">not in this version’s tuple; categories arrive with v2</span>'],
      ['nonce', '<span class="mono">' + a.nonce + '</span> <span style="color:var(--dim)">— single use per signer</span>'],
      ['expiry', '<span class="mono">' + U.time(a.deadline) + '</span> <span style="color:var(--dim)">— unix ' + a.deadline + '</span>'],
      ['treasury', U.addrLink(a.treasury)],
      ['company', '<span class="mono">' + a.companyId + '</span>']
    ];
    return '<div class="tuple">' + rows.map(function (r) {
      return '<div class="tk">' + r[0] + '</div><div class="tv">' + r[1] + '</div>';
    }).join('') + '</div>';
  }

  function outcome(attempt, state) {
    if (!attempt.found) {
      return '<div class="note bad" style="margin-top:12px;margin-bottom:0"><b>Not on chain.</b> The console was ' +
        'pointed at this hash but the node has no such transaction, so nothing is claimed about it.</div>';
    }
    // A `recordDenial` transaction succeeded at recording a refusal. Receipt status alone would call
    // that a settlement, so the call selector is part of the verdict.
    var recorded = attempt.call === 'recordDenial';
    var settled = attempt.status === '0x1' && !recorded;
    if (recorded) {
      // The refusal is a fact the module stored itself, so it is read from the module's own
      // PaymentDenied row for this transaction rather than by replaying a call that succeeded.
      var denial = (state.events || []).filter(function (e) {
        return e.name === 'PaymentDenied' && e.tx === attempt.hash;
      })[0];
      var why = denial
        ? 'The module\u2019s own <span class="mono">PaymentDenied</span> event for this transaction names ' +
          '<span class="mono">' + U.escapeHtml(denial.args.reason) + ' \u2014 ' +
          U.escapeHtml(window.FiscChain.nameOfSelector(denial.args.reason).name) + '</span> as the gate that fired.'
        : 'The refusal itself is recorded; its reason is on the matching PaymentDenied row lower on this page.';
      return '<div class="note warn" style="margin-top:12px;margin-bottom:0"><b>Refused, and recorded onchain</b> in ' +
        'block ' + attempt.block + ' through <span class="mono">recordDenial</span>. That transaction has status 1 ' +
        'because the refusal itself was stored as evidence, not because any money moved. ' + why +
        '<div style="margin-top:8px;color:var(--muted)">The hash is <span class="mono">' + attempt.hash + '</span>.</div></div>';
    }
    var cls = settledClass(attempt, state);
    var classLine = cls
      ? '<div class="check" style="margin-top:8px">Authority class recorded by the settlement: <span class="mono">' +
        U.escapeHtml(cls) + '</span></div>'
      : '';
    if (settled) {
      return '<div class="note ok" style="margin-top:12px;margin-bottom:0"><b>Allowed and settled</b> in block ' +
        attempt.block + ', through <span class="mono">executePayment</span>. The settlement events for this ' +
        'transaction are on the Activity screen.' + classLine + '</div>';
    }
    var reason = attempt.reason;
    var detail;
    if (reason && reason.name === 'MandateRefused' && reason.args && reason.args.length) {
      // MandateRefused(bytes4) is a wrapper: it names the envelope, not the gate. Say so, and resolve
      // the inner gate with previewConsume rather than presenting the wrapper as the reason.
      var inner = window.FiscChain.nameOfSelector(String(reason.args[0]).slice(0, 10));
      detail = '<b>Refused (status 0)</b> — the module reported <span class="mono">MandateRefused(' +
        String(reason.args[0]) + ')</span>, which is the wrapper. The gate that fired is ' +
        '<span class="mono">' + U.escapeHtml(inner.name) + '</span>' +
        (inner.name === 'unknown' ? ' (a selector this console does not know)' : '') +
        ', read from <span class="mono">MandateRegistry.previewConsume</span> with the same mandate, amount ' +
        'and payee. That replay is a current read: if the mandate has since been revoked or its caps changed, ' +
        'it reports today\'s gate rather than the one that fired when this transaction was submitted.';
      return '<div class="note bad" style="margin-top:12px;margin-bottom:0">' + detail +
        '<div style="margin-top:8px;color:var(--muted)">The hash is <span class="mono">' + attempt.hash + '</span>.</div></div>';
    }
    if (!reason) {
      detail = '<b>Refused (status 0).</b> The node would not reproduce the revert on replay, so the reason is ' +
        'unverified rather than asserted.';
    } else if (reason.name === 'unknown') {
      detail = '<b>Refused (status 0)</b> with an error this console does not know: <span class="mono">' +
        U.escapeHtml(reason.raw) + '</span>';
    } else {
      var sym = U.escapeHtml(state.company.asset.symbol);
      var named = {
        PerTxCapExceeded: function (x) { return U.units(x[0]) + ' ' + sym + ' exceeds the ' + U.units(x[1]) + ' ' + sym + ' per-transaction cap'; },
        DailyCapExceeded: function (x) { return 'projected daily spend ' + U.units(x[0]) + ' ' + sym + ' exceeds the ' + U.units(x[1]) + ' ' + sym + ' daily cap'; },
        MonthlyCapExceeded: function (x) { return 'projected monthly spend ' + U.units(x[0]) + ' ' + sym + ' exceeds the ' + U.units(x[1]) + ' ' + sym + ' monthly cap'; },
        MandateRevoked: function (x) { return 'mandate ' + x[0] + ' is revoked; spending for this company is permanently halted'; },
        MandateSuspended: function (x) { return 'mandate ' + x[0] + ' is suspended'; },
        MandateExpired: function (x) { return 'mandate ' + x[0] + ' expired before this attempt'; },
        CompanyHalted: function (x) { return 'company ' + x[0] + ' is halted'; },
        StaleControlVersion: function (x) { return 'signed under control epoch ' + x[0] + ', chain is at ' + x[1]; },
        NonceAlreadyUsed: function (x) { return 'nonce ' + x[1] + ' was already used by ' + x[0]; },
        NotAppointedExecutionKey: function (x) { return 'caller ' + x[1] + ' is not an appointed execution key for company ' + x[0]; },
        ApprovalExpired: function (x) { return 'approval deadline ' + x[0] + ' passed at ' + x[1]; }
      };
      var said = named[reason.name] ? named[reason.name](reason.args) : JSON.stringify(reason.args, function (k, v) {
        return typeof v === 'bigint' ? v.toString() : v;
      });
      // The arguments stay in base units because that is what the contract emitted; the decimals are
      // written out on the line below, so a reader never has to divide by a million in their head.
      detail = '<b>Refused (status 0)</b> — <span class="mono">' + reason.name + '(' +
        reason.args.map(function (x) { return typeof x === 'bigint' ? x.toString() : x; }).join(', ') +
        ')</span> <span style="color:var(--muted)">(base units, as the contract emitted them)</span><br>' + said + '.';
    }
    return '<div class="note warn" style="margin-top:12px;margin-bottom:0">' + detail +
      '<div style="margin-top:8px;color:var(--muted)">The reason above is what the contract returns when the same ' +
      'call is replayed against the state at block ' + (attempt.block - 1) + ', which is what the original ' +
      'transaction executed against. The hash is <span class="mono">' + attempt.hash + '</span>.</div></div>';
  }

  /* v2 records which authority class the payment fell into; v1 predates the field. */
  function settledClass(attempt, state) {
    var hit = (state.events || []).filter(function (e) {
      return e.name === 'PaymentSettled' && e.tx === attempt.hash;
    })[0];
    if (!hit || hit.args.authorityClass === undefined || hit.args.authorityClass === null) return null;
    return ['', 'autonomous', 'conditional', 'human'][hit.args.authorityClass] || ('class ' + hit.args.authorityClass);
  }

  /* The recipient allowlist is a v3 gate that runs before the caps. It is shown for the exact payee in
   * the tuple, and stated as absent where the deployment has no such view. */
  function allowlistRow(recipient, allow) {
    if (!allow) {
      return U.row('recipient allowlist', '<span style="color:var(--dim)">this deployment has no recipient ' +
        'allowlist; the caps govern</span>');
    }
    if (!allow.hasList) {
      return U.row('recipient allowlist', '<span style="color:var(--dim)">none set on this mandate — the caps ' +
        'govern</span>');
    }
    return U.row('recipient allowlist', allow.allowed
      ? U.pill('on the allowlist', 'ok') + ' <span style="color:var(--dim)">— the payee passes the gate that runs ' +
        'before the caps</span>'
      : U.pill('not on the allowlist', 'bad') + ' <span style="color:var(--dim)">— a payment to this payee ' +
        'reverts <span class="mono">RecipientNotAllowed</span> before any cap is read</span>');
  }

  function attemptCard(a, state) {
    var header = a.found
      ? (a.status === '0x1' && a.call === 'recordDenial'
        ? U.pill('refused · recorded', 'warn')
        : a.status === '0x1'
          ? U.pill('settled', 'ok')
          : U.pill('refused · reverted', 'warn'))
      : U.pill('not found', 'neutral');
    return '<div class="card" style="margin-bottom:14px">' +
      '<div style="display:flex;justify-content:space-between;gap:16px;align-items:baseline;flex-wrap:wrap;margin-bottom:12px">' +
      '<div><span style="font-weight:640">Approval to obligation #' + (a.approval ? a.approval.obligationId : '?') +
      '</span> <span style="color:var(--dim);font-size:12px">· submitted by ' + U.shortAddress(a.from) + '</span></div>' +
      '<div style="display:flex;gap:8px;align-items:center">' + header + U.txLink(a.hash) + '</div></div>' +
      (a.approval ? tupleRows(a.approval, state, a) : '') +
      (a.approval ? '<div class="check" style="margin-top:10px">' + allowlistRow(a.approval.recipient, a.allowlist) + '</div>' : '') +
      outcome(a, state) +
      (a.digest ? '<div class="check" style="margin-top:10px">digest recomputed by the module: <span class="mono">' +
        a.digest + '</span></div>' : '') +
      '</div>';
  }

  function render(state, ctx) {
    var co = state.company;
    var html = '';
    html += '<h1>Approvals <span class="co">· ' + U.escapeHtml(co.name || '') + '</span></h1>';
    html += '<p class="lede">An approval binds one exact action: this recipient, this asset, this amount, this ' +
      'obligation, under this mandate version and this control epoch, for one nonce, until one deadline. Change any ' +
      'field and the recovered signer changes with it.</p>';
    html += U.provenance(state);

    html += '<div class="note">A payment in this build cannot exist as a pending record: the approval is an ' +
      'EIP-712 payload the controller signs offchain, and the only onchain trace is the transaction that carried ' +
      'it. This screen therefore reads the recorded attempts back from chain and decodes the tuple from calldata ' +
      'rather than listing an approval queue that does not exist. <b>Approvals that were never submitted are not ' +
      'knowable from the chain and are not shown.</b></div>';

    html += '<div id="attempts">' + SKELETON + '</div>';

    html += '<div id="notattempted"></div>';

    // The allowlist gate exists only where the deployment models it; the list below says so only then.
    var allowlistSupported = (state.obligations || []).some(function (o) {
      return o.allowlist && o.allowlist !== null;
    });

    html += '<div class="section-title">How this tuple is checked</div>';
    html += '<div class="card tight"><div class="check">' +
      '<div style="margin-bottom:8px"><span class="ok">1</span> &nbsp;<span class="mono">companyId</span> and ' +
      '<span class="mono">treasury</span> must equal the module’s own, or <span class="mono">CompanyMismatch</span> / ' +
      '<span class="mono">TreasuryMismatch</span>.</div>' +
      '<div style="margin-bottom:8px"><span class="ok">2</span> &nbsp;The caller must be an appointed execution key ' +
      'for <i>this</i> company — <span class="mono">agentOfKey(companyId, msg.sender)</span> non-zero.</div>' +
      '<div style="margin-bottom:8px"><span class="ok">3</span> &nbsp;The deadline must not have passed, and ' +
      '<span class="mono">controlVersion</span> must equal the current epoch, so a signature age cannot be masked.</div>' +
      '<div style="margin-bottom:8px"><span class="ok">4</span> &nbsp;The signature must recover to the controller, and ' +
      'the <span class="mono">(signer, nonce)</span> pair must be unused.</div>' +
      (allowlistSupported
        ? '<div style="margin-bottom:8px"><span class="ok">5</span> &nbsp;If the mandate has a recipient ' +
          'allowlist, the payee must be on it — <span class="mono">RecipientNotAllowed</span> — before any cap ' +
          'is read. The allowlist is mirrored in <span class="mono">previewConsume</span>, so a denial records ' +
          'the right gate.</div>'
        : '') +
      '<div><span class="ok">' + (allowlistSupported ? '6' : '5') + '</span> &nbsp;Only then are the caps consumed ' +
      'and the obligation matched field by field — recipient, asset, amount and request id all have to agree ' +
      'with the obligation.</div>' +
      '</div></div>';

    return html;
  }

  function renderUntried(slot, state, attempts) {
    if (!slot) return;
    var tried = {};
    attempts.forEach(function (a) {
      if (a.approval) tried[String(a.approval.obligationId)] = a;
    });
    var open = state.obligations.filter(function (o) {
      return (o.status === 'Approved' || o.status === 'Funded') && !tried[String(o.id)];
    });
    if (!open.length) { slot.innerHTML = ''; return; }
    var co = state.company;
    var html = '<div class="section-title">Approved, no approval submitted</div><div class="card">' +
      '<div class="sub" style="margin:0 0 12px">These obligations are approved onchain and no approval has been ' +
      'submitted for them, so no full tuple exists to show. The fields below are fixed by chain state; the nonce ' +
      'and the deadline are chosen by the signer and cannot be known in advance.</div>';
    open.forEach(function (o) {
      html += '<div style="margin-bottom:14px"><b>Obligation #' + o.id + '</b> · ' + U.units(o.amount) + ' ' +
        U.escapeHtml(co.asset.symbol) + ' → ' + U.shortAddress(o.beneficiary) + '</div>' +
        '<div class="tuple">' +
        '<div class="tk">recipient</div><div class="tv">' + U.addrLink(o.beneficiary) + '</div>' +
        '<div class="tk">asset</div><div class="tv">' + U.addrLink(o.asset) + '</div>' +
        '<div class="tk">amount</div><div class="tv">' + U.units(o.amount) + ' ' + U.escapeHtml(co.asset.symbol) + '</div>' +
        '<div class="tk">obligation</div><div class="tv">#' + o.id + '</div>' +
        '<div class="tk">request id</div><div class="tv">' + o.requestId + '</div>' +
        '<div class="tk">mandate version</div><div class="tv">' + (state.mandate ? '#' + state.mandate.mandateId +
          ' v' + state.mandate.version : 'no mandate') + '</div>' +
        '<div class="tk">control version</div><div class="tv">' + co.controlVersion + '</div>' +
        '<div class="tk">nonce</div><div class="tv" style="color:var(--dim)">chosen at signing — not recorded</div>' +
        '<div class="tk">expiry</div><div class="tv" style="color:var(--dim)">chosen at signing — not recorded</div>' +
        '</div>' +
        '<div class="check" style="margin-top:8px">' + allowlistRow(o.beneficiary, o.allowlist) + '</div>';
    });
    slot.innerHTML = html + '</div>';
  }

  /* A refusal that was recorded onchain is a recorded attempt too. The module stores the wrapper
   * MandateRefused(bytes4), which names the envelope; the gate is resolved by asking the mandate
   * directly, and the answer is labelled as a current read because the mandate may have moved since. */
  function renderDenials(host, state, denials) {
    if (!denials.length || !host) return;
    var m = state.mandate;
    var html = '<div class="section-title">Refused attempts, recorded onchain</div>';
    denials.forEach(function (d, i) {
      html += '<div class="card" style="margin-bottom:12px"><div style="display:flex;justify-content:space-between;' +
        'gap:12px;flex-wrap:wrap;margin-bottom:8px"><div style="font-weight:640">Refusal for obligation #' +
        d.args.obligationId + '</div><div>' + U.pill('refused · recorded', 'warn') + ' ' + U.txLink(d.tx) + '</div></div>' +
        U.row('approval digest', '<span class="mono">' + d.args.approvalDigest + '</span>') +
        U.row('reason recorded by the module', '<span class="mono">' + d.args.reason +
          ' — ' + window.FiscChain.nameOfSelector(d.args.reason).name + '</span>') +
        (d.evidence ? U.row('evidence record', 'decision ' + (d.evidence.decision === 1 ? 'allowed' : 'denied') +
          ' · class ' + d.evidence.authorityClass.toLowerCase() +
          ' · contextHash <span class="mono">' + d.evidence.contextHash + '</span>') : '') +
        '<div id="gate-' + i + '" style="margin-top:10px;color:var(--muted)">resolving the inner gate…</div></div>';
    });
    var wrap = document.createElement('div');
    wrap.innerHTML = html;
    host.appendChild(wrap);

    denials.forEach(function (d, i) {
      var slot = wrap.querySelector('#gate-' + i);
      var o = state.obligations.filter(function (x) { return String(x.id) === String(d.args.obligationId); })[0];
      if (!slot) return;
      if (!m || !o) {
        slot.innerHTML = 'The mandate or the obligation is not readable now, so the inner gate is not claimed.';
        return;
      }
      chain.previewConsume({
        companyId: state.company.companyId,
        mandateId: m.mandateId,
        expectedVersion: m.version,
        asset: o.asset,
        amount: o.amount,
        recipient: o.beneficiary,
        category: o.category || '0x' + '0'.repeat(64),
        timestamp: BigInt(Math.floor(Date.now() / 1000))
      }).then(function (preview) {
        if (preview.ok === null) {
          slot.innerHTML = 'previewConsume could not be read now (<span class="mono">' +
            U.escapeHtml(preview.unavailable || 'no answer') + '</span>), so the inner gate is not claimed.';
          return;
        }
        var gate = preview.reason
          ? '<span class="mono">' + (preview.reason.signature ? preview.reason.name : preview.reason.selector) +
            '</span>'
          : '<span class="mono">nothing refuses this amount now</span>';
        slot.innerHTML = 'Inner gate, asked of <span class="mono">MandateRegistry.previewConsume</span> with the ' +
          'same mandate, amount and payee: ' + gate + '. This is a read of the state as it is now — if the ' +
          'mandate has been revoked or its caps revised since the refusal, it reports today\'s gate, not the ' +
          'one that fired then.';
      }).catch(function (e) {
        slot.innerHTML = 'previewConsume failed: <span class="mono">' + U.escapeHtml(e.message) + '</span>';
      });
    });
  }

  function mount(el, state) {
    var slot = el.querySelector('#attempts');
    if (!slot) return;
    var notAttempted = el.querySelector('#notattempted');
    var p = window.FiscApp.loadAttempts();
    slot.innerHTML = SKELETON;
    p.then(function (attempts) {
      renderUntried(notAttempted, state, attempts);
      // Only attempts for this company, and attempts whose company could not be read are shown as
      // unverified rather than silently dropped.
      if (!attempts.length) {
        slot.innerHTML = '<div class="card">' + U.empty('No recorded approval attempt names company ' +
          state.company.companyId + ' in its calldata.') + '</div>';
        return;
      }
      attempts.sort(function (a, b) { return (a.block || 0) - (b.block || 0); });
      var allows = state.mandate
        ? Promise.all(attempts.map(function (a) {
          if (!a.approval) return null;
          return chain.readAllowlist(state.mandate.mandateId, a.approval.recipient).then(function (l) { a.allowlist = l; });
        }))
        : Promise.resolve([]);
      allows.then(function () {
        slot.innerHTML = attempts.map(function (a) { return attemptCard(a, state); }).join('');
        renderDenials(slot, state, (state.events || []).filter(function (e) { return e.name === 'PaymentDenied'; }));
      });
    }).catch(function (e) {
      slot.innerHTML = '<div class="note bad">Could not read the recorded attempts: ' +
        U.escapeHtml(e.message) + '</div>';
    });
  }

  window.FiscScreens = window.FiscScreens || {};
  window.FiscScreens.approvals = { render: render, mount: mount };
})();
