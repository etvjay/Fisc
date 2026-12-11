/* Screen 07 — Recurring schedules.
 *
 * Every standing payment instruction this company has issued, the run that last materialised one, and
 * the obligation each run created. A schedule moves no money by itself: a run writes an ordinary
 * approved obligation, and that obligation still has to pass the mandate at payment time. The screen
 * says that where it would otherwise be easy to read a schedule as a standing authorisation.
 *
 * Three states that look alike are kept apart: a deployment whose ObligationManager predates
 * `createSchedule` (v1–v3), a company that has issued none, and a read that failed. The first two are
 * facts about different things and the third is not a fact at all.
 */
(function () {
  'use strict';

  var U = window.FiscUI;

  var STATUS_KIND = { Active: 'ok', Completed: 'info', Cancelled: 'bad', None: 'neutral' };

  /* intervals are offered in words, and the seconds are shown beside them so a reader can check the
   * arithmetic. A week is 604800 s, which is six digits — fine here, because this line carries no
   * token symbol and so no figure can be mistaken for an amount. */
  function intervalText(seconds) {
    var s = Number(seconds);
    if (!s) return '—';
    var units = [[31536000, 'year', 'years'], [2592000, '30-day month', '30-day months'],
      [604800, 'week', 'weeks'], [86400, 'day', 'days'], [3600, 'hour', 'hours'],
      [60, 'minute', 'minutes']];
    for (var i = 0; i < units.length; i++) {
      if (s % units[i][0] === 0) {
        var n = s / units[i][0];
        if (i === 3 && n === 1) return 'daily';
        if (i === 4 && n === 1) return 'hourly';
        return 'every ' + n + ' ' + (n === 1 ? units[i][1] : units[i][2]);
      }
    }
    return 'every ' + s + ' s';
  }

  /* The asset a schedule pays in, named only where it is the company's own asset. A schedule can
   * name any ERC-20, and this page reads decimals for one of them; anything else keeps its address
   * rather than borrow tUSD8's six. */
  function assetCell(s, state) {
    var own = state.company.asset;
    if (String(s.asset).toLowerCase() === String(own.address).toLowerCase()) {
      return '<span class="mono">' + U.escapeHtml(own.symbol) + '</span>' +
        '<div style="color:var(--dim);font-size:11px" class="mono">' + own.decimals + ' decimals</div>';
    }
    return U.addrLink(s.asset) + '<div style="color:var(--dim);font-size:11px">decimals not read</div>';
  }

  function amountCell(s, state) {
    var own = state.company.asset;
    if (String(s.asset).toLowerCase() === String(own.address).toLowerCase()) {
      return U.formatUnits(s.amount, own.decimals) + ' ' + U.escapeHtml(own.symbol);
    }
    return '<span class="mono">' + U.escapeHtml(String(s.amount)) + '</span>' +
      ' <span style="color:var(--dim)">base units</span>';
  }

  /* `nextRunAt` is the contract's answer: 0 means no run can ever be materialised again from this
   * schedule, which is a different statement from "the next one is due later". */
  function nextRunCell(s, state) {
    if (s.status !== 'Active') return '<span style="color:var(--dim)">not scheduled</span>';
    if (s.nextRunAt === null || s.nextRunAt === undefined) return '<span style="color:var(--dim)">not read</span>';
    if (s.nextRunAt === 0n) return '<span style="color:var(--warn)">no run remains</span>';
    return '<span class="mono">' + U.time(s.nextRunAt) + '</span>' +
      '<div style="color:var(--dim);font-size:11px">' + U.relative(s.nextRunAt, state.chainTime) + '</div>';
  }

  function runsCell(s) {
    var left = s.runsRemaining === null || s.runsRemaining === undefined
      ? '<span style="color:var(--dim)">not read</span>'
      : '<span class="mono">' + s.runsRemaining + '</span>';
    return left + '<div style="color:var(--dim);font-size:11px">of ' + s.maxRuns + ' authorised</div>';
  }

  /* The obligation the last run created, linked to the screen that lists it. `ScheduleRan` names the
   * obligation id itself, so this is a read of the record, not a guess at which debt came next. */
  function lastRunCell(s) {
    if (!s.lastRun) {
      return '<span style="color:var(--dim);font-size:12px">no run materialised yet</span>';
    }
    return '<a href="#/obligations">obligation #' + s.lastRun.obligationId + '</a>' +
      '<div style="color:var(--dim);font-size:11px">run ' + s.lastRun.runIndex + ' at block ' +
      s.lastRun.block + '</div>' +
      '<div style="font-size:11px">' + U.txLink(s.lastRun.tx) + '</div>';
  }

  function render(state) {
    var co = state.company;
    var rows = (state.schedules || []).slice().sort(function (a, b) { return Number(a.id - b.id); });

    var active = rows.filter(function (s) { return s.status === 'Active'; });
    var materialised = rows.reduce(function (n, s) { return n + (s.runsDone || 0); }, 0);

    var html = '';
    html += '<h1>Recurring schedules <span class="co">· ' + U.escapeHtml(co.name || '') + '</span></h1>';
    html += '<p class="lede">A schedule is a standing instruction, not a standing authorisation. Each run writes one ' +
      'ordinary approved obligation inside its interval, window, run cap and category budget, and moves no money by ' +
      'itself — that obligation still has to pass the mandate like any other.</p>';
    html += U.provenance(state);

    if (state.schedulesSupported === false) {
      html += '<div class="section-title">Schedules</div>';
      html += '<div class="card">' + U.empty('This deployment’s <span class="mono">ObligationManager</span> ' +
        'predates recurring schedules: <span class="mono">scheduleCount()</span> reverts, so no schedule can exist ' +
        'here and none is shown. Recurring schedules arrived with v4.') + '</div>';
      return html;
    }

    if (state.schedulesSupported === undefined || state.schedulesSupported === null) {
      html += '<div class="section-title">Schedules</div>';
      html += '<div class="card">' + U.note('The schedule reads did not answer, so no schedule is shown. This is a ' +
        'failed read, not a company with no schedules.', 'bad') + '</div>';
      return html;
    }

    var next = active.filter(function (s) { return s.nextRunAt && s.nextRunAt > 0n; })
      .sort(function (a, b) { return Number(a.nextRunAt - b.nextRunAt); })[0] || null;

    html += '<div class="grid g3">';
    html += '<div class="card"><h2>Active schedules</h2><div class="big">' + active.length + '</div>' +
      '<div class="sub">of ' + rows.length + ' issued by company ' + co.companyId + ', of ' +
      state.scheduleCount + ' on this deployment across all companies</div></div>';
    html += '<div class="card"><h2>Runs materialised</h2><div class="big">' + materialised + '</div>' +
      '<div class="sub">each one an obligation, read from the contract’s own <span class="mono">runsDone</span></div></div>';
    html += '<div class="card"><h2>Next run</h2>' +
      (next
        ? '<div class="big" style="font-size:26px">' + U.time(next.nextRunAt) + '</div>' +
          '<div class="sub">schedule #' + next.id + ' · ' + U.relative(next.nextRunAt, state.chainTime) +
          ', as <span class="mono">nextRunAt(' + next.id + ')</span> computes it</div>'
        : '<div class="big" style="font-size:26px">—</div>' +
          '<div class="sub">no active schedule has a run left to materialise</div>') +
      '</div>';
    html += '</div>';

    html += '<div class="section-title">Every schedule of this company</div>';
    html += '<div class="card tight">';
    if (!rows.length) {
      html += U.empty('No schedules have been issued for this company. A controller can create one with ' +
        '<span class="mono">ObligationManager.createSchedule</span>, and the first run it materialises will appear ' +
        'here as an obligation on the Obligations screen.');
    } else {
      html += '<div class="tbl-wrap"><table><thead><tr>' +
        '<th style="width:44px">id</th><th>recipient</th><th>asset</th><th class="right">amount</th>' +
        '<th>interval</th><th>next run</th><th>runs left</th><th>run count</th><th>status</th>' +
        '<th>last materialised obligation</th></tr></thead><tbody>';
      rows.forEach(function (s) {
        html += '<tr>' +
          '<td class="mono">' + s.id + '</td>' +
          '<td>' + U.addrLink(s.beneficiary) +
          (s.createdBy ? '<div style="color:var(--dim);font-size:11px">created by ' +
            U.addrLink(s.createdBy) + '</div>' : '') + '</td>' +
          '<td>' + assetCell(s, state) + '</td>' +
          '<td class="right mono">' + amountCell(s, state) + '</td>' +
          '<td>' + U.escapeHtml(intervalText(s.interval)) +
          '<div style="color:var(--dim);font-size:11px" class="mono">' + s.interval + ' s</div></td>' +
          '<td>' + nextRunCell(s, state) + '</td>' +
          '<td>' + runsCell(s) + '</td>' +
          '<td class="mono">' + s.runsDone + ' / ' + s.maxRuns + '</td>' +
          '<td>' + U.pill(s.status, STATUS_KIND[s.status] || 'neutral') + '</td>' +
          '<td>' + lastRunCell(s) + '</td>' +
          '</tr>';
      });
      html += '</tbody></table></div>';
    }
    html += '</div>';

    html += '<div class="note">Every figure here is a read. <b>runs left</b> and <b>next run</b> are ' +
      '<span class="mono">ObligationManager.runsRemaining</span> and <span class="mono">nextRunAt</span> asked of ' +
      'the contract at block ' + state.block + ', so "no run remains" is exactly the state a further ' +
      '<span class="mono">runSchedule</span> would revert <span class="mono">RunCapReached</span> or ' +
      '<span class="mono">ScheduleEnded</span> in. <b>run count</b> is the contract’s <span class="mono">runsDone</span>, ' +
      'which counts materialised obligations whether or not they were ever paid. <b>last materialised obligation</b> ' +
      'comes from the <span class="mono">ScheduleRan</span> event, which names the obligation the run created.</div>';

    return html;
  }

  window.FiscScreens = window.FiscScreens || {};
  window.FiscScreens.schedules = { render: render };
})();
