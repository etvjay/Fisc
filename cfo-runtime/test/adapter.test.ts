import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  EXECUTION_MODULE_ABI,
  EXECUTION_MODULE_ABI_V2,
  MANDATE_REGISTRY_ABI,
  MANDATE_REGISTRY_ABI_V2,
  OBLIGATION_STATUS,
  MANDATE_STATUS,
  PAYMENT_APPROVAL_COMPONENTS,
  PAYMENT_APPROVAL_COMPONENTS_V2,
  decodeMandateStatus,
  decodeObligationStatus,
  decodeInstrument,
  mapMandate,
} from '../src/chain/adapter.ts';
import { toUint256 } from '../src/executor/executor.ts';
import { ASSET_REGISTRY } from '../src/scenarios/definitions.ts';

/**
 * The adapter is the only file bound to real contracts, so the things worth
 * pinning in a test are the ones that fail silently: field order in the signed
 * tuple, and the enum numbers. Both were read from the compiled ABI; these
 * assertions make a contract change break a test rather than a signature.
 */

describe('ABI — the signed tuple matches the contract field for field', () => {
  test('PaymentApproval field order is exactly the contract order', () => {
    assert.deepEqual(
      PAYMENT_APPROVAL_COMPONENTS.map((c) => `${c.name}:${c.type}`),
      [
        'companyId:uint256',
        'controlVersion:uint256',
        'treasury:address',
        'requestId:bytes32',
        'obligationId:uint256',
        'recipient:address',
        'asset:address',
        'amount:uint256',
        'mandateId:uint256',
        'mandateVersion:uint256',
        'nonce:uint256',
        'deadline:uint256',
      ],
    );
  });

  test('controlVersion is in the signed payload, and agentId is not', () => {
    const names: readonly string[] = PAYMENT_APPROVAL_COMPONENTS.map((c) => c.name);
    assert.ok(names.includes('controlVersion'), 'a placeholder epoch would be rejected onchain');
    assert.ok(!names.includes('agentId'), 'the agent is resolved from msg.sender');
  });

  test('the payment path is executePayment(approval, signature)', () => {
    const fn = EXECUTION_MODULE_ABI.find(
      (e) => e.type === 'function' && e.name === 'executePayment',
    ) as { inputs: readonly { type: string }[] } | undefined;
    assert.ok(fn, 'executePayment exists');
    assert.deepEqual(
      fn.inputs.map((i) => i.type),
      ['tuple', 'bytes'],
    );
  });

  test('the digest and the getters are views on the contracts we actually call', () => {
    const digest = EXECUTION_MODULE_ABI.find(
      (e) => e.type === 'function' && e.name === 'approvalDigest',
    ) as { stateMutability: string } | undefined;
    assert.equal(digest?.stateMutability, 'view', 'we sign the contract digest, not a local one');

    const mandateGetter = MANDATE_REGISTRY_ABI.find(
      (e) => e.type === 'function' && e.name === 'mandateOf',
    );
    assert.ok(mandateGetter, 'the getter is mandateOf, not getMandate');
  });

  test('mandateOf decodes in the documented order', () => {
    const fn = MANDATE_REGISTRY_ABI.find(
      (e) => e.type === 'function' && e.name === 'mandateOf',
    ) as { outputs: readonly { components?: readonly { name: string }[] }[] };
    assert.deepEqual(
      fn.outputs[0]!.components!.map((c) => c.name),
      [
        'mandateId',
        'companyId',
        'version',
        'asset',
        'perTxCap',
        'dailyCap',
        'monthlyCap',
        'validFrom',
        'validUntil',
        'status',
        'issuedAtControlVersion',
        'createdAt',
      ],
    );
  });
});

describe('ABI — enum decoding', () => {
  test('obligation status: 1 proposed, 2 approved, 3 settled, 4 cancelled', () => {
    assert.equal(decodeObligationStatus(1), 'proposed');
    assert.equal(decodeObligationStatus(2), 'approved');
    assert.equal(decodeObligationStatus(3), 'settled');
    assert.equal(decodeObligationStatus(4), 'cancelled');
  });

  test('obligation status 0 is the sentinel and must not be treated as payable', () => {
    assert.throws(() => decodeObligationStatus(0), /unknown obligation status/);
    assert.deepEqual([...OBLIGATION_STATUS], [
      'none',
      'proposed',
      'approved',
      'settled',
      'cancelled',
    ]);
  });

  test('mandate status decodes suspended and revoked distinctly', () => {
    assert.equal(decodeMandateStatus(1), 'active');
    assert.equal(decodeMandateStatus(2), 'suspended');
    assert.equal(decodeMandateStatus(3), 'revoked');
    assert.equal(decodeMandateStatus(4), 'superseded');
    assert.deepEqual([...MANDATE_STATUS], ['none', 'active', 'suspended', 'revoked', 'superseded']);
  });
});

describe('ids and decimals', () => {
  test('uint256 ids convert, and a fixture slug is refused rather than guessed', () => {
    assert.equal(toUint256('1001'), 1001n);
    assert.throws(() => toUint256('obligation-design-retainer'), /uint256/);
  });

  test('tUSD8 is 6 decimals, so 15 tUSD8 is 15_000_000 base units', () => {
    const tusd8 = ASSET_REGISTRY.get('0x7a2b4c9e1f2d3a5b6c7d8e9f0a1b2c3d4e5f6071');
    assert.equal(tusd8?.decimals, 6);
  });
});

describe('ABI — v2 changes the typehash, so the shape is explicit', () => {
  test('the v2 tuple inserts category and moves controlVersion, per INTERFACES §3', () => {
    assert.deepEqual(
      PAYMENT_APPROVAL_COMPONENTS_V2.map((c) => `${c.name}:${c.type}`),
      [
        'companyId:uint256',
        'treasury:address',
        'obligationId:uint256',
        'requestId:bytes32',
        'recipient:address',
        'asset:address',
        'amount:uint256',
        'category:bytes32',
        'mandateId:uint256',
        'mandateVersion:uint256',
        'controlVersion:uint256',
        'nonce:uint256',
        'deadline:uint256',
      ],
    );
    // The two tuples must not be interchangeable: a v2 approval sent to a v1
    // module hashes a different type string and the signature will not recover.
    assert.notDeepEqual(
      PAYMENT_APPROVAL_COMPONENTS_V2.map((c) => c.name),
      PAYMENT_APPROVAL_COMPONENTS.map((c) => c.name),
    );
  });

  test('PaymentSettled v2 carries authorityClass and category', () => {
    const event = EXECUTION_MODULE_ABI_V2.find(
      (e) => e.type === 'event' && e.name === 'PaymentSettled',
    ) as { inputs: readonly { name: string; type: string }[] } | undefined;
    assert.ok(event);
    const names = event.inputs.map((i) => i.name);
    assert.ok(names.includes('authorityClass'));
    assert.ok(names.includes('category'));
    // Order matters for topic/data decoding: authorityClass then category, and
    // approvalDigest last, after nonce (ExecutionModule.sol at HEAD).
    assert.deepEqual(names.slice(-5), [
      'authorityClass',
      'category',
      'controlVersion',
      'nonce',
      'approvalDigest',
    ]);
    const byName = new Map(event.inputs.map((i) => [i.name, i.type]));
    assert.equal(byName.get('authorityClass'), 'uint8');
    assert.equal(byName.get('category'), 'bytes32');
  });

  test('v2 exposes paidCount, the prior-settlement test the autonomous path needs', () => {
    const fn = EXECUTION_MODULE_ABI_V2.find(
      (e) => e.type === 'function' && e.name === 'paidCount',
    ) as { stateMutability: string; outputs: readonly { type: string }[] } | undefined;
    assert.ok(fn, 'paidCount is on the module, not the registry');
    assert.equal(fn.stateMutability, 'view');
    assert.equal(fn.outputs[0]!.type, 'uint256');
  });
});

describe('ABI — the v2 mandate carries the two authority limits', () => {
  test('the mandate tuple places the limits exactly where the struct does', () => {
    const fn = MANDATE_REGISTRY_ABI_V2.find(
      (e) => e.type === 'function' && e.name === 'mandateOf',
    ) as { outputs: readonly { components?: readonly { name: string }[] }[] };
    // Copied from `contracts/src/MandateRegistry.sol`: the limits sit between
    // `monthlyCap` and `validFrom`. A positional decode with a wrong order
    // misreads every field after it without failing, which is why this is pinned.
    assert.deepEqual(
      fn.outputs[0]!.components!.map((c) => c.name),
      [
        'mandateId',
        'companyId',
        'version',
        'asset',
        'perTxCap',
        'dailyCap',
        'monthlyCap',
        'autonomousLimit',
        'conditionalLimit',
        'validFrom',
        'validUntil',
        'status',
        'issuedAtControlVersion',
        'createdAt',
      ],
    );
  });

  test('a v1 mandate maps to autonomousLimit 0 and conditionalLimit perTxCap', () => {
    const v1 = mapMandate(
      {
        mandateId: 1n,
        version: 2n,
        asset: '0x1111111111111111111111111111111111111111',
        perTxCap: 1_000_000n,
        dailyCap: 5_000_000n,
        monthlyCap: 5_000_000n,
        validFrom: 0,
        validUntil: 9999999999n,
        status: 1,
        issuedAtControlVersion: 4n,
      },
      { company: '0x2222222222222222222222222222222222222222', agent: '0x3333333333333333333333333333333333333333', v2: false },
    );
    assert.equal(v1.autonomousLimit, 0n, 'v1 never lets the agent sign alone');
    assert.equal(v1.conditionalLimit, 1_000_000n, 'the controller signs anything within the cap');
  });

  test('a v2 mandate reads both limits from the contract', () => {
    const v2 = mapMandate(
      {
        mandateId: 2n,
        version: 1n,
        asset: '0x1111111111111111111111111111111111111111',
        perTxCap: 100_000_000n,
        dailyCap: 200_000_000n,
        monthlyCap: 1_000_000_000n,
        validFrom: 0,
        validUntil: 9999999999n,
        status: 1,
        issuedAtControlVersion: 5n,
        autonomousLimit: 20_000_000n,
        conditionalLimit: 50_000_000n,
      },
      { company: '0x2222222222222222222222222222222222222222', agent: '0x3333333333333333333333333333333333333333', v2: true },
    );
    assert.equal(v2.autonomousLimit, 20_000_000n);
    assert.equal(v2.conditionalLimit, 50_000_000n);
  });
});

describe('ABI — participation instruments decode to the runtime vocabulary', () => {
  test('kind and status map off the contract enums', () => {
    const instrument = decodeInstrument({
      instrumentId: 9001n,
      companyId: 3n,
      participant: '0x1111111111111111111111111111111111111111',
      kind: 1,
      termsHash: `0x${'ab'.repeat(32)}`,
      effectiveFrom: 10n,
      effectiveUntil: 20n,
      status: 3,
      accruedAmount: 20_000_000n,
      version: 1n,
    });
    assert.equal(instrument.kind, 'compensation');
    assert.equal(instrument.status, 'active');
    assert.equal(instrument.accruedAmount, 20_000_000n);
  });

  test('the None sentinels are refused rather than half-decoded', () => {
    assert.throws(
      () =>
        decodeInstrument({
          instrumentId: 1n,
          companyId: 1n,
          participant: '0x1111111111111111111111111111111111111111',
          kind: 0,
          termsHash: `0x${'ab'.repeat(32)}`,
          effectiveFrom: 0n,
          effectiveUntil: 0n,
          status: 0,
          accruedAmount: 0n,
          version: 0n,
        }),
      /unknown instrument kind/,
    );
  });
});
