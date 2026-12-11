import { DatabaseSync } from 'node:sqlite';
import { DDL, SCHEMA_VERSION } from './schema.ts';

/**
 * `node:sqlite` gives us a real relational store with no native build, which is the whole
 * reason it is used here: a `better-sqlite3` install would put a compiler in the deploy path
 * of a testnet demo.
 */
export type Db = DatabaseSync;

export function openDatabase(path: string): Db {
  const db = new DatabaseSync(path);
  db.exec(DDL);
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get('schema_version') as
    | { value: string }
    | undefined;
  if (!row) {
    db.prepare('INSERT INTO meta(key, value) VALUES(?, ?)').run('schema_version', String(SCHEMA_VERSION));
    return db;
  }

  const version = Number(row.value);
  if (version !== SCHEMA_VERSION) {
    const migrated = migrate(db, version);
    if (!migrated) {
      throw new Error(
        `projection schema is version ${row.value}, this build expects ${SCHEMA_VERSION}; reindex into a fresh file`,
      );
    }
  }
  return db;
}

/**
 * Forward migrations that lose nothing. A schema change that cannot preserve the rows already
 * stored is not migrated here — it throws and asks for a reindex, because a silent downgrade of
 * an audit trail is worse than a loud failure.
 */
function migrate(db: Db, from: number): boolean {
  if (from === 5) {
    // Schema 6 seals evidence at rest. Existing rows keep their plaintext in `context`;
    // `pnpm reencrypt` seals them, so nothing written under schema 5 becomes unreadable.
    db.exec(`
      CREATE TABLE evidence_contexts_v6 (
        settlement_digest TEXT PRIMARY KEY,
        context_hash      TEXT NOT NULL,
        context           TEXT,
        ciphertext        TEXT,
        iv                TEXT,
        tag               TEXT,
        key_id            TEXT,
        policy_version    TEXT,
        source            TEXT NOT NULL,
        stored_at         TEXT NOT NULL
      );
      INSERT INTO evidence_contexts_v6(settlement_digest, context_hash, context, policy_version, source, stored_at)
        SELECT settlement_digest, context_hash, context, policy_version, source, stored_at FROM evidence_contexts;
      DROP TABLE evidence_contexts;
      ALTER TABLE evidence_contexts_v6 RENAME TO evidence_contexts;
      CREATE TABLE IF NOT EXISTS api_keys (
        key_id     TEXT PRIMARY KEY,
        label      TEXT,
        role       TEXT NOT NULL,
        companies  TEXT NOT NULL,
        address    TEXT,
        token_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        revoked_at TEXT
      );
      UPDATE meta SET value = '${SCHEMA_VERSION}' WHERE key = 'schema_version';
    `);
    return true;
  }
  if (from === 6 || from === 7) {
    // Schema 7 adds the v4 acquisition projection, schema 8 the schedule and governance-version
    // projections. The tables are created by DDL on open, so the version is all that needs
    // recording — but a cursor written by the older build cannot be trusted to have folded
    // events that build could not name. Dropping it makes the next `pnpm index` re-read from the
    // deployment block and rebuild every projection in place, which is why this file opens and
    // repairs itself instead of silently serving tables that will never fill.
    db.prepare('UPDATE meta SET value = ? WHERE key = ?').run(String(SCHEMA_VERSION), 'schema_version');
    db.prepare('DELETE FROM meta WHERE key = ?').run('cursor');
    return true;
  }
  return false;
}

/**
 * One transaction per block batch. A crash mid-batch rolls the whole batch back, so the
 * cursor can never claim a block whose events did not land.
 */
export function inTransaction<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function all<T>(db: Db, sql: string, ...params: unknown[]): T[] {
  return db.prepare(sql).all(...(params as never[])) as T[];
}

export function one<T>(db: Db, sql: string, ...params: unknown[]): T | undefined {
  return db.prepare(sql).get(...(params as never[])) as T | undefined;
}
