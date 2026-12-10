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
      instrument: state.company.manifest.governance
        ? 'Resolved through the governance module: issues, revises and revokes the mandate, and signs every approval above the conditional limit'
        : 'Signs every payment approval; issues, revises and revokes the mandate',
      status: { text: 'in control', kind: 'ok' },
      read: state.company.manifest.governance
        ? 'FounderGovernance.controllerOf(' + co.companyId + ') via CompanyRegistry'
        : 'CompanyRegistry.controllerOf(' + co.companyId + ')'
    });

    if (state.company.manifest.governance) {
      roles.push({
        kind: 'Governance',
        label: 'Governance module',
        address: state.company.manifest.governance,
        instrument: state.pendingFounder
          ? 'Founder rotation pending to ' + U.shortAddress(state.pendingFounder) + '; acceptance bumps the control epoch'
          : 'Founder governance. A two-step rotation may be proposed; nothing is pending now',
        status: { text: state.pendingFounder ? 'rotation pending' : 'settled', kind: state.pendingFounder ? 'warn' : 'neutral' },
        read: 'CompanyRegistry.manifestOf(' + co.companyId + ').governance'
      });
    }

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
      // An agent identity exists chain-wide; an appointment binds it to one company. No appointment
      // here means the key resolves to zero for this company, so it is not listed as a participant.
      if (a.appointment.companyId !== 0n) {
        roles.push({
          kind: 'Appointment',
          label: 'Execution key for company ' + a.appointment.companyId,
          address: a.appointment.executionKey,
          instrument: 'Submits settlements and pays gas; can only submit an approval the controller already signed',
          status: a.appointment.active ? { text: 'appointed', kind: 'ok' } : { text: 'revoked', kind: 'bad' },
          read: 'AppointmentRegistry.appointmentOf(' + a.appointment.companyId + ', ' + a.agentId + ')'
        });
      }
    });

    (state.instruments || []).forEach(function (i) {
      roles.push({
        kind: 'Instrument',
        label: '#' + i.instrumentId + ' · ' + i.kind,
        address: i.participant,
        instrument: i.kind + ' instrument, ' + i.status.toLowerCase() + ', accrued ' +
          U.units(i.accruedAmount) + ' ' + state.company.asset.symbol +
          (i.status === 'Terminated' ? '. Terminated, and the accrual is preserved' : ''),
        status: { text: i.status.toLowerCase(), kind: i.status === 'Active' ? 'ok' : 'neutral' },
        read: 'ParticipationRegistry.instrumentOf(' + i.instrumentId + ')'
      });
    });

    // v3 registers participants as entities, so the relationship is read rather than inferred from
    // which address an obligation happens to name.
    if ((state.participants || []).length) {
      state.participants.forEach(function (p) {
        roles.push({
          kind: 'Participant',
          label: '#' + p.participantId + ' · ' + (p.roleText || 'role ' + U.shortHash(p.role)),
          address: p.account,
          instrument: (p.roleText && p.roleText.indexOf(' ') === -1 && /^[a-z]+$/.test(p.roleText)
            ? U.escapeHtml(p.roleText) + ' · role <span class="mono">' + U.shortHash(p.role) + '</span>'
            : 'role <span class="mono">' + U.shortHash(p.role) + '</span>') +
            ' · registered ' + U.time(p.createdAt) +
            (p.terminatedAt > 0n ? ', terminated ' + U.time(p.terminatedAt) : '') +
            (p.consentRef && p.consentRef !== '0x' + '0'.repeat(64)
              ? '. Consent reference <span class="mono">' + U.shortHash(p.consentRef) + '</span>'
              : '. No consent reference recorded') +
            '. Private documents stay offchain; the chain holds the commitment.',
          status: { text: p.status.toLowerCase(), kind: p.status === 'Active' ? 'ok' : (p.status === 'Terminated' ? 'bad' : 'neutral') },
          read: 'ParticipantRegistry.participantOf(' + p.participantId + ')'
        });
      });
      return roles;
    }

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
          b.settled + ' settled. ' + (state.company.manifest.participationRegistry
            ? 'The typed instrument above names the same party; this row is what is owed.'
            : 'This deployment has no ParticipationRegistry, so the instrument is the obligation record, not a typed instrument.'),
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
    var appointed = state.agents.filter(function (a) { return a.appointment.companyId !== 0n; });
    if (!appointed.length) {
      html += U.empty('No agent is appointed to this company. Agent identities exist chain-wide, but ' +
        'none is bound to company ' + state.company.companyId + ', so no key can submit a settlement for it.');
    } else {
      appointed.forEach(function (a) {
        html += '<div style="margin-bottom:6px">' + U.pill(a.appointment.active ? 'appointed & active' : 'not active', a.appointment.active ? 'ok' : 'bad') + '</div>';
        html += U.row('Agent identity', '<span class="mono">#' + a.agentId + '</span>');
        html += U.row('Operator', U.addrLink(a.operator));
        html += U.row('Execution key', U.addrLink(a.appointment.executionKey));
        html += U.row('Appointed at', '<span class="mono">' + U.time(a.appointment.appointedAt) + '</span>');
        if (a.appointment.appointmentId !== null && a.appointment.appointmentId !== undefined) {
          html += U.row('Appointment', '<span class="mono">#' + a.appointment.appointmentId + '</span>' +
            (a.appointment.status ? ' ' + U.pill(a.appointment.status.toLowerCase(), a.appointment.status === 'Active' ? 'ok' : 'bad') : ''));
        }
        if (a.appointment.mandateId !== null && a.appointment.mandateId !== undefined) {
          html += U.row('Bound mandate', '<span class="mono">#' + a.appointment.mandateId + ' v' +
            a.appointment.mandateVersion + '</span> <span style="color:var(--dim)">— the mandate this key spends under, kept current by the registry</span>');
        }
        if (a.appointment.expiresAt !== null && a.appointment.expiresAt !== undefined) {
          html += U.row('Expires', a.appointment.expiresAt === 0n
            ? '<span style="color:var(--dim)">no expiry</span>'
            : '<span class="mono">' + U.time(a.appointment.expiresAt) + '</span>');
        }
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
      if (m.autonomousLimit || m.conditionalLimit) {
        html += U.row('Payee rule', state.company.manifest.executionModule
          ? 'autonomous spending requires a payee this company has already paid (<span class="mono">paidCount &gt; 0</span>)'
          : '');
        html += U.row('Autonomous up to', '<span class="mono">' + U.units(m.autonomousLimit) + ' ' +
          U.escapeHtml(co.asset.symbol) + '</span>' +
          (m.autonomousLimit === 0n ? ' <span style="color:var(--dim)">— no autonomous spending</span>' : ''));
        html += U.row('Conditional up to', '<span class="mono">' + U.units(m.conditionalLimit) + ' ' +
          U.escapeHtml(co.asset.symbol) + '</span>');
        html += U.row('Authority class at the cap', state.perTxClass && state.perTxClass !== 'None'
          ? U.pill(state.perTxClass.toLowerCase(), state.perTxClass === 'Autonomous' ? 'warn' : 'info')
          : (state.perTxClassReason
            ? '<span class="mono" style="color:var(--warn)">' + U.escapeHtml(state.perTxClassReason.name) +
              '(' + state.perTxClassReason.args.map(function (x) { return typeof x === 'bigint' ? x.toString() : x; }).join(', ') +
              ')</span> <span style="color:var(--dim)">(base units)</span>'
            : '<span style="color:var(--muted)">not classified</span>'));
      }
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

    if (state.companyStatus) {
      html += '<div class="note' + (state.companyStatus === 'Closed' ? ' bad' : (state.companyStatus === 'Suspended' ? ' warn' : '')) +
        '"><b>Company lifecycle:</b> <span class="mono">CompanyRegistry.statusOf(' + co.companyId + ')</span> returns ' +
        '<span class="mono">' + state.companyStatus + '</span>. Lifecycle and spending authority are separate: a ' +
        '<b>close</b> ends the company and refuses new payments and obligations while leaving every obligation, ' +
        'instrument and evidence record readable, and a <b>revoke</b> latches the mandate. A closed company that ' +
        'was never revoked still cannot pay.</div>';
    }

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
    if (state.company.manifest.governance) {
      html += '<div class="note warn" style="margin-bottom:0"><b>Revocation on v2.</b> The company still cannot ' +
        'be un-halted, but spending authority is no longer the same authority as governance: the founder can ' +
        'rotate control in two steps through <span class="mono">FounderGovernance</span>, and that acceptance ' +
        'bumps the control epoch, which invalidates every approval signed before it.</div>';
    }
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
