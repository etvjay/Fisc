import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeAbiParameters, toFunctionSelector } from 'viem';
import {
  MANDATE_REFUSED_SELECTOR,
  PREVIEW_CONSUME_SELECTOR,
  encodePreviewConsume,
  gateName,
  previewConsume,
} from '../src/chain/mandate-preview.ts';
import { FakeChain } from '../src/chain/fake.ts';
import type { Hex } from '../src/domain/types.ts';

/**
 * A denial's recorded reason is usually the `MandateRefused` wrapper, and the console must not
 * show that to a person as the reason. These tests pin the resolution path: the wrapper is
 * named as a wrapper, the inner gate comes from `previewConsume`, and an unrecognised selector
 * is reported as unknown rather than rounded to a plausible neighbour.
 */

test('the previewConsume selector is what the signature computes', () => {
  assert.equal(
    PREVIEW_CONSUME_SELECTOR,
    toFunctionSelector('function previewConsume((uint256,uint256,uint256,address,uint256,address,bytes32,uint256))'),
  );
});

test('the MandateRefused wrapper is distinct from every inner gate', () => {
  const inner = [
    'PerTxCapExceeded(uint256,uint256)',
    'DailyCapExceeded(uint256,uint256)',
    'RecipientCapExceeded(address,uint256,uint256)',
    'MandateRevoked(uint256)',
  ].map((signature) => toFunctionSelector(`error ${signature}`).toLowerCase());
  assert.ok(!inner.includes(MANDATE_REFUSED_SELECTOR.toLowerCase()));
  assert.equal(gateName(MANDATE_REFUSED_SELECTOR), 'mandate-refused');
});

test('inner mandate gates resolve to readable names', () => {
  const cases: [string, string][] = [
    ['error PerTxCapExceeded(uint256,uint256)', 'per-tx-cap-exceeded'],
    ['error DailyCapExceeded(uint256,uint256)', 'daily-cap-exceeded'],
    ['error MonthlyCapExceeded(uint256,uint256)', 'monthly-cap-exceeded'],
    ['error RecipientCapExceeded(address,uint256,uint256)', 'recipient-cap-exceeded'],
    ['error MandateRevoked(uint256)', 'mandate-revoked'],
    ['error MandateExpired(uint256)', 'mandate-expired'],
    ['error StaleMandateVersion(uint256,uint256)', 'stale-mandate-version'],
  ];
  for (const [signature, expected] of cases) {
    assert.equal(gateName(toFunctionSelector(`error ${signature}`)), expected, signature);
  }
});

test('an unrecognised selector is reported as unknown, never guessed', () => {
  assert.equal(gateName('0xdeadbeef'), 'unknown-gate');
});

test('the payee-history gate has a name', () => {
  // This is the gate behind the known defect: a never-paid payee cannot be paid inside the
  // autonomous band. A screen that shows a refusal must be able to name it.
  assert.equal(
    gateName(toFunctionSelector('error RecipientNotEstablished(address)')),
    'recipient-not-established',
  );
});

test('encodePreviewConsume lays out the Spend struct in declaration order', () => {
  const spend = {
    companyId: '1',
    mandateId: '2',
    expectedVersion: '1',
    asset: `0x${'11'.repeat(20)}` as `0x${string}`,
    amount: '250000',
    recipient: `0x${'22'.repeat(20)}` as `0x${string}`,
    category: `0x${'00'.repeat(32)}` as Hex,
    timestamp: 1_796_913_493,
  };
  const encoded = encodePreviewConsume(spend);
  assert.ok(encoded.startsWith(PREVIEW_CONSUME_SELECTOR));
  // 8 words of arguments behind the 4-byte selector.
  assert.equal((encoded.length - 2 - 8) / 64, 8);
});

test('previewConsume decodes an inner refusal from the chain', async () => {
  const refusal = encodeAbiParameters(
    [{ type: 'bool' }, { type: 'bytes4' }],
    [false, toFunctionSelector('error PerTxCapExceeded(uint256,uint256)') as Hex],
  );
  const chain = new FakeChain([], { callResult: refusal });
  const result = await previewConsume(chain, `0x${'11'.repeat(20)}` as `0x${string}`, {
    companyId: '1',
    mandateId: '1',
    expectedVersion: '1',
    asset: `0x${'44'.repeat(20)}` as `0x${string}`,
    amount: '400000',
    recipient: `0x${'22'.repeat(20)}` as `0x${string}`,
    category: `0x${'00'.repeat(32)}` as Hex,
    timestamp: 1_796_913_493,
  });
  assert.ok(result);
  assert.equal(result!.ok, false);
  assert.equal(result!.gate, 'per-tx-cap-exceeded');
});

test('previewConsume reports an allowed spend as allowed', async () => {
  const allowed = encodeAbiParameters(
    [{ type: 'bool' }, { type: 'bytes4' }],
    [true, `0x${'00'.repeat(4)}` as Hex],
  );
  const chain = new FakeChain([], { callResult: allowed });
  const result = await previewConsume(chain, `0x${'11'.repeat(20)}` as `0x${string}`, {
    companyId: '1',
    mandateId: '1',
    expectedVersion: '1',
    asset: `0x${'44'.repeat(20)}` as `0x${string}`,
    amount: '50000',
    recipient: `0x${'22'.repeat(20)}` as `0x${string}`,
    category: `0x${'00'.repeat(32)}` as Hex,
    timestamp: 1_796_913_493,
  });
  assert.equal(result!.ok, true);
  assert.equal(result!.gate, 'allowed');
});
