import { decodeAbiParameters } from 'viem';
import type { ChainRpc } from './rpc.ts';
import type { Address, Hex } from '../domain/types.ts';

/**
 * Reads the onchain `Evidence` record for a settlement digest.
 *
 * The v2 `EvidenceRecorded` event carries the digest, the ids, the decision and the authority
 * class — deliberately not `contextHash`, `policyVersion` or `recordedAt`. Publishing the
 * context hash in a log would be redundant, but it matters that this service does not
 * *infer* those fields from anything else: it reads `evidenceOf(digest)` and returns what the
 * contract actually stores, or null when the view reverts because no record exists.
 */

/**
 * Selector of `evidenceOf(bytes32)`. `test/v2.test.ts` recomputes it from the signature with
 * `toFunctionSelector`, so a typo fails there rather than silently reading the wrong view.
 */
export const EVIDENCE_OF_SELECTOR = '0x4351e53f' as Hex;

export interface OnchainEvidence {
  readonly settlementDigest: Hex;
  readonly companyId: string;
  readonly obligationId: string;
  readonly requestId: Hex;
  readonly contextHash: Hex;
  readonly policyVersion: Hex;
  readonly decision: number;
  readonly authorityClass: number;
  readonly recordedAt: number;
  /** False when the zero record was returned: no evidence has been recorded for this digest. */
  readonly exists: boolean;
}

const EVIDENCE_TUPLE = [
  {
    type: 'tuple',
    components: [
      { name: 'settlementDigest', type: 'bytes32' },
      { name: 'companyId', type: 'uint256' },
      { name: 'obligationId', type: 'uint256' },
      { name: 'requestId', type: 'bytes32' },
      { name: 'contextHash', type: 'bytes32' },
      { name: 'policyVersion', type: 'bytes32' },
      { name: 'decision', type: 'uint8' },
      { name: 'authorityClass', type: 'uint8' },
      { name: 'recordedAt', type: 'uint64' },
    ],
  },
] as const;

export async function readEvidence(
  rpc: ChainRpc,
  registryAddress: Address,
  settlementDigest: string,
): Promise<OnchainEvidence | null> {
  const data = `${EVIDENCE_OF_SELECTOR}${settlementDigest.replace(/^0x/, '').padStart(64, '0')}` as Hex;
  let raw: Hex;
  try {
    const head = await rpc.blockNumber();
    raw = await rpc.call(registryAddress, data, head);
  } catch {
    // A revert here means no record exists for this digest — not that the read failed.
    return null;
  }
  if (!raw || raw === '0x') return null;

  try {
    const [record] = decodeAbiParameters(EVIDENCE_TUPLE, raw);
    return {
      settlementDigest: record.settlementDigest as Hex,
      companyId: record.companyId.toString(),
      obligationId: record.obligationId.toString(),
      requestId: record.requestId as Hex,
      contextHash: record.contextHash as Hex,
      policyVersion: record.policyVersion as Hex,
      decision: Number(record.decision),
      authorityClass: Number(record.authorityClass),
      recordedAt: Number(record.recordedAt),
      exists: record.settlementDigest !== `0x${'00'.repeat(32)}`,
    };
  } catch {
    return null;
  }
}
