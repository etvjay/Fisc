import type { Address, Asset } from '../domain/types.ts';

/**
 * Aevum testnet (chain 44005) deployment, read from `deployments/aevum-testnet-v3.json`
 * and re-checked against the chain: `treasuryOf(1)` and `executionModuleOf(1)` resolve to
 * the addresses below, `controlVersion(1)` reads 3, the treasury holds 0.1 tUSD8, and
 * mandate 1 is Revoked. That revocation is the exhibit, not a failure: this company can
 * no longer pay anything, which is what the revocation demonstrates.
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
  };
  /**
   * Which contract ABI the read path hashes and decodes. v3 keeps v2's mandate shape and
   * extends the obligation record, so it is its own value rather than a v2 alias: decoding
   * a v3 obligation with the v2 tuple silently reads the wrong words.
   */
  readonly abiVersion: 'v1' | 'v2' | 'v3';
}

export const AEVUM_TESTNET: Deployment = {
  name: 'aevum-testnet-v3',
  chainId: 44005,
  rpcUrl: 'https://rpc-test.qday.info',
  explorerUrl: 'https://explorer-test.qday.info',
  companyId: 1n,
  companyName: 'Northstar Founder',
  controller: '0xA7e2a4303BcA63eb1eD4098Ee2B1F0953b252051',
  tUSD8: '0x456569838f1d43009A91ebA4263147Afd7233483',
  contracts: {
    companyFactory: '0x483Cc84E16c6F242eA248eABe367AEA249E80f7B',
    companyNft: '0x1165EB2bEbDCD072a52d54d375bF31338123Aa2f',
    companyRegistry: '0xdfBcC5d088f7345A3903744943D2221071Db763E',
    agentIdentity: '0x54FBe2Dc52e49BF946F0b57ca921130a144687ef',
    appointmentRegistry: '0xC3690A1c1Cc00b657015aAEa7fDDFE9Fd84ad57b',
    mandateRegistry: '0x6e54eE3c0C9Cb080c0A3b338bE0055Fa7368a95a',
    obligationManager: '0x9f5f6e3cc4367003cD3ac73BcF80aEf3726E3A60',
    participantRegistry: '0x68F30e9cF41002fFbCb8a59B52e03521A7A349DC',
    participationRegistry: '0x75FB8ce5D7Aec4e38C01a638952a757b86498330',
    evidenceRegistry: '0xAc893d3E3bCa9469821fCA56F2d9FC69dE2302B8',
    executionModule: '0x4beb61cFE1aFc20037E8ec2693f1422323c96d8c',
    treasury: '0xC6391E7268E46e9dce1830931f655eE74a4b2487',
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
