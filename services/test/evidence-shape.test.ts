import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeAbiParameters } from 'viem';
import { decodeEvidence, EVIDENCE_OF_SELECTOR } from '../src/chain/evidence-reader.ts';
import type { Hex } from '../src/domain/types.ts';

/**
 * `EvidenceRegistry.evidenceOf` is a positional record whose shape changed twice, and the reader has
 * to survive all three:
 *
 *   v2   9 words — digest, company, obligation, request, contextHash, policyVersion, decision, class, recordedAt
 *   v3  12 words — controlVersion after company, actor after request, storageRef after policyVersion
 *   v3+ 14 words — governanceVersion and agentImplementationVersion appended
 *
 * The live record below is the real one, captured from `eth_call` against the v3 registry on Aevum
 * (digest 0xb0110d98…, obligation 1 of company 1, settled 2026-12-10 20:17:45 UTC). It is here because
 * the reader's first version decoded every record with the v2 tuple and returned `null` for all five
 * live v3 records — a decoder that failed closed, into "no evidence exists".
 */
const LIVE_V3_RECORD =
  '0xb0110d98be3e5edd68c081abcbae56258fdbf250496814b4764da66a92753aaf' +
  '0000000000000000000000000000000000000000000000000000000000000001' +
  '0000000000000000000000000000000000000000000000000000000000000003' +
  '0000000000000000000000000000000000000000000000000000000000000001' +
  'e40abb44a547e107b081a808e9820ba4fce28979e279e27a184b237699f9dd7b' +
  '000000000000000000000000a7e2a4303bca63eb1ed4098ee2b1f0953b252051' +
  '59e3b6e7c67d3c4ecf6e5a2fae5dd3a4acb741e4b29ec5d0cc478550bb290bf0' +
  '0000000000000000000000000000000000000000000000000000000000000000' +
  '0000000000000000000000000000000000000000000000000000000000000000' +
  '0000000000000000000000000000000000000000000000000000000000000001' +
  '0000000000000000000000000000000000000000000000000000000000000002' +
  '000000000000000000000000000000000000000000000000000000006b1b08e9';

const V2_TUPLE = [
  { type: 'tuple', components: [
    { name: 'settlementDigest', type: 'bytes32' },
    { name: 'companyId', type: 'uint256' },
    { name: 'obligationId', type: 'uint256' },
    { name: 'requestId', type: 'bytes32' },
    { name: 'contextHash', type: 'bytes32' },
    { name: 'policyVersion', type: 'bytes32' },
    { name: 'decision', type: 'uint8' },
    { name: 'authorityClass', type: 'uint8' },
    { name: 'recordedAt', type: 'uint64' },
  ] },
] as const;

test('the selector is the one evidenceOf computes', async () => {
  const { toFunctionSelector } = await import('viem');
  assert.equal(EVIDENCE_OF_SELECTOR, toFunctionSelector('evidenceOf(bytes32)'));
});

test('a live v3 record decodes with the fields shifted into their v3 positions', () => {
  const record = decodeEvidence(LIVE_V3_RECORD as Hex);
  assert.ok(record, 'the v3 record must decode');
  assert.equal(record.layout, 'v3');
  assert.equal(record.exists, true);
  assert.equal(record.companyId, '1');
  assert.equal(record.controlVersion, 3);
  assert.equal(record.obligationId, '1');
  assert.equal(record.actor?.toLowerCase(), '0xa7e2a4303bca63eb1ed4098ee2b1f0953b252051');
  assert.equal(record.decision, 1);
  assert.equal(record.authorityClass, 2);
  assert.equal(record.recordedAt, 1796933865);
  // The field a v2 decoder would have misread: v2 puts requestId here.
  assert.equal(record.contextHash, '0x59e3b6e7c67d3c4ecf6e5a2fae5dd3a4acb741e4b29ec5d0cc478550bb290bf0');
});

test('a wider post-v3 record keeps its first twelve words and adds the two version fields', () => {
  const wider = encodeAbiParameters(
    [{ type: 'tuple', components: [
      { name: 'settlementDigest', type: 'bytes32' },
      { name: 'companyId', type: 'uint256' },
      { name: 'controlVersion', type: 'uint256' },
      { name: 'obligationId', type: 'uint256' },
      { name: 'requestId', type: 'bytes32' },
      { name: 'actor', type: 'address' },
      { name: 'contextHash', type: 'bytes32' },
      { name: 'policyVersion', type: 'bytes32' },
      { name: 'storageRef', type: 'bytes32' },
      { name: 'decision', type: 'uint8' },
      { name: 'authorityClass', type: 'uint8' },
      { name: 'recordedAt', type: 'uint64' },
      { name: 'governanceVersion', type: 'uint64' },
      { name: 'agentImplementationVersion', type: 'bytes32' },
    ] }],
    [{
      settlementDigest: `0x${'11'.repeat(32)}`,
      companyId: 2n,
      controlVersion: 4n,
      obligationId: 5n,
      requestId: `0x${'22'.repeat(32)}`,
      actor: '0x24eEAf419f14Ec8EBb30C9e7110111D862246199',
      contextHash: `0x${'33'.repeat(32)}`,
      policyVersion: `0x${'44'.repeat(32)}`,
      storageRef: `0x${'55'.repeat(32)}`,
      decision: 2,
      authorityClass: 3,
      recordedAt: 1796934118n,
      governanceVersion: 7n,
      agentImplementationVersion: `0x${'66'.repeat(32)}`,
    }],
  );
  const record = decodeEvidence(wider);
  assert.ok(record);
  assert.equal(record.layout, 'v3-versioned');
  assert.equal(record.contextHash, `0x${'33'.repeat(32)}`);
  assert.equal(record.governanceVersion, 7);
  assert.equal(record.agentImplementationVersion, `0x${'66'.repeat(32)}`);
});

test('a v2 record still decodes unchanged', () => {
  const v2 = encodeAbiParameters(V2_TUPLE, [{
    settlementDigest: `0x${'77'.repeat(32)}`,
    companyId: 1n,
    obligationId: 2n,
    requestId: `0x${'88'.repeat(32)}`,
    contextHash: `0x${'99'.repeat(32)}`,
    policyVersion: `0x${'aa'.repeat(32)}`,
    decision: 1,
    authorityClass: 2,
    recordedAt: 1796930000n,
  }]);
  const record = decodeEvidence(v2);
  assert.ok(record);
  assert.equal(record.layout, 'v1');
  assert.equal(record.obligationId, '2');
  assert.equal(record.contextHash, `0x${'99'.repeat(32)}`);
});
