import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hex, ModelClient } from '../src/domain/types.ts';
import { Harness } from '../src/scenarios/harness.ts';
import { ASSET_REGISTRY, MERIDIAN, NOW, meridianFixture } from '../src/scenarios/definitions.ts';
import type { CompanyFixture } from '../src/chain/mock.ts';
import { buildPrompt } from '../src/model/prompt.ts';
import { buildContext } from '../src/context/builder.ts';
import { FixedClock } from '../src/scenarios/harness.ts';

/**
 * Participation instruments are what generate obligations, and a compensation
 * instrument's terms are what an obligation is checked against. The runtime
 * reads them from `ParticipationRegistry` and puts them in the CFO's context;
 * the policy engine refuses an obligation that breaks its instrument's terms.
 *
 * SPEC.md §8 test 17 is the sharp one: terminating an instrument must not erase
 * the entitlement it already accrued, so a terminated instrument still pays what
 * it owes.
 */

const TUSD8 = '0x7a2b4c9e1f2d3a5b6c7d8e9f0a1b2c3d4e5f6071';
const TERMS = `0x${'feed'.repeat(16)}` as Hex;

function proposing(obligationId: string, recipient: string, amount: string): ModelClient {
  const raw = JSON.stringify({
    intents: [{ obligationId, recipient, asset: TUSD8, amount, rationale: 'test proposal' }],
  });
  return {
    id: 'fixture:participation',
    propose: async () => ({ modelId: 'fixture:participation', raw, latencyMs: 0 }),
  };
}

function fixtureWith(opts: {
  instrumentStatus?: 'proposed' | 'accepted' | 'active' | 'suspended' | 'terminated' | 'expired';
  accrued?: string;
  instrumentParticipant?: string;
}): CompanyFixture {
  const participant = (opts.instrumentParticipant ?? MERIDIAN.beneficiaries.repeat) as `0x${string}`;
  return {
    ...meridianFixture,
    obligations: [
      {
        obligationId: '7001',
        beneficiary: MERIDIAN.beneficiaries.repeat,
        asset: 'tUSD8',
        amount: '20',
        dueDate: NOW + 3_600,
        memo: 'Compensation instalment.',
        termsHash: TERMS,
      },
    ],
    instruments: [
      {
        instrumentId: '9001',
        participant,
        kind: 'compensation',
        termsHash: TERMS,
        effectiveFrom: NOW - 20 * 86_400,
        effectiveUntil: NOW + 180 * 86_400,
        status: opts.instrumentStatus ?? 'active',
        accruedAmount: opts.accrued ?? '20',
        accruedAsset: 'tUSD8',
      },
    ],
  };
}

async function runWith(
  fixture: CompanyFixture,
): Promise<{ harness: Harness; outcome: Awaited<ReturnType<Harness['runOnce']>>['outcomes'][number] }> {
  const dir = await mkdtemp(join(tmpdir(), 'cfo-part-'));
  try {
    const h = new Harness({
      fixture,
      startTime: NOW,
      evidencePath: join(dir, 'runs.jsonl'),
      assetRegistry: ASSET_REGISTRY,
      receiptTimeoutMs: 5_000,
    });
    const report = await h.runOnce(
      proposing('7001', MERIDIAN.beneficiaries.repeat, '20'),
    );
    return { harness: h, outcome: report.outcomes[0]! };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('participation — the CFO sees the instruments that generate obligations', () => {
  test('the context carries the instrument and the obligation names it', async () => {
    const clock = new FixedClock(NOW);
    const { MockChain } = await import('../src/chain/mock.ts');
    const chain = MockChain.fromFixture(meridianFixture, clock);
    const built = await buildContext(chain, {
      company: MERIDIAN.company,
      mandateId: MERIDIAN.mandateId,
      assetRegistry: ASSET_REGISTRY,
      now: NOW,
    });
    assert.equal(built.context.instruments.length, 1);
    const instrument = built.context.instruments[0]!;
    assert.equal(instrument.instrumentId, '5001');
    assert.equal(instrument.kind, 'compensation');
    assert.equal(instrument.status, 'active');
    assert.equal(instrument.accruedAmount, 20_000_000n);
    const obligation = built.context.obligations.find((o) => o.obligationId === MERIDIAN.repeat)!;
    assert.equal(obligation.instrumentId, '5001');

    const prompt = buildPrompt(built.context, 'propose the payment run');
    assert.match(prompt.user, /"instruments"/);
    assert.match(prompt.user, /compensation/);
    assert.match(prompt.user, /"paidBefore"/);
  });
});

describe('participation — a compensation instrument bounds the obligation', () => {
  test('an active instrument with enough accrued pays', async () => {
    const { outcome } = await runWith(fixtureWith({}));
    assert.equal(outcome.decision.allowed, true);
    assert.equal(outcome.execution?.status, 'settled');
  });

  test('a suspended instrument does not pay, and says so', async () => {
    const { outcome, harness } = await runWith(fixtureWith({ instrumentStatus: 'suspended' }));
    assert.equal(outcome.decision.allowed, false);
    assert.equal(outcome.decision.code, 'INSTRUMENT_SUSPENDED');
    assert.equal(harness.module.submitted.length, 0);
  });

  test('a proposed instrument has not been accepted, so it does not pay', async () => {
    const { outcome } = await runWith(fixtureWith({ instrumentStatus: 'proposed' }));
    assert.equal(outcome.decision.allowed, false);
    assert.equal(outcome.decision.code, 'INSTRUMENT_NOT_ACTIVE');
  });

  test('paying more than the instrument accrued is refused with the figures', async () => {
    const { outcome } = await runWith(fixtureWith({ accrued: '12' }));
    assert.equal(outcome.decision.allowed, false);
    assert.equal(outcome.decision.code, 'INSTRUMENT_OVERPAID');
    assert.match(outcome.decision.reason, /20 tUSD8 against instrument 9001 exceeds the 12 tUSD8/);
  });

  test('terminating an instrument keeps its accrued entitlement payable (SPEC §8.17)', async () => {
    const { outcome } = await runWith(fixtureWith({ instrumentStatus: 'terminated' }));
    assert.equal(outcome.decision.allowed, true, 'accrual survives termination');
    assert.equal(outcome.execution?.status, 'settled');
  });

  test('an obligation paying someone other than the instrument participant is refused', async () => {
    const { outcome } = await runWith(
      fixtureWith({ instrumentParticipant: MERIDIAN.beneficiaries.stranger }),
    );
    assert.equal(outcome.decision.allowed, false);
    assert.equal(outcome.decision.code, 'INSTRUMENT_PARTICIPANT_MISMATCH');
    assert.match(outcome.decision.reason, /names/);
  });
});

describe('participation — instruments travel with the evidence', () => {
  test('the decision row records the instrument considered and its status', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cfo-part-ev-'));
    try {
      const h = new Harness({
        fixture: fixtureWith({ instrumentStatus: 'suspended' }),
        startTime: NOW,
        evidencePath: join(dir, 'runs.jsonl'),
        assetRegistry: ASSET_REGISTRY,
        receiptTimeoutMs: 5_000,
      });
      await h.runOnce(proposing('7001', MERIDIAN.beneficiaries.repeat, '20'));
      const rows = (await readFile(join(dir, 'runs.jsonl'), 'utf8'))
        .split('\n')
        .filter((l) => l.trim())
        .map((l) => JSON.parse(l));
      const decided = rows.find((r) => r.kind === 'intent.decided');
      assert.equal(decided.data.instrumentsConsidered[0].instrumentId, '9001');
      assert.equal(decided.data.instrumentsConsidered[0].status, 'suspended');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('participation — an unverifiable entitlement is not payable', () => {
  test('an obligation naming terms no instrument carries is refused, not assumed', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cfo-part-missing-'));
    try {
      const h = new Harness({
        fixture: {
          ...meridianFixture,
          obligations: [
            {
              obligationId: '7002',
              beneficiary: MERIDIAN.beneficiaries.repeat,
              asset: 'tUSD8',
              amount: '20',
              dueDate: NOW + 3_600,
              memo: 'Compensation instalment.',
              termsHash: `0x${'dead'.repeat(16)}`,
            },
          ],
        },
        startTime: NOW,
        evidencePath: join(dir, 'runs.jsonl'),
        assetRegistry: ASSET_REGISTRY,
        receiptTimeoutMs: 5_000,
      });
      const report = await h.runOnce(
        proposing('7002', MERIDIAN.beneficiaries.repeat, '20'),
      );
      const outcome = report.outcomes[0]!;
      assert.equal(outcome.decision.allowed, false);
      assert.equal(outcome.decision.code, 'INSTRUMENT_NOT_ACTIVE');
      assert.match(outcome.decision.reason, /entitlement cannot be verified/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
