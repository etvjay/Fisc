import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../src/db/database.ts';
import { SCHEMA_VERSION } from '../src/db/schema.ts';
import {
  createKeyring,
  freshKey,
  keyIdFor,
  loadKeyring,
  loadKeyringFile,
  open,
  rewriteKeyringFile,
  seal,
  withKey,
  writeKeyringFile,
  EvidenceKeyError,
} from '../src/evidence/crypto.ts';
import { EvidenceStore, hashContext } from '../src/evidence/service.ts';

/**
 * Sealing at rest: the key handling, the ciphertext, the rotation, and the answers a caller
 * gets when a record cannot be read. Every key here is generated in the test process or a
 * placeholder — no test needs, and none may contain, a real key.
 */

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'fisc-crypto-'));
}

const keyA = createHash('sha256').update('fisc test key A placeholder').digest();
const keyB = createHash('sha256').update('fisc test key B placeholder').digest();

test('a sealed record round-trips, and the ciphertext does not contain the plaintext', () => {
  const keyring = createKeyring(keyA);
  const plaintext = '{"obligationId":"1","rationale":"pay the contractor"}';
  const sealed = seal(keyring, plaintext, 'aad');

  assert.equal(sealed.keyId, keyIdFor(keyA));
  const bytes = Buffer.from(sealed.ciphertext, 'base64');
  assert.ok(!bytes.includes(Buffer.from('contractor')), 'the ciphertext must not carry the plaintext');
  assert.equal(open(keyring, sealed, 'aad'), plaintext);
});

test('two seals of the same plaintext differ: the IV is fresh each time', () => {
  const keyring = createKeyring(keyA);
  const first = seal(keyring, 'same document', 'aad');
  const second = seal(keyring, 'same document', 'aad');
  assert.notEqual(first.iv, second.iv);
  assert.notEqual(first.ciphertext, second.ciphertext);
});

test('a wrong key fails loudly instead of returning garbage', () => {
  const sealed = seal(createKeyring(keyA), 'sensitive', 'aad');
  const wrong = createKeyring(keyB);
  assert.throws(
    () => open(wrong, sealed, 'aad'),
    (error: unknown) => {
      assert.ok(error instanceof EvidenceKeyError);
      assert.equal(error.code, 'key_unknown', 'an unknown key id must not be guessed at');
      assert.match(error.message, /not in the keyring/);
      return true;
    },
  );

  // A keyring holding the *right* key id but a different key: GCM authentication fails, and the
  // message says it cannot tell a wrong key from a tampered record, which is the truth.
  const wrongButLabelled = createKeyring(keyB);
  const forged = { ...sealed, keyId: wrongButLabelled.active };
  assert.throws(
    () => open(wrongButLabelled, forged, 'aad'),
    (error: unknown) => {
      assert.ok(error instanceof EvidenceKeyError);
      assert.equal(error.code, 'decrypt_failed');
      assert.match(error.message, /authentication/);
      assert.match(error.message, /wrong/);
      return true;
    },
  );
  assert.equal(open(createKeyring(keyA), sealed, 'aad'), 'sensitive');
});

test('a tampered ciphertext, or a ciphertext moved to another record, fails authentication', () => {
  const keyring = createKeyring(keyA);
  const sealed = seal(keyring, '{"a":1}', 'settlement:1:hash');

  const bytes = Buffer.from(sealed.ciphertext, 'base64');
  bytes[0] = bytes[0]! ^ 0xff;
  assert.throws(
    () => open(keyring, { ...sealed, ciphertext: bytes.toString('base64') }, 'settlement:1:hash'),
    EvidenceKeyError,
  );

  assert.throws(() => open(keyring, sealed, 'settlement:2:hash'), EvidenceKeyError, 'the AAD binds a record to its row');
});

test('keygen writes a 0600 file and refuses to overwrite one', () => {
  const dir = tempDir();
  try {
    const path = join(dir, 'nested', 'evidence.key');
    const keyring = createKeyring(freshKey(), path);
    writeKeyringFile(path, keyring);

    const mode = statSync(path).mode & 0o777;
    assert.equal(mode, 0o600, `key file mode was ${mode.toString(8)}`);

    const reloaded = loadKeyringFile(path);
    assert.equal(reloaded.active, keyring.active);
    assert.deepEqual([...reloaded.keys.keys()], [...keyring.keys.keys()]);

    assert.throws(
      () => writeKeyringFile(path, createKeyring(freshKey(), path)),
      (error: unknown) => {
        assert.ok(error instanceof EvidenceKeyError);
        assert.equal(error.code, 'keyfile_exists');
        assert.match(error.message, /refusing to overwrite/);
        return true;
      },
    );
    // The original file is untouched by the refusal.
    assert.equal(loadKeyringFile(path).active, keyring.active);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing key file says how to make one, and never invents a key', () => {
  const dir = tempDir();
  try {
    assert.throws(
      () => loadKeyring({ FISC_EVIDENCE_KEY_FILE: join(dir, 'absent.key') }),
      (error: unknown) => {
        assert.ok(error instanceof EvidenceKeyError);
        assert.equal(error.code, 'key_missing');
        assert.match(error.message, /pnpm keygen/);
        return true;
      },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a hand-edited keyring whose label does not match its key is refused', () => {
  const dir = tempDir();
  try {
    const path = join(dir, 'evidence.key');
    writeFileSync(
      path,
      JSON.stringify({ version: 1, active: 'k0000000000000000', keys: { k0000000000000000: keyA.toString('base64') } }),
    );
    assert.throws(
      () => loadKeyringFile(path),
      (error: unknown) => {
        assert.ok(error instanceof EvidenceKeyError);
        assert.equal(error.code, 'key_unreadable');
        assert.match(error.message, /edited by hand/);
        return true;
      },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('rotation: a record sealed under an old key stays readable, and reencrypt moves it forward', () => {
  const dir = tempDir();
  try {
    const path = join(dir, 'evidence.key');
    const first = createKeyring(keyA, path);
    writeKeyringFile(path, first);

    const db = openDatabase(join(dir, 'rot.sqlite'));
    const store = new EvidenceStore(db, first);
    const context = { obligationId: '1', decision: 'allow', note: 'rotation fixture' };
    store.put({ settlementDigest: `0x${'aa'.repeat(32)}`, context, source: 'test' });

    const before = db
      .prepare('SELECT key_id, context, ciphertext FROM evidence_contexts')
      .get() as { key_id: string; context: string | null; ciphertext: string };
    assert.equal(before.key_id, keyIdFor(keyA));
    assert.equal(before.context, null, 'the plaintext column is not written for a sealed record');
    assert.ok(before.ciphertext.length > 0);

    // Rotate: the new key becomes active, the old one stays in the keyring.
    const second = withKey(loadKeyringFile(path), keyB, path);
    rewriteKeyringFile(path, second);
    assert.equal(loadKeyringFile(path).active, keyIdFor(keyB));

    // Before re-encrypting, the record is still under the old key — and still readable, because
    // the record carries its key id and the keyring still holds that key.
    const stillOld = new EvidenceStore(db, loadKeyringFile(path)).get(`0x${'aa'.repeat(32)}`);
    assert.equal(stillOld.ok, true);
    assert.equal(stillOld.evidence!.keyId, keyIdFor(keyA));

    // A keyring that has forgotten the old key cannot read it, and says which key is missing.
    const newOnly = createKeyring(keyB);
    const orphaned = new EvidenceStore(db, newOnly).get(`0x${'aa'.repeat(32)}`);
    assert.equal(orphaned.ok, false);
    assert.equal(orphaned.code, 'key_unknown');
    assert.match(orphaned.reason!, new RegExp(keyIdFor(keyA)));

    // Re-encrypt seals it under the active key; now the new-key-only keyring can read it.
    const summary = new EvidenceStore(db, loadKeyringFile(path)).reencrypt(loadKeyringFile(path));
    assert.equal(summary.total, 1);
    assert.equal(summary.reencrypted, 1);
    assert.equal(summary.failures.length, 0);

    const afterRow = db.prepare('SELECT key_id FROM evidence_contexts').get() as { key_id: string };
    assert.equal(afterRow.key_id, keyIdFor(keyB));

    const after = new EvidenceStore(db, newOnly).get(`0x${'aa'.repeat(32)}`);
    assert.equal(after.ok, true);
    assert.deepEqual(after.evidence!.context, context);
    assert.equal(after.evidence!.contextHash, hashContext(context));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('reencrypt seals a row left in the pre-schema-6 plaintext form', () => {
  const dir = tempDir();
  try {
    const db = openDatabase(join(dir, 'legacy.sqlite'));
    const context = { obligationId: '7', decision: 'deny' };
    db.prepare(
      `INSERT INTO evidence_contexts(settlement_digest, context_hash, context, ciphertext, iv, tag, key_id, policy_version, source, stored_at)
       VALUES(?,?,?,NULL,NULL,NULL,NULL,'policy-v0','legacy',?)`,
    ).run(`0x${'bb'.repeat(32)}`, hashContext(context), JSON.stringify(context), new Date().toISOString());

    const keyring = createKeyring(keyA);
    const store = new EvidenceStore(db, keyring);

    // Readable as plaintext before reencrypt, and honest that it is not yet sealed.
    const legacy = store.get(`0x${'bb'.repeat(32)}`);
    assert.equal(legacy.ok, true);
    assert.equal(legacy.evidence!.keyId, null);

    const summary = store.reencrypt(keyring);
    assert.equal(summary.reencrypted, 1);

    const sealed = store.get(`0x${'bb'.repeat(32)}`);
    assert.equal(sealed.ok, true);
    assert.equal(sealed.evidence!.keyId, keyIdFor(keyA));
    assert.deepEqual(sealed.evidence!.context, context);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the stored document is verified after decryption, so a mismatch is refused not served', () => {
  const dir = tempDir();
  try {
    const db = openDatabase(join(dir, 'verify.sqlite'));
    const keyring = createKeyring(keyA);
    const store = new EvidenceStore(db, keyring);
    const digest = `0x${'cc'.repeat(32)}`;
    const context = { obligationId: '1', decision: 'allow' };
    store.put({ settlementDigest: digest, context });

    // A commitment the record does not reproduce is refused, and says which comparison failed.
    const wrongCommitment = store.get(digest, `0x${'11'.repeat(32)}`);
    assert.equal(wrongCommitment.ok, false);
    assert.equal(wrongCommitment.code, 'commitment_mismatch');

    // Editing the stored hash breaks the AAD binding, so the record will not decrypt at all:
    // the tamper is caught by authentication before the hash comparison is even reached.
    db.prepare('UPDATE evidence_contexts SET context_hash = ? WHERE settlement_digest = ?').run(
      `0x${'22'.repeat(32)}`,
      digest,
    );
    const tampered = store.get(digest);
    assert.equal(tampered.ok, false);
    assert.equal(tampered.code, 'decrypt_failed');
    assert.equal(tampered.evidence, undefined, 'a refused read returns no document at all');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the key file on disk contains no plaintext record and no token', () => {
  const dir = tempDir();
  try {
    const path = join(dir, 'evidence.key');
    writeKeyringFile(path, createKeyring(freshKey(), path));
    const body = JSON.parse(readFileSync(path, 'utf8')) as { active: string; keys: Record<string, string> };
    assert.equal(typeof body.active, 'string');
    const values = Object.values(body.keys);
    assert.equal(values.length, 1);
    assert.equal(Buffer.from(values[0]!, 'base64').length, 32);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a schema-5 database migrates without losing a record, and reencrypt seals it', () => {
  const dir = tempDir();
  try {
    const path = join(dir, 'v5.sqlite');
    const raw = new DatabaseSync(path);
    raw.exec(`
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE evidence_contexts (
        settlement_digest TEXT PRIMARY KEY, context_hash TEXT NOT NULL, context TEXT NOT NULL,
        policy_version TEXT, source TEXT NOT NULL, stored_at TEXT NOT NULL);
      INSERT INTO meta VALUES('schema_version','5');
    `);
    const context = { obligationId: '1', decision: 'allow' };
    const digest = `0x${'ab'.repeat(32)}`;
    raw
      .prepare('INSERT INTO evidence_contexts VALUES(?,?,?,?,?,?)')
      .run(digest, hashContext(context), JSON.stringify(context), 'policy-v0', 'legacy', new Date().toISOString());
    raw.close();

    const db = openDatabase(path);
    const version = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string };
    assert.equal(version.value, String(SCHEMA_VERSION));

    const keyring = createKeyring(keyA);
    const store = new EvidenceStore(db, keyring);
    assert.equal(store.get(digest).ok, true, 'a record written under schema 5 must still be readable');
    assert.equal(store.reencrypt(keyring).reencrypted, 1);
    const sealed = store.get(digest);
    assert.equal(sealed.evidence!.keyId, keyIdFor(keyA));
    assert.deepEqual(sealed.evidence!.context, context);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
