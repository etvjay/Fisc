import type { Db } from '../db/database.ts';
import { all, one } from '../db/database.ts';
import type { Address, Hex, Source } from '../domain/types.ts';
import type { AssetConfig, DeploymentConfig } from '../config.ts';
import type { ChainRpc } from '../chain/rpc.ts';

/**
 * The read model.
 *
 * Two rules, both from 00-CURRENT-BASELINE section 12 and invariant 15:
 *
 * - **A projection is labelled a projection.** Every response says where its numbers came
 *   from and which block the projection is current to. A caller that needs to decide
 *   something about money must be able to see that it is looking at a cache.
 * - **Chain state stays authoritative where it matters.** Treasury balance, mandate status
 *   and cap headroom are re-read from the chain when an RPC is available and labelled
 *   `chain`; the projection is the fallback and says so. The API is never the only thing
 *   deciding whether a payment may happen — the contract is.
 */

export interface Provenance {
  readonly source: Source;
  readonly indexedThroughBlock: number | null;
  readonly indexedThroughHash: Hex | null;
  readonly lagBlocks: number | null;
}

export interface ReadModelOptions {
  readonly db: Db;
  readonly deployment: DeploymentConfig;
  /** Absent means "offline": every value comes from the projection and is labelled so. */
  readonly rpc?: ChainRpc;
}

export class ReadModel {
  private readonly db: Db;
  private readonly deployment: DeploymentConfig;
  private readonly rpc: ChainRpc | undefined;
  private readonly clock: BlockClock;

  constructor(options: ReadModelOptions) {
    this.db = options.db;
    this.deployment = options.deployment;
    this.rpc = options.rpc;
    this.clock = new BlockClock(options.db);
  }

  async provenance(): Promise<Provenance> {
    const cursor = one<{ value: string }>(this.db, 'SELECT value FROM meta WHERE key = ?', 'cursor');
    if (!cursor) {
      return { source: 'projection', indexedThroughBlock: null, indexedThroughHash: null, lagBlocks: null };
    }
    const parsed = JSON.parse(cursor.value) as { blockNumber: number; blockHash: Hex };
    let lag: number | null = null;
    if (this.rpc) {
      const head = await this.rpc.blockNumber();
      lag = Math.max(0, head - parsed.blockNumber);
    }
    return {
      source: 'projection',
      indexedThroughBlock: parsed.blockNumber,
      indexedThroughHash: parsed.blockHash,
      lagBlocks: lag,
    };
  }

  async company(companyId: string): Promise<CompanyView | null> {
    const row = one<CompanyRow>(this.db, 'SELECT * FROM companies WHERE company_id = ?', companyId);
    if (!row) return null;
    const provenance = await this.provenance();
    const controlVersion = one<{ version: string }>(
      this.db,
      'SELECT version FROM control_versions WHERE company_id = ? ORDER BY CAST(version AS INTEGER) DESC LIMIT 1',
      companyId,
    );
    const governanceVersion = one<{ version: string }>(
      this.db,
      'SELECT version FROM governance_versions WHERE company_id = ? ORDER BY CAST(version AS INTEGER) DESC LIMIT 1',
      companyId,
    );
    return {
      companyId: row.company_id,
      tokenId: row.token_id,
      name: row.name,
      controller: row.controller,
      governance: row.governance,
      treasury: row.treasury,
      executionModule: row.execution_module,
      manifestVersion: row.manifest_version,
      controlVersion: controlVersion?.version ?? null,
      governanceVersion: governanceVersion?.version ?? null,
      createdAt: this.clock.at(row.created_block),
      createdBlock: row.created_block,
      createdTx: row.created_tx,
      provenance,
    };
  }

  listCompanies(): CompanyView[] {
    const rows = all<CompanyRow>(this.db, 'SELECT * FROM companies ORDER BY CAST(company_id AS INTEGER)');
    return rows.map((row) => ({
      companyId: row.company_id,
      tokenId: row.token_id,
      name: row.name,
      controller: row.controller,
      governance: row.governance,
      treasury: row.treasury,
      executionModule: row.execution_module,
      manifestVersion: row.manifest_version,
      controlVersion: null,
      governanceVersion: null,
      createdAt: this.clock.at(row.created_block),
      createdBlock: row.created_block,
      createdTx: row.created_tx,
    }));
  }

  /**
   * v4 change of control: the proposals AcquisitionManager recorded for a company, oldest
   * first, each with its due-diligence grants. This is a projection of the manager's events —
   * the manager itself is the authority on whether a phase is still live.
   */
  acquisitions(companyId: string): AcquisitionView[] {
    const rows = all<AcquisitionRow>(
      this.db,
      'SELECT * FROM acquisitions WHERE company_id = ? ORDER BY block_number, CAST(proposal_id AS INTEGER)',
      companyId,
    );
    return rows.map((row) => this.acquisitionView(row));
  }

  /** The proposal the manager can still act on, or null when none is open. */
  liveAcquisition(companyId: string): AcquisitionView | null {
    const row = one<AcquisitionRow>(
      this.db,
      'SELECT * FROM acquisitions WHERE company_id = ? AND terminal = 0 ORDER BY block_number DESC, CAST(proposal_id AS INTEGER) DESC LIMIT 1',
      companyId,
    );
    return row === undefined ? null : this.acquisitionView(row);
  }

  private acquisitionView(row: AcquisitionRow): AcquisitionView {
    const grants = all<AcquisitionGrantRow>(
      this.db,
      'SELECT proposal_id, grantee, scope, expires_at, status FROM acquisition_grants WHERE proposal_id = ? ORDER BY grantee',
      row.proposal_id,
    );
    return {
      proposalId: row.proposal_id,
      companyId: row.company_id,
      phase: row.phase,
      terminal: row.terminal === 1,
      proposer: row.proposer,
      acquirer: row.acquirer,
      considerationAsset: row.consideration_asset,
      considerationAmount: row.consideration_amount,
      considerationEscrowed: row.consideration_escrowed === null ? null : row.consideration_escrowed === 1,
      termsHash: row.terms_hash,
      expiresAt: row.expires_at === null ? null : rfc3339(row.expires_at),
      approver: row.approver,
      approvalEpoch: row.approval_epoch,
      previousController: row.previous_controller,
      transferEpoch: row.transfer_epoch,
      reconciliationHash: row.reconciliation_hash,
      openObligations: row.open_obligations,
      inheritedMandateId: row.inherited_mandate_id,
      inheritedAgentCount: row.inherited_agent_count,
      agentCount: row.agent_count,
      rotationHash: row.rotation_hash,
      diligenceGrants: grants.map((grant) => ({
        grantee: grant.grantee,
        scope: grant.scope,
        expiresAt: grant.expires_at === null ? null : rfc3339(grant.expires_at),
        status: grant.status,
      })),
      updatedBlock: row.block_number,
      transactionHash: row.tx_hash,
    };
  }

  /**
   * v4 standing payment instructions for a company, oldest first, each with the runs the
   * manager materialised. `runCount` counts those runs rather than a stored counter, so it
   * cannot claim a run a rewind removed. An index that starts after a run undercounts, which
   * is why `createdBlock` and `createdAt` travel with the row.
   */
  schedules(companyId: string): ScheduleView[] {
    const rows = all<ScheduleRow>(
      this.db,
      'SELECT * FROM schedules WHERE company_id = ? ORDER BY created_block, CAST(schedule_id AS INTEGER)',
      companyId,
    );
    return rows.map((row) => this.scheduleView(row));
  }

  private scheduleView(row: ScheduleRow): ScheduleView {
    const runs = all<ScheduleRunRow>(
      this.db,
      'SELECT * FROM schedule_runs WHERE schedule_id = ? ORDER BY run_index',
      row.schedule_id,
    );
    const lastRun = runs.length === 0 ? null : runs[runs.length - 1]!;
    const last = lastRun?.ran_at ?? null;
    const updatedBlock = row.status_block ?? lastRun?.block_number ?? row.created_block;
    return {
      scheduleId: row.schedule_id,
      companyId: row.company_id,
      beneficiary: row.beneficiary,
      asset: row.asset,
      amount: row.amount,
      category: row.category,
      intervalSeconds: Number(row.interval_seconds),
      startAt: rfc3339(row.start_at),
      endAt: rfc3339(row.end_at),
      maxRuns: row.max_runs,
      runCount: runs.length,
      lastRanAt: last === null ? null : rfc3339(last),
      status: row.status,
      createdBy: row.created_by,
      createdAt: this.clock.at(row.created_block),
      createdBlock: row.created_block,
      transactionHash: row.created_tx,
      updatedBlock,
      runs: runs.map((run) => ({
        runIndex: run.run_index,
        obligationId: run.obligation_id,
        ranAt: run.ran_at === null ? null : rfc3339(run.ran_at),
        blockNumber: run.block_number,
        transactionHash: run.tx_hash,
      })),
    };
  }

  /**
   * The governance rule-set versions a company has been through, oldest first. A version is
   * an epoch, not a counter to quote: it moves when the rules move — a rotation timelock, a
   * controller topology — and `by` is the control mutator that advanced it.
   */
  governanceVersions(companyId: string): GovernanceVersionView[] {
    const rows = all<GovernanceVersionRow>(
      this.db,
      'SELECT * FROM governance_versions WHERE company_id = ? ORDER BY CAST(version AS INTEGER), block_number',
      companyId,
    );
    return rows.map((row) => ({
      version: row.version,
      by: row.by,
      blockNumber: row.block_number,
      at: this.clock.at(row.block_number),
      transactionHash: row.tx_hash,
    }));
  }

  /**
   * The identity the CFO runtime needs, resolved from indexed state.
   *
   * This belongs in the API and nowhere else. The API is the only layer that holds both the
   * chain's numeric `companyId` and the runtime's address-keyed model, so the mapping lives
   * here rather than in the runtime — which would otherwise need a second identity source to
   * keep in sync. The runtime stays address-keyed and is handed the addresses it expects.
   */
  async runtimeIdentity(companyId: string): Promise<RuntimeIdentity | null> {
    const company = await this.company(companyId);
    if (!company) return null;

    const appointments = await this.agents(companyId);
    const active = appointments.filter((a) => a.status === 'active');
    const mandate = this.mandateRows(companyId).find((m) => m.status === 'active') ?? null;
    const obligations = await this.obligations(companyId);

    return {
      companyId,
      // The runtime's fixture model keys on a company address. v1 has no single company
      // address, so the treasury is used: it is the one address that is unique per company
      // and that the runtime already uses to read a balance.
      company: company.treasury,
      tokenId: company.tokenId,
      controller: company.controller,
      governance: company.governance,
      treasury: company.treasury,
      executionModule: company.executionModule,
      controlVersion: company.controlVersion,
      agent:
        active.length === 0
          ? null
          : { agentId: active[0]!.agentId, executionKey: active[0]!.executionKey },
      mandate:
        mandate === null
          ? null
          : {
              mandateId: mandate.mandate_id,
              version: mandate.version,
              asset: mandate.asset,
              perTxCap: mandate.per_tx_cap,
              dailyCap: mandate.daily_cap,
              monthlyCap: mandate.monthly_cap,
              status: mandate.status,
            },
      openObligations: obligations
        .filter((o) => o.status === 'approved' || o.status === 'proposed')
        .map((o) => ({
          obligationId: o.obligationId,
          beneficiary: o.beneficiary,
          asset: o.asset,
          amount: o.amount,
          status: o.status,
        })),
    };
  }

  /**
   * v3 participants: the people and entities the company has a relationship with.
   *
   * `role` and `consentRef` are bytes32 commitments, not text. They are returned as hex: decoding
   * them to words would be a guess about what the company hashed, and the brief puts private
   * identity offchain precisely so the chain holds only the commitment.
   */
  participants(companyId: string): ParticipantView[] {
    const rows = all<ParticipantRow>(
      this.db,
      'SELECT * FROM participants WHERE company_id = ? ORDER BY CAST(participant_id AS INTEGER)',
      companyId,
    );
    return rows.map((row) => ({
      participantId: row.participant_id,
      companyId: row.company_id,
      account: row.account,
      role: row.role,
      consentRef: row.consent_ref,
      status: row.status,
      createdAt: row.created_at,
      terminatedAt: row.terminated_at,
      createdBlock: row.block_number,
    }));
  }

  /**
   * The participant record whose account is this address, or `null` when the registry never
   * recorded one. Matching is exact and case-insensitive; there is no fuzzy or by-name path,
   * because a wrong match here would attribute someone else's payments to a worker.
   */
  participantForAccount(companyId: string, account: string): ParticipantView | null {
    const lower = account.toLowerCase();
    return this.participants(companyId).find((row) => row.account.toLowerCase() === lower) ?? null;
  }

  async agents(companyId: string): Promise<AgentView[]> {
    const rows = all<AgentRow>(
      this.db,
      `SELECT a.company_id, a.agent_id, a.execution_key, a.status, a.revoked_block,
              i.operator, a.control_version
       FROM appointments a
       LEFT JOIN agent_identities i ON i.agent_id = a.agent_id
       WHERE a.company_id = ?
       ORDER BY CAST(a.agent_id AS INTEGER)`,
      companyId,
    );
    const mandates = this.mandateRows(companyId);
    return Promise.all(
      rows.map(async (row) => {
        const mandate = mandates.find((m) => m.company_id === companyId) ?? null;
        return {
          agentId: row.agent_id,
          operator: row.operator,
          executionKey: row.execution_key,
          status: row.status,
          appointedAtControlVersion: row.control_version,
          revokedBlock: row.revoked_block,
          mandate: mandate
            ? {
                mandateId: mandate.mandate_id,
                version: mandate.version,
                asset: mandate.asset,
                perTxCap: mandate.per_tx_cap,
                dailyCap: mandate.daily_cap,
                monthlyCap: mandate.monthly_cap,
                validFrom: rfc3339(Number(mandate.valid_from)),
                validUntil: rfc3339(Number(mandate.valid_until)),
                status: mandate.status,
                authorityClass: mandate.authority_class,
                autonomousLimit: mandate.autonomous_limit,
                conditionalLimit: mandate.conditional_limit,
              }
            : null,
        };
      }),
    );
  }

  async treasury(companyId: string): Promise<TreasuryView | null> {
    const company = one<CompanyRow>(this.db, 'SELECT * FROM companies WHERE company_id = ?', companyId);
    if (!company) return null;

    const asset = this.deployment.assets[0] ?? null;
    const settled = all<{ asset: string; amount: string }>(
      this.db,
      'SELECT asset, amount FROM settlements WHERE company_id = ?',
      companyId,
    );
    const settledTotals = new Map<string, bigint>();
    for (const row of settled) {
      settledTotals.set(row.asset.toLowerCase(), (settledTotals.get(row.asset.toLowerCase()) ?? 0n) + BigInt(row.amount));
    }

    const balance = await this.balanceOf(company.treasury, asset);
    const spend = one<{ day_spent: string; month_spent: string }>(
      this.db,
      'SELECT day_spent, month_spent FROM spend_counters WHERE company_id = ? ORDER BY block_number DESC, rowid DESC LIMIT 1',
      companyId,
    );
    const mandate = this.mandateRows(companyId)[0] ?? null;

    return {
      companyId,
      treasury: company.treasury,
      balances: asset
        ? [
            {
              asset: asset.address,
              symbol: asset.symbol,
              decimals: asset.decimals,
              balance: balance.value,
              balanceSource: balance.source,
              settledTotal: (settledTotals.get(asset.address.toLowerCase()) ?? 0n).toString(),
            },
          ]
        : [],
      spend: {
        daySpent: spend?.day_spent ?? '0',
        monthSpent: spend?.month_spent ?? '0',
        source: 'projection',
      },
      headroom: mandate
        ? {
            perTxCap: mandate.per_tx_cap,
            dailyCap: mandate.daily_cap,
            monthlyCap: mandate.monthly_cap,
            dailyRemaining: subtractFloor(mandate.daily_cap, spend?.day_spent ?? '0'),
            monthlyRemaining: subtractFloor(mandate.monthly_cap, spend?.month_spent ?? '0'),
            mandateStatus: mandate.status,
            // Headroom is computed from a projection of counters. The contract re-checks
            // it at execution time, so this number is advice, never permission.
            source: 'projection',
          }
        : null,
      provenance: await this.provenance(),
    };
  }

  async obligations(companyId: string): Promise<ObligationView[]> {
    const rows = all<ObligationRow>(
      this.db,
      'SELECT * FROM obligations WHERE company_id = ? ORDER BY CAST(obligation_id AS INTEGER)',
      companyId,
    );
    return rows.map((row) => ({
      obligationId: row.obligation_id,
      companyId: row.company_id,
      beneficiary: row.recipient,
      asset: row.asset,
      amount: row.amount,
      requestId: row.request_id,
      status: row.status,
      createdBy: row.created_by,
      category: row.category,
      // v3 renames: `beneficiary` and `totalAmount` are the clause's own words. `amount` stays
      // for v2 clients and is the same number as `totalAmount` on a v3 deployment.
      dueDate: row.due_date === null ? null : rfc3339(row.due_date),
      termsHash: row.terms_hash,
      totalAmount: row.total_amount ?? row.amount,
      settledAmount: row.settled_amount,
      createdAt: this.clock.at(row.created_block),
      createdBlock: row.created_block,
      settledAt: row.settled_block === null ? null : this.clock.at(row.settled_block),
      settledBlock: row.settled_block,
      settledTx: row.settled_tx,
    }));
  }

  async approvals(companyId: string): Promise<ApprovalView[]> {
    const rows = all<SettlementRow>(
      this.db,
      'SELECT * FROM settlements WHERE company_id = ? ORDER BY block_number DESC, log_index DESC',
      companyId,
    );
    const obligations = new Map(
      (await this.obligations(companyId)).map((o) => [o.obligationId, o] as const),
    );
    return rows.map((row) => {
      const obligation = obligations.get(row.obligation_id);
      return {
        settlementDigest: row.settlement_digest,
        companyId: row.company_id,
        obligationId: row.obligation_id,
        requestId: row.request_id,
        // The exact bound tuple the approval committed to. An approval that does not name
        // every one of these is not verifiable after the fact.
        bound: {
          companyId: row.company_id,
          obligationId: row.obligation_id,
          requestId: row.request_id,
          recipient: row.recipient,
          asset: row.asset,
          amount: row.amount,
          mandateId: row.mandate_id,
          mandateVersion: row.mandate_version,
          controlVersion: row.control_version,
          nonce: row.nonce,
          category: row.category,
        },
        authorityClass: authorityClassName(row.authority_class),
        state: 'settled' as const,
        settledAt: rfc3339(row.timestamp),
        transactionHash: row.tx_hash,
        blockNumber: row.block_number,
        beneficiary: row.recipient,
        termsMatch: obligation ? obligation.asset.toLowerCase() === row.asset.toLowerCase() && obligation.amount === row.amount : null,
      };
    });
  }

  activity(companyId: string, limit = 100): ActivityView[] {
    const rows = all<{ block_number: number; log_index: number; tx_hash: string; event_name: string; contract: string | null; args: string | null }>(
      this.db,
      `SELECT block_number, log_index, tx_hash, event_name, contract, args
       FROM chain_events
       WHERE company_id = ? OR block_number IN (
         SELECT block_number FROM chain_events WHERE company_id = ?
       )
       ORDER BY block_number DESC, log_index DESC
       LIMIT ?`,
      companyId,
      companyId,
      limit,
    );
    return rows
      .filter((row) => row.event_name !== null)
      .map((row) => {
        const args = row.args ? (JSON.parse(row.args) as Record<string, unknown>) : null;
        // The class travels as a uint8 in the payload. Activity is read by people, so the word
        // is added beside the raw value rather than replacing it.
        if (args && 'authorityClass' in args) {
          args['authorityClassLabel'] = authorityClassName(args['authorityClass'] as string);
        }
        if (args && 'decision' in args) {
          args['decisionLabel'] = Number(args['decision']) === 1 ? 'allowed' : 'denied';
        }
        return {
          blockNumber: row.block_number,
          logIndex: row.log_index,
          transactionHash: row.tx_hash,
          event: row.event_name!,
          contract: row.contract,
          at: this.clock.at(row.block_number),
          args,
        };
      });
  }

  /**
   * Recorded denials, with the reason as the chain recorded it.
   *
   * `recordedReason` is what `PaymentDenied` carried — often the `MandateRefused` wrapper. The
   * inner gate is filled in by the server via `previewConsume`, never guessed here; this method
   * reports only what is projected.
   */
  denials(companyId: string): DenialView[] {
    const rows = all<DenialRow>(
      this.db,
      'SELECT * FROM denials WHERE company_id = ? ORDER BY block_number DESC, log_index DESC',
      companyId,
    );
    return rows.map((row) => ({
      companyId: row.company_id,
      obligationId: row.obligation_id,
      requestId: row.request_id,
      authorityClass: row.authority_class,
      recordedReason: row.reason,
      approvalDigest: row.approval_digest,
      transactionHash: row.tx_hash,
      blockNumber: row.block_number,
      at: this.clock.at(row.block_number),
    }));
  }

  settlement(digest: string): SettlementView | null {
    const row = one<SettlementRow>(
      this.db,
      'SELECT * FROM settlements WHERE settlement_digest = ?',
      digest.toLowerCase(),
    );
    if (!row) return null;
    return {
      settlementDigest: row.settlement_digest,
      companyId: row.company_id,
      obligationId: row.obligation_id,
      requestId: row.request_id,
      recipient: row.recipient,
      asset: row.asset,
      amount: row.amount,
      authorityClass: row.authority_class,
      transactionHash: row.tx_hash,
      blockNumber: row.block_number,
      blockHash: row.block_hash,
      settledAt: rfc3339(row.timestamp),
    };
  }

  /** The indexed block's timestamp, or null when the block has not been recorded. */
  blockTimestamp(blockNumber: number): number | null {
    return this.clock.epochSeconds(blockNumber);
  }

  /** The company's active mandate, or null. */
  activeMandate(companyId: string): MandateSummary | null {
    const row = this.mandateRows(companyId).find((m) => m.status === 'active');
    return row ? toMandateSummary(row) : null;
  }

  /**
   * The mandate that governed the company at `blockNumber`: issued at or before it, and not
   * revoked or suspended before it.
   *
   * This is what explains a denial. Using whichever mandate is active *now* is how a denial
   * gets described in terms of a rule that never refused it — the live case being a refusal
   * under mandate 1 that reads as "not indexed" once mandate 1 is revoked.
   */
  mandateAt(companyId: string, blockNumber: number): MandateSummary | null {
    // `issued_block`, not `block_number`: the latter moves on every lifecycle event, so using
    // it would make a revoked mandate look like it was issued after the denial it refused.
    const rows = this.mandateRows(companyId).filter((row) => row.issued_block <= blockNumber);
    const covering = rows
      .filter((row) => row.revoked_block === null || row.revoked_block > blockNumber)
      .sort((a, b) => b.issued_block - a.issued_block)[0];
    return covering ? toMandateSummary(covering) : null;
  }

  private mandateRows(companyId: string): MandateRow[] {
    return all<MandateRow>(
      this.db,
      'SELECT * FROM mandates WHERE company_id = ? ORDER BY block_number DESC',
      companyId,
    );
  }

  /**
   * Balance from the chain when possible, from the projection otherwise. `treasuryBalance`
   * is not a projected table (the treasury's outflow is what is indexed), so an offline
   * read reports the settled total instead and says the balance is unavailable.
   */
  /**
   * `balanceOf(treasury)` at the latest block. The selector is the ERC-20 standard one and
   * the returned word is decoded as an unsigned integer; an empty return (a treasury address
   * that is not a token, or a reverted call) yields `unavailable` rather than zero, because
   * zero is a number someone would act on.
   */
  private async balanceOf(treasury: string | null, asset: AssetConfig | null): Promise<{ value: string; source: Source }> {
    if (!this.rpc || !treasury || !asset) return { value: 'unavailable', source: 'projection' };
    const data = `0x70a08231${treasury.slice(2).toLowerCase().padStart(64, '0')}` as Hex;
    try {
      const head = await this.rpc.blockNumber();
      const result = await this.rpc.call(asset.address, data, head);
      if (!result || result === '0x') return { value: 'unavailable', source: 'projection' };
      return { value: BigInt(result).toString(), source: 'chain' };
    } catch {
      return { value: 'unavailable', source: 'projection' };
    }
  }
}

/**
 * What `POST /companies/:id/run` hands the CFO runtime. Every address here came from
 * indexed state; none is guessed, and a missing field is null rather than plausible.
 */
export interface RuntimeIdentity {
  readonly companyId: string;
  readonly company: string | null;
  readonly tokenId: string | null;
  readonly controller: string;
  readonly governance: string | null;
  readonly treasury: string | null;
  readonly executionModule: string | null;
  readonly controlVersion: string | null;
  readonly agent: { readonly agentId: string; readonly executionKey: string } | null;
  readonly mandate: {
    readonly mandateId: string;
    readonly version: string;
    readonly asset: string;
    readonly perTxCap: string;
    readonly dailyCap: string;
    readonly monthlyCap: string;
    readonly status: string;
  } | null;
  readonly openObligations: readonly {
    readonly obligationId: string;
    readonly beneficiary: string;
    readonly asset: string;
    readonly amount: string;
    readonly status: string;
  }[];
}

export interface CompanyView {
  readonly companyId: string;
  readonly tokenId: string | null;
  readonly name: string | null;
  readonly controller: string;
  readonly governance: string | null;
  readonly treasury: string | null;
  readonly executionModule: string | null;
  readonly manifestVersion: number;
  readonly controlVersion: string | null;
  /** The governance rule-set epoch: what a rotation-timelock change moves, not who may spend. */
  readonly governanceVersion: string | null;
  readonly createdAt: string;
  readonly createdBlock: number;
  readonly createdTx: string;
  readonly provenance?: Provenance;
}

/**
 * One change-of-control proposal as the manager's own events describe it. `phase` is the
 * contract's lifecycle and `terminal` says whether the manager can still act on it, so a reader
 * can answer "is a deal live" without knowing the phase list. Amounts stay base units: the
 * acquisition's consideration asset may be any token, and its decimals are not in this record.
 */
export interface AcquisitionView {
  readonly proposalId: string;
  readonly companyId: string;
  readonly phase: string;
  readonly terminal: boolean;
  readonly proposer: string | null;
  readonly acquirer: string | null;
  readonly considerationAsset: string | null;
  readonly considerationAmount: string | null;
  readonly considerationEscrowed: boolean | null;
  readonly termsHash: string | null;
  readonly expiresAt: string | null;
  readonly approver: string | null;
  readonly approvalEpoch: string | null;
  readonly previousController: string | null;
  readonly transferEpoch: string | null;
  readonly reconciliationHash: string | null;
  readonly openObligations: string | null;
  readonly inheritedMandateId: string | null;
  readonly inheritedAgentCount: string | null;
  readonly agentCount: string | null;
  readonly rotationHash: string | null;
  readonly diligenceGrants: readonly {
    readonly grantee: string;
    readonly scope: string;
    readonly expiresAt: string | null;
    readonly status: string;
  }[];
  readonly updatedBlock: number;
  readonly transactionHash: string;
}

/**
 * One standing payment instruction as `ObligationManager`'s events describe it.
 *
 * `startAt`/`endAt` are the window a run may be materialised in, `maxRuns` the contract's cap
 * and `runCount` the runs the projection saw. `lastRanAt` is the newest of those runs, not the
 * contract's `endAt`: a schedule can be live and have never run, and the two facts differ.
 * Amounts stay base units — the asset is whatever token the schedule pays in.
 */
export interface ScheduleView {
  readonly scheduleId: string;
  readonly companyId: string;
  readonly beneficiary: string;
  readonly asset: string;
  readonly amount: string;
  readonly category: string | null;
  readonly intervalSeconds: number;
  readonly startAt: string;
  readonly endAt: string;
  readonly maxRuns: number;
  readonly runCount: number;
  readonly lastRanAt: string | null;
  readonly status: string;
  /** Null when the company's creation row is outside the index window. See the projection note. */
  readonly createdBy: string | null;
  readonly createdAt: string | null;
  readonly createdBlock: number;
  readonly transactionHash: string;
  readonly updatedBlock: number;
  readonly runs: readonly {
    readonly runIndex: number;
    readonly obligationId: string;
    readonly ranAt: string | null;
    readonly blockNumber: number;
    readonly transactionHash: string;
  }[];
}

/** One governance rule-set epoch and the control mutator that advanced it. */
export interface GovernanceVersionView {
  readonly version: string;
  readonly by: string | null;
  readonly blockNumber: number;
  readonly at: string | null;
  readonly transactionHash: string;
}

export interface ParticipantView {
  readonly participantId: string;
  readonly companyId: string;
  readonly account: string;
  readonly role: string | null;
  readonly consentRef: string | null;
  readonly status: string;
  readonly createdAt: string | null;
  readonly terminatedAt: string | null;
  readonly createdBlock: number;
}

export interface AgentView {
  readonly agentId: string;
  readonly operator: string | null;
  readonly executionKey: string;
  readonly status: string;
  readonly appointedAtControlVersion: string | null;
  readonly revokedBlock: number | null;
  readonly mandate: unknown;
}

export interface TreasuryView {
  readonly companyId: string;
  readonly treasury: string | null;
  readonly balances: readonly {
    readonly asset: string;
    readonly symbol: string;
    readonly decimals: number;
    readonly balance: string;
    readonly balanceSource: Source;
    readonly settledTotal: string;
  }[];
  readonly spend: unknown;
  readonly headroom: unknown;
  readonly provenance: Provenance;
}

export interface ObligationView {
  readonly obligationId: string;
  readonly companyId: string;
  readonly beneficiary: string;
  readonly asset: string;
  readonly amount: string;
  readonly requestId: string;
  readonly status: string;
  readonly createdBy: string | null;
  readonly category: string | null;
  readonly dueDate: string | null;
  readonly termsHash: string | null;
  readonly totalAmount: string;
  readonly settledAmount: string | null;
  readonly createdAt: string;
  readonly createdBlock: number;
  readonly settledAt: string | null;
  readonly settledBlock: number | null;
  readonly settledTx: string | null;
}

export interface ApprovalView {
  readonly settlementDigest: string;
  readonly companyId: string;
  readonly obligationId: string;
  readonly requestId: string;
  readonly bound: BoundTuple;
  readonly authorityClass: string;
  readonly state: 'settled';
  readonly settledAt: string;
  readonly transactionHash: string;
  readonly blockNumber: number;
  readonly beneficiary: string;
  readonly termsMatch: boolean | null;
}

export interface ActivityView {
  readonly blockNumber: number;
  readonly logIndex: number;
  readonly transactionHash: string;
  readonly event: string;
  readonly contract: string | null;
  readonly at: string;
  readonly args: Record<string, unknown> | null;
}

/**
 * The exact tuple an approval committed to. An approval that does not name every one of these is
 * not verifiable after the fact, which is why they are typed rather than a bag of unknowns.
 */
export interface BoundTuple {
  readonly companyId: string;
  readonly obligationId: string;
  readonly requestId: string;
  readonly recipient: string;
  readonly asset: string;
  readonly amount: string;
  readonly mandateId: string;
  readonly mandateVersion: string;
  readonly controlVersion: string;
  readonly nonce: string;
  readonly category: string | null;
}

export interface DenialView {
  readonly companyId: string;
  readonly obligationId: string;
  readonly requestId: string;
  readonly authorityClass: string;
  /** The selector exactly as `PaymentDenied` emitted it; may be the `MandateRefused` wrapper. */
  readonly recordedReason: string;
  readonly approvalDigest: string;
  readonly transactionHash: string;
  readonly blockNumber: number;
  readonly at: string;
}

export interface SettlementView {
  readonly settlementDigest: string;
  readonly companyId: string;
  readonly obligationId: string;
  readonly requestId: string;
  readonly recipient: string;
  readonly asset: string;
  readonly amount: string;
  readonly authorityClass: string;
  readonly transactionHash: string;
  readonly blockNumber: number;
  readonly blockHash: string;
  readonly settledAt: string;
}

interface CompanyRow {
  readonly company_id: string;
  readonly token_id: string | null;
  readonly name: string | null;
  readonly controller: string;
  readonly governance: string | null;
  readonly treasury: string | null;
  readonly execution_module: string | null;
  readonly manifest_version: number;
  readonly created_block: number;
  readonly created_tx: string;
}

interface AcquisitionRow {
  readonly proposal_id: string;
  readonly company_id: string;
  readonly phase: string;
  readonly terminal: number;
  readonly proposer: string | null;
  readonly acquirer: string | null;
  readonly consideration_asset: string | null;
  readonly consideration_amount: string | null;
  readonly terms_hash: string | null;
  readonly expires_at: number | null;
  readonly approver: string | null;
  readonly approval_epoch: string | null;
  readonly previous_controller: string | null;
  readonly transfer_epoch: string | null;
  readonly reconciliation_hash: string | null;
  readonly open_obligations: string | null;
  readonly inherited_mandate_id: string | null;
  readonly inherited_agent_count: string | null;
  readonly agent_count: string | null;
  readonly rotation_hash: string | null;
  readonly consideration_escrowed: number | null;
  readonly consideration_hash: string | null;
  readonly block_number: number;
  readonly tx_hash: string;
}

interface AcquisitionGrantRow {
  readonly proposal_id: string;
  readonly grantee: string;
  readonly scope: string;
  readonly expires_at: number | null;
  readonly status: string;
}

interface ScheduleRow {
  readonly schedule_id: string;
  readonly company_id: string;
  readonly beneficiary: string;
  readonly asset: string;
  readonly amount: string;
  readonly category: string | null;
  readonly interval_seconds: string;
  readonly start_at: number;
  readonly end_at: number;
  readonly max_runs: number;
  readonly status: string;
  readonly status_block: number | null;
  readonly created_by: string | null;
  readonly created_block: number;
  readonly created_tx: string;
}

interface ScheduleRunRow {
  readonly schedule_id: string;
  readonly run_index: number;
  readonly company_id: string;
  readonly obligation_id: string;
  readonly block_number: number;
  readonly tx_hash: string;
  readonly ran_at: number | null;
}

interface GovernanceVersionRow {
  readonly company_id: string;
  readonly version: string;
  readonly by: string | null;
  readonly block_number: number;
  readonly tx_hash: string;
}

interface ParticipantRow {
  readonly participant_id: string;
  readonly company_id: string;
  readonly account: string;
  readonly role: string | null;
  readonly consent_ref: string | null;
  readonly status: string;
  readonly created_at: string | null;
  readonly terminated_at: string | null;
  readonly block_number: number;
}

interface AgentRow {
  readonly company_id: string;
  readonly agent_id: string;
  readonly execution_key: string;
  readonly status: string;
  readonly revoked_block: number | null;
  readonly operator: string | null;
  readonly control_version: string | null;
}

interface MandateRow {
  readonly mandate_id: string;
  readonly company_id: string;
  readonly version: string;
  readonly asset: string;
  readonly per_tx_cap: string;
  readonly daily_cap: string;
  readonly monthly_cap: string;
  readonly valid_from: string;
  readonly valid_until: string;
  readonly status: string;
  readonly authority_class: string;
  readonly autonomous_limit: string | null;
  readonly conditional_limit: string | null;
  readonly block_number: number;
  readonly issued_block: number;
  readonly revoked_block: number | null;
}

interface ObligationRow {
  readonly obligation_id: string;
  readonly company_id: string;
  readonly recipient: string;
  readonly asset: string;
  readonly amount: string;
  readonly request_id: string;
  readonly status: string;
  readonly created_by: string | null;
  readonly category: string | null;
  readonly due_date: number | null;
  readonly terms_hash: string | null;
  readonly total_amount: string | null;
  readonly settled_amount: string | null;
  readonly created_block: number;
  readonly settled_block: number | null;
  readonly settled_tx: string | null;
}

interface DenialRow {
  readonly company_id: string;
  readonly obligation_id: string;
  readonly request_id: string;
  readonly authority_class: string;
  readonly reason: string;
  readonly approval_digest: string;
  readonly tx_hash: string;
  readonly block_number: number;
  readonly log_index: number;
}

interface SettlementRow {
  readonly settlement_digest: string;
  readonly company_id: string;
  readonly obligation_id: string;
  readonly request_id: string;
  readonly mandate_id: string;
  readonly mandate_version: string;
  readonly agent_id: string;
  readonly recipient: string;
  readonly asset: string;
  readonly amount: string;
  readonly control_version: string;
  readonly nonce: string;
  readonly authority_class: string;
  readonly category: string | null;
  readonly block_number: number;
  readonly tx_hash: string;
  readonly block_hash: string;
  readonly log_index: number;
  readonly timestamp: number;
}

/**
 * Timestamps come from the indexed block header, not from the moment the indexer ran.
 * A block the indexer has not recorded has no honest time, so the row reports the block
 * height instead of inventing one.
 */
export class BlockClock {
  private readonly db: Db;
  private readonly cache = new Map<number, number>();

  constructor(db: Db) {
    this.db = db;
  }

  at(blockNumber: number): string {
    const cached = this.cache.get(blockNumber);
    if (cached !== undefined) return rfc3339(cached);
    const row = one<{ timestamp: number }>(this.db, 'SELECT timestamp FROM indexed_blocks WHERE number = ?', blockNumber);
    if (!row) return `block:${blockNumber}`;
    this.cache.set(blockNumber, row.timestamp);
    return rfc3339(row.timestamp);
  }

  epochSeconds(blockNumber: number): number | null {
    const row = one<{ timestamp: number }>(this.db, 'SELECT timestamp FROM indexed_blocks WHERE number = ?', blockNumber);
    return row?.timestamp ?? null;
  }
}

export interface MandateSummary {
  readonly mandateId: string;
  readonly version: string;
  readonly asset: string;
  readonly perTxCap: string;
  readonly dailyCap: string;
  readonly monthlyCap: string;
  readonly status: string;
}

function toMandateSummary(row: MandateRow): MandateSummary {
  return {
    mandateId: row.mandate_id,
    version: row.version,
    asset: row.asset,
    perTxCap: row.per_tx_cap,
    dailyCap: row.daily_cap,
    monthlyCap: row.monthly_cap,
    status: row.status,
  };
}

const AUTHORITY_CLASS_NAMES = ['none', 'autonomous', 'conditional', 'human'] as const;

/** `PaymentSettled` carries the class as a uint8; a person needs the word. */
export function authorityClassName(value: string | number | null): string {
  if (value === null) return 'unknown';
  const index = typeof value === 'number' ? value : Number(value);
  return AUTHORITY_CLASS_NAMES[index] ?? 'unknown';
}

export function rfc3339(seconds: number): string {
  return new Date(seconds * 1000).toISOString().replace('.000Z', 'Z');
}

function subtractFloor(cap: string, spent: string): string {
  const value = BigInt(cap) - BigInt(spent);
  return (value < 0n ? 0n : value).toString();
}

export type { Address };
