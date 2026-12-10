import { keccak256, stringToHex } from 'viem';
import type { Hex } from '../domain/types.ts';

/**
 * Canonical JSON: object keys sorted, no whitespace, arrays in order.
 *
 * A record's hash has to survive a round trip through a file, a database and a reader that
 * reorders keys, so the bytes are pinned here rather than left to `JSON.stringify`.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export function hashRecord(record: unknown): Hex {
  return keccak256(stringToHex(canonicalJson(record)));
}
