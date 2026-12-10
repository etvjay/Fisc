import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/db/database.ts';
import { FinancialIndexer } from '../src/indexer/indexer.ts';
import { createApiServer } from '../src/api/server.ts';
import { createServer as createHttpServer } from 'node:http';
import { EvidenceStore, hashContext } from '../src/evidence/service.ts';
import { encodeAbiParameters, toFunctionSelector } from 'viem';
import { FakeChain } from '../src/chain/fake.ts';
import { testKeyring } from './helpers.ts';
import {
  contractIndex,
  contiguousChain,
  loadFixture,
  V1_DEPLOY_BLOCK,
  V1_FIXTURE_CONTRACTS,
} from '../src/chain/fixture.ts';
import { parseDeployment } from '../src/config.ts';

/**
 * The API is exercised over real HTTP against the projection built from the recorded v1
 * chain, so these tests assert the responses a caller would actually receive, not a
 * function's return value.
 */

const recorded = loadFixture({
  logs: new URL('../fixtures/v1-logs.json', import.meta.url).pathname,
  blocks: new URL('../fixtures/v1-blocks.json', import.meta.url).pathname,
});
const chain = new FakeChain(contiguousChain(recorded.blocks, V1_DEPLOY_BLOCK));
const fixtureBlocks = contiguousChain(recorded.blocks, V1_DEPLOY_BLOCK);
const fixture = { forDenials: fixtureBlocks };

const deployment = parseDeployment({
  chainId: 44005,
  network: 'QDay Aevum Testnet',
  rpc: 'https://rpc-test.qday.info',
  deployBlock: V1_DEPLOY_BLOCK,
  tusd8: V1_FIXTURE_CONTRACTS.CompanyTreasury,
  tusd8Decimals: 6,
  contracts: { ...V1_FIXTURE_CONTRACTS },
});

let dir = '';
let server: Server;
let base = '';
let db: ReturnType<typeof openDatabase>;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'fisc-api-'));
  db = openDatabase(join(dir, 'api.sqlite'));
  const indexer = new FinancialIndexer({
    rpc: chain,
    db,
    deployBlock: V1_DEPLOY_BLOCK,
    addresses: Object.values(V1_FIXTURE_CONTRACTS),
    contractByAddress: contractIndex(V1_FIXTURE_CONTRACTS),
  });
  await indexer.run();

  server = createApiServer({ db, deployment, auth: 'development', keyring: testKeyring() });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

function encodeEvidence(contextHash: string): string {
  return encodeAbiParameters(
    [
      {
        type: 'tuple',
        components: [
          { name: 'settlementDigest', type: 'bytes32' },
          { name: 'companyId', type: 'uint256' },
          { name: 'obligationId', type: 'uint256' },
          { name: 'requestId', type: 'bytes32' },
          { name: 'contextHash', type: 'bytes32' },
          { name: 'policyVersion', type: 'bytes32' },
          { name: 'decision', type: 'uint8' },
          { name: 'authorityClass', type: 'uint8' },
          { name: 'recordedAt', type: 'uint64' },
        ],
      },
    ],
    [
      {
        settlementDigest: `0x${'11'.repeat(32)}` as `0x${string}`,
        companyId: 1n,
        obligationId: 1n,
        requestId: `0x${'22'.repeat(32)}` as `0x${string}`,
        contextHash: contextHash as `0x${string}`,
        policyVersion: `0x${'33'.repeat(32)}` as `0x${string}`,
        decision: 1,
        authorityClass: 3,
        recordedAt: 1_796_913_693n,
      },
    ],
  );
}

async function withServerFor(
  fn: (base: string) => Promise<void>,
  opts: { chain: FakeChain; deployment: typeof deployment },
): Promise<void> {
  const server = createApiServer({ db, deployment: opts.deployment, rpc: opts.chain, auth: 'development', keyring: testKeyring() });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await fn(base);
  } finally {
    server.close();
  }
}

async function get(path: string): Promise<{ status: number; body: any }> {
  const response = await fetch(`${base}${path}`);
  return { status: response.status, body: await response.json() };
}

test('GET /health reports the cursor and names chain state as authoritative', async () => {
  const { status, body } = await get('/health');
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.chainId, 44005);
  assert.equal(body.indexer.cursorBlock, chain.head);
  assert.equal(body.indexer.unrecognizedEvents, 0);
  assert.match(body.authority.statement, /chain state is authoritative/);
});

test('GET /companies lists the two live companies', async () => {
  const { status, body } = await get('/companies');
  assert.equal(status, 200);
  assert.deepEqual(
    body.companies.map((c: any) => c.companyId),
    ['1', '2'],
  );
  assert.equal(body.provenance.source, 'projection');
});

test('GET /companies/:id returns identity, controller and the projection provenance', async () => {
  const { status, body } = await get('/companies/2');
  assert.equal(status, 200);
  assert.equal(body.name, 'Northstar Ops');
  assert.equal(body.controller.toLowerCase(), '0x001c53d03b30014d40beb873e391307993c16bed');
  assert.equal(body.provenance.source, 'projection');
  assert.equal(body.provenance.indexedThroughBlock, chain.head);
  assert.match(body.createdAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
});

test('GET /companies/:id/agents carries the appointment and mandate summary', async () => {
  const { status, body } = await get('/companies/2/agents');
  assert.equal(status, 200);
  assert.equal(body.agents.length, 1);
  const agent = body.agents[0];
  assert.equal(agent.agentId, '1');
  assert.equal(agent.status, 'active');
  assert.equal(agent.mandate.status, 'active');
  assert.equal(agent.mandate.perTxCap, '1000000');
});

test('GET /companies/:id/treasury states base units with decimals and labels the source', async () => {
  const { status, body } = await get('/companies/2/treasury');
  assert.equal(status, 200);
  assert.equal(body.balances.length, 1);
  const [balance] = body.balances;
  assert.equal(balance.decimals, 6);
  // Offline, the balance cannot be read from the chain; it must say so rather than print 0.
  assert.equal(balance.balanceSource, 'projection');
  assert.equal(balance.balance, 'unavailable');
  // Company 2's live mandate caps daily and monthly at 4.0 tUSD8, matching its treasury.
  // (Company 1's mandate is the 5.0 one, and it is revoked.)
  assert.equal(body.headroom.dailyCap, '4000000');
  assert.equal(body.headroom.source, 'projection');
});

test('GET /companies/:id/obligations reflects the settled and unpaid obligations', async () => {
  const { status, body } = await get('/companies/1/obligations');
  assert.equal(status, 200);
  const one = body.obligations.find((o: any) => o.obligationId === '1');
  assert.equal(one.status, 'settled');
  assert.match(one.settledAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.ok(one.settledTx.startsWith('0x'));
});

test('GET /companies/:id/approvals exposes the exact bound tuple', async () => {
  const { status, body } = await get('/companies/1/approvals');
  assert.equal(status, 200);
  assert.equal(body.approvals.length, 1);
  const bound = body.approvals[0].bound;
  for (const field of [
    'companyId',
    'obligationId',
    'requestId',
    'recipient',
    'asset',
    'amount',
    'mandateId',
    'mandateVersion',
    'controlVersion',
    'nonce',
  ]) {
    assert.ok(bound[field] !== undefined && bound[field] !== null, `approval is missing ${field}`);
  }
  assert.equal(body.approvals[0].state, 'settled');
});

test('GET /companies/:id/activity returns the merged timeline newest first', async () => {
  const { status, body } = await get('/companies/1/activity');
  assert.equal(status, 200);
  assert.ok(body.activity.length > 3);
  const blocks = body.activity.map((a: any) => a.blockNumber);
  const sorted = [...blocks].sort((a, b) => b - a);
  assert.deepEqual(blocks, sorted);
  assert.ok(body.activity.some((a: any) => a.event === 'PaymentSettled'));
});

test('GET /settlements/:digest/evidence pairs the onchain record with its context', async () => {
  const approvals = (await get('/companies/1/approvals')).body.approvals;
  const digest: string = approvals[0].settlementDigest;

  const store = new EvidenceStore(db, testKeyring());
  store.put({
    settlementDigest: digest,
    policyVersion: 'policy-v1-test',
    source: 'test',
    context: { obligationId: '1', rationale: 'the invoice was approved under mandate 1' },
  });

  const { status, body } = await get(`/settlements/${digest}/evidence`);
  assert.equal(status, 200);
  assert.equal(body.verified, true);
  assert.equal(body.onchain.transactionHash, '0xabdb48d28dfc81e0e112778157f6de5a2ac7aecb736c31902f871c5c8bfb3eda');
  assert.equal(body.onchain.amount, '1000000');
  assert.ok(body.offchain.contextHash.startsWith('0x'));
});

test('evidence refuses to serve a context that does not match its commitment', async () => {
  const approvals = (await get('/companies/1/approvals')).body.approvals;
  const digest: string = approvals[0].settlementDigest;

  // Tamper with the stored document but keep the recorded hash: the read must refuse it. The
  // row is written in the pre-schema-6 plaintext form on purpose, so this keeps testing the
  // hash check itself rather than the decryption that now precedes it.
  db.prepare(
    'UPDATE evidence_contexts SET context = ?, ciphertext = NULL, iv = NULL, tag = NULL, key_id = NULL WHERE settlement_digest = ?',
  ).run(JSON.stringify({ tampered: true }), digest.toLowerCase());

  const { status, body } = await get(`/settlements/${digest}/evidence`);
  assert.equal(status, 409);
  assert.equal(body.error, 'evidence_mismatch');
  assert.match(body.reason, /does not hash|no longer hashes/);
});

test('a settlement with no stored context is not invented', async () => {
  const fakeDigest = `0x${'11'.repeat(32)}`;
  const { status } = await get(`/settlements/${fakeDigest}/evidence`);
  assert.equal(status, 404);
});

test('unknown routes return the rule-of-eight listing rather than an empty 404', async () => {
  const { status, body } = await get('/companies/1/nonsense');
  assert.equal(status, 404);
  assert.ok(body.paths.includes('GET /companies/:id/treasury'), JSON.stringify(body));
});

test('POST /companies/:id/run translates the numeric id into the runtime identity', async () => {
  // A stub runtime that echoes the identity the API sent, as a correct runtime would. It
  // also records the request so the test can assert what the API actually translated.
  let received: any = null;
  const stub = createHttpServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as any;
      received = body;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ runId: 'run_test', companyId: body.companyId, intents: [] }));
    });
  });
  await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', resolve));
  const stubUrl = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;

  const proxied = createApiServer({ db, deployment, runtimeUrl: stubUrl, auth: 'development', keyring: testKeyring() });
  await new Promise<void>((resolve) => proxied.listen(0, '127.0.0.1', resolve));
  const proxiedBase = `http://127.0.0.1:${(proxied.address() as AddressInfo).port}`;
  try {
    const response = await fetch(`${proxiedBase}/companies/2/run`, { method: 'POST', body: '{}' });
    assert.equal(response.status, 200);
    const body = (await response.json()) as any;
    assert.equal(body.runId, 'run_test');

    // The translation is the point: the runtime is handed an address it keys on, plus the
    // full indexed identity, not the bare numeric id.
    assert.ok(received, 'the runtime must have received a request');
    assert.equal(received.companyId, received.company.treasury);
    assert.equal(received.company.companyId, '2');
    assert.equal(received.company.treasury, '0x08EFc6E91FB293E557FF8D244e3b07AF0fA91c3F');
    assert.equal(received.company.agent.executionKey.toLowerCase(), '0x24eeaf419f14ec8ebb30c9e7110111d862246199');
    assert.equal(received.company.mandate.mandateId, '2');
    assert.equal(received.mandateId, '2', 'the current mandate is supplied when the body omits one');
    assert.ok(Array.isArray(received.company.openObligations));
    assert.ok(
      received.company.openObligations.some((o: any) => o.obligationId === '3'),
      'obligation 3 is approved and unpaid, so it must reach the runtime as work to do',
    );
  } finally {
    proxied.close();
    stub.close();
  }
});

test('POST /companies/:id/run refuses a runtime answer for a different company', async () => {
  // A runtime that silently falls back to its own fixture: the exact failure this project
  // already ate once. The proxy must not pass that through as this company's run.
  const stub = createHttpServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ runId: 'run_other', companyId: '0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef', intents: [] }));
    });
  });
  await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', resolve));
  const stubUrl = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;

  const proxied = createApiServer({ db, deployment, runtimeUrl: stubUrl, auth: 'development', keyring: testKeyring() });
  await new Promise<void>((resolve) => proxied.listen(0, '127.0.0.1', resolve));
  const proxiedBase = `http://127.0.0.1:${(proxied.address() as AddressInfo).port}`;
  try {
    const response = await fetch(`${proxiedBase}/companies/2/run`, { method: 'POST', body: '{}' });
    assert.equal(response.status, 502);
    const body = (await response.json()) as any;
    assert.equal(body.error, 'runtime_company_mismatch');
    assert.equal(body.requested, '2');
    assert.equal(body.answered, '0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef');
  } finally {
    proxied.close();
    stub.close();
  }
});

test('POST /companies/:id/run refuses when no runtime is configured', async () => {
  const response = await fetch(`${base}/companies/2/run`, { method: 'POST', body: '{}' });
  assert.equal(response.status, 503);
  const body = (await response.json()) as any;
  assert.equal(body.error, 'runtime_not_configured');
});

test('the evidence store refuses to overwrite a digest with a different context', () => {
  const store = new EvidenceStore(db, testKeyring());
  const digest = `0x${'22'.repeat(32)}`;
  store.put({ settlementDigest: digest, context: { a: 1 } });
  assert.throws(
    () => store.put({ settlementDigest: digest, context: { a: 2 } }),
    /a different context is already stored/,
  );
});

test('hashContext is stable across key order', () => {
  assert.equal(hashContext({ b: 2, a: 1 }), hashContext({ a: 1, b: 2 }));
});

test('with an EvidenceRegistry configured, the onchain commitment gates what is served', async () => {
  // A chain whose evidenceOf returns a record committing to the stored hash, then a second
  // whose commitment differs. The first must serve, the second must refuse — this is the
  // property that makes the evidence service worth having.
  const committedHash = hashContext({ obligationId: '1', decision: 'allow' });
  const makeChain = (contextHash: string) =>
    new FakeChain(fixtureBlocks, {
      callResult: encodeEvidence(contextHash),
    });

  const deploymentWithRegistry = parseDeployment({
    chainId: 44005,
    network: 'QDay Aevum Testnet',
    rpc: 'https://rpc-test.qday.info',
    deployBlock: V1_DEPLOY_BLOCK,
    tusd8: V1_FIXTURE_CONTRACTS.CompanyTreasury,
    tusd8Decimals: 6,
    contracts: { ...V1_FIXTURE_CONTRACTS, EvidenceRegistry: '0x00000000000000000000000000000000000000f7' },
  });

  let digest = '';
  await withServerFor(async (base) => {
    const payload = (await (await fetch(`${base}/companies/1/approvals`)).json()) as {
      approvals: { settlementDigest: string }[];
    };
    digest = payload.approvals[0]!.settlementDigest;
  }, { chain: makeChain(committedHash), deployment: deploymentWithRegistry });

  // Earlier tests in this file store (and tamper with) a context for the same digest, so
  // take ownership of the row rather than inheriting whatever state they left.
  db.prepare('DELETE FROM evidence_contexts WHERE settlement_digest = ?').run(digest.toLowerCase());
  const store = new EvidenceStore(db, testKeyring());
  store.put({ settlementDigest: digest, context: { obligationId: '1', decision: 'allow' } });

  await withServerFor(
    async (base) => {
      const response = await fetch(`${base}/settlements/${digest}/evidence`);
      assert.equal(response.status, 200, 'a matching onchain commitment must serve');
      const body = (await response.json()) as any;
      assert.equal(body.verified, true);
      assert.equal(body.evidenceRecord.contextHash, committedHash);
      assert.equal(body.evidenceRecord.source, 'chain');
    },
    { chain: makeChain(committedHash), deployment: deploymentWithRegistry },
  );

  const wrongCommitment = `0x${'ab'.repeat(32)}`;
  await withServerFor(
    async (base) => {
      const response = await fetch(`${base}/settlements/${digest}/evidence`);
      assert.equal(response.status, 409, 'a differing onchain commitment must be refused');
      const body = (await response.json()) as any;
      assert.equal(body.error, 'evidence_mismatch');
      assert.match(body.reason, /does not match the onchain commitment/);
    },
    { chain: makeChain(wrongCommitment), deployment: deploymentWithRegistry },
  );
});

test('a denial shows the inner gate, and names the wrapper as a wrapper', async () => {
  // Seed a denial whose recorded reason is the MandateRefused wrapper, as recordDenial emits
  // when the mandate gate is what failed, then let the API resolve the inner gate.
  const wrapper = toFunctionSelector('error MandateRefused(bytes4)');
  db.prepare(
    `INSERT INTO denials(company_id, obligation_id, request_id, authority_class, reason,
                         approval_digest, block_number, tx_hash, block_hash, log_index, timestamp)
     VALUES(?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(tx_hash, log_index) DO NOTHING`,
  ).run(
    '2',
    '3',
    `0x${'ab'.repeat(32)}`,
    '1',
    wrapper,
    `0x${'cd'.repeat(32)}`,
    5354686,
    `0x${'ef'.repeat(32)}`,
    `0x${'12'.repeat(32)}`,
    0,
    1_796_913_600,
  );

  const refusal = encodeAbiParameters(
    [{ type: 'bool' }, { type: 'bytes4' }],
    [false, toFunctionSelector('error PerTxCapExceeded(uint256,uint256)')],
  );
  const deploymentWithMandate = parseDeployment({
    chainId: 44005,
    network: 'QDay Aevum Testnet',
    rpc: 'https://rpc-test.qday.info',
    deployBlock: V1_DEPLOY_BLOCK,
    tusd8: V1_FIXTURE_CONTRACTS.CompanyTreasury,
    tusd8Decimals: 6,
    contracts: { ...V1_FIXTURE_CONTRACTS, MandateRegistry: V1_FIXTURE_CONTRACTS.MandateRegistry },
  });

  await withServerFor(
    async (base) => {
      const body = (await (await fetch(`${base}/companies/2/denials`)).json()) as any;
      const denial = body.denials.find((d: any) => d.approvalDigest === `0x${'cd'.repeat(32)}`);
      assert.ok(denial, 'the denial must be listed');
      assert.equal(denial.recordedReason, wrapper);
      assert.equal(denial.recordedReasonName, 'mandate-refused', 'the wrapper is named as a wrapper');
      assert.equal(denial.innerReason.gate, 'per-tx-cap-exceeded', 'the inner gate must be resolved');
      assert.match(denial.innerReasonNote, /replayed with previewConsume at block 5354686/);
    },
    { chain: new FakeChain(fixture.forDenials, { callResult: refusal }), deployment: deploymentWithMandate },
  );
});

test('a denial whose recorded reason is the gate itself needs no replay', async () => {
  const gate = toFunctionSelector('error RecipientNotEstablished(address)');
  db.prepare(
    `INSERT INTO denials(company_id, obligation_id, request_id, authority_class, reason,
                         approval_digest, block_number, tx_hash, block_hash, log_index, timestamp)
     VALUES(?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(tx_hash, log_index) DO NOTHING`,
  ).run(
    '2',
    '3',
    `0x${'ba'.repeat(32)}`,
    '1',
    gate,
    `0x${'dc'.repeat(32)}`,
    5354686,
    `0x${'fe'.repeat(32)}`,
    `0x${'21'.repeat(32)}`,
    0,
    1_796_913_601,
  );

  await withServerFor(
    async (base) => {
      const body = (await (await fetch(`${base}/companies/2/denials`)).json()) as any;
      const denial = body.denials.find((d: any) => d.approvalDigest === `0x${'dc'.repeat(32)}`);
      assert.equal(denial.recordedReasonName, 'recipient-not-established');
      assert.equal(denial.innerReason, null, 'no replay is needed when the event names the gate');
      assert.match(denial.innerReasonNote, /is the gate itself/);
    },
    { chain: new FakeChain(fixture.forDenials), deployment },
  );
});

test('a v2 deployment reports the allowlist as unchecked, never as allowed', async () => {
  // A v2 MandateRegistry has no isRecipientAllowed, so the call reverts. Reporting `allowed: true`
  // there would assert a rule nothing checked.
  const reverting = new FakeChain(fixtureBlocks, { revertCalls: true });
  await withServerFor(
    async (base) => {
      const body = (await (await fetch(`${base}/companies/1/approvals`)).json()) as any;
      const approval = body.approvals[0];
      assert.ok(approval, 'a settled approval must exist');
      assert.equal(approval.allowlist.allowed, null, 'unchecked must be null, not true');
      assert.match(approval.allowlist.reason, /not available/);
    },
    { chain: reverting, deployment },
  );
});

test('the allowlist outcome is reported when the contract answers', async () => {
  const allowed = encodeAbiParameters([{ type: 'bool' }], [true]);
  await withServerFor(
    async (base) => {
      const body = (await (await fetch(`${base}/companies/1/approvals`)).json()) as any;
      assert.equal(body.approvals[0].allowlist.allowed, true);
      assert.equal(body.approvals[0].allowlist.reason, null);
    },
    { chain: new FakeChain(fixtureBlocks, { callResult: allowed }), deployment },
  );
});

test('GET /companies/:id/participants returns the register, empty on v2', async () => {
  const { status, body } = await get('/companies/1/participants');
  assert.equal(status, 200);
  assert.deepEqual(body.participants, [], 'v2 has no ParticipantRegistry, so there are none');
});
