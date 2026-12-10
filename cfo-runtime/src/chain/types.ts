import type {
  Address,
  Hex,
  Mandate,
  Obligation,
  Settlement,
  TreasuryState,
} from '../domain/types.ts';

/**
 * Read side of the company. Bound either to fixtures (tests, recorded demo) or
 * to the real contracts in `adapter.ts`.
 *
 * Every method returns a fresh read. The runner calls these twice per intent —
 * once to build the model's context and once immediately before the policy
 * engine decides — because a mandate can be revoked in between.
 */
export interface ChainReader {
  /** `MandateRegistry.mandateOf(uint256)`. */
  getMandate(mandateId: string): Promise<Mandate | null>;
  /** `ObligationManager.obligationOf(uint256)`. */
  getObligation(obligationId: string): Promise<Obligation | null>;
  /** Approved and proposed. This is what the model is offered. */
  listOpenObligations(company: Address): Promise<Obligation[]>;
  /** Every obligation, any status. Used for referential integrity in the schema. */
  listAllObligations(company: Address): Promise<Obligation[]>;
  /** `CompanyTreasury.balanceOf(asset)`. */
  getTreasury(company: Address): Promise<TreasuryState>;
  /** `MandateRegistry.spendOf(companyId, asset).daySpent`. */
  getDailySpent(company: Address): Promise<bigint>;
  /** `MandateRegistry.spendOf(companyId, asset).monthSpent`. */
  getMonthlySpent(company: Address): Promise<bigint>;
  listRecentSettlements(company: Address, limit: number): Promise<Settlement[]>;
  /** `CompanyRegistry.controlVersion(companyId)` — read fresh before signing. */
  getControlVersion(company: Address): Promise<bigint>;
  /** `MandateRegistry.isHalted(companyId)` — the durable per-company spending latch. */
  isHalted(company: Address): Promise<boolean>;
}

/**
 * The signed payload, field for field, in the order the contract hashes it.
 *
 * `PaymentApproval(uint256 companyId,uint256 controlVersion,address treasury,
 *  bytes32 requestId,uint256 obligationId,address recipient,address asset,
 *  uint256 amount,uint256 mandateId,uint256 mandateVersion,uint256 nonce,
 *  uint256 deadline)`
 *
 * There is no `agentId`: the agent is resolved from `msg.sender` onchain.
 */
export interface PaymentApproval {
  readonly companyId: bigint;
  readonly controlVersion: bigint;
  readonly treasury: Address;
  readonly requestId: Hex;
  readonly obligationId: bigint;
  readonly recipient: Address;
  readonly asset: Address;
  readonly amount: bigint;
  readonly mandateId: bigint;
  readonly mandateVersion: bigint;
  readonly nonce: bigint;
  readonly deadline: number;
}

export type ReceiptStatus = 'success' | 'reverted';

export interface TxReceipt {
  readonly status: ReceiptStatus;
  readonly blockNumber: number;
  readonly settlementId?: string;
  readonly revertReason?: string;
}

/**
 * Write side, matching `ExecutionModule`.
 *
 * `approvalDigest` is a view on the contract, and the signer signs its return
 * value directly. That deliberately avoids reconstructing the EIP-712 typehash or
 * domain separator in JavaScript — the two classic ways a client silently signs
 * something the contract will not accept.
 */
export interface ExecutionModuleClient {
  /** `ExecutionModule.approvalDigest(approval)`. */
  approvalDigest(approval: PaymentApproval): Promise<Hex>;
  /** `ExecutionModule.executePayment(approval, signature)`. Sent by the agent's key. */
  submitPayment(input: { approval: PaymentApproval; signature: Hex }): Promise<Hex>;
  /**
   * Returns `null` when it gives up waiting — a null is not a failure, it is an
   * unknown, and the executor must treat it as such.
   */
  waitForReceipt(txHash: Hex, opts: { timeoutMs: number }): Promise<TxReceipt | null>;
}

/** Signs a digest with the agent's scoped execution key. */
export interface ApprovalSigner {
  sign(digest: Hex): Promise<Hex>;
  readonly address: Address;
}

/** Values that must be read immediately before signing, not reused from a decision. */
export interface ApprovalContext {
  readonly controlVersion: bigint;
  readonly mandateVersion: bigint;
  readonly nonce: bigint;
}

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const systemClock: Clock = {
  now: () => Math.floor(Date.now() / 1000),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};
