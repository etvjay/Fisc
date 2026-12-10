import { fileURLToPath } from 'node:url';
import { createPublicClient, http, type Abi } from 'viem';
import { loadDeployment } from '../config.ts';
import type { Address, Hex } from '../domain/types.ts';
import type { AssetRef } from './types.ts';
import { kindOf, statusOf, type ChainInstrument } from './terms.ts';

/**
 * The two reads the calculation needs from `ParticipationRegistry`, and nothing else.
 *
 * The full ABI ships with `sdk/`; this package deliberately carries only the fragment it
 * calls, so the indexer's dependency surface stays small. `instrumentsOf` is the company's
 * instrument list and `instrumentOf` is one instrument — no scan, no guess.
 */
export const PARTICIPATION_READ_ABI = [
  {
    type: 'function',
    name: 'instrumentsOf',
    stateMutability: 'view',
    inputs: [{ name: 'companyId', type: 'uint256' }],
    outputs: [{ name: '', type: 'uint256[]' }],
  },
  {
    type: 'function',
    name: 'instrumentOf',
    stateMutability: 'view',
    inputs: [{ name: 'instrumentId', type: 'uint256' }],
    outputs: [
      {
        name: '',
        type: 'tuple',
        components: [
          { name: 'instrumentId', type: 'uint256' },
          { name: 'companyId', type: 'uint256' },
          { name: 'participantId', type: 'uint256' },
          { name: 'participant', type: 'address' },
          { name: 'kind', type: 'uint8' },
          { name: 'termsHash', type: 'bytes32' },
          { name: 'effectiveFrom', type: 'uint64' },
          { name: 'effectiveUntil', type: 'uint64' },
          { name: 'status', type: 'uint8' },
          { name: 'accruedAmount', type: 'uint256' },
          { name: 'version', type: 'uint256' },
        ],
      },
    ],
  },
] as const satisfies Abi;

export const V4_DEPLOYMENT_PATH = fileURLToPath(
  new URL('../../../deployments/aevum-testnet-v4.json', import.meta.url),
);

/** The previous record, still loadable by path. */
export const V3_DEPLOYMENT_PATH = fileURLToPath(
  new URL('../../../deployments/aevum-testnet-v3.json', import.meta.url),
);

export interface ParticipationDeployment {
  readonly chainId: number;
  readonly participation: Address;
  readonly participants: Address;
  readonly asset: AssetRef;
}

/**
 * Reads a deployment record through the same parser the indexer and the API use, so a
 * capitalised key (`ParticipationRegistry`) and a record that carries `tusd8` rather than
 * `settlementAsset` both resolve. The previous revision read `contracts.participation` and
 * `contracts.participants` — short keys no record has ever carried — so it answered
 * `undefined` on v3 and would have on v4 alike.
 */
export function loadParticipationDeployment(path: string = V4_DEPLOYMENT_PATH): ParticipationDeployment {
  const deployment = loadDeployment(path);
  const participation = deployment.contracts.ParticipationRegistry;
  const participants = deployment.contracts.ParticipantRegistry;
  if (!participation || !participants) {
    throw new Error(
      `deployment ${path} has no ParticipationRegistry/ParticipantRegistry address; ` +
        'participation reads need both, and neither is guessed',
    );
  }
  const asset = deployment.assets[0];
  if (!asset) {
    throw new Error(`deployment ${path} carries no settlement asset; participation amounts need its decimals`);
  }
  return {
    chainId: deployment.chainId,
    participation,
    participants,
    asset: {
      symbol: asset.symbol,
      address: asset.address,
      decimals: asset.decimals,
    },
  };
}

export interface ReadInstrumentsOptions {
  readonly rpcUrl: string;
  readonly participation?: Address;
  readonly companyId: bigint;
  readonly deploymentPath?: string;
}

export async function readInstruments(options: ReadInstrumentsOptions): Promise<ChainInstrument[]> {
  const deployment = loadParticipationDeployment(options.deploymentPath);
  const client = createPublicClient({
    transport: http(options.rpcUrl),
    chain: {
      id: deployment.chainId,
      name: 'aevum',
      nativeCurrency: { name: 'QDay', symbol: 'QDAY', decimals: 18 },
      rpcUrls: { default: { http: [options.rpcUrl] } },
    },
  });
  const address = options.participation ?? deployment.participation;

  const ids = (await client.readContract({
    address,
    abi: PARTICIPATION_READ_ABI,
    functionName: 'instrumentsOf',
    args: [options.companyId],
  })) as readonly bigint[];

  const instruments = await Promise.all(
    ids.map(async (instrumentId) => {
      const raw = (await client.readContract({
        address,
        abi: PARTICIPATION_READ_ABI,
        functionName: 'instrumentOf',
        args: [instrumentId],
      })) as unknown as {
        participant: Address;
        kind: number;
        termsHash: Hex;
        effectiveFrom: bigint;
        effectiveUntil: bigint;
        status: number;
      };
      return {
        instrumentId,
        participant: raw.participant,
        kind: kindOf(Number(raw.kind)),
        status: statusOf(Number(raw.status)),
        effectiveFrom: BigInt(raw.effectiveFrom),
        effectiveUntil: BigInt(raw.effectiveUntil),
        termsHash: raw.termsHash,
      } satisfies ChainInstrument;
    }),
  );

  return instruments;
}
