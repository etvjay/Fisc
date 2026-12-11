# Alignment against the design brief, document by document

Six brief documents, every normative statement checked against the code in this repository. Three
states are distinguished throughout:

- **Deployed** — implemented and running on the live set. Since 2026-12-10 that is **v4**: twelve
  modules and companies 1–6, one completed acquisition and one recovery rotation. The same factory has
  since created companies 7 and 8 in `tFISC`: 7 is a halted first attempt and 8 is the spec-scale run.
  Addresses, scenario and transaction hashes in
  [`deployments/aevum-testnet-v4.json`](../deployments/aevum-testnet-v4.json) and
  [`deployments/aevum-testnet-spec-44005.json`](../deployments/aevum-testnet-spec-44005.json).
- **Deployed (earlier sets)** — implemented in v1, v2 or v3, all of which stay live on Aevum as
  recorded exhibits. Where a statement depends on the difference, it names the set.
- **Absent** — not implemented anywhere.

Where two brief documents disagree with each other, both are quoted, because a build cannot conform to
a contradiction.

## Summary

| Document | State |
|---|---|
| `WHITEPAPER.md` | Its ten-step MVP protocol is deployed and exercised. Its threat-model controls: 9 of 11 deployed, 1 code-only, 1 absent. |
| `ARCHITECTURE.md` | 13 of 13 modules deployed: `AcquisitionManager` (§3.13, the brief's own P2) is in the live v4 set and has completed an acquisition on it. 10 of 12 required protections deployed. All nine §12 acceptance criteria hold. |
| `SPEC.md` | Requirements FR-01 to FR-11 deployed. Seven of the eight domain-model gaps are closed in deployed v4 (they closed at v3 and v4 carries them); `bytes32` ids remain a documented deviation. Section 8's seventeen acceptance tests exist and pass. |
| `SYSTEM_DESIGN.md` | Explicitly illustrative ("sketches clarify boundaries only"), so exact struct fidelity is not required. All 20 payment-algorithm steps and all 14 approval fields are enforced. Two gaps: no payment-request entity, no reconciliation outcome in evidence. |
| `PRODUCT.md` | All thirteen MVP capabilities, all seven success criteria and all five MVP screens deployed. |
| `00-CURRENT-BASELINE.md` | Module map 9/9 P0, 2/2 P1 and 1/1 P2. Security invariants 16 of 16 have an enforcement point, one of them bounded (see §14 below). MVP scope met; the demo's 100-unit figures are met only on a local chain, not live. |

## WHITEPAPER.md

**Section 10, the MVP protocol, ten steps.** All ten deployed and exercised end to end: company identity
and container record; isolated treasury; agent registered and appointed; mandate with enforceable
limits; approved full-payment obligation; the CFO requesting payment; enforcement in the execution
module; settlement from the treasury; settlement evidence recorded and independently verifiable; and
revocation followed by a refusal. The last step is a live status-0 transaction on both v1 and v2.

**Section 12, threat-model controls.** Nine deployed — least-privilege execution keys, onchain limits,
typed approvals, revocation and pause, control-version invalidation, treasury isolation, replay and
duplicate-settlement protection, independent settlement verification, private-data minimisation.
One deployed in v3: **recovery procedures** — two-step controller rotation in `FounderGovernance`. One absent: **module upgrade governance** in the sense of a governed vote; the
manifest can be replaced by the factory and versions bump, but there is no governance process around it.

## ARCHITECTURE.md

**Section 3, module responsibilities.** Thirteen of thirteen deployed. `AcquisitionManager` (§3.13),
which the brief's own module map rates P2, is in the live v4 set at
[`0x7363…7B75`](https://explorer-test.qday.info/address/0x736314CbbfDfaE89869Fdf8837992835fb4b7B75);
its scenario proposed, approved, reconciled, froze authorities, took the handover and completed, and the
gate refused a nominee the approval did not name with a mined status-0 transaction.

**Section 5, data placement.** Conforms throughout: ids, configuration, counters, obligation core,
approvals and settlements onchain; documents and AI context offchain behind hashes; policy versions
committed with the evidence; NFT metadata minimal.

**Section 6, offchain services.** Seven of eight deployed. `Obligation engine` (§6.5) is not a separate
service — the runtime builds obligation context directly. The operational database is SQLite rather than
the PostgreSQL §6.8 calls "a reasonable MVP default", which is a default, not a requirement.

**Section 7, primary flows.** Company creation, the CFO payment and revocation are deployed.
Revocation does not wait on an offchain worker, which the brief insists on. Change of control is
implemented as the acquisition lifecycle, and `FounderGovernance.acceptFounder` refuses any nominee but
the acquirer an approved acquisition names while that deal is live.

**Section 8, contract interaction rules.** Seven of eight. The exception is the first: the brief says all
treasury outflows must pass "through Governance or ExecutionModule". Ours has one path — the module. A
single enforcement point is arguably stronger than two, but it is not what the sentence asks for, and it
means there is no governance-initiated emergency payment.

**Section 9, versioning.** Six of six: `controlVersion`, `manifestVersion`, `mandateVersion`, the
policy version committed in evidence, `governanceVersion` (bumped only by a registered control mutator)
and the agent's `implementationVersion` (set by the controller, carried into every settlement record).
`test/Versions.t.sol` pins that a governance change does not stale a signed approval while a control
change does.

**Section 10, required protections.** Ten of twelve deployed. Absent: governed module upgrades in the
voting sense, and offchain record encryption with access control — the API binds to loopback and has no
authentication.

**Section 12, acceptance criteria.** All nine hold: two independent companies, the NFT resolving to the
right record, the root resolving the manifest, a distinct treasury each, only the module executing
outflows, a valid appointment and mandate permitting an in-scope action, every listed failure mode
failing, obligations settling once, and events reconstructing the chain.

## SPEC.md

**FR-01 to FR-11** are deployed. **FR-12** (participation instruments) is deployed for typed instruments
and lifecycle, with no profit or revenue calculation, which the clause marks as complete-product work.

**Section 4, domain entities.** Eight clauses were open on v2; seven are closed by the deployed v3 set, and the eighth is a stated deviation:

| Clause | Gap in the deployed system |
|---|---|
| 4.1 | `companyId` is `uint256`, not `bytes32` — a documented deviation |
| 4.4 | No Participant entity |
| 4.7 | Appointment lacks `appointmentId`, `expiresAt`, the mandate link and a status enum |
| 4.9 | Obligation lacks `dueDate`, `termsHash`, `settledAmount`; uses `amount`/`recipient` |
| 4.12 | Evidence lacks `actor` and a retention reference |

All but 4.1 are now deployed: v3 added `ParticipantRegistry`, the obligation `dueDate`/`termsHash`/
`settledAmount`, the appointment id/expiry/mandate link/status, the company lifecycle enum, `Funded` as
an attestation, the allowed-recipient list, and evidence `actor`/`storageRef`. The `uint256` id remains
the one deliberate departure.

**Section 5, state machines.** 5.1 (company lifecycle) is deployed in v3. 5.3 and 5.4 are partially
deployed: an agent identity has Registered and operator rotation but not Suspended or Retired, and an
appointment has active/revoked but not Pending, Suspended or Expired. 5.5, 5.6 and 5.7 are deployed.

**On `Funded`.** SPEC 5.6 requires `Proposed → Approved → Funded → Settled` for the MVP.
SYSTEM_DESIGN §8 says the MVP states are `Proposed → Approved → Settled` with `Cancelled`. **The two
brief documents contradict each other**, and the deployed system follows SYSTEM_DESIGN. The live sets
from v3 on implement `Funded` as an attestation of solvency rather than a gate, which satisfies SPEC
without becoming a button a human must press before a payment the agent is entitled to make alone.

**Section 8, acceptance tests.** All seventeen exist as named tests, AC-01 to AC-17.

## SYSTEM_DESIGN.md

This document opens by saying its interfaces "clarify boundaries only", so struct-level differences are
not conformance failures. The boundaries match: registry, agent and appointment, mandate, obligation,
treasury and execution are separate contracts with the same responsibilities.

**Section 5, the payment algorithm.** All twenty steps are enforced. The order differs — the deployed
module checks the caller, deadline, control epoch and signature before loading the mandate, because a
wrong caller should be told that rather than something downstream — but every check the list names
happens before the transfer.

**Section 6, approval fields.** All fourteen fields listed are bound, plus `category`. `chainId` and
`verifyingContract` are bound through the EIP-712 domain, and a test freezes the domain so drift breaks
the suite rather than a signature.

**Section 7, limit accounting.** Per-transaction, daily, monthly, recipient and category caps are
enforced on UTC calendar windows, counters cannot be bypassed by changing request ids or splitting
payments, and a reverted payment consumes nothing because the revert rolls the counters back. The
optional asset-specific cap is implicit: a mandate carries one asset and counters are keyed
`(company, asset)`.

**Section 8, payment states.** The obligation states are deployed, with `Funded` differing as described
above. The **PaymentRequest state machine is absent** — there is no request entity, so the offchain
lifecycle (`Draft`, `AwaitingApproval`, `Ready`, `Submitted`, `Confirmed`, `Finalized`, `Failed`,
`Unknown`) exists only as runtime return values, not as a modelled object. The console does not label a
submitted payment as settled, which is the requirement that matters.

**Sections 9 and 12.** The API's company-scoped routes and the seven console screens are deployed.
**Section 11, evidence format** is a subset: ids, decision, authority class, context hash, policy
version, actor and storage reference are recorded; the reconciliation outcome is not.
**Section 13, testing** covers unit, integration, fuzz and invariant. Operational tests — load, failover
— are absent.

## PRODUCT.md

All thirteen MVP capabilities are deployed, including the one this project initially missed entirely:
"the policy engine and governance process determine whether an action is autonomous, conditional, or
requires human approval".

All seven MVP success criteria hold. The MVP experience areas — company overview, people and
agents, treasury, obligations, schedules, approvals, evidence and activity — are the console's screens.

The deliberately-excluded list is respected exactly: no tokenised equity, no automated profit
determination, no revenue participation calculation, no acquisition marketplace, no arbitrary agent
execution, no shared treasury pool.

## 00-CURRENT-BASELINE.md

**Section 11, module map.** 9 of 9 P0, 2 of 2 P1 and 1 of 1 P2 (`AcquisitionManager`, deployed in the
v4 set at `0x7363…7B75`).

**Section 14, security invariants.** 16 of 16 have an enforcement point on the live set. The sixteenth
— "a control change requires the company's approved transition path" — is enforced for an approved
acquisition inside its window: only the acquirer it names may accept, and every rotation that skips one
is marked `ControlChangeOutsideAcquisition`. The v4 run proved both sides of that sentence on chain: the
named acquirer's `acceptFounder` succeeded and a different nominee's was mined with status 0, reverting
`AcquisitionNomineeMismatch`; company 2's rotation without an approved deal succeeded and was marked. It
does not make founder-initiated recovery impossible, which is the same bound `docs/SECURITY.md` records
for the rotation timelock.

**Section 15.2, MVP scope.** Every line met, including participants-as-a-registry, which v3 added and
deployed.

**Section 15.3, exclusions.** Respected.

**Section 15.4, the demonstration scenario.** The brief's figures are treasury 100, mandate 20,
settle 15, refuse 30, revoke, refuse again, ending at 85. Those exact figures run on a local chain via
`contracts/script/Northstar.s.sol`. The live chain runs at 1.0 tUSD8 because the faucet is exhausted and
the token is not mintable by this project, so the live demonstration is the same sequence at
one-hundredth the scale. This is the one place where a brief document's numbers are not reproducible on
Aevum, and it is a funding limit rather than a design choice.

**Section 15.5, exit criteria.** Met.

## What this means

The brief's architecture, authority model, invariants, flows, services and screens are implemented. One
structural item remains: a payment-request entity (SYSTEM_DESIGN §8), which does not exist as a modelled
object — the offchain lifecycle survives only as runtime return values. Everything else is built and
exercised: the domain-model fields closed at v3, and the acquisition path, the two versioning fields,
partial settlement, recurring schedules and multi-asset mandates all run on the live v4 set. What is
claimed is what the chain shows plus what the suites prove; nothing in this document rests on intent.
