/**
 * A typed client over a deployed Fisc company.
 *
 * Two rules shape this file.
 *
 * 1. **Reads are chain reads.** There is no indexer in the path that could report a stale
 *    status or a balance the contract does not hold. `obligations()` and `settlements()` read
 *    events, because the contracts expose no per-company list — `fromBlock` should be the
 *    block the company was created in, or a lower bound the caller is willing to pay for.
 * 2. **The SDK cannot authorise a payment.** It builds `createCompany`, `proposeObligation`
 *    and `approveObligation` transactions and hands them to a wallet the caller controls.
 *    `ExecutionModule.executePayment` is deliberately absent from the client surface: an
 *    external agent submits requests, and the contract decides.
 */
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  encodeFunctionData,
  getAddress,
  http,
  keccak256,
  parseUnits,
  stringToHex,
  zeroAddress,
  type Abi,
  type Account,
  type Chain,
  type Hex,
  type PublicClient,
  type Transport,
  type WalletClient,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import {
  AcquisitionManagerAbi,
  CompanyFactoryAbi,
  CompanyNFTAbi,
  CompanyRegistryAbi,
  CompanyTreasuryAbi,
  EvidenceRegistryAbi,
  ExecutionModuleAbi,
  FounderGovernanceAbi,
  MandateRegistryAbi,
  ObligationManagerAbi,
  ParticipantRegistryAbi,
  ParticipationRegistryAbi,
} from './abi/index.ts';
import { DEFAULT_RPC_URL, loadDeployment, type Deployment } from './deployment.ts';
import {
  ACQUISITION_PHASE,
  APPOINTMENT_STATUS,
  AUTHORITY_CLASS,
  COMPANY_STATUS,
  INSTRUMENT_KIND,
  INSTRUMENT_STATUS,
  MANDATE_STATUS,
  OBLIGATION_STATUS,
  PARTICIPANT_STATUS,
  SCHEDULE_STATUS,
  type AcquisitionProposal,
  type AcquisitionState,
  type Address,
  type Asset,
  type AssetCapsInput,
  type AssetPolicy,
  type Company,
  type ContractAddresses,
  type CoverAssetInput,
  type DueDiligenceGrant,
  type FounderRotation,
  type FounderTimelock,
  type GovernanceState,
  type GrantDueDiligenceInput,
  type ProposeAcquisitionInput,
  type RecordConsiderationInput,
  type CreateCompanyInput,
  type CreateScheduleInput,
  type Evidence,
  type Instrument,
  type Mandate,
  type MandateAsset,
  type Manifest,
  type Money,
  type Obligation,
  type ObligationSettlement,
  type ObligationStatus,
  type Participant,
  type PreparedTransaction,
  type ProposeObligationInput,
  type Schedule,
  type Settlement,
  type Spend,
  type TreasurySnapshot,
} from './types.ts';

export interface FiscOptions {
  readonly rpcUrl?: string;
  readonly deploymentPath?: string;
  /** Inject a client instead of building one — a test transport, or the caller's own. */
  readonly publicClient?: PublicClient;
  /** First block to scan for a company's events. Defaults to 0, correct but slow on a busy chain. */
  readonly fromBlock?: bigint;
  /** Override the deployment parsed from the file. Its addresses still come from that file. */
  readonly deployment?: Deployment;
}

/** Narrows one field of a decoded tuple, by name where the ABI names it and by position otherwise. */
function field<T>(raw: unknown, name: string, index: number): T {
  if (Array.isArray(raw)) return raw[index] as T;
  const record = raw as Record<string, unknown>;
  return (record[name] ?? (raw as unknown as readonly unknown[])[index]) as T;
}

function label<T extends readonly string[]>(labels: T, code: number): T[number] {
  return labels[code] ?? labels[0]!;
}

/** Strict decimal → base units. Rejects anything that is not a plain non-negative decimal. */
export function parseAmount(input: string, decimals: number): bigint {
  if (!/^\d+(\.\d+)?$/.test(input)) throw new Error(`not a decimal amount: ${JSON.stringify(input)}`);
  const [, fraction = ''] = input.split('.');
  if (fraction.length > decimals) {
    throw new Error(`amount ${input} has more precision than ${decimals} decimals allow`);
  }
  return parseUnits(input, decimals);
}

/** Base units → a decimal string. Exact; never a float. */
export function formatAmount(amount: bigint, decimals: number): string {
  const base = 10n ** BigInt(decimals);
  const sign = amount < 0n ? '-' : '';
  const abs = amount < 0n ? -amount : amount;
  const whole = abs / base;
  const fraction = abs % base;
  if (fraction === 0n) return `${sign}${whole}`;
  return `${sign}${whole}.${fraction.toString().padStart(decimals, '0').replace(/0+$/, '')}`;
}

/** Unix seconds, as every timestamp argument in these contracts is. */
export function nowSeconds(): bigint {
  return BigInt(Math.floor(Date.now() / 1000));
}

/**
 * The obligation's `requestId` for a human reference. Unique per company, and stable, so a
 * retried proposal is refused by `RequestIdTaken` instead of creating a second obligation.
 */
export function requestIdFor(companyId: bigint, reference: string): Hex {
  if (reference.length === 0) throw new Error('reference must not be empty');
  return keccak256(stringToHex(`fisc:obligation:${companyId}:${reference}`));
}

/** Phases a proposal can still leave: everything before the handover completes. */
const PRE_TRANSFER_PHASES = new Set<string>([
  'Proposed',
  'DueDiligence',
  'Approved',
  'SettlementPending',
  'Reconciled',
]);

export class FiscClient {
  readonly deployment: Deployment;
  readonly addresses: ContractAddresses;
  readonly asset: Asset;
  readonly chain: Chain;
  readonly publicClient: PublicClient;
  private readonly fromBlock: bigint;

  constructor(options: FiscOptions = {}) {
    this.deployment = options.deployment ?? loadDeployment({ path: options.deploymentPath, rpcUrl: options.rpcUrl });
    this.addresses = this.deployment.contracts;
    this.asset = this.deployment.asset;
    this.fromBlock = options.fromBlock ?? 0n;

    this.chain = defineChain({
      id: this.deployment.chainId,
      name: this.deployment.network,
      nativeCurrency: { name: 'QDay', symbol: 'QDAY', decimals: 18 },
      rpcUrls: { default: { http: [this.deployment.rpcUrl || DEFAULT_RPC_URL] } },
    });

    this.publicClient =
      options.publicClient ??
      (createPublicClient({ chain: this.chain, transport: http(this.deployment.rpcUrl) }) as PublicClient);
  }

  private async read<T>(
    address: Address,
    abi: Abi,
    functionName: string,
    args: readonly unknown[] = [],
  ): Promise<T> {
    const result = await this.publicClient.readContract({
      address,
      abi,
      functionName,
      args,
    } as never);
    return result as T;
  }

  private events(
    address: Address,
    abi: Abi,
    eventName: string,
    args: Record<string, unknown>,
    toBlock?: bigint,
  ) {
    return this.publicClient.getContractEvents({
      address,
      abi,
      eventName,
      args,
      fromBlock: this.fromBlock,
      ...(toBlock === undefined ? {} : { toBlock }),
    } as never);
  }

  // ------------------------------------------------------------------ reads

  async manifest(companyId: bigint): Promise<Manifest> {
    const raw = await this.read<unknown>(this.addresses.registry, CompanyRegistryAbi, 'manifestOf', [companyId]);
    return {
      governance: field<Address>(raw, 'governance', 0),
      treasury: field<Address>(raw, 'treasury', 1),
      executionModule: field<Address>(raw, 'executionModule', 2),
      obligationManager: field<Address>(raw, 'obligationManager', 3),
      mandateRegistry: field<Address>(raw, 'mandateRegistry', 4),
      appointmentRegistry: field<Address>(raw, 'appointmentRegistry', 5),
      participationRegistry: field<Address>(raw, 'participationRegistry', 6),
      participantRegistry: field<Address>(raw, 'participantRegistry', 7),
      evidenceRegistry: field<Address>(raw, 'evidenceRegistry', 8),
      manifestVersion: field<bigint>(raw, 'manifestVersion', 9),
    };
  }

  async company(companyId: bigint): Promise<Company> {
    const manifest = await this.manifest(companyId);
    const [controller, controlVersion, statusCode, paused, tokenId] = await Promise.all([
      this.read<Address>(this.addresses.registry, CompanyRegistryAbi, 'controllerOf', [companyId]),
      this.read<bigint>(this.addresses.registry, CompanyRegistryAbi, 'controlVersion', [companyId]),
      this.read<number>(this.addresses.registry, CompanyRegistryAbi, 'statusOf', [companyId]),
      this.read<boolean>(this.addresses.registry, CompanyRegistryAbi, 'isPaused', [companyId]),
      this.read<bigint>(this.addresses.registry, CompanyRegistryAbi, 'tokenIdOf', [companyId]),
    ]);
    const name = await this.read<string>(this.addresses.nft, CompanyNFTAbi, 'companyName', [tokenId]);

    return {
      companyId,
      tokenId,
      name,
      controller: getAddress(controller),
      status: label(COMPANY_STATUS, Number(statusCode)),
      statusCode: Number(statusCode),
      paused,
      controlVersion,
      manifest,
      asset: this.asset,
    };
  }

  async obligation(obligationId: bigint): Promise<Obligation> {
    const raw = await this.read<unknown>(this.addresses.obligations, ObligationManagerAbi, 'obligationOf', [
      obligationId,
    ]);
    const statusCode = Number(field<number | bigint>(raw, 'status', 11));
    return {
      obligationId: field<bigint>(raw, 'obligationId', 0),
      companyId: field<bigint>(raw, 'companyId', 1),
      beneficiary: field<Address>(raw, 'beneficiary', 2),
      asset: field<Address>(raw, 'asset', 3),
      totalAmount: field<bigint>(raw, 'totalAmount', 4),
      settledAmount: field<bigint>(raw, 'settledAmount', 5),
      requestId: field<Hex>(raw, 'requestId', 6),
      category: field<Hex>(raw, 'category', 7),
      termsHash: field<Hex>(raw, 'termsHash', 8),
      createdBy: field<Address>(raw, 'createdBy', 9),
      dueDate: field<bigint>(raw, 'dueDate', 10),
      status: label(OBLIGATION_STATUS, statusCode),
      statusCode,
      createdAt: field<bigint>(raw, 'createdAt', 12),
      settledAt: field<bigint>(raw, 'settledAt', 13),
    };
  }

  /** Every obligation the company proposed, newest last. `fromBlock` bounds the log scan. */
  async obligations(companyId: bigint, options: { status?: ObligationStatus } = {}): Promise<Obligation[]> {
    const logs = await this.events(this.addresses.obligations, ObligationManagerAbi, 'ObligationProposed', {
      companyId,
    });
    const obligations = await Promise.all(
      logs.map((log) => this.obligation(field<bigint>((log as { args?: unknown }).args, 'obligationId', 0))),
    );
    return options.status ? obligations.filter((o) => o.status === options.status) : obligations;
  }

  /**
   * An amount as the chain holds it AND as a person reads it. `decimal` is null for an asset
   * whose decimals this SDK does not know, because the alternative is a guess that is wrong by
   * six orders of magnitude and looks correct.
   */
  money(asset: Address, amount: bigint): Money {
    const known = asset.toLowerCase() === this.asset.address.toLowerCase();
    return {
      asset,
      decimals: known ? this.asset.decimals : null,
      baseUnits: amount,
      decimal: known ? formatAmount(amount, this.asset.decimals) : null,
    };
  }

  /**
   * What is still owed on an obligation, asked of the contract rather than derived here.
   *
   * This is the number a partial settlement must not exceed. It is `0` for a fully settled or
   * a cancelled obligation, so a caller can use it as the "may I still pay this" test.
   */
  async remainingOf(obligationId: bigint): Promise<Money> {
    const obligation = await this.obligation(obligationId);
    const amount = await this.read<bigint>(this.addresses.obligations, ObligationManagerAbi, 'remainingOf', [
      obligationId,
    ]);
    return this.money(obligation.asset, amount);
  }

  /**
   * Every settlement of ONE obligation, oldest first. This is the partial-payment history: an
   * obligation settled in slices emits `ObligationSettled` once per slice.
   *
   * `ObligationSettled` carries the CUMULATIVE `settledAmount`, not the slice, so the per-slice
   * `amount` here is the difference from the previous settlement. A caller that assumed the event
   * carried the slice would over-report a three-part payment by a factor of six.
   */
  async obligationSettlements(obligationId: bigint): Promise<ObligationSettlement[]> {
    const obligation = await this.obligation(obligationId);
    const logs = await this.events(
      this.addresses.obligations,
      ObligationManagerAbi,
      'ObligationSettled',
      { obligationId },
    );
    const decoded = logs
      .map((log) => {
        const raw = (log as { args?: unknown }).args ?? {};
        return {
          obligationId: field<bigint>(raw, 'obligationId', 0),
          companyId: field<bigint>(raw, 'companyId', 1),
          requestId: field<Hex>(raw, 'requestId', 2),
          beneficiary: field<Address>(raw, 'beneficiary', 3),
          asset: field<Address>(raw, 'asset', 4),
          totalAmount: field<bigint>(raw, 'totalAmount', 5),
          settledAmount: field<bigint>(raw, 'settledAmount', 6),
          blockNumber: (log as { blockNumber?: bigint | null }).blockNumber ?? 0n,
          transactionHash: (log as { transactionHash?: Hex | null }).transactionHash ?? '0x',
          logIndex: (log as { logIndex?: number | null }).logIndex ?? 0,
        };
      })
      .sort((a, b) => (a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : Number(a.blockNumber - b.blockNumber)));

    let previous = 0n;
    return decoded.map((settlement) => {
      const amount = settlement.settledAmount - previous;
      previous = settlement.settledAmount;
      return {
        ...settlement,
        amount,
        isFinal: settlement.settledAmount === settlement.totalAmount && settlement.totalAmount !== 0n,
      };
    });
  }

  // --------------------------------------------------------------- schedules

  async schedule(scheduleId: bigint): Promise<Schedule> {
    const raw = await this.read<unknown>(this.addresses.obligations, ObligationManagerAbi, 'scheduleOf', [
      scheduleId,
    ]);
    const statusCode = Number(field<number | bigint>(raw, 'status', 13));
    return {
      scheduleId: field<bigint>(raw, 'scheduleId', 0),
      companyId: field<bigint>(raw, 'companyId', 1),
      beneficiary: field<Address>(raw, 'beneficiary', 2),
      asset: field<Address>(raw, 'asset', 3),
      amount: field<bigint>(raw, 'amount', 4),
      category: field<Hex>(raw, 'category', 5),
      interval: field<bigint>(raw, 'interval', 6),
      start: field<bigint>(raw, 'start', 7),
      end: field<bigint>(raw, 'end', 8),
      maxRuns: Number(field<number | bigint>(raw, 'maxRuns', 9)),
      runsDone: Number(field<number | bigint>(raw, 'runsDone', 10)),
      lastRunAt: field<bigint>(raw, 'lastRunAt', 11),
      createdBy: field<Address>(raw, 'createdBy', 12),
      status: label(SCHEDULE_STATUS, statusCode),
      statusCode,
    };
  }

  /** Every schedule the company created, oldest first. Reads `ScheduleCreated`; `fromBlock` bounds it. */
  async schedules(companyId: bigint): Promise<Schedule[]> {
    const logs = await this.events(this.addresses.obligations, ObligationManagerAbi, 'ScheduleCreated', {
      companyId,
    });
    const ids = [
      ...new Set(
        logs.map((log) => field<bigint>((log as { args?: unknown }).args, 'scheduleId', 0).toString()),
      ),
    ].map((id) => BigInt(id));
    return Promise.all(ids.map((id) => this.schedule(id)));
  }

  /** The earliest instant the next run may be materialised. `0` when the schedule can never run again. */
  async nextRunAt(scheduleId: bigint): Promise<bigint> {
    return this.read<bigint>(this.addresses.obligations, ObligationManagerAbi, 'nextRunAt', [scheduleId]);
  }

  /** Runs still available: the smaller of what the run cap leaves and what the window leaves. */
  async runsRemaining(scheduleId: bigint): Promise<number> {
    const remaining = await this.read<number | bigint>(
      this.addresses.obligations,
      ObligationManagerAbi,
      'runsRemaining',
      [scheduleId],
    );
    return Number(remaining);
  }

  // ------------------------------------------------------------ multi-asset

  /**
   * The assets a mandate can pay in, each with its own caps and the headroom left in it.
   *
   * `mandate.asset` and the three caps on `Mandate` are the PRIMARY asset's. Every other asset
   * is only visible here — a caller that read the caps off `mandateOf` and paid in a second asset
   * would be reading the wrong cap for the money.
   */
  async mandateAssets(mandateId: bigint, at?: bigint): Promise<MandateAsset[]> {
    const mandate = await this.read<unknown>(this.addresses.mandates, MandateRegistryAbi, 'mandateOf', [mandateId]);
    const companyId = field<bigint>(mandate, 'companyId', 1);
    const timestamp = at ?? nowSeconds();
    const assets = await this.read<readonly Address[]>(
      this.addresses.mandates,
      MandateRegistryAbi,
      'coveredAssets',
      [mandateId],
    );

    return Promise.all(
      assets.map(async (asset) => {
        const [rawPolicy, rawSpend, headroom] = await Promise.all([
          this.read<unknown>(this.addresses.mandates, MandateRegistryAbi, 'assetPolicyOf', [mandateId, asset]),
          this.read<unknown>(this.addresses.mandates, MandateRegistryAbi, 'spendOf', [companyId, asset]),
          this.read<unknown>(this.addresses.mandates, MandateRegistryAbi, 'headroomFor', [
            companyId,
            mandateId,
            asset,
            timestamp,
          ]),
        ]);
        return {
          asset,
          policy: {
            perTxCap: field<bigint>(rawPolicy, 'perTxCap', 0),
            dailyCap: field<bigint>(rawPolicy, 'dailyCap', 1),
            monthlyCap: field<bigint>(rawPolicy, 'monthlyCap', 2),
            covered: field<boolean>(rawPolicy, 'covered', 3),
          },
          daySpent: field<bigint>(rawSpend, 'daySpent', 1),
          monthSpent: field<bigint>(rawSpend, 'monthSpent', 3),
          dailyHeadroom: field<bigint>(headroom, 'dailyRemaining', 0),
          monthlyHeadroom: field<bigint>(headroom, 'monthlyRemaining', 1),
        };
      }),
    );
  }

  /** Whether the mandate can pay in `asset` at all. The same question `consume` asks first. */
  async isAssetCovered(mandateId: bigint, asset: Address): Promise<boolean> {
    return this.read<boolean>(this.addresses.mandates, MandateRegistryAbi, 'isAssetCovered', [mandateId, asset]);
  }

  async treasury(companyId: bigint): Promise<TreasurySnapshot> {
    const manifest = await this.manifest(companyId);
    const [balance, mandateId, halted] = await Promise.all([
      this.read<bigint>(manifest.treasury, CompanyTreasuryAbi, 'balanceOf', [this.asset.address]),
      this.read<bigint>(this.addresses.mandates, MandateRegistryAbi, 'currentMandateId', [companyId]),
      this.read<boolean>(this.addresses.mandates, MandateRegistryAbi, 'isHalted', [companyId]),
    ]);

    let mandate: Mandate | null = null;
    let spend: Spend | null = null;
    let dailyHeadroom = 0n;
    let monthlyHeadroom = 0n;

    if (mandateId !== 0n) {
      const [rawMandate, rawSpend, headroom] = await Promise.all([
        this.read<unknown>(this.addresses.mandates, MandateRegistryAbi, 'mandateOf', [mandateId]),
        this.read<unknown>(this.addresses.mandates, MandateRegistryAbi, 'spendOf', [companyId, this.asset.address]),
        this.read<unknown>(this.addresses.mandates, MandateRegistryAbi, 'headroom', [
          companyId,
          mandateId,
          BigInt(Math.floor(Date.now() / 1000)),
        ]),
      ]);
      const statusCode = Number(field<number | bigint>(rawMandate, 'status', 11));
      mandate = {
        mandateId: field<bigint>(rawMandate, 'mandateId', 0),
        companyId: field<bigint>(rawMandate, 'companyId', 1),
        version: field<bigint>(rawMandate, 'version', 2),
        asset: field<Address>(rawMandate, 'asset', 3),
        perTxCap: field<bigint>(rawMandate, 'perTxCap', 4),
        dailyCap: field<bigint>(rawMandate, 'dailyCap', 5),
        monthlyCap: field<bigint>(rawMandate, 'monthlyCap', 6),
        autonomousLimit: field<bigint>(rawMandate, 'autonomousLimit', 7),
        conditionalLimit: field<bigint>(rawMandate, 'conditionalLimit', 8),
        validFrom: field<bigint>(rawMandate, 'validFrom', 9),
        validUntil: field<bigint>(rawMandate, 'validUntil', 10),
        status: label(MANDATE_STATUS, statusCode),
        statusCode,
        issuedAtControlVersion: field<bigint>(rawMandate, 'issuedAtControlVersion', 12),
        createdAt: field<bigint>(rawMandate, 'createdAt', 13),
      };
      spend = {
        dayIndex: field<bigint>(rawSpend, 'dayIndex', 0),
        daySpent: field<bigint>(rawSpend, 'daySpent', 1),
        monthIndex: field<bigint>(rawSpend, 'monthIndex', 2),
        monthSpent: field<bigint>(rawSpend, 'monthSpent', 3),
      };
      dailyHeadroom = field<bigint>(headroom, 'dailyRemaining', 0);
      monthlyHeadroom = field<bigint>(headroom, 'monthlyRemaining', 1);
    }

    return {
      companyId,
      treasury: manifest.treasury,
      asset: this.asset,
      balance,
      mandateId,
      mandate,
      spend,
      halted,
      dailyHeadroom,
      monthlyHeadroom,
    };
  }

  async evidence(companyId: bigint): Promise<Evidence[]> {
    const digests = await this.read<readonly Hex[]>(
      this.addresses.evidence,
      EvidenceRegistryAbi,
      'evidenceOfCompany',
      [companyId],
    );
    return Promise.all(digests.map((digest) => this.evidenceOf(digest)));
  }

  async evidenceOf(settlementDigest: Hex): Promise<Evidence> {
    const raw = await this.read<unknown>(this.addresses.evidence, EvidenceRegistryAbi, 'evidenceOf', [
      settlementDigest,
    ]);
    const decisionCode = Number(field<number | bigint>(raw, 'decision', 9));
    const authorityCode = Number(field<number | bigint>(raw, 'authorityClass', 10));
    return {
      settlementDigest: field<Hex>(raw, 'settlementDigest', 0),
      companyId: field<bigint>(raw, 'companyId', 1),
      controlVersion: field<bigint>(raw, 'controlVersion', 2),
      obligationId: field<bigint>(raw, 'obligationId', 3),
      requestId: field<Hex>(raw, 'requestId', 4),
      actor: field<Address>(raw, 'actor', 5),
      contextHash: field<Hex>(raw, 'contextHash', 6),
      policyVersion: field<Hex>(raw, 'policyVersion', 7),
      storageRef: field<Hex>(raw, 'storageRef', 8),
      decision: decisionCode === 1 ? 'Allowed' : decisionCode === 2 ? 'Denied' : 'Unknown',
      decisionCode,
      authorityClass: label(AUTHORITY_CLASS, authorityCode),
      recordedAt: field<bigint>(raw, 'recordedAt', 11),
      governanceVersion: field<bigint>(raw, 'governanceVersion', 12),
      agentImplementationVersion: field<Hex>(raw, 'agentImplementationVersion', 13),
    };
  }

  async instruments(companyId: bigint): Promise<Instrument[]> {
    const ids = await this.read<readonly bigint[]>(
      this.addresses.participation,
      ParticipationRegistryAbi,
      'instrumentsOf',
      [companyId],
    );
    return Promise.all(ids.map((id) => this.instrument(id)));
  }

  async instrument(instrumentId: bigint): Promise<Instrument> {
    const raw = await this.read<unknown>(this.addresses.participation, ParticipationRegistryAbi, 'instrumentOf', [
      instrumentId,
    ]);
    const kindCode = Number(field<number | bigint>(raw, 'kind', 4));
    const statusCode = Number(field<number | bigint>(raw, 'status', 8));
    return {
      instrumentId: field<bigint>(raw, 'instrumentId', 0),
      companyId: field<bigint>(raw, 'companyId', 1),
      participantId: field<bigint>(raw, 'participantId', 2),
      participant: field<Address>(raw, 'participant', 3),
      kind: label(INSTRUMENT_KIND, kindCode),
      kindCode,
      termsHash: field<Hex>(raw, 'termsHash', 5),
      effectiveFrom: field<bigint>(raw, 'effectiveFrom', 6),
      effectiveUntil: field<bigint>(raw, 'effectiveUntil', 7),
      status: label(INSTRUMENT_STATUS, statusCode),
      statusCode,
      accruedAmount: field<bigint>(raw, 'accruedAmount', 9),
      version: field<bigint>(raw, 'version', 10),
    };
  }

  async participants(companyId: bigint): Promise<Participant[]> {
    const ids = await this.read<readonly bigint[]>(
      this.addresses.participants,
      ParticipantRegistryAbi,
      'participantsOf',
      [companyId],
    );
    return Promise.all(ids.map((id) => this.participant(id)));
  }

  async participant(participantId: bigint): Promise<Participant> {
    const raw = await this.read<unknown>(this.addresses.participants, ParticipantRegistryAbi, 'participantOf', [
      participantId,
    ]);
    const statusCode = Number(field<number | bigint>(raw, 'status', 5));
    return {
      participantId: field<bigint>(raw, 'participantId', 0),
      companyId: field<bigint>(raw, 'companyId', 1),
      account: field<Address>(raw, 'account', 2),
      role: field<Hex>(raw, 'role', 3),
      consentRef: field<Hex>(raw, 'consentRef', 4),
      status: label(PARTICIPANT_STATUS, statusCode),
      statusCode,
      createdAt: field<bigint>(raw, 'createdAt', 6),
      terminatedAt: field<bigint>(raw, 'terminatedAt', 7),
    };
  }

  /** `PaymentSettled` as emitted by this company's execution module. */
  async settlements(companyId: bigint, toBlock?: bigint): Promise<Settlement[]> {
    const company = await this.company(companyId);
    const logs = await this.events(
      company.manifest.executionModule,
      ExecutionModuleAbi,
      'PaymentSettled',
      { companyId },
      toBlock,
    );
    return logs.map((log) => this.settlementFromLog(log));
  }

  /**
   * Watch settlements for one company. Returns the unwatch function.
   * The transport must support polling (`publicClient` does by default over HTTP).
   */
  subscribeToSettlements(
    companyId: bigint,
    onSettlement: (settlement: Settlement) => void,
    options: { poll?: boolean; onError?: (error: Error) => void } = {},
  ): () => void {
    let unwatch: (() => void) | undefined;
    let cancelled = false;

    void this.company(companyId).then((company) => {
      if (cancelled) return;
      unwatch = this.publicClient.watchContractEvent({
        address: company.manifest.executionModule,
        abi: ExecutionModuleAbi,
        eventName: 'PaymentSettled',
        args: { companyId },
        poll: options.poll ?? true,
        onLogs: (logs: readonly unknown[]) => {
          for (const log of logs) onSettlement(this.settlementFromLog(log as { args?: unknown }));
        },
        onError: options.onError,
      } as never);
    });

    return () => {
      cancelled = true;
      unwatch?.();
    };
  }

  /** What class a payment of `amount` would fall into right now, per the mandate. */
  async authorityClass(mandateId: bigint, amount: bigint, at?: bigint): Promise<string> {
    const timestamp = at ?? BigInt(Math.floor(Date.now() / 1000));
    const code = await this.read<number>(this.addresses.mandates, MandateRegistryAbi, 'authorityClass', [
      mandateId,
      amount,
      timestamp,
    ]);
    return label(AUTHORITY_CLASS, Number(code));
  }

  private settlementFromLog(log: { args?: unknown; blockNumber?: bigint | null; transactionHash?: Hex | null; logIndex?: number | null }): Settlement {
    const raw = log.args ?? {};
    const authorityCode = Number(field<number | bigint>(raw, 'authorityClass', 9));
    return {
      companyId: field<bigint>(raw, 'companyId', 0),
      obligationId: field<bigint>(raw, 'obligationId', 1),
      requestId: field<Hex>(raw, 'requestId', 2),
      mandateId: field<bigint>(raw, 'mandateId', 3),
      mandateVersion: field<bigint>(raw, 'mandateVersion', 4),
      agentId: field<bigint>(raw, 'agentId', 5),
      recipient: field<Address>(raw, 'recipient', 6),
      asset: field<Address>(raw, 'asset', 7),
      amount: field<bigint>(raw, 'amount', 8),
      authorityClass: label(AUTHORITY_CLASS, authorityCode),
      authorityClassCode: authorityCode,
      category: field<Hex>(raw, 'category', 10),
      controlVersion: field<bigint>(raw, 'controlVersion', 11),
      nonce: field<bigint>(raw, 'nonce', 12),
      approvalDigest: field<Hex>(raw, 'approvalDigest', 13),
      blockNumber: log.blockNumber ?? 0n,
      transactionHash: log.transactionHash ?? '0x',
      logIndex: log.logIndex ?? 0,
    };
  }

  // ------------------------------------------------------------------ control

  /**
   * The company's governance state: who governs, the timelock in force, and any live rotation.
   *
   * `pending.readyAt` and `pending.expiresAt` come from the proposal itself, not from the
   * current timelock, because a proposal keeps the delay it was made under. A caller that wants
   * to accept reads `pending.matured` and `pending.waitSeconds` rather than computing them.
   */
  async governance(companyId: bigint): Promise<GovernanceState> {
    const [controller, acquisitionAddress, rawTimelock, rawPending] = await Promise.all([
      this.read<Address>(this.addresses.governance, FounderGovernanceAbi, 'controllerOf', [companyId]),
      this.read<Address>(this.addresses.governance, FounderGovernanceAbi, 'acquisition', []),
      this.read<unknown>(this.addresses.governance, FounderGovernanceAbi, 'timelockOf', [companyId]),
      this.read<unknown>(this.addresses.governance, FounderGovernanceAbi, 'pendingTransferOf', [companyId]),
    ]);

    const timelock: FounderTimelock = {
      proposeDelay: field<bigint>(rawTimelock, 'proposeDelay', 0),
      proposalWindow: field<bigint>(rawTimelock, 'proposalWindow', 1),
    };
    const nominee = getAddress(field<Address>(rawPending, 'nominee', 0));

    return {
      companyId,
      controller: getAddress(controller),
      acquisition: acquisitionAddress === zeroAddress ? null : getAddress(acquisitionAddress),
      timelock,
      pending: nominee === zeroAddress ? null : this.rotationOf(rawPending),
    };
  }

  /**
   * The acquisition workflow for one company, as the contracts currently see it.
   *
   * The manager is discovered through `FounderGovernance.acquisition()` rather than assumed
   * from the deployment file: it is one platform-wide module and is not in a company's
   * manifest, so reading governance is the resolution path that cannot go stale.
   */
  async acquisition(companyId: bigint): Promise<AcquisitionState> {
    const manager = await this.acquisitionAddress();
    const [liveProposalId, approvedAcquirer, rawOpen] = await Promise.all([
      this.read<bigint>(manager, AcquisitionManagerAbi, 'liveProposalOf', [companyId]),
      this.read<Address>(manager, AcquisitionManagerAbi, 'approvedAcquirerOf', [companyId]),
      this.read<unknown>(manager, AcquisitionManagerAbi, 'openObligationsHash', [companyId]),
    ]);

    return {
      companyId,
      manager,
      liveProposalId,
      approvedAcquirer: approvedAcquirer === zeroAddress ? null : getAddress(approvedAcquirer),
      proposal: liveProposalId === 0n ? null : await this.acquisitionProposal(liveProposalId),
      openObligations: {
        hash: field<Hex>(rawOpen, 'hash', 0),
        count: field<bigint>(rawOpen, 'openCount', 1),
      },
    };
  }

  async acquisitionProposal(proposalId: bigint): Promise<AcquisitionProposal> {
    const manager = await this.acquisitionAddress();
    const raw = await this.read<unknown>(manager, AcquisitionManagerAbi, 'proposalOf', [proposalId]);
    const phaseCode = Number(field<number | bigint>(raw, 'phase', 9));
    const phase = label(ACQUISITION_PHASE, phaseCode);
    const expiresAt = field<bigint>(raw, 'expiresAt', 8);
    const baseUnits = field<bigint>(raw, 'considerationAmount', 5);

    return {
      proposalId: field<bigint>(raw, 'proposalId', 0),
      companyId: field<bigint>(raw, 'companyId', 1),
      proposer: getAddress(field<Address>(raw, 'proposer', 2)),
      acquirer: getAddress(field<Address>(raw, 'acquirer', 3)),
      considerationAsset: getAddress(field<Address>(raw, 'considerationAsset', 4)),
      consideration: this.money(getAddress(field<Address>(raw, 'considerationAsset', 4)), baseUnits),
      termsHash: field<Hex>(raw, 'termsHash', 6),
      proposedAt: field<bigint>(raw, 'proposedAt', 7),
      expiresAt,
      phase,
      phaseCode,
      approvalEpoch: field<bigint>(raw, 'approvalEpoch', 10),
      transferEpoch: field<bigint>(raw, 'transferEpoch', 11),
      considerationEscrowed: field<boolean>(raw, 'considerationEscrowed', 12),
      considerationHash: field<Hex>(raw, 'considerationHash', 13),
      reconciliationHash: field<Hex>(raw, 'reconciliationHash', 14),
      reconciledObligations: field<bigint>(raw, 'reconciledObligations', 15),
      inheritedMandateId: field<bigint>(raw, 'inheritedMandateId', 16),
      inheritedMandateVersion: field<bigint>(raw, 'inheritedMandateVersion', 17),
      inheritedAgentCount: field<bigint>(raw, 'inheritedAgentCount', 18),
      reconciledAt: field<bigint>(raw, 'reconciledAt', 19),
      authoritiesFrozenAt: field<bigint>(raw, 'authoritiesFrozenAt', 20),
      rotationHash: field<Hex>(raw, 'rotationHash', 21),
      expired: phase === 'Expired' || (PRE_TRANSFER_PHASES.has(phase) && this.now() > expiresAt),
    };
  }

  /** One due-diligence scope, or null when the controller never granted it. */
  async dueDiligence(proposalId: bigint, grantee: Address, scope: Hex): Promise<DueDiligenceGrant | null> {
    const manager = await this.acquisitionAddress();
    const raw = await this.read<unknown>(manager, AcquisitionManagerAbi, 'dueDiligenceGrant', [
      proposalId,
      grantee,
      scope,
    ]);
    if (!field<boolean>(raw, 'exists', 5)) return null;

    const expiresAt = field<bigint>(raw, 'expiresAt', 3);
    const revoked = field<boolean>(raw, 'revoked', 4);
    return {
      grantee: getAddress(field<Address>(raw, 'grantee', 0)),
      scope: field<Hex>(raw, 'scope', 1),
      grantedAt: field<bigint>(raw, 'grantedAt', 2),
      expiresAt,
      revoked,
      live: !revoked && this.now() <= expiresAt,
    };
  }

  /** Whether the contracts would accept `nominee` as the next controller right now. */
  async isTransferAuthorized(companyId: bigint, nominee: Address): Promise<boolean> {
    const manager = await this.acquisitionAddress();
    return this.read<boolean>(manager, AcquisitionManagerAbi, 'isTransferAuthorized', [companyId, nominee]);
  }

  // ------------------------------------------------------------------ control writes

  prepareProposeFounder(companyId: bigint, next: Address): PreparedTransaction {
    return {
      to: this.addresses.governance,
      data: encodeFunctionData({ abi: FounderGovernanceAbi, functionName: 'proposeFounder', args: [companyId, next] }),
      value: 0n,
      chainId: this.deployment.chainId,
      description: `propose founder rotation of company ${companyId} to ${next}`,
    };
  }

  /** The nominee's acceptance. Refused until the proposal matures, and refused by the contract
   *  when an approved acquisition names a different acquirer. */
  prepareAcceptFounder(companyId: bigint): PreparedTransaction {
    return {
      to: this.addresses.governance,
      data: encodeFunctionData({ abi: FounderGovernanceAbi, functionName: 'acceptFounder', args: [companyId] }),
      value: 0n,
      chainId: this.deployment.chainId,
      description: `accept founder rotation of company ${companyId}`,
    };
  }

  prepareCancelFounderTransfer(companyId: bigint): PreparedTransaction {
    return {
      to: this.addresses.governance,
      data: encodeFunctionData({
        abi: FounderGovernanceAbi,
        functionName: 'cancelFounderTransfer',
        args: [companyId],
      }),
      value: 0n,
      chainId: this.deployment.chainId,
      description: `cancel the pending founder rotation of company ${companyId}`,
    };
  }

  // ------------------------------------------------------------------ acquisition writes
  //
  // Each builder resolves the manager through governance first, so these are async where the
  // governance builders above are not. The alternative — a cached address from the deployment
  // file — would be a second source of truth for an address that governance already owns.

  async prepareProposeAcquisition(input: ProposeAcquisitionInput): Promise<PreparedTransaction> {
    const manager = await this.acquisitionAddress();
    const asset = input.considerationAsset ?? this.asset.address;
    return {
      to: manager,
      data: encodeFunctionData({
        abi: AcquisitionManagerAbi,
        functionName: 'propose',
        args: [input.companyId, input.acquirer, asset, input.considerationAmount, input.termsHash, input.expiresAt],
      }),
      value: 0n,
      chainId: this.deployment.chainId,
      description: `propose acquisition of company ${input.companyId} by ${input.acquirer} for ${formatAmount(input.considerationAmount, this.asset.decimals)} (${input.considerationAmount} base units)`,
    };
  }

  async prepareApproveAcquisition(companyId: bigint): Promise<PreparedTransaction> {
    const manager = await this.acquisitionAddress();
    return {
      to: manager,
      data: encodeFunctionData({ abi: AcquisitionManagerAbi, functionName: 'approve', args: [companyId] }),
      value: 0n,
      chainId: this.deployment.chainId,
      description: `record governance approval of the acquisition of company ${companyId}`,
    };
  }

  async prepareGrantDueDiligence(input: GrantDueDiligenceInput): Promise<PreparedTransaction> {
    const manager = await this.acquisitionAddress();
    return {
      to: manager,
      data: encodeFunctionData({
        abi: AcquisitionManagerAbi,
        functionName: 'grantDueDiligence',
        args: [input.companyId, input.grantee, input.scope, input.expiresAt],
      }),
      value: 0n,
      chainId: this.deployment.chainId,
      description: `grant due diligence ${input.scope} to ${input.grantee} until ${input.expiresAt}`,
    };
  }

  async prepareRevokeDueDiligence(companyId: bigint, grantee: Address, scope: Hex): Promise<PreparedTransaction> {
    const manager = await this.acquisitionAddress();
    return {
      to: manager,
      data: encodeFunctionData({
        abi: AcquisitionManagerAbi,
        functionName: 'revokeDueDiligence',
        args: [companyId, grantee, scope],
      }),
      value: 0n,
      chainId: this.deployment.chainId,
      description: `revoke due diligence ${scope} from ${grantee}`,
    };
  }

  async prepareRecordConsideration(input: RecordConsiderationInput): Promise<PreparedTransaction> {
    const manager = await this.acquisitionAddress();
    return {
      to: manager,
      data: encodeFunctionData({
        abi: AcquisitionManagerAbi,
        functionName: 'recordConsideration',
        args: [
          input.companyId,
          input.asset ?? this.asset.address,
          input.amount,
          input.escrowed,
          input.considerationHash,
        ],
      }),
      value: 0n,
      chainId: this.deployment.chainId,
      description: `record consideration of ${formatAmount(input.amount, this.asset.decimals)} (${input.amount} base units)${input.escrowed ? ', escrowed' : ''}`,
    };
  }

  async prepareReconcileObligations(companyId: bigint): Promise<PreparedTransaction> {
    const manager = await this.acquisitionAddress();
    return {
      to: manager,
      data: encodeFunctionData({ abi: AcquisitionManagerAbi, functionName: 'reconcile', args: [companyId] }),
      value: 0n,
      chainId: this.deployment.chainId,
      description: `reconcile open obligations of company ${companyId}`,
    };
  }

  async prepareFreezeAuthorities(companyId: bigint): Promise<PreparedTransaction> {
    const manager = await this.acquisitionAddress();
    return {
      to: manager,
      data: encodeFunctionData({ abi: AcquisitionManagerAbi, functionName: 'freezeAuthorities', args: [companyId] }),
      value: 0n,
      chainId: this.deployment.chainId,
      description: `freeze the previous control period's appointments for company ${companyId}`,
    };
  }

  async prepareCompleteAcquisition(companyId: bigint): Promise<PreparedTransaction> {
    const manager = await this.acquisitionAddress();
    return {
      to: manager,
      data: encodeFunctionData({ abi: AcquisitionManagerAbi, functionName: 'complete', args: [companyId] }),
      value: 0n,
      chainId: this.deployment.chainId,
      description: `record completion of the acquisition of company ${companyId}`,
    };
  }

  /** The workflow's remaining steps: approve through complete. */
  async proposeFounder(wallet: WalletClient, companyId: bigint, next: Address): Promise<Hex> {
    return this.send(wallet, this.prepareProposeFounder(companyId, next));
  }

  async acceptFounder(wallet: WalletClient, companyId: bigint): Promise<Hex> {
    return this.send(wallet, this.prepareAcceptFounder(companyId));
  }

  async proposeAcquisition(wallet: WalletClient, input: ProposeAcquisitionInput): Promise<Hex> {
    return this.send(wallet, await this.prepareProposeAcquisition(input));
  }

  async approveAcquisition(wallet: WalletClient, companyId: bigint): Promise<Hex> {
    return this.send(wallet, await this.prepareApproveAcquisition(companyId));
  }

  async completeAcquisition(wallet: WalletClient, companyId: bigint): Promise<Hex> {
    return this.send(wallet, await this.prepareCompleteAcquisition(companyId));
  }

  // ------------------------------------------------------------------ internal

  private now(): bigint {
    return BigInt(Math.floor(Date.now() / 1000));
  }

  private rotationOf(raw: unknown): FounderRotation {
    const now = this.now();
    const readyAt = field<bigint>(raw, 'readyAt', 2);
    const expiresAt = field<bigint>(raw, 'expiresAt', 3);
    return {
      nominee: getAddress(field<Address>(raw, 'nominee', 0)),
      proposedAt: field<bigint>(raw, 'proposedAt', 1),
      readyAt,
      expiresAt,
      waitSeconds: readyAt > now ? readyAt - now : 0n,
      matured: now >= readyAt,
      expired: now > expiresAt,
    };
  }

  private async acquisitionAddress(): Promise<Address> {
    const manager = await this.read<Address>(this.addresses.governance, FounderGovernanceAbi, 'acquisition', []);
    if (manager === zeroAddress) {
      throw new Error(
        'this deployment has no acquisition manager bound in FounderGovernance; redeploy or call bindAcquisition first',
      );
    }
    return getAddress(manager);
  }

  // ------------------------------------------------------------------ writes

  /** Build the factory call that creates a company. The caller, not the SDK, holds the key. */
  prepareCreateCompany(input: CreateCompanyInput): PreparedTransaction {
    return {
      to: this.addresses.factory,
      data: encodeFunctionData({
        abi: CompanyFactoryAbi,
        functionName: 'createCompany',
        args: [input.name, input.controller],
      }),
      value: 0n,
      chainId: this.deployment.chainId,
      description: `create company "${input.name}" for ${input.controller}`,
    };
  }

  /**
   * Build the obligation proposal. This is the only write an external agent is given: it
   * records what the company owes. It does not authorise a payment, and no argument here can.
   */
  prepareProposeObligation(input: ProposeObligationInput): PreparedTransaction {
    const requestId = requestIdFor(input.companyId, input.reference);
    return {
      to: this.addresses.obligations,
      data: encodeFunctionData({
        abi: ObligationManagerAbi,
        functionName: 'propose',
        args: [
          input.companyId,
          requestId,
          input.beneficiary,
          input.asset ?? this.asset.address,
          input.amount,
          input.category ?? (`0x${'00'.repeat(32)}` as Hex),
          input.termsHash ?? (`0x${'00'.repeat(32)}` as Hex),
          input.dueDate ?? 0n,
        ],
      }),
      value: 0n,
      chainId: this.deployment.chainId,
      description: `propose obligation ${input.amount} to ${input.beneficiary} (reference ${input.reference})`,
    };
  }

  /**
   * Build the controller's creation of a standing instruction.
   *
   * A schedule materialises obligations; it does not pay. Each run still goes through
   * `executePayment`, so this transaction grants no payment authority the mandate did not
   * already carry — it grants the right to KEEP ASKING, which the controller can stop with
   * `prepareCancelSchedule`.
   */
  prepareCreateSchedule(input: CreateScheduleInput): PreparedTransaction {
    if (input.interval <= 0n) throw new Error('interval must be positive');
    if (input.maxRuns <= 0) throw new Error('maxRuns must be positive');
    if (input.end <= input.start) throw new Error('end must be after start');
    return {
      to: this.addresses.obligations,
      data: encodeFunctionData({
        abi: ObligationManagerAbi,
        functionName: 'createSchedule',
        args: [
          input.companyId,
          input.beneficiary,
          input.asset ?? this.asset.address,
          input.amount,
          input.category ?? (`0x${'00'.repeat(32)}` as Hex),
          input.interval,
          input.start,
          input.end,
          input.maxRuns,
        ],
      }),
      value: 0n,
      chainId: this.deployment.chainId,
      description: `schedule ${input.amount} every ${input.interval}s to ${input.beneficiary}, at most ${input.maxRuns} runs`,
    };
  }

  /**
   * Materialise the next run of a schedule. Permissionless onchain, and deliberately so: it
   * moves no money. The obligation it creates still has to be approved by the controller and
   * paid through the module.
   */
  prepareRunSchedule(scheduleId: bigint): PreparedTransaction {
    return {
      to: this.addresses.obligations,
      data: encodeFunctionData({
        abi: ObligationManagerAbi,
        functionName: 'runSchedule',
        args: [scheduleId],
      }),
      value: 0n,
      chainId: this.deployment.chainId,
      description: `materialise run ${scheduleId}'s next obligation`,
    };
  }

  /** Stop a schedule. Obligations it already created stay payable. */
  prepareCancelSchedule(scheduleId: bigint): PreparedTransaction {
    return {
      to: this.addresses.obligations,
      data: encodeFunctionData({
        abi: ObligationManagerAbi,
        functionName: 'cancelSchedule',
        args: [scheduleId],
      }),
      value: 0n,
      chainId: this.deployment.chainId,
      description: `cancel schedule ${scheduleId}`,
    };
  }

  /** Build the controller's approval of a proposed obligation. */
  prepareApproveObligation(obligationId: bigint): PreparedTransaction {
    return {
      to: this.addresses.obligations,
      data: encodeFunctionData({
        abi: ObligationManagerAbi,
        functionName: 'approve',
        args: [obligationId],
      }),
      value: 0n,
      chainId: this.deployment.chainId,
      description: `approve obligation ${obligationId}`,
    };
  }

  /** Sign and send a prepared transaction through a wallet the caller owns. */
  async send(wallet: WalletClient, prepared: PreparedTransaction): Promise<Hex> {
    if (!wallet.account) throw new Error('wallet has no account; the SDK will not sign with an implicit one');
    return wallet.sendTransaction({
      account: wallet.account,
      chain: wallet.chain ?? null,
      to: prepared.to,
      data: prepared.data,
      value: prepared.value,
    });
  }

  async createCompany(wallet: WalletClient, input: CreateCompanyInput): Promise<Hex> {
    return this.send(wallet, this.prepareCreateCompany(input));
  }

  async proposeObligation(wallet: WalletClient, input: ProposeObligationInput): Promise<Hex> {
    return this.send(wallet, this.prepareProposeObligation(input));
  }

  async approveObligation(wallet: WalletClient, obligationId: bigint): Promise<Hex> {
    return this.send(wallet, this.prepareApproveObligation(obligationId));
  }

  async createSchedule(wallet: WalletClient, input: CreateScheduleInput): Promise<Hex> {
    return this.send(wallet, this.prepareCreateSchedule(input));
  }

  async runSchedule(wallet: WalletClient, scheduleId: bigint): Promise<Hex> {
    return this.send(wallet, this.prepareRunSchedule(scheduleId));
  }

  async cancelSchedule(wallet: WalletClient, scheduleId: bigint): Promise<Hex> {
    return this.send(wallet, this.prepareCancelSchedule(scheduleId));
  }
}

export function createFisc(options: FiscOptions = {}): FiscClient {
  return new FiscClient(options);
}

/** A wallet client for a private key on the deployment's chain. Never log the key. */
export function walletFor(privateKey: Hex, deployment: Deployment): WalletClient<Transport, Chain, Account> {
  const chain = defineChain({
    id: deployment.chainId,
    name: deployment.network,
    nativeCurrency: { name: 'QDay', symbol: 'QDAY', decimals: 18 },
    rpcUrls: { default: { http: [deployment.rpcUrl] } },
  });
  return createWalletClient({ chain, transport: http(deployment.rpcUrl), account: privateKeyToAccount(privateKey) });
}
