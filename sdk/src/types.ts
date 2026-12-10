/**
 * The SDK's view of a deployed Fisc company.
 *
 * Amounts are base units as `bigint` — the decimals of the settlement asset are in
 * `TreasurySnapshot.asset`. Nothing here rounds, formats or converts: a caller that wants
 * "1.5 tUSD8" calls `parseAmount('1.5', treasury.asset.decimals)`.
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
export const OBLIGATION_STATUS = [
  'None',
  'Proposed',
  'Approved',
  'Funded',
  'Settled',
  'Cancelled',
] as const;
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
