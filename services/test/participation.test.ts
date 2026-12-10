import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Address, Hex } from '../src/domain/types.ts';
import { computeDistribution, verifyDistribution, DistributionError } from '../src/participation/calc.ts';
import { canonicalJson, hashRecord } from '../src/participation/canonical.ts';
import { DistributionLedger } from '../src/participation/store.ts';
import { joinTerms, kindOf, kindCode, parseTermsFile, statusOf } from '../src/participation/terms.ts';
import type { DistributionInput, InstrumentInput, Terms } from '../src/participation/types.ts';

/**
 * SPEC 5.7 is the clause with teeth: "a distribution must never pay out more than the amount
 * distributed". These tests hold the calculator to it as an invariant, not a case — the sum of
 * entitlements is checked against the distributable amount on every record, including records
 * built from generated term sets and from terms that overclaim the pool.
 */

const ASSET = {
  symbol: 'tUSD8',
  address: '0x456569838f1d43009A91ebA4263147Afd7233483' as Address,
  decimals: 6,
};
const A = '0x08EFc6E91FB293E557FF8D244e3b07AF0fA91c3F' as Address;
const B = '0xA7e2a4303BcA63eb1eD4098Ee2B1F0953b252051' as Address;
const C = '0x1165EB2bEbDCD072a52d54d375bF31338123Aa2f' as Address;
const D = '0x54FBe2Dc52e49BF946F0b57ca921130a144687ef' as Address;
const E = '0x68F30e9cF41002fFbCb8a59B52e03521A7A349DC' as Address;
const F = '0x75FB8ce5D7Aec4e38C01a638952a757b86498330' as Address;

const PERIOD = { from: 1_764_547_200n, to: 1_767_225_599n };
const WINDOW = { effectiveFrom: 1_700_000_000n, effectiveUntil: 1_900_000_000n };

let nextHash = 1;
function termsHash(): Hex {
  return `0x${(nextHash++).toString(16).padStart(64, '0')}` as Hex;
}

function instrument(
  id: number,
  participant: Address,
  kind: InstrumentInput['kind'],
  terms: Terms,
  overrides: Partial<InstrumentInput> = {},
): InstrumentInput {
  return {
    instrumentId: BigInt(id),
    participant,
    kind,
    status: 'active',
    ...WINDOW,
    termsHash: termsHash(),
    terms,
    ...overrides,
  };
}

function input(overrides: Partial<DistributionInput> = {}): DistributionInput {
  return {
    companyId: 2n,
    asset: ASSET,
    period: PERIOD,
    distributable: 1_000_000_000n,
    instruments: [],
    ...overrides,
  };
}

/** The worked example in docs/SDK.md. If this test and the document disagree, one is wrong. */
const WORKED: DistributionInput = {
  companyId: 2n,
  asset: ASSET,
  period: PERIOD,
  distributable: 100_000_000n,
  revenue: 250_000_001n,
  profit: 40_000_001n,
  instruments: [
    instrument(1, A, 'compensation', { basis: 'fixed', amount: '30000000' }),
    instrument(2, B, 'revenue', { basis: 'revenue', bps: '1250' }),
    instrument(3, C, 'profit', { basis: 'profit', bps: '2000' }),
    instrument(4, D, 'equity', { basis: 'pro-rata', bps: '1000' }),
    instrument(5, E, 'equity', { basis: 'pro-rata', bps: '1000' }),
    instrument(6, F, 'equity', { basis: 'pro-rata', bps: '1000' }),
  ],
};

describe('computeDistribution — the worked example', () => {
  const record = computeDistribution(WORKED);

  test('each entitlement is the integer the formula names', () => {
    const byId = new Map(record.lines.map((line) => [line.instrumentId, line]));
    assert.equal(byId.get('1')?.entitlement, '30000000');
    assert.equal(byId.get('2')?.formula, '250000001 * 1250 / 10000');
    assert.equal(byId.get('2')?.entitlement, '31250000');
    assert.equal(byId.get('3')?.formula, '40000001 * 2000 / 10000');
    assert.equal(byId.get('3')?.entitlement, '8000000');
    for (const id of ['4', '5', '6']) assert.equal(byId.get(id)?.entitlement, '10000000');
  });

  test('the remainder is the company’s, and it does not vanish', () => {
    assert.equal(record.totals.entitled, '99250000');
    assert.equal(record.totals.residual, '750000');
    assert.equal(record.totals.unfunded, '0');
    assert.equal(
      BigInt(record.totals.entitled) + BigInt(record.totals.residual),
      BigInt(record.distributable),
    );
    assert.equal(record.totals.participants, 6);
  });

  test('the record states the rounding rule rather than implying it', () => {
    assert.equal(record.rounding.direction, 'down');
    assert.equal(record.rounding.dustRecipient, 'company');
    assert.match(record.rounding.rule, /floor\(base \* bps \/ 10000\)/);
  });

  test('the hash covers the numbers, and changing one changes it', () => {
    assert.ok(verifyDistribution(record));
    const tampered = { ...record, lines: record.lines.map((line, i) => (i === 0 ? { ...line, entitlement: '30000001' } : line)) };
    assert.equal(verifyDistribution(tampered as typeof record), false);
  });

  test('input order does not change the record', () => {
    const shuffled = { ...WORKED, instruments: [...WORKED.instruments].reverse() };
    assert.equal(computeDistribution(shuffled).hash, record.hash);
  });
});

describe('computeDistribution — the sum never exceeds the distributable amount', () => {
  test('a fixed claim larger than the pool is capped, and the shortfall is named', () => {
    const record = computeDistribution(
      input({
        distributable: 50_000_000n,
        instruments: [
          instrument(1, A, 'compensation', { basis: 'fixed', amount: '40000000' }),
          instrument(2, B, 'compensation', { basis: 'fixed', amount: '40000000' }),
        ],
      }),
    );
    assert.deepEqual(record.lines.map((l) => l.entitlement), ['40000000', '10000000']);
    assert.deepEqual(record.lines.map((l) => l.clamped), [false, true]);
    assert.equal(record.totals.gross, '80000000');
    assert.equal(record.totals.entitled, '50000000');
    assert.equal(record.totals.unfunded, '30000000');
    assert.equal(record.totals.residual, '0');
  });

  test('the invariant holds on 200 generated term sets, including one that overclaims', () => {
    let seed = 20261210;
    const random = (bound: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % bound;
    };
    for (let round = 0; round < 200; round += 1) {
      const distributable = BigInt(random(5_000_001));
      const revenue = BigInt(random(9_000_000));
      const profit = BigInt(random(2_000_000)) - 100_000n;
      const count = 1 + random(8);
      const instruments: InstrumentInput[] = [];
      for (let i = 1; i <= count; i += 1) {
        const pick = random(4);
        const id = i * 10 + random(3);
        if (instruments.some((existing) => existing.instrumentId === BigInt(id))) continue;
        if (pick === 0) {
          instruments.push(instrument(id, A, 'compensation', { basis: 'fixed', amount: String(random(900_000)) }));
        } else if (pick === 1) {
          instruments.push(instrument(id, B, 'revenue', { basis: 'revenue', bps: String(random(10_001)) }));
        } else if (pick === 2) {
          instruments.push(instrument(id, C, 'profit', { basis: 'profit', bps: String(random(10_001)) }));
        } else {
          instruments.push(instrument(id, D, 'equity', { basis: 'pro-rata', bps: String(random(10_001)) }));
        }
      }
      const record = computeDistribution(input({ distributable, revenue, profit, instruments }));
      const entitled = BigInt(record.totals.entitled);
      assert.ok(entitled <= distributable, `round ${round}: entitled ${entitled} > ${distributable}`);
      assert.equal(entitled + BigInt(record.totals.residual), distributable);
      assert.equal(
        BigInt(record.totals.gross) - entitled,
        BigInt(record.totals.unfunded),
        `round ${round}: unfunded must be gross minus entitled`,
      );
      assert.ok(verifyDistribution(record));
    }
  });
});

describe('computeDistribution — who is in and who is out', () => {
  test('a suspended instrument is excluded, and says so', () => {
    const record = computeDistribution(
      input({
        instruments: [
          instrument(1, A, 'compensation', { basis: 'fixed', amount: '1000' }, { status: 'suspended' }),
          instrument(2, B, 'compensation', { basis: 'fixed', amount: '1000' }),
        ],
      }),
    );
    assert.equal(record.lines[0]?.exclusion, 'suspended');
    assert.equal(record.lines[0]?.entitlement, '0');
    assert.equal(record.lines[1]?.entitlement, '1000');
  });

  test('a proposed instrument has not been activated, so it earns nothing yet', () => {
    const record = computeDistribution(
      input({ instruments: [instrument(1, A, 'compensation', { basis: 'fixed', amount: '1000' }, { status: 'proposed' })] }),
    );
    assert.equal(record.lines[0]?.exclusion, 'not-in-force');
  });

  test('a window that does not overlap the period is excluded', () => {
    const record = computeDistribution(
      input({
        instruments: [
          instrument(1, A, 'compensation', { basis: 'fixed', amount: '1000' }, {
            effectiveFrom: 1_600_000_000n,
            effectiveUntil: 1_700_000_000n,
          }),
        ],
      }),
    );
    assert.equal(record.lines[0]?.exclusion, 'outside-period');
  });

  test('a terminated instrument is included, with the reason recorded', () => {
    const record = computeDistribution(
      input({ instruments: [instrument(1, A, 'compensation', { basis: 'fixed', amount: '1000' }, { status: 'terminated' })] }),
    );
    assert.equal(record.lines[0]?.entitlement, '1000');
    assert.match(record.lines[0]?.note ?? '', /accrued rights survive termination/);
  });

  test('negative profit pays a profit share nothing, rather than a negative entitlement', () => {
    const record = computeDistribution(
      input({
        profit: -1_000n,
        instruments: [instrument(1, A, 'profit', { basis: 'profit', bps: '5000' })],
      }),
    );
    assert.equal(record.lines[0]?.formula, '0 * 5000 / 10000');
    assert.equal(record.lines[0]?.entitlement, '0');
  });
});

describe('computeDistribution — it refuses inputs it cannot compute honestly', () => {
  test('a mismatch between the instrument kind and its terms', () => {
    assert.throws(
      () => computeDistribution(input({ instruments: [instrument(1, A, 'revenue', { basis: 'fixed', amount: '1000' })] })),
      (error: unknown) => error instanceof DistributionError && /revenue instruments carry revenue terms/.test(error.message),
    );
  });

  test('a basis-point rate above 100%, and a fixed amount that is not an integer', () => {
    assert.throws(
      () => computeDistribution(input({ instruments: [instrument(1, A, 'equity', { basis: 'pro-rata', bps: '10001' })] })),
      /exceeds 10000/,
    );
    assert.throws(
      () => computeDistribution(input({ instruments: [instrument(1, A, 'compensation', { basis: 'fixed', amount: '1.5' })] })),
      /non-negative integer/,
    );
  });

  test('a revenue share with no revenue figure', () => {
    assert.throws(
      () => computeDistribution(input({ instruments: [instrument(1, A, 'revenue', { basis: 'revenue', bps: '100' })] })),
      /need the period revenue/,
    );
  });

  test('the same instrument twice, and a zero instrument id', () => {
    const one = instrument(7, A, 'compensation', { basis: 'fixed', amount: '1000' });
    assert.throws(() => computeDistribution(input({ instruments: [one, { ...one }] })), /appears twice/);
    assert.throws(
      () => computeDistribution(input({ instruments: [{ ...one, instrumentId: 0n }] })),
      /instrumentId must not be zero/,
    );
  });
});

describe('terms and the onchain commitment', () => {
  test('a terms file entry whose hash is not the chain’s is refused', () => {
    const chain = [
      {
        instrumentId: 1n,
        participant: A,
        kind: 'compensation' as const,
        status: 'active' as const,
        ...WINDOW,
        termsHash: `0x${'11'.repeat(32)}` as Hex,
      },
    ];
    const terms = parseTermsFile({
      companyId: '2',
      terms: [{ instrumentId: '1', termsHash: `0x${'22'.repeat(32)}`, basis: 'fixed', amount: '1000' }],
    });
    assert.throws(() => joinTerms(chain, terms), /is not the onchain commitment/);
  });

  test('a missing term is an error, never a silent zero', () => {
    const chain = [
      {
        instrumentId: 9n,
        participant: A,
        kind: 'equity' as const,
        status: 'active' as const,
        ...WINDOW,
        termsHash: `0x${'33'.repeat(32)}` as Hex,
      },
    ];
    assert.throws(() => joinTerms(chain, new Map()), /has no terms/);
  });

  test('kind and status codes match the contract enums', () => {
    assert.equal(kindOf(1), 'compensation');
    assert.equal(kindOf(4), 'revenue');
    assert.equal(kindCode('profit'), 3);
    assert.equal(statusOf(3), 'active');
    assert.equal(statusOf(6), 'expired');
    assert.throws(() => kindOf(0), /unknown instrument kind/);
  });
});

describe('the ledger keeps what it wrote', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fisc-part-'));
  const path = join(dir, 'participation.jsonl');

  test.after(() => rmSync(dir, { recursive: true, force: true }));

  test('a record is appended once, read back by hash, and re-verified', () => {
    const ledger = new DistributionLedger(path);
    const record = computeDistribution(WORKED);
    ledger.append(record);
    ledger.append(record);
    assert.equal(ledger.all().length, 1);
    const read = ledger.read(record.hash)!;
    assert.equal(read.totals.residual, '750000');
    assert.equal(ledger.latestFor(2n)?.hash, record.hash);
    assert.equal(ledger.latestFor(1n), null);
    assert.equal(JSON.parse(readFileSync(path, 'utf8').trim()).hash, record.hash);
  });

  test('an edited ledger line is detected on read, not trusted', () => {
    const ledger = new DistributionLedger(path);
    const lines = readFileSync(path, 'utf8').trim().split('\n');
    const record = JSON.parse(lines[0]!) as Record<string, unknown>;
    record['totals'] = { ...(record['totals'] as object), residual: '999999999' };
    writeFileSync(path, `${JSON.stringify(record)}\n`);
    assert.throws(() => new DistributionLedger(path).all(), /does not verify/);
  });

  test('canonical JSON is key-order independent and the hash is a keccak256', () => {
    assert.equal(canonicalJson({ b: 1, a: [2, { d: 3, c: 4 }] }), '{"a":[2,{"c":4,"d":3}],"b":1}');
    assert.match(hashRecord({ a: 1 }), /^0x[0-9a-f]{64}$/);
    assert.equal(hashRecord({ a: 1, b: 2 }), hashRecord({ b: 2, a: 1 }));
  });
});

describe('the CLI, end to end on the documented example', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fisc-cli-'));
  const ledgerPath = join(dir, 'participation.jsonl');
  const cli = fileURLToPath(new URL('../src/participation/cli.ts', import.meta.url));
  const fixtures = fileURLToPath(new URL('../fixtures/participation', import.meta.url));

  test.after(() => rmSync(dir, { recursive: true, force: true }));

  const run = (): string =>
    execFileSync(
      process.execPath,
      [
        '--experimental-strip-types',
        cli,
        '--company', '2',
        '--from', '1764547200',
        '--to', '1767225599',
        '--amount', '100.000000',
        '--revenue', '250.000001',
        '--profit', '40.000001',
        '--instruments', join(fixtures, 'instruments.json'),
        '--terms', join(fixtures, 'terms.json'),
        '--ledger', ledgerPath,
      ],
      { encoding: 'utf8' },
    );

  test('prints the record the calculation test asserts, and persists it once', () => {
    const record = JSON.parse(run()) as { totals: Record<string, string>; hash: string };
    assert.equal(record.totals['entitled'], '99250000');
    assert.equal(record.totals['residual'], '750000');
    run();
    const ledger = new DistributionLedger(ledgerPath);
    assert.equal(ledger.all().length, 1);
    assert.equal(ledger.read(record.hash)?.totals.residual, '750000');
  });
});
