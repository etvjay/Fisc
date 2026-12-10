import type {
  Address,
  Asset,
  ContextObligation,
  ContextSettlement,
  Mandate,
  ModelContext,
  Obligation,
} from '../domain/types.ts';
import type { ChainReader } from '../chain/types.ts';
import { sanitizeMemo } from './untrusted.ts';
import { amountToDecimalString } from '../util/money.ts';
import { sha256 } from '../util/hash.ts';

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

  const [treasury, dailySpent, obligations, settlements] = await Promise.all([
    reader.getTreasury(opts.company),
    reader.getDailySpent(opts.company),
    reader.listOpenObligations(opts.company),
    reader.listRecentSettlements(opts.company, opts.maxSettlements ?? 5),
  ]);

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
    contextObligations.push({
      obligationId: obligation.obligationId,
      beneficiary: obligation.beneficiary,
      asset: asset(obligation.asset),
      amount: obligation.amount,
      memo: memo.text,
      memoFlags: memo.flags,
      dueDate: obligation.dueDate,
      status: obligation.status,
    });
  }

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
      },
      obligations: contextObligations,
      recentSettlements: contextSettlements,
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
    },
    obligations: context.obligations.map((o) => ({
      obligationId: o.obligationId,
      beneficiary: o.beneficiary,
      asset: o.asset.symbol,
      assetAddress: o.asset.address,
      amount: amountToDecimalString(o.amount, o.asset),
      dueDate: new Date(o.dueDate * 1000).toISOString(),
      status: o.status,
    })),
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
