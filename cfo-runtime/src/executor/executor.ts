import type { ExecutionResult } from '../domain/types.ts';
import type {
  ApprovalContext,
  ApprovalSigner,
  Clock,
  ExecutionModuleClient,
  PaymentApproval,
} from '../chain/types.ts';

/**
 * The executor. It signs an already-authorised payment and waits for the receipt.
 *
 * It never decides anything: it receives an `AuthorizedPayment` that the policy
 * engine derived from the obligation, and it refuses to run if that object is
 * missing or malformed. The model never reaches this file.
 *
 * Two behaviours matter most:
 *
 * 1. **Control version is read immediately before signing, and checked.** The
 *    contract reverts `StaleControlVersion(signed, current)` if the signed epoch
 *    is not the live one, so reusing the epoch from the policy decision would be
 *    a time-of-check/time-of-use hole. If the epoch moved, the executor refuses
 *    to sign and reports it — it does not sign a value it knows is stale.
 *
 * 2. **An unknown outcome is never retried.** A submitted transaction with no
 *    receipt is not a failure and not a success. Retrying it is how an agent pays
 *    a contractor twice, so it returns `unknown` with the tx hash and the caller
 *    records it as an open question for a human.
 */

export interface ExecutorOptions {
  readonly module: ExecutionModuleClient;
  readonly signer: ApprovalSigner;
  readonly clock: Clock;
  /** The company this executor is appointed to. One executor serves one company. */
  readonly companyId: bigint;
  readonly treasury: `0x${string}`;
  /** Reads the live control epoch, mandate version and signer nonce, fresh. */
  readonly approvalContext: (mandateId: string) => Promise<ApprovalContext>;
  readonly receiptTimeoutMs?: number;
  readonly pollIntervalMs?: number;
}

export interface AuthorizedPaymentForExecution {
  readonly mandateId: string;
  readonly requestId: `0x${string}`;
  readonly obligationId: string;
  readonly asset: `0x${string}`;
  readonly recipient: `0x${string}`;
  readonly amount: bigint;
  readonly deadline: number;
  /** The epoch the policy decision was made against. */
  readonly controlVersion: bigint;
}

export class Executor {
  private readonly opts: Required<ExecutorOptions>;

  constructor(options: ExecutorOptions) {
    this.opts = {
      ...options,
      receiptTimeoutMs: options.receiptTimeoutMs ?? 45_000,
      pollIntervalMs: options.pollIntervalMs ?? 1_000,
    };
  }

  async execute(payment: AuthorizedPaymentForExecution): Promise<ExecutionResult> {
    if (payment.amount <= 0n) {
      throw new Error('executor refuses a non-positive amount; policy should have caught this');
    }

    let signature: `0x${string}`;
    let approval: PaymentApproval;
    try {
      const live = await this.opts.approvalContext(payment.mandateId);
      if (live.controlVersion !== payment.controlVersion) {
        return {
          status: 'submit_failed',
          reason: `control version moved from ${payment.controlVersion} to ${live.controlVersion} between the decision and signing; refusing to sign a stale approval`,
        };
      }
      approval = {
        companyId: this.opts.companyId,
        controlVersion: live.controlVersion,
        treasury: this.opts.treasury,
        requestId: payment.requestId,
        obligationId: toUint256(payment.obligationId),
        recipient: payment.recipient,
        asset: payment.asset,
        amount: payment.amount,
        mandateId: toUint256(payment.mandateId),
        mandateVersion: live.mandateVersion,
        nonce: live.nonce,
        deadline: payment.deadline,
      };
      // Sign the digest the contract computes, rather than reconstructing the
      // typehash and domain separator in JavaScript.
      const digest = await this.opts.module.approvalDigest(approval);
      signature = await this.opts.signer.sign(digest);
    } catch (err) {
      // Nothing was submitted, so nothing is in flight and a retry is safe.
      return { status: 'submit_failed', reason: (err as Error).message };
    }

    let txHash: `0x${string}`;
    try {
      txHash = await this.opts.module.submitPayment({ approval, signature });
    } catch (err) {
      return { status: 'submit_failed', reason: (err as Error).message };
    }

    const startedAt = this.opts.clock.now() * 1000;
    while (this.opts.clock.now() * 1000 - startedAt < this.opts.receiptTimeoutMs) {
      const receipt = await this.opts.module.waitForReceipt(txHash, {
        timeoutMs: Math.max(
          0,
          startedAt + this.opts.receiptTimeoutMs - this.opts.clock.now() * 1000,
        ),
      });
      if (receipt) {
        if (receipt.status === 'success') {
          return {
            status: 'settled',
            txHash,
            settlementId: receipt.settlementId,
            blockNumber: receipt.blockNumber,
          };
        }
        return {
          status: 'reverted',
          txHash,
          blockNumber: receipt.blockNumber,
          reason: receipt.revertReason ?? 'transaction reverted without a reason',
        };
      }
      await this.opts.clock.sleep(this.opts.pollIntervalMs);
    }

    return {
      status: 'unknown',
      txHash,
      reason: `no receipt after ${this.opts.receiptTimeoutMs}ms; the transaction may still be mined. Not retried — reconcile ${txHash} before the next run.`,
    };
  }
}

/** Obligation and mandate ids are `uint256` onchain; fixtures use readable slugs. */
export function toUint256(id: string): bigint {
  if (!/^\d+$/.test(id)) {
    throw new Error(
      `onchain ids are uint256; "${id}" is a fixture-only identifier and cannot be signed`,
    );
  }
  return BigInt(id);
}
