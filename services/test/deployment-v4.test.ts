import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadDeployment, addressIndex } from '../src/config.ts';

/**
 * The v4 record is the live deployment the indexer now defaults to. It is read by three
 * consumers, so it has to parse into a deployment with an address for every module the
 * indexer decodes and the deploy block it must start at — 5365480, the height the record
 * carries, not a height derived from a single receipt.
 */
const path = new URL('../../deployments/aevum-testnet-v4.json', import.meta.url).pathname;
const raw = JSON.parse(readFileSync(path, 'utf8')) as {
  deployBlock: number;
  contracts: Record<string, string>;
};
const deployment = loadDeployment(path);

test('the v4 manifest parses into a deployment the indexer can use', () => {
  assert.equal(deployment.chainId, 44005);
  assert.equal(deployment.rpc, 'https://rpc-test.qday.info');
  assert.equal(deployment.deployBlock, 5365480);
  assert.equal(raw.deployBlock, 5365480);
  assert.equal(deployment.assets.length, 1, 'the settlement asset must be carried');
  assert.equal(deployment.assets[0]!.symbol, 'tUSD8');
  assert.equal(deployment.assets[0]!.decimals, 6);
});

test('every v4 module the indexer decodes events for resolves, governance under its live name', () => {
  const expected = [
    'CompanyFactory',
    'CompanyRegistry',
    'CompanyNFT',
    'CompanyGovernance',
    'AgentIdentity',
    'AppointmentRegistry',
    'MandateRegistry',
    'ObligationManager',
    'ParticipantRegistry',
    'ParticipationRegistry',
    'EvidenceRegistry',
  ] as const;
  for (const key of expected) {
    const address = deployment.contracts[key];
    assert.match(String(address), /^0x[0-9a-fA-F]{40}$/, `${key} is missing from contracts`);
  }
  assert.equal(
    deployment.contracts.CompanyGovernance,
    raw.contracts['FounderGovernance'],
    'the record spells the governance module FounderGovernance; it must land on the key the decoder knows',
  );
  assert.equal(
    deployment.contracts.AcquisitionManager,
    raw.contracts['AcquisitionManager'],
    'the manager is watched on v4 so its events are read rather than invisible',
  );
  const index = addressIndex(deployment.contracts);
  assert.equal(index.size, expected.length + 1, 'the eleven modules plus the manager, no shared addresses');
});
