/**
 * Builds a replayable recording keyed by the real prompt hash.
 *
 * With `--live`, it calls the provider and writes the transcript. Without it, it
 * records the authored scenario output so the replay path can be exercised in CI.
 * The `note` field is what distinguishes the two, and it travels into the file.
 */
import { appendFile, writeFile } from 'node:fs/promises';
import type { ModelClient } from '../src/domain/types.ts';
import { MockChain } from '../src/chain/mock.ts';
import { buildContext } from '../src/context/builder.ts';
import { buildPrompt } from '../src/model/prompt.ts';
import { modelClientFromEnv } from '../src/model/provider.ts';
import { FixedClock } from '../src/scenarios/harness.ts';
import { ASSET_REGISTRY, NORTHSTAR, NOW, northstarFixture } from '../src/scenarios/definitions.ts';
import { northstarModel } from '../src/scenarios/models.ts';

const live = process.argv.includes('--live');
const outIndex = process.argv.indexOf('--out');
const out = outIndex === -1 ? 'fixtures/northstar-recording.jsonl' : process.argv[outIndex + 1]!;

const chain = MockChain.fromFixture(northstarFixture, new FixedClock(NOW));
const built = await buildContext(chain, {
  company: NORTHSTAR.company,
  companyName: NORTHSTAR.companyName,
  mandateId: NORTHSTAR.mandateId,
  assetRegistry: ASSET_REGISTRY,
  now: NOW,
});
const prompt = buildPrompt(built.context, 'propose the payment run for today');

let model: ModelClient = northstarModel();
let note = 'authored fixture standing in for a provider transcript; regenerate with --live';
if (live) {
  const liveModel = modelClientFromEnv();
  if (!liveModel) {
    console.error('--live needs LLM_API_KEY / LLM_MODEL / LLM_BASE_URL');
    process.exit(2);
  }
  model = liveModel;
  note = 'captured from the live provider';
}

const response = await model.propose({
  system: prompt.system,
  user: prompt.user,
  promptHash: prompt.promptHash,
});
const recording = {
  modelId: response.modelId,
  promptHash: prompt.promptHash,
  rawOutput: response.raw,
  recordedAt: new Date().toISOString(),
  note,
};
await writeFile(out, '', 'utf8');
await appendFile(out, `${JSON.stringify(recording)}\n`, 'utf8');
console.log(`recorded ${response.modelId} for prompt ${prompt.promptHash} -> ${out}`);
