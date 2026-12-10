import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/**
 * Sealing offchain records at rest.
 *
 * AES-256-GCM, one 32-byte key per generation, with the key id stored beside the ciphertext
 * so a rotation can re-key records one at a time instead of all at once or not at all.
 *
 * The commitment stays verifiable: the hash the chain holds is computed over the plaintext
 * *before* encryption, and the read path recomputes it over the plaintext it decrypted. If a
 * record cannot be decrypted, the service says so and serves nothing — it never falls back to
 * the ciphertext, and never returns what it managed to decode.
 *
 * The key never lives in code, in the repository, in a test fixture or in a log line. It comes
 * from `FISC_EVIDENCE_KEY` (base64 or hex of 32 bytes) or a key file written by `pnpm keygen`
 * at `FISC_EVIDENCE_KEY_FILE` (default `.data/evidence.key`, mode 0600).
 *
 * Where the wrong-key answer is honest about its limits: GCM authentication cannot distinguish
 * "wrong key" from "tampered ciphertext", because both make the tag fail. The message says
 * both, rather than guessing which one happened.
 */

const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const IV_BYTES = 12;
export const DEFAULT_KEY_FILE = '.data/evidence.key';

export class EvidenceKeyError extends Error {
  readonly code: 'key_missing' | 'key_unreadable' | 'key_unknown' | 'decrypt_failed' | 'keyfile_exists';

  constructor(code: EvidenceKeyError['code'], message: string) {
    super(message);
    this.name = 'EvidenceKeyError';
    this.code = code;
  }
}

export interface Sealed {
  readonly keyId: string;
  readonly iv: string;
  readonly tag: string;
  readonly ciphertext: string;
}

export interface Keyring {
  /** The key id new records are sealed under. */
  readonly active: string;
  readonly keys: ReadonlyMap<string, Buffer>;
  /** Where the keyring came from, for error messages only. Never a key. */
  readonly source: string;
}

/**
 * A key id is derived from the key, so the same key always names itself the same way and a
 * keyring can be rebuilt from keys alone. It is a fingerprint, not a secret: 16 hex characters
 * of a SHA-256 over the key reveal nothing usable about the key.
 */
export function keyIdFor(key: Buffer): string {
  return `k${createHash('sha256').update(key).digest('hex').slice(0, 16)}`;
}

export function createKeyring(key: Buffer, source = 'in-memory'): Keyring {
  assertKeyBytes(key, source);
  const id = keyIdFor(key);
  return { active: id, keys: new Map([[id, key]]), source };
}

export function withKey(keyring: Keyring, key: Buffer, source = keyring.source): Keyring {
  assertKeyBytes(key, source);
  const id = keyIdFor(key);
  return { active: id, keys: new Map([...keyring.keys, [id, key]]), source };
}

/** A fresh 32-byte key. The caller decides where it goes; this never writes it. */
export function freshKey(): Buffer {
  return randomBytes(KEY_BYTES);
}

export function loadKeyring(env: NodeJS.ProcessEnv = process.env): Keyring {
  const inline = env['FISC_EVIDENCE_KEY'];
  if (inline !== undefined && inline !== '') {
    return createKeyring(parseKey(inline, 'FISC_EVIDENCE_KEY'), 'FISC_EVIDENCE_KEY');
  }
  const path = resolve(env['FISC_EVIDENCE_KEY_FILE'] ?? DEFAULT_KEY_FILE);
  return loadKeyringFile(path);
}

export function loadKeyringFile(path: string): Keyring {
  if (!existsSync(path)) {
    throw new EvidenceKeyError(
      'key_missing',
      `no evidence key at ${path}; run \`pnpm keygen\` (or set FISC_EVIDENCE_KEY / FISC_EVIDENCE_KEY_FILE) before storing or reading evidence`,
    );
  }
  const raw = readFileSync(path, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new EvidenceKeyError('key_unreadable', `${path} is not JSON; expected a keyring written by \`pnpm keygen\``);
  }
  const keyring = parseKeyring(parsed, path);
  return keyring;
}

export function writeKeyringFile(path: string, keyring: Keyring): void {
  mkdirSync(dirname(path), { recursive: true });
  const body = {
    version: 1,
    active: keyring.active,
    keys: Object.fromEntries([...keyring.keys].map(([id, key]) => [id, key.toString('base64')])),
  };
  // `wx` refuses to clobber an existing key file: overwriting one would make every record it
  // sealed unreadable, and that is not a decision a convenience command should make for you.
  try {
    writeFileSync(path, `${JSON.stringify(body, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new EvidenceKeyError(
        'keyfile_exists',
        `${path} already exists; refusing to overwrite a key file, because doing so would orphan every record it sealed (use \`pnpm rotate\` to add a key, or move the file first)`,
      );
    }
    throw error;
  }
  chmodSync(path, 0o600);
}

/** Replace a keyring file atomically, preserving every key already in it. */
export function rewriteKeyringFile(path: string, keyring: Keyring): void {
  mkdirSync(dirname(path), { recursive: true });
  const body = {
    version: 1,
    active: keyring.active,
    keys: Object.fromEntries([...keyring.keys].map(([id, key]) => [id, key.toString('base64')])),
  };
  const temporary = `${path}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 });
  chmodSync(temporary, 0o600);
  renameSync(temporary, path);
}

/**
 * Seal a plaintext under the keyring's active key.
 *
 * `aad` binds the ciphertext to the record it belongs to, so a ciphertext copied onto another
 * row fails authentication instead of decrypting into the wrong settlement.
 */
export function seal(keyring: Keyring, plaintext: string, aad: string): Sealed {
  const key = keyring.keys.get(keyring.active);
  if (key === undefined) {
    throw new EvidenceKeyError('key_unknown', `the active key ${keyring.active} is not in the keyring`);
  }
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return {
    keyId: keyring.active,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  };
}

export function open(keyring: Keyring, sealed: Sealed, aad: string): string {
  const key = keyring.keys.get(sealed.keyId);
  if (key === undefined) {
    throw new EvidenceKeyError(
      'key_unknown',
      `record is sealed under key ${sealed.keyId}, which is not in the keyring at ${keyring.source}; restore that key or re-encrypt with the key that sealed it`,
    );
  }
  const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(sealed.iv, 'base64'));
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
  try {
    return Buffer.concat([
      decipher.update(Buffer.from(sealed.ciphertext, 'base64')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    throw new EvidenceKeyError(
      'decrypt_failed',
      `record sealed under key ${sealed.keyId} failed AES-256-GCM authentication: the key is wrong, the ciphertext was altered, or it belongs to a different record`,
    );
  }
}

function parseKeyring(value: unknown, source: string): Keyring {
  if (typeof value !== 'object' || value === null) {
    throw new EvidenceKeyError('key_unreadable', `${source} does not hold a keyring object`);
  }
  const body = value as { active?: unknown; keys?: unknown };
  if (typeof body.active !== 'string' || typeof body.keys !== 'object' || body.keys === null) {
    throw new EvidenceKeyError('key_unreadable', `${source} must hold { "active": "<keyId>", "keys": { "<keyId>": "<base64>" } }`);
  }
  const keys = new Map<string, Buffer>();
  for (const [id, encoded] of Object.entries(body.keys as Record<string, unknown>)) {
    if (typeof encoded !== 'string') {
      throw new EvidenceKeyError('key_unreadable', `${source} holds a non-string key for ${id}`);
    }
    const key = parseKey(encoded, `${source} key ${id}`);
    if (keyIdFor(key) !== id) {
      throw new EvidenceKeyError(
        'key_unreadable',
        `${source} labels a key as ${id}, but the key derives its own id ${keyIdFor(key)}; the keyring was edited by hand`,
      );
    }
    keys.set(id, key);
  }
  if (!keys.has(body.active)) {
    throw new EvidenceKeyError('key_unreadable', `${source} names ${body.active} as active but does not hold it`);
  }
  return { active: body.active, keys, source };
}

function parseKey(value: string, source: string): Buffer {
  const trimmed = value.trim();
  const buffer = /^[0-9a-fA-F]{64}$/.test(trimmed)
    ? Buffer.from(trimmed, 'hex')
    : Buffer.from(trimmed, 'base64');
  assertKeyBytes(buffer, source);
  return buffer;
}

function assertKeyBytes(key: Buffer, source: string): void {
  if (key.length !== KEY_BYTES) {
    throw new EvidenceKeyError(
      'key_unreadable',
      `${source} does not decode to ${KEY_BYTES} bytes (got ${key.length}); an AES-256 key is exactly ${KEY_BYTES} bytes`,
    );
  }
}
