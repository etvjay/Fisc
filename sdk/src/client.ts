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
  CompanyFactoryAbi,
  CompanyNFTAbi,
  CompanyRegistryAbi,
  CompanyTreasuryAbi,
  EvidenceRegistryAbi,
  ExecutionModuleAbi,
  MandateRegistryAbi,
  ObligationManagerAbi,
  ParticipantRegistryAbi,
  ParticipationRegistryAbi,
} from './abi/index.ts';
import { DEFAULT_RPC_URL, loadDeployment, type Deployment } from './deployment.ts';
import {
  APPOINTMENT_STATUS,
  AUTHORITY_CLASS,
  COMPANY_STATUS,
  INSTRUMENT_KIND,
  INSTRUMENT_STATUS,
  MANDATE_STATUS,
  OBLIGATION_STATUS,
  PARTICIPANT_STATUS,
  type Address,
  type Asset,
  type Company,
  type ContractAddresses,
  type CreateCompanyInput,
  type Evidence,
  type Instrument,
  type Manifest,
  type Mandate,
  type Obligation,
  type ObligationStatus,
  type Participant,
  type PreparedTransaction,
  type ProposeObligationInput,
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

/**
 * The obligation's `requestId` for a human reference. Unique per company, and stable, so a
 * retried proposal is refused by `RequestIdTaken` instead of creating a second obligation.
 */
export function requestIdFor(companyId: bigint, reference: string): Hex {
  if (reference.length === 0) throw new Error('reference must not be empty');
  return keccak256(stringToHex(`fisc:obligation:${companyId}:${reference}`));
}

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
