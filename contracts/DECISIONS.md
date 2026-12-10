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
