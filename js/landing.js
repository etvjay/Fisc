/* The landing page's figures.
 *
 * Same read layer as the console: `FiscChain.loadState` for the company named in the URL, and the
 * recorded attempt hashes in config.js for refusals. Nothing on this page is a constant. If the
 * chain cannot be read, every skeleton is replaced by the sentence that says so — the page never
 * falls back to a plausible-looking number.
 */
(function () {
  'use strict';

  var C = window.FISC;
  var chain = window.FiscChain;
  var U = window.FiscUI;

  var params = new URLSearchParams(location.search);
  var companyId = Number(params.get('company') || C.defaultCompany);
  var consoleBase = 'console.html?deployment=' + encodeURIComponent(C.deployment) + '&company=' + companyId;

  function $(id) { return document.getElementById(id); }

  function setValue(id, html, empty) {
    var el = $(id);
    if (!el) return;
    el.innerHTML = html;
    if (empty) el.closest('.stat').classList.add('is-empty');
  }

  function setRead(id, html) {
    var el = $(id);
    if (el) el.innerHTML = html;
  }

  function link(hash) {
    return '<a href="' + C.explorer + '/tx/' + hash + '" target="_blank" rel="noopener">' + U.shortHash(hash) + '</a>';
  }

  function replaceCard(index, html) {
    var host = $('artifacts');
    var cards = host ? host.querySelectorAll('.artifact') : [];
    if (!cards[index]) return;
    cards[index].outerHTML = html;
  }

  function artifactCard(kicker, title, value, valueClass, line, read) {
    return '<article class="card artifact">' +
      '<div class="artifact-top"><span class="artifact-kicker">' + kicker + '</span>' +
      '<span class="pill ' + (valueClass || 'neutral') + '">' + (valueClass === 'bad' ? 'refused' :
        valueClass === 'ok' ? 'recorded' : 'read') + '</span></div>' +
      '<h3>' + title + '</h3>' +
      '<p class="value ' + (valueClass || '') + '">' + value + '</p>' +
      '<p class="line">' + line + '</p>' +
      '<p class="read">' + read + '</p>' +
      '</article>';
  }

  function failAll(reason) {
    ['stat-treasury', 'stat-settled', 'stat-refused'].forEach(function (id) {
      setValue(id, '<span class="stat-value" style="font-size:var(--fs-20)">not read</span>', true);
    });
    setRead('stat-treasury-read', 'the treasury balance was not read: ' + U.escapeHtml(reason));
    setRead('stat-settled-read', 'the settlement count was not read: ' + U.escapeHtml(reason));
    setRead('stat-refused-read', 'the refusal count was not read: ' + U.escapeHtml(reason));
    var note = $('stats-note');
    if (note) note.innerHTML = '<b>The chain read did not complete, so no figure on this page is claimed.</b> ' +
      U.escapeHtml(reason) + '. The console will say the same thing rather than showing a stale number.';
    $('stats').setAttribute('aria-busy', 'false');
    var arts = $('artifacts');
    if (arts) {
      arts.querySelectorAll('.artifact').forEach(function (card, i) {
        replaceCard(i, artifactCard('Not read', 'This record was not read',
          '—', 'neutral', 'The deployment did not answer, so nothing is shown in its place.',
          'the read failed: ' + U.escapeHtml(reason)));
      });
      arts.setAttribute('aria-busy', 'false');
    }
    var an = $('artifacts-note');
    if (an) an.textContent = 'Every card above would name its own read; none could be made.';
    var head = $('foot-head');
    if (head) head.textContent = 'Chain read failed.';
  }

  function render(state, attempts) {
    var co = state.company;
    var settled = chain.totalSettled(state);
    /* A refusal reaches the chain in one of two shapes: a status-0 transaction the contract
     * reverted, or a PaymentDenied record the module stored through recordDenial. Both are
     * refusals; the count is the union of the two by transaction hash, so a denial recorded and
     * also read as an attempt is counted once. */
    var denialEvents = state.events.filter(function (e) { return e.name === 'PaymentDenied'; });
    var refusalTxs = {};
    attempts.forEach(function (a) {
      if (a.found && (a.status === '0x0' || a.call === 'recordDenial')) refusalTxs[a.hash] = true;
    });
    denialEvents.forEach(function (e) { refusalTxs[e.tx] = true; });
    var refusals = attempts.filter(function (a) { return a.found && refusalTxs[a.hash]; });

    setValue('stat-treasury', U.money(co.balance, co.asset.decimals, co.asset.symbol));
    setRead('stat-treasury-read', 'CompanyTreasury.balanceOf(' + U.shortAddress(co.treasury) + ') · block ' + state.block);

    setValue('stat-settled', settled.count
      ? '<span>' + settled.count + '</span> <small>' + U.formatUnits(settled.total, co.asset.decimals) + ' ' +
        U.escapeHtml(co.asset.symbol) + '</small>'
      : '0', settled.count === 0);
    if (settled.count === 0) {
      var cap = document.querySelector('#stat-settled').parentElement.querySelector('.stat-caption');
      if (cap) cap.textContent = 'No payment has settled from this company. The attempt below is the one the contract refused.';
    }
    setRead('stat-settled-read', settled.count + ' PaymentSettled event' + (settled.count === 1 ? '' : 's') +
      ' for company ' + co.companyId + ' · blocks ' + C.deployBlock + '–' + state.block);

    var refusalCount = Object.keys(refusalTxs).length;
    setValue('stat-refused', String(refusalCount), refusalCount === 0);
    setRead('stat-refused-read', refusalCount
      ? denialEvents.length + ' PaymentDenied record' + (denialEvents.length === 1 ? '' : 's') + ' + ' +
        (refusalCount - denialEvents.length) + ' status-0 transaction' + (refusalCount - denialEvents.length === 1 ? '' : 's') +
        ', re-read at block ' + state.block
      : 'no PaymentDenied record and no status-0 attempt names company ' + co.companyId);

    $('stats').setAttribute('aria-busy', 'false');
    var note = $('stats-note');
    if (note) {
      note.innerHTML = 'Read from chain ' + C.chainId + ' at block <span class="mono">' + state.block + '</span> · ' +
        'chain time ' + U.time(state.chainTime) + ' · ' + U.escapeHtml(C.label) + ', company ' + co.companyId +
        ' “' + U.escapeHtml(co.name || '') + '” · <a href="' + consoleBase + '#/overview">the same company in the console</a>';
    }

    // ---- artifact cards, from the same read ------------------------------------------------
    var refund = refusals.slice().sort(function (a, b) { return (b.block || 0) - (a.block || 0); })[0];
    var latestDenial = denialEvents.slice(-1)[0];
    if (!refund && latestDenial) {
      // The module stored the refusal itself; there is no reverted transaction to replay, so the
      // gate named is the selector in the module's own record.
      var gate = window.FiscChain.nameOfSelector(latestDenial.args.reason);
      var ob = state.obligations.filter(function (o) { return String(o.id) === String(latestDenial.args.obligationId); })[0];
      replaceCard(0, artifactCard('Refusal', 'A payment the contract would not make',
        gate.name, 'bad',
        (ob ? 'Attempted ' + U.formatUnits(ob.amount, co.asset.decimals) + ' ' + co.asset.symbol + ' for obligation #' +
          ob.id + '. ' : '') +
        'The module refused it and stored the refusal through <span class="mono">recordDenial</span>; the gate named ' +
        'above is the selector in that <span class="mono">PaymentDenied</span> record.' +
        '<br><span class="mono">tx ' + link(latestDenial.tx) + ' · block ' + latestDenial.block + '</span>',
        'PaymentDenied · block ' + latestDenial.block + ' · ' +
        '<a href="' + C.explorer + '/tx/' + latestDenial.tx + '" target="_blank" rel="noopener">open the transaction</a>'));
    } else if (!refund) {
      replaceCard(0, artifactCard('Refusal', 'No refusal is recorded for this company',
        'none', 'neutral',
        'This console reads refusals from the recorded attempt hashes in <span class="mono">web/js/config.js</span> ' +
        'and from <span class="mono">PaymentDenied</span> records. For this company there is neither, and none is invented.',
        'no status-0 attempt names company ' + co.companyId + ' · block ' + state.block));
    } else {
      var reason = refund.reason;
      // A refusal the module stored itself arrives as a status-1 recordDenial transaction, so it has
      // no revert to replay. Its reason is the selector in the PaymentDenied row for that tx.
      var denialEvent = state.events.filter(function (e) {
        return e.name === 'PaymentDenied' && e.tx === refund.hash;
      })[0];
      var recorded = refund.call === 'recordDenial';
      var name = recorded
        ? (denialEvent ? window.FiscChain.nameOfSelector(denialEvent.args.reason).name : null)
        : (reason ? (reason.signature ? reason.name : (reason.name === 'unknown' ? 'an unknown selector' : reason.name)) : null);
      var args = !recorded && reason && reason.args && reason.args.length
        ? '(' + reason.args.map(function (x) { return typeof x === 'bigint' ? x.toString() : x; }).join(', ') + ')'
        : '';
      var attempted = refund.approval && refund.approval.amount !== undefined
        ? U.formatUnits(refund.approval.amount, co.asset.decimals) + ' ' + co.asset.symbol
        : 'an unread amount';
      var over = null;
      var a = reason && reason.args ? reason.args : [];
      if (name === 'PerTxCapExceeded' && a.length >= 2) {
        over = U.formatUnits(a[0], co.asset.decimals) + ' ' + co.asset.symbol + ' against a ' +
          U.formatUnits(a[1], co.asset.decimals) + ' ' + co.asset.symbol + ' per-transaction cap';
      } else if (name === 'DailyCapExceeded' && a.length >= 2) {
        over = 'a projected daily spend of ' + U.formatUnits(a[0], co.asset.decimals) + ' ' + co.asset.symbol +
          ' against a ' + U.formatUnits(a[1], co.asset.decimals) + ' ' + co.asset.symbol + ' daily cap';
      } else if (name === 'MonthlyCapExceeded' && a.length >= 2) {
        over = 'a projected monthly spend of ' + U.formatUnits(a[0], co.asset.decimals) + ' ' + co.asset.symbol +
          ' against a ' + U.formatUnits(a[1], co.asset.decimals) + ' ' + co.asset.symbol + ' monthly cap';
      }
      replaceCard(0, artifactCard('Refusal', 'A payment the contract would not make',
        name ? name + args : (recorded ? 'refused and recorded' : 'refused (status 0)'), 'bad',
        (over ? 'Attempted ' + over + '. ' : 'Attempted ' + attempted + '. ') +
        (recorded
          ? 'The module refused it and stored the refusal itself through <span class="mono">recordDenial</span>; ' +
            'the gate named above is the selector in that <span class="mono">PaymentDenied</span> record.'
          : 'The transaction is status 0 on chain; the name and arguments above are the contract’s own revert, ' +
            'replayed against the state at the block it executed in.') +
        '<br><span class="mono">tx ' + link(refund.hash) + ' · block ' + refund.block + '</span>' +
        (args ? '<br><span class="mono">arguments are base units, as the contract emitted them</span>' : ''),
        'ExecutionModule · attempt re-read from ' + U.shortHash(refund.hash) + ' · ' +
        '<a href="' + C.explorer + '/tx/' + refund.hash + '" target="_blank" rel="noopener">open the transaction</a>'));
    }

    var settlement = state.allEvents.filter(function (e) {
      return e.name === 'PaymentSettled' && String(e.args.companyId) === String(co.companyId);
    }).slice(-1)[0];
    if (!settlement) {
      replaceCard(1, artifactCard('Settlement', 'No settlement has been made by this company',
        'none', 'neutral', 'No <span class="mono">PaymentSettled</span> event names this company, so there is no digest to show.',
        'PaymentSettled · blocks ' + C.deployBlock + '–' + state.block));
    } else {
      replaceCard(1, artifactCard('Settlement', 'A payment that settled, with its digest',
        U.formatUnits(settlement.args.amount, co.asset.decimals) + ' ' + co.asset.symbol, 'ok',
        'The execution module verified this EIP-712 digest before the treasury paid: ' +
        '<span class="mono">' + settlement.args.approvalDigest + '</span>' +
        '<br><span class="mono">tx ' + link(settlement.tx) + ' · block ' + settlement.block + '</span>',
        'PaymentSettled for obligation #' + settlement.args.obligationId + ' · block ' + settlement.block));
    }

    var m = state.mandate;
    if (!m) {
      replaceCard(2, artifactCard('Mandate', 'This company has no mandate',
        'none', 'neutral',
        'No mandate has been issued, so nothing can be spent from its treasury. The caps do not exist yet — ' +
        'they are not infinite, they are absent.',
        'MandateRegistry.currentMandateId(' + co.companyId + ') is 0 · block ' + state.block));
    } else {
      replaceCard(2, artifactCard('Mandate', 'The caps the contract enforces',
        U.formatUnits(m.perTxCap, co.asset.decimals) + ' ' + co.asset.symbol + ' per transaction', 'neutral',
        'Daily ' + U.formatUnits(m.dailyCap, co.asset.decimals) + ' ' + co.asset.symbol + ' · monthly ' +
        U.formatUnits(m.monthlyCap, co.asset.decimals) + ' ' + co.asset.symbol + ' · status ' +
        U.escapeHtml(m.status) + '<br><span class="mono">mandate #' + m.mandateId + ' v' + m.version + '</span>',
        'MandateRegistry.mandateOf(' + m.mandateId + ') · block ' + state.block));
    }

    var agent = (state.agents || []).filter(function (a) { return a.appointment.companyId !== 0n; })[0];
    if (!agent) {
      replaceCard(3, artifactCard('Execution key', 'No execution key is appointed',
        'none', 'neutral',
        'No agent is bound to this company, so no key can submit a settlement for it. Authority is absent, not delegated to everyone.',
        'AppointmentRegistry.agentOfKey(' + co.companyId + ', …) · block ' + state.block));
    } else {
      replaceCard(3, artifactCard('Execution key', 'The key that may submit — and only submit',
        U.shortAddress(agent.appointment.executionKey), 'neutral',
        'Agent #' + agent.agentId + ', operated by ' + U.shortAddress(agent.operator) + '. It can submit a payment ' +
        'the controller already signed; it cannot choose the amount.' +
        '<br><span class="mono">appointed ' + U.time(agent.appointment.appointedAt) + '</span>',
        'AppointmentRegistry.appointmentOf(' + co.companyId + ', ' + agent.agentId + ') · block ' + state.block));
    }

    replaceCard(4, artifactCard('Kill switch', co.halted ? 'This company is halted, permanently' : 'This company can still be halted',
      co.halted ? 'halted' : 'not halted', co.halted ? 'bad' : 'ok',
      co.halted
        ? 'One call latched <span class="mono">isHalted</span> true. There is no un-halt: the treasury holds ' +
          U.formatUnits(co.balance, co.asset.decimals) + ' ' + co.asset.symbol + ' that no path can move.'
        : 'A single controller transaction latches the halt, advances the control epoch and makes every signed ' +
          'approval stale. It cannot be reversed by whoever holds the agent key.',
      'MandateRegistry.isHalted(' + co.companyId + ') · block ' + state.block));

    // The acquisition manager arrives with v4; the landing page states the deployment it is reading
    // rather than reaching for a record this deployment does not carry.
    if (!C.contracts || !C.contracts.AcquisitionManager) {
      replaceCard(5, artifactCard('Acquisition', 'Change of control needs a module this deployment does not carry',
        'n/a', 'neutral',
        'The <span class="mono">AcquisitionManager</span> arrives with v4. On this deployment a change of control ' +
        'is a founder rotation with no acquisition record, and this card will not pretend otherwise.',
        'web/js/config.js · ' + U.escapeHtml(C.label) + ' has no AcquisitionManager address'));
    } else {
      replaceCard(5, artifactCard('Acquisition', 'The acquisition record needs the Company API',
        'not configured', 'neutral',
        'A deal is projected by the Company API, which this static page does not run. The console renders the ' +
        'proposal, its four nothing-states, and the diligence grants when it is pointed at one.',
        'services/ · GET /companies/' + co.companyId + '/acquisitions'));
    }

    $('artifacts').setAttribute('aria-busy', 'false');
    var an = $('artifacts-note');
    if (an) {
      an.innerHTML = 'Cards 01–05 are reads of ' + U.escapeHtml(C.label) + ', company ' + co.companyId +
        ' at block ' + state.block + '. They will change when the chain does; they are not a screenshot.';
    }
    var head = $('foot-head');
    if (head) head.textContent = 'Read at block ' + state.block + ' · ' + U.time(state.chainTime) + '.';
  }

  function boot() {
    if (!Number.isInteger(companyId) || companyId < 1) {
      failAll('“' + params.get('company') + '” is not a company id');
      return;
    }
    chain.loadState(companyId).then(function (state) {
      var hashes = (C.candidateAttempts || []).slice();
      state.allEvents.forEach(function (e) {
        if (e.name === 'PaymentSettled' && hashes.indexOf(e.tx) === -1) hashes.push(e.tx);
      });
      return Promise.all(hashes.map(function (h) {
        return chain.readAttempt(h).catch(function () { return { hash: h, found: false }; });
      })).then(function (list) {
        var mine = list.filter(function (a) {
          return a.approval && String(a.approval.companyId) === String(state.company.companyId);
        }).sort(function (a, b) { return (a.block || 0) - (b.block || 0); });
        render(state, mine);
      });
    }).catch(function (e) {
      failAll(e.message || String(e));
    });
  }

  boot();
})();
