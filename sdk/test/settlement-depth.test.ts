import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { decodeFunctionData, type Hex } from 'viem';

import { ABIS } from '../src/abi/index.ts';
import { FiscClient, formatAmount, parseAmount } from '../src/client.ts';
import { loadDeployment } from '../src/deployment.ts';
import { STRUCTS } from '../src/surface.ts';
import { OBLIGATION_STATUS, SCHEDULE_STATUS, type Money, type Schedule } from '../src/types.ts';
import { createMockClient, encodeLog } from './support/mock-chain.ts';

const deployment = loadDeployment({ rpcUrl: 'http://mock.invalid' });
const company2 = deployment.companies.find((c) => c.companyId === 2n)!;
const ZERO = `0x${'00'.repeat(32)}` as Hex;
const BENEFICIARY = '0x08EFc6E91FB293E557FF8D244e3b07AF0fA91c3F' as const;
const OTHER_ASSET = '0x0000000000000000000000000000000000000e2a' as const;

const mandate = {
  mandateId: 7n,
  companyId: 2n,
  version: 3n,
  asset: deployment.asset.address,
  perTxCap: 1_000_000n,
  dailyCap: 4_000_000n,
  monthlyCap: 4_000_000n,
  autonomousLimit: 250_000n,
  conditionalLimit: 1_000_000n,
  validFrom: 1_700_000_000n,
  validUntil: 1_800_000_000n,
  status: 1,
  issuedAtControlVersion: 3n,
  createdAt: 1_700_000_100n,
};

const schedule = {
  scheduleId: 9n,
  companyId: 2n,
  beneficiary: BENEFICIARY,
  asset: deployment.asset.address,
  amount: 4_000_000n,
  category: `0x${'11'.repeat(32)}`,
  interval: 604_800n,
  start: 1_760_000_000n,
  end: 1_780_000_000n,
  maxRuns: 4,
  runsDone: 1,
  lastRunAt: 1_760_000_000n,
  createdBy: company2.controller,
  status: 1,
};

/** An obligation paid down in two slices of a 2.0 total: status 6 is PartiallySettled. */
const partiallySettled = {
  obligationId: 12n,
  companyId: 2n,
  beneficiary: BENEFICIARY,
  asset: deployment.asset.address,
  totalAmount: 2_000_000n,
  settledAmount: 500_000n,
  requestId: `0x${'aa'.repeat(32)}`,
  category: ZERO,
  termsHash: ZERO,
  createdBy: company2.controller,
  dueDate: 1_800_000_000n,
  status: 6,
  createdAt: 1_760_000_000n,
  settledAt: 1_760_000_500n,
};

/** Addresses come back checksummed; comparisons here are about identity, not spelling. */
const same = (a: unknown, b: unknown) => String(a).toLowerCase() === String(b).toLowerCase();

function handlers(overrides: Record<string, (args: readonly unknown[]) => unknown> = {}) {
  return {
    'ObligationManager.obligationOf': () => partiallySettled,
    'ObligationManager.scheduleOf': () => schedule,
    'ObligationManager.remainingOf': () => 1_500_000n,
    'ObligationManager.nextRunAt': () => 1_760_604_800n,
    'ObligationManager.runsRemaining': () => 3,
    'MandateRegistry.mandateOf': () => mandate,
    'MandateRegistry.coveredAssets': () => [deployment.asset.address, OTHER_ASSET],
    'MandateRegistry.assetPolicyOf': (args: readonly unknown[]) =>
      same(args[1], OTHER_ASSET)
        ? { perTxCap: 250_000n, dailyCap: 500_000n, monthlyCap: 750_000n, covered: true }
        : { perTxCap: 1_000_000n, dailyCap: 4_000_000n, monthlyCap: 4_000_000n, covered: true },
    'MandateRegistry.isAssetCovered': (args: readonly unknown[]) => same(args[1], OTHER_ASSET),
    'MandateRegistry.spendOf': (args: readonly unknown[]) =>
      same(args[1], OTHER_ASSET)
        ? { dayIndex: 20_200n, daySpent: 100_000n, monthIndex: 672n, monthSpent: 100_000n }
        : { dayIndex: 20_200n, daySpent: 250_000n, monthIndex: 672n, monthSpent: 250_000n },
    'MandateRegistry.headroomFor': (args: readonly unknown[]) =>
      same(args[2], OTHER_ASSET)
        ? { dailyRemaining: 400_000n, monthlyRemaining: 650_000n }
        : { dailyRemaining: 3_750_000n, monthlyRemaining: 3_750_000n },
    ...overrides,
  };
}

const addresses = {
  ObligationManager: deployment.contracts.obligations,
  MandateRegistry: deployment.contracts.mandates,
};

function client(
  overrides: Record<string, (args: readonly unknown[]) => unknown> = {},
  logs: readonly Record<string, unknown>[] = [],
) {
  const publicClient = createMockClient({
    deployment,
    addresses,
    abis: ABIS as unknown as Record<string, (typeof ABIS)['CompanyRegistry']>,
    handlers: handlers(overrides),
    logs,
  });
  return new FiscClient({ deployment, publicClient, fromBlock: 0n });
}

describe('partial settlement is readable, and says how much is left', () => {
  test('PartiallySettled decodes at ordinal 6 without disturbing the ones before it', async () => {
    const obligation = await client().obligation(12n);
    assert.equal(obligation.status, 'PartiallySettled');
    assert.equal(obligation.statusCode, 6);
    assert.equal(obligation.settledAmount, 500_000n);
    // The ordinals a client may have hardcoded before this change still mean what they meant.
    assert.equal(OBLIGATION_STATUS.indexOf('Settled'), 4);
    assert.equal(OBLIGATION_STATUS.indexOf('Cancelled'), 5);
    assert.equal(OBLIGATION_STATUS.indexOf('PartiallySettled'), 6);
  });

  test('remainingOf() comes from the contract and carries both units', async () => {
    const remaining: Money = await client().remainingOf(12n);
    assert.equal(remaining.baseUnits, 1_500_000n);
    assert.equal(remaining.decimal, '1.5');
    assert.equal(remaining.decimal, formatAmount(remaining.baseUnits, 6));
    assert.equal(remaining.decimals, 6);
    assert.equal(remaining.asset, deployment.asset.address);
  });

  test('an amount in an asset whose decimals the SDK does not know is not formatted', async () => {
    const remaining = await client({
      'ObligationManager.obligationOf': () => ({ ...partiallySettled, asset: OTHER_ASSET }),
      'ObligationManager.remainingOf': () => 1_500_000n,
    }).remainingOf(12n);

    assert.equal(remaining.baseUnits, 1_500_000n, 'the base units are always exact');
    assert.equal(remaining.decimals, null);
    assert.equal(remaining.decimal, null, 'a guessed decimal string would be a payment 10^6 wrong');
  });

  test('the settlement history reconstructs the slice from the cumulative event', async () => {
    const logs = [
      encodeLog({
        address: deployment.contracts.obligations,
        abi: ABIS.ObligationManager,
        eventName: 'ObligationSettled',
        args: {
          obligationId: 12n,
          companyId: 2n,
          requestId: `0x${'aa'.repeat(32)}`,
          beneficiary: BENEFICIARY,
          asset: deployment.asset.address,
          totalAmount: 2_000_000n,
          settledAmount: 500_000n,
        },
        blockNumber: 100n,
        logIndex: 0,
      }),
      encodeLog({
        address: deployment.contracts.obligations,
        abi: ABIS.ObligationManager,
        eventName: 'ObligationSettled',
        args: {
          obligationId: 12n,
          companyId: 2n,
          requestId: `0x${'aa'.repeat(32)}`,
          beneficiary: BENEFICIARY,
          asset: deployment.asset.address,
          totalAmount: 2_000_000n,
          settledAmount: 2_000_000n,
        },
        blockNumber: 101n,
        logIndex: 0,
      }),
    ];

    const history = await client({}, logs).obligationSettlements(12n);
    assert.equal(history.length, 2);
    assert.deepEqual(
      history.map((h) => h.amount),
      [500_000n, 1_500_000n],
      'each slice is the difference from the previous cumulative figure',
    );
    assert.deepEqual(
      history.map((h) => h.settledAmount),
      [500_000n, 2_000_000n],
    );
    assert.deepEqual(
      history.map((h) => h.isFinal),
      [false, true],
      'only the settlement that pays the remainder is final',
    );
    assert.equal(history.reduce((sum, h) => sum + h.amount, 0n), 2_000_000n, 'the slices sum to the total');
  });
});

describe('schedules are readable and buildable', () => {
  test('schedule() decodes every field the ABI defines', async () => {
    const decoded: Schedule = await client().schedule(9n);
    const keys = Object.keys(decoded).filter((key) => key !== 'statusCode').sort();
    assert.deepEqual(keys, [...STRUCTS.Schedule.fields].sort());
    assert.equal(decoded.status, 'Active');
    assert.equal(SCHEDULE_STATUS[decoded.statusCode], 'Active');
    assert.equal(decoded.maxRuns, 4);
    assert.equal(decoded.runsDone, 1);
    assert.equal(decoded.interval, 604_800n);
    assert.equal(decoded.createdBy, company2.controller);
  });

  test('nextRunAt and runsRemaining come back as a timestamp and a count, not as bigints everywhere', async () => {
    assert.equal(await client().nextRunAt(9n), 1_760_604_800n);
    const remaining = await client().runsRemaining(9n);
    assert.equal(remaining, 3);
    assert.equal(typeof remaining, 'number');
  });

  test('schedules() reads the creation log and does not duplicate a schedule', async () => {
    const log = encodeLog({
      address: deployment.contracts.obligations,
      abi: ABIS.ObligationManager,
      eventName: 'ScheduleCreated',
      args: {
        scheduleId: 9n,
        companyId: 2n,
        beneficiary: BENEFICIARY,
        asset: deployment.asset.address,
        amount: 4_000_000n,
        category: ZERO,
        interval: 604_800n,
        start: 1_760_000_000n,
        end: 1_780_000_000n,
        maxRuns: 4,
      },
      blockNumber: 90n,
    });
    const list = await client({}, [log, log]).schedules(2n);
    assert.deepEqual(
      list.map((s) => s.scheduleId),
      [9n],
    );
  });

  test('prepareCreateSchedule encodes the whole instruction, and refuses a nonsense one locally', () => {
    const prepared = client().prepareCreateSchedule({
      companyId: 2n,
      beneficiary: BENEFICIARY,
      amount: 4_000_000n,
      interval: 604_800n,
      start: 1_760_000_000n,
      end: 1_780_000_000n,
      maxRuns: 4,
      category: `0x${'11'.repeat(32)}` as Hex,
    });

    assert.equal(prepared.to, deployment.contracts.obligations);
    const decoded = decodeFunctionData({ abi: ABIS.ObligationManager, data: prepared.data });
    assert.equal(decoded.functionName, 'createSchedule');
    const args = decoded.args as readonly unknown[];
    assert.equal(args[0], 2n, 'companyId');
    assert.equal((args[1] as string).toLowerCase(), BENEFICIARY.toLowerCase(), 'beneficiary');
    assert.equal((args[2] as string).toLowerCase(), deployment.asset.address.toLowerCase(), 'asset defaults to the settlement asset');
    assert.equal(args[3], 4_000_000n, 'amount per run');
    assert.equal(args[4], `0x${'11'.repeat(32)}`, 'category');
    assert.equal(args[5], 604_800n, 'interval');
    assert.equal(args[6], 1_760_000_000n, 'start');
    assert.equal(args[7], 1_780_000_000n, 'end');
    assert.equal(args[8], 4, 'maxRuns');

    const base = {
      companyId: 2n,
      beneficiary: BENEFICIARY,
      amount: 1n,
      interval: 60n,
      start: 100n,
      end: 200n,
      maxRuns: 2,
    };
    assert.throws(() => client().prepareCreateSchedule({ ...base, interval: 0n }), /interval/);
    assert.throws(() => client().prepareCreateSchedule({ ...base, maxRuns: 0 }), /maxRuns/);
    assert.throws(() => client().prepareCreateSchedule({ ...base, end: 100n }), /after start/);
  });

  test('prepareRunSchedule and prepareCancelSchedule target the obligation manager by id', () => {
    const run = decodeFunctionData({ abi: ABIS.ObligationManager, data: client().prepareRunSchedule(9n).data });
    assert.equal(run.functionName, 'runSchedule');
    assert.deepEqual(run.args, [9n]);

    const cancel = decodeFunctionData({
      abi: ABIS.ObligationManager,
      data: client().prepareCancelSchedule(9n).data,
    });
    assert.equal(cancel.functionName, 'cancelSchedule');
    assert.deepEqual(cancel.args, [9n]);
  });
});

describe('a mandate that spans assets is readable per asset', () => {
  test('mandateAssets() reports each asset with its OWN caps, not the primary’s', async () => {
    const assets = await client().mandateAssets(7n, 1_760_000_000n);
    assert.equal(assets.length, 2);

    const [primary, second] = assets;
    assert.equal(primary!.asset, deployment.asset.address);
    assert.equal(primary!.policy.perTxCap, 1_000_000n);
    assert.equal(primary!.dailyHeadroom, 3_750_000n);

    assert.ok(same(second!.asset, OTHER_ASSET), 'the second covered asset');
    assert.equal(second!.policy.perTxCap, 250_000n, 'the second asset has its own per-tx cap');
    assert.equal(second!.policy.monthlyCap, 750_000n);
    assert.equal(second!.daySpent, 100_000n, 'and its own counters');
    assert.equal(second!.dailyHeadroom, 400_000n);
    assert.notEqual(primary!.policy.perTxCap, second!.policy.perTxCap, 'the whole point: caps differ by asset');
  });

  test('isAssetCovered() answers the question consume asks first', async () => {
    assert.equal(await client().isAssetCovered(7n, OTHER_ASSET), true);
    assert.equal(await client().isAssetCovered(7n, BENEFICIARY), false);
  });

  test('parseAmount round-trips through a schedule amount at six decimals', () => {
    assert.equal(parseAmount('4', 6), 4_000_000n);
    assert.equal(formatAmount(4_000_000n, 6), '4');
  });
});

describe('the new surface does not widen what the SDK may authorise', () => {
  test('the client still wraps no settlement or denial entry point', () => {
    const methods = Object.getOwnPropertyNames(FiscClient.prototype);
    const settlement = methods.filter((name) => /^(_?prepare)?(markSettled|executePayment|recordDenial|consume)$/.test(name));
    assert.deepEqual(settlement, [], 'markSettled is callable only BY the ExecutionModule, so a client wrapper could only revert');
    // The reads that replace it.
    assert.ok(methods.includes('remainingOf'));
    assert.ok(methods.includes('obligationSettlements'));
  });

  test('a schedule write cannot settle anything: it materialises a request', () => {
    const writes = Object.getOwnPropertyNames(FiscClient.prototype).filter((name) =>
      /^prepare(Create|Run|Cancel)Schedule$/.test(name),
    );
    assert.deepEqual(writes.sort(), ['prepareCancelSchedule', 'prepareCreateSchedule', 'prepareRunSchedule']);
    for (const name of writes) {
      const prepared = (client() as unknown as Record<string, (...args: unknown[]) => { to: string }>)[name]!(
        ...(name === 'prepareCreateSchedule'
          ? [{ companyId: 2n, beneficiary: BENEFICIARY, amount: 1n, interval: 60n, start: 1n, end: 2n, maxRuns: 1 }]
          : [9n]),
      );
      assert.equal(prepared.to, deployment.contracts.obligations);
    }
  });
});
