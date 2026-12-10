/* keccak256 — the only cryptographic primitive this console needs.
 *
 * It is here so that function selectors and event topics are derived from their signatures at
 * runtime instead of pasted in as magic hex. A pasted selector that is wrong fails silently; a
 * derived one fails at the first read.
 */
(function () {
  'use strict';

  var MASK = (1n << 64n) - 1n;
  var ROUNDS = [
    0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
    0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
    0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
    0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
    0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
    0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n
  ];
  // r[x][y] rotation offsets, flattened as x + 5y.
  var ROT = [
    0, 1, 62, 28, 27,
    36, 44, 6, 55, 20,
    3, 10, 43, 25, 39,
    41, 45, 15, 21, 8,
    18, 2, 61, 56, 14
  ];

  function rotl(v, n) {
    if (n === 0) return v;
    var s = BigInt(n);
    return ((v << s) | (v >> (64n - s))) & MASK;
  }

  function keccakF(a) {
    var b = new Array(25);
    var c = new Array(5);
    for (var round = 0; round < 24; round++) {
      var x, y;
      for (x = 0; x < 5; x++) {
        c[x] = a[x] ^ a[x + 5] ^ a[x + 10] ^ a[x + 15] ^ a[x + 20];
      }
      for (x = 0; x < 5; x++) {
        var d = c[(x + 4) % 5] ^ rotl(c[(x + 1) % 5], 1);
        for (y = 0; y < 25; y += 5) a[x + y] ^= d;
      }
      for (x = 0; x < 5; x++) {
        for (y = 0; y < 5; y++) {
          b[y + 5 * ((2 * x + 3 * y) % 5)] = rotl(a[x + 5 * y], ROT[x + 5 * y]);
        }
      }
      for (x = 0; x < 5; x++) {
        for (y = 0; y < 25; y += 5) {
          a[x + y] = b[x + y] ^ (~b[((x + 1) % 5) + y] & MASK & b[((x + 2) % 5) + y]);
        }
      }
      a[0] ^= ROUNDS[round];
    }
    return a;
  }

  function bytesToLane(bytes, offset) {
    var v = 0n;
    for (var i = 7; i >= 0; i--) v = (v << 8n) | BigInt(bytes[offset + i]);
    return v;
  }

  function laneToBytes(lane, out, offset) {
    for (var i = 0; i < 8; i++) {
      out[offset + i] = Number((lane >> BigInt(8 * i)) & 0xffn);
    }
  }

  function keccak256(input) {
    var bytes = typeof input === 'string' ? utf8(input) : input;
    var rate = 136;
    var padded = new Uint8Array(Math.floor(bytes.length / rate) * rate + rate);
    padded.set(bytes);
    padded[bytes.length] ^= 0x01;
    padded[padded.length - 1] ^= 0x80;

    var state = new Array(25).fill(0n);
    for (var block = 0; block < padded.length; block += rate) {
      for (var lane = 0; lane < rate / 8; lane++) {
        state[lane] ^= bytesToLane(padded, block + lane * 8);
      }
      keccakF(state);
    }
    var out = new Uint8Array(32);
    for (var i = 0; i < 4; i++) laneToBytes(state[i], out, i * 8);
    return '0x' + hex(out);
  }

  function utf8(str) {
    str = unescape(encodeURIComponent(str));
    var out = new Uint8Array(str.length);
    for (var i = 0; i < str.length; i++) out[i] = str.charCodeAt(i);
    return out;
  }

  function hex(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
    return s;
  }

  window.FiscKeccak = { keccak256: keccak256 };
})();
