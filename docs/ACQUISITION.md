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
`FounderGovernance.proposeFounder` → `acceptFounder`, a timelocked two-signature handover that already
advances the control epoch. The manager cannot cause it, and `complete()` is the audit that the
handover happened as approved.

The governance module now consults the manager at acceptance, through
`AcquisitionManager.approvedAcquirerOf(companyId)`:

| State of the acquisition | `acceptFounder` |
|---|---|
| Approved (or later pre-completion phase), controller still the seller | only the named acquirer may accept; any other nominee reverts `AcquisitionNomineeMismatch` |
| Pending but not approved | recovery rotation is allowed and marked, and the acquirer gains nothing |
| None | recovery rotation is allowed and marked |
| Control already moved to the acquirer | a later rotation is a recovery again, and marked |

The one dead end the gate creates is bounded and intentional. While an approved deal is live, a
compromised seller key must not be able to hand control to a third party and strand an acquirer who may
already have escrowed consideration — so the seller cannot rotate around the deal. The gate ends at the
proposal's expiry, because `approvedAcquirerOf` answers zero once the deal has expired, so a seller who
lost their key is delayed by the deal's expiry rather than blocked forever. Both ends are pinned by
`test_approved_acquisition_blocks_rotation_until_it_expires`.

The gate is deliberately conditional. Demanding an approved acquisition on every rotation would mean
a founder who lost a key could never recover the company — the exact failure two-step rotation exists
to prevent — and it would buy no security, because a compromised founder key can already approve an
acquisition as the founder. Every rotation that does not pass through an approved acquisition emits
`ControlChangeOutsideAcquisition`, so an auditor reading a `ControlVersionBumped` can always tell
which kind of control change it was.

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
- **The acquisition manager is not in the per-company module manifest.** It is one global module, like
  `FounderGovernance` and `EvidenceRegistry`, and adding it to `ModuleManifest` would have forced a
  `CompanyFactory` constructor change and a ripple through the deploy tests. The consequence is
  concrete: a console cannot resolve the acquisition manager from `manifestOf(companyId)`. It must read
  it from the factory's deployment (`SystemBootstrap.Set.acquisition`, the `DeployV3` checkpoint and
  report, or `FounderGovernance.acquisition()`), and treat it as a platform-wide address rather than a
  per-company one. If a surface ever needs per-company resolution, that is the field to add.

## Deployment

`SystemBootstrap` deploys the module after the factory, then binds it into governance
(`FounderGovernance.bindAcquisition`, once, deployer-only). `DeployV3` was changed accordingly:
`SLOTS` 11 → 12, an explicit `FACTORY_SLOT = 10`, one more wiring transaction, and the acquisition
address in the checkpoint, the report and the verification step. Appending rather than inserting keeps every
slot of an existing eleven-slot set at the same nonce, so a resume deploys one more contract instead
of re-reading the set as a different one. `script/rehearse-deploy-v3.sh` proves that on a throwaway
Shanghai anvil: fresh deploy, idempotent re-run, anchor recovery without the checkpoint, and resume
from seven modules.
