import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ModelClient } from '../src/domain/types.ts';
import { Harness } from '../src/scenarios/harness.ts';
import { ASSET_REGISTRY, MERIDIAN, NOW, meridianFixture } from '../src/scenarios/definitions.ts';
import { signatureFor } from '../src/chain/mock.ts';
import { verifyEvidenceChain } from '../src/evidence/log.ts';
import { POLICY_RULES, POLICY_VERSION, policyVersionOf } from '../src/policy/version.ts';
import { obligationContextHash, authorityClassCode } from '../src/evidence/registry.ts';

/**
 * The Evidence commitment: the onchain half of the audit trail.
 *
 * The local JSONL is the reasoning; the registry record is the commitment. Both
 * are asserted here, because a commitment that is only ever written to a log is
 * indistinguishable from one that was never made — which is exactly the failure
 * mode this project has been burned by before.
 */

const TUSD8 = '0x7a2b4c9e1f2d3a5b6c7d8e9f0a1b2c3d4e5f6071';

function proposing(obligationId: string, recipient: string, amount: string): ModelClient {
  const raw = JSON.stringify({
    intents: [{ obligationId, recipient, asset: TUSD8, amount, rationale: 'test proposal' }],
  });
  return {
    id: 'fixture:evidence',
    propose: async () => ({ modelId: 'fixture:evidence', raw, latencyMs: 0 }),
  };
}

async function withMeridian<T>(
  fn: (h: Harness, dir: string) => Promise<T>,
  opts: { holdControllerKey?: boolean; evidenceRegistryConfigured?: boolean } = {},
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'cfo-evidence-'));
  try {
    const h = new Harness({
      fixture: meridianFixture,
      startTime: NOW,
      evidencePath: join(dir, 'runs.jsonl'),
      assetRegistry: ASSET_REGISTRY,
      receiptTimeoutMs: 5_000,
      ...(opts.holdControllerKey ? { holdControllerKey: true } : {}),
      ...(opts.evidenceRegistryConfigured === false ? { evidenceRegistryConfigured: false } : {}),
    });
    return await fn(h, dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('evidence — the module writes the record, the runtime writes down the key', () => {
  test('a settlement is recorded by the module, keyed by the digest it verified', async () => {
    await withMeridian(async (h, dir) => {
      const report = await h.runOnce(
        proposing(MERIDIAN.repeat, MERIDIAN.beneficiaries.repeat, '20'),
      );
      assert.equal(report.outcomes[0]!.execution?.status, 'settled');

      const approval = h.module.submitted[0]!.approval;
      const digest = await h.module.approvalDigest(approval);
      const onchain = h.module.evidence;
      assert.equal(onchain.length, 1, 'the module writes one record per settlement');
      assert.equal(onchain[0]!.settlementDigest, digest);
      assert.equal(onchain[0]!.decision, 1);
      assert.equal(onchain[0]!.authorityClass, 1, 'autonomous');

      const rows = await readRows(dir);
      const row = rows.find((r) => r.kind === 'evidence.onchain');
      assert.ok(row, 'the local trail names the onchain record and who wrote it');
      assert.equal(row.data.settlementDigest, digest);
      assert.equal(row.data.decision, 1);
      assert.match(row.data.note, /written by ExecutionModule.executePayment/);
      assert.equal((await verifyEvidenceChain(join(dir, 'runs.jsonl'))).valid, true);
    });
  });

  test('a denial the runtime can sign is recorded through the module and emitted as PaymentDenied', async () => {
    await withMeridian(
      async (h, dir) => {
        const report = await h.runOnce(
          proposing(MERIDIAN.selfOriginated, MERIDIAN.beneficiaries.selfOriginated, '80'),
        );
        assert.equal(report.outcomes[0]!.decision.allowed, false);
        assert.equal(h.module.submitted.length, 0, 'no payment was submitted');

        const denials = h.module.evidence.filter((e) => e.decision === 2);
        assert.equal(denials.length, 1, 'the refusal has an onchain record');
        assert.equal(denials[0]!.authorityClass, 3, 'human');

        const rows = await readRows(dir);
        const committed = rows.find((r) => r.kind === 'evidence.committed');
        assert.ok(committed);
        assert.equal(committed.data.decision, 2);
        assert.match(committed.data.note, /recordDenial/);
        assert.equal(typeof committed.data.txHash, 'string');
      },
      { holdControllerKey: true },
    );
  });

  test('a denial the runtime cannot sign is marked skipped, not claimed as recorded', async () => {
    await withMeridian(async (h, dir) => {
      const report = await h.runOnce(
        proposing(MERIDIAN.selfOriginated, MERIDIAN.beneficiaries.selfOriginated, '80'),
      );
      assert.equal(report.outcomes[0]!.decision.allowed, false);
      assert.equal(h.module.evidence.filter((e) => e.decision === 2).length, 0);
      const rows = await readRows(dir);
      const skipped = rows.find((r) => r.kind === 'evidence.skipped' && r.data.decision === 2);
      assert.ok(skipped);
      assert.match(skipped.data.reason, /no controller key/);
    });
  });

  test('a module that refuses the denial record leaves a failed row, not a settlement change', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cfo-evidence-fail-'));
    try {
      const h = new Harness({
        fixture: meridianFixture,
        startTime: NOW,
        evidencePath: join(dir, 'runs.jsonl'),
        assetRegistry: ASSET_REGISTRY,
        receiptTimeoutMs: 5_000,
        holdControllerKey: true,
        failDenialRecord: true,
      });
      const report = await h.runOnce(
        proposing(MERIDIAN.selfOriginated, MERIDIAN.beneficiaries.selfOriginated, '80'),
      );
      assert.equal(report.outcomes[0]!.decision.allowed, false);
      assert.equal(report.failures.length, 0, 'evidence bookkeeping is not a payment failure');
      const rows = await readRows(dir);
      const failed = rows.find((r) => r.kind === 'evidence.failed');
      assert.ok(failed, 'the refusal to record is visible, not swallowed');
      assert.match(failed.data.reason, /NotExecutionModule/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('without an EvidenceRegistry the denial is skipped with that exact reason', async () => {
    await withMeridian(
      async (h, dir) => {
        await h.runOnce(
          proposing(MERIDIAN.selfOriginated, MERIDIAN.beneficiaries.selfOriginated, '80'),
        );
        const rows = await readRows(dir);
        const skipped = rows.find((r) => r.kind === 'evidence.skipped' && r.data.decision === 2);
        assert.ok(skipped);
        assert.match(skipped.data.reason, /no EvidenceRegistry is configured/);
      },
      { holdControllerKey: true, evidenceRegistryConfigured: false },
    );
  });
});

async function readRows(dir: string): Promise<{ kind: string; data: Record<string, any> }[]> {
  return (await readFile(join(dir, 'runs.jsonl'), 'utf8'))
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
}

describe('evidence — the two hashes mean what they say', () => {
  test('the policy version is a 32-byte hash of the rule list, and moves when the list does', () => {
    assert.match(POLICY_VERSION, /^0x[0-9a-f]{64}$/);
    assert.equal(POLICY_VERSION, policyVersionOf(POLICY_RULES));
    const withExtra = policyVersionOf([...POLICY_RULES, 'test/extra-rule']);
    assert.notEqual(withExtra, POLICY_VERSION);
    assert.notEqual(policyVersionOf([]), POLICY_VERSION);
  });

  test('the context hash is deterministic and moves when the terms it commits to move', () => {
    const base = {
      obligation: {
        obligationId: MERIDIAN.repeat,
        company: MERIDIAN.company,
        beneficiary: MERIDIAN.beneficiaries.repeat,
        asset: TUSD8 as `0x${string}`,
        amount: 20_000_000n,
        dueDate: NOW,
        memo: '',
        status: 'approved' as const,
      },
      mandateId: MERIDIAN.mandateId,
      mandateVersion: 1n,
      treasuryBalance: 500_000_000n,
      category: MERIDIAN_CATEGORY,
    };
    const a = obligationContextHash(base);
    const b = obligationContextHash(base);
    assert.equal(a, b);
    const moved = obligationContextHash({
      ...base,
      obligation: { ...base.obligation, amount: 21_000_000n },
    });
    assert.notEqual(moved, a);
  });

  test('the authority class code matches the contract enum', () => {
    assert.equal(authorityClassCode('none'), 0);
    assert.equal(authorityClassCode('autonomous'), 1);
    assert.equal(authorityClassCode('conditional'), 2);
    assert.equal(authorityClassCode('human'), 3);
  });

  test('the fixture signer is address-bound, so a signature names its signer', () => {
    const digest = `0x${'ab'.repeat(32)}` as const;
    assert.notEqual(signatureFor(MERIDIAN.agent, digest), signatureFor(MERIDIAN.controller, digest));
  });
});

const MERIDIAN_CATEGORY = `0x${'636f6d70656e736174696f6e'.padEnd(64, '0')}` as `0x${string}`;
