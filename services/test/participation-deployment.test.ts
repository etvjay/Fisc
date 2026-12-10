import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  V3_DEPLOYMENT_PATH,
  V4_DEPLOYMENT_PATH,
  loadParticipationDeployment,
} from '../src/participation/chain.ts';

/**
 * The participation reads resolve their addresses from the same records every other reader
 * uses. They used to read `contracts.participation` / `contracts.participants` — short keys
 * no record has ever carried — so they answered `undefined` while looking resolved. These
 * assertions run the resolver against the real v3 and v4 files, so a reshape fails here.
 */

test('the participation resolver reads the v4 record through the shared parser', () => {
  const raw = JSON.parse(readFileSync(V4_DEPLOYMENT_PATH, 'utf8')) as {
    tusd8: string;
    tusd8Decimals: number;
    contracts: Record<string, string>;
  };
  const deployment = loadParticipationDeployment();
  assert.equal(deployment.chainId, 44005);
  assert.equal(deployment.participation, raw.contracts['ParticipationRegistry']);
  assert.equal(deployment.participants, raw.contracts['ParticipantRegistry']);
  assert.equal(deployment.asset.address, raw.tusd8);
  assert.equal(deployment.asset.decimals, raw.tusd8Decimals);
  assert.equal(deployment.asset.symbol, 'tUSD8');
});

test('the previous record still resolves, with its own settlementAsset shape', () => {
  const raw = JSON.parse(readFileSync(V3_DEPLOYMENT_PATH, 'utf8')) as {
    settlementAsset: { address: string };
    contracts: Record<string, string>;
  };
  const deployment = loadParticipationDeployment(V3_DEPLOYMENT_PATH);
  assert.equal(deployment.participation, raw.contracts['ParticipationRegistry']);
  assert.equal(deployment.participants, raw.contracts['ParticipantRegistry']);
  assert.equal(deployment.asset.address, raw.settlementAsset.address);
});

test('a record without the registries is refused, not resolved to undefined', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fisc-participation-'));
  try {
    const path = join(dir, 'incomplete.json');
    writeFileSync(path, JSON.stringify({
      chainId: 44005,
      network: 'test',
      rpc: 'https://rpc-test.qday.info',
      deployBlock: 1,
      tusd8: '0x456569838f1d43009A91ebA4263147Afd7233483',
      tusd8Decimals: 6,
      contracts: {},
    }));
    assert.throws(
      () => loadParticipationDeployment(path),
      /no ParticipationRegistry\/ParticipantRegistry address/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
