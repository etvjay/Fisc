import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadDeployment, addressIndex } from '../src/config.ts';

/**
 * The v3 manifest is a deployment file three consumers read (the indexer, the Company API and the
 * console's own copy of the facts). It has to stay in the shape `loadDeployment` parses — capitalised
 * contract keys, a deployBlock and the settlement asset — because a reshape that only looks right in
 * a JSON viewer silently produces a deployment with no addresses, and an indexer that reads nothing.
 *
 * Every assertion here is against the file, not against a copy of it.
 */
const manifest = new URL('../../deployments/aevum-testnet-v3.json', import.meta.url).pathname;
const deployment = loadDeployment(manifest);

test('the v3 manifest parses into a deployment the indexer can use', () => {
  assert.equal(deployment.chainId, 44005);
  assert.equal(deployment.rpc, 'https://rpc-test.qday.info');
  assert.ok(Number.isInteger(deployment.deployBlock) && deployment.deployBlock > 0,
    `deployBlock must be a block number, got ${String(deployment.deployBlock)}`);
  assert.equal(deployment.assets.length, 1, 'the settlement asset must be carried');
  assert.equal(deployment.assets[0]!.symbol, 'tUSD8');
  assert.equal(deployment.assets[0]!.decimals, 6);
});

test('every v3 module the indexer decodes events for is named with its capitalised key', () => {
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
  const index = addressIndex(deployment.contracts);
  assert.equal(index.size, expected.length, 'no two modules may share an address');
  assert.equal(index.get(deployment.contracts.ParticipantRegistry!.toLowerCase()), 'ParticipantRegistry',
    'a participant event must attribute to the participant registry, not to participation');
});
