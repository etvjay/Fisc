import { createHash } from 'node:crypto';
import type { Db } from '../db/database.ts';
import { one } from '../db/database.ts';
import type { Hex } from '../domain/types.ts';

/**
 * The evidence service stores the offchain context a settlement commits to, keyed by the
 * settlement digest that the execution module verified and emitted.
 *
 * The rule that makes it worth having: **verify on read, refuse on mismatch.** A context
 * whose hash does not reproduce the commitment the chain recorded is not evidence, it is a
 * claim, and serving it beside the onchain record would launder it. So the read path
 * recomputes the hash and returns an error rather than the document.
 *
 * Hashing detail, stated rather than implied: `contextHash` is `sha256` over the canonical
 * JSON (keys sorted). The onchain `Evidence.contextHash` for v2 is whatever the recording
 * publisher wrote — if a publisher used keccak256, the comparison fails loudly and that is
 * the correct outcome; this service never guesses an alternative encoding to make a
 * comparison pass.
 */

export interface EvidenceContext {
  readonly settlementDigest: Hex;
  readonly companyId: string;
  readonly obligationId: string;
  readonly requestId: Hex;
  readonly policyVersion?: string;
  readonly intent?: unknown;
  readonly policyDecision?: unknown;
  readonly approval?: unknown;
  readonly context: unknown;
  readonly [key: string]: unknown;
}

export interface StoredEvidence {
  readonly settlementDigest: string;
  readonly contextHash: string;
  readonly policyVersion: string | null;
  readonly source: string;
  readonly storedAt: string;
  readonly context: unknown;
}

export interface ReadResult {
  readonly ok: boolean;
  readonly evidence?: StoredEvidence;
  readonly reason?: string;
}

export function hashContext(context: unknown): string {
  return `0x${createHash('sha256').update(canonicalJson(context), 'utf8').digest('hex')}`;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortDeep(value));
}

function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (value === null || typeof value !== 'object') return value;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const out: Record<string, unknown> = {};
  for (const [key, value2] of entries) out[key] = sortDeep(value2);
  return out;
}

export class EvidenceStore {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  /**
   * Store the context for a settlement. Idempotent per digest: re-recording the same
   * context is a no-op, and re-recording a *different* context for the same digest is
   * refused, because that is either a bug or an attempt to rewrite history.
   */
  put(input: {
    settlementDigest: string;
    context: unknown;
    policyVersion?: string;
    source?: string;
    contextHash?: string;
  }): { stored: boolean; contextHash: string } {
    const digest = normaliseHex(input.settlementDigest);
    const contextHash = input.contextHash ?? hashContext(input.context);

    const existing = one<{ context_hash: string; context: string }>(
      this.db,
      'SELECT context_hash, context FROM evidence_contexts WHERE settlement_digest = ?',
      digest,
    );

    if (existing) {
      if (existing.context_hash !== contextHash) {
        throw new EvidenceConflict(
          `a different context is already stored for ${digest}: stored ${existing.context_hash}, offered ${contextHash}`,
        );
      }
      return { stored: false, contextHash };
    }

    this.db
      .prepare(
        `INSERT INTO evidence_contexts(settlement_digest, context_hash, context, policy_version, source, stored_at)
         VALUES(?,?,?,?,?,?)`,
      )
      .run(
        digest,
        contextHash,
        canonicalJson(input.context),
        input.policyVersion ?? null,
        input.source ?? 'api',
        new Date().toISOString(),
      );
    return { stored: true, contextHash };
  }

  /**
   * Read the context and verify it still hashes to what was committed.
   *
   * `expectedHash` is the value from the onchain Evidence record when one exists. When it
   * is supplied, both the stored hash and the recomputed hash must equal it: a store that
   * was written correctly but whose onchain commitment differs is still a mismatch, and the
   * service says which of the two failed.
   */
  get(settlementDigest: string, expectedHash?: string): ReadResult {
    const digest = normaliseHex(settlementDigest);
    const row = one<{
      context_hash: string;
      context: string;
      policy_version: string | null;
      source: string;
      stored_at: string;
    }>(this.db, 'SELECT context_hash, context, policy_version, source, stored_at FROM evidence_contexts WHERE settlement_digest = ?', digest);

    if (!row) {
      return { ok: false, reason: `no evidence context is stored for settlement ${digest}` };
    }

    const recomputed = hashContext(JSON.parse(row.context));
    if (recomputed !== row.context_hash) {
      return {
        ok: false,
        reason: `stored context no longer hashes to its recorded digest (recorded ${row.context_hash}, recomputed ${recomputed})`,
      };
    }

    if (expectedHash !== undefined && normaliseHex(expectedHash) !== recomputed) {
      return {
        ok: false,
        reason: `offchain context hash ${recomputed} does not match the onchain commitment ${normaliseHex(expectedHash)}`,
      };
    }

    return {
      ok: true,
      evidence: {
        settlementDigest: digest,
        contextHash: recomputed,
        policyVersion: row.policy_version,
        source: row.source,
        storedAt: row.stored_at,
        context: JSON.parse(row.context),
      },
    };
  }

  has(settlementDigest: string): boolean {
    const row = one<{ c: number }>(
      this.db,
      'SELECT COUNT(*) AS c FROM evidence_contexts WHERE settlement_digest = ?',
      normaliseHex(settlementDigest),
    );
    return (row?.c ?? 0) > 0;
  }
}

export class EvidenceConflict extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EvidenceConflict';
  }
}

export class EvidenceMismatch extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EvidenceMismatch';
  }
}

function normaliseHex(value: string): string {
  return value.toLowerCase();
}
