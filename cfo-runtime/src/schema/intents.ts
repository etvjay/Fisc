import type { Address, Asset, PaymentIntent } from '../domain/types.ts';
import { parseAmount } from '../util/money.ts';

/**
 * Strict validation of the model's structured output.
 *
 * The contract with the model is: emit exactly one JSON object of the shape
 * `{ "intents": [ { obligationId, recipient, asset, amount, rationale } ] }`.
 * Anything else is a hard failure. There is deliberately no repair pass, no
 * "extract the JSON we find", and no retry loop: a model that cannot follow the
 * schema is a model we do not want silently steering payments. The caller
 * decides what to do about it; this module only says yes or exactly why not.
 */

export class SchemaError extends Error {
  readonly issues: readonly string[];
  constructor(issues: readonly string[]) {
    super(`model output rejected: ${issues.join('; ')}`);
    this.name = 'SchemaError';
    this.issues = issues;
  }
}

const HEX_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const HEX32 = /^0x[0-9a-fA-F]{64}$/;
const AMOUNT_DECIMAL = /^\d+(\.\d+)?$/;
const MAX_INTENTS = 50;
const MAX_RATIONALE = 500;

interface ValidateOptions {
  /** Asset registry, so amounts are parsed with the right decimals. */
  readonly assetOf: (address: Address) => Asset | undefined;
  /** Obligation ids the company actually has. Unknown ids are a schema failure. */
  readonly knownObligationIds: ReadonlySet<string>;
}

export interface ParsedModelOutput {
  readonly intents: readonly PaymentIntent[];
  /** Amount exactly as the model wrote it, kept for evidence. */
  readonly raw: unknown;
}

export function parseModelOutput(rawText: string, opts: ValidateOptions): ParsedModelOutput {
  const issues: string[] = [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw new SchemaError([`not valid JSON (${(err as Error).message})`]);
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new SchemaError(['top level must be an object with an "intents" array']);
  }
  const record = parsed as Record<string, unknown>;
  const unknownKeys = Object.keys(record).filter((k) => k !== 'intents');
  if (unknownKeys.length > 0) {
    issues.push(`unexpected top-level key(s): ${unknownKeys.join(', ')}`);
  }

  const list = record.intents;
  if (!Array.isArray(list)) {
    throw new SchemaError([...issues, '"intents" must be an array']);
  }
  if (list.length > MAX_INTENTS) {
    issues.push(`too many intents (${list.length} > ${MAX_INTENTS})`);
  }

  const intents: PaymentIntent[] = [];
  const seen = new Set<string>();

  list.forEach((entry, index) => {
    const at = `intents[${index}]`;
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      issues.push(`${at} must be an object`);
      return;
    }
    const item = entry as Record<string, unknown>;

    const expected = ['obligationId', 'recipient', 'asset', 'amount', 'rationale'];
    for (const key of expected) {
      if (!(key in item)) issues.push(`${at}.${key} is required`);
    }
    for (const key of Object.keys(item)) {
      if (!expected.includes(key)) issues.push(`${at}.${key} is not an allowed field`);
    }

    const { obligationId, recipient, asset, amount, rationale } = item;

    if (typeof obligationId !== 'string' || obligationId.length === 0) {
      issues.push(`${at}.obligationId must be a non-empty string`);
    } else if (!opts.knownObligationIds.has(obligationId)) {
      issues.push(`${at}.obligationId ${obligationId} is not an open obligation of this company`);
    }
    // A repeated obligation is NOT a schema failure: paying one obligation in two
    // tranches to fit a per-transaction cap is legitimate. Whether the total is
    // allowed is an authorization question the policy engine answers.

    if (typeof recipient !== 'string' || !HEX_ADDRESS.test(recipient)) {
      issues.push(`${at}.recipient must be a 0x-prefixed 20-byte address`);
    }
    if (typeof asset !== 'string' || !HEX_ADDRESS.test(asset)) {
      issues.push(`${at}.asset must be a 0x-prefixed 20-byte address`);
    }
    if (typeof rationale !== 'string' || rationale.trim().length === 0) {
      issues.push(`${at}.rationale must be a non-empty string`);
    } else if (rationale.length > MAX_RATIONALE) {
      issues.push(`${at}.rationale is longer than ${MAX_RATIONALE} characters`);
    }

    let parsedAmount: bigint | null = null;
    if (typeof amount !== 'string') {
      issues.push(`${at}.amount must be a decimal string (numbers lose precision)`);
    } else if (!AMOUNT_DECIMAL.test(amount)) {
      issues.push(`${at}.amount must match /^\\d+(\\.\\d+)?$/`);
    } else if (typeof asset === 'string' && HEX_ADDRESS.test(asset)) {
      const assetMeta = opts.assetOf(asset as Address);
      if (!assetMeta) {
        issues.push(`${at}.asset ${asset} is not a known asset`);
      } else {
        try {
          parsedAmount = parseAmount(amount, assetMeta);
        } catch (err) {
          issues.push(`${at}.amount: ${(err as Error).message}`);
        }
      }
    }

    if (typeof obligationId === 'string' && obligationId.length > 0) seen.add(obligationId);

    if (
      parsedAmount !== null &&
      typeof obligationId === 'string' &&
      typeof recipient === 'string' &&
      HEX_ADDRESS.test(recipient) &&
      typeof asset === 'string' &&
      HEX_ADDRESS.test(asset) &&
      typeof rationale === 'string'
    ) {
      intents.push({
        obligationId,
        recipient: recipient as Address,
        asset: asset as Address,
        amount: parsedAmount,
        rationale,
      });
    }
  });

  if (issues.length > 0) throw new SchemaError(issues);
  return { intents, raw: parsed };
}

/** Exported for tests: asserts an id looks like a bytes32 obligation id. */
export function isObligationId(value: string): boolean {
  return HEX32.test(value) || /^obligation-[\w-]+$/.test(value);
}
