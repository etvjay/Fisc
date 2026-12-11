import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { Db } from '../db/database.ts';
import { one } from '../db/database.ts';
import type { DeploymentConfig } from '../config.ts';
import type { ChainRpc } from '../chain/rpc.ts';
import { ReadModel, authorityClassName, rfc3339, type ApprovalView, type DenialView } from './readmodel.ts';
import { EvidenceStore, environmentKeyring } from '../evidence/service.ts';
import type { Keyring } from '../evidence/crypto.ts';
import { readEvidence } from '../chain/evidence-reader.ts';
import { checkRecipientAllowed } from '../chain/mandate-allowlist.ts';
import {
  MANDATE_REFUSED_SELECTOR,
  gateName,
  previewConsume,
  type SpendInput,
} from '../chain/mandate-preview.ts';
import { authenticate, DEVELOPMENT_CALLER, type Caller } from '../auth/keys.ts';
import { ACCESS, inCompanyScope, permits, visibleCompanies, type Section } from '../auth/policy.ts';
import {
  access,
  identityFor,
  scopeActivity,
  scopeApprovals,
  scopeCompany,
  scopeDenials,
  scopeGovernanceVersions,
  scopeObligations,
  scopeSchedules,
  scopeParticipants,
  scopeTreasury,
  ScopeError,
} from './scope.ts';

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
 *
 * Access control is two questions asked in this order, on every route:
 *
 * 1. **Is someone asking?** No, malformed or revoked bearer token answers 401 before any
 *    projection is touched, so an unauthenticated caller learns nothing about what exists.
 * 2. **May they read this?** A caller scoped to companies 1 and 2 who asks for company 3 gets
 *    403, and so does an auditor asking for the treasury the controller keeps. Both are 403
 *    with a different `reason`, because the caller is authenticated and the route is real.
 *
 * Every 200 carries an `access` block naming the key, the role and the scope that produced it,
 * plus the fields this role did not receive — so a reader can tell a redacted answer from a
 * complete one without knowing the schema.
 */

export type AuthMode = 'required' | 'development';

export interface ApiOptions {
  readonly db: Db;
  readonly deployment: DeploymentConfig;
  readonly rpc?: ChainRpc;
  /** Base URL of the CFO runtime, e.g. http://127.0.0.1:8787. Absent disables /run. */
  readonly runtimeUrl?: string;
  readonly startedAt?: number;
  /**
   * `required` authenticates every request against an issued API key. `development` serves
   * anonymously as a controller scoped to every company, and refuses to bind to anything but
   * a loopback address — see `guardDevelopmentBind`. There is no third mode and no default:
   * a server has to say which one it is.
   */
  readonly auth: AuthMode;
  /**
   * The evidence keyring. `FISC_EVIDENCE_KEY` / `FISC_EVIDENCE_KEY_FILE` are used when it is
   * omitted, and the key is only resolved when a record is actually sealed or opened.
   */
  readonly keyring?: Keyring | (() => Keyring);
}

export class ApiConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApiConfigError';
  }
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
  'GET /companies/:id/acquisitions',
  'GET /companies/:id/schedules',
  'GET /companies/:id/governance',
  'GET /settlements/:digest/evidence',
  'POST /companies/:id/run',
] as const;

const BEARER_CHALLENGE = 'Bearer realm="fisc-company-api"';
const LOOPBACK = /^(::1|::ffff:127\.|127\.\d+\.\d+\.\d+|localhost)$/i;

export function createApiServer(options: ApiOptions): Server {
  if (options.auth !== 'required' && options.auth !== 'development') {
    throw new ApiConfigError(
      'createApiServer needs an auth mode: { auth: "required" } for a real deployment, or { auth: "development" } for a loopback-only server with no keys',
    );
  }
  const development = options.auth === 'development';

  const model = new ReadModel({
    db: options.db,
    deployment: options.deployment,
    ...(options.rpc === undefined ? {} : { rpc: options.rpc }),
  });
  const evidence = new EvidenceStore(options.db, options.keyring ?? environmentKeyring());
  const startedAt = options.startedAt ?? Date.now();

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    try {
      const caller = resolveCaller(req, options.auth, options.db);
      if (caller === null) {
        writeJson(
          res,
          401,
          {
            error: 'unauthorized',
            message:
              'this API requires a bearer token: `Authorization: Bearer fisc_...`, issued with `pnpm key issue`',
          },
          { 'www-authenticate': BEARER_CHALLENGE },
        );
        return;
      }

      if (req.method === 'GET' && path === '/health') {
        // Health is a liveness answer, not a company record, so every authenticated role may
        // read it. It is still behind the token: an unauthenticated caller should not be able
        // to fingerprint a deployment's indexer state.
        writeJson(res, 200, { ...(await health(options, startedAt)), access: access(caller) });
        return;
      }

      if (req.method === 'GET' && path === '/companies') {
        const all = model.listCompanies();
        const visible = visibleCompanies(caller, all.map((company) => company.companyId));
        const companies = all.filter((company) => visible.includes(company.companyId));
        writeJson(res, 200, {
          companies: companies.map((company) => scopeCompany(caller, company).value),
          provenance: await model.provenance(),
          access: access(caller),
        });
        return;
      }

      const companyMatch = /^\/companies\/([^/]+)(?:\/([a-z]+))?$/.exec(path);
      if (companyMatch) {
        const companyId = companyMatch[1]!;
        const section = companyMatch[2];

        if (!inCompanyScope(caller, companyId)) return outOfScope(res, caller, companyId);

        if (req.method === 'POST' && section === 'run') {
          if (!denyRole(res, caller, 'run', companyId)) {
            await handleRun(req, res, options, model, companyId, caller);
          }
          return;
        }
        if (req.method !== 'GET') {
          writeJson(res, 405, { error: 'method_not_allowed', allow: section === 'run' ? 'POST' : 'GET' });
          return;
        }

        if (section === undefined) {
          if (denyRole(res, caller, 'company', companyId)) return;
          const company = await model.company(companyId);
          if (!company) return notFound(res, `company ${companyId}`);
          const scoped = scopeCompany(caller, company);
          const participants = model.participants(companyId);
          const identity = identityFor(
            caller,
            participants,
            // Either the manifest names a registry or the projection holds rows from one;
            // otherwise the honest answer is that no registry exists to resolve against.
            Boolean(options.deployment.contracts.ParticipantRegistry) || participants.length > 0,
          );
          writeJson(res, 200, {
            ...scoped.value,
            ...(identity === null ? {} : { identity }),
            access: access(caller, scoped.redacted),
          });
          return;
        }

        const known: readonly Section[] = ['agents', 'treasury', 'obligations', 'approvals', 'participants', 'denials', 'acquisitions', 'schedules', 'governance', 'activity'];
        if (!(known as readonly string[]).includes(section)) {
          writeJson(res, 404, { error: 'not_found', path, paths: ENDPOINTS });
          return;
        }
        const route = section as Section;
        if (denyRole(res, caller, route, companyId)) return;

        switch (route) {
          case 'agents': {
            if (!(await model.company(companyId))) return notFound(res, `company ${companyId}`);
            writeJson(res, 200, {
              companyId,
              agents: await model.agents(companyId),
              provenance: await model.provenance(),
              access: access(caller),
            });
            return;
          }
          case 'treasury': {
            const treasury = await model.treasury(companyId);
            if (!treasury) return notFound(res, `company ${companyId}`);
            const scoped = scopeTreasury(treasury);
            writeJson(res, 200, { ...scoped.value, access: access(caller, scoped.redacted) });
            return;
          }
          case 'obligations': {
            if (!(await model.company(companyId))) return notFound(res, `company ${companyId}`);
            const scoped = scopeObligations(caller, await model.obligations(companyId));
            writeJson(res, 200, {
              companyId,
              obligations: scoped.value,
              provenance: await model.provenance(),
              access: access(caller, scoped.redacted),
            });
            return;
          }
          case 'approvals': {
            if (!(await model.company(companyId))) return notFound(res, `company ${companyId}`);
            const approvals = await withAllowlistOutcome(options, await model.approvals(companyId));
            const scoped = scopeApprovals(caller, approvals as unknown as ApprovalView[]);
            writeJson(res, 200, {
              companyId,
              approvals: scoped.value,
              provenance: await model.provenance(),
              access: access(caller, scoped.redacted),
            });
            return;
          }
          case 'participants': {
            if (!(await model.company(companyId))) return notFound(res, `company ${companyId}`);
            const scoped = scopeParticipants(caller, model.participants(companyId));
            writeJson(res, 200, {
              companyId,
              participants: scoped.value,
              provenance: await model.provenance(),
              access: access(caller, scoped.redacted),
            });
            return;
          }
          case 'denials': {
            const company = await model.company(companyId);
            if (!company) return notFound(res, `company ${companyId}`);
            const scoped = scopeDenials(caller, (await resolveDenials(options, model, companyId)) as DenialView[]);
            writeJson(res, 200, {
              companyId,
              denials: scoped.value,
              provenance: await model.provenance(),
              access: access(caller, scoped.redacted),
            });
            return;
          }
          case 'acquisitions': {
            if (!(await model.company(companyId))) return notFound(res, `company ${companyId}`);
            writeJson(res, 200, {
              companyId,
              live: model.liveAcquisition(companyId),
              acquisitions: model.acquisitions(companyId),
              provenance: await model.provenance(),
              access: access(caller),
            });
            return;
          }
          case 'schedules': {
            if (!(await model.company(companyId))) return notFound(res, `company ${companyId}`);
            const scoped = scopeSchedules(caller, model.schedules(companyId));
            writeJson(res, 200, {
              companyId,
              schedules: scoped.value,
              provenance: await model.provenance(),
              access: access(caller, scoped.redacted),
            });
            return;
          }
          case 'governance': {
            const company = await model.company(companyId);
            if (!company) return notFound(res, `company ${companyId}`);
            const versions = model.governanceVersions(companyId);
            const scoped = scopeGovernanceVersions(caller, versions);
            writeJson(res, 200, {
              companyId,
              version: versions.length === 0 ? null : versions[versions.length - 1]!.version,
              versions: scoped.value,
              provenance: await model.provenance(),
              access: access(caller, scoped.redacted),
            });
            return;
          }
          case 'activity': {
            if (!(await model.company(companyId))) return notFound(res, `company ${companyId}`);
            const limit = Number(url.searchParams.get('limit') ?? 100);
            const rows = model.activity(companyId, Number.isFinite(limit) ? Math.min(Math.max(limit, 1), 1000) : 100);
            const scoped = scopeActivity(caller, rows);
            writeJson(res, 200, {
              companyId,
              activity: scoped.value,
              provenance: await model.provenance(),
              access: access(caller, scoped.redacted),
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
        // Scope is checked against the settlement's company, and the settlement is looked up
        // first so an out-of-scope digest answers 403 rather than pretending it does not exist.
        const settlement = model.settlement(digest);
        if (settlement && !inCompanyScope(caller, settlement.companyId)) {
          return outOfScope(res, caller, settlement.companyId);
        }
        if (denyRole(res, caller, 'evidence', settlement?.companyId ?? null)) return;
        await handleEvidence(res, options, model, evidence, digest, caller);
        return;
      }

      writeJson(res, 404, { error: 'not_found', paths: ENDPOINTS });
    } catch (error) {
      if (error instanceof ScopeError) {
        writeJson(res, 403, { error: 'forbidden', reason: error.code, message: error.message });
        return;
      }
      writeJson(res, 500, { error: 'internal_error', message: error instanceof Error ? error.message : String(error) });
    }
  });

  if (development) guardDevelopmentBind(server);
  return server;
}

/**
 * A development server has no authentication, so the only thing standing between it and the
 * public internet is where it is allowed to listen. Binding to a non-loopback host is refused
 * rather than warned about: a warning in a startup log is not a control, and the failure it
 * guards against is serving every company's records to whoever finds the port.
 *
 * `listen()` with no host binds every interface, so that form is refused too.
 */
function guardDevelopmentBind(server: Server): void {
  const listen = server.listen.bind(server) as (...args: unknown[]) => Server;
  (server as unknown as { listen: typeof listen }).listen = (...args: unknown[]): Server => {
    const host = hostOf(args);
    if (host === null || !LOOPBACK.test(host)) {
      throw new ApiConfigError(
        `refusing to bind an unauthenticated development server to ${host === null ? 'every interface (no host given)' : host}; bind to 127.0.0.1 or ::1, or start the API with auth "required" and issued keys`,
      );
    }
    return listen(...args);
  };
}

function hostOf(args: readonly unknown[]): string | null {
  const [first, second] = args;
  if (typeof first === 'object' && first !== null) {
    const options = first as { host?: unknown; path?: unknown };
    if (typeof options.path === 'string') return null;
    return typeof options.host === 'string' ? options.host : null;
  }
  if (typeof second === 'object' && second !== null) {
    const options = second as { host?: unknown };
    return typeof options.host === 'string' ? options.host : null;
  }
  return typeof second === 'string' ? second : null;
}

function resolveCaller(req: IncomingMessage, mode: AuthMode, db: Db): Caller | null {
  if (mode === 'development') return DEVELOPMENT_CALLER;
  const header = req.headers.authorization;
  const outcome = authenticate(db, typeof header === 'string' ? header : undefined);
  return outcome.ok ? outcome.caller : null;
}

function outOfScope(res: ServerResponse, caller: Caller, companyId: string): void {
  writeJson(res, 403, {
    error: 'forbidden',
    reason: 'company_out_of_scope',
    message: `this key is not scoped to company ${companyId}`,
    companyId,
    companyScope: caller.companies,
  });
}

/** `true` when the response has already been written. */
function denyRole(res: ServerResponse, caller: Caller, section: Section, companyId: string | null): boolean {
  if (permits(section, caller.role)) return false;
  writeJson(res, 403, {
    error: 'forbidden',
    reason: 'role_not_permitted',
    message: `the ${caller.role} role may not read ${section === 'company' ? 'the company record' : section}`,
    route: section,
    ...(companyId === null ? {} : { companyId }),
    role: caller.role,
    permittedRoles: ACCESS[section],
  });
  return true;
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
  caller: Caller,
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
    // A record that will not decrypt is not a settlement whose evidence disagrees with the
    // chain; it is this service failing to read its own store. That is a 500 with the reason,
    // never a 409, and never partial plaintext.
    if (stored.code === 'decrypt_failed' || stored.code === 'key_unknown' || stored.code === 'key_missing') {
      writeJson(res, 500, {
        error: 'evidence_undecryptable',
        settlement,
        reason: stored.reason,
        code: stored.code,
      });
      return;
    }
    // 409, not 404: the settlement exists onchain, the evidence does not match it.
    writeJson(res, 409, {
      error: 'evidence_mismatch',
      settlement,
      reason: stored.reason,
      access: access(caller),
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
        access: access(caller),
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
    // The offchain context: what was read, why, and what was decided. `keyId` names the key
    // that sealed the stored copy, so a record's rotation state is visible from the API.
    offchain: {
      contextHash: stored.evidence!.contextHash,
      policyVersion: stored.evidence!.policyVersion,
      source: stored.evidence!.source,
      storedAt: stored.evidence!.storedAt,
      keyId: stored.evidence!.keyId,
      context: stored.evidence!.context,
    },
    verified: true,
    access: access(caller),
  });
}

async function handleRun(
  req: IncomingMessage,
  res: ServerResponse,
  options: ApiOptions,
  model: ReadModel,
  companyId: string,
  caller: Caller,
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

  res.writeHead(response.status, {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'x-fisc-role': caller.role,
  });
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

export function writeJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  const payload = JSON.stringify(body, (_key, value) => (typeof value === 'bigint' ? value.toString() : value), 2);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    ...headers,
  });
  res.end(payload);
}
