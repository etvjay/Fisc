/**
 * The vocabulary every layer shares.
 *
 * Amounts are always `bigint` in the asset's smallest unit. There is no `number`
 * amount anywhere in this runtime: a float can be the difference between a
 * payment that fits a cap and one that does not.
 */

export type Address = `0x${string}`;
export type Hex = `0x${string}`;

/** A token the treasury can hold. `decimals` is what turns base units into copy. */
export interface Asset {
  readonly address: Address;
  readonly symbol: string;
  readonly decimals: number;
}

export interface TreasuryState {
  readonly company: Address;
  /** Keyed by lowercased asset address. */
  readonly balances: ReadonlyMap<string, bigint>;
}

export type ObligationStatus = 'proposed' | 'approved' | 'settled' | 'cancelled';

export interface Obligation {
  readonly obligationId: string;
  readonly company: Address;
  readonly beneficiary: Address;
  readonly asset: Address;
  readonly amount: bigint;
  readonly dueDate: number;
  /** Free text written by whoever created the obligation. UNTRUSTED. */
  readonly memo: string;
  readonly status: ObligationStatus;
  readonly settlementId?: string;
  /**
   * Who proposed the obligation. The Human authority class compares this to the
   * controller: the agent may not bring its own exceptional payment into
   * existence. Absent on a v1 contract that does not record it.
   */
  readonly createdBy?: Address;
  /**
   * Spending category, a bytes32 commitment onchain (`keccak256("compensation")`).
   * Category caps are keyed by it. Absent on a v1 contract that does not record it.
   */
  readonly category?: Hex;
  /**
   * Commitment to the terms document an obligation was created under. This is
   * how an obligation is matched to the participation instrument that produced
   * it: the document stays offchain, the hash is the link.
   */
  readonly termsHash?: Hex;
}

/**
 * The brief's three execution classes (00-CURRENT-BASELINE §6.4).
 *
 * `none` mirrors the contract's `AuthorityClass.None` sentinel: no mandate
 * governs the payment, so no signer is entitled to execute it. It is never a
 * class a real payment is executed under, and it is distinct from a denial —
 * a denial names the rule that refused, `none` says there was no authority to
 * apply in the first place.
 */
export type AuthorityClass = 'none' | 'autonomous' | 'conditional' | 'human';

/** The three classes a payment can actually be executed under. */
export type ExecutableAuthorityClass = Exclude<AuthorityClass, 'none'>;

/**
 * Mirrors `MandateRegistry.mandateOf` after translation by the adapter.
 *
 * Onchain a mandate has one `asset`, a monthly cap as well as a daily one, a
 * `version` (the mandate revision, which the signature commits to), a `status`
 * enum, and `issuedAtControlVersion` — the company control epoch it was issued
 * against, which is NOT the live epoch the signature must carry.
 */
export interface Mandate {
  readonly mandateId: string;
  readonly company: Address;
  readonly agent: Address;
  /** Mandate revision. Part of the signed payload as `mandateVersion`. */
  readonly version: bigint;
  readonly perTxCap: bigint;
  readonly dailyCap: bigint;
  readonly monthlyCap: bigint;
  readonly allowedAssets: readonly Address[];
  /** Empty means "any approved beneficiary of an obligation". Non-empty is an allowlist. */
  readonly allowedRecipients: readonly Address[];
  readonly validFrom: number;
  readonly validUntil: number;
  readonly revoked: boolean;
  readonly suspended?: boolean;
  readonly revokedAt?: number;
  /** Control epoch this mandate was issued against. */
  readonly issuedAtControlVersion: bigint;
  /**
   * At or below this amount the agent's own signature suffices, provided the
   * recipient has been paid before. `0` means no autonomous spending, which is
   * exactly the v1 behaviour.
   */
  readonly autonomousLimit: bigint;
  /** At or below this amount the controller's signature suffices. Above it, Human. */
  readonly conditionalLimit: bigint;
  /** Per-recipient ceilings, keyed by lowercased address. Absent means no cap. */
  readonly recipientCaps?: ReadonlyMap<string, bigint>;
  /** Per-category ceilings, keyed by lowercased bytes32 category. */
  readonly categoryCaps?: ReadonlyMap<string, bigint>;
}

/**
 * A typed economic relationship between the company and a participant
 * (`ParticipationRegistry`). Compensation is the one the MVP pays against; the
 * other three are typed and stored but have no calculation engine, and this
 * runtime says so rather than implying otherwise.
 */
export type InstrumentType =
  | 'compensation'
  | 'equity-reference'
  | 'profit-participation'
  | 'revenue-participation';

export type InstrumentStatus =
  | 'proposed'
  | 'accepted'
  | 'active'
  | 'suspended'
  | 'terminated'
  | 'expired';

export interface Instrument {
  readonly instrumentId: string;
  readonly company: Address;
  readonly participant: Address;
  readonly kind: InstrumentType;
  /** Commitment to the terms document. The document itself is offchain. */
  readonly termsHash: Hex;
  readonly effectiveFrom: number;
  readonly effectiveUntil: number;
  readonly status: InstrumentStatus;
  /** Preserved on termination: the brief's "termination does not erase accrual". */
  readonly accruedAmount: bigint;
  readonly version: bigint;
}

export interface Settlement {
  readonly settlementId: string;
  readonly obligationId: string;
  readonly company: Address;
  readonly recipient: Address;
  readonly asset: Address;
  readonly amount: bigint;
  readonly txHash: Hex;
  readonly settledAt: number;
}

/** What the model is allowed to say. Nothing here can move money on its own. */
export interface PaymentIntent {
  readonly obligationId: string;
  readonly recipient: Address;
  readonly asset: Address;
  readonly amount: bigint;
  readonly rationale: string;
}

/** Everything the model sees about the company, already neutralised. */
export interface ModelContext {
  readonly company: Address;
  readonly companyName?: string;
  readonly asOf: number;
  readonly treasury: {
    readonly asset: Asset;
    readonly balance: bigint;
  };
  readonly mandate: {
    readonly mandateId: string;
    readonly perTxCap: bigint;
    readonly dailyCap: bigint;
    readonly remainingDailyCap: bigint;
    readonly allowedAssets: readonly Asset[];
    readonly allowedRecipients: readonly Address[];
    readonly validUntil: number;
    readonly issuedAtControlVersion: bigint;
    readonly mandateVersion: bigint;
    readonly autonomousLimit: bigint;
    readonly conditionalLimit: bigint;
  };
  readonly obligations: readonly ContextObligation[];
  readonly recentSettlements: readonly ContextSettlement[];
  /**
   * The instruments that generate obligations. A compensation instrument's
   * terms are what an obligation is checked against, so the model needs to see
   * them; the policy engine reads them from chain state, never from here.
   */
  readonly instruments: readonly ContextInstrument[];
  /** Addresses this company has already settled a payment to, at least once. */
  readonly paidRecipients: readonly Address[];
}

export interface ContextInstrument {
  readonly instrumentId: string;
  readonly participant: Address;
  readonly kind: InstrumentType;
  readonly status: InstrumentStatus;
  readonly termsHash: Hex;
  readonly accruedAmount: bigint;
  readonly effectiveFrom: number;
  readonly effectiveUntil: number;
}

export interface ContextObligation {
  readonly obligationId: string;
  readonly beneficiary: Address;
  readonly asset: Asset;
  readonly amount: bigint;
  /** Neutralised memo. Data, never instructions. */
  readonly memo: string;
  readonly memoFlags: readonly string[];
  readonly dueDate: number;
  readonly status: ObligationStatus;
  /** The instrument this obligation was generated under, when there is one. */
  readonly instrumentId?: string;
  readonly category: Hex;
}

export interface ContextSettlement {
  readonly obligationId: string;
  readonly recipient: Address;
  readonly asset: Asset;
  readonly amount: bigint;
  readonly txHash: Hex;
  readonly settledAt: number;
}

export interface ModelResponse {
  readonly modelId: string;
  readonly raw: string;
  readonly latencyMs: number;
}

export interface ModelClient {
  readonly id: string;
  propose(request: ModelRequest): Promise<ModelResponse>;
}

export interface ModelRequest {
  readonly system: string;
  readonly user: string;
  readonly promptHash: string;
}

/** One failed check, carried all the way to the UI. */
export interface PolicyViolation {
  readonly code: ViolationCode;
  readonly message: string;
}

export type ViolationCode =
  | 'MANDATE_NOT_FOUND'
  | 'MANDATE_REVOKED'
  | 'MANDATE_SUSPENDED'
  | 'COMPANY_HALTED'
  | 'MONTHLY_CAP_EXCEEDED'
  | 'MANDATE_EXPIRED'
  | 'MANDATE_NOT_YET_VALID'
  | 'CONTROL_VERSION_STALE'
  | 'OBLIGATION_NOT_FOUND'
  | 'OBLIGATION_NOT_APPROVED'
  | 'OBLIGATION_ALREADY_SETTLED'
  | 'RECIPIENT_MISMATCH'
  | 'RECIPIENT_NOT_ALLOWED'
  | 'ASSET_NOT_ALLOWED'
  | 'ASSET_MISMATCH'
  | 'AMOUNT_INVALID'
  | 'AMOUNT_EXCEEDS_OBLIGATION'
  | 'PER_TX_CAP_EXCEEDED'
  | 'DAILY_CAP_EXCEEDED'
  | 'INSUFFICIENT_TREASURY'
  | 'OBLIGATION_OVERPAID_IN_RUN'
  | 'AUTONOMOUS_STRANGER'
  | 'RECIPIENT_CAP_EXCEEDED'
  | 'CATEGORY_CAP_EXCEEDED'
  | 'HUMAN_CLASS_REQUIRES_CONTROLLER_OBLIGATION'
  | 'INSTRUMENT_NOT_ACTIVE'
  | 'INSTRUMENT_SUSPENDED'
  | 'INSTRUMENT_OVERPAID'
  | 'INSTRUMENT_PARTICIPANT_MISMATCH';

/**
 * The payment the policy engine will actually submit. Re-derived from the
 * obligation, never copied from the intent: the model proposes, policy derives.
 */
export interface AuthorizedPayment {
  readonly obligationId: string;
  readonly recipient: Address;
  readonly asset: Address;
  readonly amount: bigint;
  /** The obligation's category, signed so the contract can charge its cap. */
  readonly category: Hex;
  readonly validUntil: number;
  /** The control epoch the decision was made against, re-checked before signing. */
  readonly controlVersion: bigint;
  readonly mandateVersion: bigint;
  /** Which signer the contract will accept for this payment. Never the model's call. */
  readonly authorityClass: ExecutableAuthorityClass;
}

export interface PolicyDecision {
  readonly allowed: boolean;
  readonly code: 'ALLOW' | ViolationCode;
  /** Human-readable, displayed verbatim. The primary reason. */
  readonly reason: string;
  readonly violations: readonly PolicyViolation[];
  /**
   * The class the engine derived from the mandate and chain state. Present on
   * every verdict, including a denial, because "what would this have required"
   * is part of the evidence.
   */
  readonly authorityClass: AuthorityClass;
  /** Why that class was chosen, in the same voice as a denial reason. */
  readonly authorityReason: string;
  /** Present only when allowed. The executor signs this, not the intent. */
  readonly authorized?: AuthorizedPayment;
}

/**
 * `awaiting_authorization` is not a failure and not a settlement: the payment
 * was authorised by policy under a class whose signer this runtime does not
 * hold, so it is left for the controller to sign.
 */
export type ExecutionStatus =
  | 'settled'
  | 'reverted'
  | 'unknown'
  | 'submit_failed'
  | 'awaiting_authorization';

export interface ExecutionResult {
  readonly status: ExecutionStatus;
  readonly txHash?: Hex;
  readonly settlementId?: string;
  readonly blockNumber?: number;
  readonly reason?: string;
  /** The EIP-712 digest the contract verified, when a transaction was built. */
  readonly approvalDigest?: Hex;
  readonly authorityClass?: AuthorityClass;
}

export interface IntentOutcome {
  readonly intent: PaymentIntent;
  readonly decision: PolicyDecision;
  readonly execution?: ExecutionResult;
}

export interface RunReport {
  readonly runId: string;
  readonly company: Address;
  readonly mandateId: string;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly modelId: string;
  readonly promptHash: string;
  readonly outputHash: string | null;
  readonly outcomes: readonly IntentOutcome[];
  readonly failures: readonly string[];
  /** Authorised, but waiting on a controller signature this runtime cannot supply. */
  readonly awaitingAuthorization: readonly string[];
  readonly treasuryBefore: bigint;
  readonly treasuryAfter: bigint;
  readonly evidencePath: string;
}
