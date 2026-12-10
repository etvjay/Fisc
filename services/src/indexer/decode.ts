import { decodeEventLog, toEventSelector } from 'viem';
import type { Address, Hex } from '../domain/types.ts';
import {
  V1_EVENT_DEFINITIONS,
  V2_EVENT_DEFINITIONS,
  V3_EVENT_DEFINITIONS,
  V4_EVENT_DEFINITIONS,
  type EventDefinition,
} from '../abi/events.ts';
import type { RpcLog } from '../chain/rpc.ts';

/**
 * Turning a log into a named event.
 *
 * The ABI table is indexed by topic0 and the emitting address is checked against the
 * contract the event is declared on. A log whose address does not belong to the contract
 * that declares the event is not decoded against it: two deployments of the same contract
 * in one database would otherwise blend into one company list.
 *
 * A log that matches nothing is returned as `unrecognized` and stored raw. That is the
 * honest outcome for a v2 event whose signature has not landed yet — dropped is not an
 * option, and guessed is worse.
 */

export interface DecodedLog {
  readonly kind: 'decoded';
  readonly name: string;
  readonly contract: string;
  readonly address: Address;
  readonly topic0: Hex;
  readonly args: Record<string, unknown>;
  readonly blockNumber: number;
  readonly blockHash: Hex;
  readonly transactionHash: Hex;
  readonly transactionIndex: number;
  readonly logIndex: number;
  readonly companyId: string | null;
}

export interface UndecodedLog {
  readonly kind: 'unrecognized';
  readonly name: null;
  readonly contract: string | null;
  readonly address: Address;
  readonly topic0: Hex;
  readonly blockNumber: number;
  readonly blockHash: Hex;
  readonly transactionHash: Hex;
  readonly transactionIndex: number;
  readonly logIndex: number;
}

export type DecodeResult = DecodedLog | UndecodedLog;

export interface DecoderConfig {
  /** Lowercased contract address -> label, from the deployment manifest. */
  readonly contractByAddress: ReadonlyMap<string, string>;
  readonly includeV2: boolean;
  /** v3 adds events; a v3 deployment needs both this and includeV2 for the v2 set it inherits. */
  readonly includeV3?: boolean;
  /** v4 adds the AcquisitionManager set; a v4 deployment needs V2 and V3 as well. */
  readonly includeV4?: boolean;
}

interface Registered {
  readonly definition: EventDefinition;
  readonly topic: string;
}

export function createDecoder(config: DecoderConfig) {
  const byTopic = new Map<string, Registered[]>();
  const definitions = [
    ...V1_EVENT_DEFINITIONS,
    ...(config.includeV2 ? V2_EVENT_DEFINITIONS : []),
    ...(config.includeV3 ? V3_EVENT_DEFINITIONS : []),
    ...(config.includeV4 ? V4_EVENT_DEFINITIONS : []),
  ];
  for (const definition of definitions) {
    const topic = toEventSelector(definition.abi).toLowerCase();
    const bucket = byTopic.get(topic) ?? [];
    bucket.push({ definition, topic });
    byTopic.set(topic, bucket);
  }

  return function decode(log: RpcLog): DecodeResult {
    const topic0 = (log.topics[0] ?? '0x') as Hex;
    const candidates = byTopic.get(topic0.toLowerCase());
    const label = config.contractByAddress.get(log.address.toLowerCase());
    const byAddress = candidates?.find((candidate) => candidate.definition.contract === label);
    // v1 deploys an `ExecutionModule` and a `CompanyTreasury` per company, so their addresses
    // are learned from events and are not in the deployment manifest. A topic0 that maps to
    // exactly one signature is unambiguous however the address was discovered; an ambiguous
    // topic with no address match is left unrecognised rather than guessed.
    const match = byAddress ?? (candidates?.length === 1 ? candidates[0] : undefined);

    if (!match) {
      return {
        kind: 'unrecognized',
        name: null,
        contract: label ?? null,
        address: log.address,
        topic0,
        blockNumber: Number.parseInt(log.blockNumber, 16),
        blockHash: log.blockHash,
        transactionHash: log.transactionHash,
        transactionIndex: Number.parseInt(log.transactionIndex, 16),
        logIndex: Number.parseInt(log.logIndex, 16),
      };
    }

    const decoded = decodeEventLog({
      abi: [match.definition.abi],
      data: log.data,
      topics: log.topics as [Hex, ...Hex[]],
      strict: true,
    });

    const args = (decoded.args ?? {}) as unknown as Record<string, unknown>;
    return {
      kind: 'decoded',
      name: match.definition.name,
      contract: label ?? match.definition.contract,
      address: log.address,
      topic0,
      args,
      blockNumber: Number.parseInt(log.blockNumber, 16),
      blockHash: log.blockHash,
      transactionHash: log.transactionHash,
      transactionIndex: Number.parseInt(log.transactionIndex, 16),
      logIndex: Number.parseInt(log.logIndex, 16),
      companyId: args['companyId'] === undefined ? null : String(args['companyId']),
    };
  };
}
