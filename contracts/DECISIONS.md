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

## D6 — A contract controller is verified through EIP-1271, and the verifier is chosen by the authority

**Why.** `ecrecover` alone meant a company could only be owned by a key, so a Safe or a board could
not hold a company at all. The replacement is not "try EIP-1271, else fall back to `ecrecover`": the
authority's own shape decides. An address with code is asked through EIP-1271 and nothing else; an
address without code must have produced an ECDSA signature. A fallback in either direction is the
classic confusion — a 65-byte blob offered to a contract read as a key signature, or a contract made
to stand in for a key it does not hold.

**Evidence.** `test_a_65_byte_signature_cannot_satisfy_a_contract_controller`,
`test_a_contract_returning_the_wrong_magic_value_is_refused`, `test_a_contract_that_reverts_is_refused`,
`test_a_contract_with_no_return_value_is_refused`, `test_a_contract_without_the_interface_is_refused`,
`test_an_address_with_no_code_is_held_to_ecdsa`.

**Cost to reverse.** Local change in `AuthoritySignature`, which every signature check goes through.

**Guard.** The verifier lives in one library with no other callers than `ExecutionModule._verifiedSigner`;
the truth-table test asserts both directions of the rule.

## D7 — Founder rotation matures for a delay, and each proposal snapshots its own window

**Why.** Two-step rotation with no delay is a one-step transfer with extra steps: the nominee accepts
the instant it is named. The delay is the window in which a founder can see a proposal they did not
make and withdraw it.

**Why the window is snapshotted rather than read at acceptance.** If acceptance read the live delay, a
founder could propose at the long delay and cut it to zero before the nominee accepted — minting an
instant transfer out of a slow one. `test_a_shorter_timelock_does_not_shorten_a_live_proposal` fails
if the snapshot is removed.

**Cost to reverse.** Local change in `FounderGovernance`; existing proposals expire rather than migrate.

**Guard.** `test_accept_before_the_delay_reverts`, `test_accept_after_expiry_reverts`,
`test_an_expired_proposal_cannot_be_revived_by_the_nominee`.

## D8 — `governanceVersion` is committed per settlement, not into the approval digest

**Why.** SPEC 9 asks for a governance version that moves when the rules change. Binding it to what a
controller signs would require either a new `PaymentApproval` field or a domain version bump, and both
void every approval already signed — `MetaTest` freezes the typehash and the domain for that reason.

It is also the wrong binding. A governance change (a rotation delay, a controller topology) does not
move authority: no approval it invalidates would have been unsafe to honour. The control epoch already
covers the case where authority *does* move.

**What is done instead.** The registry holds `governanceVersion(companyId)`; the module exposes it as
`governanceVersion()`; every `EvidenceRegistry` record carries the version in force at that decision,
so "which rules governed this payment" is answerable from the chain.

**Cost to reverse.** A domain version bump and a re-signing campaign for every outstanding approval.

**Guard.** `test_a_governance_change_does_not_stale_a_signed_approval` pins the current choice; making
the binding real requires changing that test on purpose.

## D9 — The agent implementation version is set by the controller, on the appointment

**Why.** It is a statement the company makes about the software it permits to propose payments, not a
claim the agent makes about itself, so the controller sets it. It sits on the appointment rather than
on `AgentIdentity` because the grant is company-scoped: the same agent can be approved for a different
software version at two companies, and only the appointing company should be able to say which.

It does not bump the control epoch — the authority the appointment carries is unchanged — so it cannot
invalidate approvals. Re-appointing the same agent carries the version forward: a new execution key is
not new software.

**Evidence.** `test_evidence_records_the_agent_implementation_version`,
`test_reappointment_keeps_the_implementation_version`,
`test_setting_the_implementation_version_does_not_stale_an_approval`.

**Cost to reverse.** Local change plus a redeploy.

**Guard.** `test_the_controller_sets_the_agent_implementation_version` proves the operator of the
agent cannot set it.

## D10 — Partial settlement is an explicit `PartiallySettled` status, appended last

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

## D11 — A schedule lives in `ObligationManager` and materialises obligations; it never pays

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

## D12 — Per-asset caps live in a policy mapping; `Mandate.asset` stays the primary

**Why.** The struct's three cap fields are read by every existing client through `mandateOf`, and the
brief says an old-shaped mandate must behave exactly as now. Rather than add fields (which would change
`mandateOf`'s decoding and the indexer with it), the caps are stored per `(mandateId, asset)` and the
struct fields keep meaning "the primary asset's caps". `_createMandate` writes both from one place, so a
single-asset mandate's two views of its own numbers cannot disagree — `test_a_single_asset_mandate_policy_mirrors_its_fields`
pins that, and the whole v1/v2/v3 suite still passes unchanged against the rewritten `consume`.

**Coverage is the gate.** `_assetPolicy[id][asset].covered` is checked in `consume` and
`previewConsume` before any cap, so an uncovered asset is refused structurally rather than by comparing
against a single field. The error is the existing `MandateAssetMismatch(mandateId, primary, actual)`:
it is already typed, it already names the mandate and both assets, and keeping it means a client that
handles v3's asset refusal needs no change. A new error would have been a second spelling of one
condition.

**Authority bands are mandate-wide, not per asset.** A band answers "how much may one payment be before
more authority is required", which is a fact about the payment, not about the money. Caps are per asset
because a cap is a quantity of a specific currency.

**Revision re-states coverage.** `revise`/`reviseMulti` cover exactly the assets they name. Inheriting
coverage would let a revision that meant to narrow a mandate keep paying in an asset the controller no
longer wrote down; dropping it fails closed.

**Covering an asset later bumps the control epoch**, like every other grant of authority, so an
approval signed a moment before cannot silently become payable in a new asset.

**Evidence.** `test_one_mandate_covers_several_assets`, `test_per_tx_cap_is_per_asset`,
`test_daily_counters_are_independent_per_asset`, `test_an_uncovered_asset_is_refused`,
`invariant_noUncoveredAssetIsEverCharged`, `invariant_perAssetCountersEqualTheirOwnCharges`,
`invariant_eachAssetStaysInsideItsOwnCaps`.

**Cost to reverse.** Local. The policy mapping is written only through `_createMandate` and `_cover`.

**Guard.** `consume` reads caps only from `assetPolicyOf`; `_createMandate` is the only writer of the
primary's policy, and the two invariants above fail if a counter or a coverage check drifts.

## D13 — A settlement is refused when the token delivers short, not settled for what arrived

**Why.** `executePayment` charges the mandate and marks the obligation for `approval.amount`, then
transfers. For a plain ERC-20 those are the same number. For a fee-on-transfer token the transfer
succeeds while the payee receives less, so the obligation reaches `Settled` with the beneficiary still
owed part of it — the company's records say a debt is discharged that is not. The alternative, settling
for what arrived, was rejected on the same ground: a company that owes X and delivers X-minus-fee has
not settled its obligation, and recording the smaller number would put a number into the ledger that
neither party agreed to. It would also make `markSettled` mean "partly paid" without changing the
event's shape, which every offchain reader treats as a completed slice.

**Evidence.** Before the guard, `test_fee_on_transfer_pins_the_documented_shortfall` and
`test_fee_on_transfer_pins_the_shortfall_on_a_partial_slice` passed against `main`: the obligation
settled for the full amount, the mandate was charged in full, and the recipient held 9.9 of 10. After
it, `test_fee_on_transfer_settlement_reverts_instead_of_delivering_short`,
`test_a_short_delivery_charges_no_cap_and_settles_nothing`,
`test_a_partial_slice_under_a_fee_token_is_refused` and
`test_a_sender_side_fee_is_refused_because_the_treasury_would_overpay` pin the refusal. The blocklist
half was already safe and is pinned rather than changed: `test_blocked_recipient_reverts_the_whole_settlement`.

**Cost to reverse.** Local, and cheap in the other direction: allow a tolerated fee by comparing
against `amount - tolerance` in `CompanyTreasury.execute`. Nothing outside the treasury reads the
balance.

**Guard.** `CompanyTreasury` measures both deltas around the `safeTransfer` — the recipient's gain and
its own loss — and reverts `TransferShortfall` or `TransferOverdraw` respectively. The revert is what
makes the refusal safe rather than approximate: it unwinds the cap charge, the nonce and any evidence
in the same transaction. `checkPayment` stays a view and cannot predict it, which
`test_a_token_level_shortfall_cannot_be_recorded_as_a_denial` pins as a known boundary.
