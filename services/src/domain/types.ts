/**
 * Shared vocabulary for the services layer. Words match docs/GLOSSARY.md.
 *
 * Amounts are `bigint` base units everywhere inside the process, and decimal strings
 * at the API boundary, because tUSD8 has 6 decimals and a JSON number would both lose
 * precision above 2^53 and re-introduce the float that the runtime forbids.
 */

export type Address = `0x${string}`;
export type Hex = `0x${string}`;

export type MandateStatus = 'none' | 'active' | 'suspended' | 'revoked' | 'superseded';
export type ObligationStatus = 'none' | 'proposed' | 'approved' | 'settled' | 'cancelled';
export type AppointmentStatus = 'none' | 'active' | 'revoked';

/** The three execution classes from 00-CURRENT-BASELINE 6.4, as v2 numbers them. */
export type AuthorityClass = 'none' | 'autonomous' | 'conditional' | 'human';

export const MANDATE_STATUS: readonly MandateStatus[] = [
  'none',
  'active',
  'suspended',
  'revoked',
  'superseded',
];
export const OBLIGATION_STATUS: readonly ObligationStatus[] = [
  'none',
  'proposed',
  'approved',
  'settled',
  'cancelled',
];
export const AUTHORITY_CLASS: readonly AuthorityClass[] = [
  'none',
  'autonomous',
  'conditional',
  'human',
];

export function statusName<T extends string>(names: readonly T[], index: number): T {
  return names[index] ?? names[0]!;
}

/** Provenance of every field the API returns. `chain` outranks `projection`. */
export type Source = 'chain' | 'projection' | 'evidence';

export interface ChainRef {
  readonly blockNumber: number;
  readonly blockHash: Hex;
  readonly transactionHash: Hex;
  readonly logIndex: number;
}
