import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/db/database.ts';
import { FinancialIndexer } from '../src/indexer/indexer.ts';
import { createApiServer, ENDPOINTS } from '../src/api/server.ts';
import { EvidenceStore } from '../src/evidence/service.ts';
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
 * `docs/API.md` claims to describe what the server returns. This test holds it to that:
 * every documented endpoint path is served, and the documented top-level keys match the
 * real response for each. A doc that drifts from the server is a lie with good formatting,
 * and this project has already shipped one of those.
 */

const doc = readFileSync(new URL('../../docs/API.md', import.meta.url), 'utf8');

/**
 * Prose assertions run against the doc with whitespace collapsed.
 *
 * Line wrapping is not content: a markdown reflow moves a word across a line break without
 * changing what the document says, and a regex that requires two words to be adjacent turns
 * every rewrap into a red suite. `doc` stays raw for the structural checks below, which are
 * anchored to headings and fenced examples (`^## `, `\`\`\`json`) and need the real line
 * structure. Anything asserting a phrase uses `prose`.
 */
const prose = doc.replace(/\s+/g, ' ');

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

const dir = mkdtempSync(join(tmpdir(), 'fisc-docs-'));
const db = openDatabase(join(dir, 'docs.sqlite'));

test.before(async () => {
  const indexer = new FinancialIndexer({
    rpc: chain,
    db,
    deployBlock: V1_DEPLOY_BLOCK,
    addresses: Object.values(V1_FIXTURE_CONTRACTS),
    contractByAddress: contractIndex(V1_FIXTURE_CONTRACTS),
  });
  await indexer.run();
});

test.after(() => rmSync(dir, { recursive: true, force: true }));

test('every endpoint in the doc exists in the router and vice versa', () => {
  const documented = [...doc.matchAll(/^## `(GET|POST) ([^`]+)`/gm)].map(
    (match) => `${match[1]} ${match[2]!.split('?')[0]}`,
  );
  assert.deepEqual(documented.sort(), [...ENDPOINTS].sort());
});

async function withServer(fn: (base: string) => Promise<void>): Promise<void> {
  const server = createApiServer({ db, deployment, auth: 'development', keyring: testKeyring() });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await fn(base);
  } finally {
    server.close();
  }
}

/**
 * Pull the first JSON block that follows a documented endpoint heading, so the assertion is
 * against the example a reader would copy.
 */
function documentedExample(heading: string): Record<string, unknown> | null {
  const start = doc.indexOf(heading);
  if (start < 0) return null;
  const fence = doc.indexOf('```json', start);
  if (fence < 0) return null;
  const bodyStart = doc.indexOf('\n', fence) + 1;
  const end = doc.indexOf('```', bodyStart);
  const raw = doc.slice(bodyStart, end);
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
}

test('GET /health documented keys match the live response', async () => {
  await withServer(async (base) => {
    const body = (await (await fetch(`${base}/health`)).json()) as Record<string, unknown>;
    const example = documentedExample('## `GET /health`');
    assert.ok(example, 'the doc has no parseable example for /health');
    assert.deepEqual(Object.keys(body).sort(), Object.keys(example).sort());
    assert.deepEqual(Object.keys(body['indexer'] as object).sort(), Object.keys(example['indexer'] as object).sort());
  });
});

test('GET /companies/:id documented keys match the live response', async () => {
  await withServer(async (base) => {
    const body = (await (await fetch(`${base}/companies/1`)).json()) as Record<string, unknown>;
    const example = documentedExample('## `GET /companies/:id`\n');
    assert.ok(example);
    assert.deepEqual(Object.keys(body).sort(), Object.keys(example).sort());
  });
});

test('GET /companies/:id/treasury documented keys match the live response', async () => {
  await withServer(async (base) => {
    const body = (await (await fetch(`${base}/companies/2/treasury`)).json()) as Record<string, unknown>;
    const example = documentedExample('## `GET /companies/:id/treasury`');
    assert.ok(example);
    assert.deepEqual(Object.keys(body).sort(), Object.keys(example).sort());
    const balance = (body['balances'] as Record<string, unknown>[])[0]!;
    const exampleBalance = (example['balances'] as Record<string, unknown>[])[0]!;
    assert.deepEqual(Object.keys(balance).sort(), Object.keys(exampleBalance).sort());
  });
});

test('GET /companies/:id/approvals documented bound tuple is what the server returns', async () => {
  await withServer(async (base) => {
    const body = (await (await fetch(`${base}/companies/1/approvals`)).json()) as Record<string, unknown>;
    const example = documentedExample('## `GET /companies/:id/approvals`');
    assert.ok(example);
    const live = (body['approvals'] as Record<string, unknown>[])[0]!;
    const documented = (example['approvals'] as Record<string, unknown>[])[0]!;
    assert.deepEqual(
      Object.keys(live['bound'] as object).sort(),
      Object.keys(documented['bound'] as object).sort(),
    );
    assert.equal(live['settlementDigest'], documented['settlementDigest']);
    assert.equal(live['transactionHash'], documented['transactionHash']);
  });
});

test('GET /settlements/:digest/evidence documented shape matches a stored and verified record', async () => {
  let digest = '';
  await withServer(async (base) => {
    const payload = (await (await fetch(`${base}/companies/1/approvals`)).json()) as {
      approvals: { settlementDigest: string }[];
    };
    digest = payload.approvals[0]!.settlementDigest;
  });
  assert.ok(digest.startsWith('0x'), 'an approval must exist in the fixture');

  new EvidenceStore(db, testKeyring()).put({
    settlementDigest: digest,
    policyVersion: 'policy-v1',
    source: 'runtime-trail',
    context: { obligationId: '1', decision: 'allow' },
  });

  await withServer(async (base) => {
    const body = (await (await fetch(`${base}/settlements/${digest}/evidence`)).json()) as Record<string, unknown>;
    const example = documentedExample('## `GET /settlements/:digest/evidence`');
    assert.ok(example);
    assert.deepEqual(Object.keys(body).sort(), Object.keys(example).sort());
    assert.deepEqual(Object.keys(body['onchain'] as object).sort(), Object.keys(example['onchain'] as object).sort());
    assert.deepEqual(Object.keys(body['offchain'] as object).sort(), Object.keys(example['offchain'] as object).sort());
  });
});

test('the doc states the 6-decimal asset and the RFC 3339 timestamps it actually emits', () => {
  assert.match(prose, /6 decimals/);
  assert.match(prose, /RFC 3339 UTC/);
  assert.ok(prose.includes('0xabdb48d28dfc81e0e112778157f6de5a2ac7aecb736c31902f871c5c8bfb3eda'));
});
