import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toEventSelector } from 'viem';
import { V1_EVENT_DEFINITIONS, V2_EVENT_DEFINITIONS } from '../src/abi/events.ts';
import { loadFixture, V1_DEPLOY_BLOCK } from '../src/chain/fixture.ts';

/**
 * The ABI table is only trustworthy if it matches the bytes the chain emitted. This test
 * closes that gap directly: every topic0 in the recorded live logs must be produced by a
 * signature in `V1_EVENT_DEFINITIONS`.
 *
 * A typo in an event argument list changes the selector, so a wrong ABI fails here instead
 * of quietly decoding nothing at run time.
 */

const fixture = loadFixture({
  logs: new URL('../fixtures/v1-logs.json', import.meta.url).pathname,
  blocks: new URL('../fixtures/v1-blocks.json', import.meta.url).pathname,
});

test('every live topic0 is produced by a registered v1 signature', () => {
  const covered = new Set(V1_EVENT_DEFINITIONS.map((d) => toEventSelector(d.abi).toLowerCase()));
  const live = new Map<string, number>();
  for (const log of fixture.logs) {
    const topic = log.topics[0]!;
    live.set(topic, (live.get(topic) ?? 0) + 1);
  }

  assert.ok(live.size > 0, 'fixture has no logs — the recording is broken');
  const uncovered = [...live.keys()].filter((topic) => !covered.has(topic));
  assert.deepEqual(uncovered, [], `uncovered topic0s: ${uncovered.join(', ')}`);
});

test('the fixture reaches the v1 deploy block and carries the settlement', () => {
  const first = fixture.blocks[0]!;
  assert.equal(first.number, V1_DEPLOY_BLOCK);
  const settled = fixture.logs.find(
    (log) => log.topics[0] === toEventSelector(V1_EVENT_DEFINITIONS.find((d) => d.name === 'PaymentSettled')!.abi),
  );
  assert.ok(settled, 'the settlement log is missing from the fixture');
  assert.equal(
    settled.transactionHash,
    '0xabdb48d28dfc81e0e112778157f6de5a2ac7aecb736c31902f871c5c8bfb3eda',
  );
});

test('v2 definitions are present and hash to distinct selectors', () => {
  const v1Selectors = new Set(V1_EVENT_DEFINITIONS.map((d) => toEventSelector(d.abi).toLowerCase()));
  for (const definition of V2_EVENT_DEFINITIONS) {
    const selector = toEventSelector(definition.abi).toLowerCase();
    assert.ok(!v1Selectors.has(selector), `v2 event ${definition.name} collides with a v1 signature`);
  }
});
