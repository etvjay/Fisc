/**
 * The SDK's view of a deployed Fisc company.
 *
 * Amounts are base units as `bigint` — the decimals of the settlement asset are in
 * `TreasurySnapshot.asset`. Nothing here rounds, formats or converts: a caller that wants
 * "1.5 tUSD8" calls `parseAmount('1.5', treasury.asset.decimals)`.
 *
 * Anywhere the SDK hands back an amount as its own value rather than as a struct field
 * (`remainingOf`, headroom), it returns a `Money`: the base units and the decimal string
 * together, so a caller cannot take one for the other or read 6 decimals as whole units.
 *
 * Enums are numbers on the wire and labels here. Both are exposed, because the number is
 * what a contract call takes and the label is what a person reads in a log.
 */

export type Address = `0x${string}`;
export type Hex = `0x${string}`;

export interface Asset {
  readonly symbol: string;
  readonly address: Address;
  readonly decimals: number;
}

export interface ContractAddresses {
  readonly factory: Address;
  readonly registry: Address;
  readonly nft: Address;
  readonly governance: Address;
  readonly agents: Address;
  readonly appointments: Address;
  readonly mandates: Address;
  readonly obligations: Address;
  readonly participants: Address;
  readonly participation: Address;
  readonly evidence: Address;
  /**
   * The acquisition module: one platform-wide contract, present from v4 onward. Absent on
   * older deployments — a caller that needs it reads `FounderGovernance.acquisition()`, and
   * nothing here is defaulted to a guessed address.
   */
  readonly acquisition?: Address;
}

/** `CompanyRegistry.ModuleManifest`. */
export interface Manifest {
  readonly governance: Address;
  readonly treasury: Address;
  readonly executionModule: Address;
  readonly obligationManager: Address;
  readonly mandateRegistry: Address;
  readonly appointmentRegistry: Address;
  readonly participationRegistry: Address;
  readonly participantRegistry: Address;
  readonly evidenceRegistry: Address;
  readonly manifestVersion: bigint;
}

export const COMPANY_STATUS = ['None', 'Created', 'Active', 'Suspended', 'Closed'] as const;
// `PartiallySettled` is ordinal 6: the contract appended it after `Cancelled` so that
// `Settled == 4` and `Cancelled == 5` keep the meaning they had before partial settlement.
export const OBLIGATION_STATUS = [
  'None',
  'Proposed',
  'Approved',
  'Funded',
  'Settled',
  'Cancelled',
  'PartiallySettled',
] as const;
export const SCHEDULE_STATUS = ['None', 'Active', 'Cancelled', 'Completed'] as const;
export const MANDATE_STATUS = ['None', 'Active', 'Suspended', 'Revoked', 'Superseded'] as const;
export const AUTHORITY_CLASS = ['None', 'Autonomous', 'Conditional', 'Human'] as const;
export const INSTRUMENT_KIND = [
  'None',
  'Compensation',
  'EquityReference',
  'ProfitParticipation',
  'RevenueParticipation',
] as const;
export const INSTRUMENT_STATUS = [
  'None',
  'Proposed',
  'Accepted',
  'Active',
  'Suspended',
  'Terminated',
  'Expired',
] as const;
export const PARTICIPANT_STATUS = ['None', 'Proposed', 'Active', 'Suspended', 'Terminated'] as const;
export const APPOINTMENT_STATUS = ['None', 'Pending', 'Active', 'Suspended', 'Revoked', 'Expired'] as const;

export type CompanyStatus = (typeof COMPANY_STATUS)[number];
export type ObligationStatus = (typeof OBLIGATION_STATUS)[number];
export type ScheduleStatus = (typeof SCHEDULE_STATUS)[number];
export type MandateStatus = (typeof MANDATE_STATUS)[number];
export type AuthorityClass = (typeof AUTHORITY_CLASS)[number];
export type InstrumentKind = (typeof INSTRUMENT_KIND)[number];
export type InstrumentStatus = (typeof INSTRUMENT_STATUS)[number];
export type ParticipantStatus = (typeof PARTICIPANT_STATUS)[number];
export type AppointmentStatus = (typeof APPOINTMENT_STATUS)[number];

/** A company as the registry, the NFT and the governance module describe it. */
export interface Company {
  readonly companyId: bigint;
  readonly tokenId: bigint;
  readonly name: string;
  readonly controller: Address;
  readonly status: CompanyStatus;
  readonly statusCode: number;
  readonly paused: boolean;
  readonly controlVersion: bigint;
  readonly manifest: Manifest;
  readonly asset: Asset;
}

/** `ObligationManager.Obligation`, field for field. */
export interface Obligation {
  readonly obligationId: bigint;
  readonly companyId: bigint;
  readonly beneficiary: Address;
  readonly asset: Address;
  readonly totalAmount: bigint;
  readonly settledAmount: bigint;
  readonly requestId: Hex;
  readonly category: Hex;
  readonly termsHash: Hex;
  readonly createdBy: Address;
  readonly dueDate: bigint;
  readonly status: ObligationStatus;
  readonly statusCode: number;
  readonly createdAt: bigint;
  readonly settledAt: bigint;
}

/**
 * An amount, twice: as the chain stores it and as a person reads it.
 *
 * `decimals` is non-null only when the SDK knows the asset's decimals — it knows the
 * settlement asset from the deployment file. For any other asset the decimal string is
 * `null` rather than a guess, because a guess here is a payment off by six orders of
 * magnitude. `baseUnits` is always exact and always available.
 */
export interface Money {
  readonly asset: Address;
  readonly decimals: number | null;
  readonly baseUnits: bigint;
  readonly decimal: string | null;
}

/** `ObligationManager.Schedule`: a standing instruction that materialises one obligation per run. */
export interface Schedule {
  readonly scheduleId: bigint;
  readonly companyId: bigint;
  readonly beneficiary: Address;
  readonly asset: Address;
  readonly amount: bigint;
  readonly category: Hex;
  readonly interval: bigint;
  readonly start: bigint;
  readonly end: bigint;
  readonly maxRuns: number;
  readonly runsDone: number;
  readonly lastRunAt: bigint;
  readonly createdBy: Address;
  readonly status: ScheduleStatus;
  readonly statusCode: number;
}

/** `MandateRegistry.AssetPolicy`: the caps that govern one asset a mandate covers. */
export interface AssetPolicy {
  readonly perTxCap: bigint;
  readonly dailyCap: bigint;
  readonly monthlyCap: bigint;
  /** False means the mandate cannot pay in this asset at all. */
  readonly covered: boolean;
}

/** One covered asset of a mandate, its policy, and the headroom left in it right now. */
export interface MandateAsset {
  readonly asset: Address;
  readonly policy: AssetPolicy;
  readonly daySpent: bigint;
  readonly monthSpent: bigint;
  readonly dailyHeadroom: bigint;
  readonly monthlyHeadroom: bigint;
}

/** `ObligationManager.ObligationSettled`, decoded. Fires once per settlement, not once per obligation. */
export interface ObligationSettlement {
  readonly obligationId: bigint;
  readonly companyId: bigint;
  readonly requestId: Hex;
  readonly beneficiary: Address;
  readonly asset: Address;
  /** The size of THIS settlement: the sum of them is what `settledAmount` holds. */
  readonly amount: bigint;
  /** Cumulative after this settlement. Equals `totalAmount` on the last one. */
  readonly settledAmount: bigint;
  readonly totalAmount: bigint;
  /** True when this settlement finished the obligation. */
  readonly isFinal: boolean;
  readonly blockNumber: bigint;
  readonly transactionHash: Hex;
  readonly logIndex: number;
}

/** `MandateRegistry.Mandate`. */
export interface Mandate {
  readonly mandateId: bigint;
  readonly companyId: bigint;
  readonly version: bigint;
  readonly asset: Address;
  readonly perTxCap: bigint;
  readonly dailyCap: bigint;
  readonly monthlyCap: bigint;
  readonly autonomousLimit: bigint;
  readonly conditionalLimit: bigint;
  readonly validFrom: bigint;
  readonly validUntil: bigint;
  readonly status: MandateStatus;
  readonly statusCode: number;
  readonly issuedAtControlVersion: bigint;
  readonly createdAt: bigint;
}

/** `MandateRegistry.spendOf`: the UTC counters a company's caps are charged against. */
export interface Spend {
  readonly dayIndex: bigint;
  readonly daySpent: bigint;
  readonly monthIndex: bigint;
  readonly monthSpent: bigint;
}

export interface TreasurySnapshot {
  readonly companyId: bigint;
  readonly treasury: Address;
  readonly asset: Asset;
  readonly balance: bigint;
  readonly mandateId: bigint;
  readonly mandate: Mandate | null;
  readonly spend: Spend | null;
  readonly halted: boolean;
  readonly dailyHeadroom: bigint;
  readonly monthlyHeadroom: bigint;
}

/** `EvidenceRegistry.Evidence`. */
export interface Evidence {
  readonly settlementDigest: Hex;
  readonly companyId: bigint;
  readonly controlVersion: bigint;
  readonly obligationId: bigint;
  readonly requestId: Hex;
  readonly actor: Address;
  readonly contextHash: Hex;
  readonly policyVersion: Hex;
  readonly storageRef: Hex;
  readonly decision: 'Allowed' | 'Denied' | 'Unknown';
  readonly decisionCode: number;
  readonly authorityClass: AuthorityClass;
  readonly recordedAt: bigint;
  /** The governance rule set in force at the decision (SPEC 9 version kinds 4 and 6). */
  readonly governanceVersion: bigint;
  /** The agent software the controller approved for this appointment, not just the key that submitted. */
  readonly agentImplementationVersion: Hex;
}

/** `ParticipationRegistry.Instrument`. */
export interface Instrument {
  readonly instrumentId: bigint;
  readonly companyId: bigint;
  readonly participantId: bigint;
  readonly participant: Address;
  readonly kind: InstrumentKind;
  readonly kindCode: number;
  readonly termsHash: Hex;
  readonly effectiveFrom: bigint;
  readonly effectiveUntil: bigint;
  readonly status: InstrumentStatus;
  readonly statusCode: number;
  readonly accruedAmount: bigint;
  readonly version: bigint;
}

/** `ParticipantRegistry.Participant`. */
export interface Participant {
  readonly participantId: bigint;
  readonly companyId: bigint;
  readonly account: Address;
  readonly role: Hex;
  readonly consentRef: Hex;
  readonly status: ParticipantStatus;
  readonly statusCode: number;
  readonly createdAt: bigint;
  readonly terminatedAt: bigint;
}

/** `ExecutionModule.PaymentSettled`, decoded. */
export interface Settlement {
  readonly companyId: bigint;
  readonly obligationId: bigint;
  readonly requestId: Hex;
  readonly mandateId: bigint;
  readonly mandateVersion: bigint;
  readonly agentId: bigint;
  readonly recipient: Address;
  readonly asset: Address;
  readonly amount: bigint;
  readonly authorityClass: AuthorityClass;
  readonly authorityClassCode: number;
  readonly category: Hex;
  readonly controlVersion: bigint;
  readonly nonce: bigint;
  readonly approvalDigest: Hex;
  readonly blockNumber: bigint;
  readonly transactionHash: Hex;
  readonly logIndex: number;
}

/** A transaction the caller signs. The SDK builds it; it does not decide who may sign it. */
export interface PreparedTransaction {
  readonly to: Address;
  readonly data: Hex;
  readonly value: bigint;
  readonly chainId: number;
  readonly description: string;
}

export interface ProposeObligationInput {
  readonly companyId: bigint;
  readonly beneficiary: Address;
  /** Base units. Use `parseAmount('12.5', decimals)` to get here from a decimal string. */
  readonly amount: bigint;
  readonly asset?: Address;
  /** A caller-chosen reference that becomes the obligation's `requestId`; unique per company. */
  readonly reference: string;
  readonly category?: Hex;
  readonly termsHash?: Hex;
  readonly dueDate?: bigint;
}

export interface CreateCompanyInput {
  readonly name: string;
  readonly controller: Address;
}

export interface CreateScheduleInput {
  readonly companyId: bigint;
  readonly beneficiary: Address;
  /** Base units per run. */
  readonly amount: bigint;
  readonly asset?: Address;
  readonly category?: Hex;
  /** Seconds between runs. Must be non-zero. */
  readonly interval: bigint;
  /** First instant a run may be materialised; use `nowSeconds()` for "now". */
  readonly start: bigint;
  /** Last instant a run may be materialised. No run exists after it. */
  readonly end: bigint;
  /** Hard cap on materialised runs, independent of the window. */
  readonly maxRuns: number;
}

/** `MandateRegistry.AssetCaps`: one asset and the caps that govern it. */
export interface AssetCapsInput {
  readonly asset: Address;
  readonly perTxCap: bigint;
  readonly dailyCap: bigint;
  readonly monthlyCap: bigint;
}

export interface CoverAssetInput {
  readonly mandateId: bigint;
  readonly caps: AssetCapsInput;
}

// ------------------------------------------------------------------ control and acquisition

/** `AcquisitionManager.Phase`, in contract order. */
export const ACQUISITION_PHASE = [
  'None',
  'Proposed',
  'DueDiligence',
  'Approved',
  'SettlementPending',
  'Reconciled',
  'Completed',
  'Rejected',
  'Cancelled',
  'Expired',
] as const;

export type AcquisitionPhase = (typeof ACQUISITION_PHASE)[number];

/** `FounderGovernance.Timelock`. Seconds, for the company it was read from. */
export interface FounderTimelock {
  readonly proposeDelay: bigint;
  readonly proposalWindow: bigint;
}

/**
 * A live founder rotation, with the timelock already resolved.
 *
 * `readyAt`/`expiresAt` are read from the proposal rather than recomputed from the current
 * timelock, because a proposal keeps the delay it was made under: shortening the rule
 * afterwards does not shorten a live proposal.
 */
export interface FounderRotation {
  readonly nominee: Address;
  readonly proposedAt: bigint;
  readonly readyAt: bigint;
  readonly expiresAt: bigint;
  /** Seconds until `acceptFounder` may be called. Zero once it has matured. */
  readonly waitSeconds: bigint;
  readonly matured: boolean;
  readonly expired: boolean;
}

export interface GovernanceState {
  readonly companyId: bigint;
  readonly controller: Address;
  /** Bound acquisition workflow, or null on a deployment that has none. */
  readonly acquisition: Address | null;
  readonly timelock: FounderTimelock;
  readonly pending: FounderRotation | null;
}

/** `AcquisitionManager.Proposal`. */
export interface AcquisitionProposal {
  readonly proposalId: bigint;
  readonly companyId: bigint;
  readonly proposer: Address;
  readonly acquirer: Address;
  readonly considerationAsset: Address;
  /** Base units and the decimal string, in the one shape the SDK already uses for amounts. */
  readonly consideration: Money;
  readonly termsHash: Hex;
  readonly proposedAt: bigint;
  readonly expiresAt: bigint;
  readonly phase: AcquisitionPhase;
  readonly phaseCode: number;
  readonly approvalEpoch: bigint;
  readonly transferEpoch: bigint;
  readonly considerationEscrowed: boolean;
  readonly considerationHash: Hex;
  readonly reconciliationHash: Hex;
  readonly reconciledObligations: bigint;
  readonly inheritedMandateId: bigint;
  readonly inheritedMandateVersion: bigint;
  readonly inheritedAgentCount: bigint;
  readonly reconciledAt: bigint;
  readonly authoritiesFrozenAt: bigint;
  readonly rotationHash: Hex;
  readonly expired: boolean;
}

/** `AcquisitionManager.DueDiligenceGrant`. Present only when one was granted. */
export interface DueDiligenceGrant {
  readonly grantee: Address;
  readonly scope: Hex;
  readonly grantedAt: bigint;
  readonly expiresAt: bigint;
  readonly revoked: boolean;
  readonly live: boolean;
}

export interface AcquisitionState {
  readonly companyId: bigint;
  readonly manager: Address;
  readonly liveProposalId: bigint;
  /** The acquirer an approved acquisition names, or null when none governs the company. */
  readonly approvedAcquirer: Address | null;
  readonly proposal: AcquisitionProposal | null;
  /** Commitment over the company's open obligations, recomputable offchain. */
  readonly openObligations: { readonly hash: Hex; readonly count: bigint };
}

export interface ProposeAcquisitionInput {
  readonly companyId: bigint;
  readonly acquirer: Address;
  readonly considerationAsset?: Address;
  readonly considerationAmount: bigint;
  readonly termsHash: Hex;
  /** Unix seconds. The approval and the handover must both land before it. */
  readonly expiresAt: bigint;
}

export interface RecordConsiderationInput {
  readonly companyId: bigint;
  readonly asset?: Address;
  readonly amount: bigint;
  readonly escrowed: boolean;
  readonly considerationHash: Hex;
}

export interface GrantDueDiligenceInput {
  readonly companyId: bigint;
  readonly grantee: Address;
  readonly scope: Hex;
  readonly expiresAt: bigint;
}
