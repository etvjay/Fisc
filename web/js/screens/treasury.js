/* Screen 03 — Treasury.
 *
 * The balance and the four caps that bound what can leave it, with the headroom for the current UTC
 * window computed by the contract itself rather than by this page.
 */
(function () {
  'use strict';

  var U = window.FiscUI;

  function render(state) {
    var co = state.company;
    var m = state.mandate;
    var settled = window.FiscChain.totalSettled(state);
    var window_ = U.utcWindow(state.chainTime);
    var sym = U.escapeHtml(co.asset.symbol);

    var html = '';
    html += '<h1>Treasury <span class="co">· ' + U.escapeHtml(co.name || '') + '</span></h1>';
    html += '<p class="lede">One ERC-20 balance whose only outflow is <span class="mono">execute()</span>, callable ' +
      'solely by this company’s execution module. There is no owner, no sweep and no arbitrary call: what the ' +
      'treasury cannot do is as much of the design as what it can.</p>';
    html += U.provenance(state);

    html += '<div class="grid g3">';
    html += '<div class="card"><h2>Balance</h2>' +
      '<div class="big">' + U.formatUnits(co.balance, co.asset.decimals) + '<small>' + sym + '</small></div>' +
      '<div class="sub mono">' + co.asset.address + '</div>' +
      '<div style="margin-top:12px">' +
      U.row('Treasury', U.addrLink(co.treasury)) +
      U.row('Decimals', '<span class="mono">' + co.asset.decimals + '</span>') +
      '</div></div>';

    html += '<div class="card"><h2>Settled out of this treasury</h2>' +
      '<div class="big">' + U.formatUnits(settled.total, co.asset.decimals) + '<small>' + sym + '</small></div>' +
      '<div class="sub">' + settled.count + ' settlement' + (settled.count === 1 ? '' : 's') +
      ' read from <span class="mono">PaymentSettled</span> events for company ' + co.companyId + '</div>' +
      '<div style="margin-top:12px">' +
      U.row('Inflow', 'not modelled — the treasury never reads its own funding history') +
      '</div></div>';

    html += '<div class="card"><h2>Spend this window</h2>';
    if (m) {
      html += '<div class="big">' + U.formatUnits(m.spend.daySpent, co.asset.decimals) + '<small>' + sym + ' today</small></div>' +
        '<div class="sub">UTC day ' + window_.day + ' · month ' + window_.month + '</div>' +
        '<div style="margin-top:12px">' +
        U.row('Month to date', '<span class="mono">' + U.units(m.spend.monthSpent) + ' ' + sym + '</span>') +
        U.row('Counter window', '<span class="mono">day ' + m.spend.dayIndex + ' · month ' + m.spend.monthIndex + '</span>') +
        '</div>';
    } else {
      html += U.empty('No mandate, so there is no window to spend inside.');
    }
    html += '</div>';
    html += '</div>';

    html += '<div class="section-title">Cap headroom for the current UTC window</div>';
    if (m && state.headroom) {
      var dailyPct = m.dailyCap > 0n ? Number(state.headroom.dailyRemaining * 10000n / m.dailyCap) / 100 : 0;
      var monthlyPct = m.monthlyCap > 0n ? Number(state.headroom.monthlyRemaining * 10000n / m.monthlyCap) / 100 : 0;
      html += '<div class="card">';
      html += '<div class="grid g3">';
      html += bar('Per transaction', m.perTxCap, m.perTxCap, sym, 'a single payment is capped here, not drawn down');
      html += bar('Daily · ' + window_.day, state.headroom.dailyRemaining, m.dailyCap, sym, dailyPct.toFixed(2) + '% of the daily cap remains');
      html += bar('Monthly · ' + window_.month, state.headroom.monthlyRemaining, m.monthlyCap, sym, monthlyPct.toFixed(2) + '% of the monthly cap remains');
      html += '</div>';
      if (m.autonomousLimit || m.conditionalLimit) {
        html += '<div class="note" style="margin-bottom:0"><b>Authority classes on this mandate:</b> up to ' +
          U.units(m.autonomousLimit) + ' ' + sym + ' the agent may sign for itself, up to ' +
          U.units(m.conditionalLimit) + ' ' + sym + ' needs the controller, and above that a payment also needs ' +
          'to have been proposed by the controller. The contract decides the class at settlement; the Obligations ' +
          'screen shows the class it would assign to each open obligation right now.</div>';
      }
      html += '<div class="note" style="margin-bottom:0">Read from <span class="mono">MandateRegistry.headroom(' +
        co.companyId + ', ' + m.mandateId + ', ' + state.chainTime + ')</span> at block ' + state.block +
        ' — the contract computed these, the page only formatted them. Counters are keyed by (company, asset, window), ' +
        'not by mandate id, so revising the mandate or re-appointing does not reset spend.</div>';
      if (co.halted) {
        html += '<div class="note bad" style="margin-bottom:0">Headroom is not permission. The company is halted, so ' +
          'every settlement reverts before the caps are consulted.</div>';
      }
      html += '</div>';
    } else if (m) {
      html += '<div class="card">' + U.empty('The headroom read did not answer, so no figure is shown.') + '</div>';
    } else {
      html += '<div class="card">' + U.empty('No mandate, no headroom.') + '</div>';
    }

    html += '<div class="section-title">Settlements out of this treasury</div>';
    var payments = state.allEvents.filter(function (e) {
      return e.name === 'PaymentSettled' && String(e.args.companyId) === String(co.companyId);
    });
    html += '<div class="card tight">';
    if (!payments.length) {
      html += U.empty('Nothing has been paid out of this treasury.');
    } else {
      html += '<div class="tbl-wrap"><table><thead><tr><th>obligation</th><th>recipient</th><th class="right">amount</th>' +
        '<th>mandate</th><th class="right">nonce</th><th>transaction</th></tr></thead><tbody>';
      payments.forEach(function (p) {
        html += '<tr>' +
          '<td class="mono">#' + p.args.obligationId + '</td>' +
          '<td>' + U.addrLink(p.args.recipient) + '</td>' +
          '<td class="right mono">' + U.units(p.args.amount) + ' ' + sym + '</td>' +
          '<td class="mono">#' + p.args.mandateId + ' v' + p.args.mandateVersion + '</td>' +
          '<td class="right mono">' + p.args.nonce + '</td>' +
          '<td>' + U.txLink(p.tx) + '</td>' +
          '</tr>';
      });
      html += '</tbody></table></div>';
    }
    html += '</div>';

    return html;
  }

  function bar(label, value, cap, sym, caption) {
    var pct = cap > 0n ? Number((value > cap ? cap : value) * 10000n / cap) / 100 : 0;
    return '<div><div style="color:var(--muted);font-size:11.5px;text-transform:uppercase;letter-spacing:.07em;font-weight:620">' +
      label + '</div>' +
      '<div class="big" style="font-size:26px;margin-top:6px">' + U.units(value) + '<small>' + sym + '</small></div>' +
      '<div class="sub">' + caption + '</div>' +
      '<div style="height:5px;border-radius:3px;background:var(--line);margin-top:10px;overflow:hidden">' +
      '<div style="height:100%;width:' + pct + '%;background:var(--accent)"></div></div></div>';
  }

  window.FiscScreens = window.FiscScreens || {};
  window.FiscScreens.treasury = { render: render };
})();
