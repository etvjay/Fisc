import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { IntentOutcome, ModelResponse, PolicyDecision } from '../domain/types.ts';
import { canonicalJson, sha256 } from '../util/hash.ts';

/**
 * Append-only evidence. One JSON object per line, each carrying the hash of the
 * previous line, so removing or editing a past decision breaks the chain and the
 * verifier says so. A payment system that cannot prove what it decided and why is
 * not auditable, and "trust the log" is not an audit.
 */

export interface EvidenceEvent {
  readonly seq: number;
  readonly at: string;
  readonly runId: string;
  readonly kind:
    | 'run.started'
    | 'context.built'
    | 'model.responded'
    | 'model.rejected'
    | 'intent.decided'
    | 'intent.executed'
    | 'evidence.onchain'
    | 'evidence.committed'
    | 'evidence.failed'
    | 'evidence.skipped'
    | 'run.finished';
  readonly prevHash: string | null;
  readonly hash?: string;
  readonly data: Record<string, unknown>;
}

export class EvidenceLog {
  private readonly path: string;
  private seq = 0;
  private lastHash: string | null = null;
  private ready: Promise<void> | null = null;

  constructor(path: string) {
    this.path = path;
  }

  get file(): string {
    return this.path;
  }

  private async ensure(): Promise<void> {
    this.ready ??= (async () => {
      await mkdir(dirname(this.path), { recursive: true });
      // Continue the chain if the file already has history.
      try {
        const existing = await readFile(this.path, 'utf8');
        const lines = existing.split('\n').filter((l) => l.trim() !== '');
        if (lines.length > 0) {
          const last = JSON.parse(lines[lines.length - 1]!) as EvidenceEvent;
          this.seq = last.seq + 1;
          this.lastHash = last.hash ?? sha256(canonicalJson(last));
        }
      } catch {
        // no file yet
      }
    })();
    await this.ready;
  }

  private company: string | null = null;

  /** Stamp every subsequent event with the company, so evidence can be filtered. */
  bindCompany(company: string): void {
    this.company = company.toLowerCase();
  }

  async append(
    kind: EvidenceEvent['kind'],
    runId: string,
    data: Record<string, unknown>,
  ): Promise<EvidenceEvent> {
    await this.ensure();
    const event: Omit<EvidenceEvent, 'hash'> = {
      seq: this.seq,
      at: new Date().toISOString(),
      runId,
      kind,
      prevHash: this.lastHash,
      data: this.company && !('company' in data) ? { ...data, company: this.company } : data,
    };
    const hash = sha256(canonicalJson(event));
    const full: EvidenceEvent = { ...event, hash };
    await appendFile(this.path, `${JSON.stringify(full)}\n`, 'utf8');
    this.seq += 1;
    this.lastHash = hash;
    return full;
  }

  async recordModelResponse(runId: string, response: ModelResponse, promptHash: string) {
    return this.append('model.responded', runId, {
      modelId: response.modelId,
      promptHash,
      outputHash: sha256(response.raw),
      latencyMs: Math.round(response.latencyMs),
      rawOutput: response.raw,
    });
  }

  async recordDecision(
    runId: string,
    outcome: IntentOutcome,
    extra: Record<string, unknown> = {},
  ) {
    return this.append('intent.decided', runId, {
      obligationId: outcome.intent.obligationId,
      intent: {
        recipient: outcome.intent.recipient,
        asset: outcome.intent.asset,
        amount: outcome.intent.amount.toString(),
        rationale: outcome.intent.rationale,
      },
      policy: serializeDecision(outcome.decision),
      authorityClass: outcome.decision.authorityClass,
      authorityReason: outcome.decision.authorityReason,
      ...extra,
    });
  }

  async recordExecution(runId: string, outcome: IntentOutcome) {
    return this.append('intent.executed', runId, {
      obligationId: outcome.intent.obligationId,
      execution: outcome.execution ?? null,
    });
  }
}

function serializeDecision(decision: PolicyDecision): Record<string, unknown> {
  return {
    allowed: decision.allowed,
    code: decision.code,
    reason: decision.reason,
    violations: decision.violations,
    authorityClass: decision.authorityClass,
    authorityReason: decision.authorityReason,
    authorized: decision.authorized
      ? {
          obligationId: decision.authorized.obligationId,
          recipient: decision.authorized.recipient,
          asset: decision.authorized.asset,
          amount: decision.authorized.amount.toString(),
          category: decision.authorized.category,
          authorityClass: decision.authorized.authorityClass,
          validUntil: decision.authorized.validUntil,
        }
      : null,
  };
}

export interface ChainCheck {
  readonly valid: boolean;
  readonly events: number;
  readonly brokenAt?: number;
  readonly reason?: string;
}

export async function verifyEvidenceChain(path: string): Promise<ChainCheck> {
  const raw = await readFile(path, 'utf8');
  const lines = raw.split('\n').filter((l) => l.trim() !== '');
  let prev: string | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const event = JSON.parse(lines[i]!) as EvidenceEvent;
    const { hash, ...rest } = event;
    const expected = sha256(canonicalJson(rest));
    if (hash !== expected) {
      return { valid: false, events: lines.length, brokenAt: i, reason: 'hash mismatch' };
    }
    if (event.prevHash !== prev) {
      return { valid: false, events: lines.length, brokenAt: i, reason: 'broken chain link' };
    }
    prev = hash;
  }
  return { valid: true, events: lines.length };
}
