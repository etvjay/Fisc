import type {
  Address,
  Asset,
  Hex,
  Instrument,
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
  EvidenceRecord,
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
  /** `ExecutionModule.paidCount` — settlements made to each lowercased address. */
  paidCount: Map<string, bigint>;
  instruments: Instrument[];
  controller: Address;
  /** Settlement terms hash per obligation id, so an instrument link survives. */
  termsOf: Map<string, Hex>;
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
    const perTxCap = BigInt(scale(fixture.mandate.perTxCap, capAsset));
    const conditionalLimit =
      fixture.mandate.conditionalLimit !== undefined
        ? BigInt(scale(fixture.mandate.conditionalLimit, capAsset))
        : perTxCap;
    const autonomousLimit =
      fixture.mandate.autonomousLimit !== undefined
        ? BigInt(scale(fixture.mandate.autonomousLimit, capAsset))
        : 0n;
    if (autonomousLimit > conditionalLimit || conditionalLimit > perTxCap) {
      throw new Error(
        `fixture mandate violates autonomousLimit <= conditionalLimit <= perTxCap (${autonomousLimit} / ${conditionalLimit} / ${perTxCap})`,
      );
    }
    const mandate: Mandate = {
      mandateId: fixture.mandate.mandateId,
      company: fixture.company,
      agent: fixture.mandate.agent,
      version: BigInt(fixture.mandate.version ?? 1),
      perTxCap,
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
      autonomousLimit,
      conditionalLimit,
      ...(fixture.mandate.recipientCaps
        ? {
            recipientCaps: new Map(
              Object.entries(fixture.mandate.recipientCaps).map(([a, v]) => [
                a.toLowerCase(),
                BigInt(scale(v, capAsset)),
              ]),
            ),
          }
        : {}),
      ...(fixture.mandate.categoryCaps
        ? {
            categoryCaps: new Map(
              Object.entries(fixture.mandate.categoryCaps).map(([c, v]) => [
                c.toLowerCase(),
                BigInt(scale(v, capAsset)),
              ]),
            ),
          }
        : {}),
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
      ...(fixture.controller ? { createdBy: o.createdBy ?? fixture.controller } : {}),
      ...(o.category ? { category: o.category } : {}),
      ...(o.termsHash ? { termsHash: o.termsHash } : {}),
    }));

    const instruments: Instrument[] = (fixture.instruments ?? []).map((i) => ({
      instrumentId: i.instrumentId,
      company: fixture.company,
      participant: i.participant,
      kind: i.kind,
      termsHash: i.termsHash,
      effectiveFrom: i.effectiveFrom,
      effectiveUntil: i.effectiveUntil,
      status: i.status ?? 'active',
      accruedAmount: BigInt(scale(i.accruedAmount, bySymbol.get(i.accruedAsset)!)),
      version: 1n,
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
        paidCount: new Map(
          (fixture.paidBefore ?? []).map((a) => [a.toLowerCase(), 1n] as const),
        ),
        instruments,
        controller: (fixture.controller ?? fixture.company) as Address,
        termsOf: new Map(obligations.map((o) => [o.obligationId, o.termsHash]).filter((e): e is [string, Hex] => e[1] !== undefined)),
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

  async getPaidCount(_company: Address, recipient: Address): Promise<bigint> {
    this.guard();
    return this.state.paidCount.get(recipient.toLowerCase()) ?? 0n;
  }

  async getController(): Promise<Address> {
    this.guard();
    return this.state.controller;
  }

  async listInstruments(): Promise<Instrument[]> {
    this.guard();
    return this.state.instruments.map((i) => ({ ...i }));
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
    const paid = settlement.recipient.toLowerCase();
    this.state.paidCount.set(paid, (this.state.paidCount.get(paid) ?? 0n) + 1n);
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
  /** The controller. Defaults to the company address when a fixture omits it. */
  readonly controller?: Address;
  /**
   * Recipients this company has already settled a payment to. This seeds
   * `ExecutionModule.paidCount`, which is what the autonomous path checks: a
   * stranger has never been paid, so the agent may not pay one alone.
   */
  readonly paidBefore?: readonly Address[];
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
    /** 0 means no autonomous spending — the v1 behaviour. */
    readonly autonomousLimit?: string;
    /** Defaults to perTxCap, which reproduces v1: the controller signs. */
    readonly conditionalLimit?: string;
    readonly recipientCaps?: Record<string, string>;
    readonly categoryCaps?: Record<string, string>;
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
    readonly createdBy?: Address;
    readonly category?: Hex;
    readonly termsHash?: Hex;
  }[];
  readonly instruments?: readonly {
    readonly instrumentId: string;
    readonly participant: Address;
    readonly kind: Instrument['kind'];
    readonly termsHash: Hex;
    readonly effectiveFrom: number;
    readonly effectiveUntil: number;
    readonly status?: Instrument['status'];
    readonly accruedAmount: string;
    readonly accruedAsset: string;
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
  /** What `EvidenceRegistry` would hold: the module writes both decisions. */
  readonly evidence: EvidenceRecord[] = [];
  private readonly usedNonces = new Set<string>();
  private nonce = 0;

  private readonly failDenialRecord: boolean;

  constructor(
    chain: MockChain,
    clock: Clock,
    opts: {
      reverts?: ReadonlyMap<string, string>;
      hang?: boolean;
      failDenialRecord?: boolean;
    } = {},
  ) {
    this.chain = chain;
    this.clock = clock;
    this.scriptedReverts = opts.reverts ?? new Map();
    this.hang = opts.hang ?? false;
    this.failDenialRecord = opts.failDenialRecord ?? false;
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
    if (approval.amount > mandate.dailyCap) return revert('DailyCapExceeded');

    const obligation = this.chain.state.obligations.find((o) => o.obligationId === obligationId);
    if (!obligation) return revert('UnknownObligation');

    // Optional caps, with the contract's windows: recipient is lifetime
    // cumulative, category is per UTC calendar month.
    const recipientCap = mandate.recipientCaps?.get(approval.recipient.toLowerCase()) ?? 0n;
    if (recipientCap > 0n) {
      const projected = this.settledTo(approval.recipient) + approval.amount;
      if (projected > recipientCap) return revert('RecipientCapExceeded');
    }
    const category = (obligation.category ?? `0x${'00'.repeat(32)}`).toLowerCase();
    const categoryCap = mandate.categoryCaps?.get(category) ?? 0n;
    if (categoryCap > 0n) {
      const projected = this.settledInCategoryThisMonth(category) + approval.amount;
      if (projected > categoryCap) return revert('CategoryCapExceeded');
    }
    if (obligation.status === 'settled') return revert('ObligationAlreadySettled');

    /**
     * The class gate, mirroring `ExecutionModule`. The policy engine is the
     * first line; this is the second, and a test can drop the first to prove
     * this one holds on its own.
     */
    const paidBefore = this.chain.state.paidCount.get(approval.recipient.toLowerCase()) ?? 0n;
    const band =
      approval.amount <= mandate.autonomousLimit
        ? 'autonomous'
        : approval.amount <= mandate.conditionalLimit
          ? 'conditional'
          : 'human';
    const digest = await this.approvalDigest(approval);
    const signer = this.signerOf(submitted.signature, digest);
    if (!signer) return revert('InvalidSignature');
    const fromAgent = signer.toLowerCase() === mandate.agent.toLowerCase();

    if (band === 'autonomous') {
      // `_validate`: the agent signs for itself, and only to a payee this
      // company has already paid. The controller's signature is wrong here too.
      if (!fromAgent) return revert('WrongSigner');
      if (paidBefore === 0n) return revert('RecipientNotEstablished');
    } else if (signer.toLowerCase() !== this.chain.state.controller.toLowerCase()) {
      return revert('WrongSigner');
    }
    if (
      band === 'human' &&
      obligation.createdBy !== undefined &&
      obligation.createdBy.toLowerCase() !== this.chain.state.controller.toLowerCase()
    ) {
      return revert('HumanRequiresControllerObligation');
    }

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
    // `executePayment` writes the settlement's EvidenceRegistry record itself,
    // in the same transaction as the money. The mock does the same so the
    // runtime's evidence path is exercised against the real shape.
    this.evidence.push({
      settlementDigest: digest,
      companyId: approval.companyId,
      obligationId: approval.obligationId,
      requestId: approval.requestId,
      contextHash: `0x${sha256(`context:${obligationId}:${digest}`).replace('sha256:', '').slice(0, 64)}` as Hex,
      policyVersion: `0x${sha256('policy').replace('sha256:', '').slice(0, 64)}` as Hex,
      decision: 1,
      authorityClass:
        approval.amount <= mandate.autonomousLimit
          ? 1
          : approval.amount <= mandate.conditionalLimit
            ? 2
            : 3,
      recordedAt: this.clock.now(),
    });
    return { status: 'success', blockNumber: this.clock.now(), settlementId };
  }

  /**
   * Which known key produced this signature. The fixture signer embeds its own
   * address in the signature, which is enough to prove the class gate without
   * pretending a SHA-256 stand-in is ECDSA recovery.
   */
  private signerOf(signature: Hex, digest: Hex): Address | undefined {
    for (const candidate of [this.chain.state.mandate.agent, this.chain.state.controller]) {
      if (signature === signatureFor(candidate, digest)) return candidate;
    }
    return undefined;
  }

  /**
   * `ExecutionModule.recordDenial`. Re-derives the refusal and refuses to attest
   * to a denial that would have settled — the same `DenialWouldSucceed` guard
   * the contract has, because a denial record is evidence only if it is true.
   */
  async recordDenial(input: { approval: PaymentApproval; signature: Hex }): Promise<Hex> {
    if (this.failDenialRecord) throw new Error('EvidenceRegistry reverted: NotExecutionModule');
    const { approval, signature } = input;
    const digest = await this.approvalDigest(approval);
    const wouldSettle = await this.wouldSettle(approval, signature, digest);
    if (wouldSettle === null) throw new Error('DenialWouldSucceed');

    const obligationId = approval.obligationId.toString();
    if (this.evidence.some((e) => e.settlementDigest === digest)) {
      throw new Error('AlreadyRecorded');
    }
    this.evidence.push({
      settlementDigest: digest,
      companyId: approval.companyId,
      obligationId: approval.obligationId,
      requestId: approval.requestId,
      contextHash: `0x${sha256(`context:${obligationId}:${digest}`).replace('sha256:', '').slice(0, 64)}` as Hex,
      policyVersion: `0x${sha256('policy').replace('sha256:', '').slice(0, 64)}` as Hex,
      decision: 2,
      authorityClass:
        this.chain === undefined
          ? 0
          : approval.amount <= this.chain.state.mandate.autonomousLimit
            ? 1
            : approval.amount <= this.chain.state.mandate.conditionalLimit
              ? 2
              : 3,
      recordedAt: this.clock.now(),
    });
    return `0x${sha256(`denial:${digest}:${this.evidence.length}`).replace('sha256:', '').slice(0, 64)}` as Hex;
  }

  /** The revert reason this payment would hit, or null when it would settle. */
  private async wouldSettle(
    approval: PaymentApproval,
    signature: Hex,
    digest: Hex,
  ): Promise<string | null> {
    const mandate = this.chain.state.mandate;
    if (this.chain.state.halted) return 'CompanyHalted';
    if (mandate.revoked) return 'MandateRevoked';
    if (mandate.suspended) return 'MandateSuspended';
    if (approval.controlVersion !== this.chain.state.controlVersion) return 'StaleControlVersion';
    if (approval.deadline < this.clock.now()) return 'ApprovalExpired';
    if (approval.amount > mandate.perTxCap) return 'PerTxCapExceeded';
    const obligation = this.chain.state.obligations.find(
      (o) => o.obligationId === approval.obligationId.toString(),
    );
    if (!obligation) return 'UnknownObligation';
    if (obligation.status !== 'approved') return 'ObligationNotSettleable';
    const paidBefore = this.chain.state.paidCount.get(approval.recipient.toLowerCase()) ?? 0n;
    const signer = this.signerOf(signature, digest);
    if (!signer) return 'InvalidApprovalSignature';
    const fromAgent = signer.toLowerCase() === mandate.agent.toLowerCase();
    if (approval.amount <= mandate.autonomousLimit) {
      if (!fromAgent) return 'WrongSigner';
      if (paidBefore === 0n) return 'RecipientNotEstablished';
    } else if (signer.toLowerCase() !== this.chain.state.controller.toLowerCase()) {
      return 'WrongSigner';
    }
    if (
      approval.amount > mandate.conditionalLimit &&
      obligation.createdBy !== undefined &&
      obligation.createdBy.toLowerCase() !== this.chain.state.controller.toLowerCase()
    ) {
      return 'HumanRequiresControllerObligation';
    }
    return null;
  }

  private settledTo(recipient: Address): bigint {
    let total = 0n;
    for (const s of this.chain.state.settlements) {
      if (s.recipient.toLowerCase() === recipient.toLowerCase()) total += s.amount;
    }
    return total;
  }

  private settledInCategoryThisMonth(category: string): bigint {
    const monthOf = (seconds: number): number => {
      const d = new Date(seconds * 1000);
      return d.getUTCFullYear() * 12 + d.getUTCMonth();
    };
    const thisMonth = monthOf(this.clock.now());
    let total = 0n;
    for (const s of this.chain.state.settlements) {
      if (monthOf(s.settledAt) !== thisMonth) continue;
      const obligation = this.chain.state.obligations.find((o) => o.obligationId === s.obligationId);
      const settledCategory = (obligation?.category ?? `0x${'00'.repeat(32)}`).toLowerCase();
      if (settledCategory === category) total += s.amount;
    }
    return total;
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
    a.category ?? '0x',
    a.mandateId,
    a.mandateVersion,
    a.nonce,
    a.deadline,
  ].join('|');
}

/** The fixture key's signature over a digest. Address-bound, so the module can tell who signed. */
export function signatureFor(address: Address, digest: Hex): Hex {
  return `0x${sha256(`signature:${address.toLowerCase()}:${digest}`)
    .replace('sha256:', '')
    .padEnd(130, '0')
    .slice(0, 130)}` as Hex;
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
    return signatureFor(this.address, digest);
  }
}
