import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toEventSelector } from 'viem';
import {
  PUBLISHED_V2_TOPICS,
  V1_EVENT_DEFINITIONS,
  V2_EVENT_DEFINITIONS,
  V3_EVENT_DEFINITIONS,
} from '../src/abi/events.ts';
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

test('every published v2 topic0 is exactly what this ABI table computes', () => {
  // These four are the contract between threads. A mismatch means this file is wrong.
  for (const published of PUBLISHED_V2_TOPICS) {
    const definition = V2_EVENT_DEFINITIONS.find((d) => d.name === published.name);
    assert.ok(definition, `${published.name} is not registered in the v2 table`);
    assert.equal(
      toEventSelector(definition.abi).toLowerCase(),
      published.topic0,
      `${published.name} topic0 disagrees with the published value`,
    );
  }
});

test('v2 events that changed signature do not collide with their v1 namesakes', () => {
  // PaymentSettled, MandateIssued, SpendConsumed and ManifestAttached all gain arguments in
  // v2. If a selector collided, the wrong decoder would run against the wrong layout.
  const changed = ['PaymentSettled', 'MandateIssued', 'SpendConsumed', 'ManifestAttached'];
  for (const name of changed) {
    const v1 = V1_EVENT_DEFINITIONS.find((d) => d.name === name);
    const v2 = V2_EVENT_DEFINITIONS.find((d) => d.name === name);
    assert.ok(v1 && v2, `${name} must exist in both tables`);
    assert.notEqual(
      toEventSelector(v1.abi),
      toEventSelector(v2.abi),
      `${name} has the same selector in v1 and v2 — the signature did not actually change`,
    );
  }
});

test('a pure rename shares its topic0, and a changed shape does not', () => {
  // `recipient` -> `beneficiary` and `amount` -> `totalAmount` are renames with identical
  // indexed types, so v2 and v3 `ObligationProposed` must hash the same. Anything else is a
  // shape change and gets its own selector.
  const proposed = [...V1_EVENT_DEFINITIONS, ...V2_EVENT_DEFINITIONS].find((d) => d.name === 'ObligationProposed');
  assert.ok(proposed);
  assert.ok(
    !V3_EVENT_DEFINITIONS.some((d) => d.name === 'ObligationProposed'),
    'v3 must not re-register ObligationProposed: its selector is unchanged',
  );

  for (const name of ['ObligationSettled', 'EvidenceRecorded', 'AgentAppointed', 'AppointmentRevoked']) {
    const older = [...V1_EVENT_DEFINITIONS, ...V2_EVENT_DEFINITIONS].find((d) => d.name === name);
    const v3 = V3_EVENT_DEFINITIONS.find((d) => d.name === name);
    assert.ok(v3, `${name} must be registered for v3`);
    if (older) {
      assert.notEqual(
        toEventSelector(older.abi),
        toEventSelector(v3.abi),
        `${name} changed shape, so its v3 selector must differ`,
      );
    }
  }
});

test('no two registered signatures share a topic0', () => {
  const all = [...V1_EVENT_DEFINITIONS, ...V2_EVENT_DEFINITIONS, ...V3_EVENT_DEFINITIONS];
  const seen = new Map<string, string>();
  for (const definition of all) {
    const selector = toEventSelector(definition.abi).toLowerCase();
    const previous = seen.get(selector);
    assert.equal(previous, undefined, `${definition.name} collides with ${previous}`);
    seen.set(selector, definition.name);
  }
});
