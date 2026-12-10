import { canonicalJson, sha256 } from '../util/hash.ts';

/**
 * The ruleset in force, named one rule at a time.
 *
 * This list is not documentation. `POLICY_VERSION` is the hash of it, and that
 * hash is what an Evidence commitment carries onchain, so a change to the
 * ruleset changes the commitment and a past decision can never be re-read under
 * today's rules. Add a rule here when you add a check; the test in
 * `test/evidence.test.ts` asserts the version moves when the list does.
 */
export const POLICY_RULES = [
  'authority/mandate-exists',
  'authority/company-not-halted',
  'authority/mandate-not-suspended',
  'authority/mandate-not-revoked',
  'authority/mandate-not-before-valid-from',
  'authority/mandate-not-past-valid-until',
  'authority/control-version-current',
  'obligation/exists-for-company',
  'obligation/not-settled',
  'obligation/approved',
  'obligation/amount-positive',
  'obligation/recipient-is-beneficiary',
  'obligation/asset-matches',
  'obligation/within-obligation-amount',
  'obligation/not-overpaid-in-run',
  'mandate/asset-allowed',
  'mandate/recipient-allowed',
  'mandate/per-tx-cap',
  'mandate/daily-cap',
  'mandate/monthly-cap',
  'mandate/recipient-cap',
  'mandate/category-cap',
  'treasury/sufficient-balance',
  'participation/instrument-not-suspended',
  'participation/instrument-active',
  'participation/within-accrued-entitlement',
  'participation/participant-is-beneficiary',
  'class/autonomous-requires-known-recipient',
  'class/human-requires-controller-obligation',
] as const;

export type PolicyRule = (typeof POLICY_RULES)[number];

function policyVersionOf(rules: readonly string[]): `0x${string}` {
  return sha256(canonicalJson({ name: 'fisc-policy', revision: 2, rules })).replace(
    'sha256:',
    '0x',
  ) as `0x${string}`;
}

/** The hash of the ruleset this build enforces. */
export const POLICY_VERSION: `0x${string}` = policyVersionOf(POLICY_RULES);

/** Exported so the test can prove the version tracks the rule list. */
export { policyVersionOf };
