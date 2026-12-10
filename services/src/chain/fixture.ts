import { readFileSync } from 'node:fs';
import type { Address, Hex } from '../domain/types.ts';
import type { RpcLog } from './rpc.ts';
import { hashOf, type FakeBlock } from './fake.ts';

/**
 * Fixtures are captured chain data, not hand-written JSON.
 *
 * `fixtures/v1-logs.json` and `fixtures/v1-blocks.json` were produced by `scripts/record-fixture.ts`
 * against `https://rpc-test.qday.info` in 1,000-block windows starting at the v1 deploy block.
 * Every offline test therefore folds the same 33 events the live chain emitted, which is the
 * only way an offline suite can say anything about live behaviour.
 */

export interface FixtureFiles {
  readonly logs: string;
  readonly blocks: string;
}

interface RawBlock {
  readonly number: number;
  readonly hash: Hex;
  readonly parentHash: Hex;
  readonly timestamp: number;
}

export function loadFixture(files: FixtureFiles): { blocks: FakeBlock[]; logs: RpcLog[] } {
  const logs = JSON.parse(readFileSync(files.logs, 'utf8')) as RpcLog[];
  const blockHeaders = JSON.parse(readFileSync(files.blocks, 'utf8')) as RawBlock[];

  const logsByBlock = new Map<number, RpcLog[]>();
  for (const log of logs) {
    const number = Number.parseInt(log.blockNumber, 16);
    const bucket = logsByBlock.get(number) ?? [];
    bucket.push(log);
    logsByBlock.set(number, bucket);
  }

  const blocks: FakeBlock[] = blockHeaders
    .map((header) => ({
      number: header.number,
      hash: header.hash,
      parentHash: header.parentHash,
      timestamp: header.timestamp,
      logs: (logsByBlock.get(header.number) ?? []).sort(
        (a, b) => Number.parseInt(a.logIndex, 16) - Number.parseInt(b.logIndex, 16),
      ),
    }))
    .sort((a, b) => a.number - b.number);

  return { blocks, logs };
}

/** A deployment manifest shaped like `deployments/aevum-testnet.json`, for the fixture. */
export const V1_FIXTURE_CONTRACTS = {
  CompanyFactory: '0x92AdB0a7a3914b9e659d32b476025d98057Ef758',
  CompanyNFT: '0x913b7530Cd1aC27E2A3046572762476CeE4347A5',
  CompanyRegistry: '0xd16813c2E6fdd4b8d068123ad580C2125171dDE7',
  AgentIdentity: '0xB1729B2d4e1feCDfde616ffD0a02F83932B86744',
  AppointmentRegistry: '0x665AA37f188674bF8238b3a9399c9702a1174C2C',
  MandateRegistry: '0x4ea8f85094764a5a0460aC08BB7d1EA5ce05754a',
  ObligationManager: '0xd6e1d62389d7599f3B54fE6A2B0EC9F694e6ce3e',
  ExecutionModule: '0xBe87768E818EF642A615150FD2f5D6F64b2a3f2e',
  CompanyTreasury: '0x830efE27a5ebF614de6E189e448cF60712A955EE',
} as const;

export const V1_DEPLOY_BLOCK = 5354230;

export function contractIndex(contracts: Record<string, string | undefined>): Map<string, string> {
  const index = new Map<string, string>();
  for (const [label, address] of Object.entries(contracts)) {
    if (typeof address === 'string' && address.startsWith('0x')) index.set(address.toLowerCase(), label);
  }
  return index;
}

export type { Address };

/**
 * Fill the gaps between recorded blocks so the fake chain is contiguous.
 *
 * Only blocks that emitted an event were recorded; a chain with holes would make block
 * lookups at arbitrary heights fail, and the reorg path needs to read any height in the
 * window. Empty fillers get a derived hash and the previous block's hash as parent, so the
 * sequence is a proper chain and "the hash at height N" is well defined.
 */
export function contiguousChain(blocks: readonly FakeBlock[], fromBlock: number): FakeBlock[] {
  const byNumber = new Map(blocks.map((b) => [b.number, b]));
  const head = blocks.length === 0 ? fromBlock : blocks[blocks.length - 1]!.number;
  const out: FakeBlock[] = [];
  let previousHash = hashOf(`filler-${fromBlock - 1}`);
  for (let number = fromBlock; number <= head; number++) {
    const recorded = byNumber.get(number);
    if (recorded) {
      out.push({ ...recorded, parentHash: previousHash });
      previousHash = recorded.hash;
      continue;
    }
    const filler: FakeBlock = {
      number,
      hash: hashOf(`filler-${number}`),
      parentHash: previousHash,
      timestamp: 1_796_913_000 + number - fromBlock,
      logs: [],
    };
    out.push(filler);
    previousHash = filler.hash;
  }
  return out;
}
