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
 * v2 — read from `contracts/src` at HEAD 5e104be, and every topic0 below computed with
 * `toEventSelector` and cross-checked against the values published in the crew brief.
 * `test/abi.test.ts` pins those four published topic0s so a later edit cannot silently drift
 * from the number three other threads code against.
 *
 * Note which v1 signatures changed, because they are *not* the same event with more fields
 * at the same selector: `PaymentSettled`, `MandateIssued`, `SpendConsumed` and
 * `ManifestAttached` all gain arguments, so each has a distinct topic0. Both versions are
 * registered; which one matches is decided by topic0, never by guesswork.
 */
export const V2_EVENTS = parseAbi([
  // EvidenceRegistry
  'event EvidenceRecorded(bytes32 indexed settlementDigest, uint256 indexed companyId, uint256 indexed obligationId, uint8 decision, uint8 authorityClass)',
  // FounderGovernance
  'event FounderTransferProposed(uint256 indexed companyId, address indexed from, address indexed to)',
  'event FounderTransferred(uint256 indexed companyId, address indexed from, address indexed to)',
  'event FounderTransferCancelled(uint256 indexed companyId, address indexed from, address indexed to)',
  // ExecutionModule
  'event PaymentSettled(uint256 indexed companyId, uint256 indexed obligationId, bytes32 indexed requestId, uint256 mandateId, uint256 mandateVersion, uint256 agentId, address recipient, address asset, uint256 amount, uint8 authorityClass, bytes32 category, uint256 controlVersion, uint256 nonce, bytes32 approvalDigest)',
  'event PaymentDenied(uint256 indexed companyId, uint256 indexed obligationId, bytes32 indexed requestId, uint8 authorityClass, bytes4 reason, bytes32 approvalDigest)',
  'event PolicyVersionSet(uint256 indexed companyId, bytes32 policyVersion)',
  // MandateRegistry
  'event MandateIssued(uint256 indexed mandateId, uint256 indexed companyId, uint256 indexed version, address asset, uint256 perTxCap, uint256 dailyCap, uint256 monthlyCap, uint256 autonomousLimit, uint256 conditionalLimit, uint64 validFrom, uint64 validUntil, uint256 controlVersion)',
  'event RecipientCapSet(uint256 indexed mandateId, address indexed recipient, uint256 cap)',
  'event CategoryCapSet(uint256 indexed mandateId, bytes32 indexed category, uint256 cap)',
  'event AssetCapSet(uint256 indexed mandateId, address indexed asset, uint256 cap)',
  'event SpendConsumed(uint256 indexed companyId, address indexed asset, uint256 amount, address indexed recipient, bytes32 category, uint8 authorityClass, uint256 daySpent, uint256 monthSpent)',
  // CompanyRegistry
  'event ManifestAttached(uint256 indexed companyId, uint256 manifestVersion, address treasury, address executionModule)',
  'event GovernanceSet(address indexed governance)',
  'event CompanyPauseSet(uint256 indexed companyId, bool paused, uint256 controlVersion)',
  // ParticipationRegistry
  'event InstrumentProposed(uint256 indexed instrumentId, uint256 indexed companyId, address indexed participant, uint8 kind, bytes32 termsHash)',
  'event InstrumentAccepted(uint256 indexed instrumentId, uint256 indexed companyId, address indexed participant)',
  'event InstrumentActivated(uint256 indexed instrumentId, uint256 indexed companyId)',
  'event InstrumentSuspended(uint256 indexed instrumentId, uint256 indexed companyId)',
  'event InstrumentResumed(uint256 indexed instrumentId, uint256 indexed companyId)',
  'event InstrumentTerminated(uint256 indexed instrumentId, uint256 indexed companyId, uint256 accruedAmount)',
  'event InstrumentAccrued(uint256 indexed instrumentId, uint256 amount, uint256 accruedAmount)',
]);

/**
 * v3 — read from `contracts/src` at the commit that implemented it (b09933e), every topic0
 * computed with `toEventSelector` rather than transcribed.
 *
 * Which v2 events change shape, and which do not, matters:
 *
 * - `ObligationProposed` keeps its selector, because the rename `recipient` → `beneficiary` is
 *   a pure rename: the indexed types are identical, so v2 and v3 logs share a topic0. It is
 *   registered once, in the v1/v2 table, and decodes for both.
 * - `ObligationSettled`, `EvidenceRecorded`, `AgentAppointed` and `AppointmentRevoked` all gain
 *   arguments, so each has a new selector and is registered here alongside its predecessor.
 */
export const V3_EVENTS = parseAbi([
  'event ParticipantRegistered(uint256 indexed participantId, uint256 indexed companyId, address indexed account, bytes32 role)',
  'event ParticipantStatusChanged(uint256 indexed participantId, uint256 indexed companyId, uint8 status)',
  'event ParticipantConsentSet(uint256 indexed participantId, bytes32 consentRef)',
  'event ObligationFunded(uint256 indexed obligationId, uint256 indexed companyId, uint256 available)',
  'event ObligationSettled(uint256 indexed obligationId, uint256 indexed companyId, bytes32 indexed requestId, address beneficiary, address asset, uint256 totalAmount, uint256 settledAmount)',
  'event AgentAppointed(uint256 indexed appointmentId, uint256 indexed companyId, uint256 indexed agentId, address executionKey, uint64 expiresAt, uint256 controlVersion)',
  'event AppointmentRevoked(uint256 indexed appointmentId, uint256 indexed companyId, uint256 indexed agentId, uint256 controlVersion)',
  'event AppointmentSuspended(uint256 indexed appointmentId, uint256 indexed companyId, uint256 indexed agentId, uint256 controlVersion)',
  'event AppointmentResumed(uint256 indexed appointmentId, uint256 indexed companyId, uint256 indexed agentId, uint256 controlVersion)',
  'event AppointmentMandateUpdated(uint256 indexed appointmentId, uint256 indexed mandateId, uint256 mandateVersion)',
  'event EvidenceRecorded(bytes32 indexed settlementDigest, uint256 indexed companyId, uint256 indexed obligationId, address actor, uint8 decision, uint8 authorityClass)',
  'event CompanyStatusChanged(uint256 indexed companyId, uint8 status)',
  'event RecipientAllowedSet(uint256 indexed mandateId, address indexed recipient, bool allowed)',
  // Wiring, not business events: the deploy set emits them once, and leaving them undecoded
  // would report them as unrecognised logs forever.
  'event AppointmentsSet(address indexed appointments)',
  'event MandateRegistrySet(address indexed mandateRegistry)',
  // v4 governance: the acquisition module is bound at construction, and a rotation that skips
  // an approved acquisition is marked so every control change is classifiable as a sale or a
  // recovery. Recorded, not projected — the governance read path re-derives both from chain.
  'event AcquisitionBound(address indexed acquisition)',
  'event ControlChangeOutsideAcquisition(uint256 indexed companyId, address indexed from, address indexed to)',
  'event RotationTimelockSet(uint256 indexed companyId, uint64 proposeDelay, uint64 proposalWindow, uint64 governanceVersion)',
]);

/**
 * v4 — the change-of-control module plus the events v4 added to the modules that already
 * existed. `AcquisitionManager` is new; the schedule set and `GovernanceVersionBumped` are
 * emitted by `ObligationManager` and `CompanyRegistry` as compiled for v4. They had never
 * appeared on this chain before the v4 scenario ran, which is why the event table did not
 * carry them: a signature that no log has produced yet is still a signature the deployed
 * source declares, and leaving it out makes the indexer report its own gap as a chain fact.
 */
export const V4_EVENTS = parseAbi([
  'event AcquisitionProposed(uint256 indexed proposalId, uint256 indexed companyId, address indexed proposer, address acquirer, address considerationAsset, uint256 considerationAmount, bytes32 termsHash, uint64 expiresAt)',
  'event AcquisitionApproved(uint256 indexed proposalId, uint256 indexed companyId, address indexed approver, uint256 approvalEpoch)',
  'event AcquisitionRejected(uint256 indexed proposalId, uint256 indexed companyId, address indexed by)',
  'event AcquisitionCancelled(uint256 indexed proposalId, uint256 indexed companyId, address indexed by)',
  'event AcquisitionExpired(uint256 indexed proposalId, uint256 indexed companyId)',
  'event ConsiderationRecorded(uint256 indexed proposalId, uint256 indexed companyId, address asset, uint256 amount, bool escrowed, bytes32 considerationHash)',
  'event ObligationReconciled(uint256 indexed proposalId, uint256 indexed companyId, bytes32 reconciliationHash, uint256 openObligations, uint256 inheritedMandateId, uint256 inheritedAgentCount)',
  'event AuthoritiesFrozen(uint256 indexed proposalId, uint256 indexed companyId, uint256 agentCount, bytes32 rotationHash)',
  'event AcquisitionCompleted(uint256 indexed proposalId, uint256 indexed companyId, address indexed previousController, address acquirer, uint256 approvalEpoch, uint256 transferEpoch, bytes32 reconciliationHash)',
  'event DueDiligenceGranted(uint256 indexed proposalId, uint256 indexed companyId, address indexed grantee, bytes32 scope, uint64 expiresAt)',
  'event DueDiligenceRevoked(uint256 indexed proposalId, uint256 indexed companyId, address indexed grantee, bytes32 scope)',
  // ObligationManager: standing payment instructions. `beneficiary` is the payee of every run,
  // `start`/`end` bound the window a run may be materialised in, and `maxRuns` caps the series
  // independently of that window. `ScheduleCreated` carries no creator — see the projection.
  'event ScheduleCreated(uint256 indexed scheduleId, uint256 indexed companyId, address indexed beneficiary, address asset, uint256 amount, bytes32 category, uint64 interval, uint64 start, uint64 end, uint32 maxRuns)',
  'event ScheduleRan(uint256 indexed scheduleId, uint256 indexed companyId, uint256 indexed obligationId, uint32 runIndex)',
  'event ScheduleCancelled(uint256 indexed scheduleId, uint256 indexed companyId, uint32 runsDone)',
  'event ScheduleCompleted(uint256 indexed scheduleId, uint256 indexed companyId, uint32 runsDone)',
  // CompanyRegistry: the rules version, which is what a shortened rotation timelock bumps.
  // Separate from `ControlVersionBumped` on purpose — a rule change does not move authority,
  // so it must not stale approvals.
  'event GovernanceVersionBumped(uint256 indexed companyId, uint64 version, address indexed by)',
]);

const V4_LAYOUT: readonly [string, readonly string[]][] = [
  [
    'AcquisitionManager',
    [
      'AcquisitionProposed',
      'AcquisitionApproved',
      'AcquisitionRejected',
      'AcquisitionCancelled',
      'AcquisitionExpired',
      'ConsiderationRecorded',
      'ObligationReconciled',
      'AuthoritiesFrozen',
      'AcquisitionCompleted',
      'DueDiligenceGranted',
      'DueDiligenceRevoked',
    ],
  ],
  [
    'ObligationManager',
    ['ScheduleCreated', 'ScheduleRan', 'ScheduleCancelled', 'ScheduleCompleted'],
  ],
  ['CompanyRegistry', ['GovernanceVersionBumped']],
];

export const V4_EVENT_DEFINITIONS: readonly EventDefinition[] = V4_LAYOUT.flatMap(([contract, names]) =>
  definitions(V4_EVENTS, contract, names),
);

/**
 * The topic0 values published in the crew brief, computed there from the same source.
 * Pinned here because three other threads code against them: if this table ever produces a
 * different number, that is a defect in this file, not a reason to have their threads change.
 */
export const PUBLISHED_V2_TOPICS: readonly { readonly name: string; readonly topic0: string }[] = [
  { name: 'PaymentSettled', topic0: '0xb70b3d85403e6c826a338df0ca4f210fec1243e7a391b1056008d8ab497bfd96' },
  { name: 'PaymentDenied', topic0: '0x22b2a4038e7f8a91f5f6edc3442218ef01b5a1eda6b2b3c606e941c0eafbd987' },
  { name: 'EvidenceRecorded', topic0: '0x3f1e5f368a194925c97dfefa5ba21ad5e4c025c921ddb188542d41c5bb3e26ca' },
  { name: 'FounderTransferred', topic0: '0x164bdebad3f8239f2092a69f6b39fd3bc59b24a3ad7b94534fab4f421efe1456' },
];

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

const V3_LAYOUT: readonly [string, readonly string[]][] = [
  ['ParticipantRegistry', ['ParticipantRegistered', 'ParticipantStatusChanged', 'ParticipantConsentSet']],
  ['ObligationManager', ['ObligationFunded', 'ObligationSettled']],
  [
    'AppointmentRegistry',
    [
      'AgentAppointed',
      'AppointmentRevoked',
      'AppointmentSuspended',
      'AppointmentResumed',
      'AppointmentMandateUpdated',
    ],
  ],
  ['EvidenceRegistry', ['EvidenceRecorded']],
  ['CompanyRegistry', ['CompanyStatusChanged']],
  ['MandateRegistry', ['RecipientAllowedSet', 'AppointmentsSet']],
  ['AppointmentRegistry', ['MandateRegistrySet']],
  ['CompanyGovernance', ['AcquisitionBound', 'ControlChangeOutsideAcquisition', 'RotationTimelockSet']],
];

const V2_LAYOUT: readonly [string, readonly string[]][] = [
  ['EvidenceRegistry', ['EvidenceRecorded']],
  ['CompanyGovernance', ['FounderTransferProposed', 'FounderTransferred', 'FounderTransferCancelled']],
  ['ExecutionModule', ['PaymentSettled', 'PaymentDenied', 'PolicyVersionSet']],
  [
    'MandateRegistry',
    [
      'MandateIssued',
      'RecipientCapSet',
      'CategoryCapSet',
      'AssetCapSet',
      'SpendConsumed',
    ],
  ],
  ['CompanyRegistry', ['ManifestAttached', 'GovernanceSet', 'CompanyPauseSet']],
  [
    'ParticipationRegistry',
    [
      'InstrumentProposed',
      'InstrumentAccepted',
      'InstrumentActivated',
      'InstrumentSuspended',
      'InstrumentResumed',
      'InstrumentTerminated',
      'InstrumentAccrued',
    ],
  ],
];

export const V1_EVENT_DEFINITIONS: readonly EventDefinition[] = V1_LAYOUT.flatMap(([contract, names]) =>
  definitions(V1_EVENTS, contract, names),
);

export const V2_EVENT_DEFINITIONS: readonly EventDefinition[] = V2_LAYOUT.flatMap(([contract, names]) =>
  definitions(V2_EVENTS, contract, names),
);

export const V3_EVENT_DEFINITIONS: readonly EventDefinition[] = V3_LAYOUT.flatMap(([contract, names]) =>
  definitions(V3_EVENTS, contract, names),
);

/** Marker used when a log's topic0 matches nothing in the table. */
export const UNRECOGNIZED = 'unrecognized';
