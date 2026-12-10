import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { decodeFunctionData, getAddress, type Hex } from 'viem';
import { ABIS } from '../src/abi/index.ts';
import { FiscClient, formatAmount, parseAmount, requestIdFor } from '../src/client.ts';
import { loadDeployment } from '../src/deployment.ts';
import { STRUCTS } from '../src/surface.ts';
import type { Evidence, Obligation, Settlement, TreasurySnapshot } from '../src/types.ts';
import { createMockClient, encodeLog } from './support/mock-chain.ts';

const deployment = loadDeployment({ rpcUrl: 'http://mock.invalid' });
const company2 = deployment.companies.find((c) => c.companyId === 2n)!;
const ZERO = `0x${'00'.repeat(32)}` as Hex;
const EVIDENCE_DIGEST = `0x${'ab'.repeat(32)}` as Hex;
const BENEFICIARY = '0x08EFc6E91FB293E557FF8D244e3b07AF0fA91c3F' as const;
const CONTRACTOR = '0xA7e2a4303BcA63eb1eD4098Ee2B1F0953b252051' as const;

const manifest = {
  governance: deployment.contracts.governance,
  treasury: company2.treasury,
  executionModule: company2.executionModule,
  obligationManager: deployment.contracts.obligations,
  mandateRegistry: deployment.contracts.mandates,
  appointmentRegistry: deployment.contracts.appointments,
  participationRegistry: deployment.contracts.participation,
  participantRegistry: deployment.contracts.participants,
  evidenceRegistry: deployment.contracts.evidence,
  manifestVersion: 1n,
};

const mandate = {
  mandateId: 7n,
  companyId: 2n,
  version: 1n,
  asset: deployment.asset.address,
  perTxCap: 1_000_000n,
  dailyCap: 4_000_000n,
  monthlyCap: 4_000_000n,
  autonomousLimit: 250_000n,
  conditionalLimit: 1_000_000n,
  validFrom: 1_700_000_000n,
  validUntil: 1_800_000_000n,
  status: 1,
  issuedAtControlVersion: 3n,
  createdAt: 1_700_000_100n,
};

const obligations: Record<string, unknown> = {
  '3': {
    obligationId: 3n,
    companyId: 2n,
    beneficiary: BENEFICIARY,
    asset: deployment.asset.address,
    totalAmount: 1_000_000n,
    settledAmount: 0n,
    requestId: `0x${'aa'.repeat(32)}`,
    category: ZERO,
    termsHash: ZERO,
    createdBy: company2.controller,
    dueDate: 1_800_000_000n,
    status: 2,
    createdAt: 1_760_000_000n,
    settledAt: 0n,
  },
  '4': {
    obligationId: 4n,
    companyId: 2n,
    beneficiary: CONTRACTOR,
    asset: deployment.asset.address,
    totalAmount: 2_000_000n,
    settledAmount: 0n,
    requestId: `0x${'bb'.repeat(32)}`,
    category: ZERO,
    termsHash: ZERO,
    createdBy: CONTRACTOR,
    dueDate: 1_800_000_000n,
    status: 2,
    createdAt: 1_760_000_100n,
    settledAt: 0n,
  },
};

function handlers(overrides: Record<string, (args: readonly unknown[]) => unknown> = {}) {
  return {
    'CompanyRegistry.manifestOf': () => manifest,
    'CompanyRegistry.controllerOf': () => company2.controller,
    'CompanyRegistry.controlVersion': () => 3n,
    'CompanyRegistry.statusOf': () => 2,
    'CompanyRegistry.isPaused': () => false,
    'CompanyRegistry.tokenIdOf': () => 2n,
    'CompanyNFT.companyName': () => 'Orbit Metals',
    'ObligationManager.obligationOf': (args: readonly unknown[]) => obligations[String(args[0])],
    'MandateRegistry.currentMandateId': () => 7n,
    'MandateRegistry.mandateOf': () => mandate,
    'MandateRegistry.spendOf': () => ({ dayIndex: 20_200n, daySpent: 250_000n, monthIndex: 672n, monthSpent: 250_000n }),
    'MandateRegistry.headroom': () => ({ dailyRemaining: 3_750_000n, monthlyRemaining: 3_750_000n }),
    'MandateRegistry.isHalted': () => false,
    'CompanyTreasury.balanceOf': () => 250_000n,
    'FounderGovernance.controllerOf': () => company2.controller,
    'FounderGovernance.acquisition': () => ACQUISITION,
    'FounderGovernance.timelockOf': () => ({ proposeDelay: 172_800n, proposalWindow: 604_800n }),
    'FounderGovernance.pendingTransferOf': () => ({
      nominee: BUYER,
      proposedAt: 1_760_000_000n,
      readyAt: 1_760_172_800n,
      expiresAt: 1_760_777_600n,
    }),
    'AcquisitionManager.proposalOf': () => proposal,
    'AcquisitionManager.liveProposalOf': () => 1n,
    'AcquisitionManager.approvedAcquirerOf': () => BUYER,
    'AcquisitionManager.openObligationsHash': () => ({ hash: `0x${'ee'.repeat(32)}`, openCount: 2n }),
    'AcquisitionManager.dueDiligenceGrant': () => ({
      grantee: BUYER,
      scope: `0x${'aa'.repeat(32)}`,
      grantedAt: 1_760_000_000n,
      expiresAt: 1_760_600_000n,
      revoked: false,
      exists: true,
    }),
    'EvidenceRegistry.evidenceOfCompany': () => [],
    'EvidenceRegistry.evidenceOf': (args: readonly unknown[]) =>
      args[0] === EVIDENCE_DIGEST
        ? {
            settlementDigest: EVIDENCE_DIGEST,
            companyId: 2n,
            controlVersion: 3n,
            obligationId: 3n,
            requestId: `0x${'aa'.repeat(32)}`,
            actor: company2.controller,
            contextHash: `0x${'ee'.repeat(32)}`,
            policyVersion: `0x${'ff'.repeat(32)}`,
            storageRef: ZERO,
            decision: 2,
            authorityClass: 2,
            recordedAt: 1_760_000_500n,
            governanceVersion: 4n,
            agentImplementationVersion: `0x${'12'.repeat(32)}`,
          }
        : {
            settlementDigest: ZERO,
            companyId: 0n,
            controlVersion: 0n,
            obligationId: 0n,
            requestId: ZERO,
            actor: '0x0000000000000000000000000000000000000000',
            contextHash: ZERO,
            policyVersion: ZERO,
            storageRef: ZERO,
            decision: 0,
            authorityClass: 0,
            recordedAt: 0n,
            governanceVersion: 0n,
            agentImplementationVersion: ZERO,
          },
    ...overrides,
  };
}

const ACQUISITION = getAddress('0x000000000000000000000000000000000000ac0f');
const BUYER = getAddress('0x000000000000000000000000000000000000b0b0');

/** One approved acquisition, as the contracts would report it. */
const proposal = {
  proposalId: 1n,
  companyId: 2n,
  proposer: company2.controller,
  acquirer: BUYER,
  considerationAsset: deployment.asset.address,
  considerationAmount: 50_000_000n,
  termsHash: `0x${'cc'.repeat(32)}`,
  proposedAt: 1_760_000_000n,
  expiresAt: 1_760_600_000n,
  phase: 3,
  approvalEpoch: 3n,
  transferEpoch: 0n,
  considerationEscrowed: true,
  considerationHash: `0x${'dd'.repeat(32)}`,
  reconciliationHash: `0x${'ee'.repeat(32)}`,
  reconciledObligations: 2n,
  inheritedMandateId: 7n,
  inheritedMandateVersion: 1n,
  inheritedAgentCount: 1n,
  reconciledAt: 1_760_000_500n,
  authoritiesFrozenAt: 0n,
  rotationHash: ZERO,
};

const addresses = {
  CompanyRegistry: deployment.contracts.registry,
  FounderGovernance: deployment.contracts.governance,
  AcquisitionManager: ACQUISITION,
  CompanyNFT: deployment.contracts.nft,
  ObligationManager: deployment.contracts.obligations,
  MandateRegistry: deployment.contracts.mandates,
  CompanyTreasury: company2.treasury,
  EvidenceRegistry: deployment.contracts.evidence,
  ExecutionModule: company2.executionModule,
  CompanyFactory: deployment.contracts.factory,
};

function client(overrides: Record<string, (args: readonly unknown[]) => unknown> = {}, logs: readonly Record<string, unknown>[] = []) {
  const publicClient = createMockClient({
    deployment,
    addresses,
    abis: ABIS as unknown as Record<string, (typeof ABIS)['CompanyRegistry']>,
    handlers: handlers(overrides),
    logs,
  });
  return new FiscClient({ deployment, publicClient, fromBlock: 0n });
}

describe('the client reads what the chain says', () => {
  test('company(): identity, control epoch and manifest are decoded, not guessed', async () => {
    const company = await client().company(2n);
    assert.equal(company.name, 'Orbit Metals');
    assert.equal(company.tokenId, 2n);
    assert.equal(company.status, 'Active');
    assert.equal(company.controlVersion, 3n);
    assert.equal(company.manifest.treasury, company2.treasury);
    assert.equal(company.manifest.executionModule, company2.executionModule);
    assert.equal(company.asset.decimals, 6);
  });

  test('obligation(): every field the ABI defines is present in the SDK type', async () => {
    const obligation = await client().obligation(3n);
    const keys = Object.keys(obligation).filter((key) => key !== 'statusCode').sort();
    assert.deepEqual(keys, [...STRUCTS.Obligation.fields].sort());
    assert.equal(obligation.status, 'Approved');
    assert.equal(obligation.totalAmount, 1_000_000n);
    assert.equal(obligation.createdBy, company2.controller);
  });

  test('obligations(): the log filter yields the company’s proposals, decoded by the ABI', async () => {
    const logs = [
      encodeLog({
        address: deployment.contracts.obligations,
        abi: ABIS.ObligationManager,
        eventName: 'ObligationProposed',
        args: { obligationId: 3n, companyId: 2n, beneficiary: BENEFICIARY, asset: deployment.asset.address, totalAmount: 1_000_000n, requestId: `0x${'aa'.repeat(32)}` },
        blockNumber: 5_354_400n,
      }),
      encodeLog({
        address: deployment.contracts.obligations,
        abi: ABIS.ObligationManager,
        eventName: 'ObligationProposed',
        args: { obligationId: 4n, companyId: 2n, beneficiary: CONTRACTOR, asset: deployment.asset.address, totalAmount: 2_000_000n, requestId: `0x${'bb'.repeat(32)}` },
        blockNumber: 5_354_401n,
      }),
    ];
    const list = await client({}, logs).obligations(2n);
    assert.deepEqual(list.map((o) => o.obligationId), [3n, 4n]);
    assert.deepEqual(list.map((o) => o.status), ['Approved', 'Approved']);
    const approvedOnly = await client({}, logs).obligations(2n, { status: 'Settled' });
    assert.equal(approvedOnly.length, 0);
  });

  test('treasury(): balance, mandate, UTC counters and headroom come back typed', async () => {
    const snapshot: TreasurySnapshot = await client().treasury(2n);
    assert.equal(snapshot.balance, 250_000n);
    assert.equal(snapshot.mandateId, 7n);
    assert.equal(snapshot.mandate?.perTxCap, 1_000_000n);
    assert.equal(snapshot.mandate?.status, 'Active');
    assert.equal(snapshot.spend?.daySpent, 250_000n);
    assert.equal(snapshot.dailyHeadroom, 3_750_000n);
    assert.equal(snapshot.halted, false);
  });

  test('settlements(): PaymentSettled decodes all fourteen fields from the company module', async () => {
    const log = encodeLog({
      address: company2.executionModule,
      abi: ABIS.ExecutionModule,
      eventName: 'PaymentSettled',
      args: {
        companyId: 2n,
        obligationId: 3n,
        requestId: `0x${'aa'.repeat(32)}`,
        mandateId: 7n,
        mandateVersion: 1n,
        agentId: 2n,
        recipient: BENEFICIARY,
        asset: deployment.asset.address,
        amount: 1_000_000n,
        authorityClass: 2,
        category: ZERO,
        controlVersion: 3n,
        nonce: 9n,
        approvalDigest: `0x${'cc'.repeat(32)}`,
      },
      blockNumber: 5_354_500n,
      transactionHash: `0x${'dd'.repeat(32)}`,
    });
    const settlements = await client({}, [log]).settlements(2n);
    assert.equal(settlements.length, 1);
    const settlement: Settlement = settlements[0]!;
    assert.equal(settlement.amount, 1_000_000n);
    assert.equal(settlement.authorityClass, 'Conditional');
    assert.equal(settlement.recipient, BENEFICIARY);
    assert.equal(settlement.blockNumber, 5_354_500n);
    assert.equal(settlement.transactionHash, `0x${'dd'.repeat(32)}`);
  });

  test('evidence(): a refusal is decoded with its actor, class and hash commitments', async () => {
    const record: Evidence = await client().evidenceOf(EVIDENCE_DIGEST);
    assert.equal(record.decision, 'Denied');
    assert.equal(record.authorityClass, 'Conditional');
    assert.equal(record.actor, company2.controller);
    assert.equal(record.settlementDigest, EVIDENCE_DIGEST);
    assert.equal(record.governanceVersion, 4n);
    assert.equal(record.agentImplementationVersion, `0x${'12'.repeat(32)}`);
  });

  test('evidence(): an absent digest decodes to the zero struct, not to a fabricated one', async () => {
    const record: Evidence = await client().evidenceOf(`0x${'00'.repeat(32)}`);
    assert.equal(record.decision, 'Unknown');
    assert.equal(record.companyId, 0n);
  });
});

describe('the client can submit a request and cannot settle one', () => {
  test('prepareProposeObligation targets the obligation manager with the full struct', async () => {
    const prepared = client().prepareProposeObligation({
      companyId: 2n,
      beneficiary: BENEFICIARY,
      amount: 1_000_000n,
      reference: 'invoice-204',
    });
    assert.equal(prepared.to, deployment.contracts.obligations);
    assert.equal(prepared.chainId, 44005);
    assert.equal(prepared.value, 0n);

    const decoded = decodeFunctionData({ abi: ABIS.ObligationManager, data: prepared.data });
    assert.equal(decoded.functionName, 'propose');
    const args = decoded.args as readonly unknown[];
    assert.equal(args[0], 2n);
    assert.equal(args[1], requestIdFor(2n, 'invoice-204'));
    assert.equal((args[2] as string).toLowerCase(), BENEFICIARY.toLowerCase());
    assert.equal(args[4], 1_000_000n);
  });

  test('prepareApproveObligation is the controller’s single-id approval', async () => {
    const decoded = decodeFunctionData({ abi: ABIS.ObligationManager, data: client().prepareApproveObligation(3n).data });
    assert.equal(decoded.functionName, 'approve');
    assert.deepEqual(decoded.args, [3n]);
  });

  test('the client exposes no method that settles, denies or revokes', () => {
    const methods = Object.getOwnPropertyNames(FiscClient.prototype);
    const submits = methods.filter((name) => /^(execute|recordDenial|revoke|consume|issue|revise)/i.test(name));
    assert.deepEqual(submits, []);
    // `settlements` and `subscribeToSettlements` observe; they do not submit.
    assert.ok(methods.includes('settlements'));
    assert.ok(methods.includes('subscribeToSettlements'));
  });

  test('requestIdFor is stable and company-scoped', () => {
    assert.equal(requestIdFor(2n, 'invoice-204'), requestIdFor(2n, 'invoice-204'));
    assert.notEqual(requestIdFor(2n, 'invoice-204'), requestIdFor(1n, 'invoice-204'));
    assert.notEqual(requestIdFor(2n, 'invoice-204'), requestIdFor(2n, 'invoice-205'));
  });
});

test('parseAmount and formatAmount round-trip exactly at six decimals', () => {
  assert.equal(parseAmount('12.5', 6), 12_500_000n);
  assert.equal(formatAmount(12_500_000n, 6), '12.5');
  assert.equal(formatAmount(1n, 6), '0.000001');
  assert.throws(() => parseAmount('1.0000001', 6), /more precision/);
  assert.throws(() => parseAmount('1e6', 6), /not a decimal/);
  assert.throws(() => parseAmount('-1', 6), /not a decimal/);
});

test('an Obligation is assignable only when every ABI field is present', () => {
  // This object is the compile-time half of the drift test: drop a field from `Obligation`
  // and the assignment still typechecks, but add one to the ABI and this literal fails to
  // build until the type is extended.
  const sample: Obligation = {
    obligationId: 1n,
    companyId: 1n,
    beneficiary: BENEFICIARY,
    asset: deployment.asset.address,
    totalAmount: 1n,
    settledAmount: 0n,
    requestId: ZERO,
    category: ZERO,
    termsHash: ZERO,
    createdBy: BENEFICIARY,
    dueDate: 0n,
    status: 'Proposed',
    statusCode: 1,
    createdAt: 0n,
    settledAt: 0n,
  };
  assert.equal(sample.statusCode, 1);
});

describe('the client speaks the rotation and acquisition lifecycle', () => {
  test('governance(): controller, timelock and the pending rotation resolved, not recomputed', async () => {
    const governance = await client().governance(2n);

    assert.equal(governance.controller, company2.controller);
    assert.equal(governance.acquisition, ACQUISITION);
    assert.equal(governance.timelock.proposeDelay, 172_800n);
    assert.equal(governance.pending?.nominee, BUYER);
    // The proposal carries its own window; the client reports it rather than deriving it.
    assert.equal(governance.pending?.readyAt, 1_760_172_800n);
    assert.equal(governance.pending?.expiresAt, 1_760_777_600n);
    assert.equal(typeof governance.pending?.matured, 'boolean');
    assert.equal(governance.pending?.expired, true);
  });

  test('acquisition(): the approved acquirer, the proposal, and the obligation commitment', async () => {
    const state = await client().acquisition(2n);

    assert.equal(state.manager, ACQUISITION);
    assert.equal(state.liveProposalId, 1n);
    assert.equal(state.approvedAcquirer, BUYER);
    assert.equal(state.proposal?.acquirer, BUYER);
    assert.equal(state.proposal?.phase, 'Approved');
    assert.equal(state.proposal?.approvalEpoch, 3n);
    assert.equal(state.proposal?.inheritedMandateId, 7n);
    assert.equal(state.openObligations.count, 2n);
  });

  test('amounts are base units and a decimal string, and neither can pass for the other', async () => {
    const { proposal: p } = await client().acquisition(2n);
    assert.equal(typeof p?.consideration.baseUnits, 'bigint');
    assert.equal(p?.consideration.baseUnits, 50_000_000n);
    assert.equal(typeof p?.consideration.decimal, 'string');
    // 6 decimals: 50 whole tokens, not 50 million and not 5e7 as a float.
    assert.equal(p?.consideration.decimal, '50');
  });

  test('dueDiligence(): a live scope is reported with its window; no grant is null', async () => {
    const grant = await client().dueDiligence(1n, BUYER, `0x${'aa'.repeat(32)}` as Hex);
    assert.equal(grant?.grantee, BUYER);
    assert.equal(grant?.revoked, false);

    const missing = await client({
      'AcquisitionManager.dueDiligenceGrant': () => ({
        grantee: '0x0000000000000000000000000000000000000000',
        scope: ZERO,
        grantedAt: 0n,
        expiresAt: 0n,
        revoked: false,
        exists: false,
      }),
    }).dueDiligence(1n, BUYER, `0x${'aa'.repeat(32)}` as Hex);
    assert.equal(missing, null);
  });

  test('prepareProposeAcquisition targets the manager discovered through governance', async () => {
    const prepared = await client().prepareProposeAcquisition({
      companyId: 2n,
      acquirer: BUYER,
      considerationAmount: 50_000_000n,
      termsHash: `0x${'cc'.repeat(32)}` as Hex,
      expiresAt: 1_760_600_000n,
    });

    assert.equal(prepared.to, ACQUISITION);
    const decoded = decodeFunctionData({ abi: ABIS.AcquisitionManager, data: prepared.data });
    assert.equal(decoded.functionName, 'propose');
    const args = decoded.args as readonly unknown[];
    assert.equal(args[0], 2n);
    assert.equal(args[3], 50_000_000n);
    // The description carries both forms, so a reader cannot misread the magnitude.
    assert.match(prepared.description, /50 \(50000000 base units\)/);
  });

  test('the rotation and acquisition steps encode their own contract calls', async () => {
    const c = client();

    const propose = decodeFunctionData({ abi: ABIS.FounderGovernance, data: c.prepareProposeFounder(2n, BUYER).data });
    assert.equal(propose.functionName, 'proposeFounder');
    assert.deepEqual(propose.args, [2n, BUYER]);

    const accept = decodeFunctionData({ abi: ABIS.FounderGovernance, data: c.prepareAcceptFounder(2n).data });
    assert.equal(accept.functionName, 'acceptFounder');

    const freeze = decodeFunctionData({ abi: ABIS.AcquisitionManager, data: (await c.prepareFreezeAuthorities(2n)).data });
    assert.equal(freeze.functionName, 'freezeAuthorities');

    const complete = decodeFunctionData({ abi: ABIS.AcquisitionManager, data: (await c.prepareCompleteAcquisition(2n)).data });
    assert.equal(complete.functionName, 'complete');
  });

  test('a deployment with no acquisition manager fails loudly instead of guessing an address', async () => {
    const none = client({ 'FounderGovernance.acquisition': () => '0x0000000000000000000000000000000000000000' });
    await assert.rejects(() => none.acquisition(2n), /no acquisition manager bound/);
  });
});
