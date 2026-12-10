import { readFile } from 'node:fs/promises';
import type { ModelClient, ModelRequest, ModelResponse } from '../domain/types.ts';
import { sha256 } from '../util/hash.ts';

/**
 * A `ModelClient` that replays a recorded response.
 *
 * This is what makes the suite hermetic: every test and the offline demo run
 * against the same bytes a real model produced, so no key is needed and the
 * result never flickers between runs. The recording is keyed by prompt hash, so
 * a prompt change that would have changed the model's answer fails loudly
 * instead of silently passing against a stale fixture.
 */

export interface Recording {
  readonly modelId: string;
  readonly promptHash: string;
  readonly rawOutput: string;
  readonly recordedAt: string;
  /** Free-form note about how this recording was obtained. */
  readonly note?: string;
  readonly usage?: { readonly inputTokens?: number; readonly outputTokens?: number };
}

export interface RecordingFile {
  readonly recordings: readonly Recording[];
}

export class RecordedModelClient implements ModelClient {
  readonly id: string;
  private readonly byPromptHash: Map<string, Recording>;
  private readonly fallback: Recording | undefined;

  constructor(recordings: readonly Recording[]) {
    if (recordings.length === 0) throw new Error('RecordedModelClient needs at least one recording');
    this.id = `recorded:${recordings[0]!.modelId}`;
    this.byPromptHash = new Map(recordings.map((r) => [r.promptHash, r]));
    this.fallback = recordings[recordings.length - 1];
  }

  /** Accepts either `{ recordings: [...] }` or one JSON recording per line. */
  static async fromFile(path: string): Promise<RecordedModelClient> {
    const text = await readFile(path, 'utf8');
    const trimmed = text.trimStart();
    if (trimmed.startsWith('{') && trimmed.includes('"recordings"')) {
      const file = JSON.parse(text) as RecordingFile;
      return new RecordedModelClient(file.recordings);
    }
    const recordings = text
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as Recording);
    return new RecordedModelClient(recordings);
  }

  async propose(request: ModelRequest): Promise<ModelResponse> {
    const started = process.hrtime.bigint();
    const recording = this.byPromptHash.get(request.promptHash);
    if (!recording) {
      // Deliberately loud: a prompt drift means the recorded answer no longer
      // describes this question.
      const known = [...this.byPromptHash.keys()].join(', ');
      throw new Error(
        `no recording for prompt ${request.promptHash}; re-record the fixture. known: ${known}`,
      );
    }
    return {
      modelId: recording.modelId,
      raw: recording.rawOutput,
      latencyMs: Number(process.hrtime.bigint() - started) / 1e6,
    };
  }
}

/**
 * Wraps any client and appends its response to a recording file. Used once, by
 * `pnpm cfo record`, to turn a live run into a replayable fixture.
 */
export class RecordingModelClient implements ModelClient {
  readonly id: string;
  private readonly inner: ModelClient;
  private readonly write: (recording: Recording) => Promise<void>;

  constructor(inner: ModelClient, write: (recording: Recording) => Promise<void>) {
    this.inner = inner;
    this.id = inner.id;
    this.write = write;
  }

  async propose(request: ModelRequest): Promise<ModelResponse> {
    const response = await this.inner.propose(request);
    await this.write({
      modelId: response.modelId,
      promptHash: request.promptHash,
      rawOutput: response.raw,
      recordedAt: new Date().toISOString(),
    });
    return response;
  }
}

/** Convenience for tests that need a recording without touching the filesystem. */
export function recordingFor(promptHash: string, rawOutput: string, modelId = 'recorded-model'): Recording {
  return { modelId, promptHash, rawOutput, recordedAt: new Date().toISOString() };
}

export function hashPrompt(system: string, user: string): string {
  return sha256(`${system}\u0000${user}`);
}
