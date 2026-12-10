import type {
  Address,
  Asset,
  Hex,
  Mandate,
  Obligation,
  Settlement,
  TreasuryState,
} from '../domain/types.ts';
import { sha256 } from '../util/hash.ts';
import type {
  ApprovalSigner,
  ChainReader,
  Clock,
  ExecutionModuleClient,
  PaymentApproval,
  TxReceipt,
} from './types.ts';

/**
 * A fixture-backed company that behaves like the chain for the purposes of this
 * runtime: reads return snapshots, payments mutate balances and settle
 * obligations once, and the module refuses a second payment for the same
 * obligation the way the real contract does.
 *
 * It enforces the mandate too. That is not a duplicate of the policy engine run
 * accidentally — the policy engine exists so the agent does not waste a
 * transaction, the contract exists so a compromised agent cannot spend. The mock
 * modelling both is what lets one test assert the second line of defense on its
 * own.
 */

export interface MockCompanyState {
  readonly company: Address;
  readonly companyName: string;
  readonly assets: readonly Asset[];
  readonly mandate: Mandate;
  readonly obligations: readonly Obligation[];
  treasury: Map<string, bigint>;
  /** Cumulative settled spend per asset, current day / current month. */
  dailySpent: Map<string, bigint>;
  monthlySpent: Map<string, bigint>;
  settlements: Settlement[];
  controlVersion: bigint;
  halted: boolean;
}

export class MockChain implements ChainReader {
  readonly state: MockCompanyState;
  private readonly clock: Clock;
  /** Test hook: when set, the next N reads throw, to exercise read failures. */
  failNextReads = 0;

  constructor(state: MockCompanyState, clock: Clock) {
    this.state = state;
    this.clock = clock;
  }

  static fromFixture(fixture: CompanyFixture, clock: Clock): MockChain {
    const assets: Asset[] = fixture.assets.map((a) => ({ ...a }));
    const bySymbol = new Map(assets.map((a) => [a.symbol, a]));
    const assetAddress = (symbol: string): Address => {
      const asset = bySymbol.get(symbol);
      if (!asset) throw new Error(`fixture references unknown asset ${symbol}`);
      return asset.address;
    };

    const treasury = new Map<string, bigint>();
    for (const [symbol, amount] of Object.entries(fixture.treasury)) {
      treasury.set(assetAddress(symbol).toLowerCase(), BigInt(scale(amount, bySymbol.get(symbol)!)));
    }

    const capAsset = bySymbol.get(fixture.mandate.capAsset)!;
    const mandate: Mandate = {
      mandateId: fixture.mandate.mandateId,
      company: fixture.company,
      agent: fixture.mandate.agent,
      version: BigInt(fixture.mandate.version ?? 1),
      perTxCap: BigInt(scale(fixture.mandate.perTxCap, capAsset)),
      dailyCap: BigInt(scale(fixture.mandate.dailyCap, capAsset)),
      monthlyCap: BigInt(scale(fixture.mandate.monthlyCap ?? '1000000', capAsset)),
      allowedAssets: fixture.mandate.allowedAssets.map(assetAddress),
      allowedRecipients: fixture.mandate.allowedRecipients ?? [],
      validFrom: fixture.mandate.validFrom,
      validUntil: fixture.mandate.validUntil,
      revoked: fixture.mandate.revoked ?? false,
      ...(fixture.mandate.suspended ? { suspended: true } : {}),
      ...(fixture.mandate.revokedAt ? { revokedAt: fixture.mandate.revokedAt } : {}),
      issuedAtControlVersion: BigInt(fixture.controlVersion),
    };

    const obligations: Obligation[] = fixture.obligations.map((o) => ({
      obligationId: o.obligationId,
      company: fixture.company,
      beneficiary: o.beneficiary,
      asset: assetAddress(o.asset),
      amount: BigInt(scale(o.amount, bySymbol.get(o.asset)!)),
      dueDate: o.dueDate,
      memo: o.memo ?? '',
      status: o.status ?? 'approved',
      ...(o.settlementId ? { settlementId: o.settlementId } : {}),
    }));

    return new MockChain(
      {
        company: fixture.company,
        companyName: fixture.companyName,
        assets,
        mandate,
        obligations,
        treasury,
        dailySpent: new Map(),
        monthlySpent: new Map(),
        settlements: [],
        controlVersion: BigInt(fixture.controlVersion),
        halted: false,
      },
      clock,
    );
  }

  private guard(): void {
    if (this.failNextReads > 0) {
      this.failNextReads -= 1;
      throw new Error('rpc read failed (simulated)');
    }
  }

  async getMandate(mandateId: string): Promise<Mandate | null> {
    this.guard();
    return this.state.mandate.mandateId === mandateId ? { ...this.state.mandate } : null;
  }

  async getObligation(obligationId: string): Promise<Obligation | null> {
    this.guard();
    const found = this.state.obligations.find((o) => o.obligationId === obligationId);
    return found ? { ...found } : null;
  }

  async listOpenObligations(): Promise<Obligation[]> {
    this.guard();
    return this.state.obligations
      .filter((o) => o.status === 'approved' || o.status === 'proposed')
      .map((o) => ({ ...o }));
  }

  async listAllObligations(): Promise<Obligation[]> {
    this.guard();
    return this.state.obligations.map((o) => ({ ...o }));
  }

  async getTreasury(company: Address): Promise<TreasuryState> {
    this.guard();
    if (company !== this.state.company) {
      return { company, balances: new Map() };
    }
    return { company, balances: new Map(this.state.treasury) };
  }

  async getDailySpent(_company: Address): Promise<bigint> {
    this.guard();
    return this.state.dailySpent.get(this.state.mandate.allowedAssets[0] ?? '') ?? this.totalDaily();
  }

  async getMonthlySpent(_company: Address): Promise<bigint> {
    this.guard();
    return this.state.monthlySpent.get(this.state.mandate.allowedAssets[0] ?? '') ?? this.totalMonthly();
  }

  async isHalted(): Promise<boolean> {
    this.guard();
    return this.state.halted;
  }

  private totalDaily(): bigint {
    let total = 0n;
    for (const v of this.state.dailySpent.values()) total += v;
    return total;
  }

  private totalMonthly(): bigint {
    let total = 0n;
    for (const v of this.state.monthlySpent.values()) total += v;
    return total;
  }

  async listRecentSettlements(_company: Address, limit: number): Promise<Settlement[]> {
    this.guard();
    return this.state.settlements.slice(-limit).reverse();
  }

  async getControlVersion(): Promise<bigint> {
    this.guard();
    return this.state.controlVersion;
  }

  // --- Mutations the mock execution module calls ---------------------------

  recordSettlement(settlement: Settlement): void {
    const obligation = this.state.obligations.find((o) => o.obligationId === settlement.obligationId);
    if (!obligation) throw new Error('unknown obligation');
    if (obligation.status === 'settled') throw new Error('obligation already settled (onchain)');
    (obligation as { status: Obligation['status'] }).status = 'settled';
    (obligation as { settlementId?: string }).settlementId = settlement.settlementId;

    const key = settlement.asset.toLowerCase();
    const current = this.state.treasury.get(key) ?? 0n;
    this.state.treasury.set(key, current - settlement.amount);
    this.state.dailySpent.set(key, (this.state.dailySpent.get(key) ?? 0n) + settlement.amount);
    this.state.monthlySpent.set(key, (this.state.monthlySpent.get(key) ?? 0n) + settlement.amount);
    this.state.settlements.push(settlement);
  }

  /** `MandateRegistry.revoke` — and the durable per-company halt latch it sets. */
  revokeMandate(): void {
    (this.state.mandate as { revoked: boolean }).revoked = true;
    (this.state.mandate as { revokedAt?: number }).revokedAt = this.clock.now();
    this.state.halted = true;
  }

  suspendMandate(): void {
    (this.state.mandate as { suspended?: boolean }).suspended = true;
  }

  /**
   * `CompanyRegistry.bumpControlVersion`. The mandate keeps the epoch it was
   * *issued* against, so this invalidates any approval built on the old one.
   */
  bumpControlVersion(): void {
    this.state.controlVersion += 1n;
  }
}

export interface CompanyFixture {
  readonly company: Address;
  readonly companyName: string;
  readonly assets: readonly Asset[];
  readonly controlVersion: number;
  readonly treasury: Record<string, string>;
  readonly mandate: {
    readonly mandateId: string;
    readonly agent: Address;
    readonly version?: number;
    readonly perTxCap: string;
    readonly dailyCap: string;
    readonly monthlyCap?: string;
    readonly suspended?: boolean;
    readonly capAsset: string;
    readonly allowedAssets: readonly string[];
    readonly allowedRecipients?: readonly Address[];
    readonly validFrom: number;
    readonly validUntil: number;
    readonly revoked?: boolean;
    readonly revokedAt?: number;
  };
  readonly obligations: readonly {
    readonly obligationId: string;
    readonly beneficiary: Address;
    readonly asset: string;
    readonly amount: string;
    readonly dueDate: number;
    readonly memo?: string;
    readonly status?: Obligation['status'];
    readonly settlementId?: string;
  }[];
}

function scale(amount: string, asset: Asset): string {
  const [whole = '0', frac = ''] = amount.split('.');
  const padded = frac.padEnd(asset.decimals, '0');
  return `${BigInt(whole) * 10n ** BigInt(asset.decimals) + BigInt(padded === '' ? '0' : padded)}`;
}

/**
 * Mock of `IExecutionModule`. Behaves like the contract where it matters:
 *   1. a settled obligation cannot settle again (replay defense),
 *   2. a payment above the mandate's per-transaction cap reverts,
 *   3. a revoked mandate reverts,
 *   4. a deadline in the past reverts,
 * and it can be configured to hang (for the unknown-status path).
 */
export class MockExecutionModule implements ExecutionModuleClient {
  readonly chain: MockChain;
  readonly clock: Clock;
  readonly scriptedReverts: ReadonlyMap<string, string>;
  readonly hang: boolean;
  readonly submitted: { approval: PaymentApproval; signature: Hex; txHash: Hex }[] = [];
  private readonly usedNonces = new Set<string>();
  private nonce = 0;

  constructor(
    chain: MockChain,
    clock: Clock,
    opts: { reverts?: ReadonlyMap<string, string>; hang?: boolean } = {},
  ) {
    this.chain = chain;
    this.clock = clock;
    this.scriptedReverts = opts.reverts ?? new Map();
    this.hang = opts.hang ?? false;
  }

  /** Mirrors `ExecutionModule.approvalDigest`: a deterministic stand-in for keccak. */
  async approvalDigest(approval: PaymentApproval): Promise<Hex> {
    return `0x${sha256(canonicalApproval(approval)).replace('sha256:', '').slice(0, 64)}` as Hex;
  }

  async submitPayment(input: { approval: PaymentApproval; signature: Hex }): Promise<Hex> {
    const txHash = this.txHashFor(input.approval);
    // Hash and record together: the nonce advances on the next submit, so a hash
    // recomputed later would no longer match.
    this.submitted.push({ ...input, txHash });
    this.nonce += 1;
    return txHash;
  }

  async waitForReceipt(txHash: Hex, _opts: { timeoutMs: number }): Promise<TxReceipt | null> {
    if (this.hang) return null;

    const submitted = this.submitted.find((r) => r.txHash === txHash);
    if (!submitted) return null;
    const { approval } = submitted;
    const obligationId = approval.obligationId.toString();
    const revert = (reason: string): TxReceipt => ({
      status: 'reverted',
      blockNumber: this.clock.now(),
      revertReason: reason,
    });

    const scripted = this.scriptedReverts.get(obligationId);
    if (scripted) return revert(scripted);

    // The contract's own checks, in its order. These exist so a test can prove
    // the second line of defense holds even when the policy engine is bypassed.
    const mandate = this.chain.state.mandate;
    if (this.chain.state.halted) return revert('CompanyHalted');
    if (mandate.revoked) return revert('MandateRevoked');
    if (mandate.suspended) return revert('MandateSuspended');
    if (approval.controlVersion !== this.chain.state.controlVersion) {
      return revert('StaleControlVersion');
    }
    const nonceKey = `${submitted.signature}:${approval.nonce}`;
    if (this.usedNonces.has(nonceKey)) return revert('NonceAlreadyUsed');
    if (approval.deadline < this.clock.now()) return revert('ApprovalExpired');
    if (approval.amount > mandate.perTxCap) return revert('PerTxCapExceeded');

    const obligation = this.chain.state.obligations.find((o) => o.obligationId === obligationId);
    if (!obligation) return revert('UnknownObligation');
    if (obligation.status === 'settled') return revert('ObligationAlreadySettled');

    this.usedNonces.add(nonceKey);
    const settlementId = `settlement_${this.chain.state.settlements.length + 1}`;
    this.chain.recordSettlement({
      settlementId,
      obligationId,
      company: this.chain.state.company,
      recipient: approval.recipient,
      asset: approval.asset,
      amount: approval.amount,
      txHash,
      settledAt: this.clock.now(),
    });
    return { status: 'success', blockNumber: this.clock.now(), settlementId };
  }

  /** Deterministic pseudo-hash, shaped like a real 32-byte transaction hash. */
  private txHashFor(approval: PaymentApproval): Hex {
    return `0x${sha256(`${canonicalApproval(approval)}\u0000${this.nonce}`)
      .replace('sha256:', '')
      .slice(0, 64)}` as Hex;
  }
}

function canonicalApproval(a: PaymentApproval): string {
  return [
    a.companyId,
    a.controlVersion,
    a.treasury,
    a.requestId,
    a.obligationId,
    a.recipient,
    a.asset,
    a.amount,
    a.mandateId,
    a.mandateVersion,
    a.nonce,
    a.deadline,
  ].join('|');
}

/** Test stub for the agent's scoped key. Signs the digest it is handed. */
export class MockApprovalSigner implements ApprovalSigner {
  readonly address: Address;
  readonly signed: Hex[] = [];

  constructor(address: Address) {
    this.address = address;
  }

  async sign(digest: Hex): Promise<Hex> {
    this.signed.push(digest);
    return `0x${sha256(`signature:${digest}`).replace('sha256:', '').padEnd(130, '0').slice(0, 130)}` as Hex;
  }
}
