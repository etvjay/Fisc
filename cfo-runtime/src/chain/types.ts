import type {
  Address,
  Hex,
  Instrument,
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
  /**
   * `ExecutionModule.paidCount(recipient)` — how many settlements this company
   * has made to the address. Zero is what makes the autonomous path refuse:
   * a stranger has never been paid.
   */
  getPaidCount(company: Address, recipient: Address): Promise<bigint>;
  /** `CompanyRegistry.controllerOf(companyId)`, via governance on v2. */
  getController(company: Address): Promise<Address>;
  /** `ParticipationRegistry.instrumentsOf(companyId)` + `instrumentOf`. */
  listInstruments(company: Address): Promise<Instrument[]>;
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
  /**
   * v2 only. The obligation's spending category, bound so the contract can
   * charge the category cap. The v1 codec omits it — sending it to a v1 module
   * would hash a different struct and the signature would not recover.
   */
  readonly category?: Hex;
  readonly mandateId: bigint;
  readonly mandateVersion: bigint;
  readonly nonce: bigint;
  readonly deadline: number;
}

/**
 * The two approval shapes that exist. v2 reorders the tuple and inserts
 * `category` (INTERFACES.md §3), which changes the EIP-712 typehash — so the
 * shape has to be an explicit choice, never inferred from a deployed contract.
 */
export type ApprovalShape = 'v1' | 'v2';

/**
 * One evidence commitment, field for field with `EvidenceRegistry.Evidence`
 * (INTERFACES.md §5). `contextHash` commits to the obligation context the agent
 * read without publishing it; `policyVersion` to the ruleset that judged it.
 */
export interface EvidenceRecord {
  readonly settlementDigest: Hex;
  readonly companyId: bigint;
  readonly obligationId: bigint;
  readonly requestId: Hex;
  readonly contextHash: Hex;
  readonly policyVersion: Hex;
  /** 1 allowed, 2 denied. Denials are recorded too. */
  readonly decision: 1 | 2;
  /** 0 none, 1 autonomous, 2 conditional, 3 human — the contract's enum. */
  readonly authorityClass: 0 | 1 | 2 | 3;
  readonly recordedAt: number;
}

/**
 * Denials, recorded onchain.
 *
 * `EvidenceRegistry.record` is execution-module-only, so the runtime never calls
 * it. A settlement's record is written by `ExecutionModule.executePayment`
 * itself, in the same transaction as the money. A refusal has no transaction to
 * carry a log, so the module exposes `recordDenial`, which re-derives the reason
 * and refuses to attest to a denial that would actually have settled.
 *
 * The upside of that shape is that the commitment is the contract's, not the
 * runtime's claim about itself. The consequence, which this runtime states
 * plainly, is that a denial can only be recorded when the runtime can produce a
 * signature that class would accept — and for a conditional or human payment
 * that means the controller's key.
 */
export interface EvidenceSubmitter {
  /** `ExecutionModule.recordDenial(approval, signature)`. Returns the tx hash. */
  recordDenial(approval: PaymentApproval, signature: Hex): Promise<Hex>;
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
   * `ExecutionModule.recordDenial(approval, signature)`. v2 only; the module
   * re-checks, reverts `DenialWouldSucceed` if the payment would settle, and
   * otherwise writes `EvidenceRegistry` decision=2 and emits `PaymentDenied`.
   */
  recordDenial?(input: { approval: PaymentApproval; signature: Hex }): Promise<Hex>;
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
