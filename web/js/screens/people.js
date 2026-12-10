/* Screen 02 — People and agents.
 *
 * Who holds which instrument, who may spend, and the one control that takes authority away. The
 * revoke control is deliberately inert here and says so: this console holds no key, and a control
 * that looks live but cannot act would be the exact dishonesty the rest of the page is built against.
 */
(function () {
  'use strict';

  var U = window.FiscUI;

  function participants(state) {
    var co = state.company;
    var roles = [];

    roles.push({
      kind: 'Controller',
      label: 'Founder / governance holder',
      address: co.controller,
      instrument: 'Signs every payment approval in v1; issues, revises and revokes the mandate',
      status: { text: 'in control', kind: 'ok' },
      read: 'CompanyRegistry.controllerOf(' + co.companyId + ')'
    });

    roles.push({
      kind: 'Company NFT',
      label: 'Identity token holder',
      address: co.nftOwner,
      instrument: 'Soulbound identity and root namespace — not equity, not a spending key',
      status: { text: 'non-transferable', kind: 'neutral' },
      read: 'CompanyNFT.ownerOf(' + co.tokenId + ')'
    });

    state.agents.forEach(function (a) {
      roles.push({
        kind: 'Agent',
        label: 'Agent identity #' + a.agentId,
        address: a.operator,
        instrument: 'Operator of the agent identity; holding it grants no company authority',
        status: { text: 'operator', kind: 'neutral' },
        read: 'AgentIdentity.operatorOf(' + a.agentId + ')'
      });
      roles.push({
        kind: 'Appointment',
        label: 'Execution key for company ' + a.appointment.companyId,
        address: a.appointment.executionKey,
        instrument: 'Submits settlements and pays gas; can only submit an approval the controller already signed',
        status: a.appointment.active ? { text: 'appointed', kind: 'ok' } : { text: 'revoked', kind: 'bad' },
        read: 'AppointmentRegistry.appointmentOf(' + a.appointment.companyId + ', ' + a.agentId + ')'
      });
    });

    var beneficiaries = {};
    state.obligations.forEach(function (o) {
      var b = beneficiaries[o.beneficiary] = beneficiaries[o.beneficiary] || { count: 0, total: 0n, settled: 0, ids: [] };
      b.count++;
      b.total += o.amount;
      b.ids.push('#' + o.id);
      if (o.status === 'Settled') b.settled++;
    });
    Object.keys(beneficiaries).forEach(function (addr) {
      var b = beneficiaries[addr];
      roles.push({
        kind: 'Participant',
        label: 'Obligation beneficiary',
        address: addr,
        instrument: 'Compensation, recorded as ' + b.count + ' obligation' + (b.count === 1 ? '' : 's') + ' (' +
          b.ids.join(', ') + ') totalling ' + U.units(b.total) + ' ' + state.company.asset.symbol + ' — ' +
          b.settled + ' settled. This deployment has no ParticipationRegistry, so the instrument is the ' +
          'obligation record, not a typed instrument.',
        status: { text: b.settled ? 'paid' : 'owed', kind: b.settled ? 'ok' : 'warn' },
        read: 'ObligationManager.obligationOf(' + b.ids.map(function (x) { return x.slice(1); }).join(', ') + ')'
      });
    });
    return roles;
  }

  function render(state) {
    var co = state.company;
    var m = state.mandate;
    var roles = participants(state);
    var settledTotal = window.FiscChain.totalSettled(state);

    var html = '';
    html += '<h1>People and agents <span class="co">· ' + U.escapeHtml(co.name || '') + '</span></h1>';
    html += '<p class="lede">Every party that holds a position in this company, the instrument that names it, and ' +
      'the read that proves it. Authority is separable here: the identity token, the approval signature and the ' +
      'execution key are three different things held by three different addresses.</p>';
    html += U.provenance(state);

    html += '<div class="section-title">Participants and instruments</div>';
    html += '<div class="card tight"><div class="tbl-wrap"><table><thead><tr>' +
      '<th style="width:110px">role</th><th>address</th><th>instrument</th><th style="width:120px">status</th>' +
      '</tr></thead><tbody>';
    roles.forEach(function (r) {
      html += '<tr>' +
        '<td><b>' + r.kind + '</b><div style="color:var(--dim);font-size:11.5px">' + r.label + '</div></td>' +
        '<td>' + U.addrLink(r.address) + '<div style="color:var(--dim);font-size:11px" class="mono">' + r.read + '</div></td>' +
        '<td>' + r.instrument + '</td>' +
        '<td>' + U.pill(r.status.text, r.status.kind) + '</td>' +
        '</tr>';
    });
    html += '</tbody></table></div></div>';

    html += '<div class="section-title">The CFO appointment</div>';
    html += '<div class="grid g2">';
    html += '<div class="card">';
    if (!state.agents.length) {
      html += U.empty('No agent identity exists beyond id 0, so this company has no CFO appointed.');
    } else {
      state.agents.forEach(function (a) {
        html += '<div style="margin-bottom:6px">' + U.pill(a.appointment.active ? 'appointed & active' : 'not active', a.appointment.active ? 'ok' : 'bad') + '</div>';
        html += U.row('Agent identity', '<span class="mono">#' + a.agentId + '</span>');
        html += U.row('Operator', U.addrLink(a.operator));
        html += U.row('Execution key', U.addrLink(a.appointment.executionKey));
        html += U.row('Appointed at', '<span class="mono">' + U.time(a.appointment.appointedAt) + '</span>');
        html += U.row('Company-scoped', a.appointment.companyId === 0n
          ? U.pill('not bound', 'warn')
          : U.pill('company ' + a.appointment.companyId, 'ok'));
      });
      html += '<div class="note" style="margin-bottom:0">The execution key is company-scoped: ' +
        '<span class="mono">agentOfKey</span> on any other company resolves to 0, so this key cannot submit for ' +
        'another treasury. A stolen key still cannot authorise anything — it can only present an approval the ' +
        'controller signed.</div>';
    }
    html += '</div>';

    html += '<div class="card"><h2>Mandate status and limits</h2>';
    if (m) {
      html += '<div style="margin-bottom:10px">' + U.pill(m.status, U.states().mandate[m.status]) + '</div>';
      html += U.row('Mandate', '<span class="mono">#' + m.mandateId + ' v' + m.version + '</span>');
      html += U.row('Per transaction', '<span class="mono">' + U.units(m.perTxCap) + ' ' + U.escapeHtml(co.asset.symbol) + '</span>');
      html += U.row('Daily', '<span class="mono">' + U.units(m.dailyCap) + ' ' + U.escapeHtml(co.asset.symbol) + '</span>');
      html += U.row('Monthly', '<span class="mono">' + U.units(m.monthlyCap) + ' ' + U.escapeHtml(co.asset.symbol) + '</span>');
      html += U.row('Valid from', '<span class="mono">' + U.time(m.validFrom) + '</span>');
      html += U.row('Valid until', '<span class="mono">' + U.time(m.validUntil) + '</span>');
      html += U.row('Issued at epoch', '<span class="mono">' + m.issuedAtControlVersion + '</span>');
      html += U.row('Current epoch', '<span class="mono">' + co.controlVersion + '</span>');
    } else {
      html += U.empty('This company has no mandate. No payment can settle.');
    }
    html += '</div></div>';

    html += '<div class="section-title">Revoke the agent’s authority</div>';
    html += '<div class="card">';
    html += '<div class="grid g2" style="align-items:start">';
    html += '<div>';
    html += '<button class="nofn" disabled aria-disabled="true">Revoke spending authority</button>';
    html += '<div class="sub" style="margin-top:8px">Disabled, and not a placeholder: this page holds no key by design.</div>';
    html += '</div><div>';
    html += '<div class="note" style="margin-top:0">What that one transaction would do, if the controller sent it:<br><br>' +
      '<b>1.</b> <span class="mono">MandateRegistry.revoke(' + co.companyId + ')</span> latches ' +
      '<span class="mono">isHalted</span> true for the company — permanently, with no un-halt call. ' +
      '<b>2.</b> The mandate flips to <span class="mono">Revoked</span>; every later <span class="mono">issue</span> ' +
      'and <span class="mono">revise</span> reverts with <span class="mono">CompanyHalted</span>. ' +
      '<b>3.</b> <span class="mono">bumpControlVersion</span> advances the control epoch, so any approval already ' +
      'signed goes stale. <b>4.</b> The treasury balance is unaffected and unreachable: it stays exactly where it is.<br><br>' +
      'In v1 this revokes the agent, not the controller — there is no un-halt, so the controller also loses the ' +
      'ability to spend from this company. That is the deliberate cost of a kill switch that cannot be reversed ' +
      'by whoever holds the agent’s key.</div>';
    html += '</div></div>';
    if (co.halted) {
      html += '<div class="note bad" style="margin-bottom:0"><b>Already revoked.</b> This company was halted onchain at ' +
        'control epoch ' + co.controlVersion + '. Its mandate reads <span class="mono">' + (m ? m.status : 'none') +
        '</span> and its last settled payment is final. The ' + U.amount(co.balance, state) + ' in the treasury can ' +
        'never be moved again.</div>';
    }
    html += '</div>';

    return html;
  }

  window.FiscScreens = window.FiscScreens || {};
  window.FiscScreens.people = { render: render };
})();
