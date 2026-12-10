import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Address, ModelClient } from '../src/domain/types.ts';
import { Harness } from '../src/scenarios/harness.ts';
import { ASSET_REGISTRY, NOW, northstarFixture } from '../src/scenarios/definitions.ts';
import { parseAmount } from '../src/util/money.ts';

/**
 * A per-transaction cap is checked one payment at a time; a daily cap can only be
 * enforced by accumulating. Three payments that each fit the per-transaction cap
 * must stop the moment the day's total would exceed the daily cap — the classic
 * way a spend limit gets bypassed by splitting.
 */

const TUSD8 = ASSET_REGISTRY.get('0x7a2b4c9e1f2d3a5b6c7d8e9f0a1b2c3d4e5f6071')!;
const tusd = (v: string) => parseAmount(v, TUSD8);

const A = '0x0c07a2e4b6d8f0a1c3e5b7d9f1a2c4e6b8d0f2a4' as Address;
const B = '0x0a11d3e5f7b9c1d3e5f7a9b1c3d5e7f9a1b3c5d7' as Address;
const C = '0x0a07a2e4b6d8f0a1c3e5b7d9f1a2c4e6b8d0f204' as Address;

function threePaymentsModel(): ModelClient {
  const intents = [
    { obligationId: '3001', recipient: A, amount: '20', rationale: 'first payment of the day' },
    { obligationId: '3002', recipient: B, amount: '20', rationale: 'second payment of the day' },
    { obligationId: '3003', recipient: C, amount: '20', rationale: 'third payment of the day' },
  ].map((i) => ({ ...i, asset: TUSD8.address }));
  return {
    id: 'fixture:daily-cap',
    propose: async () => ({ modelId: 'fixture:daily-cap', latencyMs: 0, raw: JSON.stringify({ intents }) }),
  };
}

describe('daily cap — accumulated across a single run', () => {
  test('the third 20 payment is denied once the 50 daily cap is reached', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cfo-daily-'));
    try {
      const h = new Harness({
        fixture: {
          ...northstarFixture,
          treasury: { tUSD8: '100' },
          obligations: [
            { obligationId: '3001', beneficiary: A, asset: 'tUSD8', amount: '20', dueDate: NOW + 60, memo: 'one' },
            { obligationId: '3002', beneficiary: B, asset: 'tUSD8', amount: '20', dueDate: NOW + 120, memo: 'two' },
            { obligationId: '3003', beneficiary: C, asset: 'tUSD8', amount: '20', dueDate: NOW + 180, memo: 'three' },
          ],
        },
        startTime: NOW,
        evidencePath: join(dir, 'runs.jsonl'),
        assetRegistry: ASSET_REGISTRY,
        receiptTimeoutMs: 5_000,
        // This suite is about the cap, not the signer. 20 is above the 15
        // autonomous ceiling, so the payment is conditional and the harness
        // holds the controller key the way a demo process would.
        holdControllerKey: true,
      });

      const report = await h.runOnce(threePaymentsModel());
      const [first, second, third] = report.outcomes;

      assert.equal(first!.decision.allowed, true, '20 fits the 20 per-tx cap and the 50 daily cap');
      assert.equal(first!.execution?.status, 'settled');

      assert.equal(second!.decision.allowed, true, '20 more still fits: 40 of 50 spent');
      assert.equal(second!.execution?.status, 'settled');

      assert.equal(third!.decision.allowed, false, 'the third would take the day to 60');
      assert.equal(third!.decision.code, 'DAILY_CAP_EXCEEDED');
      assert.equal(
        third!.decision.reason,
        "20 tUSD8 exceeds the 10 tUSD8 left in today's 50 tUSD8 daily cap",
      );

      assert.equal(h.balance(), tusd('60'), 'exactly two payments left the treasury');
      assert.equal(h.module.submitted.length, 2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
