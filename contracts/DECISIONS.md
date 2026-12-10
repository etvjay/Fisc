# Decision ledger

Consequential calls made building this, with the evidence each rested on, the cost to reverse, and
the guard left behind.

## D1 — Cap counters are keyed by `(companyId, asset, UTC window)`, not by mandate id

**Why.** The brief requires that splitting a payment cannot bypass a cap. If counters were per-mandate,
issuing a second mandate would hand out a fresh budget, and revising a mandate would silently reset
the day. Company-scoped counters make both impossible: spend is a property of the company's money, not
of the paperwork describing it.

**Evidence.** `test_07_splitting_a_payment_cannot_bypass_daily_cap`,
`testFuzz_settled_total_never_exceeds_daily_cap`, and `invariant_settledSpendNeverExceedsCaps`.

**Cost to reverse.** Redeploy, plus a data migration if any spend history mattered. Low today.

**Guard.** `MandateRegistry.revise` deliberately does not touch `_spend`; `test_revision_bumps_version_and_carries_spend_counters`
fails if anyone makes it do so.

## D2 — One `ExecutionModule` and one `CompanyTreasury` per company, deployed by the factory

**Why.** The brief's isolation requirement is easiest to guarantee structurally. If the module knows its
`companyId` as an immutable and owns its treasury by construction, there is no address book to get wrong
and no setter to hijack.

**Evidence.** `test_01_...`, `test_09_execution_module_is_immutable_chokepoint`,
`invariant_treasuryModuleIsFixed`.

**Cost to reverse.** A redeploy per company. Accepted.

**Guard.** `CompanyTreasury.executionModule` is `immutable` and set to `msg.sender` (the module) in the
constructor. There is no function anywhere that writes it.

## D3 — `controlVersion` is a company-wide epoch, bumped by appointments *and* mandates

**Why.** "Stale approval" has to mean more than "the nonce is old". If a controller revokes a mandate or
rotates an agent key, an approval signed a moment earlier should not survive. One monotonic epoch per
company is the cheapest way to express "the authority this was signed under no longer exists".

**Evidence.** `test_07_stale_control_version_reverts`, `test_07_revoked_mandate_reverts`,
`test_control_epoch_monotonically_increases`.

**Cost to reverse.** Redeploy; every outstanding signed approval is invalidated by design.

**Guard.** Mutators are allow-listed (`isControlMutator`), so only appointment and mandate state changes
can advance the epoch. `test_only_control_mutators_bump_epoch` proves an arbitrary caller cannot.

## D4 — Settlement order is charge → verify → mark → transfer → emit

**Why.** Charging the caps and the nonce before the external call means a malicious token re-entering
mid-transfer finds the budget already spent and the nonce already used. The obligation is marked
settled after the transfer succeeds. Any revert unwinds all of it, so there is no partial state.

**Evidence.** `test_reentrant_token_cannot_settle_twice` (a real malicious ERC-20 calling back into
`executePayment`), plus `ReentrancyGuard` on the entry point.

**Cost to reverse.** Local change.

**Guard.** The reentrancy test fails loudly if the ordering or the guard is weakened.

## D5 — Dependencies are vendored, not submodules

**Why.** "A clean clone must build" with no network. Foundry submodules need `--recursive` and reach a
remote; a judge on a locked-down machine should not have to fight that.

**Evidence.** A fresh `git clone` into `/tmp` builds and runs 73 tests with no network access.

**Cost to reverse.** Trivial; delete `lib/` and `forge install` again.

**Guard.** `VERSIONS.md` records exact commits; `test/Meta.t.sol` pins the EIP-712 typehash string.
