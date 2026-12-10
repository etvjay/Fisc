import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadDeployment, deploymentAddresses } from '../src/config.ts';
import { httpRpc, readLogsRange } from '../src/chain/rpc.ts';

/**
 * Record real logs from a live chain into the offline fixtures.
 *
 *   node --experimental-strip-types scripts/record-fixture.ts [deployment.json] [outDir]
 *
 * This is how `fixtures/v1-logs.json` and `fixtures/v1-blocks.json` were produced. Re-running
 * it against a chain that has since advanced will add events, which is expected: the fixture
 * is a recording, and the commit message should say which block range it covers.
 *
 * It reads only. No key, no transaction.
 */

const deploymentPath = resolve(process.argv[2] ?? 'deployments/aevum-testnet.json');
const outDir = resolve(process.argv[3] ?? 'fixtures');
const deployment = loadDeployment(deploymentPath);
const rpc = httpRpc(deployment.rpc);

const head = await rpc.blockNumber();
const from = deployment.deployBlock;
process.stdout.write(`recording ${deployment.network} chain ${deployment.chainId}: blocks ${from}..${head}\n`);

const logs = await readLogsRange(rpc, { address: deploymentAddresses(deployment) }, from, head);
process.stdout.write(`captured ${logs.length} logs across ${Math.ceil((head - from + 1) / 1000)} windows\n`);

const numbers = [...new Set(logs.map((log) => Number.parseInt(log.blockNumber, 16)))].sort((a, b) => a - b);
const blocks: { number: number; hash: string; parentHash: string; timestamp: number }[] = [];
for (const number of numbers) {
  const header = await rpc.getBlockHeader(number);
  if (!header) continue;
  blocks.push({
    number,
    hash: header.hash,
    parentHash: header.parentHash,
    timestamp: Number.parseInt(header.timestamp, 16),
  });
}

writeFileSync(resolve(outDir, 'v1-logs.json'), `${JSON.stringify(logs, null, 1)}\n`);
writeFileSync(resolve(outDir, 'v1-blocks.json'), `${JSON.stringify(blocks, null, 1)}\n`);
process.stdout.write(`wrote ${blocks.length} block headers and ${logs.length} logs to ${outDir}\n`);
