/* Screen 01 — Company overview.
 *
 * Answers one question: what is this company right now? Identity, container status, money, what is
 * owed, who may spend, and what has happened most recently. Each block on the page names the read
 * that produced it.
 */
(function () {
  'use strict';

  var U = window.FiscUI;

  function outstanding(state) {
    var open = state.obligations.filter(function (o) {
      return o.status === 'Approved' || o.status === 'Proposed' || o.status === 'Funded';
    });
    var total = open.reduce(function (sum, o) { return sum + o.amount; }, 0n);
    return { rows: open, total: total };
  }

  function activeAgents(state) {
    return state.agents.filter(function (a) { return a.appointment.active && a.appointment.companyId !== 0n; });
  }

  /* ------------------------------------------------------------------ change of control
   *
   * The acquisition record comes from the Company API's projection of AcquisitionManager. The panel
   * distinguishes the states that look alike but are not: no manager on this deployment, no API to
   * ask, and a manager that has recorded nothing. Only the last is a fact about the company.
   */
  var PHASE_KIND = {
    proposed: 'neutral', approved: 'warn', consideration: 'warn', reconciled: 'warn',
    frozen: 'warn', completed: 'ok', rejected: 'bad', cancelled: 'neutral', expired: 'bad'
  };

  function stamp(iso) {
    return iso ? U.escapeHtml(String(iso).replace('T', ' ').replace('Z', ' UTC')) : '—';
  }

  function consideration(a, state) {
    if (!a.considerationAsset || a.considerationAmount === null) return '—';
    if (String(a.considerationAsset).toLowerCase() === String(state.company.asset.address).toLowerCase()) {
      return U.formatUnits(a.considerationAmount, state.company.asset.decimals) + ' ' + U.escapeHtml(state.company.asset.symbol);
    }
    return '<span class="mono">' + U.escapeHtml(a.considerationAmount) + '</span> base units of ' + U.addrLink(a.considerationAsset);
  }

  function grantsTable(grants) {
    if (!grants || !grants.length) return U.row('Due diligence', 'no grant recorded');
    var rows = grants.map(function (g) {
      return '<tr><td>' + U.addrLink(g.grantee) + '</td>' +
        '<td class="mono">' + U.escapeHtml(String(g.scope)) + '</td>' +
        '<td>' + (g.status === 'granted' ? U.pill('granted', 'ok') : U.pill('revoked', 'bad')) + '</td>' +
        '<td class="mono">' + stamp(g.expiresAt) + '</td></tr>';
    }).join('');
    return '<div class="tbl-wrap"><table><thead><tr><th>Grantee</th><th>Scope</th><th>Status</th><th>Expires</th></tr></thead><tbody>' +
      rows + '</tbody></table></div>';
  }

  function acquisitionPanel(state) {
    var a = state.acquisition || { status: 'loading' };
    var html = '<div class="section-title">Change of control</div>';
    html += '<div class="card" id="acquisition">';

    if (a.status === 'loading') {
      html += '<p class="sk-line h1" aria-hidden="true"></p>' +
        '<p class="sk-line lede" aria-hidden="true"></p>' +
        '<p class="sk-line w70" aria-hidden="true"></p>' +
        '<p class="skeleton" style="margin-top:16px">Reading the acquisition record…</p>';
      return html + '</div>';
    }
    if (a.status === 'no-manager') {
      html += U.note('This deployment has no <span class="mono">AcquisitionManager</span> bound — the module ' +
        'arrived with v4. A change of control here would be a founder rotation with no acquisition record, ' +
        'and this panel will not pretend otherwise.');
      return html + '</div>';
    }
    if (a.status === 'no-api') {
      html += U.note('The acquisition record is served by the Company API, which is not configured. ' +
        'The chain read above cannot reconstruct a proposal from logs this console decodes, so this panel ' +
        'stays empty rather than guessing. Start <span class="mono">services/</span> and open this page with ' +
        '<span class="mono">?api=&lt;base&gt;</span>.');
      return html + '</div>';
    }
    if (a.status === 'error') {
      html += U.note('The Company API did not answer: ' + U.escapeHtml(String(a.reason)) + '. Nothing here is inferred.', 'bad');
      return html + '</div>';
    }

    var data = a.data || {};
    var live = data.live || null;
    var history = Array.isArray(data.acquisitions) ? data.acquisitions : [];
    var indexedAt = data.provenance && data.provenance.indexedThroughBlock;

    html += '<p class="sub">From the Company API projection of <span class="mono">AcquisitionManager</span>' +
      (indexedAt ? ', indexed through block <span class="mono">' + indexedAt + '</span>' : '') +
      '. The manager is the authority on a phase; this is what it recorded.</p>';

    if (!live && !history.length) {
      html += U.empty('No change of control has ever been proposed for this company.');
      return html + '</div>';
    }

    if (live) {
      html += '<div style="margin:10px 0">' + U.pill(live.phase, PHASE_KIND[live.phase] || 'neutral') +
        '<span class="sub" style="margin-left:8px">live · proposal #' + U.escapeHtml(String(live.proposalId)) +
        (live.expiresAt ? ' · expires ' + stamp(live.expiresAt) : '') + '</span></div>';
      html += '<div class="grid g2">';
      html += '<div>' +
        U.row('Proposer', live.proposer ? U.addrLink(live.proposer) : '—') +
        U.row('Acquirer', live.acquirer ? U.addrLink(live.acquirer) : '—') +
        U.row('Consideration', consideration(live, state)) +
        U.row('Terms', live.termsHash ? '<span class="mono">' + U.shortHash(live.termsHash) + '</span>' : '—') +
        '</div><div>' +
        U.row('Approved by', live.approver ? U.addrLink(live.approver) : 'not approved') +
        U.row('Approval epoch', live.approvalEpoch !== null ? '<span class="mono">' + U.escapeHtml(String(live.approvalEpoch)) + '</span>' : '—') +
        U.row('Open obligations at reconciliation', live.openObligations !== null ? U.escapeHtml(String(live.openObligations)) : 'not reconciled yet') +
        U.row('Frozen agents', live.agentCount !== null ? U.escapeHtml(String(live.agentCount)) : 'authorities not frozen yet') +
        '</div></div>';
      html += '<div class="section-title" style="margin-top:14px">Due diligence</div>';
      html += grantsTable(live.diligenceGrants);
    } else {
      html += U.note('No acquisition is live. The company is not inside a proposed change of control.');
    }

    var past = history.filter(function (h) { return h.terminal; });
    if (past.length) {
      html += '<div class="section-title" style="margin-top:14px">Recorded proposals</div>';
      html += '<div class="tbl-wrap"><table><thead><tr><th>Proposal</th><th>Outcome</th><th>Acquirer</th><th>Previous controller</th><th>Updated</th></tr></thead><tbody>';
      past.slice().reverse().forEach(function (h) {
        html += '<tr><td class="mono">#' + U.escapeHtml(String(h.proposalId)) + '</td>' +
          '<td>' + U.pill(h.phase, PHASE_KIND[h.phase] || 'neutral') + '</td>' +
          '<td>' + (h.acquirer ? U.addrLink(h.acquirer) : '—') + '</td>' +
          '<td>' + (h.previousController ? U.addrLink(h.previousController) : '—') + '</td>' +
          '<td class="mono">block ' + h.updatedBlock + '</td></tr>';
      });
      html += '</tbody></table></div>';
    }

    return html + '</div>';
  }

  function render(state, ctx) {
    var co = state.company;
    var m = state.mandate;
    var open = outstanding(state);
    var agents = activeAgents(state);
    var recent = state.events.slice(-7).reverse();

    var statusPill = co.halted
      ? U.pill('halted', 'bad')
      : m && m.status === 'Active'
        ? U.pill('operating', 'ok')
        : U.pill(m ? m.status.toLowerCase() : 'no mandate', 'warn');

    var html = '';

    html += '<h1>Company overview <span class="co">· ' + U.escapeHtml(co.name || ('company ' + co.companyId)) + '</span></h1>';
    html += '<p class="lede">One company onchain: its identity token, its isolated treasury, the agent appointed ' +
      'to spend from it, and the mandate that bounds that spending. Every figure here is a read.</p>';
    html += U.provenance(state);

    html += '<div class="grid g4">';

    html += '<div class="card"><h2>Identity</h2>' +
      '<div class="big">' + U.escapeHtml(co.name || '—') + '</div>' +
      '<div class="sub mono">companyId ' + co.companyId + ' · tokenId ' + co.tokenId + '</div>' +
      '<div style="margin-top:12px">' +
      U.row('NFT owner', U.addrLink(co.nftOwner)) +
      U.row('Controller', U.addrLink(co.controller)) +
      U.row('Control epoch', '<span class="mono">' + co.controlVersion + '</span>') +
      (state.companyStatus
        ? U.row('Lifecycle', U.pill(state.companyStatus.toLowerCase(), U.states().company[state.companyStatus] || 'neutral'))
        : '') +
      '</div>' +
      '<div class="sub" style="margin-top:10px">Non-transferable. This identity token is soulbound to its owner: ' +
      '<span class="mono">CompanyNFT</span> reverts every transfer with <span class="mono">CompanyNFTTransferDisabled</span>, ' +
      'so it cannot be sent and no screen offers to.</div></div>';

    html += '<div class="card"><h2>Container</h2>' +
      '<div style="margin-bottom:10px">' + statusPill + '</div>' +
      '<div>' +
      U.row('Treasury', U.addrLink(co.treasury)) +
      U.row('Execution module', U.addrLink(co.executionModule)) +
      U.row('Mandate', m ? ('#' + m.mandateId + ' v' + m.version) : 'none issued') +
      U.row('Halted', co.halted ? U.pill('yes', 'bad') : U.pill('no', 'ok')) +
      '</div></div>';

    html += '<div class="card"><h2>Treasury</h2>' +
      '<div class="big">' + U.money(co.balance, co.asset.decimals, co.asset.symbol) + '</div>' +
      '<div class="sub">' + U.shortAddress(co.treasury) + ' · ' +
      (state.headroom
        ? 'daily headroom ' + U.units(state.headroom.dailyRemaining) + ' ' + U.escapeHtml(co.asset.symbol)
        : 'no mandate to draw headroom from') + '</div>' +
      '<div style="margin-top:12px">' +
      U.row('Settled out', '<span class="mono">' + U.units(window.FiscChain.totalSettled(state).total) + ' ' + U.escapeHtml(co.asset.symbol) + '</span>') +
      U.row('Asset', U.addrLink(co.asset.address)) +
      '</div></div>';

    html += '<div class="card"><h2>Outstanding</h2>' +
      '<div class="big">' + U.money(open.total, co.asset.decimals, co.asset.symbol) + '</div>' +
      '<div class="sub">' + open.rows.length + ' obligation' + (open.rows.length === 1 ? '' : 's') + ' open and not settled</div>' +
      '<div style="margin-top:12px">' +
      U.row('Active agents', '<span class="mono">' + agents.length + '</span>') +
      U.row('Settled count', '<span class="mono">' + window.FiscChain.totalSettled(state).count + '</span>') +
      '</div></div>';

    html += '</div>';

    html += '<div class="section-title">Spending authority</div>';
    if (m) {
      html += '<div class="card tight"><div class="tbl-wrap"><table><thead><tr>' +
        '<th>Mandate</th><th>Status</th><th class="right">per transaction</th><th class="right">daily</th>' +
        '<th class="right">monthly</th><th class="right">valid until</th></tr></thead><tbody><tr>' +
        '<td class="mono">#' + m.mandateId + ' v' + m.version + '</td>' +
        '<td>' + U.pill(m.status, U.states().mandate[m.status]) + '</td>' +
        '<td class="right mono">' + U.units(m.perTxCap) + '</td>' +
        '<td class="right mono">' + U.units(m.dailyCap) + '</td>' +
        '<td class="right mono">' + U.units(m.monthlyCap) + '</td>' +
        '<td class="right mono">' + U.time(m.validUntil) + '</td>' +
        '</tr></tbody></table></div>' +
        (co.halted
          ? '<div class="note bad" style="margin-bottom:0">The mandate is <b>' + m.status.toLowerCase() +
            '</b> and the company is halted. The caps above are the caps that were granted; ' +
            '<span class="mono">MandateRegistry.isHalted(' + co.companyId + ')</span> is true, so the contract refuses every settlement regardless of headroom.</div>'
          : '') +
        '</div>';
    } else {
      html += '<div class="card tight">' + U.empty('No mandate has ever been issued for this company. ' +
        'Nothing can be spent until a controller signs one.') + '</div>';
    }

    html += '<div class="section-title">People and agents</div>';
    html += '<div class="card tight">';
    if (!agents.length) {
      html += U.empty('No agent is appointed to this company, so no execution key can submit a settlement.');
    } else {
      html += '<div class="tbl-wrap"><table><thead><tr><th>Agent</th><th>Operator</th><th>Execution key</th><th>Appointed</th><th></th></tr></thead><tbody>';
      agents.forEach(function (a) {
        html += '<tr><td class="mono">#' + a.agentId + '</td>' +
          '<td>' + U.addrLink(a.operator) + '</td>' +
          '<td>' + U.addrLink(a.appointment.executionKey) + '</td>' +
          '<td class="mono">' + U.time(a.appointment.appointedAt) + '</td>' +
          '<td>' + U.pill('active', 'ok') + '</td></tr>';
      });
      html += '</tbody></table></div>';
    }
    html += '</div>';

    html += acquisitionPanel(state);

    html += '<div class="section-title">Recent activity · <a href="#/activity">full timeline</a></div>';
    html += '<div class="card tight"><div class="timeline">';
    if (!recent.length) {
      html += U.empty('No events in the deployment window.');
    } else {
      recent.forEach(function (e) {
        html += window.FiscActivity.row(e, state);
      });
    }
    html += '</div></div>';

    return html;
  }

  window.FiscScreens = window.FiscScreens || {};
  window.FiscScreens.overview = { render: render };
})();
