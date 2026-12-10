import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeEventTopics, encodeAbiParameters, parseAbi, toEventSelector } from 'viem';
import { openDatabase, all, one } from '../src/db/database.ts';
import { FinancialIndexer } from '../src/indexer/indexer.ts';
import { FakeChain, hashOf, makeBlock, makeLog } from '../src/chain/fake.ts';
import { contractIndex } from '../src/chain/fixture.ts';
import type { Hex } from '../src/domain/types.ts';
import type { RpcLog } from '../src/chain/rpc.ts';
import { EVIDENCE_OF_SELECTOR } from '../src/chain/evidence-reader.ts';
import { toFunctionSelector } from 'viem';

/**
 * v2 coverage.
 *
 * v2 is not deployed yet — the contracts thread is still writing it — so this cannot be a
 * live test and does not pretend to be. What it does prove is that the indexer decodes the
 * events `docs/INTERFACES.md` states exactly, and that a v2 report of a settlement lands in
 * the same projections as v1 with the new fields populated.
 *
 * The fixtures here are constructed from the interface document, not captured from a chain.
 * When v2 is deployed, `scripts/record-fixture.ts` should record it and this file should be
 * re-pointed at real logs.
 */

const V2 = {
  CompanyFactory: '0x00000000000000000000000000000000000000f1',
  CompanyRegistry: '0x00000000000000000000000000000000000000f2',
  CompanyGovernance: '0x00000000000000000000000000000000000000f3',
  ExecutionModule: '0x00000000000000000000000000000000000000f4',
  MandateRegistry: '0x00000000000000000000000000000000000000f5',
  ObligationManager: '0x00000000000000000000000000000000000000f6',
  EvidenceRegistry: '0x00000000000000000000000000000000000000f7',
  ParticipationRegistry: '0x00000000000000000000000000000000000000f8',
} as const;

const FOUNDER_TRANSFERRED = parseAbi([
  'event FounderTransferred(uint256 indexed companyId, address indexed from, address indexed to)',
])[0]!;

const CONTROL_BUMPED = parseAbi([
  'event ControlVersionBumped(uint256 indexed companyId, uint256 newVersion, address indexed by)',
])[0]!;

const COMPANY_CREATED = parseAbi([
  'event CompanyCreated(uint256 indexed companyId, uint256 indexed tokenId, address indexed controller, address treasury, address executionModule, string name)',
])[0]!;

const MANDATE_ISSUED_V1 = parseAbi([
  'event MandateIssued(uint256 indexed mandateId, uint256 indexed companyId, uint256 indexed version, address asset, uint256 perTxCap, uint256 dailyCap, uint256 monthlyCap, uint64 validFrom, uint64 validUntil, uint256 controlVersion)',
])[0]!;

const MANDATE_ISSUED_V2 = parseAbi([
  'event MandateIssued(uint256 indexed mandateId, uint256 indexed companyId, uint256 indexed version, address asset, uint256 perTxCap, uint256 dailyCap, uint256 monthlyCap, uint256 autonomousLimit, uint256 conditionalLimit, uint64 validFrom, uint64 validUntil, uint256 controlVersion)',
])[0]!;

const PAYMENT_DENIED = parseAbi([
  'event PaymentDenied(uint256 indexed companyId, uint256 indexed obligationId, bytes32 indexed requestId, uint8 authorityClass, bytes4 reason, bytes32 approvalDigest)',
])[0]!;

const EVIDENCE_RECORDED = parseAbi([
  'event EvidenceRecorded(bytes32 indexed settlementDigest, uint256 indexed companyId, uint256 indexed obligationId, uint8 decision, uint8 authorityClass)',
])[0]!;

const INSTRUMENT_PROPOSED = parseAbi([
  'event InstrumentProposed(uint256 indexed instrumentId, uint256 indexed companyId, address indexed participant, uint8 kind, bytes32 termsHash)',
])[0]!;

const INSTRUMENT_TERMINATED = parseAbi([
  'event InstrumentTerminated(uint256 indexed instrumentId, uint256 indexed companyId, uint256 accruedAmount)',
])[0]!;

const COMPANY_PAUSE_SET = parseAbi([
  'event CompanyPauseSet(uint256 indexed companyId, bool paused, uint256 controlVersion)',
])[0]!;

type AnyEvent = Parameters<typeof toEventSelector>[0];

function topicOf(event: AnyEvent): Hex {
  return toEventSelector(event) as Hex;
}

function logFor(
  event: AnyEvent,
  address: Hex,
  block: { number: number; hash: Hex },
  indexed: unknown[],
  data: Hex,
  logIndex: number,
): ReturnType<typeof makeLog> {
  const topics = encodeEventTopics({ abi: [event], args: indexed as never }) as Hex[];
  return makeLog({
    address,
    topics,
    data,
    blockNumber: block.number,
    blockHash: block.hash,
    transactionHash: hashOf(`tx-${block.number}-${logIndex}`),
    logIndex,
  });
}

test('a v2 founder transfer moves the controller and is recorded', async () => {
  const b1 = makeBlock(100, 'v2-a', 1_800_000_000);
  const b2 = makeBlock(101, 'v2-a', 1_800_000_060, [], b1.hash);

  const created = logFor(
    COMPANY_CREATED,
    V2.CompanyFactory as Hex,
    b1,
    [1n, 1n, `0x${'11'.repeat(20)}`],
    encodeAbiParameters(
      [{ type: 'address' }, { type: 'address' }, { type: 'string' }],
      [V2.CompanyFactory as Hex, V2.ExecutionModule as Hex, 'V2 Co'],
    ),
    0,
  );

  const newFounder = `0x${'22'.repeat(20)}` as Hex;
  const transferred = logFor(
    FOUNDER_TRANSFERRED,
    V2.CompanyGovernance as Hex,
    b2,
    [1n, `0x${'11'.repeat(20)}`, newFounder],
    '0x',
    0,
  );

  const bumped = logFor(
    CONTROL_BUMPED,
    V2.CompanyRegistry as Hex,
    b2,
    [1n, `0x${'33'.repeat(20)}`],
    encodeAbiParameters([{ type: 'uint256' }], [2n]),
    1,
  );

  const blocks = [{ ...b1, logs: [created] }, { ...b2, logs: [transferred, bumped] }];
  const chain = new FakeChain(blocks);
  const db = openDatabase(':memory:');
  const indexer = new FinancialIndexer({
    rpc: chain,
    db,
    deployBlock: 100,
    addresses: Object.values(V2) as Hex[],
    contractByAddress: contractIndex({ ...V2 }),
    includeV2: true,
  });

  const progress = await indexer.run();
  assert.equal(progress.unrecognized, 0, 'v2 founder events must decode with includeV2');

  const company = one<{ controller: string }>(db, 'SELECT controller FROM companies WHERE company_id = ?', '1');
  assert.equal(company?.controller, newFounder);

  const versions = all<{ version: string }>(db, 'SELECT version FROM control_versions WHERE company_id = ?', '1');
  assert.ok(versions.some((v) => v.version === '2'), 'the control epoch must advance');

  const events = all<{ event_name: string }>(db, 'SELECT event_name FROM chain_events ORDER BY block_number, log_index');
  assert.ok(events.some((e) => e.event_name === 'FounderTransferred'));
});

test('without includeV2 a v2 governance event is stored raw, never guessed', async () => {
  const b1 = makeBlock(200, 'v2-b', 1_800_000_000);
  const transferred = logFor(
    FOUNDER_TRANSFERRED,
    V2.CompanyGovernance as Hex,
    b1,
    [1n, `0x${'11'.repeat(20)}`, `0x${'22'.repeat(20)}`],
    '0x',
    0,
  );
  const chain = new FakeChain([{ ...b1, logs: [transferred] }]);
  const db = openDatabase(':memory:');
  const indexer = new FinancialIndexer({
    rpc: chain,
    db,
    deployBlock: 200,
    addresses: Object.values(V2) as Hex[],
    contractByAddress: contractIndex({ ...V2 }),
    includeV2: false,
  });

  const progress = await indexer.run();
  assert.equal(progress.unrecognized, 1);
  const raw = one<{ event_name: string | null }>(db, 'SELECT event_name FROM chain_events');
  assert.equal(raw?.event_name, null);
});

test('v2 mandate events reuse the v1 projection path', async () => {
  // v2 changes the Mandate struct, but the MandateIssued argument list in INTERFACES.md is
  // the v1 one plus the two limits, which the document does not enumerate in event form.
  // This test pins the part that is specified: the asset and caps land in the projection.
  const b1 = makeBlock(300, 'v2-c', 1_800_000_000);
  const asset = `0x${'44'.repeat(20)}` as Hex;
  const issued = logFor(
    MANDATE_ISSUED_V1,
    V2.MandateRegistry as Hex,
    b1,
    [7n, 1n, 1n],
    encodeAbiParameters(
      [
        { type: 'address' },
        { type: 'uint256' },
        { type: 'uint256' },
        { type: 'uint256' },
        { type: 'uint64' },
        { type: 'uint64' },
        { type: 'uint256' },
      ],
      [asset, 1_000_000n, 5_000_000n, 5_000_000n, 1_799_000_000n, 1_802_000_000n, 3n],
    ),
    0,
  );
  const chain = new FakeChain([{ ...b1, logs: [issued] }]);
  const db = openDatabase(':memory:');
  const indexer = new FinancialIndexer({
    rpc: chain,
    db,
    deployBlock: 300,
    addresses: Object.values(V2) as Hex[],
    contractByAddress: contractIndex({ ...V2 }),
    includeV2: true,
  });
  await indexer.run();

  const mandate = one<{ per_tx_cap: string; daily_cap: string; status: string }>(
    db,
    'SELECT per_tx_cap, daily_cap, status FROM mandates WHERE mandate_id = ?',
    '7',
  );
  assert.equal(mandate?.per_tx_cap, '1000000');
  assert.equal(mandate?.daily_cap, '5000000');
  assert.equal(mandate?.status, 'active');
  assert.equal(topicOf(FOUNDER_TRANSFERRED).length, 66);
});

test('v2 mandate limits and authority class land in the projection', async () => {
  const b1 = makeBlock(400, 'v2-d', 1_800_000_000);
  const asset = `0x${'44'.repeat(20)}` as Hex;
  const issued = logFor(
    MANDATE_ISSUED_V2,
    V2.MandateRegistry as Hex,
    b1,
    [11n, 1n, 1n],
    encodeAbiParameters(
      [
        { type: 'address' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' },
        { type: 'uint256' }, { type: 'uint256' }, { type: 'uint64' }, { type: 'uint64' },
        { type: 'uint256' },
      ],
      [asset, 1_000_000n, 5_000_000n, 5_000_000n, 250_000n, 750_000n, 1_799_000_000n, 1_802_000_000n, 3n],
    ),
    0,
  );
  const chain = new FakeChain([{ ...b1, logs: [issued] }]);
  const db = openDatabase(':memory:');
  const indexer = new FinancialIndexer({
    rpc: chain,
    db,
    deployBlock: 400,
    addresses: Object.values(V2) as Hex[],
    contractByAddress: contractIndex({ ...V2 }),
    includeV2: true,
  });
  await indexer.run();

  const mandate = one<{ autonomous_limit: string; conditional_limit: string; authority_class: string }>(
    db,
    'SELECT autonomous_limit, conditional_limit, authority_class FROM mandates WHERE mandate_id = ?',
    '11',
  );
  assert.equal(mandate?.autonomous_limit, '250000');
  assert.equal(mandate?.conditional_limit, '750000');
  assert.equal(mandate?.authority_class, 'conditional');
});

test('a v2 denial is recorded with its reason and class', async () => {
  const b1 = makeBlock(500, 'v2-e', 1_800_000_000);
  const denied = logFor(
    PAYMENT_DENIED,
    V2.ExecutionModule as Hex,
    b1,
    [1n, 4n, `0x${'77'.repeat(32)}`],
    encodeAbiParameters(
      [{ type: 'uint8' }, { type: 'bytes4' }, { type: 'bytes32' }],
      [2, '0x12345678', `0x${'88'.repeat(32)}`],
    ),
    0,
  );
  const chain = new FakeChain([{ ...b1, logs: [denied] }]);
  const db = openDatabase(':memory:');
  const indexer = new FinancialIndexer({
    rpc: chain,
    db,
    deployBlock: 500,
    addresses: Object.values(V2) as Hex[],
    contractByAddress: contractIndex({ ...V2 }),
    includeV2: true,
  });
  await indexer.run();

  const row = one<{ reason: string; authority_class: string; obligation_id: string }>(
    db,
    'SELECT reason, authority_class, obligation_id FROM denials',
  );
  assert.ok(row, 'a denial must be a first-class record, not just a log line');
  assert.equal(row!.reason, '0x12345678');
  assert.equal(row!.authority_class, '2');
  assert.equal(row!.obligation_id, '4');
});

test('an evidence record lands onchain without its context hash', async () => {
  const b1 = makeBlock(600, 'v2-f', 1_800_000_000);
  const digest = `0x${'99'.repeat(32)}` as Hex;
  const recorded = logFor(
    EVIDENCE_RECORDED,
    V2.EvidenceRegistry as Hex,
    b1,
    [digest, 1n, 5n],
    encodeAbiParameters([{ type: 'uint8' }, { type: 'uint8' }], [1, 2]),
    0,
  );
  const chain = new FakeChain([{ ...b1, logs: [recorded] }]);
  const db = openDatabase(':memory:');
  const indexer = new FinancialIndexer({
    rpc: chain,
    db,
    deployBlock: 600,
    addresses: Object.values(V2) as Hex[],
    contractByAddress: contractIndex({ ...V2 }),
    includeV2: true,
  });
  await indexer.run();

  const row = one<{ decision: string; authority_class: string; obligation_id: string }>(
    db,
    'SELECT decision, authority_class, obligation_id FROM evidence_records WHERE settlement_digest = ?',
    digest,
  );
  assert.equal(row?.decision, '1');
  assert.equal(row?.authority_class, '2');
  assert.equal(row?.obligation_id, '5');
  // The event carries ids and outcome only; contextHash/policyVersion are read on demand.
  const columns = all<{ name: string }>(db, 'PRAGMA table_info(evidence_records)').map((c) => c.name);
  assert.ok(!columns.includes('context_hash'));
});

test('terminating an instrument keeps its accrued entitlement', async () => {
  const b1 = makeBlock(700, 'v2-g', 1_800_000_000);
  const participant = `0x${'aa'.repeat(20)}` as Hex;
  const proposed = logFor(
    INSTRUMENT_PROPOSED,
    V2.ParticipationRegistry as Hex,
    b1,
    [3n, 1n, participant],
    encodeAbiParameters([{ type: 'uint8' }, { type: 'bytes32' }], [1, `0x${'11'.repeat(32)}`]),
    0,
  );
  const b2 = makeBlock(701, 'v2-g', 1_800_000_060, [], b1.hash);
  const terminated = logFor(
    INSTRUMENT_TERMINATED,
    V2.ParticipationRegistry as Hex,
    b2,
    [3n, 1n],
    encodeAbiParameters([{ type: 'uint256' }], [900_000n]),
    0,
  );
  const chain = new FakeChain([
    { ...b1, logs: [proposed] },
    { ...b2, logs: [terminated] },
  ]);
  const db = openDatabase(':memory:');
  const indexer = new FinancialIndexer({
    rpc: chain,
    db,
    deployBlock: 700,
    addresses: Object.values(V2) as Hex[],
    contractByAddress: contractIndex({ ...V2 }),
    includeV2: true,
  });
  await indexer.run();

  const row = one<{ status: string; accrued_amount: string; kind: string }>(
    db,
    'SELECT status, accrued_amount, kind FROM instruments WHERE instrument_id = ?',
    '3',
  );
  assert.equal(row?.status, 'terminated');
  assert.equal(row?.accrued_amount, '900000', 'termination must not delete accrued entitlement');
  assert.equal(row?.kind, 'compensation');
});

test('a company pause is recorded as status', async () => {
  const b1 = makeBlock(800, 'v2-h', 1_800_000_000);
  const created = logFor(
    COMPANY_CREATED,
    V2.CompanyFactory as Hex,
    b1,
    [1n, 1n, `0x${'11'.repeat(20)}`],
    encodeAbiParameters(
      [{ type: 'address' }, { type: 'address' }, { type: 'string' }],
      [V2.CompanyFactory as Hex, V2.ExecutionModule as Hex, 'Paused Co'],
    ),
    0,
  );
  const b2 = makeBlock(801, 'v2-h', 1_800_000_060, [], b1.hash);
  const paused = logFor(
    COMPANY_PAUSE_SET,
    V2.CompanyRegistry as Hex,
    b2,
    [1n],
    encodeAbiParameters([{ type: 'bool' }, { type: 'uint256' }], [true, 2n]),
    0,
  );
  const chain = new FakeChain([
    { ...b1, logs: [created] },
    { ...b2, logs: [paused] },
  ]);
  const db = openDatabase(':memory:');
  const indexer = new FinancialIndexer({
    rpc: chain,
    db,
    deployBlock: 800,
    addresses: Object.values(V2) as Hex[],
    contractByAddress: contractIndex({ ...V2 }),
    includeV2: true,
  });
  await indexer.run();

  const row = one<{ paused: number }>(db, 'SELECT paused FROM companies WHERE company_id = ?', '1');
  assert.equal(row?.paused, 1);
});

test('the evidenceOf selector is what the signature computes', () => {
  const computed = toFunctionSelector('function evidenceOf(bytes32 settlementDigest) external view returns (bytes32,uint256,uint256,bytes32,bytes32,bytes32,uint8,uint8,uint64)');
  assert.equal(EVIDENCE_OF_SELECTOR, computed);
});

// ---------------------------------------------------------------------------------------------
// v3 — constructed from contracts/src at b09933e. Not captured from a chain, because v3 has no
// deployment yet; when it deploys, record a fixture and re-point these at real logs.
// ---------------------------------------------------------------------------------------------

const V3 = {
  ParticipantRegistry: '0x00000000000000000000000000000000000000a1',
  ObligationManager: '0x00000000000000000000000000000000000000a2',
  EvidenceRegistry: '0x00000000000000000000000000000000000000a3',
  CompanyRegistry: '0x00000000000000000000000000000000000000a4',
  MandateRegistry: '0x00000000000000000000000000000000000000a5',
  AppointmentRegistry: '0x00000000000000000000000000000000000000a6',
} as const;

const PARTICIPANT_REGISTERED = parseAbi([
  'event ParticipantRegistered(uint256 indexed participantId, uint256 indexed companyId, address indexed account, bytes32 role)',
])[0]!;
const PARTICIPANT_STATUS = parseAbi([
  'event ParticipantStatusChanged(uint256 indexed participantId, uint256 indexed companyId, uint8 status)',
])[0]!;
const OBLIGATION_FUNDED = parseAbi([
  'event ObligationFunded(uint256 indexed obligationId, uint256 indexed companyId, uint256 available)',
])[0]!;
const OBLIGATION_SETTLED_V3 = parseAbi([
  'event ObligationSettled(uint256 indexed obligationId, uint256 indexed companyId, bytes32 indexed requestId, address beneficiary, address asset, uint256 totalAmount, uint256 settledAmount)',
])[0]!;
const OBLIGATION_PROPOSED = parseAbi([
  'event ObligationProposed(uint256 indexed obligationId, uint256 indexed companyId, address indexed beneficiary, address asset, uint256 totalAmount, bytes32 requestId)',
])[0]!;
const EVIDENCE_V3 = parseAbi([
  'event EvidenceRecorded(bytes32 indexed settlementDigest, uint256 indexed companyId, uint256 indexed obligationId, address actor, uint8 decision, uint8 authorityClass)',
])[0]!;
const COMPANY_STATUS_CHANGED = parseAbi([
  'event CompanyStatusChanged(uint256 indexed companyId, uint8 status)',
])[0]!;
const RECIPIENT_ALLOWED_SET = parseAbi([
  'event RecipientAllowedSet(uint256 indexed mandateId, address indexed recipient, bool allowed)',
])[0]!;

function v3Indexer(blocks: readonly { number: number; hash: Hex; timestamp: number; logs: readonly RpcLog[] }[]) {
  const db = openDatabase(':memory:');
  const indexer = new FinancialIndexer({
    rpc: new FakeChain(blocks as never),
    db,
    deployBlock: blocks[0]!.number,
    addresses: Object.values(V3) as Hex[],
    contractByAddress: contractIndex({ ...V3 }),
    includeV2: true,
    includeV3: true,
  });
  return { db, indexer };
}

test('v3 participants project, and termination is recorded and terminal', async () => {
  const b1 = makeBlock(1000, 'v3-a', 1_800_000_000);
  const b2 = makeBlock(1001, 'v3-a', 1_800_000_060, [], b1.hash);
  const account = `0x${'91'.repeat(20)}` as Hex;
  const registered = logFor(
    PARTICIPANT_REGISTERED,
    V3.ParticipantRegistry as Hex,
    b1,
    [1n, 1n, account],
    encodeAbiParameters([{ type: 'bytes32' }], [`0x${'ab'.repeat(32)}`]),
    0,
  );
  const terminated = logFor(
    PARTICIPANT_STATUS,
    V3.ParticipantRegistry as Hex,
    b2,
    [1n, 1n],
    encodeAbiParameters([{ type: 'uint8' }], [4]),
    0,
  );
  const { db, indexer } = v3Indexer([
    { ...b1, logs: [registered] },
    { ...b2, logs: [terminated] },
  ]);
  await indexer.run();

  const row = one<{ status: string; terminated_at: number | null; role: string }>(
    db,
    'SELECT status, terminated_at, role FROM participants WHERE participant_id = ?',
    '1',
  );
  assert.equal(row?.status, 'terminated');
  assert.ok(row!.terminated_at !== null, 'termination must record its time');
  assert.equal(row?.role, `0x${'ab'.repeat(32)}`);
});

test('a funded obligation keeps settledAmount and stays settleable', async () => {
  const b1 = makeBlock(1100, 'v3-b', 1_800_000_000);
  const b2 = makeBlock(1101, 'v3-b', 1_800_000_060, [], b1.hash);
  const b3 = makeBlock(1102, 'v3-b', 1_800_000_120, [], b2.hash);
  const asset = `0x${'44'.repeat(20)}` as Hex;
  const beneficiary = `0x${'22'.repeat(20)}` as Hex;
  const requestId = `0x${'77'.repeat(32)}` as Hex;

  const proposed = logFor(
    OBLIGATION_PROPOSED,
    V3.ObligationManager as Hex,
    b1,
    [1n, 1n, beneficiary],
    encodeAbiParameters(
      [{ type: 'address' }, { type: 'uint256' }, { type: 'bytes32' }],
      [asset, 500000n, requestId],
    ),
    0,
  );
  const funded = logFor(
    OBLIGATION_FUNDED,
    V3.ObligationManager as Hex,
    b2,
    [1n, 1n],
    encodeAbiParameters([{ type: 'uint256' }], [900000n]),
    0,
  );
  const settled = logFor(
    OBLIGATION_SETTLED_V3,
    V3.ObligationManager as Hex,
    b3,
    [1n, 1n, requestId],
    encodeAbiParameters(
      [{ type: 'address' }, { type: 'address' }, { type: 'uint256' }, { type: 'uint256' }],
      [beneficiary, asset, 500000n, 500000n],
    ),
    0,
  );
  const { db, indexer } = v3Indexer([
    { ...b1, logs: [proposed] },
    { ...b2, logs: [funded] },
    { ...b3, logs: [settled] },
  ]);
  await indexer.run();

  const row = one<{ status: string; total_amount: string; settled_amount: string; beneficiary: string }>(
    db,
    'SELECT status, total_amount, settled_amount, recipient AS beneficiary FROM obligations WHERE obligation_id = ?',
    '1',
  );
  assert.equal(row?.beneficiary, beneficiary, 'v3 names the payee beneficiary');
  assert.equal(row?.total_amount, '500000');
  assert.equal(row?.settled_amount, '500000');
  assert.equal(row?.status, 'settled');
});

test('the funded state is recorded as an attestation between approved and settled', async () => {
  const b1 = makeBlock(1200, 'v3-c', 1_800_000_000);
  const proposed = logFor(
    OBLIGATION_PROPOSED,
    V3.ObligationManager as Hex,
    b1,
    [2n, 1n, `0x${'33'.repeat(20)}` as Hex],
    encodeAbiParameters(
      [{ type: 'address' }, { type: 'uint256' }, { type: 'bytes32' }],
      [`0x${'44'.repeat(20)}` as Hex, 100n, `0x${'55'.repeat(32)}` as Hex],
    ),
    0,
  );
  const approved = logFor(
    parseAbi(['event ObligationApproved(uint256 indexed obligationId, uint256 indexed companyId)'])[0]!,
    V3.ObligationManager as Hex,
    b1,
    [2n, 1n],
    '0x',
    1,
  );
  const b2 = makeBlock(1201, 'v3-c', 1_800_000_060, [], b1.hash);
  const funded = logFor(
    OBLIGATION_FUNDED,
    V3.ObligationManager as Hex,
    b2,
    [2n, 1n],
    encodeAbiParameters([{ type: 'uint256' }], [500n]),
    0,
  );
  const { db, indexer } = v3Indexer([
    { ...b1, logs: [proposed, approved] },
    { ...b2, logs: [funded] },
  ]);
  await indexer.run();

  const row = one<{ status: string }>(db, 'SELECT status FROM obligations WHERE obligation_id = ?', '2');
  assert.equal(row?.status, 'funded', 'funded is observable, not collapsed into approved');
});

test('v3 evidence records the actor, and the allowlist set is stored', async () => {
  const b1 = makeBlock(1300, 'v3-d', 1_800_000_000);
  const digest = `0x${'88'.repeat(32)}` as Hex;
  const actor = `0x${'12'.repeat(20)}` as Hex;
  const recorded = logFor(
    EVIDENCE_V3,
    V3.EvidenceRegistry as Hex,
    b1,
    [digest, 1n, 7n],
    encodeAbiParameters(
      [{ type: 'address' }, { type: 'uint8' }, { type: 'uint8' }],
      [actor, 1, 2],
    ),
    0,
  );
  const allowlisted = logFor(
    RECIPIENT_ALLOWED_SET,
    V3.MandateRegistry as Hex,
    b1,
    [3n, `0x${'21'.repeat(20)}` as Hex],
    encodeAbiParameters([{ type: 'bool' }], [true]),
    1,
  );
  const statusChanged = logFor(
    COMPANY_STATUS_CHANGED,
    V3.CompanyRegistry as Hex,
    b1,
    [1n],
    encodeAbiParameters([{ type: 'uint8' }], [4]),
    5,
  );
  const created = logFor(
    parseAbi([
      'event CompanyCreated(uint256 indexed companyId, uint256 indexed tokenId, address indexed controller, address treasury, address executionModule, string name)',
    ])[0]!,
    '0x00000000000000000000000000000000000000a7' as Hex,
    b1,
    [1n, 1n, `0x${'11'.repeat(20)}` as Hex],
    encodeAbiParameters(
      [{ type: 'address' }, { type: 'address' }, { type: 'string' }],
      [`0x${'44'.repeat(20)}` as Hex, `0x${'55'.repeat(20)}` as Hex, 'V3 Co'],
    ),
    0,
  );

  const db = openDatabase(':memory:');
  const indexer = new FinancialIndexer({
    rpc: new FakeChain([
      {
        ...b1,
        // Creation first: a status change for a company that does not exist yet has nothing
        // to update, which is why these are ordered the way the chain would order them.
        logs: [created, recorded, allowlisted, statusChanged],
      } as never,
    ]),
    db,
    deployBlock: b1.number,
    addresses: [...Object.values(V3), '0x00000000000000000000000000000000000000a7'] as Hex[],
    contractByAddress: contractIndex({ ...V3, CompanyFactory: '0x00000000000000000000000000000000000000a7' }),
    includeV2: true,
    includeV3: true,
  });
  await indexer.run();

  const evidence = one<{ actor: string }>(db, 'SELECT actor FROM evidence_records WHERE settlement_digest = ?', digest);
  assert.equal(evidence?.actor, actor, 'v3 records who authorised, not who submitted');

  const allow = one<{ allowed: number }>(db, 'SELECT allowed FROM mandate_recipients WHERE mandate_id = ?', '3');
  assert.equal(allow?.allowed, 1);

  const company = one<{ status: string }>(db, 'SELECT status FROM companies WHERE company_id = ?', '1');
  assert.equal(company?.status, 'closed');
});
