import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { ABIS } from '../src/abi/index.ts';
import { FiscClient } from '../src/client.ts';
import { loadDeployment } from '../src/deployment.ts';
import { createFiscMcpServer } from '../src/mcp/server.ts';
import { TOOL_NAMES, WRITE_TOOLS } from '../src/mcp/tools.ts';
import { createMockClient } from './support/mock-chain.ts';

/**
 * The MCP surface is the product's claim in executable form: an external agent may read a
 * company and may submit a request. It may not settle. These tests pin that list and then
 * drive the server over a real MCP client and a linked transport, so what a reviewer reads
 * in tools.ts is what an MCP client actually receives.
 */

const deployment = loadDeployment({ rpcUrl: 'http://mock.invalid' });
const company2 = deployment.companies.find((c) => c.companyId === 2n)!;

function mockClient(): FiscClient {
  const publicClient = createMockClient({
    deployment,
    addresses: {
      CompanyRegistry: deployment.contracts.registry,
      CompanyNFT: deployment.contracts.nft,
      ObligationManager: deployment.contracts.obligations,
      MandateRegistry: deployment.contracts.mandates,
      CompanyTreasury: company2.treasury,
      EvidenceRegistry: deployment.contracts.evidence,
      ExecutionModule: company2.executionModule,
    },
    abis: ABIS as unknown as Record<string, (typeof ABIS)['CompanyRegistry']>,
    handlers: {
      'CompanyRegistry.manifestOf': () => ({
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
      }),
      'CompanyRegistry.controllerOf': () => company2.controller,
      'CompanyRegistry.controlVersion': () => 3n,
      'CompanyRegistry.statusOf': () => 2,
      'CompanyRegistry.isPaused': () => false,
      'CompanyRegistry.tokenIdOf': () => 2n,
      'CompanyNFT.companyName': () => 'Orbit Metals',
      'MandateRegistry.currentMandateId': () => 7n,
      'MandateRegistry.mandateOf': () => ({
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
      }),
      'MandateRegistry.spendOf': () => ({ dayIndex: 20_200n, daySpent: 250_000n, monthIndex: 672n, monthSpent: 250_000n }),
      'MandateRegistry.headroom': () => ({ dailyRemaining: 3_750_000n, monthlyRemaining: 3_750_000n }),
      'MandateRegistry.isHalted': () => false,
      'CompanyTreasury.balanceOf': () => 250_000n,
    },
    logs: [],
  });
  return new FiscClient({ deployment, publicClient, fromBlock: 0n });
}

let server: McpServer;
let client: Client;

before(async () => {
  server = createFiscMcpServer({ client: mockClient() });
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  client = new Client({ name: 'fisc-test', version: '0.0.0' });
  await client.connect(clientTransport);
});

after(async () => {
  await client.close();
  await server.close();
});

describe('the MCP surface', () => {
  test('exposes exactly the five declared tools', async () => {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((tool) => tool.name).sort(), [...TOOL_NAMES].sort());
  });

  test('exactly one tool writes, and it only proposes', async () => {
    const { tools } = await client.listTools();
    const writes = tools.map((tool) => tool.name).filter((name) => !['company_overview', 'treasury', 'obligations', 'evidence_lookup'].includes(name));
    assert.deepEqual(writes, [...WRITE_TOOLS]);
    const propose = tools.find((tool) => tool.name === 'propose_obligation')!;
    assert.match(propose.description ?? '', /moves no money/);
  });

  test('no tool names or accepts a settlement action', async () => {
    const { tools } = await client.listTools();
    const serialized = JSON.stringify(tools);
    for (const forbidden of ['executePayment', 'recordDenial', 'approve_obligation', 'revoke', 'settle_payment', 'sign']) {
      assert.equal(serialized.includes(forbidden), false, `the MCP surface mentions ${forbidden}`);
    }
    for (const tool of tools) {
      const properties = Object.keys((tool.inputSchema.properties ?? {}) as Record<string, unknown>);
      for (const property of properties) {
        assert.equal(/signature|approval|nonce|privateKey/i.test(property), false, `${tool.name} accepts ${property}`);
      }
    }
  });

  test('company_overview answers from the registry', async () => {
    const result = await client.callTool({ name: 'company_overview', arguments: { companyId: '2' } });
    const body = JSON.parse((result.content as { text: string }[])[0]!.text) as Record<string, unknown>;
    assert.equal(body['name'], 'Orbit Metals');
    assert.equal(body['status'], 'Active');
    assert.equal(body['controller'], company2.controller);
    assert.equal((body['manifest'] as Record<string, string>)['treasury'], company2.treasury);
  });

  test('treasury reports the balance and the remaining headroom in real units', async () => {
    const result = await client.callTool({ name: 'treasury', arguments: { companyId: '2' } });
    const body = JSON.parse((result.content as { text: string }[])[0]!.text) as Record<string, unknown>;
    assert.equal((body['balance'] as Record<string, string>)['decimal'], '0.25');
    assert.equal((body['balance'] as Record<string, string>)['baseUnits'], '250000');
    assert.equal(((body['headroom'] as Record<string, Record<string, string>>)['daily']!)['decimal'], '3.75');
    assert.equal((body['mandate'] as Record<string, string>)['status'], 'Active');
  });

  test('propose_obligation prepares the request and stops without a key', async () => {
    const result = await client.callTool({
      name: 'propose_obligation',
      arguments: {
        companyId: '2',
        beneficiary: '0x08EFc6E91FB293E557FF8D244e3b07AF0fA91c3F',
        amount: '0.5',
        reference: 'invoice-204',
      },
    });
    const body = JSON.parse((result.content as { text: string }[])[0]!.text) as Record<string, unknown>;
    const prepared = body['prepared'] as Record<string, string>;
    assert.equal(prepared['to'], deployment.contracts.obligations);
    assert.equal(prepared['chainId'], 44005);
    assert.match(prepared['data']!, /^0x[0-9a-f]+$/);
    assert.equal(body['submitted'], null);
    assert.equal((body['amount'] as Record<string, string>)['baseUnits'], '500000');
    assert.match(String(body['note']), /confers no spending authority/);
  });

  test('propose_obligation refuses an amount with more precision than the asset', async () => {
    const result = await client.callTool({
      name: 'propose_obligation',
      arguments: {
        companyId: '2',
        beneficiary: '0x08EFc6E91FB293E557FF8D244e3b07AF0fA91c3F',
        amount: '0.1234567',
        reference: 'too-precise',
      },
    });
    assert.equal(result.isError, true, 'an over-precise amount must not reach a prepared transaction');
  });

  test('evidence_lookup requires a company or a digest', async () => {
    const result = await client.callTool({ name: 'evidence_lookup', arguments: {} });
    assert.equal(result.isError, true);
  });
});
