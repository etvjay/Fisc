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
    PaymentDenied: 'Payment denied — refused and recorded',
    PaymentExecuted: 'Treasury paid out',
    RecipientCapSet: 'Recipient cap set',
    CategoryCapSet: 'Category cap set',
    InstrumentProposed: 'Instrument proposed',
    InstrumentAccepted: 'Instrument accepted',
    InstrumentActivated: 'Instrument activated',
    InstrumentSuspended: 'Instrument suspended',
    InstrumentResumed: 'Instrument resumed',
    InstrumentTerminated: 'Instrument terminated',
    InstrumentAccrued: 'Instrument accrued',
    EvidenceRecorded: 'Evidence recorded',
    ObligationFunded: 'Obligation funded — solvency attested',
    ParticipantRegistered: 'Participant registered',
    ParticipantStatusChanged: 'Participant status changed',
    ParticipantConsentSet: 'Participant consent reference set',
    RecipientAllowedSet: 'Recipient allowlist changed',
    CompanyStatusChanged: 'Company lifecycle changed',
    AppointmentMandateUpdated: 'Appointment moved to a new mandate'
  };

  function summary(e, state) {
    var a = e.args, sym = state.company.asset.symbol;
    switch (e.name) {
      case 'CompanyRegistered': return 'company ' + a.companyId + ' · token ' + a.tokenId + ' · controller ' + U.shortAddress(a.controller);
      case 'ControlVersionBumped': return 'company ' + a.companyId + ' → epoch ' + a.newVersion;
      case 'ManifestAttached': return 'treasury ' + U.shortAddress(a.treasury) + ' · module ' + U.shortAddress(a.executionModule);
      case 'Transfer': return 'token ' + a.tokenId + ' → ' + U.shortAddress(a.to);
      case 'AgentRegistered': return 'agent #' + a.agentId + ' · operator ' + U.shortAddress(a.operator);
      case 'AgentAppointed': return (a.appointmentId !== undefined ? 'appointment #' + a.appointmentId + ' · ' : '') +
        'agent #' + a.agentId + ' · key ' + U.shortAddress(a.executionKey) +
        (a.expiresAt ? ' · expires ' + U.time(a.expiresAt) : '') + ' · epoch ' + a.controlVersion;
      case 'AppointmentRevoked': return (a.appointmentId !== undefined ? 'appointment #' + a.appointmentId + ' · ' : '') +
        'agent #' + a.agentId + ' · epoch ' + a.controlVersion;
      case 'AppointmentMandateUpdated': return 'appointment #' + a.appointmentId + ' → mandate #' + a.mandateId + ' v' + a.mandateVersion;
      case 'ObligationFunded': return '#' + a.obligationId + ' · treasury held ' + U.units(a.available) + ' ' + U.escapeHtml(sym) + ' when the attestation was made';
      case 'ParticipantRegistered': return '#' + a.participantId + ' · ' + U.shortAddress(a.account) +
        ' · role ' + (window.FiscChain.roleName(a.role) || U.shortHash(a.role));
      case 'ParticipantStatusChanged': return '#' + a.participantId + ' → ' + a.status;
      case 'ParticipantConsentSet': return '#' + a.participantId + ' · consent ' + U.shortHash(a.consentRef);
      case 'RecipientAllowedSet': return 'mandate #' + a.mandateId + ' · ' + U.shortAddress(a.recipient) + (a.allowed ? ' allowed' : ' removed');
      case 'CompanyStatusChanged': return 'company ' + a.companyId + ' → ' + a.status;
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
      case 'PaymentSettled': return 'obligation #' + a.obligationId + ' · ' + U.units(a.amount) + ' ' + U.escapeHtml(sym) +
        ' → ' + U.shortAddress(a.recipient) +
        (a.authorityClass ? ' · ' + (['', 'autonomous', 'conditional', 'human'][a.authorityClass] || 'class ' + a.authorityClass) : '');
      case 'PaymentExecuted': return U.units(a.amount) + ' ' + U.escapeHtml(sym) + ' → ' + U.shortAddress(a.recipient);
      case 'RecipientCapSet': return 'mandate #' + a.mandateId + ' · ' + U.shortAddress(a.recipient) + ' → ' + U.units(a.cap) + ' ' + U.escapeHtml(sym);
      case 'CategoryCapSet': return 'mandate #' + a.mandateId + ' · category ' + U.shortHash(a.category) + ' → ' + U.units(a.cap) + ' ' + U.escapeHtml(sym);
      case 'InstrumentProposed': return '#' + a.instrumentId + ' · ' + state.instruments.length + ' instrument(s) on this company';
      case 'InstrumentAccepted': return '#' + a.instrumentId + ' · ' + U.shortAddress(a.participant);
      case 'InstrumentActivated': return '#' + a.instrumentId;
      case 'InstrumentSuspended': return '#' + a.instrumentId;
      case 'InstrumentResumed': return '#' + a.instrumentId;
      case 'InstrumentTerminated': return '#' + a.instrumentId + ' · accrued ' + U.units(a.accruedAmount) + ' ' + U.escapeHtml(sym) + ' preserved';
      case 'InstrumentAccrued': return '#' + a.instrumentId + ' · +' + U.units(a.amount) + ' ' + U.escapeHtml(sym) + ' · total ' + U.units(a.accruedAmount);
      case 'EvidenceRecorded': return 'obligation #' + a.obligationId + ' · decision ' + (a.decision === 1 ? 'allowed' : 'denied') +
        ' · ' + (a.authorityClass === 0 ? 'no class' : ['', 'autonomous', 'conditional', 'human'][a.authorityClass] || 'class ' + a.authorityClass);
      case 'PaymentDenied': {
        var gate = window.FiscChain.nameOfSelector(a.reason);
        return 'obligation #' + a.obligationId + ' · refused by ' +
          (gate.signature ? gate.name : 'selector ' + a.reason) +
          ' <span class="mono">' + a.reason + '</span>';
      }
      default: return '';
    }
  }

  function row(e, state) {
    var cls = e.name === 'PaymentSettled' ? 'settled' : e.name === 'MandateRevoked' ? 'refused' : '';
    return '<div class="ev">' +
      '<div class="t" title="block ' + e.block + '">' + (e.at ? U.time(new Date(e.at).getTime() / 1000) : 'block ' + e.block) + '</div>' +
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
      '</div></div>' +
      evidenceRecord(settlement, state) +
      '</div>';
  }

  /* The separate EvidenceRegistry record, when the deployment has one. v1 has not, and says so
   * instead of drawing an empty box. */
  function evidenceRecord(settlement, state) {
    var registry = state.company.manifest.evidenceRegistry;
    if (!registry) {
      return '<div class="note" style="margin:12px 0 0">This deployment has no EvidenceRegistry: the ' +
        'settlement event above is the onchain record, and its digest is the commitment. A v2 deployment ' +
        'adds the registry, which is the second column when present.</div>';
    }
    var ev = settlement.evidence;
    if (!ev) {
      return '<div class="note warn" style="margin:12px 0 0">The indexer found a settlement but ' +
        'EvidenceRegistry.evidenceOf(' + U.shortHash(settlement.args.approvalDigest) + ') returned no record. ' +
        'That is a real gap: the settlement exists and its evidence commitment does not.</div>';
    }
    return '<div class="note ok" style="margin:12px 0 0"><b>Evidence record ' +
      U.shortHash(registry) + '</b> · decision ' + (ev.decision === 1 ? 'allowed' : 'denied') +
      ' · authority class ' + (ev.authorityClass || 'none') + ' · recorded ' + U.time(ev.recordedAt) +
      (ev.actor ? ' · actor ' + U.addrLink(ev.actor) : '') +
      (ev.controlVersion !== undefined ? ' · control epoch ' + ev.controlVersion : '') +
      '<div class="mono" style="margin-top:6px;color:var(--muted)">contextHash ' + ev.contextHash +
      '<br>policyVersion ' + ev.policyVersion +
      (ev.governanceVersion !== undefined ? '<br>governanceVersion ' + ev.governanceVersion : '') +
      (ev.agentImplementationVersion && ev.agentImplementationVersion !== '0x' + '0'.repeat(64)
        ? '<br>agentImplementationVersion ' + ev.agentImplementationVersion : '') +
      '</div></div>';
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

    var denials = events.filter(function (e) { return e.name === 'PaymentDenied'; });
    html += '<div class="section-title">Evidence — each settlement beside the context it commits to</div>';
    if (!settlements.length) {
      html += '<div class="card">' + U.empty('This company has no settlement, so there is no settlement evidence to ' +
        'place beside a context. A refusal is evidence too — see the Approvals screen for status-0 transactions.') + '</div>';
    } else {
      settlements.forEach(function (s) { html += evidenceCard(s, state); });
    }

    if (denials.length) {
      html += '<div class="section-title">Denial records</div>';
      denials.forEach(function (d) {
        var ev = d.evidence;
        var gate = window.FiscChain.nameOfSelector(d.args.reason);
        html += '<div class="card" style="margin-bottom:12px"><div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:8px">' +
          '<div style="font-weight:640">Refusal recorded for obligation #' + d.args.obligationId + '</div>' +
          '<div>' + U.pill('denied', 'bad') + ' ' + U.txLink(d.tx) + '</div></div>' +
          U.row('digest', '<span class="mono">' + d.args.approvalDigest + '</span>') +
          U.row('reason the module recorded', '<span class="mono">' +
            (gate.signature ? gate.name + ' ' + d.args.reason : d.args.reason) + '</span>') +
          (ev ? U.row('context hash', '<span class="mono">' + ev.contextHash + '</span>') : '') +
          (ev ? U.row('decision recorded', (ev.decision === 1 ? 'allowed' : 'denied') + ' · class ' +
            ev.authorityClass.toLowerCase()) : '') +
          '</div>';
      });
      html += '<div class="note">A denial record carries the selector the module raised, which for a refused ' +
        'mandate is <span class="mono">MandateRefused(bytes4)</span> — the envelope, not the gate. The inner ' +
        'selector is not in the record, so it cannot be read back from the log; the Approvals screen resolves ' +
        'it by calling <span class="mono">MandateRegistry.previewConsume</span> with the same mandate, amount ' +
        'and payee, and says so. Where the state has moved since the denial — a mandate revoked afterwards ' +
        'refuses every amount — that replay reports the current gate, not the one that fired then, and the ' +
        'screen names it as a current read rather than the historical reason.</div>';
    }

    html += '<div class="note">The commitment shown is <span class="mono">PaymentSettled.approvalDigest</span>, the ' +
      'EIP-712 digest the execution module verified. The console checks the recorded obligation against the fields ' +
      'the digest covers — recipient, amount, request id — because a digest alone proves that something was signed, ' +
      'not that it was the right thing. A full re-derivation needs the signed payload, which is not in the event; the ' +
      'Approvals screen recomputes it from calldata where the payload was recorded. A v2 deployment adds an ' +
      '<span class="mono">EvidenceRegistry</span> record for each settlement and each refusal, shown inside ' +
      'each settlement above when the deployment has one.</div>';

    return html;
  }

  window.FiscScreens = window.FiscScreens || {};
  window.FiscScreens.activity = { render: render };
  window.FiscActivity = { summary: summary, row: row };
})();
