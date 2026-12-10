import { hashRecord } from './canonical.ts';
import {
  ROUNDING_RULE,
  type Basis,
  type DistributionInput,
  type DistributionRecord,
  type ExclusionReason,
  type InstrumentInput,
  type Line,
} from './types.ts';

/**
 * Compute each participant's entitlement for one period.
 *
 * Integer only. Every division is `base * bps / 10000n`, which truncates toward zero and is
 * therefore floor for the non-negative amounts this module accepts. Entitlements are admitted
 * in ascending instrumentId order — the only order that is stable across readers and does not
 * depend on how the caller sorted the input — and each is capped at what remains. The company
 * keeps the remainder as `residual`. Nothing here touches money.
 */

const BP = 10_000n;

/** Which instrument kind may carry which basis. The chain types the instrument; the terms must agree. */
const BASIS_FOR_KIND: Record<InstrumentInput['kind'], Basis> = {
  compensation: 'fixed',
  equity: 'pro-rata',
  profit: 'profit',
  revenue: 'revenue',
};

export class DistributionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DistributionError';
  }
}

function parseBaseUnits(value: string, label: string): bigint {
  if (!/^\d+$/.test(value)) {
    throw new DistributionError(`${label} must be a non-negative integer in base units, got ${JSON.stringify(value)}`);
  }
  return BigInt(value);
}

function parseBps(value: string, instrumentId: bigint): bigint {
  if (!/^\d+$/.test(value)) {
    throw new DistributionError(`instrument ${instrumentId}: bps must be an integer, got ${JSON.stringify(value)}`);
  }
  const bps = BigInt(value);
  if (bps > BP) throw new DistributionError(`instrument ${instrumentId}: bps ${bps} exceeds 10000`);
  return bps;
}

function exclusionOf(instrument: InstrumentInput, input: DistributionInput): ExclusionReason | null {
  if (instrument.status === 'suspended') return 'suspended';
  if (instrument.status !== 'active' && instrument.status !== 'terminated') return 'not-in-force';
  if (instrument.effectiveFrom > input.period.to || instrument.effectiveUntil < input.period.from) {
    return 'outside-period';
  }
  return null;
}

function grossOf(instrument: InstrumentInput, input: DistributionInput): { gross: bigint; formula: string } {
  const { terms } = instrument;
  const basis = terms.basis;
  const expected = BASIS_FOR_KIND[instrument.kind];
  if (basis !== expected) {
    throw new DistributionError(
      `instrument ${instrument.instrumentId}: ${instrument.kind} instruments carry ${expected} terms, not ${basis}`,
    );
  }

  if (basis === 'fixed') {
    if (terms.amount === undefined) throw new DistributionError(`instrument ${instrument.instrumentId}: fixed terms need amount`);
    if (terms.bps !== undefined) throw new DistributionError(`instrument ${instrument.instrumentId}: fixed terms must not carry bps`);
    const amount = parseBaseUnits(terms.amount, `instrument ${instrument.instrumentId} amount`);
    return { gross: amount, formula: `fixed ${amount}` };
  }

  if (terms.bps === undefined) throw new DistributionError(`instrument ${instrument.instrumentId}: ${basis} terms need bps`);
  if (terms.amount !== undefined) throw new DistributionError(`instrument ${instrument.instrumentId}: ${basis} terms must not carry amount`);
  const bps = parseBps(terms.bps, instrument.instrumentId);

  if (basis === 'revenue') {
    if (input.revenue === undefined) throw new DistributionError('revenue terms need the period revenue');
    if (input.revenue < 0n) throw new DistributionError('revenue must not be negative');
    return { gross: (input.revenue * bps) / BP, formula: `${input.revenue} * ${bps} / 10000` };
  }

  if (basis === 'profit') {
    if (input.profit === undefined) throw new DistributionError('profit terms need the period profit');
    const profit = input.profit < 0n ? 0n : input.profit;
    return { gross: (profit * bps) / BP, formula: `${profit} * ${bps} / 10000` };
  }

  return { gross: (input.distributable * bps) / BP, formula: `${input.distributable} * ${bps} / 10000` };
}

const NOTE_TERMINATED = 'terminated: accrued rights survive termination; the chain does not timestamp when it happened';

export function computeDistribution(input: DistributionInput): DistributionRecord {
  if (input.distributable < 0n) throw new DistributionError('distributable must not be negative');
  if (input.period.from > input.period.to) throw new DistributionError('period.from is after period.to');

  const instruments = [...input.instruments].sort((a, b) =>
    a.instrumentId < b.instrumentId ? -1 : a.instrumentId > b.instrumentId ? 1 : 0,
  );

  const seen = new Set<string>();
  for (const instrument of instruments) {
    const key = instrument.instrumentId.toString();
    if (seen.has(key)) throw new DistributionError(`instrument ${key} appears twice`);
    seen.add(key);
    if (instrument.instrumentId === 0n) throw new DistributionError('instrumentId must not be zero');
  }

  let remaining = input.distributable;
  let totalGross = 0n;
  let totalEntitled = 0n;
  let participants = 0;

  const lines: Line[] = instruments.map((instrument) => {
    const exclusion = exclusionOf(instrument, input);
    if (exclusion !== null) {
      return {
        instrumentId: instrument.instrumentId.toString(),
        participant: instrument.participant,
        kind: instrument.kind,
        basis: instrument.terms.basis,
        termsHash: instrument.termsHash,
        formula: 'excluded',
        gross: '0',
        entitlement: '0',
        clamped: false,
        exclusion,
        note: null,
      };
    }

    const { gross, formula } = grossOf(instrument, input);
    const entitlement = gross < remaining ? gross : remaining;
    remaining -= entitlement;
    totalGross += gross;
    totalEntitled += entitlement;
    if (entitlement > 0n) participants += 1;

    return {
      instrumentId: instrument.instrumentId.toString(),
      participant: instrument.participant,
      kind: instrument.kind,
      basis: instrument.terms.basis,
      termsHash: instrument.termsHash,
      formula,
      gross: gross.toString(),
      entitlement: entitlement.toString(),
      clamped: entitlement < gross,
      exclusion: null,
      note: instrument.status === 'terminated' ? NOTE_TERMINATED : null,
    };
  });

  const residual = input.distributable - totalEntitled;
  const body = {
    version: 1 as const,
    companyId: input.companyId.toString(),
    asset: input.asset,
    period: { from: input.period.from.toString(), to: input.period.to.toString() },
    distributable: input.distributable.toString(),
    bases: {
      revenue: input.revenue === undefined ? null : input.revenue.toString(),
      profit: input.profit === undefined ? null : input.profit.toString(),
    },
    rounding: {
      direction: 'down' as const,
      basisPoints: BP.toString(),
      dustRecipient: 'company' as const,
      rule: ROUNDING_RULE,
    },
    lines,
    totals: {
      gross: totalGross.toString(),
      entitled: totalEntitled.toString(),
      unfunded: (totalGross - totalEntitled).toString(),
      residual: residual.toString(),
      participants,
    },
  };

  return { ...body, hash: hashRecord(body) };
}

/** Re-derives a record's hash and says whether it is the one stored. */
export function verifyDistribution(record: DistributionRecord): boolean {
  const { hash, ...body } = record;
  return hashRecord(body) === hash;
}
