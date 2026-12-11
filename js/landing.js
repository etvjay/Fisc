/* The landing page's figures.
 *
 * Same read layer as the console: `FiscChain.loadState` for one company, the recorded attempt
 * hashes in config.js for refusals, and `MandateRegistry.previewConsume` for the gate behind a
 * refusal. Nothing on this page is a constant. If the chain cannot be read, every figure is
 * replaced by the sentence that says so — the page never falls back to a plausible-looking number.
 *
 * The page opens on the deployment recorded in config.js (v4) and on the company that carries a
 * refusal where a deployment names one, so `?deployment=v1|v3` still lands on their exhibit.
 */
(function () {
  'use strict';

  var C = window.FISC;
  var chain = window.FiscChain;
  var U = window.FiscUI;

  var params = new URLSearchParams(location.search);
  var companyId = Number(params.get('company') || C.exhibitCompany || C.defaultCompany);
  var consoleBase = 'console.html?deployment=' + encodeURIComponent(C.deployment) + '&company=' + companyId;

  function $(id) { return document.getElementById(id); }

  function setHtml(id, html) {
    var el = $(id);
    if (el) el.innerHTML = html;
  }

  function setText(id, text) {
    var el = $(id);
    if (el) el.textContent = text;
  }

  function esc(s) { return U.escapeHtml(s === null || s === undefined ? '' : String(s)); }

  function amt(value, asset) {
    if (value === null || value === undefined) return '—';
    return U.formatUnits(value, asset.decimals) + ' ' + asset.symbol;
  }

  function tx(hash) {
    return '<a class="mono" href="' + C.explorer + '/tx/' + hash + '" target="_blank" rel="noopener">' +
      U.shortHash(hash) + '</a>';
  }

  function addr(a) {
    return '<a class="mono" href="' + C.explorer + '/address/' + a + '" target="_blank" rel="noopener">' +
      U.shortAddress(a) + '</a>';
  }

  /* Every console link on the page names the deployment and company the page actually read, so a
   * reader who clicks through sees the company they were just shown. */
  function wireLinks() {
    var links = document.querySelectorAll('[data-console]');
    for (var i = 0; i < links.length; i++) {
      var hash = (links[i].getAttribute('href') || '').split('#')[1];
      links[i].setAttribute('href', consoleBase + (hash ? '#' + hash : ''));
    }
    var explorers = document.querySelectorAll('[data-explorer]');
    for (var j = 0; j < explorers.length; j++) explorers[j].setAttribute('href', C.explorer);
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

  // ---------------------------------------------------------------- the refusal

  /* The refusal exists in one of two shapes on chain, and they are not the same shape:
   *   - a `PaymentDenied` record: the module refused the spend and stored the refusal (status 1);
   *   - a status-0 transaction: the call reverted and the receipt carries a status and nothing else.
   * Either way the reason is a selector, and for a mandate refusal the selector the module names is
   * `MandateRefused(bytes4)`, a wrapper. The gate inside it is only readable by asking the mandate
   * the same question again — `previewConsume`, the read-only twin of `consume`. */
  function refusalFrom(state, attempts) {
    var denied = state.events.filter(function (e) { return e.name === 'PaymentDenied'; }).slice(-1)[0] || null;
    var reverted = attempts.filter(function (a) { return a.found && a.status === '0x0'; })[0] || null;
    var recorded = attempts.filter(function (a) { return a.found && a.call === 'recordDenial'; })[0] || null;
    return { denied: denied, attempt: reverted || recorded };
  }

  function gateName(selector) {
    if (!selector) return null;
    return chain.nameOfSelector(selector);
  }

  function obligationFor(state, id) {
    var found = null;
    state.obligations.forEach(function (o) { if (String(o.id) === String(id)) found = o; });
    return found;
  }

  /* One replay, against the chain as it is at this block. It answers a different question than the
   * record does — "would this spend pass now" — so when the state has moved it is shown saying so
   * rather than being printed as if it were the reason at the time. */
  function replaySpend(state, obligation) {
    if (!state.mandate || !obligation) return Promise.resolve(null);
    return chain.previewConsume({
      companyId: state.company.companyId,
      mandateId: state.mandate.mandateId,
      expectedVersion: state.mandate.version,
      asset: obligation.asset,
      amount: obligation.amount,
      recipient: obligation.beneficiary,
      category: obligation.category || ('0x' + '0'.repeat(64)),
      timestamp: state.chainTime
    }).catch(function () { return null; });
  }

  function renderRefusal(state, ref, replay) {
    var co = state.company;
    var sym = co.asset.symbol;
    var obId = ref.denied ? ref.denied.args.obligationId
      : (ref.attempt && ref.attempt.approval ? ref.attempt.approval.obligationId : null);
    var ob = obligationFor(state, obId);
    var asked = ob ? ob.amount : (ref.attempt && ref.attempt.approval ? ref.attempt.approval.amount : null);
    var payee = ob ? ob.beneficiary : (ref.attempt && ref.attempt.approval ? ref.attempt.approval.recipient : null);
    var cap = state.mandate ? state.mandate.perTxCap : null;
    var recordedSelector = ref.denied ? String(ref.denied.args.reason)
      : (ref.attempt && ref.attempt.reason ? String(ref.attempt.reason.raw || '').slice(0, 10) || null : null);
    var recordedGate = ref.attempt && ref.attempt.reason && ref.attempt.reason.name
      ? { name: ref.attempt.reason.name, selector: recordedSelector, signature: ref.attempt.reason.signature }
      : gateName(recordedSelector);
    var replayGate = replay && replay.code ? gateName(replay.code) : null;
    // The record's own selector is what fired. A live replay is only used to open a wrapper, or to
    // say in the receipt that the mandate's answer has changed since.
    var wrapped = recordedGate && recordedGate.name === 'MandateRefused';
    var gate = !wrapped && recordedGate && recordedGate.name !== 'unknown' ? recordedGate
      : (replayGate && replayGate.name !== 'unknown' ? replayGate : recordedGate);
    var moved = !wrapped && replayGate && recordedGate && replayGate.name !== recordedGate.name;

    setText('ex-company', String(co.companyId) + ' “' + (co.name || '') + '”');
    setText('ex-block', String(state.block));

    if (!ref.denied && !ref.attempt) {
      renderNoRefusal(state);
      return;
    }
    ref.gate = gate;

    ref.moved = !!moved;

    // ---- left: what the agent submitted
    setText('ask-obligation', ob ? '#' + ob.id + (ob.status ? ' · ' + ob.status : '') : (obId !== null ? '#' + obId : 'not read'));
    setHtml('ask-payee', payee ? addr(payee) : '—');
    setHtml('ask-amount', asked !== null && asked !== undefined ? amt(asked, co.asset) : '—');
    setHtml('ask-cap', cap !== null && cap !== undefined ? amt(cap, co.asset) : '—');

    var bar = $('ask-bar');
    if (bar && asked && cap !== null && cap !== undefined && Number(asked) > 0) {
      var pct = Math.min(100, Math.round((Number(cap) / Number(asked)) * 100));
      bar.hidden = false;
      var fill = $('capbar-fill');
      var over = $('capbar-over');
      var mark = $('capbar-mark');
      if (fill) fill.style.width = pct + '%';
      if (over) { over.style.left = pct + '%'; over.style.width = (100 - pct) + '%'; }
      if (mark) mark.style.left = 'calc(' + pct + '% - 1px)';
      setText('cap-label', 'cap ' + amt(cap, co.asset));
      setText('ask-label', 'asked ' + amt(asked, co.asset));
    }

    var multiple = asked && cap ? (Number(asked) / Number(cap)) : null;
    setHtml('ask-note',
      ob
        ? 'Obligation #' + esc(ob.id) + ' is <span class="mono">' + esc(amt(asked, co.asset)) + '</span>. The mandate this ' +
          'company works under allows <span class="mono">' + esc(amt(cap, co.asset)) + '</span> per transaction' +
          (multiple && multiple > 1 && gate && /CapExceeded/.test(gate.name) ? ' — one payment for the whole obligation asks for ' +
            (Math.round(multiple * 100) / 100) + '× the cap' : '') +
          '. The agent can read the mandate. It has no call that changes it.'
        : 'The amount the agent submitted, read from the transaction\u2019s own calldata.');

    // ---- right: what the contract did
    setHtml('did-gate', gate ? esc(gate.name) + (gate.selector ? ' <span style="color:var(--dim-ink)">' + esc(gate.selector) + '</span>' : '') : esc(recordedGate ? recordedGate.name : 'refused'));
    var steps = '';
    steps += step('no', '<b>The payment did not settle.</b> ' +
      (asked !== null && asked !== undefined ? esc(amt(asked, co.asset)) + ' did not move in that transaction.' : 'No money moved.'));
    if (recordedGate && recordedGate.name === 'MandateRefused') {
      steps += step('no', '<b>The record names only the envelope.</b> The module raised <span class="mono">MandateRefused(' +
        esc(recordedSelector) + ')</span>, which says a mandate refused and not which rule inside it.');
      steps += step(replayGate && replayGate.name !== 'MandateRefused' ? 'yes' : 'no',
        '<b>The gate, by replay.</b> The same spend asked of <span class="mono">previewConsume</span> at this block returns ' +
        (replayGate && replayGate.name !== 'MandateRefused'
          ? '<span class="mono">' + esc(replayGate.name) + '()</span>' + (replayGate.selector ? ' ' + esc(replayGate.selector) : '') + '.'
          : (replayGate ? '<span class="mono">' + esc(replayGate.name) + '</span> — the state has moved since the refusal, so this is the answer today, not the one at the time.' : 'nothing readable; the replay did not answer.')));
    } else if (recordedGate) {
      steps += step('no', '<b>The contract named the rule.</b> <span class="mono">' + esc(recordedGate.name) + '()</span>' +
        (recordedGate.selector ? ' ' + esc(recordedGate.selector) : '') + ' — read by replaying the same calldata through <span class="mono">eth_call</span>.');
    }
    if (ref.denied) {
      var ev = ref.denied.evidence;
      steps += step('yes', '<b>It was recorded as evidence.</b> Decision ' +
        esc(ev && ev.decision !== undefined ? decisionName(ev.decision) : 'denied') +
        ' at block ' + esc(ref.denied.block) + ', digest <span class="mono">' + esc(U.shortHash(ref.denied.args.approvalDigest)) + '</span>.');
    } else if (ref.attempt) {
      steps += step('yes', '<b>The refusal is the receipt.</b> The transaction was mined with status 0 at block ' +
        esc(ref.attempt.block) + '; a status-0 receipt carries no reason, which is why the name above is a replay.');
    }
    steps += settlementStep(state, ob);
    setHtml('did-steps', steps);

    setHtml('did-note', ref.denied
      ? 'The refusal is a stored record, not an error page. The module refused this spend, wrote why, and the obligation ' +
        'stayed payable in slices the cap allowed — which is what happened next.'
      : 'The transaction is on chain and it failed. Nothing was written into evidence by the module on this deployment; ' +
        'the hash is the whole record, and the reason is what the same call says when it is replayed.');

    // ---- the receipt
    var hash = ref.denied ? ref.denied.tx : (ref.attempt ? ref.attempt.hash : null);
    var block = ref.denied ? ref.denied.block : (ref.attempt ? ref.attempt.block : null);
    var status = ref.attempt && ref.attempt.status ? ref.attempt.status : (ref.denied ? '0x1' : null);
    setHtml('rc-tx', hash ? tx(hash) : '—');
    setHtml('rc-block', block !== null && block !== undefined
      ? esc(String(block)) + ' · status ' + (status === '0x0' ? '<span class="bad">0</span>' : status === '0x1' ? '1' : '—')
      : '—');
    setHtml('rc-said', ref.denied
      ? '<span class="mono">' + esc((recordedGate ? recordedGate.name : 'MandateRefused') + '(' + recordedSelector + ')') + '</span><br><span style="color:var(--dim-ink)">the envelope, not the gate</span>'
      : esc(recordedGate ? recordedGate.name + (recordedGate.selector ? ' ' + recordedGate.selector : '') : 'not read'));
    setHtml('rc-gate', replayGate
      ? '<span class="mono">' + esc(replayGate.name) + (replayGate.selector ? ' ' + replayGate.selector : '') + '</span><br>' +
        '<span style="color:var(--dim-ink)">previewConsume at block ' + esc(String(state.block)) +
        (moved ? ' — today\u2019s answer; the state has moved since this refusal' : '') + '</span>'
      : '<span style="color:var(--dim-ink)">the replay did not answer at this block</span>');

    var foot;
    if (status === '0x0') {
      foot = 'This receipt carries status <b>0</b> and nothing else: the call was mined and it failed, and the chain does ' +
        'not store why. The named error is the selector returned when the same calldata is replayed through ' +
        '<span class="mono">eth_call</span> at the block before it. That is the only way a reverting payment names its rule.';
    } else {
      foot = 'This receipt carries status <b>1</b> because it is the <span class="mono">recordDenial</span> transaction: ' +
        'it succeeded at recording the refusal. A receipt never carries a reason — what it carries here is ' +
        '<span class="mono">MandateRefused(bytes4)</span>, the envelope. The gate inside it, <span class="mono">' +
        esc(gate ? gate.name : '') + '</span>, is read by replaying the same spend through <span class="mono">eth_call</span> ' +
        '(<span class="mono">previewConsume</span>), and a payment that reverts outright carries status 0 and no name at all.';
    }
    setHtml('rc-foot', foot);
    setText('receipt-sub', 'one refused payment · read from chain ' + C.chainId + ' at block ' + state.block);
  }

  function step(kind, html) {
    return '<li><span class="tick ' + kind + '" aria-hidden="true">' + (kind === 'yes' ? '✓' : '✕') + '</span><span>' + html + '</span></li>';
  }

  function decisionName(d) {
    var n = Number(d);
    if (n === 1) return '1 (allowed)';
    if (n === 2) return '2 (denied)';
    return String(d);
  }

  /* What happened after the refusal is part of what the refusal means: the debt was still owed, so
   * it was settled in the largest slices the cap allowed. Counted from PaymentSettled, never from a
   * run log. */
  function settlementStep(state, ob) {
    var rows = state.events.filter(function (e) { return e.name === 'PaymentSettled'; });
    var asset = state.company.asset;
    var onRecord = ob ? ' Obligation #' + esc(ob.id) + ' is <b>' + esc(ob.status || 'read') + '</b>' +
      (ob.settledAmount !== undefined && ob.settledAmount !== null
        ? ': ' + esc(amt(ob.settledAmount, asset)) + ' of ' + esc(amt(ob.amount, asset)) + ' settled.'
        : ' on this record.') : '';
    if (!rows.length) return step('no', '<b>No settlement is recorded</b> for this company at this block.' + onRecord);
    var sum = 0n;
    rows.forEach(function (r) { sum += r.args.amount; });
    var uniform = rows.every(function (r) { return r.args.amount === rows[0].args.amount; });
    return step('yes', '<b>' + rows.length + ' payment' + (rows.length === 1 ? ' is' : 's are') + ' recorded</b> for ' +
      'this company, ' + (uniform && rows.length > 1
        ? 'each of ' + esc(amt(rows[0].args.amount, asset)) + ': ' + esc(amt(sum, asset)) + ' in total.'
        : 'totalling ' + esc(amt(sum, asset)) + '.') + onRecord);
  }

  function renderNoRefusal(state) {
    var co = state.company;
    setText('ex-company', String(co.companyId) + ' “' + (co.name || '') + '”');
    setText('ex-block', String(state.block));
    setText('ask-obligation', 'no refusal');
    setHtml('ask-payee', '—');
    setHtml('ask-amount', '—');
    setHtml('ask-cap', state.mandate ? amt(state.mandate.perTxCap, co.asset) : '—');
    setHtml('ask-note', 'This company has no refused payment recorded on this deployment, so this page shows none. ' +
      'A refusal is an event or a status-0 transaction; where neither exists, inventing one would be the one thing this ' +
      'page cannot do. The <span class="mono">?deployment=v1</span> and <span class="mono">?deployment=v3</span> records ' +
      'carry theirs.');
    setHtml('did-gate', 'no refusal recorded');
    setHtml('did-steps', step('no', '<b>Nothing to show.</b> The reads for a refusal came back empty for company ' +
      esc(co.companyId) + '.'));
    setHtml('did-note', 'The panels stay empty rather than describing a refusal that is not there.');
    setHtml('rc-tx', '—');
    setHtml('rc-block', '—');
    setHtml('rc-said', '—');
    setHtml('rc-gate', '—');
    setHtml('rc-foot', 'No receipt is shown because there is no refused transaction for this company.');
  }

  // ---------------------------------------------------------------- records

  function renderRecords(state, ref) {
    var co = state.company;
    var asset = co.asset;
    var settled = state.events.filter(function (e) { return e.name === 'PaymentSettled'; });
    var total = 0n;
    settled.forEach(function (e) { total += e.args.amount; });

    // 01 — the refusal
    if (ref.denied || ref.attempt) {
      var sel = ref.denied ? String(ref.denied.args.reason) : (ref.attempt.reason ? ref.attempt.reason.signature : null);
      var g = ref.gate || gateName(sel);
      var isWrapper = ref.gate ? false : (g && g.name === 'MandateRefused');
      var block = ref.denied ? ref.denied.block : ref.attempt.block;
      replaceCard(0, artifactCard('Refusal', 'A payment the contract would not make',
        esc(g ? g.name : 'refused'), 'bad',
        (isWrapper
          ? '<span class="mono">' + esc(sel) + '</span> is the wrapper: the mandate refused, and the gate inside it needs a replay to name.'
          : 'This is the gate, read by replaying the same calldata through <span class="mono">eth_call</span>.') +
        '<br><span class="mono">' + (ref.denied ? 'PaymentDenied' : 'status 0') + ' · block ' + esc(block) + '</span>',
        (ref.denied ? 'EvidenceRegistry · ' + esc(U.shortHash(ref.denied.args.approvalDigest)) :
          'Receipt · status ' + esc(ref.attempt.status)) + ' · ' +
        '<a href="' + C.explorer + '/tx/' + (ref.denied ? ref.denied.tx : ref.attempt.hash) + '" target="_blank" rel="noopener">open the transaction</a>'));
    } else {
      replaceCard(0, artifactCard('Refusal', 'No refusal is recorded for this company', 'none', 'neutral',
        'No <span class="mono">PaymentDenied</span> record and no status-0 attempt names this company, and none is invented.',
        'no refusal read · block ' + state.block));
    }

    // 02 — settlements
    if (settled.length) {
      var uniform = settled.every(function (s) { return s.args.amount === settled[0].args.amount; });
      replaceCard(1, artifactCard('Settlements', 'What the treasury actually paid',
        esc(U.formatUnits(total, asset.decimals)) + ' <small>' + esc(asset.symbol) + '</small>', 'ok',
        settled.length + ' payment' + (settled.length === 1 ? '' : 's') +
          (uniform && settled.length > 1 ? ', each of ' + esc(amt(settled[0].args.amount, asset)) + '.' : ' totalling ' + esc(amt(total, asset)) + '.') +
          ' Every one carried an approval signed by the controller.',
        'PaymentSettled × ' + settled.length + ' · blocks ' + esc(settled[0].block) + '–' + esc(settled[settled.length - 1].block)));
    } else {
      replaceCard(1, artifactCard('Settlements', 'This company has paid nothing yet', '0', 'neutral',
        'No <span class="mono">PaymentSettled</span> event names this company at this block.',
        'PaymentSettled · 0 rows · block ' + state.block));
    }

    // 03 — the mandate
    if (state.mandate) {
      var m = state.mandate;
      replaceCard(2, artifactCard('Mandate', 'The cap the agent works under',
        esc(U.formatUnits(m.perTxCap, asset.decimals)) + ' <small>' + esc(asset.symbol) + '</small>', 'neutral',
        'Per transaction. Daily ' + esc(amt(m.dailyCap, asset)) + ', monthly ' + esc(amt(m.monthlyCap, asset)) + '. ' +
        'Status <b>' + esc(m.status) + '</b>, issued under control epoch ' + esc(m.issuedAtControlVersion) + '.',
        'MandateRegistry.mandateOf(' + esc(m.mandateId) + ') · block ' + state.block));
    } else {
      replaceCard(2, artifactCard('Mandate', 'This company has no mandate', 'none', 'neutral',
        'Nothing can be paid through the execution module without one, so nothing is.',
        'MandateRegistry.currentMandateId(' + co.companyId + ') · block ' + state.block));
    }

    // 04 — control
    replaceCard(3, artifactCard('Control', 'Who can appoint, issue and revoke',
      addr(co.controller), 'neutral',
      'Held at control epoch ' + esc(co.controlVersion) + '. A change of control bumps the epoch, so every ' +
      'approval signed under an earlier one goes stale and the old controller cannot replay its signatures.',
      'CompanyRegistry.controllerOf(' + co.companyId + ') · block ' + state.block));

    // 05 — the kill switch
    replaceCard(4, artifactCard('Kill switch', co.halted ? 'This company is halted, permanently' : 'This company is not halted',
      co.halted ? 'halted' : 'not halted', co.halted ? 'bad' : 'ok',
      co.halted
        ? 'One call latched <span class="mono">isHalted</span> true. There is no un-halt: the treasury holds ' +
          esc(amt(co.balance, asset)) + ' that no path can move.'
        : 'One controller transaction latches the halt, advances the control epoch and makes every signed approval ' +
          'stale. It cannot be reversed by whoever holds the agent key.',
      'MandateRegistry.isHalted(' + co.companyId + ') · block ' + state.block));

    // 06 — schedules
    if (!state.schedulesSupported) {
      replaceCard(5, artifactCard('Schedule', 'This deployment has no schedules', 'n/a', 'neutral',
        'Recurring obligations arrive with v3. This record predates them, and the page will not show an empty ' +
        'schedule as if it were a read.',
        U.escapeHtml(C.label) + ' · ObligationManager.scheduleCount() reverted'));
    } else if (state.schedules.length) {
      var sc = state.schedules[0];
      replaceCard(5, artifactCard('Schedule', 'A debt that materialised itself',
        esc(U.formatUnits(sc.amount, asset.decimals)) + ' <small>' + esc(asset.symbol) + '</small>', 'neutral',
        'Every ' + Math.round(Number(sc.interval) / 3600) + ' hours, ' + esc(sc.runsRemaining === null ? 'no runs left' : sc.runsRemaining + (Number(sc.runsRemaining) === 1 ? ' run remaining' : ' runs remaining')) +
        '. A run creates an ordinary obligation and moves no money until that is approved and settled.' +
        (sc.lastRun ? ' The last run created obligation #' + esc(sc.lastRun.obligationId) + '.' : ''),
        'ObligationManager.scheduleOf(' + sc.id + ') · block ' + state.block));
    } else {
      replaceCard(5, artifactCard('Schedule', 'This company has no recurring schedule', 'none', 'neutral',
        'It owes what it was proposed and approved, and nothing more.',
        'ObligationManager.scheduleCount() · block ' + state.block));
    }

    $('artifacts').setAttribute('aria-busy', 'false');
    setHtml('artifacts-note', 'Six reads of ' + esc(C.label) + ', company ' + co.companyId + ' at block ' +
      state.block + '. Every value names the call it came from; they will change when the chain does.');
  }

  // ---------------------------------------------------------------- failure

  function failAll(reason) {
    var msg = 'not read: ' + reason;
    setText('ex-block', 'not read');
    setHtml('ask-note', 'The chain read did not complete, so nothing here is claimed. ' + esc(reason));
    setHtml('did-gate', 'not read');
    setHtml('did-steps', step('no', '<b>No figure on this page is claimed.</b> ' + esc(reason)));
    setHtml('did-note', 'The console will say the same thing rather than showing a stale number.');
    setHtml('rc-tx', '—');
    setHtml('rc-block', '—');
    setHtml('rc-said', '—');
    setHtml('rc-gate', '—');
    setHtml('rc-foot', 'No receipt is shown because the read failed.');
    var host = $('artifacts');
    if (host) {
      var cards = host.querySelectorAll('.artifact');
      for (var i = 0; i < cards.length; i++) {
        replaceCard(i, artifactCard('Not read', 'This record was not read', '—', 'neutral',
          'The deployment did not answer, so nothing is shown in its place.', msg));
      }
      host.setAttribute('aria-busy', 'false');
    }
    setHtml('artifacts-note', 'Every card above would name its own read; none could be made.');
    setText('foot-head', 'Chain read failed: ' + reason);
  }

  // ---------------------------------------------------------------- boot

  function boot() {
    wireLinks();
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
        var ref = refusalFrom(state, mine);
        var ob = ref.denied ? obligationFor(state, ref.denied.args.obligationId)
          : (ref.attempt && ref.attempt.approval ? obligationFor(state, ref.attempt.approval.obligationId) : null);
        return replaySpend(state, ob).then(function (replay) {
          renderRefusal(state, ref, replay);
          renderRecords(state, ref);
          setText('foot-head', 'Read at block ' + state.block + ' · ' + U.time(state.chainTime) + ' · ' +
            C.label + ', company ' + companyId + '.');
        });
      });
    }).catch(function (e) {
      failAll(e && e.message ? e.message : String(e));
    });
  }

  boot();
})();
