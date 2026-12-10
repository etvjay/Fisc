import type {
  Asset,
  ExecutableAuthorityClass,
  Instrument,
  Mandate,
  Obligation,
  PaymentIntent,
  PolicyDecision,
  PolicyViolation,
  TreasuryState,
  ViolationCode,
} from '../domain/types.ts';
import { formatAmount } from '../util/money.ts';
import { ZERO_CATEGORY } from '../domain/constants.ts';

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
  /**
   * Addresses this company has already settled a payment to, at least once.
   * `ExecutionModule.paidCount(recipient) > 0`, read fresh. This is what makes
   * the autonomous path narrow: a hijacked agent cannot pay a stranger
   * autonomously, because a stranger has never been paid.
   */
  readonly paidRecipients?: ReadonlySet<string>;
  /**
   * Active instruments this company has issued. A compensation instrument's
   * terms (here its terms commitment and accrued entitlement) are what the
   * obligation is checked against.
   */
  readonly instruments?: readonly Instrument[];
  /** The company's controller. Required by the Human authority class. */
  readonly controller?: `0x${string}`;
  /** Lifetime settled spend per lowercased recipient — the contract's window. */
  readonly recipientSpent?: ReadonlyMap<string, bigint>;
  /** This UTC month's settled spend per lowercased bytes32 category. */
  readonly categorySpent?: ReadonlyMap<string, bigint>;
  /** Amount already settled against each instrument, keyed by instrument id. */
  readonly instrumentSettled?: ReadonlyMap<string, bigint>;
}

export function evaluate(input: PolicyInput): PolicyDecision {
  const { intent, mandate, obligation, treasury, dailySpent, now } = input;
  const violations: PolicyViolation[] = [];
  const asset = input.assetOf(intent.asset);
  const deny = (code: ViolationCode, message: string): void => {
    violations.push({ code, message });
  };

  if (!mandate) {
    return {
      ...decision(false, 'MANDATE_NOT_FOUND', 'no mandate with this id exists for the company'),
      authorityClass: 'none',
      authorityReason: 'no mandate governs this payment, so no signer is entitled to execute it',
    };
  }

  /**
   * Derive the class up front, from the mandate and chain state only. It is
   * recorded on every verdict — including a denial — because "what would this
   * have required" is part of the evidence, and because the model must never be
   * able to influence it.
   */
  const authority = deriveAuthority(input, mandate, obligation, asset);

  // Every terminal verdict below carries the class it would have required, so a
  // denial is evidence about authority and not only about the violated cap.
  const refuse = (code: ViolationCode, message: string): PolicyDecision => ({
    allowed: false,
    code,
    reason: message,
    violations: [{ code, message }],
    authorityClass: authority.class,
    authorityReason: authority.reason,
  });

  // --- Authority first: is this agent still allowed to act at all? ----------
  if (input.companyHalted) {
    // `MandateRegistry.revoke` sets a durable per-company latch, not just a
    // mandate status: once halted, no mandate can be issued or used again.
    const revokedAt = mandate.revokedAt ? ` at ${isoSeconds(mandate.revokedAt)}` : '';
    return refuse(
      'COMPANY_HALTED',
      mandate.revoked
        ? `mandate ${shortId(mandate.mandateId)} was revoked${revokedAt}; spending for this company is permanently halted`
        : 'spending for this company is permanently halted',
    );
  }
  if (mandate.suspended) {
    return refuse(
      'MANDATE_SUSPENDED',
      `mandate ${shortId(mandate.mandateId)} is suspended; payments resume only when it is resumed`,
    );
  }
  if (mandate.revoked) {
    const at = mandate.revokedAt ? ` at ${isoSeconds(mandate.revokedAt)}` : '';
    return refuse(
      'MANDATE_REVOKED',
      `mandate ${shortId(mandate.mandateId)} was revoked${at}; the agent can no longer move treasury funds`,
    );
  }
  if (now < mandate.validFrom) {
    return refuse(
      'MANDATE_NOT_YET_VALID',
      `mandate is not valid until ${isoSeconds(mandate.validFrom)}`,
    );
  }
  if (now > mandate.validUntil) {
    return refuse(
      'MANDATE_EXPIRED',
      `mandate expired at ${isoSeconds(mandate.validUntil)}`,
    );
  }
  if (mandate.issuedAtControlVersion !== input.controlVersion) {
    return refuse(
      'CONTROL_VERSION_STALE',
      `mandate was issued against control version ${mandate.issuedAtControlVersion}, but the company is at ${input.controlVersion}; re-read the mandate before paying`,
    );
  }

  // --- The obligation and the intent must agree, field by field. ------------
  if (!obligation) {
    return refuse(
      'OBLIGATION_NOT_FOUND',
      `no obligation ${shortId(intent.obligationId)} exists for this company`,
    );
  }
  if (obligation.company !== mandate.company) {
    return refuse(
      'OBLIGATION_NOT_FOUND',
      `obligation ${shortId(obligation.obligationId)} belongs to a different company`,
    );
  }
  if (obligation.status === 'settled') {
    return refuse(
      'OBLIGATION_ALREADY_SETTLED',
      `obligation ${shortId(obligation.obligationId)} is already settled${
        obligation.settlementId ? ` by ${shortId(obligation.settlementId)}` : ''
      }`,
    );
  }
  if (obligation.status !== 'approved') {
    return refuse(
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

  // --- Optional per-recipient and per-category ceilings. -------------------
  // A cap of 0 means "no specific cap"; the per-tx and window caps still apply.
  const recipientKey = obligation.beneficiary.toLowerCase();
  const recipientCap = mandate.recipientCaps?.get(recipientKey) ?? 0n;
  if (recipientCap > 0n) {
    const projected = (input.recipientSpent?.get(recipientKey) ?? 0n) + intent.amount;
    if (projected > recipientCap) {
      deny(
        'RECIPIENT_CAP_EXCEEDED',
        `${display(projected, asset)} to ${shortAddr(obligation.beneficiary)} would exceed that recipient's ${display(
          recipientCap,
          asset,
        )} cap`,
      );
    }
  }
  const category = obligation.category ?? ZERO_CATEGORY;
  const categoryCap = mandate.categoryCaps?.get(category.toLowerCase()) ?? 0n;
  if (categoryCap > 0n) {
    const projected = (input.categorySpent?.get(category.toLowerCase()) ?? 0n) + intent.amount;
    if (projected > categoryCap) {
      deny(
        'CATEGORY_CAP_EXCEEDED',
        `${display(projected, asset)} in category ${shortCategory(category)} would exceed that category's ${display(
          categoryCap,
          asset,
        )} cap`,
      );
    }
  }

  // --- Participation: a compensation instrument's terms bound the obligation.
  const instrumentCheck = checkInstrument(input, obligation, intent.amount, asset);
  if (instrumentCheck) deny(instrumentCheck.code, instrumentCheck.message);

  // --- The authority class the payment would run under, and its conditions.
  /**
   * `ExecutionModule._validate` requires the agent's own signature for the
   * Autonomous band and reverts `RecipientNotEstablished` when this company has
   * never paid the recipient; the controller's signature is refused there too
   * (`WrongSigner`). So a payment inside the autonomous band to a stranger has
   * no signer at all, and refusing it here is the honest verdict rather than
   * routing it to a key the contract will reject.
   */
  if (authority.class === 'autonomous' && !authority.recipientKnown) {
    deny(
      'AUTONOMOUS_STRANGER',
      `autonomous spending is refused: ${shortAddr(
        obligation.beneficiary,
      )} has never been paid by this company, and the contract accepts neither the agent's signature nor the controller's for a payment at or below the ${display(
        mandate.autonomousLimit,
        asset,
      )} autonomous limit`,
    );
  }
  if (
    authority.class === 'human' &&
    obligation.createdBy !== undefined &&
    input.controller !== undefined &&
    obligation.createdBy.toLowerCase() !== input.controller.toLowerCase()
  ) {
    deny(
      'HUMAN_CLASS_REQUIRES_CONTROLLER_OBLIGATION',
      `a payment above the ${display(
        mandate.conditionalLimit,
        asset,
      )} conditional limit must be proposed by the controller; obligation ${shortId(
        obligation.obligationId,
      )} was proposed by ${shortAddr(obligation.createdBy)}`,
    );
  }

  if (violations.length > 0) {
    const first = violations[0]!;
    return {
      allowed: false,
      code: first.code,
      reason: first.message,
      violations,
      authorityClass: authority.class,
      authorityReason: authority.reason,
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
    )} is inside the mandate (${authority.class} authority)`,
    violations: [],
    authorityClass: authority.class,
    authorityReason: authority.reason,
    authorized: {
      obligationId: obligation.obligationId,
      recipient: obligation.beneficiary,
      asset: obligation.asset,
      amount: intent.amount,
      category: obligation.category ?? ZERO_CATEGORY,
      validUntil: Math.min(mandate.validUntil, input.now + 900),
      controlVersion: input.controlVersion,
      mandateVersion: mandate.version,
      authorityClass: authority.class,
    },
  };
}

interface DerivedAuthority {
  readonly class: ExecutableAuthorityClass;
  readonly reason: string;
  /** Whether this company has settled a payment to this recipient before. */
  readonly recipientKnown: boolean;
}

/**
 * The class decision. Deterministic, from the mandate and chain state only.
 *
 * Order matters and mirrors `ExecutionModule`:
 *   - at or below `autonomousLimit`, the agent's own key may sign — but only for
 *     a recipient the company has already paid. A stranger falls through to the
 *     controller, which is what stops a hijacked agent paying an attacker.
 *   - at or below `conditionalLimit`, the controller's signature suffices.
 *   - above it, the payment is Human: controller signature, and the obligation
 *     must have been proposed by the controller.
 *
 * `autonomousLimit = 0` reproduces v1 exactly: every payment is at least
 * conditional, and the agent never signs alone.
 */
function deriveAuthority(
  input: PolicyInput,
  mandate: Mandate,
  obligation: Obligation | null,
  asset: Asset | undefined,
): DerivedAuthority {
  const amount = input.intent.amount;
  // The class describes the payment that was proposed, so it names the address
  // the intent pays — not the obligation's beneficiary. For an allowed payment
  // those are the same address; for a mismatched one the honest answer is about
  // the recipient the agent tried to pay.
  const recipient = input.intent.recipient.toLowerCase();
  const recipientKnown = input.paidRecipients?.has(recipient) ?? false;

  if (amount > 0n && amount <= mandate.autonomousLimit) {
    return {
      class: 'autonomous',
      recipientKnown,
      reason: recipientKnown
        ? `${display(amount, asset)} is within the ${display(mandate.autonomousLimit, asset)} autonomous limit and this company has paid this recipient before, so the agent's own signature suffices`
        : `${display(amount, asset)} is within the ${display(mandate.autonomousLimit, asset)} autonomous limit, but ${shortAddr(
            input.intent.recipient,
          )} has never been paid by this company; the contract accepts neither the agent's signature nor the controller's in this band`,
    };
  }
  if (amount <= mandate.conditionalLimit) {
    return {
      class: 'conditional',
      recipientKnown,
      reason: `${display(amount, asset)} is within the ${display(mandate.conditionalLimit, asset)} conditional limit, so the controller's signature is required`,
    };
  }
  return {
    class: 'human',
    recipientKnown,
    reason: `${display(amount, asset)} is above the ${display(
      mandate.conditionalLimit,
      asset,
    )} conditional limit, so this is a human-authorised payment`,
  };
}

/**
 * A compensation instrument is the terms an obligation is checked against: the
 * obligation names the instrument's terms commitment, and the payment may not
 * exceed what that instrument has accrued. A terminated instrument keeps its
 * accrual payable; a suspended one does not pay at all.
 */
function checkInstrument(
  input: PolicyInput,
  obligation: Obligation,
  amount: bigint,
  asset: Asset | undefined,
): { code: ViolationCode; message: string } | null {
  const instruments = input.instruments ?? [];
  const linked = instruments.find((i) => instrumentMatches(i, obligation));
  if (linked) {
    if (linked.status === 'suspended') {
      return {
        code: 'INSTRUMENT_SUSPENDED',
        message: `instrument ${shortId(linked.instrumentId)} is suspended, so its obligations do not pay`,
      };
    }
    if (linked.status === 'proposed' || linked.status === 'expired') {
      return {
        code: 'INSTRUMENT_NOT_ACTIVE',
        message: `instrument ${shortId(linked.instrumentId)} is ${linked.status}, so it does not pay`,
      };
    }
    const paidAgainst = input.instrumentSettled?.get(linked.instrumentId) ?? 0n;
    if (paidAgainst + amount > linked.accruedAmount) {
      return {
        code: 'INSTRUMENT_OVERPAID',
        message: `${display(paidAgainst + amount, asset)} against instrument ${shortId(
          linked.instrumentId,
        )} exceeds the ${display(linked.accruedAmount, asset)} it has accrued`,
      };
    }
    return null;
  }

  // An obligation that names an instrument's terms but has no such instrument,
  // or whose participant is not the beneficiary, is not payable as compensation.
  if (!obligation.termsHash) return null;
  const byTerms = instruments.find(
    (i) => i.termsHash.toLowerCase() === obligation.termsHash!.toLowerCase(),
  );
  if (!byTerms) {
    return {
      code: 'INSTRUMENT_NOT_ACTIVE',
      message: `obligation ${shortId(
        obligation.obligationId,
      )} was created under terms ${shortId(obligation.termsHash)} but no participation instrument carries them, so its entitlement cannot be verified`,
    };
  }
  if (byTerms.participant.toLowerCase() !== obligation.beneficiary.toLowerCase()) {
    return {
      code: 'INSTRUMENT_PARTICIPANT_MISMATCH',
      message: `obligation ${shortId(obligation.obligationId)} pays ${shortAddr(
        obligation.beneficiary,
      )}, but instrument ${shortId(byTerms.instrumentId)} names ${shortAddr(byTerms.participant)}`,
    };
  }
  return null;
}

function instrumentMatches(instrument: Instrument, obligation: Obligation): boolean {
  if (instrument.participant.toLowerCase() !== obligation.beneficiary.toLowerCase()) return false;
  if (!obligation.termsHash) return false;
  return instrument.termsHash.toLowerCase() === obligation.termsHash.toLowerCase();
}

function shortCategory(category: string): string {
  return category.length > 12 ? `${category.slice(0, 10)}…` : category;
}

function decision(allowed: boolean, code: PolicyDecision['code'], reason: string): PolicyDecision {
  return {
    allowed,
    code,
    reason,
    violations: [{ code: code as ViolationCode, message: reason }],
    authorityClass: 'none',
    authorityReason: 'no mandate governs this payment, so no signer is entitled to execute it',
  };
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
