import type {
  Asset,
  Mandate,
  Obligation,
  PaymentIntent,
  PolicyDecision,
  PolicyViolation,
  TreasuryState,
  ViolationCode,
} from '../domain/types.ts';
import { formatAmount } from '../util/money.ts';

/**
 * The policy engine. Zero LLM involvement, zero I/O, no clock reads, no arrays
 * of "recently learned rules". Given the same input it returns the same verdict
 * forever, and every verdict carries a reason a person can read.
 *
 * The ordering below is not cosmetic. Cheap structural facts come first so that
 * a denial names the real cause: if a mandate is revoked, "revoked" is the
 * answer, not "exceeds the daily cap" — the second would be true but useless.
 */

export interface PolicyInput {
  readonly intent: PaymentIntent;
  readonly mandate: Mandate | null;
  readonly obligation: Obligation | null;
  readonly treasury: TreasuryState;
  /** Settled spend already recorded for this company/asset in the current day. */
  readonly dailySpent: bigint;
  /** Settled spend in the current month. */
  readonly monthlySpent?: bigint;
  /** `MandateRegistry.isHalted(companyId)` — the durable spending latch. */
  readonly companyHalted?: boolean;
  /** The company's control version as read at decision time. */
  readonly controlVersion: bigint;
  /** Decision time, unix seconds. Injected so tests are deterministic. */
  readonly now: number;
  /**
   * Amount already authorised per obligation earlier in this same run. Paying one
   * obligation in tranches is legitimate; exceeding its total is not.
   */
  readonly authorizedThisRun: ReadonlyMap<string, bigint>;
  readonly assetOf: (address: `0x${string}`) => Asset | undefined;
}

export function evaluate(input: PolicyInput): PolicyDecision {
  const { intent, mandate, obligation, treasury, dailySpent, now } = input;
  const violations: PolicyViolation[] = [];
  const asset = input.assetOf(intent.asset);
  const deny = (code: ViolationCode, message: string): void => {
    violations.push({ code, message });
  };

  if (!mandate) {
    return decision(false, 'MANDATE_NOT_FOUND', 'no mandate with this id exists for the company');
  }

  // --- Authority first: is this agent still allowed to act at all? ----------
  if (input.companyHalted) {
    // `MandateRegistry.revoke` sets a durable per-company latch, not just a
    // mandate status: once halted, no mandate can be issued or used again.
    const revokedAt = mandate.revokedAt ? ` at ${isoSeconds(mandate.revokedAt)}` : '';
    return decision(
      false,
      'COMPANY_HALTED',
      mandate.revoked
        ? `mandate ${shortId(mandate.mandateId)} was revoked${revokedAt}; spending for this company is permanently halted`
        : 'spending for this company is permanently halted',
    );
  }
  if (mandate.suspended) {
    return decision(
      false,
      'MANDATE_SUSPENDED',
      `mandate ${shortId(mandate.mandateId)} is suspended; payments resume only when it is resumed`,
    );
  }
  if (mandate.revoked) {
    const at = mandate.revokedAt ? ` at ${isoSeconds(mandate.revokedAt)}` : '';
    return decision(
      false,
      'MANDATE_REVOKED',
      `mandate ${shortId(mandate.mandateId)} was revoked${at}; the agent can no longer move treasury funds`,
    );
  }
  if (now < mandate.validFrom) {
    return decision(
      false,
      'MANDATE_NOT_YET_VALID',
      `mandate is not valid until ${isoSeconds(mandate.validFrom)}`,
    );
  }
  if (now > mandate.validUntil) {
    return decision(
      false,
      'MANDATE_EXPIRED',
      `mandate expired at ${isoSeconds(mandate.validUntil)}`,
    );
  }
  if (mandate.issuedAtControlVersion !== input.controlVersion) {
    return decision(
      false,
      'CONTROL_VERSION_STALE',
      `mandate was issued against control version ${mandate.issuedAtControlVersion}, but the company is at ${input.controlVersion}; re-read the mandate before paying`,
    );
  }

  // --- The obligation and the intent must agree, field by field. ------------
  if (!obligation) {
    return decision(
      false,
      'OBLIGATION_NOT_FOUND',
      `no obligation ${shortId(intent.obligationId)} exists for this company`,
    );
  }
  if (obligation.company !== mandate.company) {
    return decision(
      false,
      'OBLIGATION_NOT_FOUND',
      `obligation ${shortId(obligation.obligationId)} belongs to a different company`,
    );
  }
  if (obligation.status === 'settled') {
    return decision(
      false,
      'OBLIGATION_ALREADY_SETTLED',
      `obligation ${shortId(obligation.obligationId)} is already settled${
        obligation.settlementId ? ` by ${shortId(obligation.settlementId)}` : ''
      }`,
    );
  }
  if (obligation.status !== 'approved') {
    return decision(
      false,
      'OBLIGATION_NOT_APPROVED',
      `obligation ${shortId(obligation.obligationId)} is "${obligation.status}"; only approved obligations may be paid`,
    );
  }
  const alreadyAuthorized = input.authorizedThisRun.get(obligation.obligationId) ?? 0n;

  if (intent.amount <= 0n) {
    deny('AMOUNT_INVALID', 'amount must be greater than zero');
  }
  if (intent.recipient.toLowerCase() !== obligation.beneficiary.toLowerCase()) {
    deny(
      'RECIPIENT_MISMATCH',
      `recipient ${shortAddr(intent.recipient)} is not the beneficiary of obligation ${shortId(
        obligation.obligationId,
      )} (${shortAddr(obligation.beneficiary)})`,
    );
  }
  if (intent.asset.toLowerCase() !== obligation.asset.toLowerCase()) {
    const obligationAsset = input.assetOf(obligation.asset);
    deny(
      'ASSET_MISMATCH',
      `asset ${asset?.symbol ?? shortAddr(intent.asset)} is not the obligation's asset (${
        obligationAsset?.symbol ?? shortAddr(obligation.asset)
      })`,
    );
  }
  if (!mandate.allowedAssets.some((a) => a.toLowerCase() === intent.asset.toLowerCase())) {
    deny(
      'ASSET_NOT_ALLOWED',
      `asset ${asset?.symbol ?? shortAddr(intent.asset)} is not on the mandate's allowed list`,
    );
  }
  if (
    mandate.allowedRecipients.length > 0 &&
    !mandate.allowedRecipients.some((r) => r.toLowerCase() === obligation.beneficiary.toLowerCase())
  ) {
    deny(
      'RECIPIENT_NOT_ALLOWED',
      `beneficiary ${shortAddr(obligation.beneficiary)} is not on the mandate's allowed-recipient list`,
    );
  }
  if (intent.amount > obligation.amount) {
    deny(
      'AMOUNT_EXCEEDS_OBLIGATION',
      `intent pays ${display(intent.amount, asset)}, over the ${display(
        obligation.amount,
        input.assetOf(obligation.asset),
      )} this obligation allows`,
    );
  } else if (alreadyAuthorized + intent.amount > obligation.amount) {
    // Tranches are fine; overpaying the obligation is not.
    deny(
      'OBLIGATION_OVERPAID_IN_RUN',
      `would overpay obligation ${shortId(obligation.obligationId)}: ${display(
        alreadyAuthorized,
        input.assetOf(obligation.asset),
      )} of its ${display(obligation.amount, input.assetOf(obligation.asset))} is already authorised in this run`,
    );
  }

  // --- Caps. Amount is compared as base units, never as a float. -----------
  if (intent.amount > mandate.perTxCap) {
    deny(
      'PER_TX_CAP_EXCEEDED',
      `${display(intent.amount, asset)} exceeds the ${display(
        mandate.perTxCap,
        input.assetOf(mandate.allowedAssets[0] ?? intent.asset) ?? asset,
      )} per-transaction cap`,
    );
  }
  const remainingDaily = mandate.dailyCap > dailySpent ? mandate.dailyCap - dailySpent : 0n;
  if (intent.amount > remainingDaily) {
    deny(
      'DAILY_CAP_EXCEEDED',
      `${display(intent.amount, asset)} exceeds the ${display(
        remainingDaily,
        input.assetOf(mandate.allowedAssets[0] ?? intent.asset) ?? asset,
      )} left in today's ${display(
        mandate.dailyCap,
        input.assetOf(mandate.allowedAssets[0] ?? intent.asset) ?? asset,
      )} daily cap`,
    );
  }
  const monthlyRemaining =
    mandate.monthlyCap > (input.monthlySpent ?? 0n) ? mandate.monthlyCap - (input.monthlySpent ?? 0n) : 0n;
  if (intent.amount > monthlyRemaining) {
    deny(
      'MONTHLY_CAP_EXCEEDED',
      `${display(intent.amount, asset)} exceeds the ${display(monthlyRemaining, asset)} left in this month's ${display(
        mandate.monthlyCap,
        asset,
      )} cap`,
    );
  }
  if (intent.amount > (treasury.balances.get(intent.asset.toLowerCase()) ?? 0n)) {
    deny(
      'INSUFFICIENT_TREASURY',
      `treasury holds ${display(
        treasury.balances.get(intent.asset.toLowerCase()) ?? 0n,
        asset,
      )}, less than the ${display(intent.amount, asset)} requested`,
    );
  }

  if (violations.length > 0) {
    const first = violations[0]!;
    return {
      allowed: false,
      code: first.code,
      reason: first.message,
      violations,
    };
  }

  /**
   * Authorised payment is rebuilt from the obligation, not from the intent.
   * The amount is the one that was just validated against the obligation's own
   * figure; recipient and asset are taken from the obligation unconditionally.
   */
  return {
    allowed: true,
    code: 'ALLOW',
    reason: `${display(intent.amount, asset)} to ${shortAddr(obligation.beneficiary)} for obligation ${shortId(
      obligation.obligationId,
    )} is inside the mandate`,
    violations: [],
    authorized: {
      obligationId: obligation.obligationId,
      recipient: obligation.beneficiary,
      asset: obligation.asset,
      amount: intent.amount,
      validUntil: Math.min(mandate.validUntil, input.now + 900),
      controlVersion: input.controlVersion,
      mandateVersion: mandate.version,
    },
  };
}

function decision(allowed: boolean, code: PolicyDecision['code'], reason: string): PolicyDecision {
  return { allowed, code, reason, violations: [{ code: code as ViolationCode, message: reason }] };
}

function display(amount: bigint, asset: Asset | undefined): string {
  if (!asset) return `${amount.toString()} units`;
  return formatAmount(amount, asset);
}

function isoSeconds(seconds: number): string {
  return new Date(seconds * 1000).toISOString().replace('.000Z', 'Z');
}

function shortAddr(a: string): string {
  return a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a;
}

function shortId(id: string): string {
  if (id.startsWith('0x') && id.length > 14) return `${id.slice(0, 10)}…${id.slice(-4)}`;
  return id;
}
