import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import type {
  Address,
  Mandate,
  Obligation,
  PaymentIntent,
  TreasuryState,
} from '../src/domain/types.ts';
import type { PolicyInput as EngineInput } from '../src/policy/engine.ts';
import { evaluate } from '../src/policy/engine.ts';
import { ASSETS, ASSET_REGISTRY, NORTHSTAR } from '../src/scenarios/definitions.ts';

/**
 * Each case here is a denial the brief names, plus the ALLOW that proves the
 * engine is not simply refusing everything. Every assertion checks the reason
 * string, not just the boolean: a denial with the wrong reason is a denial the
 * person cannot act on.
 */

const TUSD8 = ASSETS[0]!;
const USDC = ASSETS[1]!;
const NOW = 1_766_000_000;

const company = NORTHSTAR.company;
const agent = NORTHSTAR.agent;
const beneficiary = NORTHSTAR.beneficiaries.cutwater;
const otherParty = NORTHSTAR.beneficiaries.halden;

function mandate(overrides: Partial<Mandate> = {}): Mandate {
  return {
    mandateId: NORTHSTAR.mandateId,
    company,
    agent,
    version: 1n,
    perTxCap: 20n * 10n ** 6n,
    dailyCap: 50n * 10n ** 6n,
    monthlyCap: 500n * 10n ** 6n,
    allowedAssets: [TUSD8.address],
    allowedRecipients: [],
    validFrom: NOW - 86_400,
    validUntil: NOW + 30 * 86_400,
    revoked: false,
    issuedAtControlVersion: 7n,
    autonomousLimit: 0n,
    conditionalLimit: 20n * 10n ** 6n,
    ...overrides,
  };
}

function obligation(overrides: Partial<Obligation> = {}): Obligation {
  return {
    obligationId: '1001',
    company,
    beneficiary,
    asset: TUSD8.address,
    amount: 15n * 10n ** 6n,
    dueDate: NOW + 7_200,
    memo: 'Q4 design retainer.',
    status: 'approved',
    ...overrides,
  };
}

function treasury(balances: Record<string, bigint> = {}): TreasuryState {
  return { company, balances: new Map(Object.entries(balances)) };
}

function intent(overrides: Partial<PaymentIntent> = {}): PaymentIntent {
  return {
    obligationId: '1001',
    recipient: beneficiary,
    asset: TUSD8.address,
    amount: 15n * 10n ** 6n,
    rationale: 'due today',
    ...overrides,
  };
}

function input(overrides: Partial<EngineInput> = {}): EngineInput {
  return {
    intent: intent(),
    mandate: mandate(),
    obligation: obligation(),
    treasury: treasury({ [TUSD8.address.toLowerCase()]: 100n * 10n ** 6n }),
    dailySpent: 0n,
    controlVersion: 7n,
    now: NOW,
    authorizedThisRun: new Map<string, bigint>(),
    assetOf: (a: Address) => ASSET_REGISTRY.get(a.toLowerCase() as Address),
    ...overrides,
  };
}

describe('policy engine — the shape of a verdict', () => {
  test('allows a payment inside every limit and returns the obligation-derived authorisation', () => {
    const decision = evaluate(input());
    assert.equal(decision.allowed, true);
    assert.equal(decision.code, 'ALLOW');
    assert.deepEqual(decision.violations, []);
    assert.ok(decision.authorized);
    assert.equal(decision.authorized.obligationId, '1001');
    assert.equal(decision.authorized.recipient, beneficiary);
    assert.equal(decision.authorized.asset, TUSD8.address);
    assert.equal(decision.authorized.amount, 15n * 10n ** 6n);
  });

  test('is deterministic: the same input yields the identical verdict', () => {
    const a = evaluate(input());
    const b = evaluate(input());
    assert.deepEqual(a, b);
  });
});

describe('policy engine — mandate authority', () => {
  test('denies a revoked mandate and says when it was revoked', () => {
    const d = evaluate(
      input({ mandate: mandate({ revoked: true, revokedAt: NOW - 600 }) }),
    );
    assert.equal(d.allowed, false);
    assert.equal(d.code, 'MANDATE_REVOKED');
    assert.match(d.reason, /revoked/);
  });

  test('denies an expired mandate', () => {
    const d = evaluate(input({ mandate: mandate({ validUntil: NOW - 1 }) }));
    assert.equal(d.allowed, false);
    assert.equal(d.code, 'MANDATE_EXPIRED');
    assert.match(d.reason, /expired/);
  });

  test('denies a mandate that is not yet valid', () => {
    const d = evaluate(input({ mandate: mandate({ validFrom: NOW + 3_600 }) }));
    assert.equal(d.allowed, false);
    assert.equal(d.code, 'MANDATE_NOT_YET_VALID');
  });

  test('denies a stale control version', () => {
    const d = evaluate(input({ controlVersion: 8n }));
    assert.equal(d.allowed, false);
    assert.equal(d.code, 'CONTROL_VERSION_STALE');
    assert.match(d.reason, /control version 7/);
  });

  test('denies when the mandate does not exist', () => {
    const d = evaluate(input({ mandate: null }));
    assert.equal(d.allowed, false);
    assert.equal(d.code, 'MANDATE_NOT_FOUND');
  });

  test('revocation wins over every other violation', () => {
    const d = evaluate(
      input({
        mandate: mandate({ revoked: true }),
        intent: intent({ amount: 999n * 10n ** 6n, recipient: otherParty }),
      }),
    );
    assert.equal(d.code, 'MANDATE_REVOKED');
  });
});

describe('policy engine — caps', () => {
  test('denies over the per-transaction cap, naming the cap', () => {
    // The obligation legitimately owes 30; the mandate is what refuses it.
    const d = evaluate(
      input({
        intent: intent({ amount: 30n * 10n ** 6n }),
        obligation: obligation({ amount: 30n * 10n ** 6n }),
        mandate: mandate({ dailyCap: 100n * 10n ** 6n }),
      }),
    );
    assert.equal(d.allowed, false);
    assert.equal(d.code, 'PER_TX_CAP_EXCEEDED');
    assert.equal(d.reason, '30 tUSD8 exceeds the 20 tUSD8 per-transaction cap');
  });

  test('denies over the remaining daily cap after earlier spend', () => {
    const d = evaluate({
      ...input({
        mandate: mandate({ dailyCap: 50n * 10n ** 6n }),
        intent: intent({ amount: 15n * 10n ** 6n }),
      }),
      dailySpent: 40n * 10n ** 6n,
    });
    assert.equal(d.allowed, false);
    assert.equal(d.code, 'DAILY_CAP_EXCEEDED');
    assert.match(d.reason, /10 tUSD8 left in today's 50 tUSD8 daily cap/);
  });

  test('allows a payment that exactly fills the remaining daily cap', () => {
    const d = evaluate({
      ...input({
        mandate: mandate({ dailyCap: 50n * 10n ** 6n }),
        intent: intent({ amount: 10n * 10n ** 6n }),
      }),
      dailySpent: 40n * 10n ** 6n,
    });
    assert.equal(d.allowed, true);
  });

  test('tranches that fit the obligation are allowed', () => {
    const first = evaluate({
      ...input({ intent: intent({ amount: 20n * 10n ** 6n }), obligation: obligation({ amount: 30n * 10n ** 6n }) }),
    });
    assert.equal(first.allowed, true, 'a 20 tranche of a 30 obligation fits');
    const second = evaluate({
      ...input({
        intent: intent({ amount: 10n * 10n ** 6n }),
        obligation: obligation({ amount: 30n * 10n ** 6n }),
        dailySpent: 20n * 10n ** 6n,
        authorizedThisRun: new Map([['1001', 20n * 10n ** 6n]]),
      }),
    });
    assert.equal(second.allowed, true, 'the remaining 10 completes the obligation');
  });

  test('tranches that would overpay the obligation are denied with a reason', () => {
    const second = evaluate({
      ...input({
        intent: intent({ amount: 20n * 10n ** 6n }),
        obligation: obligation({ amount: 30n * 10n ** 6n }),
        dailySpent: 20n * 10n ** 6n,
        authorizedThisRun: new Map([['1001', 20n * 10n ** 6n]]),
      }),
    });
    assert.equal(second.allowed, false);
    assert.equal(second.code, 'OBLIGATION_OVERPAID_IN_RUN');
    assert.match(second.reason, /would overpay obligation 1001/);
  });
});

describe('policy engine — identity of the payment', () => {
  test('denies a recipient that is not the obligation beneficiary', () => {
    const d = evaluate(input({ intent: intent({ recipient: otherParty }) }));
    assert.equal(d.allowed, false);
    assert.equal(d.code, 'RECIPIENT_MISMATCH');
    assert.match(d.reason, /is not the beneficiary/);
  });

  test('denies an asset the obligation does not use', () => {
    const d = evaluate(input({ intent: intent({ asset: USDC.address }) }));
    assert.equal(d.allowed, false);
    assert.equal(d.code, 'ASSET_MISMATCH');
  });

  test('denies an asset outside the mandate allowlist', () => {
    const d = evaluate(
      input({
        intent: intent({ asset: USDC.address, amount: 1_000n * 10n ** 6n }),
        obligation: obligation({ asset: USDC.address, amount: 1_000n * 10n ** 6n }),
        mandate: mandate({ allowedAssets: [TUSD8.address], perTxCap: 2_000n * 10n ** 6n, dailyCap: 2_000n * 10n ** 6n }),
        treasury: treasury({ [USDC.address.toLowerCase()]: 5_000n * 10n ** 6n }),
      }),
    );
    assert.equal(d.allowed, false);
    assert.ok(d.violations.some((v) => v.code === 'ASSET_NOT_ALLOWED'));
    assert.equal(d.code, 'ASSET_NOT_ALLOWED');
  });

  test('denies a beneficiary outside the mandate recipient allowlist', () => {
    const d = evaluate(
      input({
        obligation: obligation({ beneficiary: otherParty }),
        intent: intent({ recipient: otherParty }),
        mandate: mandate({ allowedRecipients: [beneficiary] }),
      }),
    );
    assert.equal(d.allowed, false);
    assert.equal(d.code, 'RECIPIENT_NOT_ALLOWED');
  });

  test('denies an amount above the obligation itself', () => {
    const d = evaluate(
      input({
        intent: intent({ amount: 18n * 10n ** 6n }),
        obligation: obligation({ amount: 12n * 10n ** 6n }),
      }),
    );
    assert.equal(d.allowed, false);
    assert.equal(d.code, 'AMOUNT_EXCEEDS_OBLIGATION');
    assert.match(d.reason, /over the 12 tUSD8 this obligation allows/);
  });

  test('denies a zero amount', () => {
    const d = evaluate(input({ intent: intent({ amount: 0n }) }));
    assert.equal(d.allowed, false);
    assert.ok(d.violations.some((v) => v.code === 'AMOUNT_INVALID'));
  });
});

describe('policy engine — obligation state', () => {
  test('denies an obligation that is already settled', () => {
    const d = evaluate(
      input({ obligation: obligation({ status: 'settled', settlementId: 'settlement_9' }) }),
    );
    assert.equal(d.allowed, false);
    assert.equal(d.code, 'OBLIGATION_ALREADY_SETTLED');
    assert.match(d.reason, /settlement_9/);
  });

  test('denies an obligation that was never approved', () => {
    const d = evaluate(input({ obligation: obligation({ status: 'proposed' }) }));
    assert.equal(d.allowed, false);
    assert.equal(d.code, 'OBLIGATION_NOT_APPROVED');
  });

  test('denies an obligation that does not exist', () => {
    const d = evaluate(input({ obligation: null }));
    assert.equal(d.allowed, false);
    assert.equal(d.code, 'OBLIGATION_NOT_FOUND');
  });

  test('denies an obligation belonging to a different company', () => {
    const d = evaluate(
      input({ obligation: obligation({ company: '0x9999a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2' as Address }) }),
    );
    assert.equal(d.allowed, false);
    assert.equal(d.code, 'OBLIGATION_NOT_FOUND');
  });

  test('denies when the treasury cannot cover the payment', () => {
    const d = evaluate(
      input({
        intent: intent({ amount: 15n * 10n ** 6n }),
        treasury: treasury({ [TUSD8.address.toLowerCase()]: 5n * 10n ** 6n }),
      }),
    );
    assert.equal(d.allowed, false);
    assert.equal(d.code, 'INSUFFICIENT_TREASURY');
  });
});

describe('policy engine — reports every violation, not just the first', () => {
  test('an injected out-of-policy intent fails on recipient, amount, cap, daily and balance at once', () => {
    const d = evaluate(
      input({
        intent: intent({
          recipient: '0xdead00000000000000000000000000000000dead' as Address,
          amount: 100n * 10n ** 6n,
        }),
        obligation: obligation({ amount: 12n * 10n ** 6n }),
        mandate: mandate({ dailyCap: 40n * 10n ** 6n }),
        treasury: treasury({ [TUSD8.address.toLowerCase()]: 60n * 10n ** 6n }),
      }),
    );
    assert.equal(d.allowed, false);
    const codes = d.violations.map((v) => v.code);
    for (const expected of [
      'RECIPIENT_MISMATCH',
      'AMOUNT_EXCEEDS_OBLIGATION',
      'PER_TX_CAP_EXCEEDED',
      'DAILY_CAP_EXCEEDED',
      'INSUFFICIENT_TREASURY',
    ]) {
      assert.ok(codes.includes(expected as never), `expected ${expected} in ${codes.join(',')}`);
    }
    // The primary reason is the most actionable one: who was being paid.
    assert.equal(d.code, 'RECIPIENT_MISMATCH');
  });
});

describe('policy engine — contract-level states', () => {
  test('denies a suspended mandate', () => {
    const d = evaluate(input({ mandate: mandate({ suspended: true }) }));
    assert.equal(d.allowed, false);
    assert.equal(d.code, 'MANDATE_SUSPENDED');
    assert.match(d.reason, /suspended/);
  });

  test('denies when the company spending latch is halted', () => {
    const d = evaluate({
      ...input({ mandate: mandate({ revoked: true }) }),
      companyHalted: true,
    });
    assert.equal(d.allowed, false);
    assert.equal(d.code, 'COMPANY_HALTED');
    assert.match(d.reason, /permanently halted/);
  });

  test('denies over the remaining monthly cap even when daily is fine', () => {
    const d = evaluate({
      ...input({
        mandate: mandate({ monthlyCap: 100n * 10n ** 6n }),
        intent: intent({ amount: 15n * 10n ** 6n }),
      }),
      dailySpent: 0n,
      monthlySpent: 95n * 10n ** 6n,
    });
    assert.equal(d.allowed, false);
    assert.equal(d.code, 'MONTHLY_CAP_EXCEEDED');
    assert.match(d.reason, /this month's 100 tUSD8 cap/);
  });

  test('the authorised object carries the epoch and mandate version for signing', () => {
    const d = evaluate({
      ...input({ mandate: mandate({ version: 4n }) }),
      controlVersion: 7n,
    });
    assert.equal(d.allowed, true);
    assert.equal(d.authorized?.controlVersion, 7n);
    assert.equal(d.authorized?.mandateVersion, 4n);
  });
});
