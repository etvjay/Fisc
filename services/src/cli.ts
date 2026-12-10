import { existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { openDatabase } from './db/database.ts';
import { loadDeployment, addressIndex, deploymentAddresses } from './config.ts';
import { httpRpc } from './chain/rpc.ts';
import { FinancialIndexer } from './indexer/indexer.ts';
import { createApiServer } from './api/server.ts';
import { issueKey, listKeys, revokeKey, ApiKeyError } from './auth/keys.ts';
import {
  createKeyring,
  freshKey,
  loadKeyringFile,
  rewriteKeyringFile,
  withKey,
  writeKeyringFile,
  DEFAULT_KEY_FILE,
  EvidenceKeyError,
} from './evidence/crypto.ts';
import { EvidenceStore } from './evidence/service.ts';

/**
 * The commands, all reading configuration from the deployment file and the environment.
 *
 *   pnpm index       — backfill and catch up, then exit with a printed summary
 *   pnpm serve       — backfill, then serve the Company API
 *   pnpm keygen      — write an evidence key file (mode 0600), refusing to overwrite one
 *   pnpm rotate      — add a new evidence key to the keyring and make it active
 *   pnpm reencrypt   — seal every stored evidence record under the active key
 *   pnpm key issue   — issue an API key for a role and a company scope
 *   pnpm key list    — list issued keys (never their tokens)
 *   pnpm key revoke  — revoke one key by id
 *
 * Configuration (environment):
 *   FISC_DEPLOYMENT        path to deployments/<network>.json   (default deployments/aevum-testnet-v4.json)
 *   FISC_DB                SQLite file                          (default .data/fisc.sqlite)
 *   FISC_RPC               override the deployment's RPC URL
 *   FISC_PORT              API port                             (default 8788)
 *   FISC_RUNTIME_URL       CFO runtime base URL for POST /run   (optional)
 *   FISC_NO_CHAIN          set to 1 to serve strictly from the projection
 *   FISC_AUTH              `required` (default) or `development`; development is loopback only
 *   FISC_EVIDENCE_KEY_FILE keyring path                         (default .data/evidence.key)
 *   FISC_EVIDENCE_KEY      a single key inline, base64 or hex; preferred over the file
 *
 * No chain key is read and none is needed: every chain call here is a read.
 */

async function main(): Promise<void> {
  const [command = 'index', ...rest] = process.argv.slice(2);
  switch (command) {
    case 'index':
    case 'serve':
      await indexAndServe(command);
      return;
    case 'key':
      keyCommand(rest);
      return;
    case 'keygen':
      keygenCommand(rest);
      return;
    case 'rotate':
      rotateCommand(rest);
      return;
    case 'reencrypt':
      reencryptCommand(rest);
      return;
    default:
      process.stderr.write(
        `unknown command ${JSON.stringify(command)}; expected index, serve, keygen, rotate, reencrypt, or key <issue|list|revoke>\n`,
      );
      process.exitCode = 1;
  }
}

async function indexAndServe(command: string): Promise<void> {
  const deploymentPath = resolveDeployment(process.env['FISC_DEPLOYMENT']);
  const dbPath = dbPathFrom(process.env['FISC_DB']);
  const deployment = loadDeployment(deploymentPath);
  const rpcUrl = process.env['FISC_RPC'] ?? deployment.rpc;

  mkdirSync(dirname(dbPath), { recursive: true });
  const db = openDatabase(dbPath);
  const rpc = httpRpc(rpcUrl);

  const indexer = new FinancialIndexer({
    rpc,
    db,
    deployBlock: deployment.deployBlock,
    addresses: deploymentAddresses(deployment),
    contractByAddress: addressIndex(deployment.contracts) as Map<string, string>,
    includeV2: true,
    includeV3: true,
    includeV4: true,
  });

  const progress = await indexer.run({
    onProgress: (p) => {
      process.stdout.write(
        `indexed ${p.fromBlock}..${p.toBlock} of ${p.headBlock}: ${p.eventsApplied} events, ${p.unrecognized} unrecognised\n`,
      );
    },
  });
  process.stdout.write(
    `\ncursor ${progress.cursor?.blockNumber} ${progress.cursor?.blockHash}\n` +
      `events ${progress.eventsApplied}  unrecognised ${progress.unrecognized}  rewinds ${progress.reorgRewinds}\n`,
  );

  if (command !== 'serve') return;

  const noChain = process.env['FISC_NO_CHAIN'] === '1';
  const mode = process.env['FISC_AUTH'] ?? 'required';
  if (mode !== 'required' && mode !== 'development') {
    throw new Error(`FISC_AUTH must be "required" or "development", not ${JSON.stringify(mode)}`);
  }
  if (mode === 'development') {
    // Said loudly, once, at startup: an unauthenticated server is a local development tool and
    // it will refuse to bind anywhere but loopback.
    process.stderr.write(
      'WARNING: FISC_AUTH=development — this server serves every company anonymously and only binds to loopback. Do not use it for anything real.\n',
    );
  } else if (listKeys(db).filter((key) => key.revokedAt === null).length === 0) {
    process.stderr.write(
      'WARNING: no API keys issued; every request will answer 401. Run `pnpm key issue --company 1 --role controller`.\n',
    );
  }

  const server = createApiServer({
    db,
    deployment,
    auth: mode,
    ...(noChain ? {} : { rpc }),
    ...(process.env['FISC_RUNTIME_URL'] ? { runtimeUrl: process.env['FISC_RUNTIME_URL']! } : {}),
  });
  const port = Number(process.env['FISC_PORT'] ?? 8788);
  const host = process.env['FISC_HOST'] ?? '127.0.0.1';
  server.listen(port, host, () => {
    process.stdout.write(`Company API on http://${host}:${port} (auth: ${mode})\n`);
  });
}

function keyCommand(argv: readonly string[]): void {
  const [action, ...rest] = argv;
  switch (action) {
    case 'issue': {
      const flags = parseFlags(rest);
      const companies = flags['company'] ?? [];
      const scope = companies.includes('*') ? 'all' : companies;
      if (scope !== 'all' && scope.length === 0) {
        throw new Error('usage: pnpm key issue --company 1 [--company 2 | --company "*"] --role auditor [--address 0x...] [--label "..."]');
      }
      const key = issueKey(openDb(), {
        role: String(flags['role']?.[0] ?? ''),
        companies: scope,
        address: flags['address']?.[0] ?? null,
        label: flags['label']?.[0] ?? null,
      });
      process.stdout.write(
        [
          `issued ${key.keyId}  role=${key.role}  companies=${key.companies === 'all' ? 'all' : key.companies.join(',')}` +
            (key.address === null ? '' : `  address=${key.address}`) +
            (key.label === null ? '' : `  label=${JSON.stringify(key.label)}`),
          '',
          '  token (shown once, store it where the caller can read it):',
          '',
          `  ${key.token}`,
          '',
          '  Only its SHA-256 is stored. There is no way to recover this token later.',
          '',
        ].join('\n'),
      );
      return;
    }
    case 'list': {
      const keys = listKeys(openDb());
      if (keys.length === 0) {
        process.stdout.write('no keys issued\n');
        return;
      }
      for (const key of keys) {
        process.stdout.write(
          `${key.keyId}  ${key.role.padEnd(12)} companies=${(key.companies === 'all' ? 'all' : key.companies.join(',')).padEnd(8)}` +
            ` fingerprint=${key.fingerprint}${key.revokedAt === null ? '' : `  REVOKED ${key.revokedAt}`}` +
            `${key.label === null ? '' : `  ${JSON.stringify(key.label)}`}\n`,
        );
      }
      return;
    }
    case 'revoke': {
      const flags = parseFlags(rest);
      const keyId = flags['id']?.[0];
      if (!keyId) throw new Error('usage: pnpm key revoke --id k_xxxxxxxx');
      const revoked = revokeKey(openDb(), keyId);
      process.stdout.write(revoked ? `revoked ${keyId}\n` : `no active key ${keyId}\n`);
      if (!revoked) process.exitCode = 1;
      return;
    }
    default:
      throw new Error('usage: pnpm key <issue|list|revoke> ...');
  }
}

function keygenCommand(argv: readonly string[]): void {
  const path = keyFileFrom(parseFlags(argv)['file']?.[0]);
  const keyring = createKeyring(freshKey(), path);
  writeKeyringFile(path, keyring);
  process.stdout.write(
    `wrote a new evidence keyring to ${path} (mode 0600, active key ${keyring.active})\n` +
      'Back this file up somewhere safe: records sealed with it cannot be read without it.\n',
  );
}

function rotateCommand(argv: readonly string[]): void {
  const path = keyFileFrom(parseFlags(argv)['file']?.[0]);
  const current = loadKeyringFile(path);
  const next = withKey(current, freshKey(), path);
  rewriteKeyringFile(path, next);
  const retired = [...current.keys.keys()].filter((id) => id !== next.active);
  process.stdout.write(
    `active key is now ${next.active}; still holding ${retired.length} older key(s): ${retired.join(', ') || 'none'}\n` +
      'Existing records stay readable under their own key ids. Run `pnpm reencrypt` to seal them under the new key.\n',
  );
}

function reencryptCommand(argv: readonly string[]): void {
  const flags = parseFlags(argv);
  const keyring = loadKeyringFile(keyFileFrom(flags['file']?.[0]));
  const db = openDb(flags['db']?.[0]);
  const summary = new EvidenceStore(db, keyring).reencrypt(keyring);
  process.stdout.write(
    `evidence records: ${summary.total} total, ${summary.reencrypted} sealed under ${keyring.active}, ` +
      `${summary.alreadyActive} already under it, ${summary.failures.length} failed\n`,
  );
  for (const failure of summary.failures) process.stdout.write(`  failed: ${failure}\n`);
  if (summary.failures.length > 0) process.exitCode = 1;
}

function openDb(override?: string): ReturnType<typeof openDatabase> {
  const path = dbPathFrom(override ?? process.env['FISC_DB']);
  mkdirSync(dirname(path), { recursive: true });
  return openDatabase(path);
}

/** `--flag value` and `--flag=value`, repeatable. Positionals are ignored by these commands. */
function parseFlags(argv: readonly string[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (!arg.startsWith('--')) continue;
    const body = arg.slice(2);
    const equals = body.indexOf('=');
    if (equals > 0) {
      push(out, body.slice(0, equals), body.slice(equals + 1));
      continue;
    }
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) {
      push(out, body, 'true');
      continue;
    }
    push(out, body, next);
    index += 1;
  }
  return out;
}

function push(out: Record<string, string[]>, key: string, value: string): void {
  (out[key] ??= []).push(value);
}

function dbPathFrom(value: string | undefined): string {
  return resolve(value ?? '.data/fisc.sqlite');
}

function keyFileFrom(value: string | undefined): string {
  return resolve(value ?? process.env['FISC_EVIDENCE_KEY_FILE'] ?? DEFAULT_KEY_FILE);
}

/**
 * The deployment manifest lives at the repository root so one file describes a deployment
 * for every package. An explicit FISC_DEPLOYMENT beats it, and a new deployment is a new
 * file rather than an edit: v4 is indexed by default, v3 stays a candidate (and stays
 * recorded) rather than being deleted.
 */
function resolveDeployment(override: string | undefined): string {
  if (override) return override;
  for (const candidate of [
    'deployments/aevum-testnet-v4.json',
    '../deployments/aevum-testnet-v4.json',
    'deployments/aevum-testnet-v3.json',
    '../deployments/aevum-testnet-v3.json',
    'deployments/aevum-testnet-v2.json',
    '../deployments/aevum-testnet-v2.json',
    'deployments/aevum-testnet.json',
    '../deployments/aevum-testnet.json',
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  return 'deployments/aevum-testnet-v4.json';
}

try {
  await main();
} catch (error) {
  if (error instanceof ApiKeyError || error instanceof EvidenceKeyError) {
    process.stderr.write(`${error.name}: ${error.message}\n`);
  } else {
    process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  }
  process.exitCode = 1;
}
