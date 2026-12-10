import type { Address, Asset, ModelClient, RunReport } from '../domain/types.ts';
import type { Clock } from '../chain/types.ts';
import { MockApprovalSigner, MockChain, MockExecutionModule } from '../chain/mock.ts';
import type { CompanyFixture } from '../chain/mock.ts';
import { Executor } from '../executor/executor.ts';
import { EvidenceLog } from '../evidence/log.ts';
import { run } from '../runtime/runner.ts';

/**
 * Ties a fixture company to the four layers so tests and the demo drive exactly
 * the same code path. A test never reaches into the runner; it uses this.
 */

export class FixedClock implements Clock {
  private t: number;
  constructor(start: number) {
    this.t = start;
  }
  now(): number {
    return this.t;
  }
  async sleep(): Promise<void> {
    // Time only advances when a test says so; the executor's deadline loop is
    // exercised by `advance` from a hook, not by real waiting.
    this.t += 1;
  }
  advance(seconds: number): void {
    this.t += seconds;
  }
}

export interface HarnessOptions {
  readonly fixture: CompanyFixture;
  readonly startTime: number;
  readonly evidencePath: string;
  readonly assetRegistry: ReadonlyMap<Address, Asset>;
  readonly hangReceipts?: boolean;
  readonly forceRevert?: ReadonlyMap<string, string>;
  /** Make `recordDenial` throw, the way a module that refuses to attest would. */
  readonly failDenialRecord?: boolean;
  readonly receiptTimeoutMs?: number;
  /**
   * Whether this process holds the controller's key. True for the demo and for
   * Conditional/Human tests; false stands for a deployment that ships only the
   * agent key, which is the honest default for an autonomous CFO.
   */
  readonly holdControllerKey?: boolean;
  /**
   * Whether the deployment has an `EvidenceRegistry`. A settlement's record is
   * written by the module; this decides whether denials are submitted to
   * `recordDenial`, and defaults to true because v2 has one.
   */
  readonly evidenceRegistryConfigured?: boolean;
  /** Approval tuple shape. The fixtures model v2, which is what v2 deploys. */
  readonly approvalShape?: 'v1' | 'v2';
}

export class Harness {
  readonly chain: MockChain;
  readonly module: MockExecutionModule;
  readonly signer: MockApprovalSigner;
  readonly controllerSigner?: MockApprovalSigner;
  readonly executor: Executor;
  readonly evidenceRegistryConfigured: boolean;
  readonly evidence: EvidenceLog;
  readonly clock: FixedClock;
  readonly assetRegistry: ReadonlyMap<Address, Asset>;
  private nextNonce = 1n;

  constructor(opts: HarnessOptions) {
    this.clock = new FixedClock(opts.startTime);
    this.chain = MockChain.fromFixture(opts.fixture, this.clock);
    this.module = new MockExecutionModule(this.chain, this.clock, {
      ...(opts.forceRevert ? { reverts: opts.forceRevert } : {}),
      hang: opts.hangReceipts ?? false,
      failDenialRecord: opts.failDenialRecord ?? false,
    });
    this.signer = new MockApprovalSigner(opts.fixture.mandate.agent);
    this.controllerSigner = opts.holdControllerKey
      ? new MockApprovalSigner(this.chain.state.controller)
      : undefined;
    this.executor = new Executor({
      module: this.module,
      signer: this.signer,
      ...(this.controllerSigner ? { controllerSigner: this.controllerSigner } : {}),
      clock: this.clock,
      companyId: 1n,
      treasury: opts.fixture.company,
      approvalContext: async () => ({
        controlVersion: this.chain.state.controlVersion,
        mandateVersion: this.chain.state.mandate.version,
        nonce: this.nextNonce++,
      }),
      approvalShape: opts.approvalShape ?? 'v2',
      receiptTimeoutMs: opts.receiptTimeoutMs ?? 300,
      pollIntervalMs: 50,
    });
    this.evidence = new EvidenceLog(opts.evidencePath);
    this.assetRegistry = opts.assetRegistry;
    this.evidenceRegistryConfigured = opts.evidenceRegistryConfigured ?? true;
  }

  get company(): Address {
    return this.chain.state.company;
  }

  get mandateId(): string {
    return this.chain.state.mandate.mandateId;
  }

  get appointmentId(): string {
    return (this.chain.state as unknown as { appointmentId?: string }).appointmentId ?? 'appointment';
  }

  balance(symbol = 'tUSD8'): bigint {
    const asset = [...this.assetRegistry.values()].find((a) => a.symbol === symbol);
    if (!asset) throw new Error(`unknown asset ${symbol}`);
    return this.chain.state.treasury.get(asset.address.toLowerCase()) ?? 0n;
  }

  async runOnce(model: ModelClient, opts: { task?: string } = {}): Promise<RunReport> {
    return run({
      company: this.company,
      mandateId: this.mandateId,
      appointmentId: this.appointmentId,
      companyName: this.chain.state.companyName,
      ...(opts.task ? { task: opts.task } : {}),
      assetRegistry: this.assetRegistry,
      chain: this.chain,
      model,
      executor: this.executor,
      evidence: this.evidence,
      evidenceRegistryConfigured: this.evidenceRegistryConfigured,
      companyId: 1n,
      clock: this.clock,
    });
  }
}
