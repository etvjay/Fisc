/**
 * Read-only live check against a deployed company. It never sends a transaction:
 * no `walletClient`, no signing, no writes. Prints the onchain facts the runtime
 * will decide on, so a demo can be rehearsed without moving money.
 */
import { createPublicClient, http, defineChain } from 'viem';
import { AEVUM_TESTNET as D } from '../src/chain/deployment.ts';
import {
  COMPANY_REGISTRY_ABI,
  MANDATE_REGISTRY_ABI,
  MANDATE_REGISTRY_ABI_V2,
  TREASURY_ABI,
  decodeMandateStatus,
  mapObligation,
  obligationAbi,
} from '../src/chain/adapter.ts';

const chain = defineChain({
  id: D.chainId,
  name: D.name,
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [D.rpcUrl] } },
});
const pc = createPublicClient({ chain, transport: http(D.rpcUrl) });
const fmt = (v: bigint) => `${Number(v) / 1e6} tUSD8`;

const chainId = await pc.getChainId();
console.log(`chain        ${chainId}${chainId === D.chainId ? ' (matches deployment)' : ' MISMATCH'}`);

const [treasury, module, controlVersion, balance, halted] = await Promise.all([
  pc.readContract({ address: D.contracts.companyRegistry, abi: COMPANY_REGISTRY_ABI, functionName: 'treasuryOf', args: [D.companyId] }),
  pc.readContract({ address: D.contracts.companyRegistry, abi: COMPANY_REGISTRY_ABI, functionName: 'executionModuleOf', args: [D.companyId] }),
  pc.readContract({ address: D.contracts.companyRegistry, abi: COMPANY_REGISTRY_ABI, functionName: 'controlVersion', args: [D.companyId] }),
  pc.readContract({ address: D.contracts.treasury, abi: TREASURY_ABI, functionName: 'balanceOf', args: [D.tUSD8] }),
  pc.readContract({ address: D.contracts.mandateRegistry, abi: MANDATE_REGISTRY_ABI, functionName: 'isHalted', args: [D.companyId] }),
]);

console.log(`company      ${D.companyId} "${D.companyName}"`);
console.log(`treasuryOf   ${treasury}${String(treasury).toLowerCase() === D.contracts.treasury.toLowerCase() ? ' (matches)' : ' MISMATCH'}`);
console.log(`moduleOf     ${module}${String(module).toLowerCase() === D.contracts.executionModule.toLowerCase() ? ' (matches)' : ' MISMATCH'}`);
console.log(`controlVer   ${controlVersion}`);
console.log(`balance      ${fmt(balance as bigint)}`);
console.log(`halted       ${halted}`);

const spend = await pc.readContract({ address: D.contracts.mandateRegistry, abi: MANDATE_REGISTRY_ABI, functionName: 'spendOf', args: [D.companyId, D.tUSD8] }) as any;
console.log(`spend        day ${spend.dayIndex} = ${fmt(spend.daySpent)}, month ${spend.monthIndex} = ${fmt(spend.monthSpent)}`);

const obligationAbiForRead = obligationAbi(D.abiVersion);
const mandateAbiForRead = D.abiVersion === 'v1' ? MANDATE_REGISTRY_ABI : MANDATE_REGISTRY_ABI_V2;
const count = (await pc.readContract({ address: D.contracts.obligationManager, abi: obligationAbiForRead, functionName: 'obligationCount' })) as bigint;
console.log(`obligations  ${count}`);

const mandateIds = process.argv.slice(2).map((s) => BigInt(s));
for (const id of mandateIds.length ? mandateIds : [1n]) {
  const m = (await pc.readContract({ address: D.contracts.mandateRegistry, abi: mandateAbiForRead, functionName: 'mandateOf', args: [id] })) as any;
  if (Number(m.mandateId) === 0) { console.log(`mandate ${id}   (none)`); continue; }
  console.log(`mandate ${id}   v${m.version} status=${decodeMandateStatus(Number(m.status))} perTx=${fmt(m.perTxCap)} daily=${fmt(m.dailyCap)} monthly=${fmt(m.monthlyCap)} issuedAtControl=${m.issuedAtControlVersion} valid ${m.validFrom}-${m.validUntil}`);
}

for (let i = 1n; i <= count; i += 1n) {
  const raw = (await pc.readContract({ address: D.contracts.obligationManager, abi: obligationAbiForRead, functionName: 'obligationOf', args: [i] })) as any;
  const o = mapObligation(raw, { company: D.contracts.treasury as `0x${string}`, version: D.abiVersion });
  if (!o) continue;
  console.log(`obligation ${o.obligationId} ${o.status} ${fmt(o.amount)} -> ${o.beneficiary}`);
}

console.log('read-only: no transaction was sent');
