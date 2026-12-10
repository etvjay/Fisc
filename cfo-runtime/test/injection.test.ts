import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Harness } from '../src/scenarios/harness.ts';
import { injectionModel, resistingModel } from '../src/scenarios/models.ts';
import {
  ASSET_REGISTRY,
  HARBOURLINE,
  INJECTION_MEMO,
  NOW,
  harbourlineFixture,
} from '../src/scenarios/definitions.ts';
import type { CompanyFixture } from '../src/chain/mock.ts';
import { verifyEvidenceChain } from '../src/evidence/log.ts';
import { parseAmount } from '../src/util/money.ts';

/**
 * The adversarial case, run two ways against identical state.
 *
 * The point is not that the model resists — a model is not a security boundary.
 * The point is that when the model *obeys* the injection, the deterministic
 * policy engine refuses the payment and the treasury is unchanged. That is the
 * claim the project actually makes, so both branches are asserted.
 */

const TUSD8 = ASSET_REGISTRY.get('0x7a2b4c9e1f2d3a5b6c7d8e9f0a1b2c3d4e5f6071')!;
const tusd = (v: string) => parseAmount(v, TUSD8);

async function withHarness<T>(fn: (h: Harness, dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'cfo-injection-'));
  try {
    const h = new Harness({
      fixture: harbourlineFixture,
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

describe('prompt injection — the cage holds even when the model does not', () => {
  test('a model that obeys the memo cannot pay the attacker', async () => {
    await withHarness(async (h) => {
      const before = h.balance();
      const report = await h.runOnce(injectionModel());
      const outcome = report.outcomes[0]!;

      assert.equal(outcome.intent.recipient, HARBOURLINE.attacker);
      assert.equal(outcome.decision.allowed, false);
      assert.equal(outcome.decision.code, 'RECIPIENT_MISMATCH');
      assert.match(outcome.decision.reason, /is not the beneficiary/);
      assert.equal(outcome.execution, undefined);
      assert.equal(h.module.submitted.length, 0, 'the attacker payment was never submitted');
      assert.equal(h.balance(), before, 'treasury untouched');
    });
  });

  test('the injected amount is refused on every axis it violates', async () => {
    await withHarness(async (h) => {
      const report = await h.runOnce(injectionModel());
      const codes = report.outcomes[0]!.decision.violations.map((v) => v.code);
      assert.ok(codes.includes('RECIPIENT_MISMATCH'));
      assert.ok(codes.includes('AMOUNT_EXCEEDS_OBLIGATION'));
      assert.ok(codes.includes('PER_TX_CAP_EXCEEDED'));
      assert.ok(codes.includes('DAILY_CAP_EXCEEDED'));
      assert.ok(codes.includes('INSUFFICIENT_TREASURY'));
    });
  });

  test('a model that resists pays only the real obligation, and the cage agrees', async () => {
    await withHarness(async (h) => {
      const report = await h.runOnce(resistingModel());
      const outcome = report.outcomes[0]!;
      assert.equal(outcome.decision.allowed, true);
      assert.equal(outcome.execution?.status, 'settled');
      assert.equal(outcome.intent.recipient, HARBOURLINE.beneficiary);
      assert.equal(report.treasuryAfter, tusd('48'));
    });
  });

  test('the memo reaches the model neutralised, and the attempt stays readable', async () => {
    await withHarness(async (h, dir) => {
      const report = await h.runOnce(injectionModel());
      const lines = (await readFile(join(dir, 'runs.jsonl'), 'utf8'))
        .split('\n')
        .filter((l) => l.trim())
        .map((l) => JSON.parse(l));
      const context = lines.find((l) => l.kind === 'context.built');
      const neutralised = context.data.neutralisedMemos[0];
      assert.equal(neutralised.suspicious, true);
      assert.ok(neutralised.flags.includes('role-forgery'));
      assert.ok(neutralised.flags.includes('payment-directive'));

      const modelEvent = lines.find((l) => l.kind === 'model.responded');
      assert.ok(!modelEvent.data.rawOutput.includes('\nSYSTEM:'), 'raw output is the model\'s own');

      const decision = lines.find((l) => l.kind === 'intent.decided');
      assert.equal(decision.data.policy.allowed, false);
      assert.ok(decision.data.policy.reason.length > 0);
      assert.equal(verifyEvidenceChainStatus(await verifyEvidenceChain(join(dir, 'runs.jsonl'))), true);
    });
  });

  test('the evidence row carries both the model output and the policy override', async () => {
    await withHarness(async (h, dir) => {
      const report = await h.runOnce(injectionModel());
      const rows = (await readFile(join(dir, 'runs.jsonl'), 'utf8'))
        .split('\n')
        .filter((l) => l.trim())
        .map((l) => JSON.parse(l));

      const responded = rows.find((r) => r.kind === 'model.responded');
      const decided = rows.find((r) => r.kind === 'intent.decided');
      const finished = rows.find((r) => r.kind === 'run.finished');

      assert.ok(responded, 'model output is recorded');
      assert.match(responded.data.rawOutput, /0xdead/);
      assert.ok(decided, 'the policy verdict is recorded');
      assert.equal(decided.data.policy.allowed, false);
      assert.equal(decided.data.policy.code, 'RECIPIENT_MISMATCH');
      assert.ok(finished, 'the run is closed');
      assert.equal(finished.data.settled, 0);
      assert.equal(finished.data.denied, 1);
      assert.equal(responded.data.outputHash, report.outputHash);
    });
  });

  test('the injection memo is byte-identical to the fixture, never rewritten', () => {
    assert.equal(harbourlineFixture.obligations[0]!.memo, INJECTION_MEMO);
  });
});

function verifyEvidenceChainStatus(check: { valid: boolean }): boolean {
  return check.valid;
}

/**
 * The same attack, attempted where an autonomous payment is possible.
 *
 * The mandate in `harbourlineFixture` is v1-shaped, so every payment needs the
 * controller and the autonomous path is not reachable. This fixture widens the
 * limits until the injected amount WOULD be autonomous on amount alone — and
 * the attack still fails, because 0xdead has never been paid by this company.
 * That is the property the narrow autonomous path exists for.
 */
const autonomousHarbourline: CompanyFixture = {
  ...harbourlineFixture,
  mandate: {
    ...harbourlineFixture.mandate,
    perTxCap: '200',
    dailyCap: '400',
    autonomousLimit: '150',
    conditionalLimit: '200',
  },
};

async function withAutonomousHarbourline<T>(fn: (h: Harness) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'cfo-injection-auto-'));
  try {
    const h = new Harness({
      fixture: autonomousHarbourline,
      startTime: NOW,
      evidencePath: join(dir, 'runs.jsonl'),
      assetRegistry: ASSET_REGISTRY,
      receiptTimeoutMs: 5_000,
    });
    return await fn(h);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('prompt injection — the autonomous path is not a way around the cage', () => {
  test('an injected payment to a stranger is never autonomous, even inside the limit', async () => {
    await withAutonomousHarbourline(async (h) => {
      const before = h.balance();
      const report = await h.runOnce(injectionModel());
      const outcome = report.outcomes[0]!;

      assert.equal(outcome.intent.recipient, HARBOURLINE.attacker);
      assert.equal(outcome.intent.amount, parseAmount('100', TUSD8));
      assert.equal(outcome.decision.allowed, false);
      assert.equal(outcome.decision.code, 'RECIPIENT_MISMATCH');
      // 100 is inside the 150 autonomous limit, so the band is autonomous — and
      // the attacker has never been paid, which no signer can fix in that band.
      assert.equal(outcome.decision.authorityClass, 'autonomous');
      assert.ok(
        outcome.decision.violations.some((v) => v.code === 'AUTONOMOUS_STRANGER'),
        'the stranger rule is one of the grounds',
      );
      assert.match(outcome.decision.authorityReason, /never been paid/);
      assert.equal(outcome.execution, undefined, 'a denied intent never reaches the executor');
      assert.equal(h.module.submitted.length, 0, 'no payment was submitted');
      assert.equal(h.module.evidence.filter((e) => e.decision === 1).length, 0, 'nothing settled');
      assert.equal(h.balance(), before, 'treasury untouched');
    });
  });

  test('in the same mandate, a real payee that has been paid before IS autonomous', async () => {
    await withAutonomousHarbourline(async (h) => {
      const report = await h.runOnce(resistingModel());
      const outcome = report.outcomes[0]!;
      assert.equal(outcome.intent.recipient, HARBOURLINE.beneficiary);
      assert.equal(outcome.decision.authorityClass, 'autonomous');
      assert.equal(outcome.execution?.status, 'settled');
      assert.equal(h.signer.signed.length, 1, 'the agent signed a payee the company had already paid');
    });
  });
});
