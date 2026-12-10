# The acquisition path

`contracts/src/AcquisitionManager.sol` is the P2 module the baseline names in §10 and the
architecture names in §3.13 and §7.4. It exists because one of the sixteen security invariants cannot
hold without it:

> A control change requires the company's approved transition path.

Everything below is verifiable from `contracts/test/Acquisition.t.sol` (17 tests) and
`contracts/src/AcquisitionManager.sol`.

## The state machine

```
Active
  └─ propose ─────────────→ Proposed ─── grantDueDiligence ──→ DueDiligence
        │                        │
        └────────────────────────┴─ approve ─→ Approved ─ recordConsideration ─→ SettlementPending
                                                        │
                                            reconcile ──┴─→ Reconciled
                                                              │
                                              freezeAuthorities (no live appointment)
                                                              │
                                        FounderGovernance: proposeFounder → acceptFounder
                                                              │  (bumps controlVersion)
                                              successor revises the mandate
                                                              │
                                                          complete ─→ Completed → Active
```

Any pre-handover state can leave to `Rejected` or `Cancelled`; the proposal also expires, and an
expired proposal can be approved by nobody and executed by nobody. One proposal per company at a
time, and a terminal state releases the slot.

## Three things this module does not do, stated plainly

**It does not move control.** `CompanyRegistry.controllerOf` delegates to the governance module and
`bumpControlVersion` is restricted to registered mutators. The only path that changes a controller is
`FounderGovernance.proposeFounder` → `acceptFounder`, a two-signature handover that already advances
the control epoch. The manager cannot cause it, and `complete()` is best understood as the audit that
the handover happened as approved. `isTransferAuthorized(companyId, nominee)` is the predicate the
governance module would consult in `acceptFounder` to make the acquisition the *only* accepted
transition. That is a one-line dependency in a file this thread was told not to touch; until it
lands, a plain founder rotation remains a second control-change path. This is the module's single
real seam and it is recorded here rather than papered over.

**The Company NFT does not move.** `CompanyNFT` is soulbound and refuses every transfer. The token is
identity; the controller of record is authority. An acquisition changes the second, never the first.
There is no marketplace sale, no tokenised equity and no implied legal transfer of an incorporated
company (baseline §10).

**A due-diligence grant is an attestation, not a cryptogram.** Chain state is public and no contract
can hide it. A grant records *who* the controller permitted to read *which* named scope, until *when*,
and whether it was withdrawn. Offchain readers and indexers are expected to honour it. Nothing here
enforces it, and the module must never be described as providing confidentiality.

## Authority rotation: revoke appointments, require re-appointment

After the handover, the seller's appointments and mandate must not survive silently. The policy is:

1. **Every appointment is revoked before the handover.** `freezeAuthorities` refuses while any
   appointed agent is live, so the freeze is a check the controller cannot fake. `ExecutionModule`
   gates every submission on `appointments.agentOfKey`, so once the appointments are dead no key from
   the previous period can submit anything, whatever mandate is still on record.
2. **The successor re-charters rather than inherits.** `complete` requires the current mandate to
   have been issued at an epoch later than the approval epoch — the buyer must `revise` it under its
   own authority. A mandate that predates the acquisition cannot be used to complete it.
3. **The mandate is not revoked.** `MandateRegistry.revoke` is a permanent `CompanyHalted` latch: it
   would leave the successor unable to issue or revise a mandate at all. Revoking the mandate is the
   right move for a distressed company and the wrong move for a sale. Appointments are the correct
   lever because they are per-key, revocable and cheap to re-issue.

Why re-appointment rather than carry-forward: a carried appointment is authority the seller granted,
exercised against the buyer's treasury. The buyer never chose that key. Making re-appointment a hard
gate turns "the successor should review the keys" from advice into a precondition.

## Obligation reconciliation

`reconcile` hashes the company's open obligations — `Proposed`, `Approved` and `Funded` — in
ascending id order, including beneficiary, asset, amount, settled amount, status, request id, terms
hash and creation time. Requirement ids are not part of the hash because the ids are dense per
company and the set is what matters.

`openObligationsHash(companyId)` is a public view, so anyone can recompute the commitment and compare
it to what `AcquisitionCompleted` recorded. `complete` recomputes it: if the set moved after the
snapshot it reverts `ReconciliationDrift` instead of attesting to a stale set. The remedy is for the
successor to `reconcile` again under its own control and then complete, which is why `reconcile`
accepts the `Reconciled` phase.

Reconciliation also names the inherited mandate (id and version) and the number of appointments that
existed, so the successor's record says what they inherited, not only what they owe.

## What this does not cover

- No consideration escrow contract or payment rail. `recordConsideration` records the commitment —
  asset, amount, escrowed flag and a hash of the funding reference — and the asset and amount must
  match the proposal's terms. Moving the money is out of scope.
- No partial acquisitions, no bid competition, no auction.
- No statutory anything. The onchain record is evidence of an authorised handover, not a share
  transfer agreement.

## Deployment

`SystemBootstrap` deploys the module after the factory and it needs no wiring call. `DeployV3` was
changed accordingly: `SLOTS` 11 → 12, an explicit `FACTORY_SLOT = 10`, and the acquisition address in
the checkpoint, the report and the verification step. Appending rather than inserting keeps every
slot of an existing eleven-slot set at the same nonce, so a resume deploys one more contract instead
of re-reading the set as a different one. `script/rehearse-deploy-v3.sh` proves that on a throwaway
Shanghai anvil: fresh deploy, idempotent re-run, anchor recovery without the checkpoint, and resume
from seven modules.
