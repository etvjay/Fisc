import React, { useEffect, useState } from 'react';
import { useAccount, usePublicClient, useWriteContract } from 'wagmi';
import { parseEventLogs } from 'viem';
import CompanyFactoryAbi from '../../../sdk/src/abi/CompanyFactory.json';
import CompanyNFTAbi from '../../../sdk/src/abi/CompanyNFT.json';
import { addresses, chain } from './config.js';
import { CopyChip, short } from './connect.jsx';
import { createStore } from './store.js';
import { companyUrl } from './link.js';

/* Form state lives outside React on purpose.
 *
 * The console re-renders its screen container when the chain read, the API probe and the settlement
 * attempts land, which replaces the node this component is mounted in. Component state would be lost
 * mid-transaction — the transaction would still be sent and mined, and the page would forget it was
 * waiting. This store is the page's memory for the one write that matters, so a remount after a
 * re-render resumes exactly where the reader left off.
 */
const store = createStore({ name: '', stage: 'idle', hash: null, result: null, error: null });

/* Create your company.
 *
 * One transaction: `CompanyFactory.createCompany(name, controller)` mints the soulbound identity NFT to
 * the connected address, registers the company, initialises governance, deploys the per-company
 * execution module and treasury, and writes the manifest. The screen reads the resulting
 * `CompanyCreated` log out of the receipt rather than assuming the ids, then reads the company name
 * and owner back from the NFT contract — the chain's answer, not ours.
 */
function Result({ r, onOpen }) {
  return (
    <div className="fw-result" role="status">
      <div className="fw-result-head">
        <span className="fw-tick" aria-hidden="true">✓</span>
        Company {r.companyId} created
      </div>
      <dl className="fw-kv">
        <dt>companyId</dt><dd className="mono">{r.companyId}</dd>
        <dt>tokenId</dt><dd className="mono">{r.tokenId}</dd>
        <dt>name onchain</dt><dd>{r.name}</dd>
        <dt>treasury</dt><dd><CopyChip text={r.treasury} /></dd>
        <dt>execution module</dt><dd><CopyChip text={r.executionModule} /></dd>
        <dt>NFT owner</dt><dd className="mono">{r.owner}</dd>
        <dt>transaction</dt>
        <dd className="mono">
          {r.explorer
            ? <a className="fw-link" href={r.explorer + '/tx/' + r.hash} target="_blank" rel="noopener">{r.hash.slice(0, 12)}…{r.hash.slice(-8)}</a>
            : r.hash}
        </dd>
      </dl>
      <div className="fw-row">
        <button type="button" className="fw-primary" onClick={onOpen}>Open company {r.companyId} →</button>
      </div>
    </div>
  );
}

export function CreateCompany() {
  const { address, isConnected, chainId } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();
  const [s, setS] = useState(store.get());
  useEffect(() => store.subscribe(setS), []);
  const set = store.set;

  const wrongChain = isConnected && chainId !== chain.id;
  const closed = !isConnected || wrongChain || !addresses.factory;
  const busy = s.stage === 'signing' || s.stage === 'mining';
  const done = s.result !== null;

  function openCompany(id) {
    location.href = companyUrl(location.href, id);
  }

  async function submit(e) {
    e.preventDefault();
    const trimmed = store.get().name.trim();
    if (!trimmed || !address) return;
    set({ error: null, result: null, stage: 'signing' });
    try {
      const tx = await writeContractAsync({
        address: addresses.factory,
        abi: CompanyFactoryAbi,
        functionName: 'createCompany',
        args: [trimmed, address],
      });
      set({ hash: tx, stage: 'mining' });
      const receipt = await publicClient.waitForTransactionReceipt({ hash: tx });
      if (receipt.status !== 'success') throw new Error('The transaction was mined but reverted.');

      const [log] = parseEventLogs({ abi: CompanyFactoryAbi, eventName: 'CompanyCreated', logs: receipt.logs });
      if (!log) throw new Error('The receipt carried no CompanyCreated event, so the new ids are unknown.');
      const { companyId, tokenId, treasury, executionModule } = log.args;

      const [onchainName, owner] = await Promise.all([
        publicClient.readContract({ address: addresses.nft, abi: CompanyNFTAbi, functionName: 'companyName', args: [tokenId] }),
        publicClient.readContract({ address: addresses.nft, abi: CompanyNFTAbi, functionName: 'ownerOf', args: [tokenId] }),
      ]);

      set({
        stage: 'done',
        result: {
          companyId: companyId.toString(),
          tokenId: tokenId.toString(),
          name: onchainName,
          treasury,
          executionModule,
          owner,
          hash: tx,
          explorer: window.FISC?.explorer || null,
        },
      });
    } catch (err) {
      set({ stage: 'error', error: err?.shortMessage || err?.message || String(err) });
    }
  }

  return (
    <div className="fw-screen">
      <h1>Create your company</h1>
      <p className="fw-lede">
        One transaction mints the company's soulbound identity token to your address, registers the company,
        deploys its treasury and execution module, and writes the module manifest. The company id is permanent.
      </p>

      {!isConnected && (
        <div className="fw-callout">
          <b>No signer.</b> Connect a wallet in the sidebar to create a company. The screens on the left keep reading the chain without one.
        </div>
      )}
      {isConnected && wrongChain && (
        <div className="fw-callout bad">
          <b>Wrong network.</b> Your wallet is on chain {chainId}; creation is signed on {chain.name} ({chain.id}). Use the switch in the sidebar.
        </div>
      )}
      {isConnected && !addresses.factory && (
        <div className="fw-callout bad">
          <b>No factory in this deployment.</b> <span className="mono">web/js/config.js</span> has no CompanyFactory address, so there is nothing to call.
        </div>
      )}

      <form className="fw-form" onSubmit={submit}>
        <label className="fw-label" htmlFor="fw-name">Company name</label>
        <input
          id="fw-name"
          className="fw-input"
          value={s.name}
          onChange={(e) => set({ name: e.target.value })}
          maxLength={64}
          placeholder="e.g. Kestrel Works"
          disabled={busy || done}
          autoComplete="off"
        />
        <p className="fw-hint">Stored on the identity NFT as <span className="mono">companyName(tokenId)</span>. It is not a legal name and the contract does not enforce uniqueness.</p>

        <label className="fw-label">Controller</label>
        <div className="fw-readonly mono">{address || 'connect a wallet'}</div>
        <p className="fw-hint">The connected address. It owns the NFT and is the only address that can appoint agents, issue mandates and enrol participants.</p>

        <div className="fw-row">
          <button type="submit" className="fw-primary" disabled={closed || busy || !s.name.trim() || done}>
            {s.stage === 'signing' ? 'Confirm in wallet…' : s.stage === 'mining' ? 'Mining…' : 'Create company'}
          </button>
          {s.hash && (
            <span className="fw-hint mono">
              {window.FISC?.explorer
                ? <a className="fw-link" href={window.FISC.explorer + '/tx/' + s.hash} target="_blank" rel="noopener">{short(s.hash)}</a>
                : short(s.hash)}
            </span>
          )}
        </div>
      </form>

      {s.stage === 'mining' && (
        <div className="fw-callout" role="status">
          <b>Waiting for the receipt.</b> The factory deploys two contracts in this transaction; the ids appear here only after the chain reports them.
        </div>
      )}
      {s.error && <div className="fw-callout bad" role="alert"><b>Not created.</b> {s.error}</div>}
      {s.result && <Result r={s.result} onOpen={() => openCompany(s.result.companyId)} />}

      <p className="fw-hint">
        The identity token is non-transferable by construction: <span className="mono">CompanyNFT</span> reverts every
        transfer with <span className="mono">CompanyNFTTransferDisabled</span>. There is no send action anywhere in this console.
      </p>
    </div>
  );
}
