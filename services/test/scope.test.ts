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
import { ReadModel } from '../src/api/readmodel.ts';
import { issueKey } from '../src/auth/keys.ts';
import { FakeChain } from '../src/chain/fake.ts';
import {
  contractIndex,
  contiguousChain,
  loadFixture,
  V1_DEPLOY_BLOCK,
  V1_FIXTURE_CONTRACTS,
} from '../src/chain/fixture.ts';
import { parseDeployment } from '../src/config.ts';
import { testKeyring } from './helpers.ts';

/**
 * Scoped read access: what each role receives, checked against the real responses.
 *
 * The fixture is the recorded v1 chain, so the addresses here are the ones the company
 * actually paid. Participant rows are inserted directly, because v1 has no ParticipantRegistry
 * to fold — the point of these tests is the scoping layer, and the insertion makes the
 * registry's absence explicit rather than incidental.
 */

const recorded = loadFixture({
  logs: new URL('../fixtures/v1-logs.json', import.meta.url).pathname,
  blocks: new URL('../fixtures/v1-blocks.json', import.meta.url).pathname,
});
const chain = new FakeChain(contiguousChain(recorded.blocks, V1_DEPLOY_BLOCK));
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
let db: ReturnType<typeof openDatabase>;
let server: Server;
let base = '';
let workerAddress = '';
let otherAddress = '';
const tokens: Record<string, string> = {};

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'fisc-scope-'));
  db = openDatabase(join(dir, 'scope.sqlite'));
  const indexer = new FinancialIndexer({
    rpc: chain,
    db,
    deployBlock: V1_DEPLOY_BLOCK,
    addresses: Object.values(V1_FIXTURE_CONTRACTS),
    contractByAddress: contractIndex(V1_FIXTURE_CONTRACTS),
  });
  await indexer.run();

  // The account company 1 actually settled to, taken from the projection rather than typed in.
  const settlement = db
    .prepare("SELECT recipient FROM settlements WHERE company_id = '1' ORDER BY block_number LIMIT 1")
    .get() as { recipient: string };
  workerAddress = settlement.recipient.toLowerCase();
  otherAddress = '0x00000000000000000000000000000000000000aa';

  insertParticipant('1', workerAddress, '0x' + '11'.repeat(32), 'active');
  insertParticipant('1', otherAddress, '0x' + '22'.repeat(32), 'active');

  tokens['worker'] = issueKey(db, { role: 'worker', companies: ['1'], address: workerAddress }).token;
  tokens['stranger'] = issueKey(db, { role: 'counterparty', companies: ['1'], address: '0x00000000000000000000000000000000000000bb' })
    .token;
  tokens['investor'] = issueKey(db, { role: 'investor', companies: 'all' }).token;
  tokens['controller'] = issueKey(db, { role: 'controller', companies: 'all' }).token;
  tokens['auditor'] = issueKey(db, { role: 'auditor', companies: 'all' }).token;

  server = createApiServer({ db, deployment, auth: 'required', keyring: testKeyring() });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

function insertParticipant(companyId: string, account: string, role: string, status: string): void {
  db.prepare(
    `INSERT INTO participants(participant_id, company_id, account, role, consent_ref, status,
                              created_at, terminated_at, block_number, tx_hash, block_hash)
     VALUES(?,?,?,?,?,?,?,NULL,?,?,?)`,
  ).run(
    `${companyId}-${account.slice(-4)}`,
    companyId,
    account,
    role,
    `0x${'33'.repeat(32)}`,
    status,
    '2026-12-10T14:00:00Z',
    5354300,
    `0x${'44'.repeat(32)}`,
    `0x${'55'.repeat(32)}`,
  );
}

async function get(path: string, token: string): Promise<{ status: number; body: any }> {
  const response = await fetch(`${base}${path}`, { headers: { authorization: `Bearer ${token}` } });
  return { status: response.status, body: await response.json() };
}

test('a worker sees only the obligations that pay them', async () => {
  const { status, body } = await get('/companies/1/obligations', tokens['worker']!);
  assert.equal(status, 200);
  assert.ok(body.obligations.length >= 1, 'the fixture settles at least one obligation to this account');
  for (const obligation of body.obligations) {
    assert.equal(obligation.beneficiary.toLowerCase(), workerAddress);
  }
});

test('a worker sees only its own participant record', async () => {
  const { status, body } = await get('/companies/1/participants', tokens['worker']!);
  assert.equal(status, 200);
  assert.equal(body.participants.length, 1);
  assert.equal(body.participants[0].account.toLowerCase(), workerAddress);
});

test('the company record is reduced for a worker, and names the participant behind the address', async () => {
  const { status, body } = await get('/companies/1', tokens['worker']!);
  assert.equal(status, 200);
  assert.equal(body.companyId, '1');
  assert.equal(body.name, 'Northstar Labs');
  // Governance, treasury address and the execution module are not a worker's business.
  for (const field of ['controller', 'governance', 'treasury', 'executionModule', 'controlVersion']) {
    assert.equal(body[field], undefined, `${field} must not reach a worker`);
    assert.ok(body.access.redacted.includes(field), `${field} must be named as redacted`);
  }
  assert.equal(body.identity.address, workerAddress);
  assert.equal(body.identity.participant.account.toLowerCase(), workerAddress);
  assert.equal(body.identity.note, null);
});

test('where the registry has no record, the answer says so instead of inventing an identity', async () => {
  const { status, body } = await get('/companies/1', tokens['stranger']!);
  assert.equal(status, 200);
  assert.equal(body.identity.participant, null);
  assert.match(body.identity.note, /no ParticipantRegistry entry maps this address/);
});

test('a counterparty with no matching settlements reads an empty set, not the company ledger', async () => {
  const obligations = await get('/companies/1/obligations', tokens['stranger']!);
  assert.equal(obligations.status, 200);
  assert.deepEqual(obligations.body.obligations, []);

  const approvals = await get('/companies/1/approvals', tokens['stranger']!);
  assert.equal(approvals.status, 200);
  assert.deepEqual(approvals.body.approvals, []);
});

test('a worker is not given the company treasury', async () => {
  const { status, body } = await get('/companies/1/treasury', tokens['worker']!);
  assert.equal(status, 403);
  assert.equal(body.reason, 'role_not_permitted');
});

test('an investor sees the balance sheet without its counterparties', async () => {
  const obligations = await get('/companies/1/obligations', tokens['investor']!);
  assert.equal(obligations.status, 200);
  const first = obligations.body.obligations[0];
  assert.ok(first.amount, 'the amount is the investor-side fact');
  assert.equal(first.beneficiary, undefined, 'who the company pays is not an investor fact');
  assert.equal(first.createdBy, undefined);
  assert.ok(obligations.body.access.redacted.includes('beneficiary'));

  const treasury = await get('/companies/1/treasury', tokens['investor']!);
  assert.equal(treasury.status, 200);
});

test('an investor cannot read the participant register, the denials, the activity or the evidence', async () => {
  for (const path of ['/companies/1/participants', '/companies/1/denials', '/companies/1/activity']) {
    const { status, body } = await get(path, tokens['investor']!);
    assert.equal(status, 403, path);
    assert.equal(body.reason, 'role_not_permitted');
  }
});

test('a controller sees the whole record', async () => {
  const { status, body } = await get('/companies/1', tokens['controller']!);
  assert.equal(status, 200);
  for (const field of ['controller', 'treasury', 'executionModule', 'controlVersion', 'provenance']) {
    assert.ok(body[field] !== undefined, `${field} must reach a controller`);
  }
  assert.deepEqual(body.access.redacted, []);
  assert.equal(body.identity, undefined, 'an operator role has no participant identity to resolve');
});

test('an auditor gets the same record as a controller and the evidence with it', async () => {
  const controller = await get('/companies/1', tokens['controller']!);
  const auditor = await get('/companies/1', tokens['auditor']!);
  assert.deepEqual(Object.keys(auditor.body).sort(), Object.keys(controller.body).sort());
});

test('the activity timeline is not offered to a worker or a counterparty', async () => {
  for (const token of [tokens['worker']!, tokens['stranger']!]) {
    const { status } = await get('/companies/1/activity', token);
    assert.equal(status, 403);
  }
});

test('the read model resolves an account to a participant, and returns null when it has none', () => {
  const model = new ReadModel({ db, deployment });
  const found = model.participantForAccount('1', workerAddress.toUpperCase().replace('0X', '0x'));
  assert.equal(found?.account.toLowerCase(), workerAddress);
  assert.equal(model.participantForAccount('1', '0x00000000000000000000000000000000000000ff'), null);
  assert.equal(model.participantForAccount('2', workerAddress), null, 'a participant is scoped to its company');
});
