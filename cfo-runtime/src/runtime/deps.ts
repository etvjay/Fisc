import type { ExecutionResult } from '../domain/types.ts';
import type { AuthorizedPaymentForExecution } from '../executor/executor.ts';

/**
 * The seam the runner talks to for writes. Declared here rather than importing
 * the concrete `Executor` so tests can substitute a stub without dragging the
 * signing path in, and so the executor can be tested on its own.
 */
export interface ExecutorLike {
  execute(payment: AuthorizedPaymentForExecution): Promise<ExecutionResult>;
}

export type { ChainReader, Clock, EvidenceRegistryClient } from '../chain/types.ts';
export type { AuthorizedPaymentForExecution } from '../executor/executor.ts';
