import { createHash, randomBytes } from 'node:crypto';
import type { Db } from '../db/database.ts';
import { all, one } from '../db/database.ts';

/**
 * API keys and the caller they resolve to.
 *
 * There is no account system here and this does not invent one. A key is issued by a person
 * who already controls the deployment (`pnpm key issue`), carries one role and one company
 * scope, and is stored as a hash. That is the smallest thing that can answer "who is asking,
 * and which companies may they read" without pretending to be identity infrastructure.
 *
 * Why SHA-256 and not a password KDF: the token is 256 bits from `randomBytes`, so there is
 * nothing to brute-force. A slow KDF buys protection against guessing a low-entropy secret,
 * and a token that cannot be guessed has no such secret to protect. The hash exists so a
 * stolen database does not hand someone a working key.
 *
 * Why a plain lookup and not a constant-time scan: the lookup is by equality on a 256-bit
 * digest. An attacker cannot walk it toward a target the way they could a per-character
 * comparison of the token itself — every guess is an independent 256-bit draw.
 */

export const ROLES = ['worker', 'auditor', 'investor', 'counterparty', 'controller', 'ops'] as const;
export type Role = (typeof ROLES)[number];

/** Roles whose answers depend on which participant they are, not only on which company. */
export const IDENTITY_ROLES: readonly Role[] = ['worker', 'counterparty'];

export interface Caller {
  readonly authenticated: boolean;
  readonly keyId: string | null;
  readonly label: string | null;
  readonly role: Role;
  readonly companies: 'all' | readonly string[];
  /** The participant account this key acts for. Present for worker and counterparty keys. */
  readonly address: string | null;
}

export interface IssuedKey {
  readonly keyId: string;
  /** Returned once, at issue. Only its hash is stored. */
  readonly token: string;
  readonly role: Role;
  readonly companies: 'all' | readonly string[];
  readonly address: string | null;
  readonly label: string | null;
}

export interface KeySummary {
  readonly keyId: string;
  readonly label: string | null;
  readonly role: Role;
  readonly companies: 'all' | readonly string[];
  readonly address: string | null;
  readonly createdAt: string;
  readonly revokedAt: string | null;
  /** First 12 hex characters of the token hash: enough to tell two keys apart, not to use one. */
  readonly fingerprint: string;
}

export class ApiKeyError extends Error {
  readonly code:
    | 'unknown_role'
    | 'bad_company_scope'
    | 'bad_address'
    | 'identity_required'
    | 'unknown_key';

  constructor(code: ApiKeyError['code'], message: string) {
    super(message);
    this.name = 'ApiKeyError';
    this.code = code;
  }
}

interface KeyRow {
  readonly key_id: string;
  readonly label: string | null;
  readonly role: string;
  readonly companies: string;
  readonly address: string | null;
  readonly token_hash: string;
  readonly created_at: string;
  readonly revoked_at: string | null;
}

export function isRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value);
}

export function issueKey(
  db: Db,
  input: {
    role: string;
    companies: readonly string[] | 'all';
    address?: string | null;
    label?: string | null;
  },
): IssuedKey {
  if (!isRole(input.role)) {
    throw new ApiKeyError(
      'unknown_role',
      `unknown role ${JSON.stringify(input.role)}; the roles are ${ROLES.join(', ')}`,
    );
  }
  const role: Role = input.role;
  const companies = normaliseCompanies(input.companies);
  const address = normaliseAddress(input.address ?? null);

  if (IDENTITY_ROLES.includes(role) && address === null) {
    throw new ApiKeyError(
      'identity_required',
      `a ${role} key must name the participant account it acts for (--address 0x...), because a ${role} may only read records that pay them`,
    );
  }

  const token = `fisc_${randomBytes(32).toString('base64url')}`;
  const keyId = `k_${randomBytes(4).toString('hex')}`;
  db.prepare(
    `INSERT INTO api_keys(key_id, label, role, companies, address, token_hash, created_at, revoked_at)
     VALUES(?,?,?,?,?,?,?,NULL)`,
  ).run(
    keyId,
    input.label ?? null,
    role,
    companies === 'all' ? '*' : companies.join(','),
    address,
    hashToken(token),
    new Date().toISOString(),
  );

  return { keyId, token, role, companies, address, label: input.label ?? null };
}

export function revokeKey(db: Db, keyId: string): boolean {
  const row = one<{ key_id: string; revoked_at: string | null }>(
    db,
    'SELECT key_id, revoked_at FROM api_keys WHERE key_id = ?',
    keyId,
  );
  if (!row || row.revoked_at !== null) return false;
  db.prepare('UPDATE api_keys SET revoked_at = ? WHERE key_id = ?').run(new Date().toISOString(), keyId);
  return true;
}

export function listKeys(db: Db): KeySummary[] {
  const rows = all<KeyRow>(db, 'SELECT * FROM api_keys ORDER BY created_at');
  return rows.map((row) => ({
    keyId: row.key_id,
    label: row.label,
    role: row.role as Role,
    companies: row.companies === '*' ? 'all' : row.companies.split(',').filter((s) => s !== ''),
    address: row.address,
    createdAt: row.created_at,
    revokedAt: row.revoked_at,
    fingerprint: row.token_hash.slice(0, 12),
  }));
}

export type AuthFailure = 'missing' | 'malformed' | 'unknown' | 'revoked';

export type AuthOutcome =
  | { readonly ok: true; readonly caller: Caller }
  | { readonly ok: false; readonly reason: AuthFailure };

/**
 * Resolve an `Authorization` header into a caller.
 *
 * `revoked` is distinguished from `unknown` in the value returned, but the HTTP answer is the
 * same 401 either way: telling an unauthenticated caller that their key *used to* be valid
 * gives them a confirmation they did not pay for.
 */
export function authenticate(db: Db, authorization: string | undefined): AuthOutcome {
  if (authorization === undefined || authorization.trim() === '') {
    return { ok: false, reason: 'missing' };
  }
  const match = /^Bearer[ ]+(\S+)$/i.exec(authorization.trim());
  if (!match) return { ok: false, reason: 'malformed' };
  const token = match[1]!;
  if (!token.startsWith('fisc_') || token.length < 40) return { ok: false, reason: 'malformed' };

  const row = one<KeyRow>(
    db,
    'SELECT * FROM api_keys WHERE token_hash = ?',
    hashToken(token),
  );
  if (!row) return { ok: false, reason: 'unknown' };
  if (row.revoked_at !== null) return { ok: false, reason: 'revoked' };

  return {
    ok: true,
    caller: {
      authenticated: true,
      keyId: row.key_id,
      label: row.label,
      role: row.role as Role,
      companies: row.companies === '*' ? 'all' : row.companies.split(',').filter((s) => s !== ''),
      address: row.address,
    },
  };
}

/** The caller a development server serves as: everything, and no secret involved. */
export const DEVELOPMENT_CALLER: Caller = {
  authenticated: false,
  keyId: null,
  label: 'development',
  role: 'controller',
  companies: 'all',
  address: null,
};

function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function normaliseCompanies(value: readonly string[] | 'all'): 'all' | readonly string[] {
  if (value === 'all') return 'all';
  const cleaned = value.map((c) => c.trim()).filter((c) => c !== '');
  if (cleaned.length === 0) {
    throw new ApiKeyError('bad_company_scope', 'a key must be scoped to at least one company, or to all with --company "*"');
  }
  for (const company of cleaned) {
    if (!/^\d+$/.test(company)) {
      throw new ApiKeyError('bad_company_scope', `company id ${JSON.stringify(company)} is not a number, and company ids are numeric`);
    }
  }
  return [...new Set(cleaned)];
}

function normaliseAddress(value: string | null): string | null {
  if (value === null) return null;
  if (!/^0x[0-9a-fA-F]{40}$/.test(value)) {
    throw new ApiKeyError('bad_address', `${JSON.stringify(value)} is not a 20-byte hex address`);
  }
  return value.toLowerCase();
}
