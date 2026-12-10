import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * `abi:check` with no build cannot compare anything. It says so and exits 0, which is honest
 * and still leaves one case uncovered: contracts moved, the ABIs were not regenerated, and
 * nobody ran `forge build`. `FISC_ABI_REQUIRE_BUILD=1` turns that absence into a failure.
 *
 * This file proves both halves by running the real script: the guard fires when it is asked
 * for, and the default stays usable on a clone without Foundry. A guard nobody has watched
 * fail is a config line, not a guard.
 */

const script = fileURLToPath(new URL('../scripts/sync-abi.mjs', import.meta.url));
const abiDir = fileURLToPath(new URL('../src/abi', import.meta.url));

let tmpRoot = '';
let absent = '';
let present = '';

/** A build directory assembled from the committed ABIs, so it matches by construction. */
function buildDir(target: string): void {
  for (const name of readdirSync(abiDir)) {
    if (!name.endsWith('.json')) continue;
    const contract = name.slice(0, -'.json'.length);
    mkdirSync(join(target, `${contract}.sol`), { recursive: true });
    writeFileSync(
      join(target, `${contract}.sol`, `${contract}.json`),
      JSON.stringify({ abi: JSON.parse(readFileSync(join(abiDir, name), 'utf8')) }),
    );
  }
}

const SETTINGS: Record<string, string>[] = [{}, { FISC_ABI_REQUIRE_BUILD: '1' }];

function check(outDir: string, env: Record<string, string> = {}): { status: number | null; stdout: string; stderr: string } {
  const base: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) base[key] = value;
  delete base['FISC_ABI_REQUIRE_BUILD'];
  const result = spawnSync(process.execPath, [script, '--check', `--out=${outDir}`], {
    encoding: 'utf8',
    env: { ...base, ...env },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

before(() => {
  tmpRoot = mkdtempSync(join(process.env['TMPDIR'] ?? '/tmp', 'fisc-abi-'));
  absent = join(tmpRoot, 'no-build-here');
  present = join(tmpRoot, 'built');
  buildDir(present);
});

after(() => rmSync(tmpRoot, { recursive: true, force: true }));

describe('sync-abi --check, and FISC_ABI_REQUIRE_BUILD', () => {
  test('no build + the variable set: fails, and says what to run', () => {
    const result = check(absent, { FISC_ABI_REQUIRE_BUILD: '1' });
    assert.equal(result.status, 1, 'a required build that is absent must not exit 0');
    assert.match(result.stderr, /abi:check failed/);
    assert.match(result.stderr, /FISC_ABI_REQUIRE_BUILD=1/);
    assert.match(result.stderr, /forge build/);
    assert.equal(result.stdout, '');
  });

  test('no build + the variable unset: skips, and names the variable that would catch it', () => {
    const result = check(absent);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /abi:check skipped/);
    assert.match(result.stdout, /FISC_ABI_REQUIRE_BUILD/);
  });

  test('an explicit FISC_ABI_REQUIRE_BUILD=0 stays permissive', () => {
    assert.equal(check(absent, { FISC_ABI_REQUIRE_BUILD: '0' }).status, 0);
  });

  test('a build present: passes under both settings, and reports the match', () => {
    for (const env of SETTINGS) {
      const result = check(present, env);
      assert.equal(result.status, 0, JSON.stringify(env));
      // The count is the number of contracts in the sync list, which grows as modules are
      // covered: AcquisitionManager made it fourteen.
      assert.match(result.stdout, /abi:check ok — 14 ABIs match/);
    }
  });

  test('a build present with a drifted ABI: fails, under both settings', () => {
    const artifact = join(present, 'CompanyRegistry.sol', 'CompanyRegistry.json');
    const original = readFileSync(artifact, 'utf8');
    const abi = (JSON.parse(original) as { abi: { type: string; name?: string }[] }).abi;
    const drifted = abi.map((item) =>
      item.type === 'function' && item.name === 'controlVersion'
        ? { ...item, outputs: [{ name: '', type: 'uint64' }] }
        : item,
    );
    writeFileSync(artifact, JSON.stringify({ abi: drifted }));
    try {
      for (const env of SETTINGS) {
        const result = check(present, env);
        assert.equal(result.status, 1, JSON.stringify(env));
        assert.match(result.stderr, /abi drift: CompanyRegistry/);
      }
    } finally {
      writeFileSync(artifact, original);
    }
  });
});
