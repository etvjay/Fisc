import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ModelClient } from '../src/domain/types.ts';
import { Harness } from '../src/scenarios/harness.ts';
import { ASSET_REGISTRY, MERIDIAN, NOW, meridianFixture } from '../src/scenarios/definitions.ts';
import type { CompanyFixture } from '../src/chain/mock.ts';

/**
 * The two optional caps the brief adds in SYSTEM_DESIGN §7, with the windows the
 * contract actually uses: the recipient cap is lifetime-cumulative, the category
 * cap is per UTC calendar month. A runtime that guessed one window for both
 * would refuse payments the chain allows, or allow ones it refuses.
 */

const TUSD8 = '0x7a2b4c9e1f2d3a5b6c7d8e9f0a1b2c3d4e5f6071';
const DAY = 86_400;
const REPEAT = MERIDIAN.beneficiaries.repeat;
const OTHER = MERIDIAN.beneficiaries.stranger;

function proposing(intents: readonly { obligationId: string; recipient: string; amount: string }[]): ModelClient {
  const raw = JSON.stringify({
    intents: intents.map((i) => ({ ...i, asset: TUSD8, rationale: 'cap test' })),
  });
  return { id: 'fixture:caps', propose: async () => ({ modelId: 'fixture:caps', raw, latencyMs: 0 }) };
}

function fixture(overrides: Partial<CompanyFixture['mandate']> = {}, obligations: CompanyFixture['obligations'] = []): CompanyFixture {
  return {
    ...meridianFixture,
    paidBefore: [REPEAT, OTHER],
    mandate: {
      ...meridianFixture.mandate,
      autonomousLimit: '0',
      conditionalLimit: '100',
      validUntil: NOW + 365 * DAY,
      ...overrides,
    },
    obligations,
    instruments: [],
  };
}

async function withCompany<T>(f: CompanyFixture, fn: (h: Harness) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'cfo-caps-'));
  try {
    const h = new Harness({
      fixture: f,
      startTime: NOW,
      evidencePath: join(dir, 'runs.jsonl'),
      assetRegistry: ASSET_REGISTRY,
      receiptTimeoutMs: 5_000,
      holdControllerKey: true,
    });
    return await fn(h);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('caps — the recipient cap is lifetime cumulative', () => {
  test('a second payment in a later month still counts against it', async () => {
    const category = MERIDIAN.compensationCategory;
    await withCompany(
      fixture(
        { recipientCaps: { [REPEAT]: '25' } },
        [
          { obligationId: '6101', beneficiary: REPEAT, asset: 'tUSD8', amount: '20', dueDate: NOW + 60, category },
          { obligationId: '6102', beneficiary: REPEAT, asset: 'tUSD8', amount: '10', dueDate: NOW + 60, category },
        ],
      ),
      async (h) => {
        const first = await h.runOnce(proposing([{ obligationId: '6101', recipient: REPEAT, amount: '20' }]));
        assert.equal(first.outcomes[0]!.execution?.status, 'settled');

        // A new UTC month: the monthly category counter resets, the lifetime
        // recipient counter does not.
        h.clock.advance(60 * DAY);
        const second = await h.runOnce(proposing([{ obligationId: '6102', recipient: REPEAT, amount: '10' }]));
        const outcome = second.outcomes[0]!;
        assert.equal(outcome.decision.allowed, false);
        assert.equal(outcome.decision.code, 'RECIPIENT_CAP_EXCEEDED');
        assert.match(outcome.decision.reason, /30 tUSD8 to .* would exceed that recipient's 25 tUSD8 cap/);
        assert.equal(h.balance(), (500n - 20n) * 10n ** 6n);
      },
    );
  });
});

describe('caps — the category cap is per UTC calendar month', () => {
  test('it is enforced within the month and released by the next one', async () => {
    const category = MERIDIAN.compensationCategory;
    await withCompany(
      fixture(
        { categoryCaps: { [category]: '25' } },
        [
          { obligationId: '6201', beneficiary: REPEAT, asset: 'tUSD8', amount: '20', dueDate: NOW + 60, category },
          { obligationId: '6202', beneficiary: OTHER, asset: 'tUSD8', amount: '10', dueDate: NOW + 60, category },
        ],
      ),
      async (h) => {
        const first = await h.runOnce(proposing([{ obligationId: '6201', recipient: REPEAT, amount: '20' }]));
        assert.equal(first.outcomes[0]!.execution?.status, 'settled');

        const sameMonth = await h.runOnce(proposing([{ obligationId: '6202', recipient: OTHER, amount: '10' }]));
        assert.equal(sameMonth.outcomes[0]!.decision.allowed, false);
        assert.equal(sameMonth.outcomes[0]!.decision.code, 'CATEGORY_CAP_EXCEEDED');
        assert.match(sameMonth.outcomes[0]!.decision.reason, /30 tUSD8 in category/);

        h.clock.advance(60 * DAY);
        const nextMonth = await h.runOnce(proposing([{ obligationId: '6202', recipient: OTHER, amount: '10' }]));
        assert.equal(nextMonth.outcomes[0]!.decision.allowed, true, 'the monthly counter reset');
        assert.equal(nextMonth.outcomes[0]!.execution?.status, 'settled');
      },
    );
  });
});

describe('caps — a cap of zero means no cap', () => {
  test('an unset recipient and category cap does not block a payment', async () => {
    const category = MERIDIAN.compensationCategory;
    await withCompany(
      fixture({}, [
        { obligationId: '6301', beneficiary: REPEAT, asset: 'tUSD8', amount: '20', dueDate: NOW + 60, category },
      ]),
      async (h) => {
        const report = await h.runOnce(proposing([{ obligationId: '6301', recipient: REPEAT, amount: '20' }]));
        assert.equal(report.outcomes[0]!.decision.allowed, true);
        assert.equal(report.outcomes[0]!.execution?.status, 'settled');
      },
    );
  });
});
