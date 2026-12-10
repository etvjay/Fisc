import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startCfoServer } from '../src/server/http.ts';
import { NORTHSTAR, NOW } from '../src/scenarios/definitions.ts';

/**
 * The HTTP surface the UI integrates against. Asserted here so the UI thread can
 * rely on the shapes without a round trip: run returns intents with verdicts and
 * hashes, health reports mode and latency expectations, evidence returns rows.
 */

let server: Server;
let base: string;
let dir: string;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cfo-server-'));
  server = await startCfoServer({ port: 0, evidenceDir: dir, now: NOW });
  const addr = server.address() as AddressInfo;
  base = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(dir, { recursive: true, force: true });
});

describe('GET /health', () => {
  test('reports ok, mode, and the timing the UI should budget for', async () => {
    const res = await fetch(`${base}/health`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.equal(body.ok, true);
    assert.equal(body.mode, 'fixture');
    assert.equal(typeof body.model, 'string');
    assert.equal(body.modelTimeoutMs, 120_000);
    assert.equal(body.expectedLatencyMs, 30_000);
  });

  test('sets permissive CORS headers', async () => {
    const res = await fetch(`${base}/health`);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
  });
});

describe('POST /run', () => {
  test('returns the intents, the verdicts with reasons, and the tx hashes', async () => {
    const res = await fetch(`${base}/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ companyId: NORTHSTAR.company, mandateId: NORTHSTAR.mandateId }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;

    assert.equal(body.companyId, NORTHSTAR.company);
    assert.equal(body.intents.length, 2);

    const allowed = body.intents.find((i: { policy: { decision: string } }) => i.policy.decision === 'ALLOW');
    const denied = body.intents.find((i: { policy: { decision: string } }) => i.policy.decision === 'DENY');
    assert.ok(allowed, 'one intent is allowed');
    assert.ok(denied, 'one intent is denied');
    assert.ok(allowed.execution.txHash, 'the allowed intent carries a tx hash');
    assert.equal(allowed.execution.status, 'settled');
    assert.equal(denied.execution, null, 'the denied intent has no execution');
    assert.match(denied.policy.reason, /per-transaction cap/);
    assert.equal(body.treasuryAfter, '85000000', '6-decimal base units');
  });

  test('defaults to the Northstar company when the body is empty', async () => {
    const res = await fetch(`${base}/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.equal(body.companyId, NORTHSTAR.company);
  });

  test('returns 422 with a readable detail when the model output is unusable', async () => {
    const bad = await startCfoServer({
      port: 0,
      evidenceDir: dir,
      now: NOW,
      model: {
        id: 'test:malformed',
        propose: async () => ({ modelId: 'test:malformed', raw: 'not json', latencyMs: 1 }),
      },
    });
    const addr = bad.address() as AddressInfo;
    try {
      const res = await fetch(`http://127.0.0.1:${addr.port}/run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ companyId: NORTHSTAR.company }),
      });
      assert.equal(res.status, 422);
      const body = (await res.json()) as any;
      assert.equal(body.error, 'run_failed');
      assert.match(body.detail, /schema validation/);
    } finally {
      await new Promise<void>((resolve) => bad.close(() => resolve()));
    }
  });
});

describe('GET /evidence', () => {
  test('returns the recorded events after a run', async () => {
    await fetch(`${base}/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ companyId: NORTHSTAR.company }),
    });
    const res = await fetch(`${base}/evidence?companyId=${NORTHSTAR.company}`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.ok(body.count > 0);
    const kinds = body.events.map((e: { kind: string }) => e.kind);
    assert.ok(kinds.includes('run.started'));
    assert.ok(kinds.includes('model.responded'));
    assert.ok(kinds.includes('intent.decided'));
  });

  test('filters by company', async () => {
    const res = await fetch(`${base}/evidence?companyId=0x${'00'.repeat(20)}`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.equal(body.count, 0);
  });
});

describe('routing', () => {
  test('unknown paths 404 with the available routes', async () => {
    const res = await fetch(`${base}/nope`);
    assert.equal(res.status, 404);
    const body = (await res.json()) as any;
    assert.ok(Array.isArray(body.paths));
  });

  test('OPTIONS preflight succeeds', async () => {
    const res = await fetch(`${base}/run`, { method: 'OPTIONS' });
    assert.equal(res.status, 204);
  });
});

export type { AddressInfo };
