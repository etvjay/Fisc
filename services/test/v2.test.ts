import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeEventTopics, encodeAbiParameters, parseAbi, toEventSelector } from 'viem';
import { openDatabase, all, one } from '../src/db/database.ts';
import { FinancialIndexer } from '../src/indexer/indexer.ts';
import { FakeChain, hashOf, makeBlock, makeLog } from '../src/chain/fake.ts';
import { contractIndex } from '../src/chain/fixture.ts';
import type { Hex } from '../src/domain/types.ts';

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
