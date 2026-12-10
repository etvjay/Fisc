import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import type { ExecutionModuleClient, PaymentApproval, TxReceipt } from '../src/chain/types.ts';
import type { Address, Hex } from '../src/domain/types.ts';
import { Executor } from '../src/executor/executor.ts';
import { MockApprovalSigner } from '../src/chain/mock.ts';
import { FixedClock } from '../src/scenarios/harness.ts';
import { sha256 } from '../src/util/hash.ts';

/**
 * The executor's contract under failure. The load-bearing case is a submitted
 * transaction whose receipt never arrives: it must be reported as `unknown` with
 * the hash, never retried, never reported as settled. Retrying an unknown is how
 * an agent pays a contractor twice.
 */

const TUSD8 = '0x7a2b4c9e1f2d3a5b6c7d8e9f0a1b2c3d4e5f6071' as Address;
const RECIPIENT = '0x0c07a2e4b6d8f0a1c3e5b7d9f1a2c4e6b8d0f2a4' as Address;
const AGENT = '0x9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c' as Address;
const NOW = 1_766_000_000;

const TREASURY = '0x1100a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2' as Address;

const payment = {
  mandateId: '1',
  requestId: `0x${'ab'.repeat(32)}` as Hex,
  obligationId: '1001',
  asset: TUSD8,
  recipient: RECIPIENT,
  amount: 15n * 10n ** 6n,
  deadline: NOW + 900,
  controlVersion: 7n,
  authorityClass: 'autonomous' as const,
};

const approvalContext = async () => ({ controlVersion: 7n, mandateVersion: 1n, nonce: 1n });

type ModuleBehaviour =
  | { kind: 'success'; settlementId?: string }
  | { kind: 'reverted'; reason: string }
  | { kind: 'never' }
  | { kind: 'throw-on-submit'; message: string }
  | { kind: 'settles-then-unknown' };

class ScriptedModule implements ExecutionModuleClient {
  readonly submits: PaymentApproval[] = [];
  receiptsRequested = 0;
  private readonly behaviour: ModuleBehaviour;
  constructor(behaviour: ModuleBehaviour) {
    this.behaviour = behaviour;
  }

  async approvalDigest(approval: PaymentApproval): Promise<Hex> {
    return `0x${sha256(`digest:${approval.obligationId}`).replace('sha256:', '').slice(0, 64)}` as Hex;
  }

  async submitPayment(input: { approval: PaymentApproval; signature: Hex }): Promise<Hex> {
    this.submits.push(input.approval);
    if (this.behaviour.kind === 'throw-on-submit') throw new Error(this.behaviour.message);
    return `0x${Buffer.from(String(input.approval.requestId)).toString('hex').padEnd(64, '0').slice(0, 64)}` as Hex;
  }

  async waitForReceipt(): Promise<TxReceipt | null> {
    this.receiptsRequested += 1;
    switch (this.behaviour.kind) {
      case 'success':
        return { status: 'success', blockNumber: 42, settlementId: this.behaviour.settlementId ?? 'settlement_1' };
      case 'reverted':
        return { status: 'reverted', blockNumber: 42, revertReason: this.behaviour.reason };
      case 'never':
        return null;
      case 'throw-on-submit':
        return null;
      case 'settles-then-unknown':
        return null;
    }
  }
}

function executorWith(
  module: ExecutionModuleClient,
  timeoutMs = 300,
  ctx: () => Promise<{ controlVersion: bigint; mandateVersion: bigint; nonce: bigint }> = approvalContext,
) {
  const clock = new FixedClock(NOW);
  return {
    executor: new Executor({
      module,
      signer: new MockApprovalSigner(AGENT),
      clock,
      companyId: 1n,
      treasury: TREASURY,
      approvalContext: ctx,
      receiptTimeoutMs: timeoutMs,
      pollIntervalMs: 50,
    }),
    clock,
  };
}

describe('executor — success', () => {
  test('returns the settlement id and tx hash on success', async () => {
    const module = new ScriptedModule({ kind: 'success', settlementId: 'settlement_7' });
    const { executor } = executorWith(module);
    const result = await executor.execute(payment);
    assert.equal(result.status, 'settled');
    assert.equal(result.settlementId, 'settlement_7');
    assert.equal(result.blockNumber, 42);
    assert.match(result.txHash!, /^0x[0-9a-f]+$/);
  });

  test('signs the exact payment it was given, with no model field present', async () => {
    const module = new ScriptedModule({ kind: 'success' });
    const signer = new MockApprovalSigner(AGENT);
    const executor = new Executor({
      module,
      signer,
      clock: new FixedClock(NOW),
      companyId: 1n,
      treasury: TREASURY,
      approvalContext,
      receiptTimeoutMs: 300,
      pollIntervalMs: 50,
    });
    await executor.execute(payment);
    assert.equal(module.submits.length, 1);
    const submitted = module.submits[0]!;
    assert.equal(submitted.obligationId, 1001n);
    assert.equal(submitted.amount, 15n * 10n ** 6n);
    assert.equal(submitted.recipient, RECIPIENT);
    assert.equal(submitted.controlVersion, 7n, 'the live epoch is signed, not a placeholder');
    assert.equal(submitted.treasury, TREASURY);
    assert.equal(signer.signed.length, 1, 'the contract digest was signed');
  });
});

describe('executor — failure states are distinct', () => {
  test('a reverted transaction reports the revert reason', async () => {
    const module = new ScriptedModule({ kind: 'reverted', reason: 'exceeds per-transaction cap' });
    const { executor } = executorWith(module);
    const result = await executor.execute(payment);
    assert.equal(result.status, 'reverted');
    assert.equal(result.reason, 'exceeds per-transaction cap');
    assert.ok(result.txHash);
  });

  test('a submission that throws is submit_failed with no hash, and is retryable', async () => {
    const module = new ScriptedModule({ kind: 'throw-on-submit', message: 'insufficient funds for gas' });
    const { executor } = executorWith(module);
    const result = await executor.execute(payment);
    assert.equal(result.status, 'submit_failed');
    assert.equal(result.txHash, undefined);
    assert.match(result.reason!, /insufficient funds for gas/);
  });

  test('no receipt before the deadline is UNKNOWN with the tx hash, never settled', async () => {
    const module = new ScriptedModule({ kind: 'never' });
    const { executor } = executorWith(module, 300);
    const result = await executor.execute(payment);
    assert.equal(result.status, 'unknown');
    assert.ok(result.txHash, 'the hash must be kept so a human can reconcile');
    assert.equal(result.settlementId, undefined);
    assert.match(result.reason!, /Not retried/);
  });

  test('an unknown outcome is never retried — exactly one submit happens', async () => {
    const module = new ScriptedModule({ kind: 'never' });
    const { executor } = executorWith(module, 200);
    await executor.execute(payment);
    assert.equal(module.submits.length, 1, 'a second submit would be a double payment');
  });

  test('the executor refuses a non-positive amount outright', async () => {
    const module = new ScriptedModule({ kind: 'success' });
    const { executor } = executorWith(module);
    await assert.rejects(() => executor.execute({ ...payment, amount: 0n }), /non-positive/);
    assert.equal(module.submits.length, 0);
  });
});

describe('executor — control version is live, not a placeholder', () => {
  test('signs the epoch read at signing time', async () => {
    const module = new ScriptedModule({ kind: 'success' });
    const { executor } = executorWith(module, 300, async () => ({
      controlVersion: 42n,
      mandateVersion: 3n,
      nonce: 9n,
    }));
    await executor.execute({ ...payment, controlVersion: 42n });
    const submitted = module.submits[0]!;
    assert.equal(submitted.controlVersion, 42n, 'the live epoch, never 0n');
    assert.equal(submitted.mandateVersion, 3n);
    assert.equal(submitted.nonce, 9n);
  });

  test('a stale epoch refuses to sign instead of sending a doomed transaction', async () => {
    const module = new ScriptedModule({ kind: 'success' });
    const { executor } = executorWith(module, 300, async () => ({
      controlVersion: 8n,
      mandateVersion: 1n,
      nonce: 1n,
    }));
    const result = await executor.execute({ ...payment, controlVersion: 7n });
    assert.equal(result.status, 'submit_failed');
    assert.match(result.reason!, /control version moved from 7 to 8/);
    assert.equal(module.submits.length, 0, 'nothing was submitted');
  });

  test('the signature is over the contract digest, not a locally built one', async () => {
    const module = new ScriptedModule({ kind: 'success' });
    const signer = new MockApprovalSigner(AGENT);
    const executor = new Executor({
      module,
      signer,
      clock: new FixedClock(NOW),
      companyId: 1n,
      treasury: TREASURY,
      approvalContext,
      receiptTimeoutMs: 300,
      pollIntervalMs: 50,
    });
    await executor.execute(payment);
    const expected = await module.approvalDigest(module.submits[0]!);
    assert.equal(signer.signed[0], expected);
  });
});
