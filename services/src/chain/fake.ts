import type { Address, Hex } from '../domain/types.ts';
import type { ChainRpc, LogFilter, RpcBlockHeader, RpcLog } from './rpc.ts';
import { hex } from './rpc.ts';

/**
 * A chain small enough to reason about and complete enough to catch lies.
 *
 * It enforces the platform's 1,000-block `eth_getLogs` cap the same way the real RPC does
 * — a request above it throws. A fake that accepted any range would let a broken indexer
 * pass, which is exactly the failure this suite exists to prevent.
 *
 * `reorg` replaces blocks from a height with a different hash and re-emits their logs,
 * so a test can prove the indexer notices a hash mismatch and re-reads.
 */

export interface FakeBlock {
  readonly number: number;
  readonly hash: Hex;
  readonly parentHash: Hex;
  readonly timestamp: number;
  readonly logs: readonly RpcLog[];
}

export interface FakeChainOptions {
  readonly chainId?: number;
  readonly maxLogRange?: number;
  /** What `eth_call` returns. Used to stand in for `evidenceOf`, `balanceOf`, and friends. */
  readonly callResult?: string;
  /** Make every `eth_call` revert, as it does for a function a deployment does not implement. */
  readonly revertCalls?: boolean;
}

export class FakeChain implements ChainRpc {
  private blocks: FakeBlock[];
  private readonly chainIdValue: number;
  private readonly maxLogRange: number;
  private readonly callResult: string;
  private readonly revertCalls: boolean;
  public calls: { method: string; from?: number; to?: number }[] = [];

  constructor(blocks: readonly FakeBlock[], options: FakeChainOptions = {}) {
    this.blocks = [...blocks].sort((a, b) => a.number - b.number);
    this.chainIdValue = options.chainId ?? 44005;
    this.maxLogRange = options.maxLogRange ?? 1000;
    this.callResult = options.callResult ?? '0x';
    this.revertCalls = options.revertCalls ?? false;
  }

  get head(): number {
    return this.blocks.length === 0 ? 0 : this.blocks[this.blocks.length - 1]!.number;
  }

  async chainId(): Promise<number> {
    return this.chainIdValue;
  }

  async blockNumber(): Promise<number> {
    return this.head;
  }

  async getLogs(filter: LogFilter): Promise<RpcLog[]> {
    this.calls.push({ method: 'eth_getLogs', from: filter.fromBlock, to: filter.toBlock });
    if (filter.toBlock - filter.fromBlock + 1 > this.maxLogRange) {
      throw new Error(`block range too large, max range: ${this.maxLogRange}`);
    }
    const addresses = filter.address?.map((a) => a.toLowerCase());
    const out: RpcLog[] = [];
    for (const block of this.blocks) {
      if (block.number < filter.fromBlock || block.number > filter.toBlock) continue;
      for (const log of block.logs) {
        if (addresses && addresses.length > 0 && !addresses.includes(log.address.toLowerCase())) continue;
        out.push(log);
      }
    }
    return out;
  }

  async getBlockHeader(blockNumber: number): Promise<RpcBlockHeader | null> {
    const block = this.blocks.find((b) => b.number === blockNumber);
    if (!block) return null;
    return { number: hex(block.number), hash: block.hash, parentHash: block.parentHash, timestamp: hex(block.timestamp) };
  }

  async getBalance(_address: Address, blockNumber: number): Promise<bigint> {
    return BigInt(blockNumber);
  }

  async call(_to: Address, _data: Hex, _blockNumber: number): Promise<Hex> {
    if (this.revertCalls) throw new Error('execution reverted');
    return this.callResult as Hex;
  }

  /**
   * Replace every block from `fromBlock` upward with new blocks whose hashes differ, so
   * the stored cursor hash no longer matches. Logs in the new blocks are passed in.
   */
  reorg(fromBlock: number, replacement: readonly Omit<FakeBlock, 'parentHash'>[], parentHash: Hex): void {
    const kept = this.blocks.filter((b) => b.number < fromBlock);
    const rebuilt: FakeBlock[] = [];
    let previous = parentHash;
    for (const block of replacement) {
      const entry: FakeBlock = { ...block, parentHash: previous };
      rebuilt.push(entry);
      previous = block.hash;
    }
    this.blocks = [...kept, ...rebuilt].sort((a, b) => a.number - b.number);
  }

  /** Largest range ever requested, for asserting the cap is respected. */
  get widestRangeRequested(): number {
    return this.calls
      .filter((c) => c.method === 'eth_getLogs' && c.from !== undefined && c.to !== undefined)
      .reduce((max, c) => Math.max(max, (c.to ?? 0) - (c.from ?? 0) + 1), 0);
  }
}

export function makeBlock(
  number: number,
  hashSeed: string,
  timestamp: number,
  logs: readonly RpcLog[] = [],
  parentHash?: Hex,
): FakeBlock {
  return {
    number,
    hash: hashOf(`block-${number}-${hashSeed}`),
    parentHash: parentHash ?? hashOf(`block-${number - 1}-${hashSeed}`),
    timestamp,
    logs,
  };
}

export function hashOf(seed: string): Hex {
  let h = 0n;
  for (const char of seed) h = (h * 131n + BigInt(char.charCodeAt(0))) % (1n << 256n);
  return `0x${h.toString(16).padStart(64, '0')}` as Hex;
}

export function makeLog(input: {
  address: Address;
  topics: readonly Hex[];
  data?: Hex;
  blockNumber: number;
  blockHash: Hex;
  transactionHash: Hex;
  logIndex: number;
  transactionIndex?: number;
}): RpcLog {
  return {
    address: input.address,
    topics: input.topics,
    data: input.data ?? '0x',
    blockNumber: hex(input.blockNumber),
    blockHash: input.blockHash,
    transactionHash: input.transactionHash,
    transactionIndex: hex(input.transactionIndex ?? 0),
    logIndex: hex(input.logIndex),
    removed: false,
  };
}
