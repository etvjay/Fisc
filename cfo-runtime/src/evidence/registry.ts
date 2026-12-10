import type { Address, AuthorityClass, Hex, ModelContext, Obligation, PolicyDecision } from '../domain/types.ts';
import type { EvidenceRecord } from '../chain/types.ts';
import type { EvidenceLog } from './log.ts';
import { canonicalJson, sha256 } from '../util/hash.ts';

/**
 * Evidence, both halves of it.
 *
 * The onchain half belongs to the contract, not to this runtime: a settlement's
 * `EvidenceRegistry` record is written by `ExecutionModule.executePayment` in the
 * same transaction as the money, and a refusal is written by
 * `ExecutionModule.recordDenial`, which re-derives the reason and refuses to
 * attest to a denial that would have settled. The runtime cannot call
 * `EvidenceRegistry` directly — it is execution-module-only — and it does not
 * pretend otherwise.
 *
 * The offchain half is the local hash-chained trail: the raw model output, the
 * reasoning, the neutralised memos, the exact figures. This module builds the
 * commitment the runtime would want onchain (a hash of the context the agent
 * read and the ruleset that judged it) so the local trail is auditable on its
 * own, and so the runtime can check its own numbers against the contract's.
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
 * The digest the contract would key a denial under: the EIP-712 approval digest
 * the module recomputes, or — when the runtime could not build an approval at
 * all — a digest of the decision itself, so the local trail still has one key
 * per decision.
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

/**
 * Record a denial's outcome in the local trail. The onchain attempt itself is
 * made by the executor (it is the only component that builds and signs an
 * approval); this only writes what happened, including when nothing could be
 * attempted.
 */
export async function noteDenialEvidence(input: {
  log: EvidenceLog;
  runId: string;
  obligationId: string;
  digest: Hex;
  outcome:
    | { kind: 'recorded'; txHash: Hex }
    | { kind: 'skipped'; reason: string }
    | { kind: 'failed'; reason: string };
}): Promise<void> {
  if (input.outcome.kind === 'recorded') {
    await input.log.append('evidence.committed', input.runId, {
      obligationId: input.obligationId,
      settlementDigest: input.digest,
      decision: 2,
      txHash: input.outcome.txHash,
      note: 'PaymentDenied recorded by ExecutionModule.recordDenial',
    });
    return;
  }
  await input.log.append(
    input.outcome.kind === 'failed' ? 'evidence.failed' : 'evidence.skipped',
    input.runId,
    {
      obligationId: input.obligationId,
      settlementDigest: input.digest,
      decision: 2,
      reason: input.outcome.reason,
    },
  );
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
