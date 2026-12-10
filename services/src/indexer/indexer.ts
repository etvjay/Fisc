import type { Db } from '../db/database.ts';
import { inTransaction, one } from '../db/database.ts';
import type { Address, Hex } from '../domain/types.ts';
import type { ChainRpc, RpcLog } from '../chain/rpc.ts';
import { MAX_LOG_RANGE, readLogsRange, toNumber } from '../chain/rpc.ts';
import { createDecoder, type DecodedLog, type DecodeResult } from './decode.ts';
import { applyEvent, rewind, type ProjectContext } from './project.ts';

/**
 * The financial indexer.
 *
 * Three properties are the whole point, and each is tested:
 *
 * 1. **Log ranges never exceed the platform cap.** `readLogsRange` splits by
 *    `MAX_LOG_RANGE`; `getLogs` refuses anything wider. There is no code path that asks
 *    for more than 1,000 blocks.
 * 2. **The cursor records a block hash, not just a number.** On every resume the stored
 *    hash is compared with the chain's hash for that height. A mismatch means the chain
 *    reorganised under us, so the indexer rewinds to the last block whose hash still
 *    matches and re-reads forward. Nothing above the rewind point can survive.
 * 3. **A block is only marked processed inside the same transaction that wrote its
 *    events.** A crash between the two would otherwise leave a cursor that skips events.
 */

export interface IndexerConfig {
  readonly rpc: ChainRpc;
  readonly db: Db;
  readonly deployBlock: number;
  /**
   * Deployment-level addresses: the factory, registries and the contracts deployed once.
   * Passing the deploy-block filter these are the only addresses known before any event is
   * read, because the factory deploys a treasury and an execution module *per company*.
   */
  readonly addresses: readonly Address[];
  readonly contractByAddress: ReadonlyMap<string, string>;
  readonly includeV2?: boolean;
  readonly includeV3?: boolean;
  readonly includeV4?: boolean;
  /**
   * Optional cap on how far back a reorg is detected. Unset walks back to the deploy
   * block, which is the only setting that cannot silently accept a deep reorg: a cap of N
   * means a reorg deeper than N is mistaken for a quiet chain and false finality survives.
   */
  readonly finalityDepth?: number;
}

export interface IndexProgress {
  readonly fromBlock: number;
  readonly toBlock: number;
  readonly headBlock: number;
  readonly eventsApplied: number;
  readonly unrecognized: number;
  readonly reorgRewinds: number;
  readonly cursor: CursorState | null;
}

export interface CursorState {
  readonly blockNumber: number;
  readonly blockHash: Hex;
  readonly blockTimestamp: number;
}

export class FinancialIndexer {
  private readonly config: IndexerConfig;
  private readonly decode: (log: RpcLog) => DecodeResult;
  private readonly treasuryToCompany = new Map<string, string>();
  /**
   * Per-company contracts, discovered from events rather than the manifest. v1 deploys a
   * `CompanyTreasury` and an `ExecutionModule` for every company, and only company 1's
   * appear in `deployments/aevum-testnet.json`. A `PaymentSettled` is emitted by a
   * company's own module and a `PaymentExecuted` by its own treasury, so filtering only by
   * manifest addresses would silently drop every settlement after the first company's.
   */
  private readonly discovered = new Set<string>();
  private readonly maxRange: number;

  constructor(config: IndexerConfig) {
    this.config = config;
    this.maxRange = MAX_LOG_RANGE;
    this.decode = createDecoder({
      contractByAddress: config.contractByAddress,
      includeV2: config.includeV2 ?? false,
      includeV3: config.includeV3 ?? false,
      includeV4: config.includeV4 ?? false,
    });
    this.loadTreasuryMap();
  }

  private get db(): Db {
    return this.config.db;
  }

  private loadTreasuryMap(): void {
    const rows = this.db
      .prepare('SELECT company_id, treasury, execution_module FROM companies')
      .all() as { company_id: string; treasury: string | null; execution_module: string | null }[];
    for (const row of rows) {
      if (row.treasury) {
        this.treasuryToCompany.set(row.treasury.toLowerCase(), row.company_id);
        this.discovered.add(row.treasury.toLowerCase());
      }
      if (row.execution_module) this.discovered.add(row.execution_module.toLowerCase());
    }
  }

  get cursor(): CursorState | null {
    const row = one<{ value: string }>(this.db, 'SELECT value FROM meta WHERE key = ?', 'cursor');
    if (!row) return null;
    const parsed = JSON.parse(row.value) as CursorState;
    return parsed;
  }

  private setCursor(state: CursorState): void {
    this.db
      .prepare('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run('cursor', JSON.stringify(state));
  }

  /**
   * Backfill and catch up. Returns once the cursor reaches `toBlock`.
   *
   * `fromBlock` defaults to the cursor, then to the deployment's first block — never 0,
   * because scanning from genesis on a chain with a 1,000-block cap is thousands of empty
   * requests for events that cannot exist before the factory was deployed.
   */
  async run(options: { toBlock?: number; fromBlock?: number; onProgress?: (p: IndexProgress) => void } = {}): Promise<IndexProgress> {
    const head = options.toBlock ?? (await this.config.rpc.blockNumber());
    let start: number;
    let reorgRewinds = 0;

    const cursor = this.cursor;
    if (options.fromBlock !== undefined) {
      start = options.fromBlock;
    } else if (cursor) {
      const rewound = await this.verifyCursor();
      start = rewound;
      if (rewound <= cursor.blockNumber) reorgRewinds = rewound < cursor.blockNumber ? 1 : 0;
    } else {
      start = this.config.deployBlock;
    }

    let eventsApplied = 0;
    let unrecognized = 0;

    for (let from = start; from <= head; from += this.maxRange) {
      const to = Math.min(from + this.maxRange - 1, head);
      let logs: RpcLog[] = [];
      let headers = new Map<number, { hash: Hex; parentHash: Hex; timestamp: number }>();
      let decodedInChunk = 0;
      let unrecognizedInChunk = 0;

      // A chunk can create a company and then, in the same range, carry a settlement from
      // that company's own module — an address that was not in the watch set when the range
      // was read. So a chunk is re-read whenever its processing discovered a new contract,
      // until the watch set stops growing. Bounded by the number of companies in the chunk.
      for (let attempt = 0; attempt < 8; attempt++) {
        const watched = this.addressesToWatch();
        const watchedBefore = watched.length;
        logs = await readLogsRange(this.config.rpc, { address: watched }, from, to);
        headers = await this.headersFor(logs, from, to);
        const applied = this.applyRange(logs, headers, from, to);
        decodedInChunk = applied.decoded;
        unrecognizedInChunk = applied.unrecognized;
        if (this.addressesToWatch().length === watchedBefore) break;
      }

      eventsApplied += decodedInChunk;
      unrecognized += unrecognizedInChunk;
      options.onProgress?.({
        fromBlock: start,
        toBlock: to,
        headBlock: head,
        eventsApplied,
        unrecognized,
        reorgRewinds,
        cursor: this.cursor,
      });
    }

    return {
      fromBlock: start,
      toBlock: head,
      headBlock: head,
      eventsApplied,
      unrecognized,
      reorgRewinds,
      cursor: this.cursor,
    };
  }

  /**
   * Manifest addresses plus every per-company contract discovered so far.
   *
   * The set grows as companies are created, which is why a backfill that starts at the
   * deploy block picks up company 2's own module and treasury from the block that created
   * them. A contract cannot emit an event before it exists, so growing the watch set
   * forward in time cannot miss a past event for an address that did not exist yet.
   */
  private addressesToWatch(): Address[] {
    const out = new Map<string, Address>();
    for (const address of this.config.addresses) out.set(address.toLowerCase(), address);
    for (const address of this.discovered) out.set(address, address as Address);
    return [...out.values()];
  }

  /** Learn a per-company contract address as its company is created. */
  private discoverFrom(event: DecodedLog): void {
    const treasury = event.args['treasury'];
    const module = event.args['executionModule'];
    if (typeof treasury === 'string') this.discovered.add(treasury.toLowerCase());
    if (typeof module === 'string') this.discovered.add(module.toLowerCase());
  }

  /**
   * Confirm the cursor still points at a canonical block. Returns the block to resume
   * from: cursor+1 when the hash matches, or the height of the last matching block +1
   * after rewinding. Every block above the rewind point is deleted with its projections.
   */
  async verifyCursor(): Promise<number> {
    const cursor = this.cursor;
    if (!cursor) return this.config.deployBlock;

    const floor = Math.max(
      this.config.deployBlock,
      this.config.finalityDepth === undefined ? this.config.deployBlock : cursor.blockNumber - this.config.finalityDepth,
    );
    for (let height = cursor.blockNumber; height >= floor; height--) {
      const stored = one<{ hash: string }>(this.db, 'SELECT hash FROM indexed_blocks WHERE number = ?', height);
      if (!stored) continue;
      const chain = await this.config.rpc.getBlockHeader(height);
      if (chain && chain.hash.toLowerCase() === stored.hash.toLowerCase()) {
        if (height === cursor.blockNumber) return height + 1;
        // Reorg: everything above `height` is stale.
        inTransaction(this.db, () => {
          rewind(this.db, height + 1);
          this.setCursor({
            blockNumber: height,
            blockHash: stored.hash as Hex,
            blockTimestamp: 0,
          });
        });
        return height + 1;
      }
    }
    // No block in the window matches. Rewind to the deployment block and start over.
    const restart = this.config.deployBlock;
    inTransaction(this.db, () => {
      rewind(this.db, restart);
      this.db.prepare('DELETE FROM meta WHERE key = ?').run('cursor');
    });
    return restart;
  }

  private async headersFor(logs: readonly RpcLog[], from: number, to: number): Promise<Map<number, { hash: Hex; parentHash: Hex; timestamp: number }>> {
    const numbers = new Set<number>();
    for (const log of logs) numbers.add(toNumber(log.blockNumber));
    // The range's last block is recorded even when it emits nothing, so the next resume
    // has a hash to verify. That is what makes finality checkable across quiet stretches.
    numbers.add(to);
    const headers = new Map<number, { hash: Hex; parentHash: Hex; timestamp: number }>();
    for (const number of numbers) {
      const header = await this.config.rpc.getBlockHeader(number);
      if (header) {
        headers.set(number, {
          hash: header.hash,
          parentHash: header.parentHash,
          timestamp: Number.parseInt(header.timestamp, 16),
        });
      }
    }
    return headers;
  }

  private applyRange(
    logs: readonly RpcLog[],
    headers: Map<number, { hash: Hex; parentHash: Hex; timestamp: number }>,
    from: number,
    to: number,
  ): { decoded: number; unrecognized: number } {
    const context: ProjectContext = { db: this.db, treasuryToCompany: this.treasuryToCompany };
    let decodedCount = 0;
    let unrecognized = 0;

    inTransaction(this.db, () => {
      // Rewind the window before folding it, so a replayed range cannot double-apply.
      rewind(this.db, from);

      for (const log of logs) {
        const decoded = this.decode(log);
        const blockNumber = decoded.blockNumber;
        // The header hash is the one verified against the chain; a provider that echoes a
        // stale hash inside the log must not be able to write it into the projection.
        const header = headers.get(blockNumber);
        const event: typeof decoded =
          header === undefined ? decoded : { ...decoded, blockHash: header.hash };
        const blockHash = event.blockHash;
        const blockTimestamp = header?.timestamp ?? 0;

        this.db
          .prepare(
            `INSERT INTO chain_events(block_number, log_index, block_hash, tx_hash, tx_index, address,
                                      contract, topic0, event_name, company_id, args, removed)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
             ON CONFLICT(block_number, log_index) DO UPDATE SET
               block_hash = excluded.block_hash, event_name = excluded.event_name,
               args = excluded.args, company_id = excluded.company_id, removed = excluded.removed`,
          )
          .run(
            blockNumber,
            event.logIndex,
            blockHash,
            event.transactionHash,
            event.transactionIndex,
            event.address,
            event.contract,
            event.topic0,
            event.name,
            event.kind === 'decoded' ? event.companyId : null,
            event.kind === 'decoded' ? JSON.stringify(event.args, bigintReplacer) : null,
            log.removed ? 1 : 0,
          );

        if (event.kind === 'decoded') {
          applyEvent(context, event, blockTimestamp);
          if (event.name === 'CompanyCreated' || event.name === 'ManifestAttached' || event.name === 'CompanyRegistered') {
            this.discoverFrom(event);
          }
          decodedCount++;
        } else {
          unrecognized++;
        }
      }

      for (const [number, header] of headers) {
        this.db
          .prepare(
            `INSERT INTO indexed_blocks(number, hash, parent_hash, timestamp, processed_at)
             VALUES(?,?,?,?,?)
             ON CONFLICT(number) DO UPDATE SET hash = excluded.hash, parent_hash = excluded.parent_hash,
               timestamp = excluded.timestamp, processed_at = excluded.processed_at`,
          )
          .run(number, header.hash, header.parentHash, header.timestamp, new Date().toISOString());
      }

      const last = headers.get(to);
      if (last) {
        this.setCursor({ blockNumber: to, blockHash: last.hash, blockTimestamp: last.timestamp });
      }
    });

    return { decoded: decodedCount, unrecognized };
  }

}

export function bigintReplacer(_key: string, value: unknown): unknown {
  return typeof value === 'bigint' ? value.toString() : value;
}
