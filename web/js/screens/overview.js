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
      '</div></div>';

    html += '<div class="card"><h2>Container</h2>' +
      '<div style="margin-bottom:10px">' + statusPill + '</div>' +
      '<div>' +
      U.row('Treasury', U.addrLink(co.treasury)) +
      U.row('Execution module', U.addrLink(co.executionModule)) +
      U.row('Mandate', m ? ('#' + m.mandateId + ' v' + m.version) : 'none issued') +
      U.row('Halted', co.halted ? U.pill('yes', 'bad') : U.pill('no', 'ok')) +
      '</div></div>';

    html += '<div class="card"><h2>Treasury</h2>' +
      '<div class="big">' + U.formatUnits(co.balance, co.asset.decimals) + '<small>' + U.escapeHtml(co.asset.symbol) + '</small></div>' +
      '<div class="sub">' + U.shortAddress(co.treasury) + ' · ' +
      (state.headroom
        ? 'daily headroom ' + U.units(state.headroom.dailyRemaining) + ' ' + U.escapeHtml(co.asset.symbol)
        : 'no mandate to draw headroom from') + '</div>' +
      '<div style="margin-top:12px">' +
      U.row('Settled out', '<span class="mono">' + U.units(window.FiscChain.totalSettled(state).total) + ' ' + U.escapeHtml(co.asset.symbol) + '</span>') +
      U.row('Asset', U.addrLink(co.asset.address)) +
      '</div></div>';

    html += '<div class="card"><h2>Outstanding</h2>' +
      '<div class="big">' + U.formatUnits(open.total, co.asset.decimals) + '<small>' + U.escapeHtml(co.asset.symbol) + '</small></div>' +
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
