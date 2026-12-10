import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isAddress } from 'viem';
import { V3_DEPLOYMENT_PATH, loadDeployment, parseDeployment } from '../src/deployment.ts';

/**
 * The SDK's addresses are the deployment file's addresses. This test reads the file directly
 * and compares, then scans the package's TypeScript for a literal address — the second copy
 * the brief forbids is exactly the thing that would appear here first.
 */
const file = JSON.parse(readFileSync(V3_DEPLOYMENT_PATH, 'utf8')) as Record<string, string | number | Record<string, string>>;

describe('the v3 deployment file', () => {
  test('the SDK loads the live deployment, not a fixture', () => {
    const deployment = loadDeployment();
    assert.equal(deployment.chainId, 44005);
    assert.equal(deployment.network, file['network']);
    assert.equal(deployment.asset.symbol, 'tUSD8');
    assert.equal(deployment.asset.decimals, 6);
    assert.deepEqual(
      deployment.companies.map((c) => c.companyId),
      [1n, 2n],
    );
  });

  test('every contract address is the file’s address, checksummed', () => {
    const deployment = loadDeployment();
    const raw = file['contracts'] as Record<string, string>;
    for (const [key, address] of Object.entries(deployment.contracts)) {
      assert.equal(address.toLowerCase(), raw[key]!.toLowerCase(), key);
      assert.ok(isAddress(address), `${key} is not an address`);
    }
    assert.equal(Object.keys(deployment.contracts).length, 11);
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
