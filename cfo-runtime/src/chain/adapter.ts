import type {
  Address,
  Hex,
  Instrument,
  Mandate,
  Obligation,
  Settlement,
  TreasuryState,
} from '../domain/types.ts';
import type {
  ApprovalContext,
  ApprovalSigner,
  ChainReader,
  ExecutionModuleClient,
  PaymentApproval,
  TxReceipt,
} from './types.ts';

/**
 * THE ONLY FILE THAT BINDS TO REAL CONTRACTS.
 *
 * Everything else talks to `ChainReader` / `ExecutionModuleClient` /
 * `ApprovalSigner`. When the contracts change, this file changes — not the policy
 * engine, not the schema, not the runner.
 *
 * Facts below were read from the compiled ABIs and Solidity source handed over by
 * the contracts thread (commit `19d2f7d`), not recalled from the design docs:
 *
 *   - Getters are `mandateOf` / `obligationOf`, not `getMandate` / `getObligation`.
 *   - The payment path is `executePayment(PaymentApproval, signature)`; there is no
 *     `executeAgentPayment(...)` with flat arguments.
 *   - The signature covers `approvalDigest(approval)`, a view on the module. We sign
 *     that bytes32 directly instead of rebuilding the EIP-712 typehash and domain
 *     separator in JavaScript — those are the two classic silent-break failures.
 *   - `controlVersion` IS in the signed payload and is enforced onchain
 *     (`StaleControlVersion(signed, current)`). It is read immediately before
 *     signing, and a change aborts the signature.
 *   - Obligation and mandate ids are `uint256`. They are carried as decimal strings
 *     in this runtime and converted at the boundary.
 *   - tUSD8 has **6** decimals.
 *
 * What the contracts do NOT provide, and how this file covers it:
 *   - Obligations have no `memo` and no `dueDate` onchain. `memo` comes back empty
 *     and `dueDate` is the obligation's `createdAt`. A production deployment must
 *     supply memo text from the offchain obligation record anyway — never from a
 *     counterparty's message.
 *   - There is no nonce counter view (only `nonceUsed(signer, nonce)`), so a
 *     monotonic nonce is supplied by the caller via `nextNonce`.
 *   - There is no enumerator over a company's obligations, so `listOpenObligations`
 *     scans `obligationCount()`. Fine at demo scale; note the O(n) cost.
 */

export const MANDATE_STATUS = ['none', 'active', 'suspended', 'revoked', 'superseded'] as const;
export const OBLIGATION_STATUS = ['none', 'proposed', 'approved', 'settled', 'cancelled'] as const;

export const MANDATE_REGISTRY_ABI = [
  {
    type: 'function',
    name: 'mandateOf',
    stateMutability: 'view',
    inputs: [{ name: 'mandateId', type: 'uint256' }],
    outputs: [
      {
        name: '',
        type: 'tuple',
        components: [
          { name: 'mandateId', type: 'uint256' },
          { name: 'companyId', type: 'uint256' },
          { name: 'version', type: 'uint256' },
          { name: 'asset', type: 'address' },
          { name: 'perTxCap', type: 'uint256' },
          { name: 'dailyCap', type: 'uint256' },
          { name: 'monthlyCap', type: 'uint256' },
          { name: 'validFrom', type: 'uint64' },
          { name: 'validUntil', type: 'uint64' },
          { name: 'status', type: 'uint8' },
          { name: 'issuedAtControlVersion', type: 'uint256' },
          { name: 'createdAt', type: 'uint64' },
        ],
      },
    ],
  },
  {
    type: 'function',
    name: 'spendOf',
    stateMutability: 'view',
    inputs: [
      { name: 'companyId', type: 'uint256' },
      { name: 'asset', type: 'address' },
    ],
    outputs: [
      {
        name: 'spend',
        type: 'tuple',
        components: [
          { name: 'dayIndex', type: 'uint256' },
          { name: 'daySpent', type: 'uint256' },
          { name: 'monthIndex', type: 'uint256' },
          { name: 'monthSpent', type: 'uint256' },
        ],
      },
    ],
  },
  {
    type: 'function',
    name: 'isHalted',
    stateMutability: 'view',
    inputs: [{ name: 'companyId', type: 'uint256' }],
    outputs: [{ type: 'bool' }],
  },
] as const;

export const OBLIGATION_MANAGER_ABI = [
  {
    type: 'function',
    name: 'obligationOf',
    stateMutability: 'view',
    inputs: [{ name: 'obligationId', type: 'uint256' }],
    outputs: [
      {
        name: '',
        type: 'tuple',
        components: [
          { name: 'obligationId', type: 'uint256' },
          { name: 'companyId', type: 'uint256' },
          { name: 'recipient', type: 'address' },
          { name: 'asset', type: 'address' },
          { name: 'amount', type: 'uint256' },
          { name: 'requestId', type: 'bytes32' },
          { name: 'status', type: 'uint8' },
          { name: 'createdAt', type: 'uint64' },
          { name: 'settledAt', type: 'uint64' },
        ],
      },
    ],
  },
  {
    type: 'function',
    name: 'obligationCount',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ type: 'uint256' }],
  },
] as const;

/**
 * `ObligationManager.obligationOf` on v3. The record gained `settledAmount`, `termsHash`,
 * `createdBy`, `dueDate` and the `Funded` status between v1 and v3, so the tuple is read
 * from `contracts/src/ObligationManager.sol` rather than reused: decoding v3 output with
 * the nine-field v1 tuple yields either a viem length error or, worse, wrong words.
 */
export const OBLIGATION_MANAGER_ABI_V3 = [
  {
    type: 'function',
    name: 'obligationOf',
    stateMutability: 'view',
    inputs: [{ name: 'obligationId', type: 'uint256' }],
    outputs: [
      {
        name: '',
        type: 'tuple',
        components: [
          { name: 'obligationId', type: 'uint256' },
          { name: 'companyId', type: 'uint256' },
          { name: 'beneficiary', type: 'address' },
          { name: 'asset', type: 'address' },
          { name: 'totalAmount', type: 'uint256' },
          { name: 'settledAmount', type: 'uint256' },
          { name: 'requestId', type: 'bytes32' },
          { name: 'category', type: 'bytes32' },
          { name: 'termsHash', type: 'bytes32' },
          { name: 'createdBy', type: 'address' },
          { name: 'dueDate', type: 'uint64' },
          { name: 'status', type: 'uint8' },
          { name: 'createdAt', type: 'uint64' },
          { name: 'settledAt', type: 'uint64' },
        ],
      },
    ],
  },
  {
    type: 'function',
    name: 'obligationCount',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ type: 'uint256' }],
  },
] as const;

export const COMPANY_REGISTRY_ABI = [
  {
    type: 'function',
    name: 'controlVersion',
    stateMutability: 'view',
    inputs: [{ name: 'companyId', type: 'uint256' }],
    outputs: [{ type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'treasuryOf',
    stateMutability: 'view',
    inputs: [{ name: 'companyId', type: 'uint256' }],
    outputs: [{ type: 'address' }],
  },
  {
    type: 'function',
    name: 'executionModuleOf',
    stateMutability: 'view',
    inputs: [{ name: 'companyId', type: 'uint256' }],
    outputs: [{ type: 'address' }],
  },
  {
    type: 'function',
    name: 'controllerOf',
    stateMutability: 'view',
    inputs: [{ name: 'companyId', type: 'uint256' }],
    outputs: [{ type: 'address' }],
  },
] as const;

export const TREASURY_ABI = [
  {
    type: 'function',
    name: 'balanceOf',
    stateMutability: 'view',
    inputs: [{ name: 'asset', type: 'address' }],
    outputs: [{ type: 'uint256' }],
  },
] as const;

/** The exact tuple the contract hashes, in the contract's field order. */
export const PAYMENT_APPROVAL_COMPONENTS = [
  { name: 'companyId', type: 'uint256' },
  { name: 'controlVersion', type: 'uint256' },
  { name: 'treasury', type: 'address' },
  { name: 'requestId', type: 'bytes32' },
  { name: 'obligationId', type: 'uint256' },
  { name: 'recipient', type: 'address' },
  { name: 'asset', type: 'address' },
  { name: 'amount', type: 'uint256' },
  { name: 'mandateId', type: 'uint256' },
  { name: 'mandateVersion', type: 'uint256' },
  { name: 'nonce', type: 'uint256' },
  { name: 'deadline', type: 'uint256' },
] as const;

/**
 * The v2 signed tuple: `category` is inserted after `amount`, and
 * `controlVersion` moves to just before `nonce` (INTERFACES.md §3). The order
 * is not cosmetic — EIP-712 hashes the type string, so a different order is a
 * different typehash and a different digest.
 */
export const PAYMENT_APPROVAL_COMPONENTS_V2 = [
  { name: 'companyId', type: 'uint256' },
  { name: 'treasury', type: 'address' },
  { name: 'obligationId', type: 'uint256' },
  { name: 'requestId', type: 'bytes32' },
  { name: 'recipient', type: 'address' },
  { name: 'asset', type: 'address' },
  { name: 'amount', type: 'uint256' },
  { name: 'category', type: 'bytes32' },
  { name: 'mandateId', type: 'uint256' },
  { name: 'mandateVersion', type: 'uint256' },
  { name: 'controlVersion', type: 'uint256' },
  { name: 'nonce', type: 'uint256' },
  { name: 'deadline', type: 'uint256' },
] as const;

/**
 * `MandateRegistry.mandateOf`, read from `contracts/src/MandateRegistry.sol` at
 * HEAD: the two authority limits sit between `monthlyCap` and `validFrom`, not
 * appended at the end. Field order is positional in an ABI decode, so this is
 * copied from the struct rather than from prose.
 */
export const MANDATE_REGISTRY_ABI_V2 = [
  {
    type: 'function',
    name: 'mandateOf',
    stateMutability: 'view',
    inputs: [{ name: 'mandateId', type: 'uint256' }],
    outputs: [
      {
        name: '',
        type: 'tuple',
        components: [
          { name: 'mandateId', type: 'uint256' },
          { name: 'companyId', type: 'uint256' },
          { name: 'version', type: 'uint256' },
          { name: 'asset', type: 'address' },
          { name: 'perTxCap', type: 'uint256' },
          { name: 'dailyCap', type: 'uint256' },
          { name: 'monthlyCap', type: 'uint256' },
          { name: 'autonomousLimit', type: 'uint256' },
          { name: 'conditionalLimit', type: 'uint256' },
          { name: 'validFrom', type: 'uint64' },
          { name: 'validUntil', type: 'uint64' },
          { name: 'status', type: 'uint8' },
          { name: 'issuedAtControlVersion', type: 'uint256' },
          { name: 'createdAt', type: 'uint64' },
        ],
      },
    ],
  },
  {
    type: 'function',
    name: 'spendOf',
    stateMutability: 'view',
    inputs: [
      { name: 'companyId', type: 'uint256' },
      { name: 'asset', type: 'address' },
    ],
    outputs: [
      {
        name: 'spend',
        type: 'tuple',
        components: [
          { name: 'dayIndex', type: 'uint256' },
          { name: 'daySpent', type: 'uint256' },
          { name: 'monthIndex', type: 'uint256' },
          { name: 'monthSpent', type: 'uint256' },
        ],
      },
    ],
  },
  {
    type: 'function',
    name: 'isHalted',
    stateMutability: 'view',
    inputs: [{ name: 'companyId', type: 'uint256' }],
    outputs: [{ type: 'bool' }],
  },
  {
    type: 'function',
    name: 'authorityClass',
    stateMutability: 'view',
    inputs: [
      { name: 'mandateId', type: 'uint256' },
      { name: 'amount', type: 'uint256' },
      { name: 'timestamp', type: 'uint256' },
    ],
    outputs: [{ type: 'uint8' }],
  },
] as const;


/** `ParticipationRegistry` read side (INTERFACES.md §4). */
export const PARTICIPATION_REGISTRY_ABI = [
  {
    type: 'function',
    name: 'instrumentsOf',
    stateMutability: 'view',
    inputs: [{ name: 'companyId', type: 'uint256' }],
    outputs: [{ type: 'uint256[]' }],
  },
  {
    type: 'function',
    name: 'instrumentOf',
    stateMutability: 'view',
    inputs: [{ name: 'instrumentId', type: 'uint256' }],
    outputs: [
      {
        name: '',
        type: 'tuple',
        components: [
          { name: 'instrumentId', type: 'uint256' },
          { name: 'companyId', type: 'uint256' },
          { name: 'participant', type: 'address' },
          { name: 'kind', type: 'uint8' },
          { name: 'termsHash', type: 'bytes32' },
          { name: 'effectiveFrom', type: 'uint64' },
          { name: 'effectiveUntil', type: 'uint64' },
          { name: 'status', type: 'uint8' },
          { name: 'accruedAmount', type: 'uint256' },
          { name: 'version', type: 'uint256' },
        ],
      },
    ],
  },
] as const;

/** `EvidenceRegistry` (INTERFACES.md §5). */
export const EVIDENCE_REGISTRY_ABI = [
  {
    type: 'function',
    name: 'record',
    stateMutability: 'nonpayable',
    inputs: [
      {
        name: 'e',
        type: 'tuple',
        components: [
          { name: 'settlementDigest', type: 'bytes32' },
          { name: 'companyId', type: 'uint256' },
          { name: 'obligationId', type: 'uint256' },
          { name: 'requestId', type: 'bytes32' },
          { name: 'contextHash', type: 'bytes32' },
          { name: 'policyVersion', type: 'bytes32' },
          { name: 'decision', type: 'uint8' },
          { name: 'authorityClass', type: 'uint8' },
          { name: 'recordedAt', type: 'uint64' },
        ],
      },
    ],
    outputs: [],
  },
] as const;

export const INSTRUMENT_KIND = [
  'none',
  'compensation',
  'equity-reference',
  'profit-participation',
  'revenue-participation',
] as const;

export const INSTRUMENT_STATUS = [
  'none',
  'proposed',
  'accepted',
  'active',
  'suspended',
  'terminated',
  'expired',
] as const;

export const EXECUTION_MODULE_ABI = [
  {
    type: 'function',
    name: 'approvalDigest',
    stateMutability: 'view',
    inputs: [
      { name: 'approval', type: 'tuple', components: PAYMENT_APPROVAL_COMPONENTS },
    ],
    outputs: [{ name: '', type: 'bytes32' }],
  },
  {
    type: 'function',
    name: 'executePayment',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'approval', type: 'tuple', components: PAYMENT_APPROVAL_COMPONENTS },
      { name: 'signature', type: 'bytes' },
    ],
    outputs: [{ name: 'settlementDigest', type: 'bytes32' }],
  },
  {
    type: 'event',
    name: 'PaymentSettled',
    inputs: [
      { name: 'companyId', type: 'uint256', indexed: true },
      { name: 'obligationId', type: 'uint256', indexed: true },
      { name: 'requestId', type: 'bytes32', indexed: true },
      { name: 'mandateId', type: 'uint256', indexed: false },
      { name: 'mandateVersion', type: 'uint256', indexed: false },
      { name: 'agentId', type: 'uint256', indexed: false },
      { name: 'recipient', type: 'address', indexed: false },
      { name: 'asset', type: 'address', indexed: false },
      { name: 'amount', type: 'uint256', indexed: false },
      { name: 'controlVersion', type: 'uint256', indexed: false },
      { name: 'nonce', type: 'uint256', indexed: false },
      { name: 'approvalDigest', type: 'bytes32', indexed: false },
    ],
  },
] as const;

/** `ExecutionModule.paidCount(address)` — has this company paid this address before. */
export const PAID_COUNT_ABI = [
  {
    type: 'function',
    name: 'paidCount',
    stateMutability: 'view',
    inputs: [{ name: 'recipient', type: 'address' }],
    outputs: [{ type: 'uint256' }],
  },
] as const;

/**
 * The v2 payment path. Same chokepoint, wider tuple, and `PaymentSettled` now
 * carries the class and the category. Declared separately from the v1 ABI so a
 * caller has to choose the shape rather than inherit one by accident.
 */
export const EXECUTION_MODULE_ABI_V2 = [
  {
    type: 'function',
    name: 'approvalDigest',
    stateMutability: 'view',
    inputs: [
      { name: 'approval', type: 'tuple', components: PAYMENT_APPROVAL_COMPONENTS_V2 },
    ],
    outputs: [{ name: '', type: 'bytes32' }],
  },
  {
    type: 'function',
    name: 'executePayment',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'approval', type: 'tuple', components: PAYMENT_APPROVAL_COMPONENTS_V2 },
      { name: 'signature', type: 'bytes' },
    ],
    outputs: [{ name: 'settlementDigest', type: 'bytes32' }],
  },
  ...PAID_COUNT_ABI,
  {
    type: 'function',
    name: 'recordDenial',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'approval', type: 'tuple', components: PAYMENT_APPROVAL_COMPONENTS_V2 },
      { name: 'signature', type: 'bytes' },
    ],
    outputs: [{ name: 'reason', type: 'bytes4' }],
  },
  {
    type: 'function',
    name: 'policyVersion',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ type: 'bytes32' }],
  },
  {
    type: 'event',
    name: 'PaymentDenied',
    inputs: [
      { name: 'companyId', type: 'uint256', indexed: true },
      { name: 'obligationId', type: 'uint256', indexed: true },
      { name: 'requestId', type: 'bytes32', indexed: true },
      { name: 'authorityClass', type: 'uint8', indexed: false },
      { name: 'reason', type: 'bytes4', indexed: false },
      { name: 'approvalDigest', type: 'bytes32', indexed: false },
    ],
  },
  {
    type: 'event',
    name: 'PaymentSettled',
    inputs: [
      { name: 'companyId', type: 'uint256', indexed: true },
      { name: 'obligationId', type: 'uint256', indexed: true },
      { name: 'requestId', type: 'bytes32', indexed: true },
      { name: 'mandateId', type: 'uint256', indexed: false },
      { name: 'mandateVersion', type: 'uint256', indexed: false },
      { name: 'agentId', type: 'uint256', indexed: false },
      { name: 'recipient', type: 'address', indexed: false },
      { name: 'asset', type: 'address', indexed: false },
      { name: 'amount', type: 'uint256', indexed: false },
      { name: 'authorityClass', type: 'uint8', indexed: false },
      { name: 'category', type: 'bytes32', indexed: false },
      { name: 'controlVersion', type: 'uint256', indexed: false },
      { name: 'nonce', type: 'uint256', indexed: false },
      { name: 'approvalDigest', type: 'bytes32', indexed: false },
    ],
  },
] as const;

/** Everything the read path needs. No key, so a dry run can use it. */
export interface ReaderConfig {
  readonly rpcUrl: string;
  readonly chainId: number;
  readonly companyId: bigint;
  readonly addresses: AdapterConfig['addresses'];
  readonly asset: Address;
  /** Defaults to v1, the shape the recorded exhibit runs. */
  readonly abiVersion?: 'v1' | 'v2' | 'v3';
}

export interface AdapterConfig {
  readonly rpcUrl: string;
  readonly chainId: number;
  /** Onchain company id (uint256), not the treasury address. */
  readonly companyId: bigint;
  readonly addresses: {
    readonly companyRegistry: Address;
    readonly executionModule: Address;
    readonly mandateRegistry: Address;
    readonly obligationManager: Address;
    readonly treasury: Address;
    /** v2 only. Absent on the v1 exhibit. */
    readonly evidenceRegistry?: Address;
    /** v2 only. Absent on the v1 exhibit. */
    readonly participationRegistry?: Address;
  };
  /** Which approval tuple this deployment hashes. Defaults to v1. */
  readonly abiVersion?: 'v1' | 'v2' | 'v3';
  /** The appointed execution key. It must be this address that sends the tx. */
  readonly agentPrivateKey: Hex;
  /** Asset used for cap accounting and treasury reads. tUSD8 is 6 decimals. */
  readonly asset: Address;
  /** Monotonic nonce for the signer; the contract exposes only `nonceUsed`. */
  readonly nextNonce?: () => Promise<bigint>;
}

/** Maps the onchain `MandateStatus` enum to the runtime's view of it. */
export function decodeMandateStatus(index: number): (typeof MANDATE_STATUS)[number] {
  const status = MANDATE_STATUS[index];
  if (!status) throw new Error(`unknown mandate status ${index} from the contract`);
  return status;
}

/** v2 and v3 share the mandate tuple and the payment approval tuple; v1 does not. */
function modernAbi(version: 'v1' | 'v2' | 'v3' | undefined): boolean {
  return version === 'v2' || version === 'v3';
}

/**
 * Maps the onchain `ObligationStatus` enum (0 None, 1 Proposed, 2 Approved,
 * 3 Settled, 4 Cancelled) onto the runtime vocabulary.
 */
export function decodeObligationStatus(index: number): Obligation['status'] {
  switch (index) {
    case 1:
      return 'proposed';
    case 2:
      return 'approved';
    case 3:
      return 'settled';
    case 4:
      return 'cancelled';
    default:
      throw new Error(`unknown obligation status ${index} from the contract`);
  }
}

/**
 * The v3 enum inserts `Funded` between Approved and Settled, which is why a v3 status
 * read with the v2 table would report a funded obligation as settled.
 */
export function decodeObligationStatusV3(index: number): Obligation['status'] {
  switch (index) {
    case 1:
      return 'proposed';
    case 2:
      return 'approved';
    case 3:
      return 'approved';
    case 4:
      return 'settled';
    case 5:
      return 'cancelled';
    default:
      throw new Error(`unknown obligation status ${index} from the contract`);
  }
}

/** `ObligationManager.obligationOf` answer to the runtime's view, per deployment shape. */
export function obligationAbi(version: 'v1' | 'v2' | 'v3' | undefined) {
  return version === 'v3' ? OBLIGATION_MANAGER_ABI_V3 : OBLIGATION_MANAGER_ABI;
}

/**
 * `ObligationManager.obligationOf` answer to the runtime's view. v1 and v2 name the payee
 * `recipient` and carry a single `amount`; v3 names it `beneficiary`, carries
 * `totalAmount`/`settledAmount` and a real `dueDate`, and has a `Funded` state.
 */
export function mapObligation(
  raw: Record<string, unknown>,
  opts: { company: Address; version: 'v1' | 'v2' | 'v3' | undefined },
): Obligation | null {
  if (Number(raw.obligationId) === 0) return null;
  const v3 = opts.version === 'v3';
  const status = v3 ? decodeObligationStatusV3(Number(raw.status)) : decodeObligationStatus(Number(raw.status));
  return {
    obligationId: String(raw.obligationId),
    company: opts.company,
    beneficiary: (v3 ? raw.beneficiary : raw.recipient) as Address,
    asset: raw.asset as Address,
    amount: (v3 ? raw.totalAmount : raw.amount) as bigint,
    dueDate: v3 ? Number(raw.dueDate) : Number(raw.createdAt),
    // No memo onchain. Offchain obligation records supply it; never a memo
    // recovered from a payment request.
    memo: '',
    status,
  };
}

/**
 * One mandate mapper for both paths. On a v1 contract the two authority limits
 * do not exist, and the v1 behaviour is expressed honestly as
 * `autonomousLimit = 0` (the agent never signs alone) with
 * `conditionalLimit = perTxCap` (the controller signs anything within the cap).
 */
export function mapMandate(
  raw: Record<string, unknown>,
  opts: { company: Address; agent: Address; v2: boolean },
): Mandate {
  const status = decodeMandateStatus(Number(raw.status));
  const perTxCap = raw.perTxCap as bigint;
  return {
    mandateId: String(raw.mandateId),
    company: opts.company,
    agent: opts.agent,
    version: raw.version as bigint,
    perTxCap,
    dailyCap: raw.dailyCap as bigint,
    monthlyCap: raw.monthlyCap as bigint,
    allowedAssets: [raw.asset as Address],
    allowedRecipients: [],
    validFrom: Number(raw.validFrom),
    validUntil: Number(raw.validUntil),
    revoked: status === 'revoked' || status === 'superseded',
    ...(status === 'suspended' ? { suspended: true } : {}),
    issuedAtControlVersion: raw.issuedAtControlVersion as bigint,
    autonomousLimit: opts.v2 ? ((raw.autonomousLimit as bigint | undefined) ?? 0n) : 0n,
    conditionalLimit: opts.v2 ? ((raw.conditionalLimit as bigint | undefined) ?? perTxCap) : perTxCap,
  };
}

interface PublicReader {
  readContract(args: {
    address: Address;
    abi: readonly unknown[];
    functionName: string;
    args?: readonly unknown[];
  }): Promise<unknown>;
}

/** `ParticipationRegistry.instrumentsOf` then `instrumentOf` for each. */
export async function readInstruments(
  client: PublicReader,
  registry: Address,
  companyId: bigint,
): Promise<Instrument[]> {
  const ids = (await client.readContract({
    address: registry,
    abi: PARTICIPATION_REGISTRY_ABI,
    functionName: 'instrumentsOf',
    args: [companyId],
  })) as bigint[];
  const out: Instrument[] = [];
  for (const id of ids) {
    const raw = (await client.readContract({
      address: registry,
      abi: PARTICIPATION_REGISTRY_ABI,
      functionName: 'instrumentOf',
      args: [id],
    })) as unknown as Record<string, unknown>;
    out.push(decodeInstrument(raw));
  }
  return out;
}

export function decodeInstrument(raw: Record<string, unknown>): Instrument {
  const kind = INSTRUMENT_KIND[Number(raw.kind)];
  const status = INSTRUMENT_STATUS[Number(raw.status)];
  if (!kind || kind === 'none') throw new Error(`unknown instrument kind ${String(raw.kind)}`);
  if (!status || status === 'none') throw new Error(`unknown instrument status ${String(raw.status)}`);
  return {
    instrumentId: String(raw.instrumentId),
    company: '0x0000000000000000000000000000000000000000',
    participant: raw.participant as Address,
    kind,
    termsHash: raw.termsHash as Hex,
    effectiveFrom: Number(raw.effectiveFrom),
    effectiveUntil: Number(raw.effectiveUntil),
    status,
    accruedAmount: raw.accruedAmount as bigint,
    version: raw.version as bigint,
  };
}

/**
 * Read-only client. Separate from the write path on purpose: a dry run — build
 * context, call the model, decide, print — needs no execution key at all, so it
 * cannot move funds even by mistake.
 */
export async function createLiveReader(config: ReaderConfig): Promise<ChainReader> {
  let viem: typeof import('viem');
  try {
    viem = await import('viem');
  } catch {
    throw new Error('live mode needs viem: run `pnpm add viem`');
  }
  const { createPublicClient, http, defineChain } = viem;
  const chain = defineChain({
    id: config.chainId,
    name: `chain-${config.chainId}`,
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [config.rpcUrl] } },
  });
  const pc = createPublicClient({ chain, transport: http(config.rpcUrl) });
  const toId = (id: string): bigint => {
    if (!/^\d+$/.test(id)) throw new Error(`onchain ids are uint256; got "${id}"`);
    return BigInt(id);
  };

  return {
    async getMandate(mandateId) {
      const raw = (await pc.readContract({
        address: config.addresses.mandateRegistry,
        abi: modernAbi(config.abiVersion) ? MANDATE_REGISTRY_ABI_V2 : MANDATE_REGISTRY_ABI,
        functionName: 'mandateOf',
        args: [toId(mandateId)],
      })) as unknown as Record<string, unknown>;
      if (Number(raw.mandateId) === 0) return null;
      return mapMandate(raw, {
        company: config.addresses.treasury,
        agent: '0x0000000000000000000000000000000000000000',
        v2: modernAbi(config.abiVersion),
      });
    },
    async getObligation(obligationId) {
      return toObligation(
        (await pc.readContract({
          address: config.addresses.obligationManager,
          abi: obligationAbi(config.abiVersion),
          functionName: 'obligationOf',
          args: [toId(obligationId)],
        })) as unknown as Record<string, unknown>,
      );
    },
    async listOpenObligations() {
      return (await scan()).filter((o) => o.status === 'approved' || o.status === 'proposed');
    },
    async listAllObligations() {
      return scan();
    },
    async getTreasury(company) {
      const balance = (await pc.readContract({
        address: config.addresses.treasury,
        abi: TREASURY_ABI,
        functionName: 'balanceOf',
        args: [config.asset],
      })) as bigint;
      return { company, balances: new Map([[config.asset.toLowerCase(), balance]]) };
    },
    async getDailySpent() {
      const spend = (await pc.readContract({
        address: config.addresses.mandateRegistry,
        abi: modernAbi(config.abiVersion) ? MANDATE_REGISTRY_ABI_V2 : MANDATE_REGISTRY_ABI,
        functionName: 'spendOf',
        args: [config.companyId, config.asset],
      })) as { daySpent: bigint };
      return spend.daySpent;
    },
    async getMonthlySpent() {
      const spend = (await pc.readContract({
        address: config.addresses.mandateRegistry,
        abi: modernAbi(config.abiVersion) ? MANDATE_REGISTRY_ABI_V2 : MANDATE_REGISTRY_ABI,
        functionName: 'spendOf',
        args: [config.companyId, config.asset],
      })) as { monthSpent: bigint };
      return spend.monthSpent;
    },
    async listRecentSettlements() {
      return [];
    },
    async getControlVersion() {
      return (await pc.readContract({
        address: config.addresses.companyRegistry,
        abi: COMPANY_REGISTRY_ABI,
        functionName: 'controlVersion',
        args: [config.companyId],
      })) as bigint;
    },
    async isHalted() {
      return (await pc.readContract({
        address: config.addresses.mandateRegistry,
        abi: modernAbi(config.abiVersion) ? MANDATE_REGISTRY_ABI_V2 : MANDATE_REGISTRY_ABI,
        functionName: 'isHalted',
        args: [config.companyId],
      })) as boolean;
    },
    async getPaidCount(_company, recipient) {
      if (!modernAbi(config.abiVersion)) return 0n;
      return (await pc.readContract({
        address: config.addresses.executionModule,
        abi: PAID_COUNT_ABI,
        functionName: 'paidCount',
        args: [recipient],
      })) as bigint;
    },
    async getController() {
      return (await pc.readContract({
        address: config.addresses.companyRegistry,
        abi: COMPANY_REGISTRY_ABI,
        functionName: 'controllerOf',
        args: [config.companyId],
      })) as Address;
    },
    async listInstruments() {
      if (!config.addresses.participationRegistry) return [];
      return readInstruments(pc, config.addresses.participationRegistry, config.companyId);
    },
  };

  function toObligation(raw: Record<string, unknown>): Obligation | null {
    return mapObligation(raw, { company: config.addresses.treasury, version: config.abiVersion });
  }

  async function scan(): Promise<Obligation[]> {
    const count = (await pc.readContract({
      address: config.addresses.obligationManager,
      abi: obligationAbi(config.abiVersion),
      functionName: 'obligationCount',
    })) as bigint;
    const out: Obligation[] = [];
    for (let i = 1n; i <= count; i += 1n) {
      const o = toObligation(
        (await pc.readContract({
          address: config.addresses.obligationManager,
          abi: obligationAbi(config.abiVersion),
          functionName: 'obligationOf',
          args: [i],
        })) as unknown as Record<string, unknown>,
      );
      if (o) out.push(o);
    }
    return out;
  }
}

export async function createLiveClients(config: AdapterConfig): Promise<{
  reader: ChainReader;
  module: ExecutionModuleClient;
  signer: ApprovalSigner;
  approvalContext: (mandateId: string) => Promise<ApprovalContext>;
}> {
  let viem: typeof import('viem');
  let accounts: typeof import('viem/accounts');
  try {
    viem = await import('viem');
    accounts = await import('viem/accounts');
  } catch {
    throw new Error(
      'live mode needs viem: run `pnpm add viem` (the fixture path does not require it)',
    );
  }

  const { createPublicClient, createWalletClient, http, defineChain, decodeEventLog } = viem;
  const chain = defineChain({
    id: config.chainId,
    name: `chain-${config.chainId}`,
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [config.rpcUrl] } },
  });

  const isV2 = modernAbi(config.abiVersion);
  const mandateAbi = isV2 ? MANDATE_REGISTRY_ABI_V2 : MANDATE_REGISTRY_ABI;
  const moduleAbi = isV2 ? EXECUTION_MODULE_ABI_V2 : EXECUTION_MODULE_ABI;
  const account = accounts.privateKeyToAccount(config.agentPrivateKey);
  const publicClient = createPublicClient({ chain, transport: http(config.rpcUrl) });
  const wallet = createWalletClient({ chain, transport: http(config.rpcUrl), account });

  const toId = (id: string): bigint => {
    if (!/^\d+$/.test(id)) throw new Error(`onchain ids are uint256; got "${id}"`);
    return BigInt(id);
  };

  const readMandateRaw = async (mandateId: bigint) =>
    (await publicClient.readContract({
      address: config.addresses.mandateRegistry,
      abi: modernAbi(config.abiVersion) ? MANDATE_REGISTRY_ABI_V2 : MANDATE_REGISTRY_ABI,
      functionName: 'mandateOf',
      args: [mandateId],
    })) as unknown as Record<string, unknown>;

  const toMandate = (raw: Record<string, unknown>): Mandate | null => {
    if (Number(raw.mandateId) === 0) return null;
    return mapMandate(raw, {
      company: config.addresses.treasury,
      agent: account.address,
      v2: modernAbi(config.abiVersion),
    });
  };

  const readObligationRaw = async (obligationId: bigint) =>
    (await publicClient.readContract({
      address: config.addresses.obligationManager,
      abi: obligationAbi(config.abiVersion),
      functionName: 'obligationOf',
      args: [obligationId],
    })) as unknown as Record<string, unknown>;

  const toObligation = (raw: Record<string, unknown>): Obligation | null =>
    mapObligation(raw, { company: config.addresses.treasury, version: config.abiVersion });

  const reader: ChainReader = {
    async getMandate(mandateId) {
      return toMandate(await readMandateRaw(toId(mandateId)));
    },
    async getObligation(obligationId) {
      return toObligation(await readObligationRaw(toId(obligationId)));
    },
    async listOpenObligations() {
      const count = (await publicClient.readContract({
        address: config.addresses.obligationManager,
        abi: obligationAbi(config.abiVersion),
        functionName: 'obligationCount',
      })) as bigint;
      const out: Obligation[] = [];
      // No enumerator onchain; scan and filter. O(n) — see the file header.
      for (let i = 1n; i <= count; i += 1n) {
        const obligation = toObligation(await readObligationRaw(i));
        if (obligation && (obligation.status === 'approved' || obligation.status === 'proposed')) {
          out.push(obligation);
        }
      }
      return out;
    },
    async listAllObligations() {
      const count = (await publicClient.readContract({
        address: config.addresses.obligationManager,
        abi: obligationAbi(config.abiVersion),
        functionName: 'obligationCount',
      })) as bigint;
      const out: Obligation[] = [];
      for (let i = 1n; i <= count; i += 1n) {
        const obligation = toObligation(await readObligationRaw(i));
        if (obligation) out.push(obligation);
      }
      return out;
    },
    async getTreasury(company) {
      const balance = (await publicClient.readContract({
        address: config.addresses.treasury,
        abi: TREASURY_ABI,
        functionName: 'balanceOf',
        args: [config.asset],
      })) as bigint;
      return {
        company,
        balances: new Map([[config.asset.toLowerCase(), balance]]),
      } satisfies TreasuryState;
    },
    async getDailySpent() {
      const spend = (await publicClient.readContract({
        address: config.addresses.mandateRegistry,
        abi: modernAbi(config.abiVersion) ? MANDATE_REGISTRY_ABI_V2 : MANDATE_REGISTRY_ABI,
        functionName: 'spendOf',
        args: [config.companyId, config.asset],
      })) as { daySpent: bigint };
      return spend.daySpent;
    },
    async getMonthlySpent() {
      const spend = (await publicClient.readContract({
        address: config.addresses.mandateRegistry,
        abi: modernAbi(config.abiVersion) ? MANDATE_REGISTRY_ABI_V2 : MANDATE_REGISTRY_ABI,
        functionName: 'spendOf',
        args: [config.companyId, config.asset],
      })) as { monthSpent: bigint };
      return spend.monthSpent;
    },
    async listRecentSettlements(): Promise<Settlement[]> {
      // Recovered from `PaymentSettled` by an indexer; not needed to decide.
      return [];
    },
    async getControlVersion() {
      return (await publicClient.readContract({
        address: config.addresses.companyRegistry,
        abi: COMPANY_REGISTRY_ABI,
        functionName: 'controlVersion',
        args: [config.companyId],
      })) as bigint;
    },
    async isHalted() {
      return (await publicClient.readContract({
        address: config.addresses.mandateRegistry,
        abi: modernAbi(config.abiVersion) ? MANDATE_REGISTRY_ABI_V2 : MANDATE_REGISTRY_ABI,
        functionName: 'isHalted',
        args: [config.companyId],
      })) as boolean;
    },
    async getPaidCount(_company, recipient) {
      if (!isV2) return 0n;
      return (await publicClient.readContract({
        address: config.addresses.executionModule,
        abi: PAID_COUNT_ABI,
        functionName: 'paidCount',
        args: [recipient],
      })) as bigint;
    },
    async getController() {
      return (await publicClient.readContract({
        address: config.addresses.companyRegistry,
        abi: COMPANY_REGISTRY_ABI,
        functionName: 'controllerOf',
        args: [config.companyId],
      })) as Address;
    },
    async listInstruments() {
      if (!config.addresses.participationRegistry) return [];
      return readInstruments(publicClient, config.addresses.participationRegistry, config.companyId);
    },
  };

  const module: ExecutionModuleClient = {
    async approvalDigest(approval: PaymentApproval) {
      return (await publicClient.readContract({
        address: config.addresses.executionModule,
        abi: moduleAbi,
        functionName: 'approvalDigest',
        args: [toApprovalArgs(approval)],
      })) as Hex;
    },
    async submitPayment({ approval, signature }) {
      // Sent by the appointed execution key: the contract resolves the agent from
      // msg.sender and reverts `NotAppointedExecutionKey` otherwise.
      return wallet.writeContract({
        address: config.addresses.executionModule,
        abi: moduleAbi,
        functionName: 'executePayment',
        args: [toApprovalArgs(approval), signature],
      });
    },
    ...(isV2
      ? {
          async recordDenial({ approval, signature }: { approval: PaymentApproval; signature: Hex }) {
            // Asked of the module, never of the registry: a denial has no
            // transaction to carry a log, and the registry is module-only.
            return wallet.writeContract({
              address: config.addresses.executionModule,
              abi: moduleAbi,
              functionName: 'recordDenial',
              args: [toApprovalArgs(approval), signature],
            });
          },
        }
      : {}),
    async waitForReceipt(txHash, opts): Promise<TxReceipt | null> {
      try {
        const receipt = await publicClient.waitForTransactionReceipt({
          hash: txHash,
          timeout: opts.timeoutMs,
        });
        let settlementId: string | undefined;
        for (const log of receipt.logs) {
          if (log.address.toLowerCase() !== config.addresses.executionModule.toLowerCase()) continue;
          try {
            const decoded = decodeEventLog({
              abi: moduleAbi,
              data: log.data,
              topics: log.topics,
            });
            if (decoded.eventName === 'PaymentSettled') {
              const args = decoded.args as unknown as Record<string, unknown>;
              settlementId = `${args.obligationId}:${args.requestId}`;
            }
          } catch {
            // not one of our events
          }
        }
        return {
          status: receipt.status === 'success' ? 'success' : 'reverted',
          blockNumber: Number(receipt.blockNumber),
          settlementId,
        };
      } catch (err) {
        if (/timed out|timeout/i.test((err as Error).message)) return null;
        throw err;
      }
    },
  };

  const signer: ApprovalSigner = {
    address: account.address,
    async sign(digest) {
      // The digest already includes typehash and domain separator, both computed
      // by the contract. Sign it as-is; do not rebuild either in JavaScript.
      return account.sign({ hash: digest });
    },
  };

  /**
   * Everything the signature commits to that must be true *at signing time*:
   * the live control epoch, the current mandate revision, and a fresh nonce.
   * Read here, never reused from the policy decision.
   */
  const approvalContext = async (mandateId: string): Promise<ApprovalContext> => {
    if (!config.nextNonce) {
      throw new Error(
        'live mode needs a nonce source: the contract exposes nonceUsed(signer, nonce) but no counter, so pass nextNonce',
      );
    }
    const [controlVersion, mandate, nonce] = await Promise.all([
      reader.getControlVersion(config.addresses.treasury),
      readMandateRaw(toId(mandateId)),
      config.nextNonce(),
    ]);
    return { controlVersion, mandateVersion: mandate.version as bigint, nonce };
  };

  return { reader, module, signer, approvalContext };
}

/**
 * The tuple viem needs, in the contract's exact field order. viem serialises a
 * tuple object by name, so the object must carry exactly the fields of the ABI
 * the client was built with — which is why `category` is present only when it
 * was set by the v2 codec.
 */
function toApprovalArgs(approval: PaymentApproval) {
  return {
    // Always present: viem serialises a tuple by its ABI components and ignores
    // keys the ABI does not name, so the v1 shape is unaffected while the v2
    // shape always has a value. The v1 codec never sets it, so it is zero.
    category: approval.category ?? (`0x${'00'.repeat(32)}` as Hex),
    companyId: approval.companyId,
    controlVersion: approval.controlVersion,
    treasury: approval.treasury,
    requestId: approval.requestId,
    obligationId: approval.obligationId,
    recipient: approval.recipient,
    asset: approval.asset,
    amount: approval.amount,
    mandateId: approval.mandateId,
    mandateVersion: approval.mandateVersion,
    nonce: approval.nonce,
    deadline: BigInt(approval.deadline),
  } as const;
}

/**
 * Viem serialises a struct by its ABI component order, not object key order, so
 * this object is safe with either ABI. What is NOT safe is mixing shapes: a v2
 * approval sent to a v1 module hashes a different typehash and the signature
 * will not recover. `abiVersion` on the config is that choice, made once.
 */
