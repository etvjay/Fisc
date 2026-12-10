import { createHash } from 'node:crypto';
import type { Db } from '../db/database.ts';
import { all, one } from '../db/database.ts';
import type { Hex } from '../domain/types.ts';
import { open as openSealed, seal, EvidenceKeyError, loadKeyring, type Keyring } from './crypto.ts';

/**
 * The evidence service stores the offchain context a settlement commits to, keyed by the
 * settlement digest that the execution module verified and emitted.
 *
 * Two rules make it worth having, and they are related:
 *
 * - **Verify on read, refuse on mismatch.** A context whose hash does not reproduce the
 *   commitment the chain recorded is not evidence, it is a claim, and serving it beside the
 *   onchain record would launder it. So the read path recomputes the hash and returns an error
 *   rather than the document.
 * - **Sealed at rest.** The document is stored as AES-256-GCM ciphertext under a key id. The
 *   hash the chain holds is taken over the plaintext before encryption, so encryption does not
 *   weaken verification: the read path decrypts, then recomputes, and a record that cannot be
 *   decrypted is refused rather than served as bytes.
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
  /** The key that sealed this record. `null` for rows written before schema 6 / before `reencrypt`. */
  readonly keyId: string | null;
}

export type ReadFailure =
  | 'not_stored'
  | 'decrypt_failed'
  | 'key_unknown'
  | 'key_missing'
  | 'key_unreadable'
  | 'keyfile_exists'
  | 'hash_mismatch'
  | 'commitment_mismatch';

export interface ReadResult {
  readonly ok: boolean;
  readonly evidence?: StoredEvidence;
  readonly reason?: string;
  readonly code?: ReadFailure;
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

interface EvidenceRow {
  readonly settlement_digest: string;
  readonly context_hash: string;
  readonly context: string | null;
  readonly ciphertext: string | null;
  readonly iv: string | null;
  readonly tag: string | null;
  readonly key_id: string | null;
  readonly policy_version: string | null;
  readonly source: string;
  readonly stored_at: string;
}

/**
 * The keyring is resolved lazily so a server that never reads evidence never needs a key, and
 * so a development server can pick one up from the environment without threading it through
 * every constructor call.
 */
export type KeyringSource = Keyring | (() => Keyring);

export class EvidenceStore {
  private readonly db: Db;
  private readonly source: KeyringSource;
  private cached: Keyring | null;

  constructor(db: Db, keyring: KeyringSource) {
    this.db = db;
    this.source = keyring;
    this.cached = typeof keyring === 'function' ? null : keyring;
  }

  private keyring(): Keyring {
    if (this.cached === null) {
      this.cached = typeof this.source === 'function' ? this.source() : this.source;
    }
    return this.cached;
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
  }): { stored: boolean; contextHash: string; keyId: string } {
    const digest = normaliseHex(input.settlementDigest);
    const plaintext = canonicalJson(input.context);
    const contextHash = input.contextHash ?? hashContext(input.context);

    const existing = one<{ context_hash: string }>(
      this.db,
      'SELECT context_hash FROM evidence_contexts WHERE settlement_digest = ?',
      digest,
    );

    if (existing) {
      if (existing.context_hash !== contextHash) {
        throw new EvidenceConflict(
          `a different context is already stored for ${digest}: stored ${existing.context_hash}, offered ${contextHash}`,
        );
      }
      return { stored: false, contextHash, keyId: this.keyIdOf(digest) ?? '' };
    }

    const sealed = seal(this.keyring(), plaintext, binding(digest, contextHash));
    this.db
      .prepare(
        `INSERT INTO evidence_contexts(settlement_digest, context_hash, context, ciphertext, iv, tag, key_id,
                                       policy_version, source, stored_at)
         VALUES(?,?,NULL,?,?,?,?,?,?,?)`,
      )
      .run(
        digest,
        contextHash,
        sealed.ciphertext,
        sealed.iv,
        sealed.tag,
        sealed.keyId,
        input.policyVersion ?? null,
        input.source ?? 'api',
        new Date().toISOString(),
      );
    return { stored: true, contextHash, keyId: sealed.keyId };
  }

  /**
   * Read the context and verify it still hashes to what was committed.
   *
   * `expectedHash` is the value from the onchain Evidence record when one exists. When it
   * is supplied, both the stored hash and the recomputed hash must equal it: a store that
   * was written correctly but whose onchain commitment differs is still a mismatch, and the
   * service says which of the two failed.
   *
   * A record that cannot be decrypted returns `decrypt_failed` with the reason the keyring
   * gave. It never returns partial plaintext and never returns the ciphertext.
   */
  get(settlementDigest: string, expectedHash?: string): ReadResult {
    const digest = normaliseHex(settlementDigest);
    const row = one<EvidenceRow>(
      this.db,
      'SELECT * FROM evidence_contexts WHERE settlement_digest = ?',
      digest,
    );

    if (!row) {
      return { ok: false, code: 'not_stored', reason: `no evidence context is stored for settlement ${digest}` };
    }

    const plaintext = this.plaintext(digest, row);
    if (!plaintext.ok) return plaintext.result;

    let parsed: unknown;
    try {
      parsed = JSON.parse(plaintext.value);
    } catch {
      return {
        ok: false,
        code: 'hash_mismatch',
        reason: `the stored context for ${digest} is not valid JSON after decryption, so its hash cannot reproduce the commitment`,
      };
    }

    const recomputed = hashContext(parsed);
    if (recomputed !== row.context_hash) {
      return {
        ok: false,
        code: 'hash_mismatch',
        reason: `stored context no longer hashes to its recorded digest (recorded ${row.context_hash}, recomputed ${recomputed})`,
      };
    }

    if (expectedHash !== undefined && normaliseHex(expectedHash) !== recomputed) {
      return {
        ok: false,
        code: 'commitment_mismatch',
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
        context: parsed,
        keyId: row.key_id,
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

  /**
   * Seal every record under the keyring's active key.
   *
   * This is the half of rotation that matters: adding a key does nothing until the records are
   * re-keyed, and a record sealed under a retired key must stay readable in the meantime — which
   * it does, because every key the keyring still holds can still open what it sealed.
   */
  reencrypt(keyring: Keyring = this.keyring()): ReencryptSummary {
    const rows = all<EvidenceRow>(this.db, 'SELECT * FROM evidence_contexts ORDER BY settlement_digest');
    const summary: { total: number; reencrypted: number; alreadyActive: number; failures: string[] } = {
      total: rows.length,
      reencrypted: 0,
      alreadyActive: 0,
      failures: [],
    };

    for (const row of rows) {
      if (row.key_id === keyring.active && row.ciphertext !== null) {
        summary.alreadyActive += 1;
        continue;
      }
      let plaintext: string;
      if (row.ciphertext !== null) {
        try {
          plaintext = openSealed(
            keyring,
            { keyId: row.key_id ?? '', iv: row.iv ?? '', tag: row.tag ?? '', ciphertext: row.ciphertext },
            binding(row.settlement_digest, row.context_hash),
          );
        } catch (error) {
          // A record whose key is gone cannot be re-keyed, and pretending otherwise would
          // either overwrite it or throw the whole batch away. It is reported and skipped.
          summary.failures.push(
            `${row.settlement_digest}: ${error instanceof Error ? error.message : String(error)}`,
          );
          continue;
        }
      } else if (row.context !== null) {
        plaintext = row.context;
      } else {
        summary.failures.push(`${row.settlement_digest}: no ciphertext and no plaintext; nothing to re-encrypt`);
        continue;
      }

      const sealed = seal(keyring, plaintext, binding(row.settlement_digest, row.context_hash));
      this.db
        .prepare(
          `UPDATE evidence_contexts
           SET ciphertext = ?, iv = ?, tag = ?, key_id = ?, context = NULL
           WHERE settlement_digest = ?`,
        )
        .run(sealed.ciphertext, sealed.iv, sealed.tag, sealed.keyId, row.settlement_digest);
      summary.reencrypted += 1;
    }

    return summary;
  }

  private plaintext(digest: string, row: EvidenceRow): { ok: true; value: string } | { ok: false; result: ReadResult } {
    if (row.ciphertext !== null) {
      try {
        return {
          ok: true,
          value: openSealed(
            this.keyring(),
            { keyId: row.key_id ?? '', iv: row.iv ?? '', tag: row.tag ?? '', ciphertext: row.ciphertext },
            binding(digest, row.context_hash),
          ),
        };
      } catch (error) {
        if (error instanceof EvidenceKeyError) {
          return { ok: false, result: { ok: false, code: error.code, reason: error.message } };
        }
        throw error;
      }
    }
    if (row.context !== null) {
      // Written before schema 6 and not yet re-encrypted. Readable, and `pnpm reencrypt` seals it.
      return { ok: true, value: row.context };
    }
    return {
      ok: false,
      result: {
        ok: false,
        code: 'not_stored',
        reason: `the record for ${digest} has neither ciphertext nor plaintext; it cannot be read`,
      },
    };
  }

  private keyIdOf(digest: string): string | null {
    return (
      one<{ key_id: string | null }>(
        this.db,
        'SELECT key_id FROM evidence_contexts WHERE settlement_digest = ?',
        digest,
      )?.key_id ?? null
    );
  }
}

export interface ReencryptSummary {
  readonly total: number;
  readonly reencrypted: number;
  readonly alreadyActive: number;
  readonly failures: readonly string[];
}

/**
 * The AAD binds a ciphertext to the row it belongs to: the digest names the settlement, the
 * hash names the document. A ciphertext moved onto another row, or a row whose recorded hash
 * was edited, fails authentication instead of decrypting into someone else's settlement.
 */
function binding(settlementDigest: string, contextHash: string): string {
  return `fisc.evidence.v1:${settlementDigest}:${contextHash}`;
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

/** The default keyring: the environment, resolved on first use. */
export function environmentKeyring(): () => Keyring {
  return () => loadKeyring();
}

function normaliseHex(value: string): string {
  return value.toLowerCase();
}
