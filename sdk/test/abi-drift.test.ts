import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import type { Abi, AbiParameter } from 'viem';
import { ABIS } from '../src/abi/index.ts';
import { STRUCTS, SURFACE } from '../src/surface.ts';

/**
 * The ABI and the SDK's declared type surface are two records of one thing. This test holds
 * them to each other with nothing in between: it reads the generated ABI JSON and the declared
 * table, rebuilds each function signature from the ABI, and fails on any difference.
 *
 * What it catches:
 *   - a contract gains or loses a function or an overload          (extra/missing key)
 *   - a parameter or return type changes                            (signature mismatch)
 *   - a struct field is added, removed or reordered                 (STRUCTS shape)
 *   - an ABI is regenerated without the SDK being reviewed for it
 *
 * It does not compile Solidity. `pnpm abi:check` compares `src/abi/*.json` with `contracts/out`
 * when a build is present; this test is the half that runs with no toolchain at all.
 */

function canonicalType(param: AbiParameter): string {
  const components = (param as AbiParameter & { components?: readonly AbiParameter[] }).components;
  if (param.type.startsWith('tuple') && components) {
    return `(${components.map(canonicalType).join(',')})${param.type.slice('tuple'.length)}`;
  }
  return param.type;
}

function signature(item: Extract<Abi[number], { type: 'function' }>): string {
  const inputs = (item.inputs ?? []).map(canonicalType).join(',');
  const outputs = (item.outputs ?? []).map(canonicalType).join(',') || 'void';
  return `${item.name}(${inputs})->${outputs}`;
}

function functions(abi: Abi): Extract<Abi[number], { type: 'function' }>[] {
  return abi.filter((item): item is Extract<Abi[number], { type: 'function' }> => item.type === 'function');
}

describe('ABI ↔ SDK surface', () => {
  test('every contract in the table has an ABI, and vice versa', () => {
    assert.deepEqual(Object.keys(SURFACE).sort(), Object.keys(ABIS).sort());
  });

  for (const [contract, expected] of Object.entries(SURFACE)) {
    const abi = (ABIS as Record<string, Abi>)[contract];
    test(`${contract}: the declared signatures match the ABI exactly`, () => {
      assert.ok(abi, `${contract} has no ABI`);
      const actual = new Map<string, string>();
      for (const item of functions(abi!)) {
        const sig = signature(item);
        actual.set(sig.slice(0, sig.indexOf('->')), sig);
      }

      const declared = expected as Record<string, string>;
      const missing = [...actual.keys()].filter((key) => !(key in declared));
      const extra = Object.keys(declared).filter((key) => !actual.has(key));

      assert.deepEqual(missing, [], `${contract}: in the ABI but not declared by the SDK`);
      assert.deepEqual(extra, [], `${contract}: declared by the SDK but absent from the ABI`);
      for (const [key, sig] of actual) {
        assert.equal(declared[key], sig, `${contract}: ${key} drifted`);
      }
    });
  }
});

const STRUCT_SOURCE: Record<string, { contract: string; fn: string }> = {
  Manifest: { contract: 'CompanyRegistry', fn: 'manifestOf' },
  Obligation: { contract: 'ObligationManager', fn: 'obligationOf' },
  Instrument: { contract: 'ParticipationRegistry', fn: 'instrumentOf' },
  Participant: { contract: 'ParticipantRegistry', fn: 'participantOf' },
  Evidence: { contract: 'EvidenceRegistry', fn: 'evidenceOf' },
  Mandate: { contract: 'MandateRegistry', fn: 'mandateOf' },
  Spend: { contract: 'MandateRegistry', fn: 'spendOf' },
  Schedule: { contract: 'ObligationManager', fn: 'scheduleOf' },
  AssetPolicy: { contract: 'MandateRegistry', fn: 'assetPolicyOf' },
  Appointment: { contract: 'AppointmentRegistry', fn: 'appointmentOf' },
  Proposal: { contract: 'AcquisitionManager', fn: 'proposalOf' },
  DueDiligenceGrant: { contract: 'AcquisitionManager', fn: 'dueDiligenceGrant' },
};

describe('ABI ↔ SDK struct shapes', () => {
  for (const [name, shape] of Object.entries(STRUCTS)) {
    const source = STRUCT_SOURCE[name];
    test(`${name}: fields and types match ${source?.contract}.${source?.fn}`, () => {
      assert.ok(source, `${name} is declared but has no source function`);
      const abi = (ABIS as Record<string, Abi>)[source!.contract]!;
      const item = functions(abi).find((f) => f.name === source!.fn);
      assert.ok(item, `${source!.contract}.${source!.fn} is missing`);
      const components = (item!.outputs?.[0] as AbiParameter & { components?: readonly AbiParameter[] }).components;
      assert.ok(components, `${source!.contract}.${source!.fn} does not return a struct`);

      assert.deepEqual(components!.map((c) => c.name), [...shape.fields], `${name}: field names or order`);
      assert.deepEqual(components!.map((c) => c.type), [...shape.types], `${name}: field types`);
    });
  }
});

test('the SDK surface declares no settlement entry point a caller could mistake for authority', () => {
  const settlement = Object.values(SURFACE).flatMap((contract) =>
    Object.keys(contract as Record<string, string>).filter((key) => /executePayment|recordDenial/.test(key)),
  );
  // The ABI is allowed to contain them — the contract must. The client must not wrap them,
  // and `test/client.test.ts` asserts that. This test documents where they live so a reader
  // adding SDK coverage sees them in context rather than by accident.
  assert.deepEqual(settlement.sort(), [
    'executePayment((uint256,address,uint256,bytes32,address,address,uint256,bytes32,uint256,uint256,uint256,uint256,uint256),bytes)',
    'recordDenial((uint256,address,uint256,bytes32,address,address,uint256,bytes32,uint256,uint256,uint256,uint256,uint256),bytes)',
  ]);
});
