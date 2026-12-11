# What is designed and not built

Fisc is one vertical slice of a larger design: a **Programmable Company OS**. That design exists as a
written brief — the company as a governed, composable onchain object, with identity and namespace,
governance, participation instruments, obligations, treasury execution, evidence, and controlled
change of control. This page separates what that brief describes from what this repository actually
implements, so nothing designed is read as shipped.

Everything below the line marked **built** is design, not code, unless it is listed above it.

## Built

| Capability | Contract | State |
|---|---|---|
| Permanent company id, bound to one token forever | `CompanyRegistry` | live, tested |
| Soulbound company identity and root handle | `CompanyNFT` | live, tested |
| Per-company module manifest, resolved through the registry | `CompanyRegistry.setManifest` | live, tested |
| One isolated treasury per company, module-only outflow | `CompanyTreasury` | live, tested |
| Atomic company creation: NFT, id, treasury, module, manifest | `CompanyFactory` | live, tested |
| Persistent agent identity, rotatable operator | `AgentIdentity` | live, tested |
| Company-scoped appointment with a dedicated execution key | `AppointmentRegistry` | live, tested |
| Versioned mandate: per-tx, daily and monthly caps, window, lifecycle | `MandateRegistry` | live, tested |
| Obligation lifecycle, settle-once per request id | `ObligationManager` | live, tested |
| Single onchain settlement gate with typed errors | `ExecutionModule` | live, tested |
| Control epoch that invalidates approvals on any authority change | `CompanyRegistry` | live, tested |
| Deterministic policy engine over chain state, with readable denials | `cfo-runtime/` | 182 tests |
| Browser console reading live chain state, running the policy check | `web/` | committed, recorded |
| Emergency halt: revoke latches the company shut | `MandateRegistry` | live, tested |
| **Governance as a module**, with two-step founder rotation that bumps the control epoch | `FounderGovernance` | v2, tested |
| **Three authority classes**: autonomous, conditional, human — decided in the contract, not in a prompt | `MandateRegistry`, `ExecutionModule` | v2, tested |
| **Autonomous spending bounded by payee history**: an agent can repeat a payee, never pay a stranger | `ExecutionModule.paidCount` | v2, tested |
| **Typed participation instruments** with accrued entitlement preserved on termination | `ParticipationRegistry` | v2, tested |
| **Onchain evidence per settlement decision**, including denials, with a forgery guard | `EvidenceRegistry`, `recordDenial` | v2, tested |
| Recipient and category spend caps | `MandateRegistry` | v2, tested |
| Per-company pause | `CompanyRegistry` | v2, tested |
| **Contract controllers**: an EOA or a contract, the verifier chosen by the authority, with no fallback in either direction | `AuthoritySignature`, `ExecutionModule` | v2, tested |
| **Financial indexer** with reorg-safe chunked reads and SQLite projections | `services/` | built, tested |
| **Company API** and evidence service that verifies the commitment on read | `services/` | built, tested |
| **Partial settlement**: `settledAmount` accumulates slice by slice, only the last slice is terminal, over-settlement reverts and cancellation keeps what was paid | `ObligationManager` | built, tested; no dispute states |
| **Recurring obligations**: a schedule materialises one approved obligation per run, inside its own interval, window, run cap and category budget | `ObligationManager`, `Schedule` | built, tested; no pre-cap threshold warnings |
| **Multi-asset mandates**: one mandate covers several assets, each with its own per-tx, daily and monthly caps | `MandateRegistry` | built, tested |
| **Governed acquisition**: propose → due diligence → approve → consideration → reconciliation → freeze → handover, gated in `FounderGovernance.acceptFounder` | `AcquisitionManager` | deployed in v4 and exercised to completion on chain; no consideration escrow, no marketplace |
| **Governance and agent implementation versioning**, committed with each settlement's evidence | `CompanyRegistry`, `AppointmentRegistry` | built, tested |

## Designed, not built

In the order the design brief puts them. Each line names why it is not here.

| Capability | What the design says | Why it is not built |
|---|---|---|
| **Governance topologies** | Founder, multisig, board, role-based and threshold governance behind one replaceable interface | **Partly built.** `FounderGovernance` implements `ICompanyGovernance` and the registry resolves every controller through it, so a multisig, board or threshold topology can be substituted without a caller changing. Those topologies themselves are not written — only the founder one is. |
| **Controller rotation** | A lost governance key should not brick a treasury | **Built, with a timelock.** Three gates: the founder proposes, the proposal matures for `DEFAULT_PROPOSE_DELAY` (2 days), and only then may the nominee accept, before `readyAt + DEFAULT_PROPOSAL_WINDOW` — a 7-day window. Acceptance bumps `controlVersion`, so approvals signed by the old founder go stale (SPEC 8, test 16). The two v4 companies ran with a **60 s / 3600 s** lock so the demo could exercise it; that is a founder transaction (`setRotationTimelock`), not a different contract. |
| **Participation instruments** | Typed equity references, profit participation, revenue participation, compensation, each with terms, acceptance, accrual, amendment, termination | **Built, with one deliberate limit.** `ParticipationRegistry` stores all four kinds with a full lifecycle, and termination preserves accrued entitlement. `services/src/participation/` computes each participant's entitlement for a period into a hash-verified record. Nothing is tokenised and nothing is transferred by the calculation; equity as a sellable claim stays outside this slice because that is a securities question. |
| **Evidence registry** | Onchain commitments for request, policy version, approval, settlement, reconciliation | **Built for settlement and denial.** `EvidenceRegistry` records one commitment per decision, including refusals the module re-derived. Reconciliation commitments are not written. |
| **Scoped read access** | Auditors, investors and workers see a slice, not the whole company | Everything onchain is public. There is no permissioned read layer, and worker identity is a bare address. |
| **SDK, API, MCP** | Typed interfaces for external agents to read and submit requests | **Built** in `sdk/` and specified in `docs/SDK.md`: a typed client over the deployed ABIs, and an MCP server with four read tools and exactly one write (propose an obligation). There is no settlement tool, by design and by test. |
| **Profit and revenue participation calculation** | Adapters that compute a distribution from accounting sources | **Partly built.** The calculation exists and is integer-exact (`services/src/participation/`), but its revenue and profit figures are supplied by the caller and committed by the record hash rather than reconciled against an accounting system. |
| **Seven-screen console** | Overview, people and agents, treasury, obligations, schedules, approvals, activity | **Built.** `web/` reads the live chain, runs the policy check client-side, and needs no build. The wallet layer adds a create-company form; reads work without a wallet. |
| **Fee-on-transfer and blocklist safe accounting** | Correct settlement against tokens that move less than asked | Built and tested. `CompanyTreasury.execute` measures the recipient's delta and the treasury's own, reverting `TransferShortfall` when the payee would receive less than the obligation and `TransferOverdraw` when the treasury would lose more than the caps charged; either revert unwinds the whole settlement. A blocklisted address makes the token revert, with the same effect. Rebasing tokens remain unhandled. |
| **An independent audit** | Before anyone points this at money that matters | Not done. Tests and an internal review are not an audit. |

## v4 shipped, and what it proved

The live set since 2026-12-10 is v4: twelve modules including `AcquisitionManager`, deployed in 20
transactions across blocks 5365480–5365481 and exercised the same night. Addresses and hashes in
[`deployments/aevum-testnet-v4.json`](../deployments/aevum-testnet-v4.json).

What the run established, each with a receipt:

- **Partial settlement.** A 0.20 obligation under a 0.05 per-transaction cap settled in four slices;
  `remainingOf(1)` is `0` and the treasury is empty. The over-slice attempt is what the cap refuses.
- **Recurring schedules.** A schedule materialised an obligation for a run and moved nothing by itself.
- **The acquisition gate, both directions.** A nominee the approval did not name was mined with status
  0, reverting `AcquisitionNomineeMismatch`; the named acquirer's acceptance succeeded; `complete()`
  closed the proposal at phase `Completed`.
- **Recovery rotation.** Company 2 rotated its controller without an approved acquisition, and the
  rotation is marked `ControlChangeOutsideAcquisition`.
- **Onboarding.** Three companies (all named Kestrel Works) were created through the console's own
  create-company form on `main`: wallet connect, mint the soulbound identity, deploy the treasury and
  module, write the manifest. They are still empty because `tUSD8` has no public mint, so funding is a
  transfer from a wallet that already holds the token, not a step the owner can complete.

The indexer folds settlement, acquisition, schedule and governance-version events; a clean index of the
recorded v4 run is 97 events with zero unrecognised.

## v3 shipped

The v3 build that closes the SPEC domain-model gaps is deployed on Aevum and has run its scenario
onchain. Fifteen contracts, five evidence records, two settlements and three refusals. Addresses and
steps in [`deployments/aevum-testnet-v3.json`](../deployments/aevum-testnet-v3.json).

The eight clauses it closed: 4.4 participants, 4.9 `dueDate`/`termsHash`/`settledAmount`, 4.7 appointment
id/expiry/mandate link/status, 5.1 company lifecycle enum, 5.6 `Funded`, 4.8 allowed-recipient rules,
4.12 evidence actor/retention. 4.1 (`bytes32` id) stays a documented deviation.

The deployment history is in [`V3-ATTEMPT.md`](V3-ATTEMPT.md). It is worth keeping because the four
tooling defects it records are properties of this chain, not of that attempt: the deploy script had no
budget check, underfunded transactions wedged a nonce, the RPC times out on reads and writes, and a
broadcast log can report a failure for a transaction that mines minutes later.

## Known defects, found by testing rather than by users

| Defect | Effect | Fix |
|---|---|---|
| A payee the company has never paid cannot be paid an amount **inside** the autonomous band | The class says the agent signs alone; the payee rule says only an established payee may be paid that way, so neither key succeeds and the payment reverts whichever signature it carries. A company with a 100 tUSD8 band cannot pay a new contractor 50 tUSD8 at all. Pinned by `test_a_new_payee_cannot_be_paid_inside_the_autonomous_band`. | Demote to Conditional when the class is Autonomous and the payee is unknown, instead of reverting. The security property is unchanged — an agent alone still cannot pay a stranger. Needs a redeploy, so it is deferred rather than dropped. |
| `recordDenial` reports the outer `MandateRefused(bytes4)` | The denial's recorded reason is a wrapper selector, not the gate that fired. | Call `previewConsume` for the inner reason; the console and the API must do that rather than render the wrapper. |

## The next three, in order

1. **Funding a new company.** The create-company form and agent appointment are on `main`; what is
   missing is a way for a new company's owner to fund its treasury, because `tUSD8` has no public mint.
   Funding is a transfer from a wallet that already holds the token.
2. **A consideration rail.** `recordConsideration` records an asset, an amount, an escrowed flag and a
   hash of the funding reference; nothing moves the money. An escrow contract is the missing half.
3. **A governance topology that shares the seat.** `FounderGovernance` implements the single-founder
   topology behind `ICompanyGovernance`: one controller, no board, no vote, no threshold. Rotation moves
   that seat and timelocks the move (2 days to mature, then a 7-day window to accept); it does not share it. A
   multisig or board topology is a new implementation of the interface, not a change to the caller.

## One thing that should not be built first

A dashboard. The interesting property here is that the contract refuses things, not that a page can
draw a treasury balance. Any roadmap that starts with interface work is solving the wrong problem.

## Conformance

[`ALIGNMENT.md`](ALIGNMENT.md) checks this build against every normative statement in the six
brief documents and separates what is deployed, what is code-only, and what is absent.
