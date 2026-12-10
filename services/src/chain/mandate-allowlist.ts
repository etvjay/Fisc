import { decodeAbiParameters, encodeAbiParameters, toFunctionSelector } from 'viem';
import type { ChainRpc } from './rpc.ts';
import type { Address, Hex } from '../domain/types.ts';

/**
 * `MandateRegistry.isRecipientAllowed(mandateId, recipient)` — v3's allowlist check.
 *
 * The rule (`docs/INTERFACES.md` 9.6): if a mandate has **any** allowlisted recipient, a payment
 * must go to one of them. If it has none, the caps govern alone. The distinction matters for
 * rendering: "not allowed" and "no allowlist on this mandate" are different statements, and an
 * approvals screen that conflates them tells a reader their payee was refused when no allowlist
 * existed.
 *
 * On a v2 deployment this function does not exist, so the call reverts. The result is `null` —
 * "unchecked" — never `true`. A `true` here would be a claim that a v2 mandate allows the
 * recipient, which nothing verified.
 */

export const IS_RECIPIENT_ALLOWED_SELECTOR = toFunctionSelector(
  'function isRecipientAllowed(uint256 mandateId, address recipient)',
);

export interface AllowlistCheck {
  /** `true`/`false` from the contract, or `null` when it could not be asked. */
  readonly allowed: boolean | null;
  /** Why the answer is null, when it is. */
  readonly reason: string | null;
}

export async function checkRecipientAllowed(
  rpc: ChainRpc,
  mandateRegistry: Address,
  mandateId: string,
  recipient: Address,
  atBlock?: number,
): Promise<AllowlistCheck> {
  const body = encodeAbiParameters(
    [{ type: 'uint256' }, { type: 'address' }],
    [BigInt(mandateId), recipient],
  );
  const data = `${IS_RECIPIENT_ALLOWED_SELECTOR}${body.slice(2)}` as Hex;
  try {
    const block = atBlock ?? (await rpc.blockNumber());
    const raw = await rpc.call(mandateRegistry, data, block);
    if (!raw || raw === '0x') {
      return { allowed: null, reason: 'the mandate registry returned nothing for isRecipientAllowed' };
    }
    const [allowed] = decodeAbiParameters([{ type: 'bool' }], raw);
    return { allowed, reason: null };
  } catch {
    return {
      allowed: null,
      reason: 'isRecipientAllowed is not available on this deployment (v2 has no allowlist)',
    };
  }
}
