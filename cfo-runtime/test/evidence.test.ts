import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ModelClient } from '../src/domain/types.ts';
import { Harness } from '../src/scenarios/harness.ts';
import { ASSET_REGISTRY, MERIDIAN, NOW, meridianFixture } from '../src/scenarios/definitions.ts';
import { MockEvidenceRegistry, signatureFor } from '../src/chain/mock.ts';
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
  opts: { registry?: MockEvidenceRegistry; holdControllerKey?: boolean } = {},
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'cfo-evidence-'));
  try {
    const h = new Harness({
      fixture: meridianFixture,
      startTime: NOW,
      evidencePath: join(dir, 'runs.jsonl'),
      assetRegistry: ASSET_REGISTRY,
      receiptTimeoutMs: 5_000,
      ...(opts.registry ? { evidenceRegistry: opts.registry } : {}),
      ...(opts.holdControllerKey ? { holdControllerKey: true } : {}),
    });
    return await fn(h, dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('evidence — a settlement commits what it read and which rules judged it', () => {
  test('an allowed payment commits decision=1 with its class and the verified digest', async () => {
    const registry = new MockEvidenceRegistry();
    await withMeridian(
      async (h) => {
        const report = await h.runOnce(
          proposing(MERIDIAN.repeat, MERIDIAN.beneficiaries.repeat, '20'),
        );
        assert.equal(report.outcomes[0]!.execution?.status, 'settled');
        assert.equal(registry.records.length, 1);

        const record = registry.records[0]!;
        const approval = h.module.submitted[0]!.approval;
        const digest = await h.module.approvalDigest(approval);
        assert.equal(record.decision, 1);
        assert.equal(record.authorityClass, 1, 'autonomous');
        assert.equal(record.policyVersion, POLICY_VERSION);
        assert.match(record.contextHash, /^0x[0-9a-f]{64}$/);
        assert.equal(record.settlementDigest, digest, 'keyed by the digest the contract verified');
        assert.equal(record.obligationId, BigInt(MERIDIAN.repeat));
        assert.equal(record.companyId, 1n);
      },
      { registry },
    );
  });

  test('a denial is committed too, with decision=2 and no settlement digest to key on', async () => {
    const registry = new MockEvidenceRegistry();
    await withMeridian(
      async (h) => {
        const report = await h.runOnce(
          proposing(
            MERIDIAN.selfOriginated,
            MERIDIAN.beneficiaries.selfOriginated,
            '80',
          ),
        );
        assert.equal(report.outcomes[0]!.decision.allowed, false);
        assert.equal(registry.records.length, 1);
        const record = registry.records[0]!;
        assert.equal(record.decision, 2);
        assert.equal(record.authorityClass, 3, 'human');
        assert.match(record.settlementDigest, /^0x[0-9a-f]{64}$/);
        assert.equal(h.module.submitted.length, 0, 'nothing was submitted for the denial');
      },
      { registry },
    );
  });

  test('the local trail records the commitment and its transaction hash', async () => {
    const registry = new MockEvidenceRegistry();
    await withMeridian(
      async (h, dir) => {
        await h.runOnce(proposing(MERIDIAN.repeat, MERIDIAN.beneficiaries.repeat, '20'));
        const rows = (await readFile(join(dir, 'runs.jsonl'), 'utf8'))
          .split('\n')
          .filter((l) => l.trim())
          .map((l) => JSON.parse(l));
        const committed = rows.find((r) => r.kind === 'evidence.committed');
        assert.ok(committed, 'the commitment is recorded locally as well');
        assert.equal(committed.data.policyVersion, POLICY_VERSION);
        assert.equal(committed.data.decision, 1);
        assert.equal(typeof committed.data.txHash, 'string');
        assert.equal((await verifyEvidenceChain(join(dir, 'runs.jsonl'))).valid, true);
      },
      { registry },
    );
  });

  test('without a registry the trail says so: an evidence.skipped row and no commitment', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cfo-evidence-none-'));
    try {
      const h = new Harness({
        fixture: meridianFixture,
        startTime: NOW,
        evidencePath: join(dir, 'runs.jsonl'),
        assetRegistry: ASSET_REGISTRY,
        receiptTimeoutMs: 5_000,
        withoutEvidenceRegistry: true,
      });
      const report = await h.runOnce(
        proposing(MERIDIAN.repeat, MERIDIAN.beneficiaries.repeat, '20'),
      );
      assert.equal(report.outcomes[0]!.execution?.status, 'settled');
      const rows = (await readFile(join(dir, 'runs.jsonl'), 'utf8'))
        .split('\n')
        .filter((l) => l.trim())
        .map((l) => JSON.parse(l));
      assert.ok(rows.some((r) => r.kind === 'evidence.skipped'), 'the gap is named');
      assert.ok(!rows.some((r) => r.kind === 'evidence.committed'), 'nothing was claimed');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('a registry failure is recorded and never undoes a settlement', async () => {
    const registry = new MockEvidenceRegistry({ fail: true });
    await withMeridian(
      async (h, dir) => {
        const report = await h.runOnce(
          proposing(MERIDIAN.repeat, MERIDIAN.beneficiaries.repeat, '20'),
        );
        assert.equal(report.outcomes[0]!.execution?.status, 'settled', 'the payment still happened');
        assert.equal(report.failures.length, 0, 'a bookkeeping failure is not a payment failure');
        const rows = (await readFile(join(dir, 'runs.jsonl'), 'utf8'))
          .split('\n')
          .filter((l) => l.trim())
          .map((l) => JSON.parse(l));
        const failed = rows.find((r) => r.kind === 'evidence.failed');
        assert.ok(failed, 'the failure is visible, not swallowed');
        assert.match(failed.data.error, /NotExecutionModule/);
      },
      { registry },
    );
  });
});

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
