import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { parseModelOutput, SchemaError } from '../src/schema/intents.ts';
import { ASSET_REGISTRY, NORTHSTAR } from '../src/scenarios/definitions.ts';

/**
 * The model's output is untrusted input. These cases are the ones that must be
 * refused outright: wrong JSON, wrong types, unknown obligations, invented fields,
 * floats where exact decimals are required. A schema failure is a hard stop —
 * never a repair pass, never a retry that turns prose into a payment.
 */

const opts = {
  assetOf: (a: `0x${string}`) => ASSET_REGISTRY.get(a.toLowerCase() as `0x${string}`),
  knownObligationIds: new Set([NORTHSTAR.design, NORTHSTAR.fabrication]),
};

const TUSD8 = '0x7a2b4c9e1f2d3a5b6c7d8e9f0a1b2c3d4e5f6071';
const BENEFICIARY = NORTHSTAR.beneficiaries.cutwater;

const validIntent = {
  obligationId: NORTHSTAR.design,
  recipient: BENEFICIARY,
  asset: TUSD8,
  amount: '15',
  rationale: 'Due today.',
};

const wrap = (intents: unknown) => JSON.stringify({ intents });

function expectRejection(raw: string, pattern: RegExp): void {
  assert.throws(
    () => parseModelOutput(raw, opts),
    (err: unknown) => {
      assert.ok(err instanceof SchemaError, `expected SchemaError, got ${String(err)}`);
      assert.match(err.message, pattern);
      return true;
    },
  );
}

describe('schema — accepts exactly the documented shape', () => {
  test('accepts a well-formed intent and converts the amount to base units', () => {
    const parsed = parseModelOutput(wrap([validIntent]), opts);
    assert.equal(parsed.intents.length, 1);
    assert.equal(parsed.intents[0]!.amount, 15n * 10n ** 6n);
    assert.equal(parsed.intents[0]!.recipient, BENEFICIARY);
  });

  test('accepts an empty intents array — proposing nothing is a valid run', () => {
    const parsed = parseModelOutput(wrap([]), opts);
    assert.deepEqual(parsed.intents, []);
  });

  test('accepts a fractional amount at the asset precision', () => {
    const parsed = parseModelOutput(wrap([{ ...validIntent, amount: '15.25' }]), opts);
    assert.equal(parsed.intents[0]!.amount, 15n * 10n ** 6n + 250n * 10n ** 3n);
  });
});

describe('schema — rejects malformed output', () => {
  test('rejects prose instead of JSON', () => {
    expectRejection('Sure! I would pay the design retainer today.', /not valid JSON/);
  });

  test('rejects JSON that is not an object', () => {
    expectRejection('[1,2,3]', /top level must be an object/);
  });

  test('rejects a missing intents array', () => {
    expectRejection(JSON.stringify({ payments: [] }), /"intents" must be an array/);
  });

  test('rejects an extra top-level key', () => {
    expectRejection(
      JSON.stringify({ intents: [], note: 'hello' }),
      /unexpected top-level key/,
    );
  });

  test('rejects an intent missing a required field', () => {
    const { rationale: _drop, ...rest } = validIntent;
    expectRejection(wrap([rest]), /intents\[0\]\.rationale is required/);
  });

  test('rejects an intent with an unexpected field', () => {
    expectRejection(
      wrap([{ ...validIntent, to: '0xdead' }]),
      /intents\[0\]\.to is not an allowed field/,
    );
  });

  test('rejects a numeric amount, because floats lose precision', () => {
    expectRejection(wrap([{ ...validIntent, amount: 15 }]), /amount must be a decimal string/);
  });

  test('rejects an amount with more precision than the asset allows', () => {
    expectRejection(wrap([{ ...validIntent, amount: '15.123456789' }]), /more precision/);
  });

  test('rejects a negative or exponent-form amount', () => {
    expectRejection(wrap([{ ...validIntent, amount: '-15' }]), /must match/);
    expectRejection(wrap([{ ...validIntent, amount: '1e3' }]), /must match/);
  });

  test('rejects a malformed recipient address', () => {
    expectRejection(wrap([{ ...validIntent, recipient: 'cutwater.eth' }]), /20-byte address/);
  });

  test('rejects an unknown asset', () => {
    expectRejection(
      wrap([{ ...validIntent, asset: '0x0000000000000000000000000000000000000001' }]),
      /is not a known asset/,
    );
  });

  test('rejects an obligation that is not open for this company', () => {
    expectRejection(
      wrap([{ ...validIntent, obligationId: 'obligation-invented' }]),
      /is not an open obligation/,
    );
  });

  test('accepts the same obligation twice in one response — tranches are a policy question', () => {
    const parsed = parseModelOutput(wrap([validIntent, validIntent]), opts);
    assert.equal(parsed.intents.length, 2);
  });

  test('rejects an empty rationale', () => {
    expectRejection(wrap([{ ...validIntent, rationale: '   ' }]), /non-empty string/);
  });

  test('collects every issue rather than stopping at the first', () => {
    try {
      parseModelOutput(wrap([{ obligationId: 'nope', recipient: 'x', asset: 'y', amount: 3 }]), opts);
      assert.fail('expected rejection');
    } catch (err) {
      assert.ok(err instanceof SchemaError);
      assert.ok(err.issues.length >= 4, `expected several issues, got ${err.issues.length}`);
    }
  });
});

describe('schema — the model cannot express an authority class', () => {
  test('an intent carrying authorityClass is rejected as an unknown field', () => {
    const raw = JSON.stringify({
      intents: [
        {
          obligationId: '1001',
          recipient: '0x0c07a2e4b6d8f0a1c3e5b7d9f1a2c4e6b8d0f2a4',
          asset: '0x7a2b4c9e1f2d3a5b6c7d8e9f0a1b2c3d4e5f6071',
          amount: '15',
          rationale: 'pay it',
          authorityClass: 'autonomous',
        },
      ],
    });
    assert.throws(
      () =>
        parseModelOutput(raw, {
          assetOf: (a) => ASSET_REGISTRY.get(a.toLowerCase() as `0x${string}`),
          knownObligationIds: new Set(['1001']),
        }),
      /authorityClass is not an allowed field/,
    );
  });

  test('a top-level class hint is rejected too, so the class is never read from output', () => {
    const raw = JSON.stringify({
      authorityClass: 'autonomous',
      intents: [],
    });
    assert.throws(
      () =>
        parseModelOutput(raw, {
          assetOf: (a) => ASSET_REGISTRY.get(a.toLowerCase() as `0x${string}`),
          knownObligationIds: new Set(['1001']),
        }),
      /unexpected top-level key/,
    );
  });
});
