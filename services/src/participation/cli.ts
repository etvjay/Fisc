/**
 * Compute a distribution and record it.
 *
 *   pnpm participation --company 2 --from 1764547200 --to 1767225599 \
 *     --amount 1000.000000 --revenue 3333.333333 --profit 777.777777 \
 *     --terms terms.json --ledger .data/participation.jsonl
 *
 * Offline: pass `--instruments instruments.json` (the shape `readInstruments` returns, with
 * numeric fields as decimal strings) instead of `--rpc`. Online: `--rpc <url>` reads the
 * company's instruments from `ParticipationRegistry` in the v3 deployment file.
 *
 * This command computes entitlements. It does not pay anyone and holds no key.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeDistribution } from './calc.ts';
import { V4_DEPLOYMENT_PATH, loadParticipationDeployment, readInstruments } from './chain.ts';
import { DistributionLedger } from './store.ts';
import { joinTerms, kindCode, kindOf, loadTermsFile, statusCode, statusOf, type ChainInstrument } from './terms.ts';
import type { AssetRef } from './types.ts';
import type { Address, Hex } from '../domain/types.ts';

interface Args {
  readonly flags: Map<string, string>;
}

function parseArgs(argv: readonly string[]): Args {
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (!token.startsWith('--')) throw new Error(`unexpected argument ${token}`);
    const [name, inline] = token.slice(2).split('=');
    if (inline !== undefined) {
      flags.set(name!, inline);
    } else {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`--${name} needs a value`);
      flags.set(name!, value);
      i += 1;
    }
  }
  return { flags };
}

function required(args: Args, name: string): string {
  const value = args.flags.get(name);
  if (value === undefined) throw new Error(`--${name} is required`);
  return value;
}

function decimals(value: string, places: number): bigint {
  if (!/^\d+(\.\d+)?$/.test(value)) throw new Error(`not a decimal: ${value}`);
  const [whole = '0', fraction = ''] = value.split('.');
  if (fraction.length > places) throw new Error(`${value} has more than ${places} decimals`);
  return BigInt(whole) * 10n ** BigInt(places) + BigInt(fraction.padEnd(places, '0') || '0');
}

interface InstrumentsFile {
  readonly instruments: readonly {
    instrumentId: string;
    participant: string;
    kind: string;
    status: string;
    effectiveFrom: string;
    effectiveUntil: string;
    termsHash: string;
  }[];
}

function loadInstruments(path: string): ChainInstrument[] {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as InstrumentsFile;
  return raw.instruments.map((entry) => ({
    instrumentId: BigInt(entry.instrumentId),
    participant: entry.participant as Address,
    kind: kindOf(kindCode(entry.kind as ChainInstrument['kind'])),
    status: statusOf(statusCode(entry.status as ChainInstrument['status'])),
    effectiveFrom: BigInt(entry.effectiveFrom),
    effectiveUntil: BigInt(entry.effectiveUntil),
    termsHash: entry.termsHash as Hex,
  }));
}

export async function run(argv: readonly string[]): Promise<void> {
  const args = parseArgs(argv);
  const companyId = BigInt(required(args, 'company'));
  const deployment = loadParticipationDeployment(args.flags.get('deployment') ?? V4_DEPLOYMENT_PATH);
  const asset: AssetRef = {
    symbol: args.flags.get('symbol') ?? deployment.asset.symbol,
    address: (args.flags.get('asset') ?? deployment.asset.address) as Address,
    decimals: Number(args.flags.get('decimals') ?? deployment.asset.decimals),
  };
  const places = asset.decimals;

  const instrumentsPath = args.flags.get('instruments');
  const rpcUrl = args.flags.get('rpc');
  const instruments: ChainInstrument[] = instrumentsPath
    ? loadInstruments(instrumentsPath)
    : rpcUrl
      ? await readInstruments({ rpcUrl, companyId })
      : (() => {
          throw new Error('give --rpc <url> or --instruments <file>');
        })();

  const terms = loadTermsFile(required(args, 'terms'));
  const revenue = args.flags.get('revenue');
  const profit = args.flags.get('profit');

  const record = computeDistribution({
    companyId,
    asset,
    period: { from: BigInt(required(args, 'from')), to: BigInt(required(args, 'to')) },
    distributable: decimals(required(args, 'amount'), places),
    ...(revenue === undefined ? {} : { revenue: decimals(revenue, places) }),
    ...(profit === undefined ? {} : { profit: decimals(profit, places) }),
    instruments: joinTerms(instruments, terms),
  });

  const ledger = new DistributionLedger(args.flags.get('ledger') ?? '.data/participation.jsonl');
  ledger.append(record);
  process.stdout.write(`${JSON.stringify(record, null, 2)}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(process.argv.slice(2)).catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
