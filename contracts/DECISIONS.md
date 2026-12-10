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

## D6 — Partial settlement is an explicit `PartiallySettled` status, appended last

**Why.** The brief offers a dispute state or an explicit partial representation. The dispute state was
rejected: nothing in the settlement model needs one, and inventing a dispute workflow the money path
does not consult would be a label. Between "infer partial from `settledAmount`" and "say it in the
status", the status wins because a reader of `obligationOf` gets the truth from one field and
`requireSettleable` checks one list of settleable states rather than a state plus a numeric range.

**Compatibility.** The member is appended AFTER `Cancelled`, so every pre-existing ordinal —
`Settled == 4`, `Cancelled == 5` — decodes exactly as before in the indexer and the runtime. Inserting
it beside `Settled` would have silently renumbered `Cancelled`.

**Evidence.** `test_settlement_accumulates_and_only_the_last_slice_is_terminal`,
`test_over_settlement_reverts_and_moves_nothing`, `invariant_statusMatchesTheRemainder` (status equals
the remainder on every state the fuzzer reaches), `invariant_settlementsNeverExceedTheTotal`.

**Cost to reverse.** Two enum ordinals move if anyone reorders it; a client that hardcoded
`status == 5` for Cancelled breaks. Local change otherwise.

**Guard.** `invariant_statusMatchesTheRemainder` fails the moment the status and the arithmetic drift.

**What this does not weaken.** `approval.amount` was already charged to every cap as its own payment
(the per-tx cap applies per call), so paying a large obligation in slices is not a new bypass: it is
the same per-call gate applied to a smaller amount, and the daily/monthly/recipient counters see every
slice. The alternative — treating `approval.amount == totalAmount` as the only legal settlement — is
what made an obligation larger than the per-tx cap unsettleable at all.

## D7 — A schedule lives in `ObligationManager` and materialises obligations; it never pays

**Why.** The brief's hard requirement is that a recurring payment goes through the SAME execution
gate. The cheapest way to guarantee that is to give the schedule nothing to pay with: `runSchedule`
writes an obligation and returns. Money moves only when someone calls `ExecutionModule.executePayment`
for that obligation, which charges the mandate's per-tx/daily/monthly/recipient/category caps, checks
the authority class of that amount, and consumes a nonce. A schedule held in its own contract would
have needed either a factory/manifest change (new module per company, new wiring to keep honest) or a
privileged path back into the module; both are more surface than this is worth.

**Consequences accepted deliberately.**
- `runSchedule` is permissionless. A run costs the caller gas and moves nothing, so the caller is not a
  trust boundary — the same reasoning that lets anyone rotate a keeper. The controller may still cancel.
- A run arrives `Approved` with `createdBy` = the schedule's creator. The controller authorised the
  series when creating the schedule; recording the controller as the origin keeps the Human class's
  "controller-originated obligation" test true when a keeper, not the controller, triggered the run.
- A run that the mandate then refuses still counts. `runsDone` counts materialised obligations, not
  paid ones, so a run refused by a category cap in March is still payable in April rather than being
  silently skipped. `test_a_run_cannot_exceed_its_category_budget` pins that behaviour.
- Run request ids are derived (`keccak256("fisc.schedule.run", scheduleId, runIndex)`). A company's own
  controller or agent can pre-claim one and block that single run (`ScheduleRunBlocked`); the controller
  clears it by cancelling. Accepted: the griefer is already inside the company's authority, and the
  alternative — a mutable id — would let a run be replayed.

**Evidence.** `test_run_pays_through_the_execution_gate`, `test_a_run_cannot_exceed_its_category_budget`,
`test_the_run_cap_binds_and_completes_the_schedule`, `invariant_runsRespectTheCapAndTheWindow`,
`invariant_cancelStopsFutureRunsAndKeepsPastOnes`, `invariant_oneObligationPerRun`.

**Cost to reverse.** Local; schedules are additive state with no effect on existing obligations.

**Guard.** The three invariants above fuzz cadence, window, cap and cancel against time travel; a
second payment path would show up as `ghostScheduleObligations` diverging from the chain.
