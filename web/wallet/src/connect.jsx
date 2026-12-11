import React, { useState } from 'react';
import { useAccount, useBalance, useDisconnect, useSwitchChain } from 'wagmi';
import { useConnectModal } from '@rainbow-me/rainbowkit';
import { formatUnits } from 'viem';
import { chain, chainParams, hasProvider, walletConnectEnabled } from './config.js';

const short = (a) => (a ? a.slice(0, 6) + '…' + a.slice(-4) : '');

function CopyChip({ text, label }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="fw-copy mono"
      title={'Copy ' + text}
      onClick={() => {
        navigator.clipboard?.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1400);
      }}
    >
      {label || text}
      <span className="fw-copy-state">{copied ? 'copied' : ''}</span>
    </button>
  );
}

/* The one place that knows how a browser wallet becomes a signer on QDay Aevum.
 *
 * Four states, all rendered: no wallet installed, wallet disconnected, connected on the wrong chain,
 * connected on the right chain. A wrong chain is never hidden behind a disabled button — it says
 * which chain the wallet is on and offers the switch, adding the chain to the wallet when the wallet
 * does not know it yet.
 */
export function ConnectPanel() {
  const { address, isConnected, chainId, connector } = useAccount();
  const { openConnectModal } = useConnectModal();
  const { disconnect } = useDisconnect();
  const { switchChainAsync } = useSwitchChain();
  const { data: balance } = useBalance({ address, query: { enabled: Boolean(address) } });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const wrongChain = isConnected && chainId !== chain.id;

  async function switchToAevum() {
    setError(null);
    setBusy(true);
    try {
      await switchChainAsync({ chainId: chain.id });
    } catch (first) {
      try {
        const provider = await connector?.getProvider?.();
        await provider?.request({ method: 'wallet_addEthereumChain', params: [chainParams()] });
        await switchChainAsync({ chainId: chain.id });
      } catch (second) {
        setError(second?.shortMessage || second?.message || 'The wallet refused the switch.');
      }
    } finally {
      setBusy(false);
    }
  }

  if (!isConnected) {
    return (
      <div className="fw-panel" aria-label="Wallet">
        <div className="fw-panel-title">Signer</div>
        <button type="button" className="fw-primary" onClick={openConnectModal}>
          Connect wallet
        </button>
        <p className="fw-note">
          {hasProvider()
            ? 'No signer is connected. The console below reads the chain without one.'
            : 'No browser wallet is installed. The console below reads the chain without one.'}
        </p>
        {!walletConnectEnabled && hasProvider() === false && (
          <p className="fw-note">Install a browser wallet, then reload this page.</p>
        )}
      </div>
    );
  }

  return (
    <div className="fw-panel" aria-label="Wallet">
      <div className="fw-panel-title">Signer</div>
      <div className="fw-account">
        <span className="fw-dot" aria-hidden="true" />
        <span className="mono">{short(address)}</span>
        {balance && <span className="fw-balance">{Number(formatUnits(balance.value, balance.decimals)).toFixed(4)} {balance.symbol}</span>}
      </div>
      {wrongChain ? (
        <div className="fw-wrong" role="status">
          <b>Wrong network.</b> This wallet is on chain {chainId ?? 'unknown'}; the console signs only on {chain.name} ({chain.id}).
          <button type="button" className="fw-secondary" onClick={switchToAevum} disabled={busy}>
            {busy ? 'Switching…' : `Switch to ${chain.name}`}
          </button>
          {error && <span className="fw-hint">If the wallet does not know the chain yet, the same button adds it first.</span>}
          {error && <span className="fw-error">{error}</span>}
        </div>
      ) : (
        <div className="fw-ok">{chain.name} · {chain.id}</div>
      )}
      <div className="fw-row">
        <a className="fw-link" href="#/create">Create a company →</a>
        <button type="button" className="fw-quiet" onClick={() => disconnect()}>Disconnect</button>
      </div>
    </div>
  );
}

export { CopyChip, short };
