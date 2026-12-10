import { parseAbi, type AbiEvent } from 'viem';

/**
 * The events this indexer consumes. Two rules:
 *
 * 1. Every v1 signature here was read from `contracts/src` (the deployed source), not
 *    recalled. `test/abi.test.ts` asserts each resulting topic0 equals the topic0 of a
 *    log actually captured from the live chain, so a typo fails the suite rather than
 *    silently narrowing the projection.
 * 2. v2 signatures appear only where `docs/INTERFACES.md` states them exactly. Where the
 *    document changes a struct without giving the new event signature, the event is
 *    deliberately absent and the indexer records the raw log as unrecognised instead of
 *    guessing an ABI. `unrecognized` counts are exposed by `/health`.
 */

/** v1 — `contracts/src`, deployed on Aevum testnet 44005. */
export const V1_EVENTS = parseAbi([
  'event CompanyCreated(uint256 indexed companyId, uint256 indexed tokenId, address indexed controller, address treasury, address executionModule, string name)',
  'event CompanyRegistered(uint256 indexed companyId, uint256 indexed tokenId, address indexed controller, address treasury, address executionModule)',
  'event ControlMutatorSet(address indexed mutator, bool allowed)',
  'event ManifestAttached(uint256 indexed companyId, address treasury, address executionModule)',
  'event ControlVersionBumped(uint256 indexed companyId, uint256 newVersion, address indexed by)',
  'event AgentRegistered(uint256 indexed agentId, address indexed operator)',
  'event OperatorRotated(uint256 indexed agentId, address indexed previousOperator, address indexed newOperator)',
  'event AgentAppointed(uint256 indexed companyId, uint256 indexed agentId, address indexed executionKey, uint256 controlVersion)',
  'event AppointmentRevoked(uint256 indexed companyId, uint256 indexed agentId, uint256 controlVersion)',
  'event MandateIssued(uint256 indexed mandateId, uint256 indexed companyId, uint256 indexed version, address asset, uint256 perTxCap, uint256 dailyCap, uint256 monthlyCap, uint64 validFrom, uint64 validUntil, uint256 controlVersion)',
  'event MandateRevised(uint256 indexed mandateId, uint256 indexed companyId, uint256 indexed version, uint256 supersededMandateId, uint256 controlVersion)',
  'event MandatePaused(uint256 indexed mandateId, uint256 indexed companyId, uint256 controlVersion)',
  'event MandateResumedEvent(uint256 indexed mandateId, uint256 indexed companyId, uint256 controlVersion)',
  'event MandateRevokedEvent(uint256 indexed mandateId, uint256 indexed companyId, uint256 controlVersion)',
  'event SpendConsumed(uint256 indexed companyId, address indexed asset, uint256 amount, uint256 daySpent, uint256 monthSpent)',
  'event ObligationProposed(uint256 indexed obligationId, uint256 indexed companyId, address indexed recipient, address asset, uint256 amount, bytes32 requestId)',
  'event ObligationApproved(uint256 indexed obligationId, uint256 indexed companyId)',
  'event ObligationSettled(uint256 indexed obligationId, uint256 indexed companyId, bytes32 indexed requestId, address recipient, address asset, uint256 amount)',
  'event ObligationCancelled(uint256 indexed obligationId, uint256 indexed companyId)',
  'event PaymentExecuted(address indexed asset, address indexed recipient, uint256 amount)',
  'event PaymentSettled(uint256 indexed companyId, uint256 indexed obligationId, bytes32 indexed requestId, uint256 mandateId, uint256 mandateVersion, uint256 agentId, address recipient, address asset, uint256 amount, uint256 controlVersion, uint256 nonce, bytes32 approvalDigest)',
  // ERC-721 emits on mint. On this system a mint is a company coming into existence, and
  // after that the token is soulbound, so every Transfer row is a creation record.
  'event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)',
  'event Approval(address indexed owner, address indexed approved, uint256 indexed tokenId)',
]);

/**
 * v2 — stated exactly in `docs/INTERFACES.md`.
 *
 * `FounderTransferProposed`/`FounderTransferred` are section 1 verbatim. Section 3 says
 * `PaymentSettled` gains `uint8 authorityClass` and `bytes32 category`; it does not give
 * the argument order, so no v2 `PaymentSettled` signature is registered here. Until the
 * contracts thread publishes it, those logs land in `chain_events` marked unrecognised
 * rather than being decoded against a guessed layout.
 */
export const V2_EVENTS = parseAbi([
  'event FounderTransferProposed(uint256 indexed companyId, address indexed from, address indexed to)',
  'event FounderTransferred(uint256 indexed companyId, address indexed from, address indexed to)',
]);

export interface EventDefinition {
  readonly name: string;
  readonly abi: AbiEvent;
  /** Which contract emitted it. Used to reject a log whose address does not match. */
  readonly contract: string;
}

function definitions(events: readonly AbiEvent[], contract: string, names: readonly string[]): EventDefinition[] {
  return names.map((name) => {
    const found = events.find((e) => e.type === 'event' && e.name === name);
    if (!found) throw new Error(`event ${name} missing from the ABI table`);
    return { name, abi: found, contract };
  });
}

const V1_LAYOUT: readonly [string, readonly string[]][] = [
  ['CompanyFactory', ['CompanyCreated']],
  ['CompanyRegistry', ['CompanyRegistered', 'ManifestAttached', 'ControlVersionBumped', 'ControlMutatorSet']],
  ['CompanyNFT', ['Transfer', 'Approval']],
  ['CompanyTreasury', ['PaymentExecuted']],
  ['ExecutionModule', ['PaymentSettled']],
  ['AgentIdentity', ['AgentRegistered', 'OperatorRotated']],
  ['AppointmentRegistry', ['AgentAppointed', 'AppointmentRevoked']],
  [
    'MandateRegistry',
    [
      'MandateIssued',
      'MandateRevised',
      'MandatePaused',
      'MandateResumedEvent',
      'MandateRevokedEvent',
      'SpendConsumed',
    ],
  ],
  [
    'ObligationManager',
    ['ObligationProposed', 'ObligationApproved', 'ObligationSettled', 'ObligationCancelled'],
  ],
];

const V2_LAYOUT: readonly [string, readonly string[]][] = [
  ['CompanyGovernance', ['FounderTransferProposed', 'FounderTransferred']],
];

export const V1_EVENT_DEFINITIONS: readonly EventDefinition[] = V1_LAYOUT.flatMap(([contract, names]) =>
  definitions(V1_EVENTS, contract, names),
);

export const V2_EVENT_DEFINITIONS: readonly EventDefinition[] = V2_LAYOUT.flatMap(([contract, names]) =>
  definitions(V2_EVENTS, contract, names),
);

/** Marker used when a log's topic0 matches nothing in the table. */
export const UNRECOGNIZED = 'unrecognized';
