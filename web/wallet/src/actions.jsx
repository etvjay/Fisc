import React, { useCallback, useEffect, useState } from 'react';
import { useAccount, usePublicClient, useWriteContract } from 'wagmi';
import { formatUnits, isAddress, parseEventLogs } from 'viem';
import CompanyRegistryAbi from '../../../sdk/src/abi/CompanyRegistry.json';
import CompanyNFTAbi from '../../../sdk/src/abi/CompanyNFT.json';
import AgentIdentityAbi from '../../../sdk/src/abi/AgentIdentity.json';
import AppointmentRegistryAbi from '../../../sdk/src/abi/AppointmentRegistry.json';
import { addresses, chain, asset } from './config.js';
import { CopyChip } from './connect.jsx';
import { createStore } from './store.js';

const APPOINTMENT_STATUS = ['None', 'Pending', 'Active', 'Suspended', 'Revoked', 'Expired'];

/* The appoint form's state outlives a re-render of the screen container, for the same reason the
 * create form's does: the console re-renders when reads land, and a form that forgets a queued
 * appointment is worse than no form. Keyed by company so two tabs on two companies cannot collide.
 */
const forms = new Map();
function formFor(companyId) {
  if (!forms.has(companyId)) {
    forms.set(companyId, createStore({ keyInput: '', lookup: null, step: 'idle', error: null, txs: [] }));
  }
  return forms.get(companyId);
}

/* The controller's card on a company screen.
 *
 * Two facts a founder needs the moment the company exists: the treasury address (with the honest
 * funding state — tUSD8 has no public mint, so the contract cannot be funded from nothing) and who,
 * if anyone, holds spending authority. Appointing an agent is the one write here; it is offered only
 * to the address the registry names as controller, and every result is read back from the chain.
 */
export function ControllerCard({ companyId }) {
  const { address, isConnected, chainId } = useAccount();
  const publicClient = usePublicClient();
  const { writeContractAsync } = useWriteContract();

  const form = formFor(companyId);
  const [s, setS] = useState(form.get());
  useEffect(() => form.subscribe(setS), [form]);
  const set = form.set;

  const [info, setInfo] = useState({ status: 'loading' });

  const load = useCallback(async () => {
    if (!publicClient) return;
    try {
      const [controller, treasury, tokenId] = await Promise.all([
        publicClient.readContract({ address: addresses.registry, abi: CompanyRegistryAbi, functionName: 'controllerOf', args: [BigInt(companyId)] }),
        publicClient.readContract({ address: addresses.registry, abi: CompanyRegistryAbi, functionName: 'treasuryOf', args: [BigInt(companyId)] }),
        publicClient.readContract({ address: addresses.registry, abi: CompanyRegistryAbi, functionName: 'tokenIdOf', args: [BigInt(companyId)] }),
      ]);
      const [balance, agentCount] = await Promise.all([
        publicClient.readContract({ address: asset.address, abi: [{ type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ name: 'a', type: 'address' }], outputs: [{ type: 'uint256' }] }], functionName: 'balanceOf', args: [treasury] }),
        publicClient.readContract({ address: addresses.agents, abi: AgentIdentityAbi, functionName: 'agentCount' }),
      ]);
      setInfo({ status: 'ok', controller, treasury, tokenId, balance, agentCount });
    } catch (e) {
      setInfo({ status: 'error', reason: e?.shortMessage || e?.message || String(e) });
    }
  }, [publicClient, companyId]);

  useEffect(() => { load(); }, [load]);

  const isController = info.status === 'ok' && address && info.controller.toLowerCase() === address.toLowerCase();
  const wrongChain = isConnected && chainId !== chain.id;

  /* Agent identity is a persistent id with a mutable operator. The registry has no operator->id map,
   * so the id is found by walking the identity list the contract itself reports — the count is the
   * chain's, not a search of logs this client kept.
   */
  async function findAgentFor(key) {
    const count = await publicClient.readContract({ address: addresses.agents, abi: AgentIdentityAbi, functionName: 'agentCount' });
    const ids = Array.from({ length: Number(count) }, (_, i) => BigInt(i + 1));
    const operators = await Promise.all(ids.map((id) =>
      publicClient.readContract({ address: addresses.agents, abi: AgentIdentityAbi, functionName: 'operatorOf', args: [id] })
    ));
    const idx = operators.findIndex((o) => o.toLowerCase() === key.toLowerCase());
    const agentId = idx >= 0 ? ids[idx] : null;
    const existing = agentId
      ? await publicClient.readContract({ address: addresses.appointments, abi: AppointmentRegistryAbi, functionName: 'agentOfKey', args: [BigInt(companyId), key] })
      : 0n;
    return { agentId, executionKeyHolder: existing };
  }

  async function checkKey(e) {
    e.preventDefault();
    const key = formFor(companyId).get().keyInput.trim();
    if (!isAddress(key)) { set({ lookup: { status: 'invalid' } }); return; }
    set({ error: null, lookup: { status: 'loading' } });
    try {
      const found = await findAgentFor(key);
      set({ lookup: { status: 'ok', key, ...found } });
    } catch (err) {
      set({ lookup: { status: 'error', reason: err?.shortMessage || err?.message || String(err) } });
    }
  }

  async function registerIdentity() {
    const key = formFor(companyId).get().lookup?.key;
    if (!key) return;
    set({ error: null, step: 'registering' });
    try {
      const hash = await writeContractAsync({
        address: addresses.agents,
        abi: AgentIdentityAbi,
        functionName: 'register',
        args: [key],
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      const [log] = parseEventLogs({ abi: AgentIdentityAbi, eventName: 'AgentRegistered', logs: receipt.logs });
      set({
        step: 'idle',
        txs: [...formFor(companyId).get().txs, { label: 'AgentIdentity.register', hash }],
        lookup: { status: 'ok', key, agentId: log?.args?.agentId ?? null, executionKeyHolder: 0n },
      });
    } catch (err) {
      set({ step: 'idle', error: err?.shortMessage || err?.message || String(err) });
    }
  }

  async function appoint() {
    const { key, agentId } = formFor(companyId).get().lookup || {};
    if (!key || !agentId) return;
    set({ error: null, step: 'appointing' });
    try {
      const hash = await writeContractAsync({
        address: addresses.appointments,
        abi: AppointmentRegistryAbi,
        functionName: 'appoint',
        args: [BigInt(companyId), agentId, key],
      });
      await publicClient.waitForTransactionReceipt({ hash });

      const [appointed, appointmentId] = await Promise.all([
        publicClient.readContract({ address: addresses.appointments, abi: AppointmentRegistryAbi, functionName: 'isAppointed', args: [BigInt(companyId), agentId] }),
        publicClient.readContract({ address: addresses.appointments, abi: AppointmentRegistryAbi, functionName: 'currentAppointmentId', args: [BigInt(companyId), agentId] }),
      ]);
      const appointment = await publicClient.readContract({
        address: addresses.appointments, abi: AppointmentRegistryAbi, functionName: 'appointmentOf', args: [appointmentId],
      });
      set({
        step: 'idle',
        txs: [...formFor(companyId).get().txs, { label: 'AppointmentRegistry.appoint', hash }],
        lookup: { ...formFor(companyId).get().lookup, readBack: { appointed, appointmentId, appointment, hash } },
      });
    } catch (err) {
      set({ step: 'idle', error: err?.shortMessage || err?.message || String(err) });
    }
  }

  if (info.status === 'loading') return <div className="fw-card fw-skeleton">Reading the controller and treasury…</div>;
  if (info.status === 'error') return <div className="fw-card"><div className="fw-error">Could not read this company: {info.reason}</div></div>;

  const funded = info.balance > 0n;

  return (
    <div className="fw-card">
      <h2 className="fw-card-title">Founder controls</h2>

      <div className="fw-field">
        <span className="fw-field-k">Treasury</span>
        <span className="fw-field-v"><CopyChip text={info.treasury} /></span>
      </div>
      <div className="fw-field">
        <span className="fw-field-k">tUSD8 balance</span>
        <span className="fw-field-v mono">{formatUnits(info.balance, asset.decimals)} tUSD8</span>
      </div>
      {!funded && (
        <p className="fw-note">
          No funds yet. tUSD8 has no public mint and no faucet: only a minter can issue it, so this treasury
          can only be funded by a transfer from a holder. Nothing on this page can create the money.
        </p>
      )}

      <div className="fw-divider" />

      <h3 className="fw-sub">Appoint an agent</h3>
      <p className="fw-hint">
        An agent identity is a permanent id; an appointment binds it to this company with a separate
        execution key that signs settlements.
      </p>

      {!isConnected && <div className="fw-callout">Connect the controller wallet to appoint an agent. Reading needs no wallet.</div>}
      {isConnected && !isController && (
        <div className="fw-callout bad">
          <b>Not the controller.</b> Only <span className="mono">{info.controller.slice(0, 10)}…</span> can appoint an agent to company {companyId}.
        </div>
      )}
      {isController && wrongChain && (
        <div className="fw-callout bad"><b>Wrong network.</b> Switch to {chain.name} ({chain.id}) in the sidebar.</div>
      )}

      <form className="fw-form-tight" onSubmit={checkKey}>
        <label className="fw-label" htmlFor="fw-key">Execution key</label>
        <div className="fw-inline">
          <input
            id="fw-key"
            className="fw-input mono"
            placeholder="0x… address that will sign settlements"
            value={s.keyInput}
            onChange={(e) => set({ keyInput: e.target.value, lookup: null })}
            autoComplete="off"
            spellCheck={false}
          />
          <button type="submit" className="fw-secondary" disabled={s.lookup?.status === 'loading' || !s.keyInput.trim()}>
            {s.lookup?.status === 'loading' ? 'Reading…' : 'Check'}
          </button>
        </div>
      </form>

      {s.lookup?.status === 'invalid' && <div className="fw-error">That is not an address.</div>}
      {s.lookup?.status === 'error' && <div className="fw-error">Lookup failed: {s.lookup.reason}</div>}
      {s.lookup?.status === 'ok' && (
        <div className="fw-lookup">
          <div className="fw-field">
            <span className="fw-field-k">Agent identity</span>
            <span className="fw-field-v mono">{s.lookup.agentId ? '#' + s.lookup.agentId : 'none'}</span>
          </div>
          {s.lookup.executionKeyHolder > 0n && s.lookup.agentId && s.lookup.executionKeyHolder !== s.lookup.agentId && (
            <div className="fw-error">
              This key is already the execution key of agent #{s.lookup.executionKeyHolder.toString()} on this company.
              A key belongs to one agent per company; appointing it again reverts <span className="mono">ExecutionKeyInUse</span>.
            </div>
          )}

          {!s.lookup.agentId && (
            <>
              <p className="fw-hint">
                This address has no agent identity. Registering one is permissionless and costs one transaction;
                the id it returns is permanent.
              </p>
              <button type="button" className="fw-secondary" onClick={registerIdentity} disabled={!isController || wrongChain || s.step === 'registering'}>
                {s.step === 'registering' ? 'Registering…' : 'Register agent identity'}
              </button>
            </>
          )}

          {s.lookup.agentId && (
            <div className="fw-row">
              <button type="button" className="fw-primary" onClick={appoint} disabled={!isController || wrongChain || s.step === 'appointing'}>
                {s.step === 'appointing' ? 'Appointing…' : (s.lookup.executionKeyHolder > 0n ? 'Re-appoint agent #' + s.lookup.agentId : 'Appoint agent #' + s.lookup.agentId)}
              </button>
              <span className="fw-hint">Signed by the controller. Native expiry: none — revoke to end it.</span>
            </div>
          )}
        </div>
      )}

      {s.error && <div className="fw-callout bad" role="alert"><b>Not done.</b> {s.error}</div>}

      {s.lookup?.readBack && (
        <div className="fw-result">
          <div className="fw-result-head"><span className="fw-tick" aria-hidden="true">✓</span>Read back from the chain</div>
          <dl className="fw-kv">
            <dt>isAppointed</dt><dd className="mono">{String(s.lookup.readBack.appointed)}</dd>
            <dt>appointmentId</dt><dd className="mono">{s.lookup.readBack.appointmentId.toString()}</dd>
            <dt>agentId</dt><dd className="mono">{s.lookup.readBack.appointment.agentId.toString()}</dd>
            <dt>execution key</dt><dd><CopyChip text={s.lookup.readBack.appointment.executionKey} /></dd>
            <dt>status</dt><dd className="mono">{APPOINTMENT_STATUS[Number(s.lookup.readBack.appointment.status)]}</dd>
            <dt>created</dt><dd className="mono">{new Date(Number(s.lookup.readBack.appointment.createdAt) * 1000).toISOString().replace('T', ' ').replace('.000Z', ' UTC')}</dd>
          </dl>
        </div>
      )}

      {s.txs.length > 0 && (
        <ul className="fw-txlist">
          {s.txs.map((t) => (
            <li key={t.hash}>
              <span>{t.label}</span>
              {window.FISC?.explorer
                ? <a className="fw-link mono" href={window.FISC.explorer + '/tx/' + t.hash} target="_blank" rel="noopener">{t.hash.slice(0, 10)}…{t.hash.slice(-6)}</a>
                : <span className="mono">{t.hash.slice(0, 10)}…</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
