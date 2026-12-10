# Programmable Company OS

## System Architecture

**Status:** Working architecture  
**Version:** 0.2-draft

---

## Foundational architecture invariant: Company NFT as root namespace

The Company NFT is the company's **unique identity, canonical container handle, and root namespace**. The token ID resolves to a permanent `companyId` and the canonical container record. That record is the composition root for the company's module manifest, configuration, versions, and control state.

Every company-scoped contract and service MUST bind to the same permanent company namespace. A module may have its own address, storage, implementation, and lifecycle, but it must register against the root and validate the expected `companyId`/container on every privileged cross-module operation. The API, indexer, and UI must resolve module addresses from the root manifest, not from independently maintained configuration that can drift.

**MVP topology:** CompanyFactory creates the NFT, permanent company ID, root container record, and initial module manifest as one logical initialization. The NFT/registry may implement the root record directly. Treasury, governance, execution, and other modules remain specialized contracts.

**Complete topology:** the root supports governed module registration, versioning, migration, deprecation, and historical manifest snapshots. A separate CompanyContainer contract is optional; if introduced, the registry/NFT remains the canonical identity resolver and the separate contract is a subordinate implementation, not a competing root. Optional token-bound accounts must route sensitive actions through the same governance and execution controls.

## 1. Architecture objectives

The architecture must support a company as a stable, modular operating aggregate while preserving strict separation between identity, governance, delegated authority, obligations, treasury assets, and evidence.

The system must be composable without making execution paths ambiguous. A company should be able to add or evolve modules while preserving a permanent company identity and a clear module/version history.

## 2. Architecture at a glance

```text
                         ┌──────────────────────────────┐
                         │          Client UI           │
                         │ Company / People / Finance   │
                         │ CFO / Approvals / Evidence    │
                         └──────────────┬───────────────┘
                                        │
                         ┌──────────────▼───────────────┐
                         │           Company API        │
                         │ auth, reads, typed requests  │
                         └───────┬──────────────┬───────┘
                                 │              │
                     ┌───────────▼───┐   ┌──────▼─────────┐
                     │ Operational DB│   │ CFO Runtime    │
                     │ projections   │   │ reasoning      │
                     └──────▲────────┘   └──────┬─────────┘
                            │                   │ proposals
                     ┌──────┴────────┐   ┌──────▼─────────┐
                     │ Chain Indexer │   │ Policy Engine  │
                     │ events/state  │   │ deterministic  │
                     └──────▲────────┘   └──────┬─────────┘
                            │                   │ approved request
                            │              ┌────▼──────────┐
                            │              │ Evidence      │
                            │              │ Service       │
                            │              └────┬──────────┘
                            │                   │
                     ┌──────┴───────────────────▼─────────┐
                     │       Transaction Executor         │
                     │ idempotency, nonce, simulation     │
                     └────────────────┬───────────────────┘
                                      │
                         ┌────────────▼───────────────────┐
                         │          Smart Contracts        │
                         │                                 │
                         │ CompanyNFT / CompanyRegistry  │
                         │   (per-token container record) │
                         │        │                       │
                         │        │      Governance         │
                         │        │      Treasury           │
                         │        │      ExecutionModule    │
                         │        │      Agent/Appointment  │
                         │        │      Mandate Registry   │
                         │        │      Obligations        │
                         │        │      Participation      │
                         │        └──── Evidence/Acquisition│
                         └─────────────────────────────────┘
```

The diagram is a logical architecture. The first implementation may combine API, indexer, evidence, and transaction-executor responsibilities in fewer deployable services.

## 3. Onchain architecture

### 3.1 CompanyFactory

Creates and initializes a company deployment. It should assign a permanent company ID, mint/associate the Company NFT, initialize the per-token container record and module manifest in the CompanyNFT/CompanyRegistry, create the Treasury and other required modules, initialize governance, and emit a complete creation event. A separate CompanyContainer contract is optional.

Initialization should be atomic or use a factory-controlled setup phase that cannot be hijacked.

### 3.2 CompanyRegistry

Canonical index of `companyId`, Company NFT, container, governance, Treasury, execution module, current controller policy, status, and `controlVersion`.

It resolves the company's module manifest and authorizes the controlled change-of-control transition.

### 3.3 CompanyNFT

ERC-721-compatible identity token with ordinary transfer and approval-based transfer paths disabled. The authorized registry/acquisition route is the only way to complete a control transition.

The token should carry minimal metadata. The canonical company state belongs in the tokenId-keyed container record and specialized modules, not in a large mutable token URI document.

### 3.4 Company Container (logical aggregate)

The Company Container is the per-company composition root. It stores or resolves module addresses, module keys, version numbers, status, and control configuration. It should provide stable module resolution and reject execution against unrecognized or missing modules.

**It does not have to be a separate contract.** For the MVP, the CompanyNFT/CompanyRegistry contract can store a per-token company record and module manifest. A separate `CompanyContainer` contract is warranted only when independent per-company execution logic, extensibility, or isolation justifies the extra contract and call boundary. Do not maintain two competing sources of truth for the same company configuration.

The container is not a universal storage bucket. It coordinates modules and establishes the company boundary.

### 3.5 CompanyGovernance

Controls configuration changes, appointments, mandate changes, reserved action approval, pausing, upgrades (where applicable), and acquisition transitions.

For MVP, a single founder/controller policy can implement the interface. The module boundary must permit later multi-signature or threshold governance.

### 3.6 CompanyTreasury

One isolated Treasury instance per company. Holds supported assets and exposes only authorized payment execution. It must not accept arbitrary agent calls.

### 3.7 ExecutionModule

The mandatory execution gate for agent-initiated Treasury actions. It validates appointment, mandate, policy-relevant fields, spending counters, approval, nonce, deadline, company status, and `controlVersion` before calling the Treasury.

The Treasury should also enforce that calls originate from the authorized ExecutionModule or governance path. This creates defense in depth.

### 3.8 AgentIdentity

Persistent global agent identity registry/token. It records identity metadata and operator association. It does not grant company permissions.

### 3.9 AppointmentRegistry and MandateRegistry

Company-scoped appointment and versioned mandate state. Each appointment binds one agent identity to one company and one execution key. Mandates define the specific permissions and limits.

### 3.10 ObligationManager

Stores obligations and their lifecycle. An obligation cannot transfer funds simply because it exists. A separate request must pass the execution gate.

### 3.11 ParticipationRegistry

Stores typed participation instruments and status. It may store hashes and references for detailed private terms. Compensation is the MVP-relevant instrument; profit/revenue calculations require external accounting evidence.

### 3.12 EvidenceRegistry

Optional onchain commitments/roots and event references. Detailed context should remain offchain and permissioned where sensitive.

### 3.13 AcquisitionManager

Later module coordinating proposals, approvals, conditions, consideration, obligation reconciliation, control transition, and authority rotation.

## 4. NFT/container/account topology

The recommended topology separates three related but distinct objects:

```text
Company NFT / Registry
    │ tokenId identifies company and stores/resolves
    ▼
Company Container record (logical; separate contract optional)
    │ composes/resolves
    ├── Governance
    ├── Treasury
    ├── ExecutionModule
    ├── Appointment + Mandate Registry
    ├── Obligation Manager
    ├── Participation Registry
    └── Evidence / Acquisition modules

Optional:
Company NFT ── associated token-bound account
                    │
                    └── asset association / controlled interactions
```

A token-bound account can be useful when the company identity should hold assets or interact with other contracts as an account. It must not provide arbitrary unrestricted Treasury execution. The account should either have a constrained execution implementation or route company financial actions through the same ExecutionModule and governance policies.

ERC-6551's default conceptual model ties account control to the current NFT holder. Since Company NFT holder changes are governed, this may be compatible, but only if transfer approvals and alternate token-control paths are fully constrained and the account's execution logic is carefully restricted.

## 5. Data placement

| Data | Preferred location | Reason |
|---|---|---|
| Company ID and module addresses | Onchain registry/container | Canonical resolution |
| NFT identity metadata | Minimal onchain fields / URI | Discoverability, not full company records |
| Governance configuration | Onchain | Enforceable authority |
| Treasury balances | Token contracts / onchain state | Settlement source of truth |
| Appointment and mandate state | Onchain | Execution enforcement |
| Spending counters/nonces | Onchain | Anti-bypass enforcement |
| Obligation core fields | Onchain or hybrid by sensitivity | Lifecycle and payment integrity |
| Full invoice/contract documents | Encrypted offchain | Privacy and storage practicality |
| AI context and detailed reasoning | Offchain with hash/retention policy | Sensitive, large, and potentially untrusted |
| Policy versions | Versioned offchain artifact + hash/reference | Reproducibility |
| Approval | Onchain signature/record | Exact authorization |
| Settlement event | Onchain | Verifiable execution |
| Evidence narrative | Offchain; critical commitments onchain | Rich audit trail without publishing private data |
| Participation terms | Hybrid | Public enforceable terms where appropriate, private documents where required |

## 6. Offchain services

### 6.1 Company API

Authentication, company-scoped authorization, reads, typed command creation, and orchestration. The API must not be the only enforcement point for Treasury authorization.

### 6.2 Financial indexer

Consumes company, Treasury, appointment, mandate, obligation, approval, and settlement events. Maintains projections and handles retries, reorgs, finality thresholds, and reconciliation.

### 6.3 CFO runtime

Reads authorized company context, reasons over obligations and financial state, and creates typed proposals. It does not own the final execution authority.

### 6.4 Policy engine

Deterministic evaluation of business rules and action classes. It evaluates recipient restrictions, budget categories, thresholds, recurring rules, and approval requirements. The contract still enforces critical constraints.

### 6.5 Obligation engine

Creates/reconciles obligations from compensation instruments, invoices, recurring commitments, or approved business events. The engine cannot settle funds without the execution path.

### 6.6 Transaction executor

Builds, simulates, signs/submits, and tracks transactions. It must use idempotency keys, handle nonce contention, estimate fees, and reconcile unknown status. Its key must not have broader authority than the contract permits.

### 6.7 Evidence service

Maintains rich records and references for request, recommendation, policy checks, approvals, transaction submission, settlement, and reconciliation. Sensitive content requires access control and retention rules.

### 6.8 Operational database

PostgreSQL is a reasonable MVP default for relational projections, user-facing queries, job state, and evidence metadata. Onchain state remains authoritative for contract-enforced permissions and settlement.

## 7. Primary flows

### 7.1 Company creation

`Client → Company API → Factory → CompanyNFT/CompanyRegistry container record + Governance + Treasury + ExecutionModule → events → Indexer → UI`. A separate CompanyContainer contract may be added only if justified.

### 7.2 CFO payment

`Obligation → CFO runtime → typed payment proposal → Policy Engine → optional human approval → Transaction Executor → ExecutionModule → MandateRegistry/AppointmentRegistry → Treasury → settlement event → Indexer/Evidence`.

### 7.3 Revocation

`Founder/Governance → revoke appointment or mandate → onchain state update → subsequent execution fails → indexer updates UI/evidence`.

Revocation should not wait for an offchain worker or cache invalidation.

### 7.4 Change of control

`Acquisition proposal → due diligence permissions → governance approval → consideration/conditions → obligation reconciliation → registry-mediated control update → controlVersion++ → revoke/rotate old authorities → new governance and appointments`.

## 8. Contract interaction rules

- All Treasury outflows must pass through Governance or ExecutionModule.
- Agent execution keys must not be Treasury owners or unrestricted operators.
- Company IDs must be checked at every cross-module call.
- Mandate and appointment checks must be performed at execution time, not only at request creation.
- Every request must be idempotent and nonce-protected.
- Every approval must bind to exact transaction parameters and current control/mandate versions.
- Every module call must fail closed when the container manifest is invalid or stale.
- Module upgrades must be governed and recorded.

## 9. Upgrade and versioning model

The architecture needs versioning at several levels:

- Company `controlVersion`: changes on control transition.
- Container manifest version: changes when module references change.
- Mandate version: changes when delegated authority changes.
- Governance version: changes when decision rules change.
- Policy version: changes when offchain deterministic policy changes.
- Agent implementation version: identifies the agent software/configuration used.

Approvals should be invalidated by relevant version changes. Avoid one global version that invalidates unrelated state, but bind each authorization to every version that materially affects it.

For MVP, minimize upgradeability. If clones/proxies are used, implementation addresses and upgrade authorities must be explicit and tested. A minimal proxy is not inherently safe if its implementation can be silently replaced by a privileged actor.

## 10. Security architecture

### Authority layers

1. Company governance authorizes configuration and reserved decisions.
2. Appointment binds an agent identity to a company.
3. Mandate defines allowed delegated operations.
4. Policy engine evaluates deterministic business constraints.
5. ExecutionModule enforces onchain limits and approval binding.
6. Treasury performs asset transfer.

No layer should be treated as a replacement for the next.

### Required protections

- Restricted Company NFT transfer and no approval bypass.
- Isolated per-company Treasury.
- Least-privilege execution key.
- Onchain mandate checks and spend counters.
- Typed approval and replay protection.
- Revocation and emergency pause.
- Control-version invalidation.
- Reentrancy protection and safe ERC-20 transfer handling.
- Balance and settlement accounting.
- Governed module upgrades.
- Indexer reconciliation and reorg handling.
- Offchain record encryption/access control.

## 11. MVP deployment topology

Keep the MVP small:

- One EVM test network.
- Foundry contracts.
- One web application.
- One API/modular backend.
- One indexer/worker process.
- One PostgreSQL database.
- One AI CFO runtime integration.
- One deterministic policy module.
- One transaction executor.

Some logical services can share a process. Preserve module boundaries in code and schemas without prematurely operating many microservices.

## 12. MVP architecture acceptance criteria

- Two independent company deployments or isolated company instances.
- Company NFT resolves to the correct per-token company/container record.
- The company root resolves the correct module manifest.
- Each company has a distinct Treasury.
- Only governance/ExecutionModule can execute outflows.
- A valid appointment and mandate permit an in-scope action.
- Wrong company, wrong agent, expired/revoked mandate, limit breach, stale approval, and replay fail.
- Obligation is settled once.
- Events reconstruct the action and settlement chain.

## 13. Full architecture evolution

The complete architecture adds:

- Governance adapters for founder, multisig, board, and threshold systems.
- Multiple agent roles and company appointments.
- Scoped read access for workers, auditors, investors, and counterparties.
- Typed compensation and participation modules.
- Accounting and payroll adapters.
- Recurring obligations and budget controls.
- Advanced evidence and audit export.
- Acquisition and company succession manager.
- Token-bound account integration where useful.
- SDK, API, and agent/MCP interfaces.
- Cross-company transactions with explicitly independent authorization.
- Production monitoring, recovery, security operations, and audited deployment patterns.

## 14. Architecture decisions requiring validation

- Exact target chain and supported token semantics.
- Factory clone vs dedicated deployments.
- ERC-6551 availability and canonical registry/implementation support on target chain.
- Whether TBA is needed for the first use case or should remain optional.
- Treasury custody/execution model and recovery design.
- Governance and upgrade topology.
- Privacy-preserving identity and document references.
- Accounting truth source and legal instrument interpretation.
