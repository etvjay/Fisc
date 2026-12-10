import type { Asset } from '../domain/types.ts';

/**
 * Base units <-> human copy. Pure bigint arithmetic; no float ever touches an
 * amount. `formatAmount` is what a denial reason shows the person, so it must be
 * exact and must not lose precision for 8-decimal stablecoins.
 */
export function formatAmount(amount: bigint, asset: Asset): string {
  const negative = amount < 0n;
  const abs = negative ? -amount : amount;
  const base = 10n ** BigInt(asset.decimals);
  const whole = abs / base;
  const fraction = abs % base;

  if (fraction === 0n) return `${negative ? '-' : ''}${whole} ${asset.symbol}`;

  const digits = fraction.toString().padStart(asset.decimals, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}.${digits} ${asset.symbol}`;
}

/** Strict parse: rejects anything that is not a plain non-negative decimal. */
export function parseAmount(input: string, asset: Asset): bigint {
  if (!/^\d+(\.\d+)?$/.test(input)) {
    throw new Error(`not a decimal amount: ${JSON.stringify(input)}`);
  }
  const [whole = '0', fraction = ''] = input.split('.');
  if (fraction.length > asset.decimals) {
    throw new Error(
      `amount ${input} has more precision than ${asset.symbol} allows (${asset.decimals} decimals)`,
    );
  }
  const padded = fraction.padEnd(asset.decimals, '0');
  return BigInt(whole) * 10n ** BigInt(asset.decimals) + BigInt(padded === '' ? '0' : padded);
}

/** Serialise base units for a model prompt without losing exactness. */
export function amountToDecimalString(amount: bigint, asset: Asset): string {
  const base = 10n ** BigInt(asset.decimals);
  const whole = amount / base;
  const fraction = amount % base;
  if (fraction === 0n) return whole.toString();
  return `${whole}.${fraction.toString().padStart(asset.decimals, '0').replace(/0+$/, '')}`;
}

export function sum(amounts: Iterable<bigint>): bigint {
  let total = 0n;
  for (const a of amounts) total += a;
  return total;
}

export function min(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}
