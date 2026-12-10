import type { Address, Asset } from '../domain/types.ts';

/**
 * Aevum testnet (chain 44005) deployment, mirrored from `deployments/aevum-testnet-v4.json`
 * — the live twelve-contract set — for company 1, "Northstar Labs". The record is the source
 * of every address here; the runtime reads company 1 on chain at load time and this object
 * only says where to read. The v3 record stays loadable through the SDK and the services, but
 * the runtime's live path is v4.
 *
 * The record's `scenario` section is empty until the live v4 run lands, so nothing about
 * mandate state or balances is asserted here beyond what the deploy record itself carries
 * (`controlVersion` 1, `governanceVersion` 1).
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
    readonly participantRegistry: Address;
    readonly participationRegistry: Address;
    readonly evidenceRegistry: Address;
    readonly executionModule: Address;
    readonly treasury: Address;
    /** v4 only: one platform-wide module, not a per-company manifest entry. */
    readonly acquisitionManager?: Address;
  };
  /**
   * Which contract ABI the read path hashes and decodes. v3 keeps v2's mandate shape and
   * extends the obligation record, so it is its own value rather than a v2 alias: decoding
   * a v3 obligation with the v2 tuple silently reads the wrong words.
   */
  readonly abiVersion: 'v1' | 'v2' | 'v3';
}

export const AEVUM_TESTNET: Deployment = {
  name: 'aevum-testnet-v4',
  chainId: 44005,
  rpcUrl: 'https://rpc-test.qday.info',
  explorerUrl: 'https://explorer-test.qday.info',
  companyId: 1n,
  companyName: 'Northstar Labs',
  controller: '0xA7e2a4303BcA63eb1eD4098Ee2B1F0953b252051',
  tUSD8: '0x456569838f1d43009A91ebA4263147Afd7233483',
  contracts: {
    companyFactory: '0x7C625782C3e722594CFE22Aade17DEbD94273Da8',
    companyNft: '0xB08E88BebE19486705CBA5e6C90F4a090aB41759',
    companyRegistry: '0x00f84DBC83D072f1E2B9BBe5d46A0Cadb2bbB177',
    agentIdentity: '0xd9D96e569ddAe812ADCdbF3Ab6912A9258cB58d7',
    appointmentRegistry: '0xe21A2616fed22183ab6b9224dBF06De39f9B9f68',
    mandateRegistry: '0xD0f2719f40cc516Da692606B2A3f46f4fC8E5963',
    obligationManager: '0x9217a8d8bfeB9f9Cc6959BA9CDce28366B1e4f0f',
    participantRegistry: '0x1607e1f625Bd75d2BF4b2a88156a972FC32b9C73',
    participationRegistry: '0xc08e4E84a35f3BE87112DD25c706CB2cDe72A1F8',
    evidenceRegistry: '0xfdC89d7ACA4dAc179520Af951016D6986CAe6CC9',
    executionModule: '0xCA83c3360Eb0AfC04572f0D88DF73273b7542a3c',
    treasury: '0xb15e771BEdfb3770b1eb41d25f1CE02557E4d1B7',
    acquisitionManager: '0x736314CbbfDfaE89869Fdf8837992835fb4b7B75',
  },
  abiVersion: 'v3',
};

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
