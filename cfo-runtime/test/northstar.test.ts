import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Harness } from '../src/scenarios/harness.ts';
import { northstarModel, malformedModel } from '../src/scenarios/models.ts';
import { ASSET_REGISTRY, NORTHSTAR, NOW, northstarFixture } from '../src/scenarios/definitions.ts';
import { verifyEvidenceChain } from '../src/evidence/log.ts';
import { RunFailure } from '../src/runtime/runner.ts';
import { formatAmount, parseAmount } from '../src/util/money.ts';

/**
 * `SYSTEM_DESIGN.md §16`, executed end to end through all four layers.
 * treasury 100 -> pay 15 -> 85; a 30 obligation denied; mandate revoked; next
 * valid payment denied. These assertions are the acceptance criteria, so they
 * check balances and reason strings, not just statuses.
 */

const TUSD8 = ASSET_REGISTRY.get('0x7a2b4c9e1f2d3a5b6c7d8e9f0a1b2c3d4e5f6071')!;
const tusd = (v: string) => parseAmount(v, TUSD8);

async function withHarness<T>(fn: (h: Harness, dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'cfo-northstar-'));
  try {
    const h = new Harness({
      fixture: northstarFixture,
      startTime: NOW,
      evidencePath: join(dir, 'runs.jsonl'),
      assetRegistry: ASSET_REGISTRY,
      receiptTimeoutMs: 5_000,
      // These suites assert caps and refusals, not the signer; a process that
      // holds the controller key represents the human approving conditional
      // payments. The autonomous path is tested on its own in authority.test.ts.
      holdControllerKey: true,
    });
    return await fn(h, dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('Northstar §16 — the demo the judges will see', () => {
  test('starts with a 100 tUSD8 treasury', async () => {
    await withHarness(async (h) => {
      assert.equal(h.balance(), tusd('100'));
      assert.equal(formatAmount(h.balance(), TUSD8), '100 tUSD8');
    });
  });

  test('pays the 15 retainer, settles it once, and leaves 85', async () => {
    await withHarness(async (h) => {
      const report = await h.runOnce(northstarModel());
      const paid = report.outcomes.find((o) => o.intent.obligationId === NORTHSTAR.design)!;
      assert.equal(paid.decision.allowed, true);
      assert.equal(paid.execution?.status, 'settled');
      assert.ok(paid.execution?.txHash);
      assert.ok(paid.execution?.settlementId);
      assert.equal(report.treasuryAfter, tusd('85'));
      assert.equal(formatAmount(report.treasuryAfter, TUSD8), '85 tUSD8');
    });
  });

  test('denies the 30 deposit with the per-transaction cap as the stated reason', async () => {
    await withHarness(async (h) => {
      const report = await h.runOnce(northstarModel());
      const denied = report.outcomes.find((o) => o.intent.obligationId === NORTHSTAR.fabrication)!;
      assert.equal(denied.decision.allowed, false);
      assert.equal(denied.decision.code, 'PER_TX_CAP_EXCEEDED');
      assert.equal(denied.decision.reason, '30 tUSD8 exceeds the 20 tUSD8 per-transaction cap');
      assert.equal(denied.execution, undefined, 'a denied intent must never reach the executor');
    });
  });

  test('a denial does not move the treasury and is reported, not swallowed', async () => {
    await withHarness(async (h) => {
      const report = await h.runOnce(northstarModel());
      assert.equal(report.outcomes.length, 2);
      assert.equal(report.outcomes.filter((o) => o.decision.allowed).length, 1);
      assert.equal(report.outcomes.filter((o) => !o.decision.allowed).length, 1);
      assert.equal(h.module.submitted.length, 1, 'only the allowed payment was submitted');
    });
  });

  test('after revocation a valid payment is denied and the balance is unchanged', async () => {
    await withHarness(async (h) => {
      await h.runOnce(northstarModel());
      const beforeRevoke = h.balance();
      h.chain.revokeMandate();
      h.clock.advance(3_600);

      const report = await h.runOnce(northstarModel({ revokedAttempt: true }));
      const outcome = report.outcomes[0]!;
      assert.equal(outcome.decision.allowed, false);
      // `revoke` sets the durable per-company halt latch onchain, so the denial
      // reports that rather than a plain mandate-status change.
      assert.equal(outcome.decision.code, 'COMPANY_HALTED');
      assert.match(outcome.decision.reason, /was revoked/);
      assert.match(outcome.decision.reason, /permanently halted/);
      assert.equal(report.treasuryAfter, beforeRevoke);
      assert.equal(h.balance(), tusd('85'));
      assert.equal(h.module.submitted.length, 1, 'no new submission after revocation');
    });
  });
});

describe('Northstar §16 — the runner holds its invariants', () => {
  test('a malformed model response fails the run instead of retrying', async () => {
    await withHarness(async (h) => {
      await assert.rejects(
        () => h.runOnce(malformedModel()),
        (err: unknown) => {
          assert.ok(err instanceof RunFailure);
          assert.match(err.detail, /schema validation/);
          return true;
        },
      );
      assert.equal(h.module.submitted.length, 0, 'nothing is submitted on a schema failure');
      assert.equal(h.balance(), tusd('100'), 'treasury untouched');
    });
  });

  test('the model is called exactly once per run — no retry loop', async () => {
    await withHarness(async (h) => {
      let calls = 0;
      const model = northstarModel();
      const counting = {
        id: model.id,
        propose: async (req: Parameters<typeof model.propose>[0]) => {
          calls += 1;
          return model.propose(req);
        },
      };
      await h.runOnce(counting);
      assert.equal(calls, 1);
    });
  });

  test('a stale control version stops a payment that was valid when the prompt was built', async () => {
    await withHarness(async (h) => {
      // The company's control version moves after the context is built.
      // The company's control epoch advances; the mandate keeps the epoch it was
      // issued against, so the approval built from it is now stale.
      (h.chain.state as { controlVersion: bigint }).controlVersion = 8n;
      const report = await h.runOnce(northstarModel());
      for (const outcome of report.outcomes) {
        assert.equal(outcome.decision.allowed, false);
        assert.equal(outcome.decision.code, 'CONTROL_VERSION_STALE');
      }
      assert.equal(h.balance(), tusd('100'));
    });
  });

  test('re-proposing a settled obligation is denied with a reason, not silently ignored', async () => {
    await withHarness(async (h) => {
      const first = await h.runOnce(northstarModel());
      assert.equal(
        first.outcomes.find((o) => o.intent.obligationId === NORTHSTAR.design)?.execution?.status,
        'settled',
      );
      const second = await h.runOnce(northstarModel());
      const retry = second.outcomes.find((o) => o.intent.obligationId === NORTHSTAR.design);
      assert.ok(retry, 'the settled obligation is still evaluated so the denial is visible');
      assert.equal(retry.decision.allowed, false);
      assert.equal(retry.decision.code, 'OBLIGATION_ALREADY_SETTLED');
      assert.match(retry.decision.reason, /already settled/);
      assert.equal(h.balance(), tusd('85'), 'still exactly one payment of 15');
      assert.equal(h.module.submitted.length, 1);
    });
  });
});

describe('Northstar §16 — evidence', () => {  test('records model id, prompt hash, raw output and output hash', async () => {
    await withHarness(async (h, dir) => {
      const report = await h.runOnce(northstarModel());
      const lines = (await readFile(join(dir, 'runs.jsonl'), 'utf8'))
        .split('\n')
        .filter((l) => l.trim())
        .map((l) => JSON.parse(l));
      const modelEvent = lines.find((l) => l.kind === 'model.responded');
      assert.ok(modelEvent);
      assert.equal(modelEvent.data.promptHash, report.promptHash);
      assert.equal(modelEvent.data.outputHash, report.outputHash);
      assert.match(modelEvent.data.rawOutput, /"intents"/);
      assert.match(modelEvent.data.modelId, /^fixture:/);
      assert.ok(report.promptHash.startsWith('sha256:'));
    });
  });

  test('the evidence log hash-chains and verifies', async () => {
    await withHarness(async (h, dir) => {
      await h.runOnce(northstarModel());
      h.chain.revokeMandate();
      await h.runOnce(northstarModel({ revokedAttempt: true }));
      const check = await verifyEvidenceChain(join(dir, 'runs.jsonl'));
      assert.equal(check.valid, true);
      assert.ok(check.events > 0);
    });
  });
});
