import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/db/database.ts';
import { FinancialIndexer } from '../src/indexer/indexer.ts';
import { createApiServer, ENDPOINTS, ApiConfigError } from '../src/api/server.ts';
import { authenticate, issueKey, listKeys, revokeKey, ApiKeyError } from '../src/auth/keys.ts';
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
 * Authentication and authorisation, exercised over real HTTP: the status codes here are the
 * ones a caller receives, not a predicate's return value.
 *
 * Every test uses a key issued by `issueKey`, which is the same function `pnpm key issue`
 * calls, so a pass here is a pass for the CLI path too.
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

const tokens: Record<string, string> = {};

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'fisc-auth-'));
  db = openDatabase(join(dir, 'auth.sqlite'));
  const indexer = new FinancialIndexer({
    rpc: chain,
    db,
    deployBlock: V1_DEPLOY_BLOCK,
    addresses: Object.values(V1_FIXTURE_CONTRACTS),
    contractByAddress: contractIndex(V1_FIXTURE_CONTRACTS),
  });
  await indexer.run();

  tokens['controller'] = issueKey(db, { role: 'controller', companies: 'all', label: 'ops controller' }).token;
  tokens['auditor'] = issueKey(db, { role: 'auditor', companies: ['1', '2'], label: 'Acme audit' }).token;
  tokens['company1'] = issueKey(db, { role: 'auditor', companies: ['1'], label: 'company 1 only' }).token;
  tokens['investor'] = issueKey(db, { role: 'investor', companies: 'all', label: 'fund' }).token;
  tokens['ops'] = issueKey(db, { role: 'ops', companies: 'all', label: 'ops' }).token;
  const revoked = issueKey(db, { role: 'controller', companies: 'all', label: 'retired' });
  tokens['revoked'] = revoked.token;
  revokeKey(db, revoked.keyId);

  server = createApiServer({ db, deployment, auth: 'required', keyring: testKeyring() });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

async function call(
  method: 'GET' | 'POST',
  path: string,
  token: string | null,
  body?: string,
): Promise<{ status: number; body: any; headers: Headers }> {
  const headers: Record<string, string> = {};
  if (token !== null) headers['authorization'] = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${base}${path}`, { method, headers, ...(body === undefined ? {} : { body }) });
  return { status: response.status, body: await response.json(), headers: response.headers };
}

test('every endpoint answers 401 without a token', async () => {
  for (const endpoint of ENDPOINTS) {
    const [method, template] = endpoint.split(' ') as [string, string];
    const path = template
      .replace(':id', '1')
      .replace(':digest', `0x${'11'.repeat(32)}`);
    const { status, body, headers } = await call(method as 'GET' | 'POST', path, null);
    assert.equal(status, 401, `${endpoint} answered ${status} without a token`);
    assert.equal(body.error, 'unauthorized');
    assert.match(headers.get('www-authenticate') ?? '', /^Bearer /, `${endpoint} did not challenge for a bearer token`);
  }
});

test('a malformed or unknown token answers 401', async () => {
  assert.equal((await call('GET', '/companies', 'not-a-token')).status, 401);
  assert.equal((await call('GET', '/companies', 'fisc_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')).status, 401);
  const basic = await fetch(`${base}/companies`, { headers: { authorization: 'Basic dXNlcjpwYXNz' } });
  assert.equal(basic.status, 401);
});

test('a revoked key answers 401, not 403', async () => {
  const { status } = await call('GET', '/companies', tokens['revoked']!);
  assert.equal(status, 401);
});

test('an out-of-scope company answers 403 with a reason, before existence is decided', async () => {
  const forbidden = await call('GET', '/companies/2/obligations', tokens['company1']!);
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.body.reason, 'company_out_of_scope');
  assert.deepEqual(forbidden.body.companyScope, ['1']);

  // Company 99 does not exist. A key scoped to company 1 must learn that from a 403, not from
  // a 404 that would confirm how companies are numbered.
  const missing = await call('GET', '/companies/99', tokens['company1']!);
  assert.equal(missing.status, 403);
  assert.equal(missing.body.reason, 'company_out_of_scope');
});

test('an in-scope company answers 200 and names the key that asked', async () => {
  const { status, body } = await call('GET', '/companies/1/obligations', tokens['company1']!);
  assert.equal(status, 200);
  assert.equal(body.access.authenticated, true);
  assert.equal(body.access.role, 'auditor');
  assert.deepEqual(body.access.companyScope, ['1']);
  assert.ok(body.access.keyId.startsWith('k_'));
});

test('GET /companies lists only the companies in scope', async () => {
  const scoped = await call('GET', '/companies', tokens['company1']!);
  assert.deepEqual(scoped.body.companies.map((c: any) => c.companyId), ['1']);

  const all = await call('GET', '/companies', tokens['controller']!);
  assert.deepEqual(all.body.companies.map((c: any) => c.companyId), ['1', '2']);
});

test('a role outside the route answers 403 role_not_permitted and is told which roles may', async () => {
  const investor = await call('GET', '/companies/1/participants', tokens['investor']!);
  assert.equal(investor.status, 403);
  assert.equal(investor.body.reason, 'role_not_permitted');
  assert.ok(investor.body.permittedRoles.includes('auditor'));

  const evidence = await call('GET', `/settlements/0x${'11'.repeat(32)}/evidence`, tokens['ops']!);
  assert.equal(evidence.status, 403);
  assert.equal(evidence.body.reason, 'role_not_permitted');

  const run = await call('POST', '/companies/1/run', tokens['auditor']!, '{}');
  assert.equal(run.status, 403);
  assert.equal(run.body.reason, 'role_not_permitted');
});

test('an out-of-scope evidence digest answers 403 rather than 404', async () => {
  const approvals = await call('GET', '/companies/2/approvals', tokens['controller']!);
  // Company 2 has no settled approval in the fixture; take a company 1 digest from its own
  // approvals and ask for it with a key scoped to company 2 only.
  const companyOne = await call('GET', '/companies/1/approvals', tokens['controller']!);
  assert.equal(approvals.status, 200);
  const digest = companyOne.body.approvals[0].settlementDigest as string;

  const companyTwoKey = issueKey(db, { role: 'auditor', companies: ['2'] }).token;
  const { status, body } = await call('GET', `/settlements/${digest}/evidence`, companyTwoKey);
  assert.equal(status, 403);
  assert.equal(body.reason, 'company_out_of_scope');
});

test('a development server serves anonymously on loopback and says so', async () => {
  const dev = createApiServer({ db, deployment, auth: 'development', keyring: testKeyring() });
  await new Promise<void>((resolve) => dev.listen(0, '127.0.0.1', resolve));
  const devBase = `http://127.0.0.1:${(dev.address() as AddressInfo).port}`;
  try {
    const response = await fetch(`${devBase}/companies`);
    assert.equal(response.status, 200);
    const body = (await response.json()) as any;
    assert.equal(body.access.authenticated, false);
    assert.equal(body.access.role, 'controller');
    assert.equal(body.access.companyScope, 'all');
  } finally {
    dev.close();
  }
});

test('a development server refuses to bind anywhere but loopback', async () => {
  // The whole point of the guard: an unauthenticated server must not be able to reach a
  // public interface by accident. Each of these is a way that would have happened.
  const attempts: Array<() => Server> = [
    () => createApiServer({ db, deployment, auth: 'development' }).listen(0, '0.0.0.0'),
    () => createApiServer({ db, deployment, auth: 'development' }).listen(0),
    () => createApiServer({ db, deployment, auth: 'development' }).listen({ port: 0, host: '0.0.0.0' }),
    () => createApiServer({ db, deployment, auth: 'development' }).listen({ port: 0 }),
    () => createApiServer({ db, deployment, auth: 'development' }).listen(0, '192.168.1.10'),
  ];
  for (const attempt of attempts) {
    assert.throws(attempt, ApiConfigError, 'a development server bound to a non-loopback host');
  }

  // Loopback in its several spellings is still allowed.
  const allowed = createApiServer({ db, deployment, auth: 'development' });
  await new Promise<void>((resolve) => allowed.listen(0, '::1', resolve));
  allowed.close();
});

test('a server refuses to start without saying which auth mode it is in', () => {
  const options = { db, deployment } as unknown as Parameters<typeof createApiServer>[0];
  assert.throws(() => createApiServer(options), ApiConfigError);
});

test('an issued key is stored hashed and never recoverable', () => {
  const issued = issueKey(db, { role: 'auditor', companies: ['1'], label: 'hash check' });
  const row = db
    .prepare('SELECT token_hash FROM api_keys WHERE key_id = ?')
    .get(issued.keyId) as { token_hash: string };
  assert.notEqual(row.token_hash, issued.token);
  assert.match(row.token_hash, /^[0-9a-f]{64}$/);
  assert.ok(!row.token_hash.includes(issued.token));

  const listed = listKeys(db).find((key) => key.keyId === issued.keyId)!;
  assert.ok(!JSON.stringify(listed).includes(issued.token), 'the token must not come back from list');
  assert.ok(issued.token.startsWith('fisc_'));

  const outcome = authenticate(db, `Bearer ${issued.token}`);
  assert.equal(outcome.ok, true);
});

test('a key cannot be issued with a role that does not exist, or without a scope', () => {
  assert.throws(() => issueKey(db, { role: 'admin', companies: 'all' }), ApiKeyError);
  assert.throws(() => issueKey(db, { role: 'auditor', companies: [] }), ApiKeyError);
  assert.throws(() => issueKey(db, { role: 'auditor', companies: ['one'] }), ApiKeyError);
  // A worker or counterparty key without an address could only ever read everything or
  // nothing, so it is refused at issue time rather than silently scoped to nothing.
  assert.throws(() => issueKey(db, { role: 'worker', companies: ['1'] }), ApiKeyError);
  assert.throws(
    () => issueKey(db, { role: 'worker', companies: ['1'], address: '0xnot-an-address' }),
    ApiKeyError,
  );
});

test('revoking is idempotent and says so', async () => {
  const issued = issueKey(db, { role: 'ops', companies: ['1'] });
  assert.equal((await call('GET', '/health', issued.token)).status, 200);
  assert.equal(revokeKey(db, issued.keyId), true);
  assert.equal(revokeKey(db, issued.keyId), false);
  assert.equal(revokeKey(db, 'k_deadbeef'), false);
  assert.equal((await call('GET', '/health', issued.token)).status, 401);
});
