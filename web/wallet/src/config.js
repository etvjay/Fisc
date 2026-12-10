import { http, createConfig } from 'wagmi';
import { defineChain } from 'viem';
import { connectorsForWallets } from '@rainbow-me/rainbowkit';
import { injectedWallet, metaMaskWallet, coinbaseWallet, walletConnectWallet } from '@rainbow-me/rainbowkit/wallets';

/* Every deployment fact comes from `window.FISC`, which `web/js/config.js` has already loaded.
 * The wallet bundle adds no second address table: a company created here is created against the same
 * factory every read-only screen reads.
 */
export const F = window.FISC || {};

/* The explorer comes from contracts/script/config/chain.json via web/js/config.js. No invented URL:
 * with no explorer configured, links are omitted rather than guessed.
 */
export const explorerBase = F.explorer || null;

export const chain = defineChain({
  id: Number(F.chainId || 44005),
  name: 'QDay Aevum',
  nativeCurrency: { name: 'tQDAY', symbol: 'tQDAY', decimals: 18 },
  rpcUrls: { default: { http: [F.rpc || 'https://rpc-test.qday.info'] } },
  ...(explorerBase
    ? { blockExplorers: { default: { name: 'QDay Aevum explorer', url: explorerBase } } }
    : {}),
  testnet: true,
});

export const asset = {
  address: F.asset,
  symbol: 'tUSD8',
  decimals: 6,
};

/* WalletConnect needs a project id and a project id is a credential, so it is not in this bundle.
 * Set `window.FISC_WALLETCONNECT_PROJECT_ID` before this script loads to enable mobile wallets;
 * without it the modal offers the wallets the browser already has.
 */
const projectId = String(window.FISC_WALLETCONNECT_PROJECT_ID || '').trim();
export const walletConnectEnabled = projectId.length > 0;

const wallets = [
  { groupName: 'Installed', wallets: [injectedWallet, metaMaskWallet, coinbaseWallet] },
];
if (walletConnectEnabled) wallets.push({ groupName: 'Mobile', wallets: [walletConnectWallet] });

const connectors = connectorsForWallets(wallets, {
  appName: 'Fisc',
  projectId: projectId || 'fisc-browser-wallets-only',
});

export const wagmiConfig = createConfig({
  chains: [chain],
  connectors,
  transports: { [chain.id]: http(F.rpc || 'https://rpc-test.qday.info') },
  ssr: false,
});

export const addresses = {
  factory: F.contracts?.CompanyFactory,
  registry: F.contracts?.CompanyRegistry,
  nft: F.contracts?.CompanyNFT,
  agents: F.contracts?.AgentIdentity,
  appointments: F.contracts?.AppointmentRegistry,
  mandates: F.contracts?.MandateRegistry,
  participants: F.contracts?.ParticipantRegistry,
};

export function hasProvider() {
  return typeof window.ethereum !== 'undefined';
}

export function chainParams() {
  return {
    chainId: '0x' + chain.id.toString(16),
    chainName: chain.name,
    nativeCurrency: chain.nativeCurrency,
    rpcUrls: [chain.rpcUrls.default.http[0]],
    ...(explorerBase ? { blockExplorerUrls: [explorerBase] } : {}),
  };
}
