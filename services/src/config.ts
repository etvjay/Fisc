import { readFileSync } from 'node:fs';
import type { Address } from './domain/types.ts';

/**
 * Everything a deployment needs to be indexed, read from `deployments/<network>.json`.
 *
 * No address is written in code: v2 is a fresh deployment the Captain runs, and a
 * second deployment must be a config change, not an edit. The v1 deployment file is
 * the one this repository ships so the indexer can be proven against the live chain.
 */

export interface AssetConfig {
  readonly address: Address;
  readonly symbol: string;
  readonly decimals: number;
}

export interface ContractSet {
  readonly CompanyFactory?: Address;
  readonly CompanyNFT?: Address;
  readonly CompanyRegistry?: Address;
  readonly CompanyGovernance?: Address;
  readonly CompanyTreasury?: Address;
  readonly ExecutionModule?: Address;
  readonly AgentIdentity?: Address;
  readonly AppointmentRegistry?: Address;
  readonly MandateRegistry?: Address;
  readonly ObligationManager?: Address;
  readonly ParticipationRegistry?: Address;
  readonly ParticipantRegistry?: Address;
  readonly EvidenceRegistry?: Address;
  /**
   * v4 only: one platform-wide change-of-control module, not a per-company manifest entry.
   * Absent on v1–v3, where nothing emitted from it can exist.
   */
  readonly AcquisitionManager?: Address;
}

export interface DeploymentConfig {
  readonly chainId: number;
  readonly network: string;
  readonly rpc: string;
  readonly explorer?: string;
  readonly deployBlock: number;
  readonly assets: readonly AssetConfig[];
  readonly contracts: ContractSet;
}

/** The shape of `deployments/aevum-testnet.json`, which v1 already ships. */
interface RawDeploymentFile {
  readonly chainId: number;
  readonly network: string;
  readonly rpc: string;
  readonly explorer?: string;
  readonly deployBlock: number;
  readonly tusd8?: string;
  readonly tusd8Decimals?: number;
  readonly contracts: Record<string, string | undefined>;
}

export function parseDeployment(raw: RawDeploymentFile): DeploymentConfig {
  const assets: AssetConfig[] = [];
  if (raw.tusd8) {
    assets.push({
      address: raw.tusd8 as Address,
      symbol: 'tUSD8',
      decimals: raw.tusd8Decimals ?? 6,
    });
  }
  return {
    chainId: raw.chainId,
    network: raw.network,
    rpc: raw.rpc,
    deployBlock: raw.deployBlock,
    ...(raw.explorer === undefined ? {} : { explorer: raw.explorer }),
    assets,
    contracts: pickContracts(raw.contracts),
  };
}

const CONTRACT_KEYS: readonly (keyof ContractSet)[] = [
  'CompanyFactory',
  'CompanyNFT',
  'CompanyRegistry',
  'CompanyGovernance',
  'CompanyTreasury',
  'ExecutionModule',
  'AgentIdentity',
  'AppointmentRegistry',
  'MandateRegistry',
  'ObligationManager',
  'ParticipationRegistry',
  'ParticipantRegistry',
  'EvidenceRegistry',
  'AcquisitionManager',
];

/**
 * The deployment records have spelled the governance module two ways: `CompanyGovernance`
 * in v1–v3 and `FounderGovernance` from v2's set onward (the contract's own name). The
 * indexer keys events by the name it decodes them under, so both spellings resolve to the
 * one key here rather than producing a label no event definition matches.
 */
const CONTRACT_SOURCE_ALIASES: Partial<Record<keyof ContractSet, readonly string[]>> = {
  CompanyGovernance: ['CompanyGovernance', 'FounderGovernance'],
};

function pickContracts(source: Record<string, string | undefined>): ContractSet {
  const out: Record<string, Address> = {};
  for (const key of CONTRACT_KEYS) {
    for (const name of CONTRACT_SOURCE_ALIASES[key] ?? [key]) {
      const value = source[name];
      if (typeof value === 'string' && value.startsWith('0x')) {
        out[key] = value as Address;
        break;
      }
    }
  }
  return out as unknown as ContractSet;
}

export function loadDeployment(path: string): DeploymentConfig {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as RawDeploymentFile;
  return parseDeployment(raw);
}

/** Lowercased address to config key, for attributing a log to the contract that emitted it. */
export function addressIndex(contracts: ContractSet): Map<string, keyof ContractSet> {
  const index = new Map<string, keyof ContractSet>();
  for (const key of CONTRACT_KEYS) {
    const address = contracts[key];
    if (address) index.set(address.toLowerCase(), key);
  }
  return index;
}

export function assetByAddress(
  deployment: DeploymentConfig,
  address: string,
): AssetConfig | undefined {
  const lower = address.toLowerCase();
  return deployment.assets.find((a) => a.address.toLowerCase() === lower);
}

/**
 * A deployed treasury belongs to a company. v1 deploys one `CompanyTreasury` per company
 * and the treasury's `PaymentExecuted` event carries no company id, so the mapping comes
 * from the company's `ManifestAttached`/`CompanyCreated` record — never from a guess.
 */
export function deploymentAddresses(deployment: DeploymentConfig): readonly Address[] {
  const out: Address[] = [];
  for (const key of CONTRACT_KEYS) {
    const address = deployment.contracts[key];
    if (address) out.push(address);
  }
  return out;
}
