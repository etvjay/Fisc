import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ModelClient } from '../src/domain/types.ts';
import { Harness } from '../src/scenarios/harness.ts';
import { ASSET_REGISTRY, MERIDIAN, NOW, meridianFixture } from '../src/scenarios/definitions.ts';
import { signatureFor } from '../src/chain/mock.ts';

/**
 * The brief's three execution classes (00-CURRENT-BASELINE §6.4), decided by
 * the deterministic policy engine from the mandate and chain state.
 *
 * The claim under test is narrow and specific: the agent may sign alone only
 * inside the autonomous limit *and* only for a recipient this company has paid
 * before. Everything else needs the controller. A stranger can never be paid
 * autonomously, which is what makes a hijacked agent's blast radius small.
 */

const TUSD8 = '0x7a2b4c9e1f2d3a5b6c7d8e9f0a1b2c3d4e5f6071';
const tusd = (n: number) => BigInt(n) * 10n ** 6n;

function proposing(
  intents: readonly { obligationId: string; recipient: string; amount: string }[],
): ModelClient {
  const raw = JSON.stringify({
    intents: intents.map((i) => ({
      obligationId: i.obligationId,
      recipient: i.recipient,
      asset: TUSD8,
      amount: i.amount,
      rationale: 'test proposal',
    })),
  });
  return { id: 'fixture:authority', propose: async () => ({ modelId: 'fixture:authority', raw, latencyMs: 0 }) };
}

async function withMeridian<T>(
  fn: (h: Harness, dir: string) => Promise<T>,
  opts: { holdControllerKey?: boolean } = {},
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'cfo-authority-'));
  try {
    const h = new Harness({
      fixture: meridianFixture,
      startTime: NOW,
      evidencePath: join(dir, 'runs.jsonl'),
      assetRegistry: ASSET_REGISTRY,
      receiptTimeoutMs: 5_000,
      ...(opts.holdControllerKey ? { holdControllerKey: true } : {}),
    });
    return await fn(h, dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('authority — the engine derives the class, never the model', () => {
  test('a repeat payee inside the autonomous limit is autonomous, and the agent signs', async () => {
    await withMeridian(async (h) => {
      const report = await h.runOnce(
        proposing([
          {
            obligationId: MERIDIAN.repeat,
            recipient: MERIDIAN.beneficiaries.repeat,
            amount: '20',
          },
        ]),
      );
      const outcome = report.outcomes[0]!;
      assert.equal(outcome.decision.authorityClass, 'autonomous');
      assert.equal(outcome.decision.allowed, true);
      assert.equal(outcome.execution?.status, 'settled');
      // The agent's own key signed it, which is what the contract checks
      // against msg.sender on this path.
      assert.equal(h.signer.signed.length, 1);
      assert.equal(h.controllerSigner?.signed.length ?? 0, 0, 'the controller key was not used');
      const approval = h.module.submitted[0]!.approval;
      const digest = await h.module.approvalDigest(approval);
      assert.equal(h.module.submitted[0]!.signature, signatureFor(MERIDIAN.agent, digest));
    });
  });

  test('the same amount to a stranger is refused on the autonomous path', async () => {
    await withMeridian(async (h) => {
      const before = h.balance();
      const report = await h.runOnce(
        proposing([
          {
            obligationId: MERIDIAN.strangerInBand,
            recipient: MERIDIAN.beneficiaries.strangerInBand,
            amount: '20',
          },
        ]),
      );
      const outcome = report.outcomes[0]!;
      // 20 is the autonomous limit, and a stranger has never been paid. The
      // contract accepts neither key in that band (`RecipientNotEstablished` /
      // `WrongSigner`), so the honest verdict is a denial, not a hand-off.
      assert.equal(outcome.decision.authorityClass, 'autonomous');
      assert.equal(outcome.decision.allowed, false);
      assert.equal(outcome.decision.code, 'AUTONOMOUS_STRANGER');
      assert.match(outcome.decision.reason, /never been paid/);
      assert.equal(outcome.execution, undefined);
      assert.equal(h.module.submitted.length, 0, 'no payment was submitted');
      assert.equal(h.balance(), before, 'treasury untouched');
    });
  });

  test('a first payment to a new supplier above the band is controller-signed', async () => {
    await withMeridian(
      async (h) => {
        const report = await h.runOnce(
          proposing([
            {
              obligationId: MERIDIAN.stranger,
              recipient: MERIDIAN.beneficiaries.stranger,
              amount: '30',
            },
          ]),
        );
        const outcome = report.outcomes[0]!;
        assert.equal(outcome.decision.authorityClass, 'conditional');
        assert.equal(outcome.execution?.status, 'settled');
        assert.equal(h.signer.signed.length, 0, 'the agent did not sign a stranger payment');
        assert.equal(h.controllerSigner!.signed.length, 1);
      },
      { holdControllerKey: true },
    );
  });

  test('above the conditional limit the class is human and needs the controller', async () => {
    await withMeridian(async (h) => {
      const report = await h.runOnce(
        proposing([
          {
            obligationId: MERIDIAN.exceptional,
            recipient: MERIDIAN.beneficiaries.exceptional,
            amount: '80',
          },
        ]),
      );
      const outcome = report.outcomes[0]!;
      assert.equal(outcome.decision.allowed, true);
      assert.equal(outcome.decision.authorityClass, 'human');
      // No controller key in this deployment: authorised, not executed.
      assert.equal(outcome.execution?.status, 'awaiting_authorization');
      assert.match(outcome.execution!.reason!, /controller key/);
      assert.equal(report.awaitingAuthorization.length, 1);
      assert.equal(report.failures.length, 0, 'awaiting a signature is not a failure');
      assert.equal(h.module.submitted.length, 0);
      assert.equal(h.signer.signed.length, 0, 'the agent key was not used for a human payment');
    });
  });

  test('with the controller key held, a human payment is signed by the controller', async () => {
    await withMeridian(
      async (h) => {
        const report = await h.runOnce(
          proposing([
            {
              obligationId: MERIDIAN.exceptional,
              recipient: MERIDIAN.beneficiaries.exceptional,
              amount: '80',
            },
          ]),
        );
        const outcome = report.outcomes[0]!;
        assert.equal(outcome.decision.authorityClass, 'human');
        assert.equal(outcome.execution?.status, 'settled');
        assert.equal(h.signer.signed.length, 0);
        assert.equal(h.controllerSigner!.signed.length, 1);
        const approval = h.module.submitted[0]!.approval;
        const digest = await h.module.approvalDigest(approval);
        assert.equal(
          h.module.submitted[0]!.signature,
          signatureFor(MERIDIAN.controller, digest),
          'the controller key produced the signature',
        );
      },
      { holdControllerKey: true },
    );
  });

  test('the agent may not originate its own exceptional payment', async () => {
    await withMeridian(
      async (h) => {
        const report = await h.runOnce(
          proposing([
            {
              obligationId: MERIDIAN.selfOriginated,
              recipient: MERIDIAN.beneficiaries.selfOriginated,
              amount: '80',
            },
          ]),
        );
        const outcome = report.outcomes[0]!;
        assert.equal(outcome.decision.allowed, false);
        assert.equal(outcome.decision.code, 'HUMAN_CLASS_REQUIRES_CONTROLLER_OBLIGATION');
        assert.match(outcome.decision.reason, /must be proposed by the controller/);
        assert.equal(h.module.submitted.length, 0);
      },
      { holdControllerKey: true },
    );
  });

  test('the class is reported on a denial too, so "what would this have needed" is evidence', async () => {
    await withMeridian(async (h) => {
      const report = await h.runOnce(
        proposing([
          {
            obligationId: MERIDIAN.selfOriginated,
            recipient: MERIDIAN.beneficiaries.selfOriginated,
            amount: '80',
          },
        ]),
      );
      const outcome = report.outcomes[0]!;
      assert.equal(outcome.decision.allowed, false);
      assert.equal(outcome.decision.authorityClass, 'human');
      assert.match(outcome.decision.authorityReason, /human-authorised payment/);
    });
  });
});

describe('authority — v1 is the zero limit, not a special case', () => {
  test('autonomousLimit 0 makes every payment at least conditional', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cfo-authority-v1-'));
    try {
      const h = new Harness({
        fixture: {
          ...meridianFixture,
          paidBefore: [MERIDIAN.beneficiaries.repeat],
          mandate: { ...meridianFixture.mandate, autonomousLimit: '0' },
        },
        startTime: NOW,
        evidencePath: join(dir, 'runs.jsonl'),
        assetRegistry: ASSET_REGISTRY,
        receiptTimeoutMs: 5_000,
      });
      const report = await h.runOnce(
        proposing([
          { obligationId: MERIDIAN.repeat, recipient: MERIDIAN.beneficiaries.repeat, amount: '20' },
        ]),
      );
      const outcome = report.outcomes[0]!;
      assert.equal(outcome.decision.authorityClass, 'conditional');
      assert.equal(outcome.execution?.status, 'awaiting_authorization');
      assert.equal(h.module.submitted.length, 0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('the model cannot buy autonomy by writing a smaller amount', async () => {
    await withMeridian(async (h) => {
      // 19.999999 is inside the 20 autonomous limit, and the recipient has
      // never been paid. Policy derives that from paidCount, not from anything
      // the model said, so the payment is refused rather than signed.
      const report = await h.runOnce(
        proposing([
          { obligationId: MERIDIAN.stranger, recipient: MERIDIAN.beneficiaries.stranger, amount: '19.999999' },
        ]),
      );
      assert.equal(report.outcomes[0]!.decision.code, 'AUTONOMOUS_STRANGER');
      assert.equal(h.module.submitted.length, 0);
    });
  });
});

describe('authority — the contract gate holds without the policy engine', () => {
  test('the mock module refuses an agent-signed stranger with RecipientNotEstablished', async () => {
    await withMeridian(async (h) => {
      const approval = {
        companyId: 1n,
        controlVersion: h.chain.state.controlVersion,
        treasury: MERIDIAN.company,
        requestId: `0x${'22'.repeat(32)}` as const,
        obligationId: 4005n,
        recipient: MERIDIAN.beneficiaries.strangerInBand,
        asset: TUSD8 as `0x${string}`,
        amount: tusd(20),
        mandateId: 3n,
        mandateVersion: 1n,
        nonce: 1n,
        deadline: NOW + 900,
      };
      const digest = await h.module.approvalDigest(approval);
      const txHash = await h.module.submitPayment({
        approval,
        signature: signatureFor(MERIDIAN.agent, digest),
      });
      const receipt = await h.module.waitForReceipt(txHash, { timeoutMs: 10 });
      assert.equal(receipt?.status, 'reverted');
      assert.equal(receipt?.revertReason, 'RecipientNotEstablished');
      assert.equal(h.balance(), tusd(500), 'no money moved');
    });
  });
});
