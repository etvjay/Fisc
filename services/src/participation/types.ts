import type { Address, Hex } from '../domain/types.ts';

/**
 * A distribution is an entitlement calculation, not a payment.
 *
 * Every amount is an integer in the settlement asset's base units. There is no float in this
 * module, no implicit rounding, and no transfer: the result is a record that names who is owed
 * what, the company retains the unallocated remainder, and settlement stays where it already
 * is — an approved obligation through the execution module.
 */

export type Basis = 'fixed' | 'revenue' | 'profit' | 'pro-rata';

/** The chain's `ParticipationRegistry.InstrumentType`, as labels. */
export type InstrumentKind = 'compensation' | 'equity' | 'profit' | 'revenue';
export type InstrumentStatus = 'proposed' | 'accepted' | 'active' | 'suspended' | 'terminated' | 'expired';

export interface AssetRef {
  readonly symbol: string;
  readonly address: Address;
  readonly decimals: number;
}

export interface Period {
  /** Unix seconds, inclusive. */
  readonly from: bigint;
  /** Unix seconds, inclusive. */
  readonly to: bigint;
}

/**
 * The offchain terms an instrument commits to with `termsHash`. Only the numbers live here;
 * the document they came from stays offchain.
 */
export interface Terms {
  readonly basis: Basis;
  /** Base units, for `fixed`. */
  readonly amount?: string;
  /** Basis points of the basis, for `revenue`, `profit` and `pro-rata`. 1 bp = 1/10,000. */
  readonly bps?: string;
}

/** One instrument as the chain holds it, joined to the terms it commits to. */
export interface InstrumentInput {
  readonly instrumentId: bigint;
  readonly participant: Address;
  readonly kind: InstrumentKind;
  readonly status: InstrumentStatus;
  readonly effectiveFrom: bigint;
  readonly effectiveUntil: bigint;
  readonly termsHash: Hex;
  readonly terms: Terms;
}

export interface DistributionInput {
  readonly companyId: bigint;
  readonly asset: AssetRef;
  readonly period: Period;
  readonly distributable: bigint;
  /** Period revenue, for `revenue` terms. Absent means those terms cannot be computed. */
  readonly revenue?: bigint;
  /** Period profit, for `profit` terms. Negative profit is treated as zero. */
  readonly profit?: bigint;
  readonly instruments: readonly InstrumentInput[];
}

export type ExclusionReason = 'suspended' | 'not-in-force' | 'outside-period' | 'unknown-status';

export interface Line {
  readonly instrumentId: string;
  readonly participant: Address;
  readonly kind: InstrumentKind;
  readonly basis: Basis;
  readonly termsHash: Hex;
  /** What the formula was applied to, spelled out so a reader can re-derive `gross`. */
  readonly formula: string;
  readonly gross: string;
  readonly entitlement: string;
  readonly clamped: boolean;
  readonly exclusion: ExclusionReason | null;
  readonly note: string | null;
}

export interface DistributionRecord {
  readonly version: 1;
  readonly companyId: string;
  readonly asset: AssetRef;
  readonly period: { readonly from: string; readonly to: string };
  readonly distributable: string;
  readonly bases: { readonly revenue: string | null; readonly profit: string | null };
  readonly rounding: {
    readonly direction: 'down';
    readonly basisPoints: string;
    readonly dustRecipient: 'company';
    readonly rule: string;
  };
  readonly lines: readonly Line[];
  readonly totals: {
    readonly gross: string;
    readonly entitled: string;
    readonly unfunded: string;
    readonly residual: string;
    readonly participants: number;
  };
  /** keccak256 of the canonical JSON of this record without `hash`. */
  readonly hash: Hex;
}

export const ROUNDING_RULE =
  'Every entitlement is floor(base * bps / 10000) or the fixed amount, computed in integer base units. ' +
  'Entitlements are admitted in ascending instrumentId order and each is capped at what remains of the ' +
  'distributable amount, so the sum of entitlements never exceeds it. The difference between the ' +
  'distributable amount and the sum of entitlements is returned to the company as `residual`; it is not ' +
  'redistributed to a participant, because awarding a rounding unit to one of two equal claims would be an ' +
  'arbitrary preference. `unfunded` records the part of a gross entitlement that the distributable amount ' +
  'could not cover.';
