/* Formatting and the small render helpers shared by every screen.
 *
 * The rule this file enforces: a number is rendered from a bigint and a decimals count, never from
 * a float that has already lost precision, and a rendered value can always name the block it came from.
 */
(function () {
  'use strict';

  function formatUnits(value, decimals) {
    if (value === null || value === undefined) return '—';
    var v = BigInt(value);
    var neg = v < 0n;
    if (neg) v = -v;
    var base = 10n ** BigInt(decimals);
    var whole = v / base;
    var frac = v % base;
    var fracStr = frac.toString().padStart(decimals, '0').replace(/0+$/, '');
    var out = fracStr.length ? whole.toString() + '.' + fracStr : whole.toString();
    return (neg ? '-' : '') + out;
  }

  function amount(value, state) {
    return formatUnits(value, state.company.asset.decimals) + ' ' + state.company.asset.symbol;
  }

  /**
   * A headline token figure. The space between the number and the symbol is part of this
   * formatter, not of each call site: the `.big` components used to put the number in a text
   * node and the symbol in a `<small>`, which rendered `0.1tUSD8` — a reader had to parse it.
   * A figure with a symbol can only leave here as `0.1 tUSD8`.
   */
  function money(value, decimals, symbol, suffix) {
    return formatUnits(value, decimals) + ' <small>' + escapeHtml(symbol) + (suffix ? ' ' + escapeHtml(suffix) : '') + '</small>';
  }

  /** The same shape when the number is already formatted (e.g. a base-unit-derived string). */
  function moneyText(text, symbol) {
    return text + ' <small>' + escapeHtml(symbol) + '</small>';
  }

  function units(value) {
    return formatUnits(value, 6);
  }

  function shortAddress(a) {
    if (!a) return '—';
    return a.slice(0, 6) + '…' + a.slice(-4);
  }

  function shortHash(h) {
    if (!h) return '—';
    return h.slice(0, 10) + '…' + h.slice(-6);
  }

  function copyable(text, display) {
    return '<span class="mono copy" data-copy="' + text + '" title="' + text + '">' + (display || render(text)) + '</span>';
  }

  function render(hash) {
    return hash.length > 14 ? hash.slice(0, 6) + '…' + hash.slice(-4) : hash;
  }

  function time(unix) {
    if (unix === null || unix === undefined) return '—';
    var n = Number(unix);
    if (!n) return '—';
    return new Date(n * 1000).toISOString().replace('T', ' ').replace('.000Z', ' UTC');
  }

  function date(unix) {
    if (!unix) return '—';
    return new Date(Number(unix) * 1000).toISOString().slice(0, 10);
  }

  function relative(unix, nowSec) {
    if (!unix) return '—';
    var delta = Number(nowSec) - Number(unix);
    var future = delta < 0;
    delta = Math.abs(delta);
    var units = [[31536000, 'y'], [2592000, 'mo'], [86400, 'd'], [3600, 'h'], [60, 'm'], [1, 's']];
    for (var i = 0; i < units.length; i++) {
      if (delta >= units[i][0]) {
        var n = Math.floor(delta / units[i][0]);
        return future ? 'in ' + n + units[i][1] : n + units[i][1] + ' ago';
      }
    }
    return 'now';
  }

  function utcWindow(chainTime) {
    var t = Number(chainTime);
    var day = new Date(t * 1000).toISOString().slice(0, 10);
    var month = day.slice(0, 7);
    return { day: day, month: month, dayIndex: Math.floor(t / 86400) };
  }

  function txLink(hash) {
    return '<a class="mono" href="' + window.FISC.explorer + '/tx/' + hash + '" target="_blank" rel="noopener">' +
      shortHash(hash) + '</a>';
  }

  function addrLink(address) {
    return '<a class="mono" href="' + window.FISC.explorer + '/address/' + address + '" target="_blank" rel="noopener">' +
      shortAddress(address) + '</a>';
  }

  function pill(text, kind) {
    return '<span class="pill ' + (kind || 'neutral') + '">' + text + '</span>';
  }

  function row(k, v) {
    return '<div class="kv"><span class="k">' + k + '</span><span class="v">' + v + '</span></div>';
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function provenance(state, extra) {
    var html = 'read from chain 44005 at block <span class="mono">' + state.block + '</span> · chain time ' +
      time(state.chainTime);
    if (extra) html += ' · ' + extra;
    if (state.api) {
      var role = state.api.access && state.api.access.role
        ? ' as ' + escapeHtml(String(state.api.access.role))
        : '';
      html += ' · ' + (state.api.ok
        ? 'Company API agreed with chain on controlVersion, treasury and ' + state.api.activity.matched +
          ' event timestamps' + role
        : 'no Company API used: reading chain directly (' + escapeHtml(state.api.reason) + ')');
    }
    return '<div class="provenance">' + html + '</div>';
  }

  function states() {
    var ST = {
      mandate: { Active: 'ok', Revoked: 'bad', Suspended: 'warn', Superseded: 'neutral', None: 'neutral' },
      obligation: { Settled: 'ok', Funded: 'ok', Approved: 'warn', Proposed: 'neutral', Cancelled: 'neutral', None: 'neutral' },
      participant: { Active: 'ok', Terminated: 'bad', Suspended: 'warn', Proposed: 'neutral', None: 'neutral' },
      company: { Active: 'ok', Closed: 'bad', Suspended: 'warn', Created: 'neutral', None: 'neutral' },
      appointment: { Active: 'ok', Revoked: 'bad', Expired: 'bad', Suspended: 'warn', Pending: 'neutral', None: 'neutral' },
      receipt: { success: 'ok', reverted: 'bad', unknown: 'neutral' }
    };
    return ST;
  }

  function empty(message) {
    return '<div class="empty">' + message + '</div>';
  }

  function note(message, kind) {
    return '<div class="note ' + (kind || '') + '">' + message + '</div>';
  }

  window.FiscUI = {
    formatUnits: formatUnits,
    amount: amount,
    money: money,
    moneyText: moneyText,
    units: units,
    shortAddress: shortAddress,
    shortHash: shortHash,
    copyable: copyable,
    time: time,
    date: date,
    relative: relative,
    utcWindow: utcWindow,
    txLink: txLink,
    addrLink: addrLink,
    pill: pill,
    row: row,
    escapeHtml: escapeHtml,
    provenance: provenance,
    states: states,
    empty: empty,
    note: note
  };
})();
