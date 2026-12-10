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

  function tupleRows(a, state) {
    var sym = state.company.asset.symbol;
    var rows = [
      ['recipient', U.addrLink(a.recipient) + ' <span style="color:var(--dim)">— who is paid</span>'],
      ['asset', U.addrLink(a.asset) + ' <span style="color:var(--dim)">— ' + U.escapeHtml(sym) + ', 6 decimals</span>'],
      ['amount', '<span class="mono">' + U.units(a.amount) + ' ' + U.escapeHtml(sym) + '</span> <span style="color:var(--dim)">— exactly, not a range</span>'],
      ['obligation', '<span class="mono">#' + a.obligationId + '</span> <span style="color:var(--dim)">— the debt this discharges</span>'],
      ['request id', '<span class="mono">' + a.requestId + '</span>'],
      ['mandate version', '<span class="mono">#' + a.mandateId + ' v' + a.mandateVersion + '</span>'],
      ['control version', '<span class="mono">' + a.controlVersion + '</span> <span style="color:var(--dim)">— the epoch it was signed under</span>'],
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
    var settled = attempt.status === '0x1';
    if (settled) {
      return '<div class="note ok" style="margin-top:12px;margin-bottom:0"><b>Allowed and settled</b> in block ' +
        attempt.block + ', through <span class="mono">executePayment</span>. The settlement events for this ' +
        'transaction are on the Activity screen.</div>';
    }
    var reason = attempt.reason;
    var detail;
    if (!reason) {
      detail = '<b>Refused (status 0).</b> The node would not reproduce the revert on replay, so the reason is ' +
        'unverified rather than asserted.';
    } else if (reason.name === 'unknown') {
      detail = '<b>Refused (status 0)</b> with an error this console does not know: <span class="mono">' +
        U.escapeHtml(reason.raw) + '</span>';
    } else {
      var named = {
        PerTxCapExceeded: function (x) { return U.units(x[0]) + ' exceeds the ' + U.units(x[1]) + ' per-transaction cap'; },
        DailyCapExceeded: function (x) { return 'projected daily spend ' + U.units(x[0]) + ' exceeds the ' + U.units(x[1]) + ' daily cap'; },
        MonthlyCapExceeded: function (x) { return 'projected monthly spend ' + U.units(x[0]) + ' exceeds the ' + U.units(x[1]) + ' monthly cap'; },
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
      detail = '<b>Refused (status 0)</b> — <span class="mono">' + reason.name + '(' +
        reason.args.map(function (x) { return typeof x === 'bigint' ? x.toString() : x; }).join(', ') +
        ')</span><br>' + said + '.';
    }
    return '<div class="note bad" style="margin-top:12px;margin-bottom:0">' + detail +
      '<div style="margin-top:8px;color:var(--muted)">The reason above is what the contract returns when the same ' +
      'call is replayed against the state at block ' + (attempt.block - 1) + ', which is what the original ' +
      'transaction executed against. The hash is <span class="mono">' + attempt.hash + '</span>.</div></div>';
  }

  function attemptCard(a, state) {
    var header = a.found
      ? (a.status === '0x1'
        ? U.pill('settled', 'ok')
        : U.pill('refused · status 0', 'bad'))
      : U.pill('not found', 'neutral');
    return '<div class="card" style="margin-bottom:14px">' +
      '<div style="display:flex;justify-content:space-between;gap:16px;align-items:baseline;flex-wrap:wrap;margin-bottom:12px">' +
      '<div><span style="font-weight:640">Approval to obligation #' + (a.approval ? a.approval.obligationId : '?') +
      '</span> <span style="color:var(--dim);font-size:12px">· submitted by ' + U.shortAddress(a.from) + '</span></div>' +
      '<div style="display:flex;gap:8px;align-items:center">' + header + U.txLink(a.hash) + '</div></div>' +
      (a.approval ? tupleRows(a.approval, state) : '') +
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

    html += '<div id="attempts"><div class="skeleton">Reading recorded attempts…</div></div>';

    html += '<div id="notattempted"></div>';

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
      '<div><span class="ok">5</span> &nbsp;Only then are the caps consumed and the obligation matched field by ' +
      'field — recipient, asset, amount and request id all have to agree with the obligation.</div>' +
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
      return o.status === 'Approved' && !tried[String(o.id)];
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
        '</div>';
    });
    slot.innerHTML = html + '</div>';
  }

  function mount(el, state) {
    var slot = el.querySelector('#attempts');
    if (!slot) return;
    var notAttempted = el.querySelector('#notattempted');
    var p = window.FiscApp.loadAttempts();
    slot.innerHTML = '<div class="skeleton">Reading recorded attempts…</div>';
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
      slot.innerHTML = attempts.map(function (a) { return attemptCard(a, state); }).join('');
    }).catch(function (e) {
      slot.innerHTML = '<div class="note bad">Could not read the recorded attempts: ' +
        U.escapeHtml(e.message) + '</div>';
    });
  }

  window.FiscScreens = window.FiscScreens || {};
  window.FiscScreens.approvals = { render: render, mount: mount };
})();
