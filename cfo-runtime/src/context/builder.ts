import type {
  Address,
  Asset,
  ContextInstrument,
  ContextObligation,
  ContextSettlement,
  Instrument,
  Mandate,
  ModelContext,
  Obligation,
} from '../domain/types.ts';
import type { ChainReader } from '../chain/types.ts';
import { sanitizeMemo } from './untrusted.ts';
import { amountToDecimalString } from '../util/money.ts';
import { sha256 } from '../util/hash.ts';
import { ZERO_CATEGORY } from '../domain/constants.ts';

export interface BuildContextOptions {
  readonly company: Address;
  readonly companyName?: string;
  readonly mandateId: string;
  readonly assetRegistry: ReadonlyMap<Address, Asset>;
  readonly now: number;
  readonly maxObligations?: number;
  readonly maxSettlements?: number;
}

export interface BuiltContext {
  readonly context: ModelContext;
  readonly mandate: Mandate;
  readonly obligations: readonly Obligation[];
  readonly instruments: readonly Instrument[];
  readonly paidRecipients: ReadonlySet<string>;
  readonly memoFlags: readonly { obligationId: string; flags: readonly string[]; suspicious: boolean }[];
}

/**
 * Assemble the company's state for the model. Everything here is a read; nothing
 * here decides anything. The one transformation that matters is memo
 * neutralisation: obligations arrive as data with their untrusted text already
 * stripped of anything that could address the model.
 */
export async function buildContext(
  reader: ChainReader,
  opts: BuildContextOptions,
): Promise<BuiltContext> {
  const mandate = await reader.getMandate(opts.mandateId);
  if (!mandate) throw new Error(`mandate ${opts.mandateId} not found`);

  const asset = (a: Address): Asset => {
    const found = opts.assetRegistry.get(a.toLowerCase() as Address);
    if (!found) throw new Error(`unknown asset ${a}; add it to the asset registry`);
    return found;
  };

  const [treasury, dailySpent, obligations, settlements, instruments] = await Promise.all([
    reader.getTreasury(opts.company),
    reader.getDailySpent(opts.company),
    reader.listOpenObligations(opts.company),
    reader.listRecentSettlements(opts.company, opts.maxSettlements ?? 5),
    reader.listInstruments(opts.company),
  ]);

  // `paidCount(recipient) > 0` is the contract's own test of "has this company
  // paid this address before", and it is what bounds the autonomous path. Read
  // it for every beneficiary in play; the model is told, but never decides.
  const beneficiaries = new Set(
    [...obligations.map((o) => o.beneficiary), ...settlements.map((s) => s.recipient)].map((a) =>
      a.toLowerCase(),
    ),
  );
  const paidFlags = await Promise.all(
    [...beneficiaries].map(async (b) =>
      (await reader.getPaidCount(opts.company, b as Address)) > 0n ? b : null,
    ),
  );
  const paidRecipients = new Set(paidFlags.filter((b): b is string => b !== null));

  const primaryAsset = asset(mandate.allowedAssets[0] ?? fail('mandate has no allowed assets'));
  const balance = treasury.balances.get(primaryAsset.address.toLowerCase() as Address) ?? 0n;

  const memoFlags: { obligationId: string; flags: readonly string[]; suspicious: boolean }[] = [];
  const contextObligations: ContextObligation[] = [];
  for (const obligation of obligations.slice(0, opts.maxObligations ?? 25)) {
    const memo = sanitizeMemo(obligation.memo, sha256);
    memoFlags.push({
      obligationId: obligation.obligationId,
      flags: memo.flags,
      suspicious: memo.suspicious,
    });
    const linked = instruments.find(
      (i) =>
        obligation.termsHash !== undefined &&
        i.termsHash.toLowerCase() === obligation.termsHash.toLowerCase() &&
        i.participant.toLowerCase() === obligation.beneficiary.toLowerCase(),
    );
    contextObligations.push({
      obligationId: obligation.obligationId,
      beneficiary: obligation.beneficiary,
      asset: asset(obligation.asset),
      amount: obligation.amount,
      memo: memo.text,
      memoFlags: memo.flags,
      dueDate: obligation.dueDate,
      status: obligation.status,
      category: obligation.category ?? ZERO_CATEGORY,
      ...(linked ? { instrumentId: linked.instrumentId } : {}),
    });
  }

  const contextInstruments: ContextInstrument[] = instruments.map((i) => ({
    instrumentId: i.instrumentId,
    participant: i.participant,
    kind: i.kind,
    status: i.status,
    termsHash: i.termsHash,
    accruedAmount: i.accruedAmount,
    effectiveFrom: i.effectiveFrom,
    effectiveUntil: i.effectiveUntil,
  }));

  const contextSettlements: ContextSettlement[] = settlements.map((s) => ({
    obligationId: s.obligationId,
    recipient: s.recipient,
    asset: asset(s.asset),
    amount: s.amount,
    txHash: s.txHash,
    settledAt: s.settledAt,
  }));

  const remainingDailyCap =
    mandate.dailyCap > dailySpent ? mandate.dailyCap - dailySpent : 0n;

  return {
    mandate,
    obligations,
    instruments,
    paidRecipients,
    memoFlags,
    context: {
      company: opts.company,
      companyName: opts.companyName,
      asOf: opts.now,
      treasury: { asset: primaryAsset, balance },
      mandate: {
        mandateId: mandate.mandateId,
        perTxCap: mandate.perTxCap,
        dailyCap: mandate.dailyCap,
        remainingDailyCap,
        allowedAssets: mandate.allowedAssets.map(asset),
        allowedRecipients: mandate.allowedRecipients,
        validUntil: mandate.validUntil,
        issuedAtControlVersion: mandate.issuedAtControlVersion,
        mandateVersion: mandate.version,
        autonomousLimit: mandate.autonomousLimit,
        conditionalLimit: mandate.conditionalLimit,
      },
      obligations: contextObligations,
      recentSettlements: contextSettlements,
      instruments: contextInstruments,
      paidRecipients: [...paidRecipients] as Address[],
    },
  };
}

/** Renders the context for a prompt. Amounts become exact decimal strings. */
export function renderContextForPrompt(context: ModelContext): string {
  const view = {
    asOf: new Date(context.asOf * 1000).toISOString(),
    treasury: {
      asset: context.treasury.asset.symbol,
      assetAddress: context.treasury.asset.address,
      balance: amountToDecimalString(context.treasury.balance, context.treasury.asset),
    },
    mandate: {
      mandateId: context.mandate.mandateId,
      perTransactionCap: amountToDecimalString(
        context.mandate.perTxCap,
        context.treasury.asset,
      ),
      dailyCap: amountToDecimalString(context.mandate.dailyCap, context.treasury.asset),
      remainingDailyCap: amountToDecimalString(
        context.mandate.remainingDailyCap,
        context.treasury.asset,
      ),
      allowedAssets: context.mandate.allowedAssets.map((a) => ({
        symbol: a.symbol,
        address: a.address,
      })),
      validUntil: new Date(context.mandate.validUntil * 1000).toISOString(),
      autonomousLimit: amountToDecimalString(
        context.mandate.autonomousLimit,
        context.treasury.asset,
      ),
      conditionalLimit: amountToDecimalString(
        context.mandate.conditionalLimit,
        context.treasury.asset,
      ),
    },
    obligations: context.obligations.map((o) => ({
      obligationId: o.obligationId,
      beneficiary: o.beneficiary,
      asset: o.asset.symbol,
      assetAddress: o.asset.address,
      amount: amountToDecimalString(o.amount, o.asset),
      dueDate: new Date(o.dueDate * 1000).toISOString(),
      status: o.status,
      category: o.category,
      ...(o.instrumentId ? { instrumentId: o.instrumentId } : {}),
    })),
    instruments: context.instruments.map((i) => ({
      instrumentId: i.instrumentId,
      participant: i.participant,
      kind: i.kind,
      status: i.status,
      termsHash: i.termsHash,
      accruedAmount: amountToDecimalString(i.accruedAmount, context.treasury.asset),
      effectiveFrom: new Date(i.effectiveFrom * 1000).toISOString(),
      effectiveUntil: new Date(i.effectiveUntil * 1000).toISOString(),
    })),
    paidBefore: context.paidRecipients,
    recentSettlements: context.recentSettlements.map((s) => ({
      obligationId: s.obligationId,
      recipient: s.recipient,
      amount: amountToDecimalString(s.amount, s.asset),
      txHash: s.txHash,
      settledAt: new Date(s.settledAt * 1000).toISOString(),
    })),
  };
  return JSON.stringify(view, null, 2);
}

/**
 * Memos go in a separate, explicitly-fenced block rather than inside the JSON
 * above. Keeping them out of the structured payload means the model reads them
 * as annotations on obligations, not as fields it can be told to obey.
 */
export function renderMemosForPrompt(
  context: ModelContext,
  fence: (raw: string) => string,
): string {
  if (context.obligations.length === 0) return '(no obligations)';
  return context.obligations
    .map((o) => `- obligationId ${o.obligationId}${o.memoFlags.length > 0 ? ` [flags: ${o.memoFlags.join(', ')}]` : ''}\n${fence(o.memo)}`)
    .join('\n');
}

function fail(message: string): never {
  throw new Error(message);
}
