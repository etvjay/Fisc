/**
 * The deployment the SDK is built against.
 *
 * `deployments/aevum-testnet-v3.json` is the only place the v3 addresses live. This module
 * reads that file from the repository at load time — there is no second copy in the SDK, and
 * `test/deployment.test.ts` fails if an `0x…` literal appears in this package's source.
 *
 * The RPC endpoint is not an address and is not in the deployment file, so it is a constant
 * with an override. A different chain is a different deployment file, not an edited constant.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getAddress, isAddress } from 'viem';

import type { Address, Asset, ContractAddresses } from './types.ts';

export const V3_DEPLOYMENT_PATH = fileURLToPath(
  new URL('../../deployments/aevum-testnet-v3.json', import.meta.url),
);

/** Documented in the repository README as the Aevum testnet endpoint. */
export const DEFAULT_RPC_URL = 'https://rpc-test.qday.info';

export interface ProvisionedCompany {
  readonly companyId: bigint;
  readonly name: string;
  readonly controller: Address;
  readonly treasury: Address;
  readonly executionModule: Address;
}

export interface Deployment {
  readonly network: string;
  readonly chainId: number;
  readonly rpcUrl: string;
  readonly contracts: ContractAddresses;
  readonly asset: Asset;
  /** Companies the deployment script created, by id. Not a chain read; a convenience. */
  readonly companies: readonly ProvisionedCompany[];
}

interface RawDeployment {
  readonly network: string;
  readonly chainId: number;
  readonly contracts: Record<string, string>;
  readonly settlementAsset: { readonly symbol: string; readonly address: string; readonly decimals: number };
  readonly companies?: Record<string, { readonly name: string; readonly controller: string; readonly treasury: string; readonly executionModule: string }>;
}

/**
 * Both spellings the deployment file has used: the contract names it now carries
 * (`CompanyFactory`, `CompanyRegistry`, …) and the short aliases an earlier revision wrote
 * (`factory`, `registry`, …). The SDK resolves either, so renaming a key in the file is not
 * by itself a breaking change — and a key that exists under neither name still fails.
 */
export const CONTRACT_ALIASES: Record<keyof ContractAddresses, readonly string[]> = {
  factory: ['CompanyFactory', 'factory'],
  registry: ['CompanyRegistry', 'registry'],
  nft: ['CompanyNFT', 'nft'],
  governance: ['CompanyGovernance', 'governance'],
  agents: ['AgentIdentity', 'agents'],
  appointments: ['AppointmentRegistry', 'appointments'],
  mandates: ['MandateRegistry', 'mandates'],
  obligations: ['ObligationManager', 'obligations'],
  participants: ['ParticipantRegistry', 'participants'],
  participation: ['ParticipationRegistry', 'participation'],
  evidence: ['EvidenceRegistry', 'evidence'],
};

function addressOrThrow(value: string, label: string): Address {
  if (!isAddress(value, { strict: false })) throw new Error(`deployment: ${label} is not an address: ${value}`);
  return getAddress(value);
}

export function parseDeployment(raw: RawDeployment, rpcUrl: string = DEFAULT_RPC_URL): Deployment {
  const c = raw.contracts;
  const need = (key: keyof ContractAddresses): Address => {
    for (const name of CONTRACT_ALIASES[key]) {
      const value = c[name];
      if (value !== undefined) return addressOrThrow(value, `contracts.${name}`);
    }
    throw new Error(`deployment: contracts.${key} is missing (looked for ${CONTRACT_ALIASES[key].join(', ')})`);
  };

  const contracts: ContractAddresses = {
    factory: need('factory'),
    registry: need('registry'),
    nft: need('nft'),
    governance: need('governance'),
    agents: need('agents'),
    appointments: need('appointments'),
    mandates: need('mandates'),
    obligations: need('obligations'),
    participants: need('participants'),
    participation: need('participation'),
    evidence: need('evidence'),
  };

  const companies: ProvisionedCompany[] = Object.entries(raw.companies ?? {}).map(([id, company]) => ({
    companyId: BigInt(id),
    name: company.name,
    controller: addressOrThrow(company.controller, `companies.${id}.controller`),
    treasury: addressOrThrow(company.treasury, `companies.${id}.treasury`),
    executionModule: addressOrThrow(company.executionModule, `companies.${id}.executionModule`),
  }));

  return {
    network: raw.network,
    chainId: raw.chainId,
    rpcUrl,
    contracts,
    asset: {
      symbol: raw.settlementAsset.symbol,
      address: addressOrThrow(raw.settlementAsset.address, 'settlementAsset.address'),
      decimals: raw.settlementAsset.decimals,
    },
    companies,
  };
}

export function loadDeployment(options: { path?: string; rpcUrl?: string } = {}): Deployment {
  const path = options.path ?? process.env['FISC_DEPLOYMENT'] ?? V3_DEPLOYMENT_PATH;
  const raw = JSON.parse(readFileSync(path, 'utf8')) as RawDeployment;
  return parseDeployment(raw, options.rpcUrl ?? process.env['FISC_RPC_URL'] ?? DEFAULT_RPC_URL);
}
