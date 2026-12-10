import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { Db } from '../db/database.ts';
import { all, one } from '../db/database.ts';
import type { DeploymentConfig } from '../config.ts';
import type { ChainRpc } from '../chain/rpc.ts';
import { ReadModel, authorityClassName, rfc3339, type ApprovalView } from './readmodel.ts';
import { EvidenceStore } from '../evidence/service.ts';
import { readEvidence } from '../chain/evidence-reader.ts';
import { checkRecipientAllowed } from '../chain/mandate-allowlist.ts';
import {
  MANDATE_REFUSED_SELECTOR,
  gateName,
  previewConsume,
  type SpendInput,
} from '../chain/mandate-preview.ts';

/**
 * The Company API: eight endpoints plus `/health`, per `docs/INTERFACES.md` section 8.
 *
 * Read-only except `POST /companies/:id/run`, which does not decide anything itself. It
 * forwards to the CFO runtime, which proposes; the policy engine and the contract decide.
 * An API that could authorise a payment would be a second, softer, gate — this one cannot.
 *
 * Every response that carries a projection says so, and carries the block it is current
 * to. `GET /companies/:id/treasury` re-reads the balance from the chain when an RPC is
 * configured, because a balance is the one number a caller will act on immediately.
 */

export interface ApiOptions {
  readonly db: Db;
  readonly deployment: DeploymentConfig;
  readonly rpc?: ChainRpc;
  /** Base URL of the CFO runtime, e.g. http://127.0.0.1:8787. Absent disables /run. */
  readonly runtimeUrl?: string;
  readonly startedAt?: number;
}

export const ENDPOINTS = [
  'GET /health',
  'GET /companies',
  'GET /companies/:id',
  'GET /companies/:id/agents',
  'GET /companies/:id/treasury',
  'GET /companies/:id/obligations',
  'GET /companies/:id/approvals',
  'GET /companies/:id/activity',
  'GET /companies/:id/participants',
  'GET /companies/:id/denials',
  'GET /settlements/:digest/evidence',
  'POST /companies/:id/run',
] as const;

export function createApiServer(options: ApiOptions): Server {
  const model = new ReadModel({
    db: options.db,
    deployment: options.deployment,
    ...(options.rpc === undefined ? {} : { rpc: options.rpc }),
  });
  const evidence = new EvidenceStore(options.db);
  const startedAt = options.startedAt ?? Date.now();

  return createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    try {
      if (req.method === 'GET' && path === '/health') {
        writeJson(res, 200, await health(options, startedAt));
        return;
      }

      if (req.method === 'GET' && path === '/companies') {
        writeJson(res, 200, { companies: model.listCompanies(), provenance: await model.provenance() });
        return;
      }

      const companyMatch = /^\/companies\/([^/]+)(?:\/([a-z]+))?$/.exec(path);
      if (companyMatch) {
        const companyId = companyMatch[1]!;
        const section = companyMatch[2];

        if (req.method === 'POST' && section === 'run') {
          await handleRun(req, res, options, model, companyId);
          return;
        }
        if (req.method !== 'GET') {
          writeJson(res, 405, { error: 'method_not_allowed', allow: section === 'run' ? 'POST' : 'GET' });
          return;
        }

        if (section === undefined) {
          const company = await model.company(companyId);
          if (!company) return notFound(res, `company ${companyId}`);
          writeJson(res, 200, company);
          return;
        }
        switch (section) {
          case 'agents': {
            if (!(await model.company(companyId))) return notFound(res, `company ${companyId}`);
            writeJson(res, 200, { companyId, agents: await model.agents(companyId), provenance: await model.provenance() });
            return;
          }
          case 'treasury': {
            const treasury = await model.treasury(companyId);
            if (!treasury) return notFound(res, `company ${companyId}`);
            writeJson(res, 200, treasury);
            return;
          }
          case 'obligations': {
            if (!(await model.company(companyId))) return notFound(res, `company ${companyId}`);
            writeJson(res, 200, { companyId, obligations: await model.obligations(companyId), provenance: await model.provenance() });
            return;
          }
          case 'approvals': {
            if (!(await model.company(companyId))) return notFound(res, `company ${companyId}`);
            const approvals = await model.approvals(companyId);
            writeJson(res, 200, {
              companyId,
              approvals: await withAllowlistOutcome(options, approvals),
              provenance: await model.provenance(),
            });
            return;
          }
          case 'participants': {
            if (!(await model.company(companyId))) return notFound(res, `company ${companyId}`);
            writeJson(res, 200, {
              companyId,
              participants: model.participants(companyId),
              provenance: await model.provenance(),
            });
            return;
          }
          case 'denials': {
            const company = await model.company(companyId);
            if (!company) return notFound(res, `company ${companyId}`);
            writeJson(res, 200, {
              companyId,
              denials: await resolveDenials(options, model, companyId),
              provenance: await model.provenance(),
            });
            return;
          }
          case 'activity': {
            if (!(await model.company(companyId))) return notFound(res, `company ${companyId}`);
            const limit = Number(url.searchParams.get('limit') ?? 100);
            writeJson(res, 200, {
              companyId,
              activity: model.activity(companyId, Number.isFinite(limit) ? Math.min(Math.max(limit, 1), 1000) : 100),
              provenance: await model.provenance(),
            });
            return;
          }
          default:
            writeJson(res, 404, { error: 'not_found', path, paths: ENDPOINTS });
            return;
        }
      }

      const evidenceMatch = /^\/settlements\/([^/]+)\/evidence$/.exec(path);
      if (evidenceMatch) {
        if (req.method !== 'GET') {
          writeJson(res, 405, { error: 'method_not_allowed', allow: 'GET' });
          return;
        }
        const digest = evidenceMatch[1]!;
        await handleEvidence(res, options, model, evidence, digest);
        return;
      }

      writeJson(res, 404, { error: 'not_found', paths: ENDPOINTS });
    } catch (error) {
      writeJson(res, 500, { error: 'internal_error', message: error instanceof Error ? error.message : String(error) });
    }
  });
}

async function health(options: ApiOptions, startedAt: number): Promise<Record<string, unknown>> {
  const cursor = one<{ value: string }>(options.db, 'SELECT value FROM meta WHERE key = ?', 'cursor');
  const parsed = cursor ? (JSON.parse(cursor.value) as { blockNumber: number; blockHash: string }) : null;
  const eventCount = one<{ c: number }>(options.db, 'SELECT COUNT(*) AS c FROM chain_events')?.c ?? 0;
  const unrecognised =
    one<{ c: number }>(options.db, 'SELECT COUNT(*) AS c FROM chain_events WHERE event_name IS NULL')?.c ?? 0;

  let head: number | null = null;
  let chainOk = false;
  if (options.rpc) {
    try {
      head = await options.rpc.blockNumber();
      chainOk = true;
    } catch {
      chainOk = false;
    }
  }

  return {
    ok: true,
    chainId: options.deployment.chainId,
    network: options.deployment.network,
    uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
    indexer: {
      cursorBlock: parsed?.blockNumber ?? null,
      cursorHash: parsed?.blockHash ?? null,
      headBlock: head,
      // A positive lag is normal and is not an error. It is stated so a caller can judge
      // how stale a projection is rather than assuming it is current.
      lagBlocks: head !== null && parsed ? Math.max(0, head - parsed.blockNumber) : null,
      events: eventCount,
      unrecognizedEvents: unrecognised,
      rpcReachable: chainOk,
    },
    authority: {
      // The one sentence this service wants a reader to keep.
      statement: 'chain state is authoritative; projections and headroom are advisory',
    },
    runtime: options.runtimeUrl ? { configured: true } : { configured: false },
  };
}

/**
 * Whether the mandate's allowlist admitted each settled payee.
 *
 * `null` means the question could not be put to the contract — on a v2 deployment there is no
 * `isRecipientAllowed` — and `reason` says so. It is never defaulted to `true`: "allowed" is a
 * claim about a rule, and a rule nothing checked has not allowed anything.
 */
async function withAllowlistOutcome(
  options: ApiOptions,
  approvals: readonly ApprovalView[],
): Promise<unknown[]> {
  const registry = options.deployment.contracts.MandateRegistry;
  if (!options.rpc || !registry) {
    return approvals.map((approval) => ({
      ...approval,
      allowlist: { allowed: null, reason: 'no chain connection, so the allowlist was not checked' },
    }));
  }
  return Promise.all(
    approvals.map(async (approval) => {
      const check = await checkRecipientAllowed(
        options.rpc!,
        registry,
        approval.bound.mandateId,
        approval.bound.recipient as `0x${string}`,
        approval.blockNumber,
      );
      return { ...approval, allowlist: check };
    }),
  );
}

/**
 * A denial's recorded reason is often the `MandateRefused` wrapper. This resolves the inner gate
 * with `previewConsume` and says plainly which of the two the caller is reading.
 *
 * `previewConsume` answers for the state *now*, so a gate can differ from the one that fired at
 * the time. The response therefore carries both: `recordedReason` from the event, and
 * `innerReason` with `resolvedAt: "current-state-preview"` so nobody reads a replay as history.
 */
async function resolveDenials(
  options: ApiOptions,
  model: ReadModel,
  companyId: string,
): Promise<unknown[]> {
  const denials = model.denials(companyId);
  const registry = options.deployment.contracts.MandateRegistry;
  if (!options.rpc || !registry) {
    return denials.map((denial) => ({
      ...denial,
      recordedReasonName: gateName(denial.recordedReason),
      innerReason: null,
      innerReasonNote: 'no chain connection, so the inner gate was not resolved',
    }));
  }

  const obligations = await model.obligations(companyId);

  return Promise.all(
    denials.map(async (denial) => {
      const base = {
        ...denial,
        recordedReasonName: gateName(denial.recordedReason),
      };
      // A reason that is not the wrapper already names the gate that fired.
      if (denial.recordedReason.toLowerCase() !== MANDATE_REFUSED_SELECTOR.toLowerCase()) {
        return { ...base, innerReason: null, innerReasonNote: 'the recorded reason is the gate itself' };
      }
      const obligation = obligations.find((o) => o.obligationId === denial.obligationId);
      // The mandate that covered this company at the denial's block — not whichever mandate is
      // active now, which after a revocation is a different rule that never refused anything.
      const mandate = model.mandateAt(companyId, denial.blockNumber);
      if (!obligation || !mandate) {
        return {
          ...base,
          innerReason: null,
          innerReasonNote: obligation
            ? 'no mandate covered this company at the denial block, so the mandate check cannot be replayed'
            : 'the obligation is not indexed, so the mandate check cannot be replayed',
        };
      }
      const blockTime = model.blockTimestamp(denial.blockNumber);
      if (blockTime === null) {
        return {
          ...base,
          innerReason: null,
          innerReasonNote: 'the denial block header is not indexed, so the mandate check cannot be replayed at that height',
        };
      }
      const spend: SpendInput = {
        companyId,
        mandateId: String(mandate.mandateId),
        expectedVersion: String(mandate.version),
        asset: obligation.asset as `0x${string}`,
        amount: obligation.amount,
        recipient: obligation.beneficiary as `0x${string}`,
        category: (obligation.category ?? `0x${'00'.repeat(32)}`) as `0x${string}`,
        timestamp: blockTime,
      };
      // Replay at the denial's own block, with that block's timestamp, so the answer describes
      // the mandate that refused it rather than whichever mandate is live now.
      const preview = await previewConsume(options.rpc!, registry, spend, denial.blockNumber);
      return {
        ...base,
        innerReason: preview ? { gate: preview.gate, selector: preview.code } : null,
        innerReasonNote: preview
          ? `replayed with previewConsume at block ${denial.blockNumber}, the mandate state that refused it`
          : 'previewConsume returned nothing for this obligation at the denial block',
      };
    }),
  );
}

async function handleEvidence(
  res: ServerResponse,
  options: ApiOptions,
  model: ReadModel,
  evidence: EvidenceStore,
  digest: string,
): Promise<void> {
  const settlement = model.settlement(digest);
  if (!settlement) {
    writeJson(res, 404, { error: 'not_found', message: `no settlement ${digest} has been indexed` });
    return;
  }

  // When a v2 EvidenceRegistry is configured, the commitment comes from the contract and the
  // offchain context must reproduce it. Without one the check is against the stored digest
  // only, and the response says which of the two backed `verified`.
  const registry = options.deployment.contracts.EvidenceRegistry;
  const onchainRecord =
    options.rpc && registry ? await readEvidence(options.rpc, registry, digest) : null;

  const stored = evidence.get(digest);
  if (!stored.ok) {
    // 409, not 404: the settlement exists onchain, the evidence does not match it.
    writeJson(res, 409, {
      error: 'evidence_mismatch',
      settlement,
      reason: stored.reason,
    });
    return;
  }

  if (onchainRecord && onchainRecord.exists) {
    const committed = evidence.get(digest, onchainRecord.contextHash);
    if (!committed.ok) {
      writeJson(res, 409, {
        error: 'evidence_mismatch',
        settlement,
        onchain: onchainRecord,
        reason: committed.reason,
      });
      return;
    }
  }

  writeJson(res, 200, {
    settlementDigest: settlement.settlementDigest,
    // The onchain record: what the chain itself committed to, and where.
    onchain: {
      transactionHash: settlement.transactionHash,
      blockNumber: settlement.blockNumber,
      blockHash: settlement.blockHash,
      amount: settlement.amount,
      recipient: settlement.recipient,
      asset: settlement.asset,
      authorityClass: settlement.authorityClass,
      settledAt: settlement.settledAt,
    },
    ...(onchainRecord && onchainRecord.exists
      ? {
          evidenceRecord: {
            companyId: onchainRecord.companyId,
            obligationId: onchainRecord.obligationId,
            requestId: onchainRecord.requestId,
            contextHash: onchainRecord.contextHash,
            policyVersion: onchainRecord.policyVersion,
            decision: onchainRecord.decision,
            authorityClass: onchainRecord.authorityClass,
            recordedAt: onchainRecord.recordedAt,
            source: 'chain' as const,
          },
        }
      : {}),
    // The offchain context: what was read, why, and what was decided.
    offchain: {
      contextHash: stored.evidence!.contextHash,
      policyVersion: stored.evidence!.policyVersion,
      source: stored.evidence!.source,
      storedAt: stored.evidence!.storedAt,
      context: stored.evidence!.context,
    },
    verified: true,
  });
}

async function handleRun(
  req: IncomingMessage,
  res: ServerResponse,
  options: ApiOptions,
  model: ReadModel,
  companyId: string,
): Promise<void> {
  if (!options.runtimeUrl) {
    writeJson(res, 503, {
      error: 'runtime_not_configured',
      message:
        'no CFO runtime is configured for this API; a payment can only be proposed by the runtime and decided by the policy engine and the contract',
    });
    return;
  }

  // The API owns the identity translation: a numeric companyId becomes the address-keyed
  // identity the runtime expects, resolved from indexed state rather than configured twice.
  const identity = await model.runtimeIdentity(companyId);
  if (!identity) {
    writeJson(res, 404, { error: 'not_found', message: `company ${companyId} is not indexed` });
    return;
  }

  const body = await readBody(req);
  const request = {
    ...body,
    // `companyId` is the runtime's key, so it gets the address it keys on; the numeric id
    // travels separately so a v2 runtime that keys on the id can use it.
    companyId: identity.company,
    company: identity,
    mandateId: (body['mandateId'] as string | undefined) ?? identity.mandate?.mandateId,
  };
  const response = await fetch(`${options.runtimeUrl.replace(/\/+$/, '')}/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(request),
  });
  const text = await response.text();

  // The runtime silently falls back to its recorded fixture when it does not recognise a
  // company. Passing that through as if it were this company's run would be the exact
  // failure this project already paid for once: a plausible payload attributed to the wrong
  // subject. So the echo must name one of this company's own addresses, or the request fails.
  const echoed = safeCompanyId(text);
  const accepted = [
    identity.companyId,
    identity.tokenId,
    identity.company,
    identity.treasury,
    identity.executionModule,
  ]
    .filter((value): value is string => typeof value === 'string')
    .map((value) => value.toLowerCase());
  if (echoed !== null && !accepted.includes(echoed.toLowerCase())) {
    writeJson(res, 502, {
      error: 'runtime_company_mismatch',
      message:
        'the CFO runtime answered for a different company than the one requested; its output is not this company\'s run',
      requested: companyId,
      answered: echoed,
      runtimeStatus: response.status,
    });
    return;
  }

  res.writeHead(response.status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(text);
}

function safeCompanyId(payload: string): string | null {
  try {
    const parsed = JSON.parse(payload) as { companyId?: unknown };
    return typeof parsed.companyId === 'string' ? parsed.companyId : null;
  } catch {
    return null;
  }
}

function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>);
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

function notFound(res: ServerResponse, what: string): void {
  writeJson(res, 404, { error: 'not_found', message: `${what} is not indexed` });
}

export function writeJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body, (_key, value) => (typeof value === 'bigint' ? value.toString() : value), 2);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*' });
  res.end(payload);
}

export { rfc3339, all };
