import type { ExecutionResult } from '../domain/types.ts';
import type { AuthorizedPaymentForExecution, DenialOutcome } from '../executor/executor.ts';

/**
 * The seam the runner talks to for writes. Declared here rather than importing
 * the concrete `Executor` so tests can substitute a stub without dragging the
 * signing path in, and so the executor can be tested on its own.
 */
export interface ExecutorLike {
  execute(payment: AuthorizedPaymentForExecution): Promise<ExecutionResult>;
  /** v2: ask the module to record a refusal onchain, when it can be signed. */
  recordDenial?(payment: AuthorizedPaymentForExecution): Promise<DenialOutcome>;
}

export type { ChainReader, Clock, EvidenceSubmitter } from '../chain/types.ts';
export type { AuthorizedPaymentForExecution, DenialOutcome } from '../executor/executor.ts';
