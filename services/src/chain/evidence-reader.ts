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
  /** v3 and later only. Absent on a v2 record, which does not store them. */
  readonly controlVersion?: number;
  readonly actor?: Address;
  readonly storageRef?: Hex;
  /** Post-v3 only (EIP-1271 / rotation work): the rule set and agent build in force. */
  readonly governanceVersion?: number;
  readonly agentImplementationVersion?: Hex;
  /** Which record layout the answer was in: the v2 nine words, the v3 twelve, or the wider one. */
  readonly layout: 'v1' | 'v3' | 'v3-versioned';
  /** False when the zero record was returned: no evidence has been recorded for this digest. */
  readonly exists: boolean;
}

/**
 * The `Evidence` record is positional, and its shape changed twice:
 *
 *   v2  9 words  — digest, company, obligation, request, contextHash, policyVersion, decision, class, recordedAt
 *   v3 12 words  — `controlVersion` after company, `actor` after request, `storageRef` after policyVersion
 *   v3+ 14 words — `governanceVersion` and `agentImplementationVersion` appended
 *
 * Decoding a wider record with a narrower tuple does not fail loudly in every client; it either throws
 * (which a reader that treats "no answer" as "no record" would hide) or, worse, reads the wrong words.
 * So the width is read from the answer and the matching tuple is used. The two fields the service
 * needs — `contextHash` and `policyVersion` — move between shapes, which is exactly why this cannot be
 * positional by constant index.
 */
const EVIDENCE_TUPLE_V2 = [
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

const EVIDENCE_TUPLE_V3 = [
  {
    type: 'tuple',
    components: [
      { name: 'settlementDigest', type: 'bytes32' },
      { name: 'companyId', type: 'uint256' },
      { name: 'controlVersion', type: 'uint256' },
      { name: 'obligationId', type: 'uint256' },
      { name: 'requestId', type: 'bytes32' },
      { name: 'actor', type: 'address' },
      { name: 'contextHash', type: 'bytes32' },
      { name: 'policyVersion', type: 'bytes32' },
      { name: 'storageRef', type: 'bytes32' },
      { name: 'decision', type: 'uint8' },
      { name: 'authorityClass', type: 'uint8' },
      { name: 'recordedAt', type: 'uint64' },
    ],
  },
] as const;

const EVIDENCE_TUPLE_V3_VERSIONED = [
  {
    type: 'tuple',
    components: [
      { name: 'settlementDigest', type: 'bytes32' },
      { name: 'companyId', type: 'uint256' },
      { name: 'controlVersion', type: 'uint256' },
      { name: 'obligationId', type: 'uint256' },
      { name: 'requestId', type: 'bytes32' },
      { name: 'actor', type: 'address' },
      { name: 'contextHash', type: 'bytes32' },
      { name: 'policyVersion', type: 'bytes32' },
      { name: 'storageRef', type: 'bytes32' },
      { name: 'decision', type: 'uint8' },
      { name: 'authorityClass', type: 'uint8' },
      { name: 'recordedAt', type: 'uint64' },
      { name: 'governanceVersion', type: 'uint64' },
      { name: 'agentImplementationVersion', type: 'bytes32' },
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
  return decodeEvidence(raw);
}

export function decodeEvidence(raw: Hex): OnchainEvidence | null {
  if (!raw || raw === '0x') return null;

  const words = (raw.length - 2) / 64;
  const shape =
    words >= 14 ? 'versioned' : words >= 12 ? 'v3' : words === 9 ? 'v2' : null;
  if (!shape) return null;

  try {
    if (shape === 'versioned') {
      const [record] = decodeAbiParameters(EVIDENCE_TUPLE_V3_VERSIONED, raw);
      return {
        settlementDigest: record.settlementDigest as Hex,
        companyId: record.companyId.toString(),
        controlVersion: Number(record.controlVersion),
        obligationId: record.obligationId.toString(),
        requestId: record.requestId as Hex,
        actor: record.actor as Address,
        contextHash: record.contextHash as Hex,
        policyVersion: record.policyVersion as Hex,
        storageRef: record.storageRef as Hex,
        decision: Number(record.decision),
        authorityClass: Number(record.authorityClass),
        recordedAt: Number(record.recordedAt),
        governanceVersion: Number(record.governanceVersion),
        agentImplementationVersion: record.agentImplementationVersion as Hex,
        layout: 'v3-versioned',
        exists: record.settlementDigest !== `0x${'00'.repeat(32)}`,
      };
    }
    if (shape === 'v3') {
      const [record] = decodeAbiParameters(EVIDENCE_TUPLE_V3, raw);
      return {
        settlementDigest: record.settlementDigest as Hex,
        companyId: record.companyId.toString(),
        controlVersion: Number(record.controlVersion),
        obligationId: record.obligationId.toString(),
        requestId: record.requestId as Hex,
        actor: record.actor as Address,
        contextHash: record.contextHash as Hex,
        policyVersion: record.policyVersion as Hex,
        storageRef: record.storageRef as Hex,
        decision: Number(record.decision),
        authorityClass: Number(record.authorityClass),
        recordedAt: Number(record.recordedAt),
        layout: 'v3',
        exists: record.settlementDigest !== `0x${'00'.repeat(32)}`,
      };
    }
    const [record] = decodeAbiParameters(EVIDENCE_TUPLE_V2, raw);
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
      layout: 'v1',
      exists: record.settlementDigest !== `0x${'00'.repeat(32)}`,
    };
  } catch {
    return null;
  }
}
