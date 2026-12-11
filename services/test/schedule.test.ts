import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeAbiParameters, toEventSelector } from 'viem';
import { openDatabase, all, one } from '../src/db/database.ts';
import { FinancialIndexer } from '../src/indexer/indexer.ts';
import { FakeChain, hashOf, makeLog } from '../src/chain/fake.ts';
import type { RpcLog } from '../src/chain/rpc.ts';
import { contiguousChain, loadFixture } from '../src/chain/fixture.ts';
import { addressIndex, deploymentAddresses, loadDeployment } from '../src/config.ts';
import { V1_EVENT_DEFINITIONS, V4_EVENT_DEFINITIONS } from '../src/abi/events.ts';
import { ReadModel } from '../src/api/readmodel.ts';
import { scopeSchedules } from '../src/api/scope.ts';
import type { Address, Hex } from '../src/domain/types.ts';

/**
 * Schedules and the governance rule-set version, folded from the v4 sources' own events.
 *
 * Two layers of evidence, and they fail differently on purpose:
 *
 * - The constructed lifecycle below proves the projection: run indices, the obligation a run
 *   materialises, the terminal status, the creator derivation. Its topic0s are pinned in
 *   `TOPICS`, each computed from the compiled `contracts/out` ABI, so a signature typo in
 *   `events.ts` fails here instead of agreeing with a fixture built from the same typo.
 * - The recorded run proves the decoding: `fixtures/v4-*.json` is the live v4 scenario captured
 *   from chain 44005, and indexing it must end with **zero unrecognised** logs. That is the
 *   assertion the merged main was missing when it reported 6.
 */

const deployment = loadDeployment(
  new URL('../../deployments/aevum-testnet-v4.json', import.meta.url).pathname,
);
const MANAGER = deployment.contracts.ObligationManager!;
const REGISTRY = deployment.contracts.CompanyRegistry!;

/** Computed from the compiled ABI, not from this package's strings. See the file comment. */
const TOPICS: Readonly<Record<string, Hex>> = {
  ScheduleCreated: '0xad8b74f46e27f0899b5745ca1440de04facfcca4e3edced2310331a3c0996e48',
  ScheduleRan: '0x8fb4e0cf48c1ecd3d4ba399515ff0fdb6a4a150bb1918c9b4f16de1cd35c84b8',
  ScheduleCancelled: '0x5fa4c7e98fc4e81ab14169b5b5ff7c23d91d5e367b723b28520daf20915aab54',
  ScheduleCompleted: '0xbc94e3eec3f6184b4135aadb605dd0c39fd9886f08a57d30cf70aa0a28a3b1fd',
  GovernanceVersionBumped: '0x0b211798503a02abf0134c74120d9e7b17c98efc72aad755bd6244fdb2035d9e',
};

const CONTRACT_OF: Readonly<Record<string, string>> = {
  ScheduleCreated: 'ObligationManager',
  ScheduleRan: 'ObligationManager',
  ScheduleCancelled: 'ObligationManager',
  ScheduleCompleted: 'ObligationManager',
  GovernanceVersionBumped: 'CompanyRegistry',
};

const CONTROLLER = '0xA7e2a4303BcA63eb1eD4098Ee2B1F0953b252051' as Address;
const CONTROL_MUTATOR = '0x2AeBf540dC88cb348840910fc3CEeE34CE08F3dD' as Address;
const BENEFICIARY = '0x8f9c6d9a5761fB8B637283b69f64B02C66604F15' as Address;
const ASSET = deployment.assets[0]!.address;
const CATEGORY: Hex = `0x${'21'.repeat(32)}`;

const word = (type: string, value: unknown): Hex =>
  encodeAbiParameters([{ type }], [value]) as Hex;

const data = (types: string[], values: unknown[]): Hex =>
  encodeAbiParameters(types.map((type) => ({ type })), values) as Hex;

const REGISTERED = toEventSelector(
  V1_EVENT_DEFINITIONS.find((definition) => definition.name === 'CompanyRegistered')!.abi,
).toLowerCase();

interface LogSpec {
  readonly address: Address;
  readonly topics: readonly Hex[];
  readonly data: Hex;
}

function at(address: Address, name: string, indexed: readonly Hex[], body: Hex): LogSpec {
  return { address, topics: [TOPICS[name]!, ...indexed], data: body };
}

function companyRegistered(companyId: bigint, treasury: Address): LogSpec {
  return {
    address: REGISTRY as Address,
    topics: [
      REGISTERED as Hex,
      word('uint256', companyId),
      word('uint256', companyId),
      word('address', CONTROLLER),
    ],
    data: data(['address', 'address'], [treasury, '0x00000000000000000000000000000000000000e1']),
  };
}

function scheduleCreated(companyId: bigint, scheduleId: bigint): LogSpec {
  return at(
    MANAGER as Address,
    'ScheduleCreated',
    [word('uint256', scheduleId), word('uint256', companyId), word('address', BENEFICIARY)],
    data(
      ['address', 'uint256', 'bytes32', 'uint64', 'uint64', 'uint64', 'uint32'],
      [ASSET, 10000n, CATEGORY, 86400n, 1796946146n, 1799538146n, 2n],
    ),
  );
}

function scheduleRan(companyId: bigint, scheduleId: bigint, obligationId: bigint, runIndex: number): LogSpec {
  return at(
    MANAGER as Address,
    'ScheduleRan',
    [word('uint256', scheduleId), word('uint256', companyId), word('uint256', obligationId)],
    data(['uint32'], [runIndex]),
  );
}

function governanceVersion(companyId: bigint, version: bigint): LogSpec {
  return at(
    REGISTRY as Address,
    'GovernanceVersionBumped',
    [word('uint256', companyId), word('address', CONTROL_MUTATOR)],
    data(['uint64'], [version]),
  );
}

function chainFor(specs: readonly LogSpec[]): { chain: FakeChain; block: number } {
  const block = deployment.deployBlock + 2;
  const hash = hashOf(`schedule-${block}`);
  const logs: RpcLog[] = specs.map((spec, index) =>
    makeLog({
      address: spec.address,
      topics: spec.topics,
      data: spec.data,
      blockNumber: block,
      blockHash: hash,
      transactionHash: hashOf(`schedule-tx-${index}`),
      logIndex: index,
    }),
  );
  const head = {
    number: block,
    hash,
    parentHash: hashOf(`schedule-${block - 1}`),
    timestamp: 1_796_946_185,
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

test('the registered schedule and governance signatures reproduce the topic0s from the contract ABI', () => {
  for (const [name, topic] of Object.entries(TOPICS)) {
    const definition = V4_EVENT_DEFINITIONS.find((candidate) => candidate.name === name);
    assert.ok(definition, `${name} is not registered in the v4 table`);
    assert.equal(toEventSelector(definition.abi).toLowerCase(), topic, `${name} topic0 drifted`);
    assert.equal(definition.contract, CONTRACT_OF[name], `${name} is attributed to the wrong contract`);
  }
});

test('a schedule projects with its runs, and the run names the obligation it materialised', async () => {
  const TREASURY = '0x00000000000000000000000000000000000000A1' as Address;
  const lifecycle = [
    companyRegistered(1n, TREASURY),
    scheduleCreated(1n, 1n),
    scheduleRan(1n, 1n, 2n, 1),
    scheduleRan(1n, 1n, 3n, 2),
    at(MANAGER as Address, 'ScheduleCompleted', [word('uint256', 1n), word('uint256', 1n)], data(['uint32'], [2])),
  ];
  const { chain, block } = chainFor(lifecycle);
  const { db, indexer } = freshIndexer(chain);

  const progress = await indexer.run();

  assert.equal(progress.eventsApplied, lifecycle.length);
  assert.equal(progress.unrecognized, 0, 'a schedule event must never be an unrecognised log');

  const model = new ReadModel({ db, deployment });
  const [schedule] = model.schedules('1');
  assert.ok(schedule, 'the schedule must project');
  assert.equal(schedule!.beneficiary.toLowerCase(), BENEFICIARY.toLowerCase());
  assert.equal(schedule!.asset, ASSET);
  assert.equal(schedule!.amount, '10000', 'amount stays in base units');
  assert.equal(schedule!.category, CATEGORY);
  assert.equal(schedule!.intervalSeconds, 86400);
  assert.equal(schedule!.startAt, '2026-12-10T23:42:26Z');
  assert.equal(schedule!.endAt, '2027-01-09T23:42:26Z');
  assert.equal(schedule!.maxRuns, 2);
  assert.equal(schedule!.runCount, 2);
  assert.equal(schedule!.status, 'completed');
  assert.equal(
    schedule!.createdBy?.toLowerCase(),
    CONTROLLER.toLowerCase(),
    'createSchedule is controller-only, so the controller at this block is the creator the log omits',
  );
  assert.equal(schedule!.createdBlock, block);
  assert.deepEqual(
    schedule!.runs.map((run) => [run.runIndex, run.obligationId]),
    [
      [1, '2'],
      [2, '3'],
    ],
  );
  assert.ok(schedule!.runs[0]!.ranAt, 'a run carries the timestamp of the block that materialised it');
});

test('a cancelled schedule keeps its instruction and stops being active', async () => {
  const lifecycle = [
    companyRegistered(1n, '0x00000000000000000000000000000000000000A1' as Address),
    scheduleCreated(1n, 1n),
    scheduleRan(1n, 1n, 2n, 1),
    at(MANAGER as Address, 'ScheduleCancelled', [word('uint256', 1n), word('uint256', 1n)], data(['uint32'], [1])),
  ];
  const { chain } = chainFor(lifecycle);
  const { db, indexer } = freshIndexer(chain);

  await indexer.run();
  const [schedule] = new ReadModel({ db, deployment }).schedules('1');
  assert.equal(schedule?.status, 'cancelled');
  assert.equal(schedule?.runCount, 1);
  assert.equal(schedule?.maxRuns, 2, 'cancelling does not rewrite the instruction the chain recorded');
});

test('a run folded without its creation records what it has and invents no schedule', async () => {
  // A window that starts mid-lifecycle: the run is real, the instruction is outside the range.
  const { chain } = chainFor([scheduleRan(1n, 1n, 2n, 1)]);
  const { db, indexer } = freshIndexer(chain);

  await indexer.run();

  const runs = all<{ schedule_id: string; obligation_id: string }>(db, 'SELECT * FROM schedule_runs');
  assert.deepEqual(runs.map((run) => [run.schedule_id, run.obligation_id]), [['1', '2']]);
  assert.equal(
    all(db, 'SELECT * FROM schedules').length,
    0,
    'a schedule whose creation is outside the window must not be fabricated',
  );
});

test('re-indexing the same range does not duplicate schedules or runs', async () => {
  const lifecycle = [companyRegistered(1n, '0x00000000000000000000000000000000000000A1' as Address), scheduleCreated(1n, 1n), scheduleRan(1n, 1n, 2n, 1)];
  const { chain } = chainFor(lifecycle);
  const { db, indexer } = freshIndexer(chain);

  await indexer.run();
  await indexer.run({ fromBlock: deployment.deployBlock });

  assert.equal(all(db, 'SELECT * FROM schedules').length, 1);
  assert.equal(all(db, 'SELECT * FROM schedule_runs').length, 1);
});

test('a governance-version bump records the version and the mutator that caused it', async () => {
  const specs = [
    companyRegistered(1n, '0x00000000000000000000000000000000000000A1' as Address),
    governanceVersion(1n, 2n),
    governanceVersion(1n, 3n),
  ];
  const { chain, block } = chainFor(specs);
  const { db, indexer } = freshIndexer(chain);

  const progress = await indexer.run();

  assert.equal(progress.unrecognized, 0);

  const model = new ReadModel({ db, deployment });
  const versions = model.governanceVersions('1');
  assert.deepEqual(versions.map((version) => version.version), ['2', '3']);
  assert.equal(versions[1]!.by?.toLowerCase(), CONTROL_MUTATOR.toLowerCase());
  assert.equal(versions[1]!.blockNumber, block);
  assert.ok(versions[1]!.at, 'a version is placed in time from the block that emitted it');

  const company = await model.company('1');
  assert.equal(company?.governanceVersion, '3', 'the company view names the rule set in force');
});

test('the recorded v4 run indexes with zero unrecognised events', async () => {
  const recorded = loadFixture({
    logs: new URL('../fixtures/v4-logs.json', import.meta.url).pathname,
    blocks: new URL('../fixtures/v4-blocks.json', import.meta.url).pathname,
  });
  const { db, indexer } = freshIndexer(new FakeChain(contiguousChain(recorded.blocks, deployment.deployBlock)));

  const progress = await indexer.run();

  // The invariant this file exists for. If a new topic0 appears, this count moves.
  assert.equal(progress.unrecognized, 0, 'a clean index of the recorded v4 run must end with no unrecognised log');
  assert.equal(progress.eventsApplied, recorded.logs.length);

  const model = new ReadModel({ db, deployment });
  const [schedule] = model.schedules('1');
  assert.ok(schedule, 'the live scenario created one schedule on company 1');
  assert.equal(schedule!.scheduleId, '1');
  assert.equal(schedule!.amount, '10000');
  assert.equal(schedule!.intervalSeconds, 86400);
  assert.equal(schedule!.maxRuns, 2);
  assert.equal(schedule!.runCount, 1);
  assert.equal(schedule!.runs[0]!.obligationId, '2');
  assert.equal(schedule!.runs[0]!.blockNumber, 5370110);
  assert.equal(
    schedule!.createdBy?.toLowerCase(),
    '0xa7e2a4303bca63eb1ed4098ee2b1f0953b252051',
    'the schedule was created by the company controller, which the log itself omits',
  );

  // The shortened timelock on the live run is exactly this event: every rotation below was
  // proposed under a 60-second delay, and each company moved to rule set 2 and then 3.
  assert.deepEqual(
    model.governanceVersions('1').map((version) => version.version),
    ['2', '3'],
  );
  assert.deepEqual(
    model.governanceVersions('2').map((version) => version.version),
    ['2', '3'],
  );
  assert.equal(
    model.governanceVersions('1')[1]!.by?.toLowerCase(),
    deployment.contracts.CompanyGovernance?.toLowerCase() ?? '0x2aebf540dc88cb348840910fc3ceee34ce08f3dd',
    'the bump comes from the governance module, which is the registered control mutator',
  );

  const linked = one<{ category: string | null; created_by: string | null }>(
    db,
    'SELECT category, created_by FROM obligations WHERE obligation_id = ?',
    '2',
  );
  assert.equal(linked?.category, schedule!.category, 'a run obligation carries the schedule category');
  assert.equal(linked?.created_by?.toLowerCase(), schedule!.createdBy?.toLowerCase());
});

test('a schedule is scoped like the payment it is: investors lose the payee, workers see their own', async () => {
  const lifecycle = [
    companyRegistered(1n, '0x00000000000000000000000000000000000000a1' as Address),
    scheduleCreated(1n, 1n),
    scheduleRan(1n, 1n, 2n, 1),
  ];
  const { chain } = chainFor(lifecycle);
  const { db, indexer } = freshIndexer(chain);
  await indexer.run();

  const rows = new ReadModel({ db, deployment }).schedules('1');
  const caller = (role: 'investor' | 'worker' | 'auditor', address: string | null) => ({
    authenticated: true,
    keyId: 'k_test',
    label: 'test',
    role,
    companies: 'all' as const,
    address,
  });

  const investor = scopeSchedules(caller('investor', null), rows);
  assert.equal(investor.value.length, 1);
  assert.equal('beneficiary' in investor.value[0]!, false, 'the payee is not an investor field');
  assert.equal('createdBy' in investor.value[0]!, false);
  assert.ok(investor.redacted.includes('beneficiary'));
  assert.equal(investor.value[0]!.amount, '10000', 'the series itself stays visible');

  assert.equal(scopeSchedules(caller('worker', BENEFICIARY), rows).value.length, 1);
  assert.equal(
    scopeSchedules(caller('worker', '0x00000000000000000000000000000000000000b2'), rows).value.length,
    0,
    'a worker whose key names someone else is not paid by this schedule',
  );
});
