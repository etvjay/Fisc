/* Minimal ABI coder for the handful of static shapes this console reads.
 *
 * Selectors and topics are derived from the signature strings with keccak256 rather than pasted in,
 * so a wrong signature fails loudly at the first call instead of quietly reading the wrong slot.
 */
(function () {
  'use strict';

  var keccak = window.FiscKeccak.keccak256;

  function selector(signature) {
    return keccak(signature).slice(0, 10);
  }

  /* A decimal string is a number; only an 0x-prefixed string, an address or a 32-byte value is hex.
   * Getting this wrong is silent — "1796917669" padded as if it were hex is a different timestamp. */
  function word(value) {
    if (typeof value === 'bigint' || typeof value === 'number') {
      return BigInt(value).toString(16).padStart(64, '0');
    }
    if (typeof value === 'boolean') return (value ? 1 : 0).toString(16).padStart(64, '0');
    var str = String(value).trim();
    if (/^[0-9]+$/.test(str)) return BigInt(str).toString(16).padStart(64, '0');
    var clean = str.toLowerCase().replace(/^0x/, '');
    if (clean.length === 40) return clean.padStart(64, '0');   // address
    if (clean.length === 64) return clean;                      // bytes32
    if (!/^[0-9a-f]*$/.test(clean)) throw new Error('cannot encode value: ' + str);
    return clean.padStart(64, '0');
  }

  function encode(signature, args) {
    return selector(signature) + (args || []).map(word).join('');
  }

  function words(hex) {
    var body = hex.slice(2);
    var out = [];
    for (var i = 0; i + 64 <= body.length; i += 64) out.push(body.slice(i, i + 64));
    return out;
  }

  function uint(w, index) {
    return BigInt('0x' + (w[index] || '0'.repeat(64)));
  }

  function address(w, index) {
    return '0x' + (w[index] || '').slice(24);
  }

  function bytes32(w, index) {
    return '0x' + w[index];
  }

  function bool(w, index) {
    return uint(w, index) !== 0n;
  }

  /* Static strings come back as (offset, length, data). */
  function string(hex) {
    var w = words(hex);
    if (!w.length) return '';
    var offset = Number(uint(w, 0)) / 32;
    var length = Number(uint(w, offset));
    var data = w.slice(offset + 1, offset + 1 + Math.ceil(length / 32)).join('');
    var bytes = [];
    for (var i = 0; i < length * 2; i += 2) bytes.push(parseInt(data.slice(i, i + 2), 16));
    var str = '';
    for (var j = 0; j < bytes.length; j++) str += String.fromCharCode(bytes[j]);
    try { return decodeURIComponent(escape(str)); } catch (e) { return str; }
  }

  function uintArray(hex) {
    var w = words(hex);
    if (!w.length) return [];
    var offset = Number(uint(w, 0)) / 32;
    var length = Number(uint(w, offset));
    return w.slice(offset + 1, offset + 1 + length).map(function (x) { return BigInt('0x' + x); });
  }

  window.FiscAbi = {
    keccak: keccak,
    selector: selector,
    encode: encode,
    topic: function (signature) { return keccak(signature); },
    words: words,
    uint: uint,
    address: address,
    bytes32: bytes32,
    bool: bool,
    string: string,
    uintArray: uintArray
  };
})();
