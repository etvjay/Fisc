/* Screen 06 — Activity and evidence.
 *
 * One merged timeline of every event this company emitted, newest last, with the transaction hash on
 * each row. For each settlement, the onchain record sits beside the context it commits to.
 */
(function () {
  'use strict';

  var U = window.FiscUI;
  var chain = window.FiscChain;

  var LABEL = {
    CompanyRegistered: 'Company created',
    ControlVersionBumped: 'Control epoch advanced',
    ManifestAttached: 'Module manifest attached',
    Transfer: 'Company NFT minted',
    AgentRegistered: 'Agent identity registered',
    AgentAppointed: 'Agent appointed to company',
    AppointmentRevoked: 'Appointment revoked',
    MandateIssued: 'Mandate issued',
    MandateRevised: 'Mandate revised',
    MandatePaused: 'Mandate suspended',
    MandateResumed: 'Mandate resumed',
    MandateRevoked: 'Mandate revoked — company halted',
    SpendConsumed: 'Spend counter charged',
    ObligationProposed: 'Obligation proposed',
    ObligationApproved: 'Obligation approved',
    ObligationSettled: 'Obligation settled',
    ObligationCancelled: 'Obligation cancelled',
    PaymentSettled: 'Payment settled',
    PaymentExecuted: 'Treasury paid out'
  };

  function summary(e, state) {
    var a = e.args, sym = state.company.asset.symbol;
    switch (e.name) {
      case 'CompanyRegistered': return 'company ' + a.companyId + ' · token ' + a.tokenId + ' · controller ' + U.shortAddress(a.controller);
      case 'ControlVersionBumped': return 'company ' + a.companyId + ' → epoch ' + a.newVersion;
      case 'ManifestAttached': return 'treasury ' + U.shortAddress(a.treasury) + ' · module ' + U.shortAddress(a.executionModule);
      case 'Transfer': return 'token ' + a.tokenId + ' → ' + U.shortAddress(a.to);
      case 'AgentRegistered': return 'agent #' + a.agentId + ' · operator ' + U.shortAddress(a.operator);
      case 'AgentAppointed': return 'agent #' + a.agentId + ' · key ' + U.shortAddress(a.executionKey) + ' · epoch ' + a.controlVersion;
      case 'AppointmentRevoked': return 'agent #' + a.agentId + ' · epoch ' + a.controlVersion;
      case 'MandateIssued': return '#' + a.mandateId + ' v' + a.version + ' · per-tx ' + U.units(a.perTxCap) +
        ' ' + U.escapeHtml(sym) + ' · daily ' + U.units(a.dailyCap) + ' · monthly ' + U.units(a.monthlyCap);
      case 'MandateRevised': return '#' + a.mandateId + ' v' + a.version + ' supersedes #' + a.supersededMandateId;
      case 'MandatePaused': return '#' + a.mandateId;
      case 'MandateResumed': return '#' + a.mandateId;
      case 'MandateRevoked': return '#' + a.mandateId + ' · epoch ' + a.controlVersion;
      case 'SpendConsumed': return U.units(a.amount) + ' ' + U.escapeHtml(sym) + ' · this UTC day now totals ' +
        U.units(a.daySpent) + ', this month ' + U.units(a.monthSpent);
      case 'ObligationProposed': return '#' + a.obligationId + ' · ' + U.units(a.amount) + ' ' + U.escapeHtml(sym) + ' → ' + U.shortAddress(a.recipient);
      case 'ObligationApproved': return '#' + a.obligationId;
      case 'ObligationSettled': return '#' + a.obligationId + ' · ' + U.units(a.amount) + ' ' + U.escapeHtml(sym);
      case 'ObligationCancelled': return '#' + a.obligationId;
      case 'PaymentSettled': return 'obligation #' + a.obligationId + ' · ' + U.units(a.amount) + ' ' + U.escapeHtml(sym) + ' → ' + U.shortAddress(a.recipient);
      case 'PaymentExecuted': return U.units(a.amount) + ' ' + U.escapeHtml(sym) + ' → ' + U.shortAddress(a.recipient);
      default: return '';
    }
  }

  function row(e, state) {
    var cls = e.name === 'PaymentSettled' ? 'settled' : e.name === 'MandateRevoked' ? 'refused' : '';
    return '<div class="ev">' +
      '<div class="t">block ' + e.block + '</div>' +
      '<div class="n ' + cls + '">' + (LABEL[e.name] || e.name) + '</div>' +
      '<div class="d">' + summary(e, state) + '</div>' +
      '<div class="right">' + U.txLink(e.tx) + '</div>' +
      '</div>';
  }

  function evidenceCard(settlement, state) {
    var a = settlement.args;
    var sym = state.company.asset.symbol;
    return '<div class="card" style="margin-bottom:14px">' +
      '<div style="display:flex;justify-content:space-between;gap:14px;flex-wrap:wrap;align-items:baseline;margin-bottom:12px">' +
      '<div style="font-weight:640">Settlement of obligation #' + a.obligationId + ' <span style="color:var(--dim);font-weight:400;font-size:12px">· block ' + settlement.block + '</span></div>' +
      '<div style="display:flex;gap:8px;align-items:center">' + U.pill('settled', 'ok') + U.txLink(settlement.tx) + '</div></div>' +
      '<div class="evidence-grid">' +
      '<div><h3>Onchain record — what the chain committed</h3>' +
      U.row('digest', '<span class="mono">' + a.approvalDigest + '</span>') +
      U.row('company / obligation', '<span class="mono">' + a.companyId + ' / #' + a.obligationId + '</span>') +
      U.row('recipient', U.addrLink(a.recipient)) +
      U.row('amount', '<span class="mono">' + U.units(a.amount) + ' ' + U.escapeHtml(sym) + '</span>') +
      U.row('mandate', '<span class="mono">#' + a.mandateId + ' v' + a.mandateVersion + '</span>') +
      U.row('control epoch', '<span class="mono">' + a.controlVersion + '</span>') +
      U.row('nonce', '<span class="mono">' + a.nonce + '</span>') +
      U.row('agent', '<span class="mono">#' + a.agentId + '</span>') +
      '</div>' +
      '<div><h3>Context it commits to — the debt and the request</h3>' +
      contextRows(a, state) +
      '</div></div></div>';
  }

  function contextRows(a, state) {
    var o = state.obligations.filter(function (x) { return String(x.id) === String(a.obligationId); })[0];
    var sym = state.company.asset.symbol;
    if (!o) {
      return '<div class="note warn" style="margin:0">The obligation named in the settlement is not among the ' +
        'obligations this console read for this company, so its context is not shown rather than guessed.</div>';
    }
    var match = function (a2, b) { return String(a2).toLowerCase() === String(b).toLowerCase(); };
    var checks = [
      ['recipient matches the obligation', match(o.beneficiary, a.recipient)],
      ['amount matches the obligation', o.amount === a.amount],
      ['request id matches the obligation', match(o.requestId, a.requestId)],
      ['obligation is settled onchain', o.status === 'Settled'],
      ['settlement time is recorded', o.settledAt > 0n]
    ];
    var html = '';
    html += U.row('request id', '<span class="mono">' + o.requestId + '</span>');
    html += U.row('obligation amount', '<span class="mono">' + U.units(o.amount) + ' ' + U.escapeHtml(sym) + '</span>');
    html += U.row('beneficiary', U.addrLink(o.beneficiary));
    html += U.row('proposed at', '<span class="mono">' + U.time(o.createdAt) + '</span>');
    html += U.row('settled at', '<span class="mono">' + U.time(o.settledAt) + '</span>');
    html += '<div class="check" style="margin-top:10px">' + checks.map(function (c) {
      return '<div style="margin-bottom:5px"><span class="' + (c[1] ? 'ok' : 'bad') + '">' + (c[1] ? '✓' : '✗') +
        '</span> &nbsp;' + c[0] + '</div>';
    }).join('') + '</div>';
    return html;
  }

  function render(state) {
    var co = state.company;
    var events = state.events.slice();
    var settlements = events.filter(function (e) { return e.name === 'PaymentSettled'; });

    var html = '';
    html += '<h1>Activity and evidence <span class="co">· ' + U.escapeHtml(co.name || '') + '</span></h1>';
    html += '<p class="lede">Every event this company emitted, in one ordered timeline, with the transaction that ' +
      'carried it. Below it, each settlement with its onchain record beside the obligation it commits to.</p>';
    html += U.provenance(state, events.length + ' events read from block ' + window.FISC.deployBlock + ' to ' + state.block);

    html += '<div class="grid g3" style="margin-bottom:6px">';
    html += '<div class="card tight"><h2>Events</h2><div class="big" style="font-size:26px">' + events.length + '</div>' +
      '<div class="sub">across ' + new Set(events.map(function (e) { return e.name; })).size + ' event kinds</div></div>';
    html += '<div class="card tight"><h2>Settlements</h2><div class="big" style="font-size:26px">' + settlements.length + '</div>' +
      '<div class="sub">' + U.units(chain.totalSettled(state).total) + ' ' + U.escapeHtml(co.asset.symbol) + ' paid out</div></div>';
    html += '<div class="card tight"><h2>Latest</h2><div class="big" style="font-size:26px">block ' + state.block + '</div>' +
      '<div class="sub mono">' + U.time(state.chainTime) + '</div></div>';
    html += '</div>';

    html += '<div class="section-title">Timeline</div>';
    html += '<div class="card tight"><div class="timeline">';
    if (!events.length) {
      html += U.empty('No events for this company in the deployment window.');
    } else {
      events.forEach(function (e) { html += row(e, state); });
    }
    html += '</div></div>';

    html += '<div class="section-title">Evidence — each settlement beside the context it commits to</div>';
    if (!settlements.length) {
      html += '<div class="card">' + U.empty('This company has no settlement, so there is no settlement evidence to ' +
        'place beside a context. A refusal is evidence too — see the Approvals screen for status-0 transactions.') + '</div>';
    } else {
      settlements.forEach(function (s) { html += evidenceCard(s, state); });
    }

    html += '<div class="note">The commitment shown is <span class="mono">PaymentSettled.approvalDigest</span>, the ' +
      'EIP-712 digest the execution module verified. The console checks the recorded obligation against the fields ' +
      'the digest covers — recipient, amount, request id — because a digest alone proves that something was signed, ' +
      'not that it was the right thing. A full re-derivation needs the signed payload, which is not in the event; the ' +
      'Approvals screen recomputes it from calldata where the payload was recorded.' +
      '<br><br>This chain is the recorded exhibit, and its contracts predate the <span class="mono">EvidenceRegistry</span> ' +
      'module: there is no separate evidence record to look up here. The settlement event <i>is</i> the onchain record, ' +
      'and the commitment it carries is the digest. A v2 deployment adds the registry so that a refusal can be ' +
      'committed as well as a settlement.</div>';

    return html;
  }

  window.FiscScreens = window.FiscScreens || {};
  window.FiscScreens.activity = { render: render };
  window.FiscActivity = { summary: summary, row: row };
})();
