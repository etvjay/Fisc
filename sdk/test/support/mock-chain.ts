/**
 * A JSON-RPC stand-in that answers `eth_call` and `eth_getLogs` out of real ABI items.
 *
 * It exists so the client tests exercise the same encode/decode path a live chain would:
 * a handler returns a JavaScript value, the mock encodes it with the function's ABI outputs,
 * and the client decodes it back. A wrapper that passes the wrong number of arguments, or a
 * decoder that reads the wrong tuple position, fails here rather than in production.
 */
import {
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  toFunctionSelector,
  type Abi,
  type AbiParameter,
  type Hex,
  type PublicClient,
} from 'viem';

import type { Deployment } from '../../src/deployment.ts';

type Handler = (args: readonly unknown[]) => unknown;
export type Handlers = Record<string, Handler>;

function tupleValue(param: AbiParameter, value: unknown): unknown {
  const components = (param as AbiParameter & { components?: readonly AbiParameter[] }).components;
  if (!components) return value;
  if (Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  return components.map((component, index) => tupleValue(component, record[component.name ?? ''] ?? (value as readonly unknown[])[index]));
}

export function encodeResult(outputs: readonly AbiParameter[], value: unknown): Hex {
  if (outputs.length === 0) return '0x';
  const values = outputs.map((output) => tupleValue(output, (value as Record<string, unknown>)?.[output.name ?? ''] ?? value));
  return encodeAbiParameters(outputs as AbiParameter[], values);
}

export interface MockLogInput {
  readonly address: Hex;
  readonly abi: Abi;
  readonly eventName: string;
  readonly args: Record<string, unknown>;
  readonly blockNumber?: bigint;
  readonly transactionHash?: Hex;
  readonly logIndex?: number;
}

export function encodeLog(input: MockLogInput): Record<string, unknown> {
  const event = input.abi.find(
    (item): item is Extract<Abi[number], { type: 'event' }> => item.type === 'event' && item.name === input.eventName,
  );
  if (!event) throw new Error(`no event ${input.eventName}`);
  const topics = encodeEventTopics({ abi: input.abi, eventName: input.eventName, args: input.args });
  const nonIndexed = event.inputs.filter((i) => !i.indexed);
  const data = encodeAbiParameters(
    nonIndexed as AbiParameter[],
    nonIndexed.map((i) => tupleValue(i, input.args[i.name ?? ''])),
  );
  return {
    address: input.address,
    topics,
    data,
    blockNumber: `0x${(input.blockNumber ?? 0n).toString(16)}`,
    blockHash: `0x${'11'.repeat(32)}`,
    transactionHash: input.transactionHash ?? `0x${'22'.repeat(32)}`,
    transactionIndex: '0x0',
    logIndex: `0x${(input.logIndex ?? 0).toString(16)}`,
    removed: false,
  };
}

export interface MockChainOptions {
  readonly deployment: Deployment;
  /** Address of each contract the test exercises, keyed by its ABI name. */
  readonly addresses: Record<string, Hex>;
  readonly abis: Record<string, Abi>;
  readonly handlers: Handlers;
  readonly logs?: readonly Record<string, unknown>[];
}

export function createMockClient(options: MockChainOptions): PublicClient {
  const byAddress = new Map<string, { name: string; abi: Abi }>();
  for (const [name, address] of Object.entries(options.addresses)) {
    const abi = options.abis[name];
    if (!abi) throw new Error(`mock-chain: no ABI for ${name}`);
    byAddress.set(address.toLowerCase(), { name, abi });
  }

  const transport = custom({
    async request({ method, params }: { method: string; params?: unknown }) {
      const list = (params ?? []) as unknown[];
      if (method === 'eth_chainId') return `0x${options.deployment.chainId.toString(16)}`;
      if (method === 'eth_blockNumber') return '0x1';
      if (method === 'eth_getLogs') return options.logs ?? [];

      if (method === 'eth_call') {
        const call = list[0] as { to: string; data: Hex };
        const target = byAddress.get(call.to.toLowerCase());
        if (!target) throw new Error(`mock-chain: no contract at ${call.to}`);
        const decoded = decodeFunctionData({ abi: target.abi, data: call.data });
        const key = `${target.name}.${String(decoded.functionName)}`;
        const handler = options.handlers[key];
        if (!handler) throw new Error(`mock-chain: no handler for ${key}`);
        const item = target.abi.find(
          (entry): entry is Extract<Abi[number], { type: 'function' }> =>
            entry.type === 'function' &&
            entry.name === decoded.functionName &&
            toFunctionSelector(entry) === call.data.slice(0, 10),
        );
        if (!item) throw new Error(`mock-chain: selector does not match ${key}`);
        const outputs = (item.outputs ?? []) as readonly AbiParameter[];
        return encodeResult(outputs, handler(decoded.args ?? []));
      }

      throw new Error(`mock-chain: unsupported ${method}`);
    },
  });

  return createPublicClient({
    chain: {
      id: options.deployment.chainId,
      name: options.deployment.network,
      nativeCurrency: { name: 'QDay', symbol: 'QDAY', decimals: 18 },
      rpcUrls: { default: { http: [options.deployment.rpcUrl] } },
    },
    transport,
  }) as PublicClient;
}
