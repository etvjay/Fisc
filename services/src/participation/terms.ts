import { readFileSync } from 'node:fs';
import type { Address, Hex } from '../domain/types.ts';
import type { Basis, InstrumentInput, InstrumentKind, InstrumentStatus } from './types.ts';

/**
 * The bridge between what the chain holds and what the calculation needs.
 *
 * The chain holds an instrument's kind, status, window and `termsHash` — never the numbers.
 * The numbers live in an offchain terms document whose hash is that commitment. This module
 * joins the two and refuses to proceed when they disagree: a distribution computed from terms
 * the company never committed to would be unfalsifiable.
 */

export interface ChainInstrument {
  readonly instrumentId: bigint;
  readonly participant: Address;
  readonly kind: InstrumentKind;
  readonly status: InstrumentStatus;
  readonly effectiveFrom: bigint;
  readonly effectiveUntil: bigint;
  readonly termsHash: Hex;
}

export interface TermsEntry {
  readonly instrumentId: string;
  readonly termsHash: Hex;
  readonly basis: Basis;
  readonly amount?: string;
  readonly bps?: string;
}

export interface TermsFile {
  readonly companyId: string;
  readonly terms: readonly TermsEntry[];
}

const KIND_BY_CODE: readonly InstrumentKind[] = ['compensation', 'compensation', 'equity', 'profit', 'revenue'];
const KIND_CODE: Record<InstrumentKind, number> = { compensation: 1, equity: 2, profit: 3, revenue: 4 };
const STATUS_CODE: Record<InstrumentStatus, number> = {
  proposed: 1,
  accepted: 2,
  active: 3,
  suspended: 4,
  terminated: 5,
  expired: 6,
};
const STATUS_BY_CODE: readonly InstrumentStatus[] = [
  'proposed',
  'proposed',
  'accepted',
  'active',
  'suspended',
  'terminated',
  'expired',
];

/** `ParticipationRegistry` enum code → label. Code 0 (`None`) is not an instrument. */
export function kindOf(code: number): InstrumentKind {
  if (code < 1 || code >= KIND_BY_CODE.length) throw new Error(`unknown instrument kind code ${code}`);
  return KIND_BY_CODE[code]!;
}

export function statusOf(code: number): InstrumentStatus {
  if (code < 1 || code >= STATUS_BY_CODE.length) throw new Error(`unknown instrument status code ${code}`);
  return STATUS_BY_CODE[code]!;
}

/** Label → `ParticipationRegistry.InstrumentType` code. */
export function kindCode(kind: InstrumentKind): number {
  const code = KIND_CODE[kind];
  if (code === undefined) throw new Error(`unknown instrument kind ${kind}`);
  return code;
}

/** Label → `ParticipationRegistry.Status` code. */
export function statusCode(status: InstrumentStatus): number {
  const code = STATUS_CODE[status];
  if (code === undefined) throw new Error(`unknown instrument status ${status}`);
  return code;
}

export function parseTermsFile(raw: unknown): Map<string, TermsEntry> {
  const file = raw as TermsFile;
  if (!file || !Array.isArray(file.terms)) throw new Error('terms file: expected { companyId, terms: [] }');
  const byId = new Map<string, TermsEntry>();
  for (const entry of file.terms) {
    if (typeof entry.instrumentId !== 'string' || !/^\d+$/.test(entry.instrumentId)) {
      throw new Error(`terms file: bad instrumentId ${JSON.stringify(entry.instrumentId)}`);
    }
    if (typeof entry.termsHash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(entry.termsHash)) {
      throw new Error(`terms file: instrument ${entry.instrumentId} needs a bytes32 termsHash`);
    }
    if (byId.has(entry.instrumentId)) throw new Error(`terms file: instrument ${entry.instrumentId} appears twice`);
    byId.set(entry.instrumentId, entry);
  }
  return byId;
}

export function loadTermsFile(path: string): Map<string, TermsEntry> {
  return parseTermsFile(JSON.parse(readFileSync(path, 'utf8')));
}

/**
 * Join chain instruments to their terms. A missing term is an error, not a zero: silently
 * dropping a participant is the failure mode this function exists to prevent.
 */
export function joinTerms(
  instruments: readonly ChainInstrument[],
  terms: ReadonlyMap<string, TermsEntry>,
): InstrumentInput[] {
  return instruments.map((instrument) => {
    const id = instrument.instrumentId.toString();
    const entry = terms.get(id);
    if (!entry) throw new Error(`instrument ${id} has no terms in the terms file`);
    if (entry.termsHash.toLowerCase() !== instrument.termsHash.toLowerCase()) {
      throw new Error(
        `instrument ${id}: terms file hash ${entry.termsHash} is not the onchain commitment ${instrument.termsHash}`,
      );
    }
    return {
      instrumentId: instrument.instrumentId,
      participant: instrument.participant,
      kind: instrument.kind,
      status: instrument.status,
      effectiveFrom: instrument.effectiveFrom,
      effectiveUntil: instrument.effectiveUntil,
      termsHash: instrument.termsHash,
      terms: {
        basis: entry.basis,
        ...(entry.amount === undefined ? {} : { amount: entry.amount }),
        ...(entry.bps === undefined ? {} : { bps: entry.bps }),
      },
    };
  });
}
