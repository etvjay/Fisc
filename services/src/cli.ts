import { existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { openDatabase } from './db/database.ts';
import { loadDeployment, addressIndex, deploymentAddresses } from './config.ts';
import { httpRpc } from './chain/rpc.ts';
import { FinancialIndexer } from './indexer/indexer.ts';
import { createApiServer } from './api/server.ts';

/**
 * Two commands, both reading configuration from the deployment file and the environment.
 *
 *   pnpm index   — backfill and catch up, then exit with a printed summary
 *   pnpm serve   — backfill, then serve the Company API
 *
 * Configuration (environment):
 *   FISC_DEPLOYMENT   path to deployments/<network>.json       (default deployments/aevum-testnet.json)
 *   FISC_DB           SQLite file                              (default .data/fisc.sqlite)
 *   FISC_RPC          override the deployment's RPC URL
 *   FISC_PORT         API port                                 (default 8788)
 *   FISC_RUNTIME_URL  CFO runtime base URL for POST /run       (optional)
 *   FISC_NO_CHAIN     set to 1 to serve strictly from the projection
 *
 * No key is read and none is needed: every chain call here is a read.
 */

async function main(): Promise<void> {
  const command = process.argv[2] ?? 'index';
  const deploymentPath = resolveDeployment(process.env['FISC_DEPLOYMENT']);
  const dbPath = resolve(process.env['FISC_DB'] ?? '.data/fisc.sqlite');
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
  const server = createApiServer({
    db,
    deployment,
    ...(noChain ? {} : { rpc }),
    ...(process.env['FISC_RUNTIME_URL'] ? { runtimeUrl: process.env['FISC_RUNTIME_URL']! } : {}),
  });
  const port = Number(process.env['FISC_PORT'] ?? 8788);
  server.listen(port, () => {
    process.stdout.write(`Company API on http://127.0.0.1:${port}\n`);
  });
}

/**
 * The deployment manifest lives at the repository root so one file describes a deployment
 * for every package. An explicit FISC_DEPLOYMENT beats it, and a v2 deployment is a new
 * file rather than an edit.
 */
function resolveDeployment(override: string | undefined): string {
  if (override) return override;
  for (const candidate of ['deployments/aevum-testnet-v2.json', '../deployments/aevum-testnet-v2.json', 'deployments/aevum-testnet.json', '../deployments/aevum-testnet.json']) {
    if (existsSync(candidate)) return candidate;
  }
  return 'deployments/aevum-testnet.json';
}

await main();
