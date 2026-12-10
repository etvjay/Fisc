import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RecordedModelClient, RecordingModelClient } from '../src/model/recorded.ts';
import type { Recording } from '../src/model/recorded.ts';

/**
 * Recording is how a live run becomes a deterministic test. The load-bearing
 * property is the key: a recording is bound to the hash of the prompt that
 * produced it, so a prompt edit cannot quietly keep passing against an answer the
 * model gave to a different question.
 */

const recording: Recording = {
  modelId: 'live/model-v1',
  promptHash: 'sha256:aaa',
  rawOutput: '{"intents":[]}',
  recordedAt: '2026-12-10T00:00:00.000Z',
};

async function withFile<T>(content: string, fn: (path: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'cfo-record-'));
  const path = join(dir, 'rec.jsonl');
  await writeFile(path, content, 'utf8');
  try {
    return await fn(path);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('recorded client', () => {
  test('replays the output recorded for that prompt', async () => {
    const client = new RecordedModelClient([recording]);
    const response = await client.propose({ system: 's', user: 'u', promptHash: 'sha256:aaa' });
    assert.equal(response.raw, '{"intents":[]}');
    assert.equal(response.modelId, 'live/model-v1');
  });

  test('refuses a prompt it has no recording for, instead of guessing', async () => {
    const client = new RecordedModelClient([recording]);
    await assert.rejects(
      () => client.propose({ system: 's', user: 'u', promptHash: 'sha256:different' }),
      /no recording for prompt/,
    );
  });

  test('loads JSONL recordings from disk', async () => {
    await withFile(`${JSON.stringify(recording)}\n`, async (path) => {
      const client = await RecordedModelClient.fromFile(path);
      const response = await client.propose({ system: 's', user: 'u', promptHash: 'sha256:aaa' });
      assert.equal(response.raw, '{"intents":[]}');
    });
  });

  test('loads a JSON recordings object from disk', async () => {
    await withFile(JSON.stringify({ recordings: [recording] }), async (path) => {
      const client = await RecordedModelClient.fromFile(path);
      const response = await client.propose({ system: 's', user: 'u', promptHash: 'sha256:aaa' });
      assert.equal(response.raw, '{"intents":[]}');
    });
  });

  test('recording wrapper captures the prompt hash it answered', async () => {
    const captured: Recording[] = [];
    const inner = new RecordedModelClient([recording]);
    const wrapper = new RecordingModelClient(inner, async (r) => {
      captured.push(r);
    });
    await wrapper.propose({ system: 's', user: 'u', promptHash: 'sha256:aaa' });
    assert.equal(captured.length, 1);
    assert.equal(captured[0]!.promptHash, 'sha256:aaa');
    assert.equal(captured[0]!.rawOutput, '{"intents":[]}');
  });

  test('an empty recording set is a constructor error, not a silent no-op', () => {
    assert.throws(() => new RecordedModelClient([]), /at least one recording/);
  });
});
