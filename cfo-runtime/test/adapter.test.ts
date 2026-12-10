import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  EXECUTION_MODULE_ABI,
  MANDATE_REGISTRY_ABI,
  OBLIGATION_STATUS,
  MANDATE_STATUS,
  PAYMENT_APPROVAL_COMPONENTS,
  decodeMandateStatus,
  decodeObligationStatus,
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
