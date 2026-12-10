import type { Address, AuthorityClass, Hex, ModelContext, Obligation, PolicyDecision } from '../domain/types.ts';
import type { EvidenceRecord, EvidenceRegistryClient } from '../chain/types.ts';
import type { EvidenceLog } from './log.ts';
import { canonicalJson, sha256 } from '../util/hash.ts';

/**
 * Evidence, both halves of it.
 *
 * The local hash-chained trail in `evidence/` is the offchain half: it holds
 * the raw model output, the reasoning, the neutralised memos and the exact
 * figures. The onchain half is a commitment: a `contextHash` over the
 * obligation context the agent actually read, the `policyVersion` that judged
 * it, the decision, and the class. Publishing the hash keeps payroll context
 * private while making it impossible to rewrite after the fact.
 *
 * Denials are committed too. A refusal that exists only in a log is not
 * evidence that the refusal happened.
 */

const DECISION = { allowed: 1, denied: 2 } as const;

const CLASS_CODE: Readonly<Record<AuthorityClass, 0 | 1 | 2 | 3>> = {
  none: 0,
  autonomous: 1,
  conditional: 2,
  human: 3,
};

export function authorityClassCode(authorityClass: AuthorityClass): 0 | 1 | 2 | 3 {
  return CLASS_CODE[authorityClass];
}

/**
 * The hash of the facts the agent read for this obligation: the obligation's
 * own terms, the mandate revision that governs it, the treasury at decision
 * time, and the instrument it came from. Two runs that read different facts
 * cannot produce the same commitment.
 */
export function obligationContextHash(input: {
  obligation: Obligation;
  mandateId: string;
  mandateVersion: bigint;
  treasuryBalance: bigint;
  category: Hex;
  instrumentId?: string;
  instrumentAccrued?: bigint;
}): Hex {
  const view = {
    obligationId: input.obligation.obligationId,
    company: input.obligation.company,
    beneficiary: input.obligation.beneficiary,
    asset: input.obligation.asset,
    amount: input.obligation.amount.toString(),
    category: input.category,
    status: input.obligation.status,
    createdBy: input.obligation.createdBy ?? null,
    termsHash: input.obligation.termsHash ?? null,
    mandateId: input.mandateId,
    mandateVersion: input.mandateVersion.toString(),
    treasuryBalance: input.treasuryBalance.toString(),
    instrumentId: input.instrumentId ?? null,
    instrumentAccrued: input.instrumentAccrued?.toString() ?? null,
  };
  return sha256(canonicalJson(view)).replace('sha256:', '0x') as Hex;
}

/**
 * The key a denial is filed under. There is no settlement digest for a payment
 * that was never submitted, so the digest of the decision itself takes its
 * place: deterministic over the decision's inputs, unique per (obligation,
 * context, ruleset).
 */
export function decisionDigest(input: {
  companyId: bigint;
  obligationId: string;
  contextHash: Hex;
  policyVersion: Hex;
  decision: PolicyDecision;
}): Hex {
  const view = {
    kind: 'denial',
    companyId: input.companyId.toString(),
    obligationId: input.obligationId,
    contextHash: input.contextHash,
    policyVersion: input.policyVersion,
    code: input.decision.code,
    authorityClass: input.decision.authorityClass,
    violations: input.decision.violations.map((v) => v.code),
  };
  return sha256(canonicalJson(view)).replace('sha256:', '0x') as Hex;
}

export function buildEvidenceRecord(input: {
  settlementDigest: Hex;
  companyId: bigint;
  obligationId: bigint;
  requestId: Hex;
  contextHash: Hex;
  policyVersion: Hex;
  decision: PolicyDecision;
  recordedAt: number;
}): EvidenceRecord {
  return {
    settlementDigest: input.settlementDigest,
    companyId: input.companyId,
    obligationId: input.obligationId,
    requestId: input.requestId,
    contextHash: input.contextHash,
    policyVersion: input.policyVersion,
    decision: input.decision.allowed ? DECISION.allowed : DECISION.denied,
    authorityClass: authorityClassCode(input.decision.authorityClass),
    recordedAt: input.recordedAt,
  };
}

export interface EvidenceCommitResult {
  readonly committed: boolean;
  readonly txHash?: Hex;
  readonly digest: Hex;
  readonly error?: string;
}

/**
 * Submit a commitment when a registry is configured, and record the outcome in
 * the local trail either way.
 *
 * An evidence failure never changes a payment's outcome: the commitment is
 * written after the decision, and a settlement that already happened is not
 * undone by a failed bookkeeping call. What it does do is leave a visible
 * `evidence.failed` row, so "we tried and the chain refused" is distinguishable
 * from "we never tried".
 */
export async function commitEvidence(input: {
  registry: EvidenceRegistryClient | undefined;
  evidence: EvidenceRecord;
  log: EvidenceLog;
  runId: string;
  obligationId: string;
}): Promise<EvidenceCommitResult> {
  if (!input.registry) {
    await input.log.append('evidence.skipped', input.runId, {
      obligationId: input.obligationId,
      settlementDigest: input.evidence.settlementDigest,
      reason: 'no EvidenceRegistry is configured; only the local hash-chained trail exists',
    });
    return { committed: false, digest: input.evidence.settlementDigest };
  }
  try {
    const txHash = await input.registry.record(input.evidence);
    await input.log.append('evidence.committed', input.runId, {
      obligationId: input.obligationId,
      settlementDigest: input.evidence.settlementDigest,
      decision: input.evidence.decision,
      authorityClass: input.evidence.authorityClass,
      contextHash: input.evidence.contextHash,
      policyVersion: input.evidence.policyVersion,
      txHash,
    });
    return { committed: true, txHash, digest: input.evidence.settlementDigest };
  } catch (err) {
    await input.log.append('evidence.failed', input.runId, {
      obligationId: input.obligationId,
      settlementDigest: input.evidence.settlementDigest,
      error: (err as Error).message,
    });
    return {
      committed: false,
      digest: input.evidence.settlementDigest,
      error: (err as Error).message,
    };
  }
}

/** The context hash covers the parts of the model context that decision used. */
export function contextFingerprint(context: ModelContext, company: Address): Hex {
  return sha256(
    canonicalJson({
      company,
      asOf: context.asOf,
      treasury: context.treasury.balance.toString(),
      mandate: context.mandate.mandateId,
      mandateVersion: context.mandate.mandateVersion.toString(),
    }),
  ).replace('sha256:', '0x') as Hex;
}
