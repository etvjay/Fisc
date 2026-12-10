import { decodeAbiParameters, encodeAbiParameters, toFunctionSelector } from 'viem';
import type { ChainRpc } from './rpc.ts';
import type { Address, Hex } from '../domain/types.ts';

/**
 * `MandateRegistry.previewConsume(Spend)` — the only way to know which gate would fire.
 *
 * Why this module exists: `recordDenial` stores `_refusalOf(...)`, which returns the *outermost*
 * selector from `checkPayment`'s revert data. When the mandate gate is what failed, that
 * selector is the `MandateRefused(bytes4)` wrapper — the real code is the wrapper's argument,
 * and the recorded `reason` field holds only the wrapper. Rendering `MandateRefused` to a person
 * as "the reason" would name the envelope instead of the letter.
 *
 * `previewConsume` returns `(ok, code)` where `code` is the inner `MandateRegistry` error. This
 * module turns that selector into a name. A selector that is not in either table is reported as
 * `unknown-gate` with the selector intact — never rounded to a nearest match.
 */

export const PREVIEW_CONSUME_SELECTOR = toFunctionSelector(
  'function previewConsume((uint256,uint256,uint256,address,uint256,address,bytes32,uint256))',
);

/** Selector of `MandateRefused(bytes4)`, the wrapper a recorded denial carries. */
export const MANDATE_REFUSED_SELECTOR = toFunctionSelector('error MandateRefused(bytes4)');

export interface SpendInput {
  readonly companyId: string;
  readonly mandateId: string;
  readonly expectedVersion: string;
  readonly asset: Address;
  readonly amount: string;
  readonly recipient: Address;
  readonly category: Hex;
  readonly timestamp: number;
}

export interface PreviewResult {
  readonly ok: boolean;
  readonly code: Hex;
  /** The inner gate's name, `allowed`, or `unknown-gate`. */
  readonly gate: string;
}

/** Errors `previewConsume` itself can return. */
const MANDATE_ERRORS = [
  'UnknownMandate()',
  'UnknownCompany(uint256)',
  'MandateCompanyMismatch(uint256)',
  'MandateRevoked(uint256)',
  'MandateSuspended(uint256)',
  'MandateNotActive(uint256)',
  'StaleMandateVersion(uint256,uint256)',
  'MandateAssetMismatch(uint256,address,address)',
  'MandateNotYetValid(uint256)',
  'MandateExpired(uint256)',
  'PerTxCapExceeded(uint256,uint256)',
  'DailyCapExceeded(uint256,uint256)',
  'MonthlyCapExceeded(uint256,uint256)',
  'RecipientCapExceeded(address,uint256,uint256)',
  'CategoryCapExceeded(bytes32,uint256,uint256)',
  'AssetCapExceeded(address,uint256,uint256)',
] as const;

/**
 * Errors the execution module raises after the mandate check passes. A recorded denial can name
 * one of these directly, because `_refusalOf` returns whatever `checkPayment` reverted with.
 * `recipient-not-established` is the one that matters most here: it is the payee-history rule,
 * and it is why a payee the company has never paid cannot be paid inside the autonomous band.
 */
const MODULE_ERRORS = [
  'RecipientNotEstablished(address)',
  'WrongSigner()',
  'ObligationNotControllerOriginated(uint256,address)',
  'CategoryMismatch(bytes32,bytes32)',
  'InvalidApprovalSignature()',
  'DenialWouldSucceed()',
  'NonceAlreadyUsed(address,uint256)',
  'MandateRefused(bytes4)',
] as const;

function kebab(signature: string): string {
  const base = signature.slice(0, signature.indexOf('('));
  return base.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
}

const GATE_NAMES: ReadonlyMap<string, string> = new Map(
  [...MANDATE_ERRORS, ...MODULE_ERRORS].map((signature) => [
    toFunctionSelector(`error ${signature}`).toLowerCase(),
    kebab(signature),
  ]),
);

export function gateName(selector: string): string {
  return GATE_NAMES.get(selector.toLowerCase()) ?? 'unknown-gate';
}

const SPEND_TUPLE = [
  {
    type: 'tuple',
    components: [
      { name: 'companyId', type: 'uint256' },
      { name: 'mandateId', type: 'uint256' },
      { name: 'expectedVersion', type: 'uint256' },
      { name: 'asset', type: 'address' },
      { name: 'amount', type: 'uint256' },
      { name: 'recipient', type: 'address' },
      { name: 'category', type: 'bytes32' },
      { name: 'timestamp', type: 'uint256' },
    ],
  },
] as const;

export function encodePreviewConsume(spend: SpendInput): Hex {
  const body = encodeAbiParameters(SPEND_TUPLE, [
    {
      companyId: BigInt(spend.companyId),
      mandateId: BigInt(spend.mandateId),
      expectedVersion: BigInt(spend.expectedVersion),
      asset: spend.asset,
      amount: BigInt(spend.amount),
      recipient: spend.recipient,
      category: spend.category,
      timestamp: BigInt(spend.timestamp),
    },
  ]);
  return `${PREVIEW_CONSUME_SELECTOR}${body.slice(2)}` as Hex;
}

/**
 * Call `previewConsume`.
 *
 * `atBlock` matters: a replay against the head describes the mandate as it is *now*, which
 * after a revocation is a different rule that never refused anything. Passing the denial's own
 * block asks the question that was actually asked at the time. It also means `spend.timestamp`
 * should be that block's timestamp, so the validity window and the spend windows are the ones
 * in force then.
 */
export async function previewConsume(
  rpc: ChainRpc,
  mandateRegistry: Address,
  spend: SpendInput,
  atBlock?: number,
): Promise<PreviewResult | null> {
  let raw: Hex;
  try {
    const block = atBlock ?? (await rpc.blockNumber());
    raw = await rpc.call(mandateRegistry, encodePreviewConsume(spend), block);
  } catch {
    return null;
  }
  if (!raw || raw === '0x') return null;
  try {
    const [ok, code] = decodeAbiParameters([{ type: 'bool' }, { type: 'bytes4' }], raw);
    return { ok, code: code as Hex, gate: ok ? 'allowed' : gateName(code) };
  } catch {
    return null;
  }
}
