#!/usr/bin/env node
/**
 * Regenerate `sdk/src/abi/*.json` from the compiled contracts.
 *
 * The SDK never carries a hand-maintained ABI. It reads the artifacts `forge build`
 * writes under `contracts/out`, so a contract change and an SDK change cannot diverge
 * silently: `--check` fails when the committed JSON no longer matches the build.
 *
 *   node scripts/sync-abi.mjs --write   regenerate
 *   node scripts/sync-abi.mjs --check   fail on drift
 *
 * `--check` cannot compare against a build that does not exist. With no `contracts/out` it
 * skips, which is honest but leaves one case uncovered: contracts moved, ABIs not
 * regenerated, and nobody ran `forge build`. Set `FISC_ABI_REQUIRE_BUILD=1` to make the
 * absence fatal, so a tree that was supposed to have been built cannot pass the check by
 * not having been built. The default stays permissive for a plain clone without Foundry.
 *
 * `--out=<dir>` points the check at a different artifact directory. Tests use it; nothing
 * else needs to.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const outFlag = process.argv.find((arg) => arg.startsWith('--out='));
const outDir = outFlag ? outFlag.slice('--out='.length) : join(root, 'contracts', 'out');
const abiDir = join(here, '..', 'src', 'abi');
const REQUIRE_BUILD_VAR = 'FISC_ABI_REQUIRE_BUILD';
const requireBuild = /^(1|true|yes)$/i.test(process.env[REQUIRE_BUILD_VAR] ?? '');

/** Every contract the SDK or its MCP surface can touch. */
export const CONTRACTS = [
  'CompanyFactory',
  'CompanyRegistry',
  'CompanyNFT',
  'FounderGovernance',
  'AgentIdentity',
  'AppointmentRegistry',
  'MandateRegistry',
  'ObligationManager',
  'ParticipantRegistry',
  'ParticipationRegistry',
  'EvidenceRegistry',
  'ExecutionModule',
  'CompanyTreasury',
  'AcquisitionManager',
];

const mode = process.argv.includes('--write') ? 'write' : process.argv.includes('--check') ? 'check' : null;
if (!mode) {
  console.error('usage: sync-abi.mjs --write | --check');
  process.exit(2);
}

if (!existsSync(outDir)) {
  if (mode === 'check' && !requireBuild) {
    console.log(
      `abi:check skipped — ${outDir} is absent, so ABI drift was not checked. ` +
        `Run \`forge build\` in contracts/ to check it, or set ${REQUIRE_BUILD_VAR}=1 to make this fatal.`,
    );
    process.exit(0);
  }
  if (mode === 'check') {
    console.error(
      `abi:check failed — ${outDir} is absent and ${REQUIRE_BUILD_VAR}=1 requires a build.\n` +
        'Run `forge build` (or `forge test`, which builds) in contracts/, then `pnpm abi:sync` if the ABIs moved.',
    );
    process.exit(1);
  }
  console.error(`${outDir} is absent; run \`forge build\` in contracts/ first`);
  process.exit(2);
}

mkdirSync(abiDir, { recursive: true });

/** Sort members by type then name so the file is stable across compiler field reorderings. */
const normalize = (abi) =>
  [...abi].sort((a, b) => (a.type + a.name).localeCompare(b.type + b.name));

let drifted = 0;
for (const name of CONTRACTS) {
  const artifactPath = join(outDir, `${name}.sol`, `${name}.json`);
  if (!existsSync(artifactPath)) {
    console.error(`missing artifact: ${artifactPath}`);
    process.exit(2);
  }
  const artifact = JSON.parse(readFileSync(artifactPath, 'utf8'));
  const next = JSON.stringify(normalize(artifact.abi), null, 2) + '\n';
  const target = join(abiDir, `${name}.json`);
  const current = existsSync(target) ? readFileSync(target, 'utf8') : null;

  if (mode === 'write') {
    if (current !== next) writeFileSync(target, next);
  } else if (current !== next) {
    drifted += 1;
    console.error(`abi drift: ${name} — run \`pnpm abi:sync\``);
  }
}

if (mode === 'check') {
  if (drifted > 0) process.exit(1);
  console.log(`abi:check ok — ${CONTRACTS.length} ABIs match contracts/out`);
}
