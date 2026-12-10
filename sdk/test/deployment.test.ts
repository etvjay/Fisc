import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isAddress } from 'viem';
import {
  CONTRACT_ALIASES,
  V3_DEPLOYMENT_PATH,
  V4_DEPLOYMENT_PATH,
  loadDeployment,
  parseDeployment,
} from '../src/deployment.ts';

/**
 * The SDK's addresses are the deployment file's addresses. This test reads the file directly
 * and compares, then scans the package's TypeScript for a literal address — the second copy
 * the brief forbids is exactly the thing that would appear here first.
 */
const file = JSON.parse(readFileSync(V4_DEPLOYMENT_PATH, 'utf8')) as Record<string, string | number | Record<string, string>>;

describe('the live v4 deployment file', () => {
  test('the SDK loads the live deployment, not a fixture', () => {
    const deployment = loadDeployment();
    assert.equal(deployment.chainId, 44005);
    assert.equal(deployment.network, file['network']);
    assert.equal(deployment.asset.symbol, 'tUSD8');
    assert.equal(deployment.asset.decimals, 6);
    // The list is asserted against the record instead of frozen. Companies 1 and 2 were created by
    // the deployment script; 3–5 were created later through the console's onboarding form
    // (`web/wallet`) on 2026-12-10, with their create transactions in the file. The count is a fact
    // about chain activity, not about this package, so freezing it here would only make the record
    // and the test disagree.
    const recorded = Object.keys(file['companies'] as Record<string, unknown>)
      .map((id) => BigInt(id))
      .sort((a, b) => (a < b ? -1 : 1));
    assert.deepEqual(deployment.companies.map((c) => c.companyId), recorded);
    assert.deepEqual(recorded.slice(0, 2), [1n, 2n]);
  });

  test('every contract address is the file’s address, checksummed', () => {
    const deployment = loadDeployment();
    const raw = file['contracts'] as Record<string, string>;
    for (const [key, address] of Object.entries(deployment.contracts)) {
      const names = CONTRACT_ALIASES[key as keyof typeof CONTRACT_ALIASES];
      const written = names.find((name) => raw[name] !== undefined);
      assert.ok(written, `${key} is resolved by the SDK but absent from the file`);
      assert.equal(address.toLowerCase(), raw[written!]!.toLowerCase(), key);
      assert.ok(isAddress(address), `${key} is not an address`);
    }
    assert.equal(Object.keys(deployment.contracts).length, Object.keys(raw).length,
      'every contract key in the record resolves, and none is invented');
  });

  test('a missing or malformed address is refused, never defaulted', () => {
    const raw = {
      network: 'test',
      chainId: 1,
      contracts: { factory: '0xnot-an-address' },
      settlementAsset: { symbol: 'X', address: '0x0000000000000000000000000000000000000001', decimals: 6 },
    };
    assert.throws(() => parseDeployment(raw), /contracts.factory is not an address/);
    const missing = { ...raw, contracts: {} };
    assert.throws(() => parseDeployment(missing), /contracts.factory is missing/);
  });

  test('either spelling of a contract key resolves, and neither is guessed at', () => {
    const address = '0x483Cc84E16c6F242eA248eABe367AEA249E80f7B';
    const base = {
      network: 'test',
      chainId: 44005,
      settlementAsset: { symbol: 'tUSD8', address: '0x456569838f1d43009A91ebA4263147Afd7233483', decimals: 6 },
    };
    const short: Record<string, string> = {};
    const named: Record<string, string> = {};
    for (const names of Object.values(CONTRACT_ALIASES)) {
      short[names[1]!] = address;
      named[names[0]!] = address;
    }
    assert.equal(parseDeployment({ ...base, contracts: short }).contracts.factory, address);
    assert.equal(parseDeployment({ ...base, contracts: named }).contracts.factory, address);
  });

  test('AcquisitionManager resolves on v4 and stays absent on v3', () => {
    const v4 = loadDeployment();
    assert.equal(
      v4.contracts.acquisition,
      (file['contracts'] as Record<string, string>)['AcquisitionManager'],
    );
    const v3 = loadDeployment({ path: V3_DEPLOYMENT_PATH });
    assert.equal(v3.contracts.acquisition, undefined, 'v3 has no manager and none is invented');
    assert.equal(v3.asset.symbol, 'tUSD8');
  });

  test('the previous record still loads by path', () => {
    const v3 = JSON.parse(readFileSync(V3_DEPLOYMENT_PATH, 'utf8')) as { contracts: Record<string, string> };
    const deployment = loadDeployment({ path: V3_DEPLOYMENT_PATH });
    assert.equal(deployment.contracts.governance, v3.contracts['CompanyGovernance']);
    assert.equal(deployment.contracts.registry, v3.contracts['CompanyRegistry']);
  });

  test('no 40-hex address literal lives in the SDK source', () => {
    const root = fileURLToPath(new URL('../src', import.meta.url));
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir)) {
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) {
          if (path.endsWith('abi')) continue;
          walk(path);
          continue;
        }
        if (!path.endsWith('.ts')) continue;
        const text = readFileSync(path, 'utf8');
        for (const match of text.matchAll(/0x[0-9a-fA-F]{40}/g)) offenders.push(`${path}: ${match[0]}`);
      }
    };
    walk(root);
    assert.deepEqual(offenders, []);
  });
});
