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
    var sym = co.asset.symbol;
    if (o.status === 'Settled') return null;
    if (o.status === 'Cancelled') return 'cancelled — will not settle';
    if (co.halted) {
      return 'refused: mandate ' + (m ? m.mandateId : '—') + ' is revoked and company ' + co.companyId +
        ' is halted (MandateRevoked)';
    }
    if (!m) return 'refused: no mandate is issued for this company';
    if (m.status !== 'Active') return 'refused: mandate ' + m.mandateId + ' is ' + m.status.toLowerCase();
    if (o.amount > m.perTxCap) {
      return 'refused: ' + U.units(o.amount) + ' ' + sym + ' exceeds the ' + U.units(m.perTxCap) + ' ' + sym +
        ' per-transaction cap (PerTxCapExceeded(' + o.amount + ', ' + m.perTxCap + ') — base units)';
    }
    if (o.amount > co.balance) {
      return 'refused: treasury holds ' + U.units(co.balance) + ' ' + sym + ', less than the ' + U.units(o.amount) +
        ' ' + sym + ' requested';
    }
    if (state.headroom && o.amount > state.headroom.dailyRemaining) {
      return 'refused: ' + U.units(o.amount) + ' ' + sym + ' exceeds the ' + U.units(state.headroom.dailyRemaining) +
        ' ' + sym + ' remaining today (DailyCapExceeded)';
    }
    if (o.status === 'Approved' || o.status === 'Funded') {
      if (o.preview && o.preview.ok === false && o.preview.reason) {
        return 'refused by the contract\'s own preview: ' + gateName(o.preview.reason) +
          ' (previewConsume on mandate ' + (m ? m.mandateId : '—') + ')';
      }
      if (o.authorityClass === 'Autonomous' && o.paidCount === 0n) {
        return 'refused: the mandate says autonomous, but this company has never paid this payee ' +
          '(RecipientNotEstablished) — the known defect in docs/ROADMAP.md';
      }
      return 'settleable — approved, inside every cap, waiting for a signed approval';
    }
    if (o.status === 'Proposed') return 'not approved yet — a controller must approve before any approval can be signed';
    return 'not settleable in status ' + o.status;
  }

  /* A due date of zero means the obligation carries no date, not 1970: the struct defaults it to 0 and
   * a contract cannot distinguish "unspecified" from a real instant at the epoch. */
  function dueCell(o) {
    if (!o.dueDate) return '<span style="color:var(--dim);font-size:11.5px">none set</span>';
    var now = Math.floor(Date.now() / 1000);
    var overdue = Number(o.dueDate) < now && o.status !== 'Settled';
    return U.time(o.dueDate) + (overdue
      ? '<div style="color:var(--bad);font-size:11px">overdue</div>'
      : (o.status === 'Settled' ? '' : '<div style="color:var(--dim);font-size:11px">' +
        Math.max(0, Math.ceil((Number(o.dueDate) - now) / 86400)) + 'd left</div>'));
  }

  /* A selector this console cannot name is shown as the selector, never as the word "unknown". */
  function gateName(reason) {
    return reason.signature ? reason.name : 'refused · ' + reason.selector;
  }

  /* Three different facts, told apart rather than collapsed into a dash: the contract named a class,
   * the contract refused to classify this amount and said why, or this deployment has no such view. */
  function classCell(o) {
    if (o.authorityClass && o.authorityClass !== 'None') {
      var payee = o.paidCount === 0n
        ? '<div style="color:var(--warn);font-size:11.5px">payee never paid by this company</div>'
        : (o.paidCount !== null && o.paidCount !== undefined
          ? '<div style="color:var(--dim);font-size:11.5px">paid ' + o.paidCount + '× before</div>'
          : '');
      var gate = o.preview && o.preview.ok === false && o.preview.reason
        ? '<div style="color:var(--bad);font-size:11.5px" class="mono">' +
          U.escapeHtml(gateName(o.preview.reason)) + '</div>'
        : '';
      return U.pill(o.authorityClass.toLowerCase(), o.authorityClass === 'Autonomous' ? 'warn' : 'info') + payee + gate;
    }
    if (o.authorityReason) {
      return '<span class="mono" style="color:var(--warn);font-size:12px">refused: ' + U.escapeHtml(o.authorityReason.name) +
        '(' + o.authorityReason.args.map(function (x) { return typeof x === 'bigint' ? x.toString() : x; }).join(', ') +
        ')</span> <span style="color:var(--dim);font-size:11.5px">(base units, as the contract emitted them)</span>';
    }
    if (o.authoritySupported === false) {
      return '<span style="color:var(--dim);font-size:12px">this deployment has no authority classes</span>';
    }
    return '<span style="color:var(--dim);font-size:12px">not classified</span>';
  }

  function render(state) {
    var co = state.company;
    var sym = U.escapeHtml(co.asset.symbol);
    var rows = state.obligations.slice().sort(function (a, b) { return Number(a.id - b.id); });

    var totals = { open: 0n, settled: 0n, openCount: 0, settledCount: 0 };
    rows.forEach(function (o) {
      if (o.status === 'Settled') { totals.settled += o.amount; totals.settledCount++; }
      else if (o.status === 'Approved' || o.status === 'Proposed' || o.status === 'Funded') { totals.open += o.amount; totals.openCount++; }
    });

    var html = '';
    html += '<h1>Obligations <span class="co">· ' + U.escapeHtml(co.name || '') + '</span></h1>';
    html += '<p class="lede">An obligation is a recorded debt, not a permission to pay. It becomes payable only when ' +
      'the controller approves it and a mandate covers it, and it settles at most once.</p>';
    html += U.provenance(state);

    html += '<div class="grid g3">';
    html += '<div class="card"><h2>Outstanding</h2><div class="big">' +
      U.formatUnits(totals.open, co.asset.decimals) + '<small>' + sym + '</small></div>' +
      '<div class="sub">' + totals.openCount + ' proposed, approved or funded</div></div>';
    html += '<div class="card"><h2>Settled</h2><div class="big">' +
      U.formatUnits(totals.settled, co.asset.decimals) + '<small>' + sym + '</small></div>' +
      '<div class="sub">' + totals.settledCount + ' settled obligation' + (totals.settledCount === 1 ? '' : 's') + '</div></div>';
    html += '<div class="card"><h2>Total recorded</h2><div class="big">' + rows.length + '</div>' +
      '<div class="sub">of <span class="mono">obligationCount()</span> = ' + state.obligationCount +
      ' across all companies; these ' + rows.length + ' belong to company ' + co.companyId + '</div></div>';
    html += '</div>';

    // A due date exists only where the deployment models one; on v1 and v2 the column is absent rather
    // than printed empty, and the note below says the field does not exist there.
    var hasDue = rows.some(function (o) { return o.dueDate !== null && o.dueDate !== undefined; });

    html += '<div class="section-title">Every obligation of this company</div>';
    html += '<div class="card tight">';
    if (!rows.length) {
      html += U.empty('This company has no obligations.');
    } else {
      html += '<div class="tbl-wrap"><table><thead><tr><th style="width:44px">id</th><th>beneficiary</th><th class="right">amount</th>' +
        '<th>created</th>' + (hasDue ? '<th>due</th>' : '') +
        '<th>proposed by</th><th>approval</th><th>settlement</th><th>authority class</th><th>why not settled</th></tr></thead><tbody>';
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
          (hasDue ? '<td class="mono">' + dueCell(o) + '</td>' : '') +
          '<td>' + (o.createdBy ? U.addrLink(o.createdBy) : '<span style="color:var(--dim);font-size:12px">not recorded on this deployment</span>') +
          (o.category && o.category !== '0x' + '0'.repeat(64)
            ? '<div class="mono" style="color:var(--dim);font-size:11px">' + U.shortHash(o.category) + '</div>'
            : '') + '</td>' +
          '<td>' + U.pill(o.status, U.states().obligation[o.status]) + '</td>' +
          '<td>' + settledFx + '</td>' +
          '<td>' + classCell(o) + '</td>' +
          '<td style="color:' + (reason && reason.indexOf('refused') === 0 ? 'var(--warn)' : 'var(--muted)') +
          ';font-size:12px">' + (reason || '<span style="color:var(--ok)">settled</span>') + '</td>' +
          '</tr>';
      });
      html += '</tbody></table></div>';
    }
    html += '</div>';

    if (state.company.manifest.governance) {
      html += '<div class="note warn"><b>The autonomous band does not mean “the agent may pay anyone”.</b> ' +
        'A payment at or below the autonomous limit needs the agent’s own signature, but the contract also ' +
        'requires that this company has <i>already paid that payee</i> ' +
        '(<span class="mono">ExecutionModule.paidCount(recipient) &gt; 0</span>). A stranger has never been ' +
        'paid, so an agent cannot autonomously pay one. The column above shows each payee’s history, and the ' +
        'gate <span class="mono">previewConsume</span> would return.<br><br>' +
        '<b>A known defect, not hidden here:</b> a never-paid payee cannot be paid an amount inside the ' +
        'autonomous band <i>at all</i> — neither signature works there, because the class says Autonomous while ' +
        'the payee rule says established-only. It is pinned by ' +
        '<span class="mono">test_a_new_payee_cannot_be_paid_inside_the_autonomous_band</span> and listed under ' +
        'Known defects in <span class="mono">docs/ROADMAP.md</span>. A payment above the band, in the ' +
        'conditional range, needs only the controller and is unaffected.</div>';
    }

    html += '<div class="note">The <b>authority class</b> column is not derived here: it is ' +
      '<span class="mono">MandateRegistry.authorityClass(mandateId, amount, now)</span> asked of the contract ' +
      'for that obligation’s exact amount, which reverts on a dead mandate exactly as a settlement would. ' +
      'The "why not settled" column is derived: it applies the same checks ' +
      '<span class="mono">ExecutionModule.executePayment</span> applies, in the same order, against the state read at ' +
      'block ' + state.block + '. When the chain has an actual refusal for a specific attempt, the Approvals screen ' +
      'shows the revert the contract itself produced.</div>';

    return html;
  }

  window.FiscScreens = window.FiscScreens || {};
  window.FiscScreens.obligations = { render: render };
})();
