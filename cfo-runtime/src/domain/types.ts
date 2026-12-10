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
}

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
  };
  readonly obligations: readonly ContextObligation[];
  readonly recentSettlements: readonly ContextSettlement[];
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
  | 'OBLIGATION_OVERPAID_IN_RUN';

/**
 * The payment the policy engine will actually submit. Re-derived from the
 * obligation, never copied from the intent: the model proposes, policy derives.
 */
export interface AuthorizedPayment {
  readonly obligationId: string;
  readonly recipient: Address;
  readonly asset: Address;
  readonly amount: bigint;
  readonly validUntil: number;
  /** The control epoch the decision was made against, re-checked before signing. */
  readonly controlVersion: bigint;
  readonly mandateVersion: bigint;
}

export interface PolicyDecision {
  readonly allowed: boolean;
  readonly code: 'ALLOW' | ViolationCode;
  /** Human-readable, displayed verbatim. The primary reason. */
  readonly reason: string;
  readonly violations: readonly PolicyViolation[];
  /** Present only when allowed. The executor signs this, not the intent. */
  readonly authorized?: AuthorizedPayment;
}

export type ExecutionStatus = 'settled' | 'reverted' | 'unknown' | 'submit_failed';

export interface ExecutionResult {
  readonly status: ExecutionStatus;
  readonly txHash?: Hex;
  readonly settlementId?: string;
  readonly blockNumber?: number;
  readonly reason?: string;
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
  readonly treasuryBefore: bigint;
  readonly treasuryAfter: bigint;
  readonly evidencePath: string;
}
