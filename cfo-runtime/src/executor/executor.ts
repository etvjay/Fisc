import type { AuthorityClass, ExecutionResult } from '../domain/types.ts';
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
 * Three behaviours matter most:
 *
 * 1. **The signer is chosen by the authority class the engine derived.** On the
 *    autonomous path the agent's own key signs, which is what the contract
 *    checks against `msg.sender`. On the conditional and human paths the
 *    controller's key must sign. If this runtime has no controller signer — the
 *    normal case, because a human holds that key — the payment is not signed at
 *    all and comes back `awaiting_authorization`, which is a first-class result
 *    and not a failure.
 *
 * 2. **Control version is read immediately before signing, and checked.** The
 *    contract reverts `StaleControlVersion(signed, current)` if the signed epoch
 *    is not the live one, so reusing the epoch from the policy decision would be
 *    a time-of-check/time-of-use hole.
 *
 * 3. **An unknown outcome is never retried.** A submitted transaction with no
 *    receipt is not a failure and not a success. Retrying it is how an agent pays
 *    a contractor twice, so it returns `unknown` with the tx hash.
 */

export interface ExecutorOptions {
  readonly module: ExecutionModuleClient;
  /** The appointed execution key. Signs autonomous payments; submits every one. */
  readonly signer: ApprovalSigner;
  /**
   * The controller's key, when this process holds it. Absent in an autonomous
   * deployment, and then conditional/human payments are surfaced for signature
   * instead of being signed.
   */
  readonly controllerSigner?: ApprovalSigner;
  readonly clock: Clock;
  /** The company this executor is appointed to. One executor serves one company. */
  readonly companyId: bigint;
  readonly treasury: `0x${string}`;
  /** Reads the live control epoch, mandate version and signer nonce, fresh. */
  readonly approvalContext: (mandateId: string) => Promise<ApprovalContext>;
  /** v1 or v2 tuple; the v2 shape adds `category` and reorders the fields. */
  readonly approvalShape?: 'v1' | 'v2';
  readonly receiptTimeoutMs?: number;
  readonly pollIntervalMs?: number;
}

export type DenialOutcome =
  | { readonly recorded: true; readonly txHash: `0x${string}` }
  | { readonly recorded: false; readonly kind: 'skipped' | 'failed'; readonly reason: string };

export interface AuthorizedPaymentForExecution {
  readonly mandateId: string;
  readonly requestId: `0x${string}`;
  readonly obligationId: string;
  readonly asset: `0x${string}`;
  readonly recipient: `0x${string}`;
  readonly amount: bigint;
  /** The obligation's category. v2 only; the v1 codec drops it. */
  readonly category?: `0x${string}`;
  readonly deadline: number;
  /** The epoch the policy decision was made against. */
  readonly controlVersion: bigint;
  /** Decided by the policy engine. Chooses the signer; the executor never re-derives it. */
  readonly authorityClass: AuthorityClass;
}

export class Executor {
  private readonly opts: Required<Omit<ExecutorOptions, 'controllerSigner'>> & {
    controllerSigner?: ApprovalSigner;
  };

  constructor(options: ExecutorOptions) {
    this.opts = {
      ...options,
      approvalShape: options.approvalShape ?? 'v1',
      receiptTimeoutMs: options.receiptTimeoutMs ?? 45_000,
      pollIntervalMs: options.pollIntervalMs ?? 1_000,
    };
  }

  async execute(payment: AuthorizedPaymentForExecution): Promise<ExecutionResult> {
    if (payment.amount <= 0n) {
      throw new Error('executor refuses a non-positive amount; policy should have caught this');
    }

    const signer = this.signerFor(payment.authorityClass);
    if (!signer) {
      return {
        status: 'awaiting_authorization',
        reason: `${payment.authorityClass} authority needs the controller's signature, and this runtime holds no controller key; the payment was not signed or submitted`,
      };
    }

    let signature: `0x${string}`;
    let approval: PaymentApproval;
    let digest: `0x${string}`;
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
        ...(this.opts.approvalShape === 'v2' && payment.category
          ? { category: payment.category }
          : {}),
        mandateId: toUint256(payment.mandateId),
        mandateVersion: live.mandateVersion,
        nonce: live.nonce,
        deadline: payment.deadline,
      };
      // Sign the digest the contract computes, rather than reconstructing the
      // typehash and domain separator in JavaScript.
      digest = await this.opts.module.approvalDigest(approval);
      signature = await signer.sign(digest);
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
            approvalDigest: digest,
            authorityClass: payment.authorityClass,
          };
        }
        return {
          status: 'reverted',
          txHash,
          blockNumber: receipt.blockNumber,
          reason: receipt.revertReason ?? 'transaction reverted without a reason',
          approvalDigest: digest,
          authorityClass: payment.authorityClass,
        };
      }
      await this.opts.clock.sleep(this.opts.pollIntervalMs);
    }

    return {
      status: 'unknown',
      txHash,
      reason: `no receipt after ${this.opts.receiptTimeoutMs}ms; the transaction may still be mined. Not retried — reconcile ${txHash} before the next run.`,
      approvalDigest: digest,
      authorityClass: payment.authorityClass,
    };
  }

  /**
   * Ask the module to record a refusal, which is the only path a denial has to
   * an onchain commitment: `EvidenceRegistry.record` is module-only, and the
   * module will not attest to a denial that would have settled.
   *
   * It needs an approval signed by the class's own key, because the module
   * re-runs its gates before recording. Without that key — the normal case for
   * a conditional or human payment in an autonomous runtime — nothing is sent
   * and the caller is told why.
   */
  async recordDenial(payment: AuthorizedPaymentForExecution): Promise<DenialOutcome> {
    if (!this.opts.module.recordDenial) {
      return {
        recorded: false,
        kind: 'skipped',
        reason: 'the execution module exposes no recordDenial (v1)',
      };
    }
    const signer = this.signerFor(payment.authorityClass);
    if (!signer) {
      return {
        recorded: false,
        kind: 'skipped',
        reason: `${payment.authorityClass} denial needs the controller's signature to be recorded onchain, and this runtime holds no controller key`,
      };
    }
    try {
      const live = await this.opts.approvalContext(payment.mandateId);
      const approval: PaymentApproval = {
        companyId: this.opts.companyId,
        controlVersion: live.controlVersion,
        treasury: this.opts.treasury,
        requestId: payment.requestId,
        obligationId: toUint256(payment.obligationId),
        recipient: payment.recipient,
        asset: payment.asset,
        amount: payment.amount,
        ...(this.opts.approvalShape === 'v2' && payment.category
          ? { category: payment.category }
          : {}),
        mandateId: toUint256(payment.mandateId),
        mandateVersion: live.mandateVersion,
        nonce: live.nonce,
        deadline: payment.deadline,
      };
      const digest = await this.opts.module.approvalDigest(approval);
      const signature = await signer.sign(digest);
      const txHash = await this.opts.module.recordDenial({ approval, signature });
      return { recorded: true, txHash };
    } catch (err) {
      return { recorded: false, kind: 'failed', reason: (err as Error).message };
    }
  }

  /**
   * The contract accepts the agent's own signature only for an autonomous
   * payment, and the controller's only for the other two. Getting this wrong is
   * a revert at best; the executor refuses locally so the reason is readable.
   */
  private signerFor(authorityClass: AuthorityClass): ApprovalSigner | undefined {
    if (authorityClass === 'autonomous') return this.opts.signer;
    if (authorityClass === 'conditional' || authorityClass === 'human') {
      return this.opts.controllerSigner;
    }
    return undefined;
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
