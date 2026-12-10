#!/usr/bin/env node
/**
 * Regenerate `sdk/src/abi/*.json` from the compiled contracts.
 *
 * The SDK never carries a hand-maintained ABI. It reads the artifacts `forge build`
 * writes under `contracts/out`, so a contract change and an SDK change cannot diverge
 * silently: `--check` fails when the committed JSON no longer matches the build.
 *
 *   node scripts/sync-abi.mjs --write   regenerate
 *   node scripts/sync-abi.mjs --check   fail on drift (skips when contracts/out is absent)
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const outDir = join(root, 'contracts', 'out');
const abiDir = join(here, '..', 'src', 'abi');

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
];

const mode = process.argv.includes('--write') ? 'write' : process.argv.includes('--check') ? 'check' : null;
if (!mode) {
  console.error('usage: sync-abi.mjs --write | --check');
  process.exit(2);
}

if (!existsSync(outDir)) {
  if (mode === 'check') {
    console.log('abi:check skipped — contracts/out is absent (run `forge build` to check ABI drift)');
    process.exit(0);
  }
  console.error('contracts/out is absent; run `forge build` in contracts/ first');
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
