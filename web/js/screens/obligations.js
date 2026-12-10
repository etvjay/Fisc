/* Screen 04 — Obligations.
 *
 * What the company owes, to whom, what state each one is in, and — for anything approved but unpaid —
 * why it has not settled, stated with the numbers that would have refused it.
 */
(function () {
  'use strict';

  var U = window.FiscUI;

  function blockingReason(o, state) {
    var co = state.company;
    var m = state.mandate;
    if (o.status === 'Settled') return null;
    if (o.status === 'Cancelled') return 'cancelled — will not settle';
    if (co.halted) {
      return 'refused: mandate ' + (m ? m.mandateId : '—') + ' is revoked and company ' + co.companyId +
        ' is halted (MandateRevoked)';
    }
    if (!m) return 'refused: no mandate is issued for this company';
    if (m.status !== 'Active') return 'refused: mandate ' + m.mandateId + ' is ' + m.status.toLowerCase();
    if (o.amount > m.perTxCap) {
      return 'refused: ' + U.units(o.amount) + ' exceeds the ' + U.units(m.perTxCap) + ' per-transaction cap ' +
        '(PerTxCapExceeded(' + o.amount + ', ' + m.perTxCap + '))';
    }
    if (o.amount > co.balance) {
      return 'refused: treasury holds ' + U.units(co.balance) + ', less than ' + U.units(o.amount) + ' requested';
    }
    if (state.headroom && o.amount > state.headroom.dailyRemaining) {
      return 'refused: ' + U.units(o.amount) + ' exceeds the ' + U.units(state.headroom.dailyRemaining) +
        ' remaining today (DailyCapExceeded)';
    }
    if (o.status === 'Approved') return 'settleable — approved, inside every cap, waiting for a signed approval';
    return 'not approved yet — a controller must approve before any approval can be signed';
  }

  function render(state) {
    var co = state.company;
    var sym = U.escapeHtml(co.asset.symbol);
    var rows = state.obligations.slice().sort(function (a, b) { return Number(a.id - b.id); });

    var totals = { open: 0n, settled: 0n, openCount: 0, settledCount: 0 };
    rows.forEach(function (o) {
      if (o.status === 'Settled') { totals.settled += o.amount; totals.settledCount++; }
      else if (o.status === 'Approved' || o.status === 'Proposed') { totals.open += o.amount; totals.openCount++; }
    });

    var html = '';
    html += '<h1>Obligations <span class="co">· ' + U.escapeHtml(co.name || '') + '</span></h1>';
    html += '<p class="lede">An obligation is a recorded debt, not a permission to pay. It becomes payable only when ' +
      'the controller approves it and a mandate covers it, and it settles at most once.</p>';
    html += U.provenance(state);

    html += '<div class="grid g3">';
    html += '<div class="card"><h2>Outstanding</h2><div class="big">' +
      U.formatUnits(totals.open, co.asset.decimals) + '<small>' + sym + '</small></div>' +
      '<div class="sub">' + totals.openCount + ' proposed or approved</div></div>';
    html += '<div class="card"><h2>Settled</h2><div class="big">' +
      U.formatUnits(totals.settled, co.asset.decimals) + '<small>' + sym + '</small></div>' +
      '<div class="sub">' + totals.settledCount + ' settled obligation' + (totals.settledCount === 1 ? '' : 's') + '</div></div>';
    html += '<div class="card"><h2>Total recorded</h2><div class="big">' + rows.length + '</div>' +
      '<div class="sub">of <span class="mono">obligationCount()</span> = ' + state.obligationCount +
      ' across all companies; these ' + rows.length + ' belong to company ' + co.companyId + '</div></div>';
    html += '</div>';

    html += '<div class="section-title">Every obligation of this company</div>';
    html += '<div class="card tight">';
    if (!rows.length) {
      html += U.empty('This company has no obligations.');
    } else {
      html += '<div class="tbl-wrap"><table><thead><tr><th style="width:44px">id</th><th>beneficiary</th><th class="right">amount</th>' +
        '<th>created</th><th>due date</th><th>approval</th><th>settlement</th><th>why not settled</th></tr></thead><tbody>';
      rows.forEach(function (o) {
        var settledFx = o.settledAt > 0n
          ? '<span class="mono">' + U.time(o.settledAt) + '</span>'
          : '<span style="color:var(--dim);font-size:12px">not settled</span>';
        var reason = blockingReason(o, state);
        html += '<tr>' +
          '<td class="mono">' + o.id + '</td>' +
          '<td>' + U.addrLink(o.beneficiary) +
          '<div style="color:var(--dim);font-size:11px" class="mono">request ' + U.shortHash(o.requestId) + '</div></td>' +
          '<td class="right mono">' + U.units(o.amount) + ' ' + sym +
          '<div style="color:var(--dim);font-size:11px" class="mono">' + U.shortAddress(o.asset) + '</div></td>' +
          '<td class="mono">' + U.time(o.createdAt) + '</td>' +
          '<td style="color:var(--dim);font-size:12px">not recorded — this deployment’s Obligation has no ' +
          '<span class="mono">dueDate</span> field</td>' +
          '<td>' + U.pill(o.status, U.states().obligation[o.status]) + '</td>' +
          '<td>' + settledFx + '</td>' +
          '<td style="color:' + (reason && reason.indexOf('refused') === 0 ? 'var(--bad)' : 'var(--muted)') +
          ';font-size:12px">' + (reason || '<span style="color:var(--ok)">settled</span>') + '</td>' +
          '</tr>';
      });
      html += '</tbody></table></div>';
    }
    html += '</div>';

    html += '<div class="note">The "why not settled" column is derived, not quoted: it applies the same checks ' +
      '<span class="mono">ExecutionModule.executePayment</span> applies, in the same order, against the state read at ' +
      'block ' + state.block + '. When the chain has an actual refusal for a specific attempt, the Approvals screen ' +
      'shows the revert the contract itself produced.</div>';

    return html;
  }

  window.FiscScreens = window.FiscScreens || {};
  window.FiscScreens.obligations = { render: render };
})();
