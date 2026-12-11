import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeAbiParameters, toEventSelector } from 'viem';
import { openDatabase, all, one } from '../src/db/database.ts';
import { FinancialIndexer } from '../src/indexer/indexer.ts';
import { FakeChain, hashOf, makeLog } from '../src/chain/fake.ts';
import type { RpcLog } from '../src/chain/rpc.ts';
import { contiguousChain } from '../src/chain/fixture.ts';
import { addressIndex, deploymentAddresses, loadDeployment } from '../src/config.ts';
import { V4_EVENT_DEFINITIONS } from '../src/abi/events.ts';
import { ReadModel } from '../src/api/readmodel.ts';
import type { Address, Hex } from '../src/domain/types.ts';

/**
 * The acquisition lifecycle, folded from `AcquisitionManager`'s own events.
 *
 * **The fixture is constructed, not captured.** There is no live acquisition on Aevum yet, so
 * there is no log to record. What ties it to the contract rather than to itself is `TOPICS`
 * below: each topic0 was computed with `cast keccak` from the compiled
 * `contracts/out/AcquisitionManager.sol` ABI, then pinned here. The first test asserts the
 * registered definitions reproduce those values, so a signature typo in `events.ts` fails
 * instead of quietly agreeing with a fixture built from the same typo.
 */

const deployment = loadDeployment(
  new URL('../../deployments/aevum-testnet-v4.json', import.meta.url).pathname,
);
const MANAGER = deployment.contracts.AcquisitionManager!;

/** Computed from the compiled ABI, not from this package's strings. See the file comment. */
const TOPICS: Readonly<Record<string, Hex>> = {
  AcquisitionProposed: '0x9bfcc65d242a48b669faa59cbcf6013b0427b803186832ebbbc5fe0feda9dfdf',
  AcquisitionApproved: '0xefc04c02f6c7769d94d275cd20e6dca3c5a26f6b1c7f1815c8fea3bee3b9eada',
  AcquisitionRejected: '0x9484104a0333d097c96ba863060f9d19616d9b64a158d0750ef28b4b7ef25f2d',
  AcquisitionCancelled: '0x8da6b76c4eaa573272537fead0e580a35360def442ec49584af5400e78b2fdda',
  AcquisitionExpired: '0xe45457484fdf5b630231621d9c485a6ce2c947777bc7601b5d7bddd47300bd22',
  ConsiderationRecorded: '0x3f2693655e7654a3f7bf486f725cba3045a9524ab2e1e063a7ee85b7d6e20f5c',
  ObligationReconciled: '0xac8f081e71723c3056e744fafe0c2014c383e24508ef55dd5902afcdf18f02e4',
  AuthoritiesFrozen: '0xa66c7223b2c1c708b81ed5aff46ab9921847d69158d3c9245c2cbb5fb35711b7',
  AcquisitionCompleted: '0x0a5b43ef842d115c518ca05a1ebeabd9e9f9f68309fc41929c18fe5886f865ea',
  DueDiligenceGranted: '0x5831abab2778948463153e9ac3f2b37eb173540231ee3112f91e4f214dcf4a44',
  DueDiligenceRevoked: '0x551e20db45e45021d8d62c71820ea6744d8b493fbbcabd1d680c3084a07f165d',
};

const PROPOSER = '0xA7e2a4303BcA63eb1eD4098Ee2B1F0953b252051' as Address;
const ACQUIRER = '0x1111111111111111111111111111111111111111' as Address;
const GRANTEE = '0x2222222222222222222222222222222222222222' as Address;
const ASSET = deployment.assets[0]!.address;
const TERMS: Hex = `0x${'ab'.repeat(32)}`;
const SCOPE: Hex = `0x${'cd'.repeat(32)}`;
const RECON: Hex = `0x${'ef'.repeat(32)}`;
const ROTATION: Hex = `0x${'12'.repeat(32)}`;

const word = (type: string, value: unknown): Hex =>
  encodeAbiParameters([{ type }], [value]) as Hex;

const data = (types: string[], values: unknown[]): Hex =>
  encodeAbiParameters(types.map((type) => ({ type })), values) as Hex;

interface LogSpec {
  readonly name: string;
  readonly topics: readonly Hex[];
  readonly data: Hex;
}

function log(name: string, indexed: readonly Hex[], body: Hex): LogSpec {
  return { name, topics: [TOPICS[name]!, ...indexed], data: body };
}

/** A full lifecycle for proposal 1: proposed, approved, consideration, diligence, freeze, completed. */
const LIFECYCLE: readonly LogSpec[] = [
  log('AcquisitionProposed',
    [word('uint256', 1n), word('uint256', 1n), word('address', PROPOSER)],
    data(['address', 'address', 'uint256', 'bytes32', 'uint64'],
      [ACQUIRER, ASSET, 200000n, TERMS, 1790000000n])),
  log('AcquisitionApproved',
    [word('uint256', 1n), word('uint256', 1n), word('address', PROPOSER)],
    data(['uint256'], [7n])),
  log('ConsiderationRecorded',
    [word('uint256', 1n), word('uint256', 1n)],
    data(['address', 'uint256', 'bool', 'bytes32'], [ASSET, 200000n, true, TERMS])),
  log('DueDiligenceGranted',
    [word('uint256', 1n), word('uint256', 1n), word('address', GRANTEE)],
    data(['bytes32', 'uint64'], [SCOPE, 1789000000n])),
  log('AuthoritiesFrozen',
    [word('uint256', 1n), word('uint256', 1n)],
    data(['uint256', 'bytes32'], [3n, ROTATION])),
  log('AcquisitionCompleted',
    [word('uint256', 1n), word('uint256', 1n), word('address', PROPOSER)],
    data(['address', 'uint256', 'uint256', 'bytes32'], [ACQUIRER, 7n, 8n, RECON])),
];

function chainFor(specs: readonly LogSpec[]): { chain: FakeChain; block: number } {
  const block = deployment.deployBlock + 2;
  const hash = hashOf(`acquisition-${block}`);
  const logs: RpcLog[] = specs.map((spec, index) =>
    makeLog({
      address: MANAGER as Address,
      topics: spec.topics,
      data: spec.data,
      blockNumber: block,
      blockHash: hash,
      transactionHash: hashOf(`acquisition-tx-${index}`),
      logIndex: index,
    }),
  );
  const head = {
    number: block,
    hash,
    parentHash: hashOf(`acquisition-${block - 1}`),
    timestamp: 1_796_913_000,
    logs,
  };
  return { chain: new FakeChain(contiguousChain([head], deployment.deployBlock)), block };
}

function freshIndexer(chain: FakeChain) {
  const db = openDatabase(':memory:');
  const indexer = new FinancialIndexer({
    rpc: chain,
    db,
    deployBlock: deployment.deployBlock,
    addresses: deploymentAddresses(deployment),
    contractByAddress: addressIndex(deployment.contracts) as Map<string, string>,
    includeV2: true,
    includeV3: true,
    includeV4: true,
  });
  return { db, indexer };
}

test('the registered acquisition signatures reproduce the topic0s computed from the contract ABI', () => {
  for (const [name, topic] of Object.entries(TOPICS)) {
    const definition = V4_EVENT_DEFINITIONS.find((candidate) => candidate.name === name);
    assert.ok(definition, `${name} is not registered in the v4 table`);
    assert.equal(toEventSelector(definition.abi).toLowerCase(), topic, `${name} topic0 drifted`);
    assert.equal(definition.contract, 'AcquisitionManager', `${name} must attribute to the manager`);
  }
  // The v4 table also carries the schedule and governance-version events its source declares;
  // this assertion is about the manager's set, which is the one this file builds fixtures for.
  assert.equal(
    V4_EVENT_DEFINITIONS.filter((definition) => definition.contract === 'AcquisitionManager').length,
    Object.keys(TOPICS).length,
  );
});

test('a range carrying a full acquisition decodes with zero unrecognised events and projects it', async () => {
  const { chain, block } = chainFor(LIFECYCLE);
  const { db, indexer } = freshIndexer(chain);

  const progress = await indexer.run();

  assert.equal(progress.eventsApplied, LIFECYCLE.length);
  assert.equal(progress.unrecognized, 0, 'an acquisition event must never be an unrecognised log');

  const row = one<{
    phase: string;
    terminal: number;
    acquirer: string;
    previous_controller: string;
    approval_epoch: string;
    transfer_epoch: string;
    agent_count: string;
    consideration_amount: string;
    consideration_escrowed: number;
  }>(db, 'SELECT * FROM acquisitions WHERE proposal_id = ?', '1');
  assert.ok(row, 'the proposal must project');
  assert.equal(row!.phase, 'completed');
  assert.equal(row!.terminal, 1);
  assert.equal(row!.acquirer?.toLowerCase(), ACQUIRER.toLowerCase());
  assert.equal(row!.previous_controller?.toLowerCase(), PROPOSER.toLowerCase());
  assert.equal(row!.approval_epoch, '7');
  assert.equal(row!.transfer_epoch, '8');
  assert.equal(row!.agent_count, '3');
  assert.equal(row!.consideration_amount, '200000');
  assert.equal(row!.consideration_escrowed, 1);

  const grants = all<{ grantee: string; status: string }>(db, 'SELECT grantee, status FROM acquisition_grants');
  assert.deepEqual(grants.map((g) => g.grantee.toLowerCase()), [GRANTEE.toLowerCase()]);
  assert.equal(grants[0]!.status, 'granted');

  const model = new ReadModel({ db, deployment });
  const [view] = model.acquisitions('1');
  assert.ok(view);
  assert.equal(view!.phase, 'completed');
  assert.equal(view!.terminal, true);
  assert.equal(view!.updatedBlock, block);
  assert.equal(view!.diligenceGrants.length, 1);
  assert.equal(view!.diligenceGrants[0]!.status, 'granted');
  assert.equal(model.liveAcquisition('1'), null, 'a completed deal is not live');
});

test('a proposed-then-approved deal is the live one, and a replay does not duplicate it', async () => {
  const open: readonly LogSpec[] = LIFECYCLE.slice(0, 2);
  const { chain } = chainFor(open);
  const { db, indexer } = freshIndexer(chain);

  await indexer.run();
  // Re-reading the same block is what a crash-and-resume does; it must not change the row.
  await indexer.run({ fromBlock: deployment.deployBlock });

  const rows = all<{ phase: string }>(db, 'SELECT phase FROM acquisitions');
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.phase, 'approved');

  const model = new ReadModel({ db, deployment });
  const live = model.liveAcquisition('1');
  assert.ok(live, 'an approved deal is still live');
  assert.equal(live!.phase, 'approved');
  assert.equal(live!.approver?.toLowerCase(), PROPOSER.toLowerCase());
  assert.equal(live!.acquirer?.toLowerCase(), ACQUIRER.toLowerCase());
});

test('a terminal event on a proposal first seen mid-lifecycle still records the phase it saw', async () => {
  const late = [LIFECYCLE[5]!]; // AcquisitionCompleted only: the window starts after the proposal
  const { chain } = chainFor(late);
  const { db, indexer } = freshIndexer(chain);

  await indexer.run();

  const row = one<{ phase: string; terminal: number; proposer: string | null }>(
    db,
    'SELECT phase, terminal, proposer FROM acquisitions WHERE proposal_id = ?',
    '1',
  );
  assert.equal(row?.phase, 'completed');
  assert.equal(row?.terminal, 1);
  assert.equal(row?.proposer, null, 'an unknown field stays unknown rather than being invented');
});
