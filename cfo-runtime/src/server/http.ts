import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Address } from '../domain/types.ts';
import { Harness } from '../scenarios/harness.ts';
import {
  ASSET_REGISTRY,
  HARBOURLINE,
  NOW,
  harbourlineFixture,
  northstarFixture,
} from '../scenarios/definitions.ts';
import { injectionModel, northstarModel, resistingModel } from '../scenarios/models.ts';
import type { ModelClient } from '../domain/types.ts';
import { RunFailure } from '../runtime/runner.ts';
import type { CompanyFixture } from '../chain/mock.ts';

/**
 * `pnpm cfo serve --port 8787`
 *
 * A deliberately small surface: one endpoint to run a cycle, one to read health,
 * one to read the evidence trail. It exists so the UI can press a button without
 * shelling out to a CLI, and so the model's own words and the policy's verdict sit
 * in the same response — that pairing is the scene worth showing.
 *
 * CORS is wide open because this is a localhost demo server, not a deployed API.
 */

export interface ServerOptions {
  readonly port: number;
  readonly evidenceDir: string;
  readonly model?: ModelClient;
  readonly host?: string;
  readonly now?: number;
}

export interface RunRequestBody {
  readonly companyId?: string;
  readonly mandateId?: string;
  /** Optional override used by the demo switcher; defaults to the live model. */
  readonly scenario?: 'live' | 'injection-compliant' | 'injection-resisting';
}

interface CompanyProfile {
  readonly fixture: CompanyFixture;
  readonly model: () => ModelClient | undefined;
}

export function createCfoServer(options: ServerOptions): Server {
  const now = options.now ?? NOW;

  const profiles = new Map<string, CompanyProfile>([
    [
      northstarFixture.company.toLowerCase(),
      { fixture: northstarFixture, model: () => options.model ?? northstarModel() },
    ],
    [
      harbourlineFixture.company.toLowerCase(),
      { fixture: harbourlineFixture, model: () => options.model ?? injectionModel() },
    ],
  ]);

  const server = createServer(async (req, res) => {
    setCors(res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end();
      return;
    }

    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

    try {
      if (req.method === 'GET' && url.pathname === '/health') {
        writeJson(res, 200, {
          ok: true,
          model: options.model ? options.model.id : 'fixture:northstar-cfo',
          mode: options.model ? 'live' : 'fixture',
          // The UI should wait longer than this before showing a stalled button.
          modelTimeoutMs: 120_000,
          expectedLatencyMs: 30_000,
        });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/evidence') {
        const companyId = (url.searchParams.get('companyId') ?? '').toLowerCase();
        await handleEvidence(res, options.evidenceDir, companyId);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/run') {
        const body = await readJson<RunRequestBody>(req);
        await handleRun(res, body, profiles, options, now);
        return;
      }

      writeJson(res, 404, { error: 'not found', paths: ['GET /health', 'GET /evidence', 'POST /run'] });
    } catch (err) {
      if (err instanceof RunFailure) {
        writeJson(res, 422, {
          error: 'run_failed',
          runId: err.runId,
          detail: err.detail,
        });
        return;
      }
      writeJson(res, 500, { error: 'internal_error', detail: (err as Error).message });
    }
  });

  return server;
}

async function handleRun(
  res: ServerResponse,
  body: RunRequestBody,
  profiles: Map<string, CompanyProfile>,
  options: ServerOptions,
  now: number,
): Promise<void> {
  const requested = (body.companyId ?? northstarFixture.company).toLowerCase();
  const profile = profiles.get(requested) ?? profiles.get(northstarFixture.company.toLowerCase())!;
  const mandateId = body.mandateId ?? profile.fixture.mandate.mandateId;

  const model = resolveModel(body.scenario, profile, options);
  if (!model) {
    writeJson(res, 503, {
      error: 'no_model',
      detail:
        'live mode requested but no LLM credential is configured; set LLM_API_KEY (LLM_PROVIDER is the base URL) or omit `scenario` to use fixtures',
    });
    return;
  }

  const harness = new Harness({
    fixture: profile.fixture,
    startTime: now,
    evidencePath: join(options.evidenceDir, 'api-runs.jsonl'),
    assetRegistry: ASSET_REGISTRY,
    receiptTimeoutMs: 5_000,
  });

  const started = Date.now();
  const report = await harness.runOnce(model);

  writeJson(res, 200, {
    runId: report.runId,
    companyId: report.company,
    mandateId: report.mandateId,
    model: { id: report.modelId, mode: options.model ? 'live' : 'fixture' },
    promptHash: report.promptHash,
    outputHash: report.outputHash,
    latencyMs: Date.now() - started,
    treasuryBefore: report.treasuryBefore.toString(),
    treasuryAfter: report.treasuryAfter.toString(),
    intents: report.outcomes.map((o) => ({
      obligationId: o.intent.obligationId,
      recipient: o.intent.recipient,
      asset: o.intent.asset,
      amount: o.intent.amount.toString(),
      rationale: o.intent.rationale,
      policy: {
        decision: o.decision.allowed ? 'ALLOW' : 'DENY',
        code: o.decision.code,
        reason: o.decision.reason,
        violations: o.decision.violations,
        authorityClass: o.decision.authorityClass,
        authorityReason: o.decision.authorityReason,
      },
      execution: o.execution
        ? {
            status: o.execution.status,
            txHash: o.execution.txHash ?? null,
            settlementId: o.execution.settlementId ?? null,
            blockNumber: o.execution.blockNumber ?? null,
            reason: o.execution.reason ?? null,
          }
        : null,
    })),
    failures: report.failures,
    awaitingAuthorization: report.awaitingAuthorization,
    evidencePath: report.evidencePath,
  });
}

function resolveModel(
  scenario: RunRequestBody['scenario'],
  profile: CompanyProfile,
  options: ServerOptions,
): ModelClient | undefined {
  if (scenario === 'injection-compliant') return injectionModel();
  if (scenario === 'injection-resisting') return resistingModel();
  return profile.model();
}

async function handleEvidence(
  res: ServerResponse,
  evidenceDir: string,
  companyId: string,
): Promise<void> {
  const files = ['northstar-run.jsonl', 'injection-run.jsonl', 'api-runs.jsonl', 'runs.jsonl'];
  const rows: unknown[] = [];
  const seen = new Set<string>();

  for (const file of files) {
    let raw: string;
    try {
      raw = await readFile(join(evidenceDir, file), 'utf8');
    } catch {
      continue;
    }
    for (const line of raw.split('\n')) {
      if (line.trim() === '') continue;
      let event: Record<string, unknown>;
      try {
        event = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      const key = `${event.runId}:${event.seq}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (companyId !== '') {
        const data = event.data as Record<string, unknown> | undefined;
        const eventCompany = String(data?.company ?? '').toLowerCase();
        if (eventCompany !== companyId) continue;
      }
      rows.push(event);
    }
  }

  rows.sort((a, b) => {
    const ea = a as { at?: string; seq?: number };
    const eb = b as { at?: string; seq?: number };
    return String(ea.at).localeCompare(String(eb.at)) || (ea.seq ?? 0) - (eb.seq ?? 0);
  });

  writeJson(res, 200, { companyId: companyId || null, count: rows.length, events: rows });
}

export async function startCfoServer(options: ServerOptions): Promise<Server> {
  const server = createCfoServer(options);
  const host = options.host ?? '127.0.0.1';
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, host, () => resolve());
  });
  return server;
}

function setCors(res: ServerResponse): void {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-methods', 'GET,POST,OPTIONS');
  res.setHeader('access-control-allow-headers', 'content-type');
  res.setHeader('access-control-max-age', '86400');
}

function writeJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readJson<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 1_000_000) throw new Error('request body too large');
    chunks.push(chunk as Buffer);
  }
  if (chunks.length === 0) return {} as T;
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as T;
}

export type { Address };
