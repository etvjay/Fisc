import type { Address, Asset } from '../domain/types.ts';

/**
 * Aevum testnet (chain 44005) deployment, as handed over and independently
 * re-checked by the Captain: all nine contracts have runtime code, `treasuryOf(1)`
 * and `executionModuleOf(1)` resolve to the addresses below, `controlVersion(1)`
 * reads 2, and the treasury holds 5.0 tUSD8.
 *
 * These are public onchain addresses. Nothing here is a secret, and nothing here
 * authorises a payment — the mandate and the execution key do that.
 */
export interface Deployment {
  readonly name: string;
  readonly chainId: number;
  readonly rpcUrl: string;
  readonly explorerUrl: string;
  readonly companyId: bigint;
  readonly companyName: string;
  readonly controller: Address;
  readonly tUSD8: Address;
  readonly contracts: {
    readonly companyFactory: Address;
    readonly companyNft: Address;
    readonly companyRegistry: Address;
    readonly agentIdentity: Address;
    readonly appointmentRegistry: Address;
    readonly mandateRegistry: Address;
    readonly obligationManager: Address;
    readonly executionModule: Address;
    readonly treasury: Address;
  };
}

export const AEVUM_TESTNET: Deployment = {
  name: 'aevum-testnet',
  chainId: 44005,
  rpcUrl: 'https://rpc-test.qday.info',
  explorerUrl: 'https://explorer-test.qday.info',
  companyId: 1n,
  companyName: 'Northstar Labs',
  controller: '0x001c53d03b30014d40bEB873E391307993c16BEd',
  tUSD8: '0x456569838f1d43009A91ebA4263147Afd7233483',
  contracts: {
    companyFactory: '0x92AdB0a7a3914b9e659d32b476025d98057Ef758',
    companyNft: '0x913b7530Cd1aC27E2A3046572762476CeE4347A5',
    companyRegistry: '0xd16813c2E6fdd4b8d068123ad580C2125171dDE7',
    agentIdentity: '0xB1729B2d4e1feCDfde616ffD0a02F83932B86744',
    appointmentRegistry: '0x665AA37f188674bF8238b3a9399c9702a1174C2C',
    mandateRegistry: '0x4ea8f85094764a5a0460aC08BB7d1EA5ce05754a',
    obligationManager: '0xd6e1d62389d7599f3B54fE6A2B0EC9F694e6ce3e',
    executionModule: '0xBe87768E818EF642A615150FD2f5D6F64b2a3f2e',
    treasury: '0x830efE27a5ebF614de6E189e448cF60712A955EE',
  },
};

/**
 * Observed onchain, 2026-12-10 ~14:45 UTC — not assumed:
 *   treasury balance 4.0 tUSD8 (5.0 was funded, obligation 1 already settled 1.0)
 *   mandate 1: per-tx 1.0, daily 5.0, monthly 5.0, version 1, active-or-revoked
 *   obligation 1 settled 1.0 · obligation 2 approved 2.0 · both to the same payee
 *
 * So the §16 shape at this size is: pay 1.0, attempt 2.0 and be refused by the
 * per-transaction cap, leaving the treasury at 3.0. That is the only money the
 * demo may move, and only with an execution key.
 */
export const AEVUM_DEMO = {
  treasury: 4_000_000n,
  perTxCap: 1_000_000n,
  dailyCap: 5_000_000n,
  monthlyCap: 5_000_000n,
  pay: 1_000_000n,
  blocked: 2_000_000n,
} as const;

export function explorerTx(deployment: Deployment, hash: string): string {
  return `${deployment.explorerUrl}/tx/${hash}`;
}

export function explorerAddress(deployment: Deployment, address: string): string {
  return `${deployment.explorerUrl}/address/${address}`;
}

/** tUSD8 on Aevum: a FiatTokenV2 proxy with 6 decimals. */
export const AEVUM_TUSD8: Asset = {
  address: AEVUM_TESTNET.tUSD8,
  symbol: 'tUSD8',
  decimals: 6,
};

export const AEVUM_ASSET_REGISTRY: ReadonlyMap<Address, Asset> = new Map([
  [AEVUM_TESTNET.tUSD8.toLowerCase() as Address, AEVUM_TUSD8],
]);
