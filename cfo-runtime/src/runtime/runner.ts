import { randomUUID } from 'node:crypto';
import type {
  Address,
  Asset,
  ExecutionResult,
  IntentOutcome,
  Mandate,
  ModelContext,
  ModelClient,
  Obligation,
  PaymentIntent,
  PolicyDecision,
  RunReport,
} from '../domain/types.ts';
import type { ChainReader, Clock, ExecutorLike } from './deps.ts';
import { buildContext } from '../context/builder.ts';
import { buildPrompt } from '../model/prompt.ts';
import { parseModelOutput, SchemaError } from '../schema/intents.ts';
import { evaluate } from '../policy/engine.ts';
import type { EvidenceLog } from '../evidence/log.ts';
import { sha256 } from '../util/hash.ts';

/**
 * The run: context -> model -> policy -> executor, in that order, with the whole
 * thing recorded.
 *
 * Two things are deliberate. First, every intent is re-validated against a fresh
 * on-chain read immediately before the executor runs, so a revocation that lands
 * mid-run stops the next payment instead of waiting for the next run. Second, a
 * denial is stored and reported exactly like a settlement, because "we did not
 * pay this, here is why" is a result the person needs to see.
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
      issuedAtControlVersion: built.mandate.issuedAtControlVersion.toString(),
      mandateVersion: built.mandate.version.toString(),
      revoked: built.mandate.revoked,
      validUntil: built.mandate.validUntil,
    },
    obligations: built.context.obligations.map((o) => ({
      obligationId: o.obligationId,
      amount: o.amount.toString(),
      status: o.status,
    })),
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

  for (const intent of intents) {
    const outcome = await processIntent(intent, {
      ...options,
      runId,
      appointmentId: options.appointmentId,
      mandate: built.mandate,
      context: built.context,
      knownObligations: new Set(built.obligations.map((o) => o.obligationId)),
      authorizedThisRun,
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
    if (outcome.decision.allowed && outcome.execution) {
      if (outcome.execution.status !== 'settled') {
        failures.push(
          `obligation ${intent.obligationId}: ${outcome.execution.status}${
            outcome.execution.reason ? ` — ${outcome.execution.reason}` : ''
          }`,
        );
      }
    }
  }

  const treasuryAfter = await readTreasury(options.chain, options.company, built.mandate);
  const finishedAt = options.clock.now();

  await options.evidence.append('run.finished', runId, {
    result: 'completed',
    denied: outcomes.filter((o) => !o.decision.allowed).length,
    settled: outcomes.filter((o) => o.execution?.status === 'settled').length,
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
  });

  const base: IntentOutcome = { intent, decision };
  await options.evidence.recordDecision(options.runId, base, {
    obligationSnapshot: obligation
      ? {
          status: obligation.status,
          beneficiary: obligation.beneficiary,
          amount: obligation.amount.toString(),
          settlementId: obligation.settlementId ?? null,
        }
      : null,
    dailySpent: dailySpent.toString(),
    monthlySpent: monthlySpent.toString(),
    controlVersion: controlVersion.toString(),
    companyHalted: halted,
  });

  if (!decision.allowed) return base;
  if (!options.executor) return base;

  const authorized = decision.authorized!;
  const execution = await options.executor.execute({
    mandateId: mandate?.mandateId ?? options.mandateId,
    requestId:
      options.requestIdFactory?.(intent) ?? deriveRequestId(options.runId, intent.obligationId),
    obligationId: authorized.obligationId,
    asset: authorized.asset,
    recipient: authorized.recipient,
    amount: authorized.amount,
    deadline: authorized.validUntil,
    controlVersion: authorized.controlVersion,
  });

  const executed: IntentOutcome = { ...base, execution };
  await options.evidence.recordExecution(options.runId, executed);
  return executed;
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

export type { ExecutionResult, Obligation, PolicyDecision };
