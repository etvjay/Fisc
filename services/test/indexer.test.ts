import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase, all, one } from '../src/db/database.ts';
import { FinancialIndexer } from '../src/indexer/indexer.ts';
import { FakeChain, hashOf, makeLog } from '../src/chain/fake.ts';
import type { RpcLog } from '../src/chain/rpc.ts';
import {
  contractIndex,
  contiguousChain,
  loadFixture,
  V1_DEPLOY_BLOCK,
  V1_FIXTURE_CONTRACTS,
} from '../src/chain/fixture.ts';
import { deployAddressList } from './helpers.ts';
import { encodeAbiParameters, toEventSelector } from 'viem';
import { V1_EVENT_DEFINITIONS } from '../src/abi/events.ts';

/**
 * The indexer is tested against the recorded v1 chain, so these assertions are about
 * behaviour on real data: 33 logs, two companies, one settlement, one revoked mandate.
 */

const recorded = loadFixture({
  logs: new URL('../fixtures/v1-logs.json', import.meta.url).pathname,
  blocks: new URL('../fixtures/v1-blocks.json', import.meta.url).pathname,
});
const fixture = { blocks: contiguousChain(recorded.blocks, V1_DEPLOY_BLOCK), logs: recorded.logs };

function freshIndexer(chain: FakeChain, opts: { includeV2?: boolean; finalityDepth?: number } = {}) {
  const db = openDatabase(':memory:');
  const indexer = new FinancialIndexer({
    rpc: chain,
    db,
    deployBlock: V1_DEPLOY_BLOCK,
    addresses: deployAddressList(V1_FIXTURE_CONTRACTS),
    contractByAddress: contractIndex(V1_FIXTURE_CONTRACTS),
    includeV2: opts.includeV2 ?? false,
    finalityDepth: opts.finalityDepth ?? 64,
  });
  return { db, indexer };
}

test('backfill folds the live v1 events into the projections', async () => {
  const chain = new FakeChain(fixture.blocks);
  const { db, indexer } = freshIndexer(chain);

  const progress = await indexer.run();

  assert.equal(progress.eventsApplied, 33, 'expected the 33 captured v1 logs to decode');
  assert.equal(progress.unrecognized, 0);

  const companies = all<{ company_id: string; name: string; controller: string }>(
    db,
    'SELECT company_id, name, controller FROM companies ORDER BY CAST(company_id AS INTEGER)',
  );
  assert.deepEqual(
    companies.map((c) => c.company_id),
    ['1', '2'],
  );
  assert.equal(companies[0]!.name, 'Northstar Labs');
  assert.equal(companies[1]!.name, 'Northstar Ops');

  const settlement = one<{ amount: string; recipient: string; mandate_id: string; authority_class: string }>(
    db,
    'SELECT amount, recipient, mandate_id, authority_class FROM settlements',
  );
  assert.ok(settlement, 'the settlement must project');
  assert.equal(settlement!.amount, '1000000');
  assert.equal(settlement!.mandate_id, '1');

  // Obligation 1 is the one the live settlement settled; obligation 3 is company 2's and
  // is deliberately left approved and unpaid on the live chain.
  const settledObligation = one<{ status: string; amount: string }>(
    db,
    'SELECT status, amount FROM obligations WHERE obligation_id = ?',
    '1',
  );
  assert.equal(settledObligation?.status, 'settled');
  assert.equal(settledObligation?.amount, '1000000');

  const unpaidObligation = one<{ status: string }>(
    db,
    'SELECT status FROM obligations WHERE obligation_id = ?',
    '3',
  );
  assert.equal(unpaidObligation?.status, 'approved', 'obligation 3 must stay unpaid');

  const mandate = one<{ status: string }>(db, 'SELECT status FROM mandates WHERE mandate_id = ?', '1');
  assert.equal(mandate?.status, 'revoked', 'mandate 1 was revoked on the live chain');
});

test('no log request ever exceeds the 1,000-block platform cap', async () => {
  const chain = new FakeChain(fixture.blocks);
  const { indexer } = freshIndexer(chain);
  await indexer.run();

  assert.ok(chain.calls.length > 0, 'the indexer must have asked for logs');
  assert.ok(
    chain.widestRangeRequested <= 1000,
    `widest range requested was ${chain.widestRangeRequested}, cap is 1000`,
  );
  for (const call of chain.calls) {
    assert.ok((call.to ?? 0) - (call.from ?? 0) + 1 <= 1000, `range ${call.from}..${call.to} exceeds the cap`);
  }
});

test('the cursor records a block hash that matches the chain', async () => {
  const chain = new FakeChain(fixture.blocks);
  const { indexer } = freshIndexer(chain);
  await indexer.run();

  const cursor = indexer.cursor;
  assert.ok(cursor);
  assert.equal(cursor!.blockNumber, chain.head);
  const header = await chain.getBlockHeader(cursor!.blockNumber);
  assert.equal(cursor!.blockHash, header!.hash);
});

test('a second run over the same chain is a no-op instead of a double-count', async () => {
  const chain = new FakeChain(fixture.blocks);
  const { db, indexer } = freshIndexer(chain);
  await indexer.run();
  const before = all<{ c: number }>(db, 'SELECT COUNT(*) AS c FROM settlements')[0]!.c;

  await indexer.run();
  const after = all<{ c: number }>(db, 'SELECT COUNT(*) AS c FROM settlements')[0]!.c;
  assert.equal(after, before);
});

test('a reorg hash mismatch triggers a re-read of the stale window', async () => {
  const chain = new FakeChain(fixture.blocks);
  const { db, indexer } = freshIndexer(chain);
  await indexer.run();

  const settlement = one<{ block_number: number }>(db, 'SELECT block_number FROM settlements');
  assert.ok(settlement, 'the settlement must exist before the reorg');
  const settledAt = settlement!.block_number;

  // Replace the canonical chain from the settlement block upward. The settlement now only
  // exists in an orphaned block, and every block above gets a new hash.
  const forkAt = settledAt - 1;
  const parent = fixture.blocks.find((b) => b.number === forkAt)!;
  const replacement: { number: number; hash: `0x${string}`; timestamp: number; logs: never[] }[] = [];
  for (let n = settledAt; n <= chain.head + 1; n++) {
    replacement.push({
      number: n,
      hash: `0x${'ab'.repeat(30)}${n.toString(16).padStart(4, '0')}`.padEnd(66, '0') as `0x${string}`,
      timestamp: parent.timestamp + (n - forkAt),
      logs: [],
    });
  }
  chain.reorg(settledAt, replacement, parent.hash);

  const resumed = await indexer.run();

  assert.equal(resumed.reorgRewinds, 1, 'the run must report a rewind after a hash mismatch');
  assert.ok(
    resumed.fromBlock <= settledAt,
    `re-read must start at or below the fork (${settledAt}), got ${resumed.fromBlock}`,
  );

  // The settlement lived only in the orphaned block; it must not survive the rewind.
  const after = all<{ c: number }>(db, 'SELECT COUNT(*) AS c FROM settlements')[0]!.c;
  assert.equal(after, 0, 'a settlement in an orphaned block must not be reported as final');

  const cursor = indexer.cursor!;
  const header = await chain.getBlockHeader(cursor.blockNumber);
  assert.equal(cursor.blockHash, header!.hash);
});

test('a reorg that keeps the settlement re-reads it under the new block hash', async () => {
  const chain = new FakeChain(fixture.blocks);
  const { db, indexer } = freshIndexer(chain);
  await indexer.run();

  const settlement = one<{ block_number: number }>(db, 'SELECT block_number FROM settlements');
  const settledAt = settlement!.block_number;
  const original = fixture.blocks.find((b) => b.number === settledAt)!;
  const parent = fixture.blocks.find((b) => b.number === settledAt - 1)!;
  const newHash = hashOf('same-events-new-hash');

  // Replace every block from the settlement upward: same logs, new hashes.
  const tail: { number: number; hash: `0x${string}`; timestamp: number; logs: readonly RpcLog[] }[] = [];
  for (let n = settledAt; n <= chain.head; n++) {
    const block = fixture.blocks.find((b) => b.number === n)!;
    tail.push({
      number: n,
      hash: n === settledAt ? newHash : hashOf(`rehash-${n}`),
      timestamp: block.timestamp,
      logs: block.logs,
    });
  }
  chain.reorg(settledAt, tail, parent.hash);

  await indexer.run();

  const after = one<{ block_hash: string }>(db, 'SELECT block_hash FROM settlements');
  assert.ok(after, 'the settlement still exists in the replacement chain');
  assert.equal(after!.block_hash, newHash, 'the stored hash must follow the canonical chain');
  assert.equal(original.hash === newHash, false, 'the reorg must actually change the hash');
});

test('a quiet chain still records a cursor hash so the next resume can be verified', async () => {
  const blocks = [
    { ...fixture.blocks[0]!, logs: [] },
    { ...fixture.blocks[1]!, logs: [] },
  ] as typeof fixture.blocks;
  const chain = new FakeChain(blocks);
  const { indexer } = freshIndexer(chain);
  const progress = await indexer.run();

  assert.equal(progress.eventsApplied, 0);
  const cursor = indexer.cursor!;
  assert.equal(cursor.blockNumber, chain.head, 'a block with no events still advances the cursor');
  const header = await chain.getBlockHeader(cursor.blockNumber);
  assert.equal(cursor.blockHash, header!.hash);
});

test('a settlement from a company whose module is not in the manifest is still indexed', async () => {
  // The regression this guards: v1 deploys a treasury and an execution module per company,
  // and the deployment manifest only names company 1's. A company created later announces its
  // own module in `CompanyCreated`; if the indexer only ever reads manifest addresses, that
  // company's settlements are silently dropped — which reads as "no payments", not as a bug.
  //
  // Here company 3 is created in an early block by a second factory with an execution module
  // that appears nowhere in the config, and settles from it in a later block of the same chunk.
  const createdBlock = fixture.blocks[0]!;
  const laterBlock = fixture.blocks.find((b) => b.number > createdBlock.number + 2)!;
  const ownFactory = '0x00000000000000000000000000000000000000bb';
  const ownModule = '0x00000000000000000000000000000000000000aa';
  const ownTreasury = '0x00000000000000000000000000000000000000cc';

  const created = makeLog({
    address: ownFactory,
    topics: [
      toEventSelector(V1_EVENT_DEFINITIONS.find((d) => d.name === 'CompanyCreated')!.abi),
      ('0x' + '3'.padStart(64, '0')) as `0x${string}`,
      ('0x' + '3'.padStart(64, '0')) as `0x${string}`,
      ('0x0000000000000000000000005555555555555555555555555555555555555555') as `0x${string}`,
    ],
    data: encodeAbiParameters(
      [{ type: 'address' }, { type: 'address' }, { type: 'string' }],
      [ownTreasury, ownModule, 'Third Co'],
    ),
    blockNumber: createdBlock.number,
    blockHash: createdBlock.hash,
    transactionHash: hashOf('tx-create-3'),
    logIndex: 940,
  });

  const settlement = makeLog({
    address: ownModule,
    topics: [
      toEventSelector(V1_EVENT_DEFINITIONS.find((d) => d.name === 'PaymentSettled')!.abi),
      ('0x' + '3'.padStart(64, '0')) as `0x${string}`,
      ('0x' + '9'.padStart(64, '0')) as `0x${string}`,
      hashOf('request-3'),
    ],
    data: encodeAbiParameters(
      [
        { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'address' },
        { type: 'address' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' },
        { type: 'bytes32' },
      ],
      [7n, 1n, 1n, '0x825B1cb213D9e42710Ad56323af68284aBe6fedd', V1_FIXTURE_CONTRACTS.CompanyTreasury, 500_000n, 5n, 9n, hashOf('digest-3')],
    ),
    blockNumber: laterBlock.number,
    blockHash: laterBlock.hash,
    transactionHash: hashOf('tx-settle-3'),
    logIndex: 950,
  });

  const blocks = fixture.blocks.map((b) => {
    if (b.number === createdBlock.number) return { ...b, logs: [...b.logs, created] };
    if (b.number === laterBlock.number) return { ...b, logs: [...b.logs, settlement] };
    return b;
  });
  const chain = new FakeChain(blocks);
  // The secondary factory is named in the config; its company's treasury and module are not.
  const db = openDatabase(':memory:');
  const indexer = new FinancialIndexer({
    rpc: chain,
    db,
    deployBlock: V1_DEPLOY_BLOCK,
    addresses: [...deployAddressList(V1_FIXTURE_CONTRACTS), ownFactory as `0x${string}`],
    contractByAddress: new Map([...contractIndex(V1_FIXTURE_CONTRACTS), [ownFactory, 'CompanyFactory']]),
  });
  const progress = await indexer.run();

  assert.ok(progress.eventsApplied > 33, 'the company-3 events must be read after discovery');

  const row = one<{ settlement_digest: string; amount: string }>(
    db,
    'SELECT settlement_digest, amount FROM settlements WHERE company_id = ?',
    '3',
  );
  assert.ok(row, 'a settlement from a per-company module must be indexed, not dropped');
  assert.equal(row!.amount, '500000');
});

test('an unknown event is stored raw and counted, never dropped', async () => {
  const settlementSelector = toEventSelector(
    V1_EVENT_DEFINITIONS.find((d) => d.name === 'PaymentSettled')!.abi,
  );
  // A private-looking event nobody registered, emitted by the registry.
  const fakeTopic = hashOf('some-v2-event-that-is-not-in-the-table');
  const block = fixture.blocks[0]!;
  const log = makeLog({
    address: V1_FIXTURE_CONTRACTS.CompanyRegistry,
    topics: [fakeTopic],
    blockNumber: block.number,
    blockHash: block.hash,
    transactionHash: block.logs[0]!.transactionHash,
    logIndex: 900,
  });
  const chain = new FakeChain([{ ...block, logs: [...block.logs, log] }]);
  const { db, indexer } = freshIndexer(chain);

  const progress = await indexer.run();
  assert.equal(progress.unrecognized, 1);

  const raw = one<{ event_name: string | null; topic0: string }>(
    db,
    'SELECT event_name, topic0 FROM chain_events WHERE topic0 = ?',
    fakeTopic,
  );
  assert.ok(raw, 'the unrecognised log must be kept');
  assert.equal(raw!.event_name, null);
  assert.notEqual(settlementSelector, fakeTopic);
});
