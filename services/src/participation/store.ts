import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { verifyDistribution } from './calc.ts';
import type { DistributionRecord } from './types.ts';

/**
 * An append-only ledger of distribution records, one JSON object per line.
 *
 * Records are immutable by construction: a record carries the hash of its own body, and this
 * store refuses to append one whose hash does not verify. Reading re-verifies, so a ledger that
 * was edited by hand says so instead of returning a plausible number.
 */
export class DistributionLedger {
  readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  append(record: DistributionRecord): void {
    if (!verifyDistribution(record)) {
      throw new Error(`distribution ${record.hash} does not verify; refusing to persist it`);
    }
    if (this.read(record.hash) !== null) return;
    mkdirSync(dirname(this.path), { recursive: true });
    appendFileSync(this.path, `${JSON.stringify(record)}\n`, 'utf8');
  }

  read(hash: string): DistributionRecord | null {
    for (const record of this.all()) if (record.hash === hash) return record;
    return null;
  }

  all(): DistributionRecord[] {
    if (!existsSync(this.path)) return [];
    const lines = readFileSync(this.path, 'utf8').split('\n').filter((line) => line.trim() !== '');
    return lines.map((line, index) => {
      const record = JSON.parse(line) as DistributionRecord;
      if (!verifyDistribution(record)) {
        throw new Error(`${this.path}:${index + 1} does not verify — the record was altered after it was written`);
      }
      return record;
    });
  }

  /** The most recent record for a company, or null. */
  latestFor(companyId: bigint): DistributionRecord | null {
    const matches = this.all().filter((record) => record.companyId === companyId.toString());
    return matches.at(-1) ?? null;
  }
}
