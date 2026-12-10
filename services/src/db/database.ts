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
  } else if (Number(row.value) !== SCHEMA_VERSION) {
    throw new Error(
      `projection schema is version ${row.value}, this build expects ${SCHEMA_VERSION}; reindex into a fresh file`,
    );
  }
  return db;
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
