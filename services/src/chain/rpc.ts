import type { Address, Hex } from '../domain/types.ts';

/**
 * A deliberately small JSON-RPC surface.
 *
 * It is hand-rolled rather than imported from a client library for one reason: the log
 * range rule is a property of this platform and has to be visible in the code that obeys
 * it, not buried inside a transport default. `MAX_LOG_RANGE` is the platform's cap; the
 * reader refuses to ask for more and splits the work instead.
 */

export const MAX_LOG_RANGE = 1_000;

export interface RpcLog {
  readonly address: Address;
  readonly topics: readonly Hex[];
  readonly data: Hex;
  readonly blockNumber: Hex;
  readonly blockHash: Hex;
  readonly transactionHash: Hex;
  readonly transactionIndex: Hex;
  readonly logIndex: Hex;
  readonly removed: boolean;
}

export interface RpcBlockHeader {
  readonly number: Hex;
  readonly hash: Hex;
  readonly parentHash: Hex;
  readonly timestamp: Hex;
}

export interface LogFilter {
  readonly address?: readonly Address[];
  readonly topics?: readonly (Hex | readonly Hex[] | null)[];
  readonly fromBlock: number;
  readonly toBlock: number;
}

export interface ChainRpc {
  chainId(): Promise<number>;
  blockNumber(): Promise<number>;
  getLogs(filter: LogFilter): Promise<RpcLog[]>;
  getBlockHeader(blockNumber: number): Promise<RpcBlockHeader | null>;
  getBalance(address: Address, blockNumber: number): Promise<bigint>;
  call(to: Address, data: Hex, blockNumber: number): Promise<Hex>;
}

export class RpcError extends Error {
  readonly method: string;
  readonly code: number | undefined;

  constructor(method: string, code: number | undefined, message: string) {
    super(`${method}: ${message}`);
    this.name = 'RpcError';
    this.method = method;
    this.code = code;
  }
}

interface JsonRpcResponse {
  readonly result?: unknown;
  readonly error?: { readonly code?: number; readonly message?: string };
}

export function httpRpc(url: string): ChainRpc {
  let nextId = 1;

  async function request<T>(method: string, params: unknown[]): Promise<T> {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
    });
    if (!response.ok) throw new RpcError(method, response.status, `HTTP ${response.status}`);
    const body = (await response.json()) as JsonRpcResponse;
    if (body.error) throw new RpcError(method, body.error.code, body.error.message ?? 'unknown error');
    return body.result as T;
  }

  return {
    async chainId() {
      return Number(await request<string>('eth_chainId', []));
    },
    async blockNumber() {
      return Number.parseInt(await request<string>('eth_blockNumber', []), 16);
    },
    async getLogs(filter) {
      if (filter.toBlock - filter.fromBlock + 1 > MAX_LOG_RANGE) {
        throw new Error(
          `log range ${filter.fromBlock}..${filter.toBlock} exceeds the platform cap of ${MAX_LOG_RANGE}; call readLogsRange`,
        );
      }
      const params: Record<string, unknown> = {
        fromBlock: hex(filter.fromBlock),
        toBlock: hex(filter.toBlock),
      };
      if (filter.address && filter.address.length > 0) params['address'] = filter.address;
      if (filter.topics && filter.topics.length > 0) params['topics'] = filter.topics;
      return request<RpcLog[]>('eth_getLogs', [params]);
    },
    async getBlockHeader(blockNumber) {
      return request<RpcBlockHeader | null>('eth_getBlockByNumber', [hex(blockNumber), false]);
    },
    async getBalance(address, blockNumber) {
      return BigInt(await request<string>('eth_getBalance', [address, hex(blockNumber)]));
    },
    async call(to, data, blockNumber) {
      return request<Hex>('eth_call', [{ to, data }, hex(blockNumber)]);
    },
  };
}

export function hex(value: number): Hex {
  return `0x${value.toString(16)}`;
}

export function toNumber(value: Hex): number {
  return Number.parseInt(value, 16);
}

/**
 * Read a range of logs by splitting it into windows the platform accepts. Returns the logs
 * in ascending (block, logIndex) order, which is the order projections must fold them in.
 */
export async function readLogsRange(
  rpc: ChainRpc,
  filter: Omit<LogFilter, 'fromBlock' | 'toBlock'>,
  fromBlock: number,
  toBlock: number,
): Promise<RpcLog[]> {
  const out: RpcLog[] = [];
  for (let start = fromBlock; start <= toBlock; start += MAX_LOG_RANGE) {
    const end = Math.min(start + MAX_LOG_RANGE - 1, toBlock);
    const batch = await rpc.getLogs({ ...filter, fromBlock: start, toBlock: end });
    out.push(...batch);
  }
  out.sort((a, b) => {
    const block = toNumber(a.blockNumber) - toNumber(b.blockNumber);
    return block !== 0 ? block : toNumber(a.logIndex) - toNumber(b.logIndex);
  });
  return out;
}
