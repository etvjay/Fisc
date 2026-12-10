import { randomUUID } from 'node:crypto';
import type {
  Address,
  Asset,
  AuthorityClass,
  ExecutionResult,
  Hex,
  IntentOutcome,
  Instrument,
  Mandate,
  ModelContext,
  ModelClient,
  Obligation,
  PaymentIntent,
  PolicyDecision,
  RunReport,
  ViolationCode,
} from '../domain/types.ts';
import type { AuthorizedPaymentForExecution, ChainReader, Clock, ExecutorLike } from './deps.ts';
import { buildContext } from '../context/builder.ts';
import { buildPrompt } from '../model/prompt.ts';
import { parseModelOutput, SchemaError } from '../schema/intents.ts';
import { evaluate } from '../policy/engine.ts';
import { ZERO_CATEGORY } from '../domain/constants.ts';
import { POLICY_VERSION } from '../policy/version.ts';
import type { EvidenceLog } from '../evidence/log.ts';
import { decisionDigest, noteDenialEvidence, obligationContextHash } from '../evidence/registry.ts';
import { sha256 } from '../util/hash.ts';

/**
 * The run: context -> model -> policy -> executor, in that order, with the whole
 * thing recorded.
 *
 * Three things are deliberate.
 *
 * 1. Every intent is re-validated against a fresh read immediately before the
 *    executor runs, so a revocation that lands mid-run stops the next payment.
 * 2. A denial is stored and reported exactly like a settlement, because "we did
 *    not pay this, here is why" is a result the person needs to see.
 * 3. The authority class is derived by the policy engine from the mandate and
 *    chain state, never taken from the model, and the executor signs with the
 *    key that class names.
 */

export interface RunOptions {
  readonly company: Address;
  readonly mandateId: string;
  readonly appointmentId: string;
  readonly companyName?: string;
  readonly task?: string;
  readonly assetRegistry: ReadonlyMap<Address, Asset>;
  readonly chain: ChainReader;
  readonly model: ModelClient;
  readonly executor?: ExecutorLike;
  readonly evidence: EvidenceLog;
  readonly clock: Clock;
  /**
   * Whether this deployment has an `EvidenceRegistry`. A settlement's record is
   * written by the module itself; this only decides whether the runtime asks the
   * module to record denials too, so the trail does not claim a path it lacks.
   */
  readonly evidenceRegistryConfigured?: boolean;
  /** The company's onchain id, needed for the evidence record. */
  readonly companyId?: bigint;
  readonly maxObligations?: number;
  readonly requestIdFactory?: (intent: PaymentIntent) => `0x${string}`;
}

export class RunFailure extends Error {
  readonly runId: string;
  readonly detail: string;
  constructor(runId: string, detail: string) {
    super(detail);
    this.runId = runId;
    this.detail = detail;
  }
}

export async function run(options: RunOptions): Promise<RunReport> {
  const runId = `run_${randomUUID()}`;
  const startedAt = options.clock.now();
  options.evidence.bindCompany(options.company);

  await options.evidence.append('run.started', runId, {
    company: options.company,
    mandateId: options.mandateId,
    policyVersion: POLICY_VERSION,
  });

  const built = await buildContext(options.chain, {
    company: options.company,
    companyName: options.companyName,
    mandateId: options.mandateId,
    assetRegistry: options.assetRegistry,
    now: startedAt,
    maxObligations: options.maxObligations,
  });

  await options.evidence.append('context.built', runId, {
    treasury: {
      asset: built.context.treasury.asset.address,
      balance: built.context.treasury.balance.toString(),
    },
    mandate: {
      mandateId: built.mandate.mandateId,
      perTxCap: built.mandate.perTxCap.toString(),
      dailyCap: built.mandate.dailyCap.toString(),
      autonomousLimit: built.mandate.autonomousLimit.toString(),
      conditionalLimit: built.mandate.conditionalLimit.toString(),
      issuedAtControlVersion: built.mandate.issuedAtControlVersion.toString(),
      mandateVersion: built.mandate.version.toString(),
      revoked: built.mandate.revoked,
      validUntil: built.mandate.validUntil,
    },
    obligations: built.context.obligations.map((o) => ({
      obligationId: o.obligationId,
      amount: o.amount.toString(),
      status: o.status,
      category: o.category,
      ...(o.instrumentId ? { instrumentId: o.instrumentId } : {}),
    })),
    instruments: built.context.instruments.map((i) => ({
      instrumentId: i.instrumentId,
      kind: i.kind,
      status: i.status,
      participant: i.participant,
      accruedAmount: i.accruedAmount.toString(),
    })),
    paidRecipients: built.context.paidRecipients,
    neutralisedMemos: built.memoFlags,
  });

  const prompt = buildPrompt(
    built.context,
    options.task ?? 'propose the payment run for today',
  );

  const allObligations = await options.chain.listAllObligations(options.company);

  const response = await options.model.propose({
    system: prompt.system,
    user: prompt.user,
    promptHash: prompt.promptHash,
  });
  await options.evidence.recordModelResponse(runId, response, prompt.promptHash);

  const treasuryBefore = built.context.treasury.balance;

  let intents: readonly PaymentIntent[];
  try {
    const parsed = parseModelOutput(response.raw, {
      assetOf: (a) => options.assetRegistry.get(a.toLowerCase() as Address),
      // Referential integrity only: an id must be a real obligation of this
      // company. Whether it may be paid is the policy engine's call, so that a
      // settled obligation produces a readable DENY rather than a dead run.
      knownObligationIds: new Set(allObligations.map((o) => o.obligationId)),
    });
    intents = parsed.intents;
  } catch (err) {
    if (err instanceof SchemaError) {
      await options.evidence.append('model.rejected', runId, {
        outputHash: sha256(response.raw),
        issues: err.issues,
      });
      await options.evidence.append('run.finished', runId, {
        result: 'schema_failure',
        issues: err.issues,
      });
      throw new RunFailure(runId, `model output failed schema validation: ${err.issues.join('; ')}`);
    }
    throw err;
  }

  const outcomes: IntentOutcome[] = [];
  const authorizedThisRun = new Map<string, bigint>();
  const failures: string[] = [];
  const awaitingAuthorization: string[] = [];
  const companyId = options.companyId ?? 1n;

  for (const intent of intents) {
    const outcome = await processIntent(intent, {
      ...options,
      runId,
      appointmentId: options.appointmentId,
      mandate: built.mandate,
      context: built.context,
      knownObligations: new Set(built.obligations.map((o) => o.obligationId)),
      authorizedThisRun,
      companyId,
    });
    outcomes.push(outcome);

    if (outcome.decision.allowed) {
      // Counted whether or not it settled: a dry run must not authorise the same
      // obligation twice, and a settled payment is counted by the fresh read anyway.
      authorizedThisRun.set(
        intent.obligationId,
        (authorizedThisRun.get(intent.obligationId) ?? 0n) + outcome.intent.amount,
      );
    }
    if (
      outcome.decision.allowed &&
      outcome.execution &&
      outcome.execution.status !== 'settled'
    ) {
      const line = `obligation ${intent.obligationId}: ${outcome.execution.status}${
        outcome.execution.reason ? ` — ${outcome.execution.reason}` : ''
      }`;
      if (outcome.execution.status === 'awaiting_authorization') {
        awaitingAuthorization.push(line);
      } else {
        failures.push(line);
      }
    }
  }

  const treasuryAfter = await readTreasury(options.chain, options.company, built.mandate);
  const finishedAt = options.clock.now();

  await options.evidence.append('run.finished', runId, {
    result: 'completed',
    denied: outcomes.filter((o) => !o.decision.allowed).length,
    settled: outcomes.filter((o) => o.execution?.status === 'settled').length,
    awaitingAuthorization: awaitingAuthorization.length,
    treasuryAfter: treasuryAfter.toString(),
    failures,
  });

  return {
    runId,
    company: options.company,
    mandateId: options.mandateId,
    startedAt,
    finishedAt,
    modelId: response.modelId,
    promptHash: prompt.promptHash,
    outputHash: sha256(response.raw),
    outcomes,
    failures,
    awaitingAuthorization,
    treasuryBefore,
    treasuryAfter,
    evidencePath: options.evidence.file,
  };
}

interface ProcessOptions extends RunOptions {
  readonly runId: string;
  readonly mandate: Mandate;
  readonly context: ModelContext;
  readonly knownObligations: ReadonlySet<string>;
  readonly authorizedThisRun: Map<string, bigint>;
  readonly companyId: bigint;
}

async function processIntent(
  intent: PaymentIntent,
  options: ProcessOptions,
): Promise<IntentOutcome> {
  // Fresh read: the mandate may have been revoked since the prompt was built.
  const [mandate, obligation, treasury, dailySpent, monthlySpent, controlVersion, halted] =
    await Promise.all([
      options.chain.getMandate(options.mandateId),
      options.chain.getObligation(intent.obligationId),
      options.chain.getTreasury(options.company),
      options.chain.getDailySpent(options.company),
      options.chain.getMonthlySpent(options.company),
      options.chain.getControlVersion(options.company),
      options.chain.isHalted(options.company),
    ]);

  const recipientsToCheck = new Set<string>([
    intent.recipient.toLowerCase(),
    ...(obligation ? [obligation.beneficiary.toLowerCase()] : []),
  ]);
  const [instruments, controller, ...paidCounts] = await Promise.all([
    options.chain.listInstruments(options.company),
    options.chain.getController(options.company),
    ...[...recipientsToCheck].map((r) => options.chain.getPaidCount(options.company, r as Address)),
  ]);
  const spendIndex = await buildSpendIndex(
    options.chain,
    options.company,
    options.clock.now(),
    instruments,
  );

  const paidCountOf = new Map<string, bigint>();
  [...recipientsToCheck].forEach((recipient, index) => {
    paidCountOf.set(recipient, paidCounts[index] as bigint);
  });
  const paidRecipients = new Set(
    [...paidCountOf.entries()].filter(([, count]) => count > 0n).map(([recipient]) => recipient),
  );
  const paidCount = obligation
    ? (paidCountOf.get(obligation.beneficiary.toLowerCase()) ?? 0n)
    : 0n;

  const decision = evaluate({
    intent,
    mandate: mandate ?? options.mandate,
    obligation,
    treasury,
    dailySpent,
    monthlySpent,
    companyHalted: halted,
    controlVersion,
    now: options.clock.now(),
    authorizedThisRun: options.authorizedThisRun,
    assetOf: (a) => options.assetRegistry.get(a.toLowerCase() as Address),
    paidRecipients,
    instruments,
    controller,
    recipientSpent: spendIndex.recipientSpent,
    categorySpent: spendIndex.categorySpent,
    instrumentSettled: spendIndex.instrumentSettled,
  });

  const base: IntentOutcome = { intent, decision };
  await options.evidence.recordDecision(options.runId, base, {
    obligationSnapshot: obligation
      ? {
          status: obligation.status,
          beneficiary: obligation.beneficiary,
          amount: obligation.amount.toString(),
          category: obligation.category ?? ZERO_CATEGORY,
          createdBy: obligation.createdBy ?? null,
          settlementId: obligation.settlementId ?? null,
        }
      : null,
    dailySpent: dailySpent.toString(),
    monthlySpent: monthlySpent.toString(),
    controlVersion: controlVersion.toString(),
    companyHalted: halted,
    paidBefore: paidCount.toString(),
    instrumentsConsidered: instruments.map((i) => ({
      instrumentId: i.instrumentId,
      status: i.status,
      accruedAmount: i.accruedAmount.toString(),
    })),
  });

  const requestId =
    options.requestIdFactory?.(intent) ?? deriveRequestId(options.runId, intent.obligationId);
  const contextHash = obligation
    ? obligationContextHash({
        obligation,
        mandateId: options.mandateId,
        mandateVersion: (mandate ?? options.mandate).version,
        treasuryBalance: treasury.balances.get(intent.asset.toLowerCase()) ?? 0n,
        category: obligation.category ?? ZERO_CATEGORY,
        ...(instrumentFor(instruments, obligation)
          ? {
              instrumentId: instrumentFor(instruments, obligation)!.instrumentId,
              instrumentAccrued: instrumentFor(instruments, obligation)!.accruedAmount,
            }
          : {}),
      })
    : // No obligation means no context to commit; use a hash of what was read.
      (sha256(`${options.company}:${intent.obligationId}:absent`).replace('sha256:', '0x') as Hex);

  let executed = base;
  if (decision.allowed && options.executor) {
    const authorized = decision.authorized!;
    const execution = await options.executor.execute({
      mandateId: mandate?.mandateId ?? options.mandateId,
      requestId,
      obligationId: authorized.obligationId,
      asset: authorized.asset,
      recipient: authorized.recipient,
      amount: authorized.amount,
      category: authorized.category,
      deadline: authorized.validUntil,
      controlVersion: authorized.controlVersion,
      authorityClass: authorized.authorityClass,
    });
    executed = { ...base, execution };
    await options.evidence.recordExecution(options.runId, executed);
  }

  /**
   * A denial can only be recorded onchain through the module, which re-runs its
   * own gates first — so it needs the exact payment this intent describes, not a
   * summary of it. When there is no obligation to describe, there is nothing to
   * ask the module about.
   */
  const refusalTarget: AuthorizedPaymentForExecution | undefined = obligation
    ? {
        mandateId: (mandate ?? options.mandate).mandateId,
        requestId,
        obligationId: obligation.obligationId,
        asset: obligation.asset,
        recipient: obligation.beneficiary,
        amount: intent.amount,
        category: obligation.category ?? ZERO_CATEGORY,
        deadline: Math.min((mandate ?? options.mandate).validUntil, options.clock.now() + 900),
        controlVersion,
        authorityClass: decision.authorityClass,
      }
    : undefined;

  await commitDecisionEvidence({
    options,
    intent,
    decision,
    requestId,
    contextHash,
    execution: executed.execution,
    ...(refusalTarget ? { refusalTarget } : {}),
  });

  return executed;
}

/**
 * Evidence for one decided obligation.
 *
 * A settlement's record is written by the module during `executePayment`, keyed
 * by the approval digest it verified — the runtime writes down the key and says
 * who wrote the record. A denial has no transaction, so the module's
 * `recordDenial` is the only path to an onchain commitment, and it needs a
 * signature the class would accept; when this runtime cannot produce one the
 * trail records `evidence.skipped` with that reason, so "not recorded" is never
 * confused with "recorded".
 */
async function commitDecisionEvidence(input: {
  options: ProcessOptions;
  intent: PaymentIntent;
  decision: PolicyDecision;
  requestId: Hex;
  contextHash: Hex;
  execution?: ExecutionResult;
  refusalTarget?: AuthorizedPaymentForExecution;
}): Promise<void> {
  const { options, decision } = input;

  if (decision.allowed) {
    const digest = input.execution?.approvalDigest;
    if (digest) {
      await options.evidence.append('evidence.onchain', options.runId, {
        obligationId: input.intent.obligationId,
        settlementDigest: digest,
        decision: 1,
        authorityClass: decision.authorityClass,
        contextHash: input.contextHash,
        policyVersion: POLICY_VERSION,
        note: 'EvidenceRegistry record written by ExecutionModule.executePayment in the settlement transaction',
      });
      return;
    }
    // Authorised but never signed: there is no settlement digest to key on.
    await options.evidence.append('evidence.skipped', options.runId, {
      obligationId: input.intent.obligationId,
      decision: 1,
      authorityClass: decision.authorityClass,
      reason: 'the payment was authorised but not executed, so the module wrote no evidence record',
    });
    return;
  }

  const digest = decisionDigest({
    companyId: options.companyId,
    obligationId: input.intent.obligationId,
    contextHash: input.contextHash,
    policyVersion: POLICY_VERSION,
    decision,
  });

  if (!options.evidenceRegistryConfigured) {
    await noteDenialEvidence({
      log: options.evidence,
      runId: options.runId,
      obligationId: input.intent.obligationId,
      digest,
      outcome: {
        kind: 'skipped',
        reason: 'no EvidenceRegistry is configured; only the local hash-chained trail exists',
      },
    });
    return;
  }

  if (!options.executor?.recordDenial) {
    await noteDenialEvidence({
      log: options.evidence,
      runId: options.runId,
      obligationId: input.intent.obligationId,
      digest,
      outcome: { kind: 'skipped', reason: 'the execution module exposes no recordDenial (v1)' },
    });
    return;
  }

  if (!input.refusalTarget) {
    await noteDenialEvidence({
      log: options.evidence,
      runId: options.runId,
      obligationId: input.intent.obligationId,
      digest,
      outcome: {
        kind: 'skipped',
        reason: 'no obligation was read, so there is no payment the module could refuse to attest',
      },
    });
    return;
  }
  const result = await options.executor.recordDenial(input.refusalTarget);
  await noteDenialEvidence({
    log: options.evidence,
    runId: options.runId,
    obligationId: input.intent.obligationId,
    digest,
    outcome: result.recorded
      ? { kind: 'recorded', txHash: result.txHash }
      : result.kind === 'skipped'
        ? { kind: 'skipped', reason: result.reason }
        : { kind: 'failed', reason: result.reason },
  });
}

function instrumentFor(
  instruments: readonly Instrument[],
  obligation: Obligation,
): Instrument | undefined {
  if (!obligation.termsHash) return undefined;
  return instruments.find(
    (i) =>
      i.termsHash.toLowerCase() === obligation.termsHash!.toLowerCase() &&
      i.participant.toLowerCase() === obligation.beneficiary.toLowerCase(),
  );
}

interface SpendIndex {
  /** Lifetime cumulative, because the contract's recipient cap is lifetime. */
  readonly recipientSpent: ReadonlyMap<string, bigint>;
  /** Current UTC calendar month, because the contract's category cap is monthly. */
  readonly categorySpent: ReadonlyMap<string, bigint>;
  /** Lifetime cumulative per instrument. */
  readonly instrumentSettled: ReadonlyMap<string, bigint>;
}

/** UTC calendar month index, the same window `TimeLib.monthIndex` uses. */
function monthIndexOf(seconds: number): number {
  const d = new Date(seconds * 1000);
  return d.getUTCFullYear() * 12 + d.getUTCMonth();
}

/**
 * Settled spend, indexed the three ways the optional caps ask for it:
 * recipient is lifetime-cumulative, category is per UTC calendar month, and an
 * instrument's entitlement is lifetime. Not one day for all of them — the
 * contract's windows differ per cap and a runtime that used its own would
 * refuse payments the chain would allow, or worse, allow ones it would refuse.
 *
 * Settlement history is the only trustworthy source: a submission does not
 * consume a cap, a settlement does.
 */
async function buildSpendIndex(
  chain: ChainReader,
  company: Address,
  now: number,
  instruments: readonly Instrument[],
): Promise<SpendIndex> {
  const [settlements, obligations] = await Promise.all([
    chain.listRecentSettlements(company, 200),
    chain.listAllObligations(company),
  ]);
  const categoryOf = new Map(obligations.map((o) => [o.obligationId, o.category ?? ZERO_CATEGORY]));
  const termsOf = new Map(obligations.map((o) => [o.obligationId, o.termsHash]));
  const instrumentByTerms = new Map(
    instruments.map((i) => [i.termsHash.toLowerCase(), i.instrumentId]),
  );

  const recipientSpent = new Map<string, bigint>();
  const categorySpent = new Map<string, bigint>();
  const instrumentSettled = new Map<string, bigint>();
  const thisMonth = monthIndexOf(now);

  for (const s of settlements) {
    const recipient = s.recipient.toLowerCase();
    recipientSpent.set(recipient, (recipientSpent.get(recipient) ?? 0n) + s.amount);

    if (monthIndexOf(s.settledAt) === thisMonth) {
      const category = (categoryOf.get(s.obligationId) ?? ZERO_CATEGORY).toLowerCase();
      categorySpent.set(category, (categorySpent.get(category) ?? 0n) + s.amount);
    }

    const terms = termsOf.get(s.obligationId);
    const instrumentId = terms ? instrumentByTerms.get(terms.toLowerCase()) : undefined;
    if (instrumentId) {
      instrumentSettled.set(instrumentId, (instrumentSettled.get(instrumentId) ?? 0n) + s.amount);
    }
  }

  return { recipientSpent, categorySpent, instrumentSettled };
}

async function readTreasury(
  chain: ChainReader,
  company: Address,
  mandate: Mandate,
): Promise<bigint> {
  const treasury = await chain.getTreasury(company);
  const asset = mandate.allowedAssets[0];
  if (!asset) return 0n;
  return treasury.balances.get(asset.toLowerCase() as Address) ?? 0n;
}

/** Deterministic per (run, obligation): the same run cannot mint a second request id. */
export function deriveRequestId(runId: string, obligationId: string): `0x${string}` {
  return sha256(`${runId}\u0000${obligationId}`).replace('sha256:', '0x') as `0x${string}`;
}

export type { AuthorityClass, ExecutionResult, Obligation, PolicyDecision, ViolationCode };
