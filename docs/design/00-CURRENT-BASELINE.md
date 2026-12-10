# Programmable Company OS

## Current Architecture Baseline

**Document status:** Consolidated working baseline  
**Version:** 0.2-draft  
**Purpose:** Preserve the complete architecture and product decisions established so far. This is a design baseline, not an audited implementation specification or legal opinion.

---

## Foundational architectural declaration: Company NFT as identity, container handle, and root namespace

**This is a foundational invariant of Programmable Company OS.** The Company NFT is the company's unique onchain identity, its canonical container handle, and the root namespace for its programmable operating environment. It is not merely a collectible, membership badge, or pointer to an unrelated company record.

The Company NFT's stable token identity resolves to one permanent `companyId` and the company's canonical container record. That root record exposes or resolves the authoritative module manifest, configuration, version information, and control state for the company. All company-scoped resources and modules MUST be associated with, addressable through, and authorization-scoped to that company namespace. This includes governance, treasury, execution, people and participation, agent appointments and mandates, obligations, evidence, and future modules.

The namespace is a logical and security boundary, not a requirement to place every module or every byte of state in one contract. Specialized modules may use separate contracts and storage, but they MUST resolve back to the same canonical company root and MUST enforce the relevant `companyId`/container scope. The NFT/registry record is the canonical composition root; a separate `CompanyContainer` contract is optional and MUST NOT introduce a competing source of truth.

**MVP requirement:** the Company NFT and registry establish the canonical root record and module manifest at company creation. The application, indexer, and contracts resolve company resources from that root. The MVP may keep the root record in the NFT/registry contract and deploy specialized modules separately.

**Complete-product requirement:** the same root namespace supports versioned module registration, module replacement or extension, permissioned discovery, company-scoped data and event indexing, controlled upgrades, and governed change of control without changing the company's permanent identity. Historical records remain associated with the same company namespace across control changes.

This declaration does not make the NFT holder an unrestricted administrator, prove legal ownership, or turn the NFT into equity. Ownership/control transitions remain governed; treasury and module actions remain subject to their own authorization rules. A token-bound account is optional and cannot bypass those rules.

## 1. Product definition

Programmable Company OS is an operating environment for creating and operating programmable companies. It gives a company a durable onchain identity, a composable set of operating modules, isolated financial infrastructure, explicit governance, worker and economic-participation records, and delegated financial intelligence through an AI CFO.

The product is not simply an NFT collection, treasury dashboard, multisig, payroll app, DAO framework, or autonomous agent. It connects those capabilities through one company-level operating model.

The core product proposition is:

> Create a company whose identity, authority, obligations, economic participation, treasury operations, and delegated agents are represented as explicit, inspectable, and enforceable system objects.

The system should make a programmable company easier to establish, operate, audit, delegate, and eventually transfer under controlled conditions.

### Core product relationship

**Company → Company Container → people and agents → mandates and economic instruments → obligations → approvals → treasury execution → evidence.**

The Company Container is the logical aggregate that connects the company's modules. The Company NFT is the company's unique onchain identity and root handle, and it can also be the container's canonical onchain representation. A separate `CompanyContainer` contract is optional: for the MVP, the CompanyNFT/CompanyRegistry contract may store the per-token company record and module manifest, while the specialized modules remain separate. The token's `ownerOf` value must not silently replace the company's governance, legal ownership, or treasury authorization model.

## 2. Foundational design principles

1. **Separate identity from authority.** A company identity does not automatically confer unrestricted control over every company resource.
2. **Separate legal ownership from onchain control.** Onchain controller status is an operational permission, not proof that legal ownership of an incorporated entity has changed.
3. **Separate participants from instruments.** A worker is a person or organization. Equity, profit participation, revenue participation, and compensation are distinct instruments held by that participant.
4. **Separate agent identity from company appointment.** An agent may have one persistent identity and multiple company-specific appointments, each with a separate mandate.
5. **Separate recommendations from authorization.** The AI CFO may interpret and propose. Deterministic policies and contracts decide whether execution is permitted.
6. **Separate obligations from payment requests.** An obligation records what the company owes. It does not, by itself, authorize a treasury transfer.
7. **Isolate company treasuries.** Each company has its own treasury boundary. No shared pooled treasury in the base architecture.
8. **Preserve evidence and history.** Revocation, termination, amendments, control changes, and settlements must not erase prior records or accrued rights.
9. **Compose modules without collapsing their responsibilities.** A single company container may coordinate separate modules for governance, treasury, appointments, participation, obligations, and evidence.
10. **Enforce critical permissions at the execution boundary.** A backend policy check is useful, but it is not sufficient if a compromised executor can bypass it.

## 3. The Company Container and Company NFT

### 3.1 Company Container

The Company Container is the logical and onchain root object for one company. It provides a stable company identifier and a manifest of the company's active modules, versions, configuration, and control state. It does not have to be a separate deployed contract. In the simplest implementation, the Company NFT/CompanyRegistry stores a per-token container record and module manifest; a separate container contract is justified only if independent per-company execution logic or isolation warrants the extra deployment and call boundary.

The container can reference or coordinate:

- Company NFT and permanent `companyId`.
- Governance module and governance configuration.
- Isolated company treasury.
- Execution module and policy enforcement.
- Participant and participation registry.
- Agent appointment and mandate registry.
- Obligation manager.
- Evidence registry or evidence-root commitment.
- Acquisition and change-of-control manager.
- Module versions, pause state, and `controlVersion`.

The container should not become a giant contract containing every business process. It is a composition root and authoritative reference point. State and execution should remain in the modules responsible for them.

### 3.2 Company NFT

The Company NFT is a unique public identity and handle for a company container. It should make the company discoverable and give wallets, indexers, explorers, and applications a stable onchain reference.

The token may:

- Represent the company's unique identity.
- Act as the canonical root/container record, or resolve to a separate Company Container implementation.
- Expose minimal metadata and a pointer to the company manifest.
- Be associated with a token-bound account when useful.
- Participate in a controlled change-of-control process.

The token must not, by itself, be interpreted as:

- Proof of legal incorporation or statutory ownership.
- A freely transferable equity share.
- A blanket authorization to withdraw company funds.
- A substitute for worker contracts or participation terms.
- A substitute for governance rules.
- A reason to make every company record public.

### 3.3 Can the NFT itself be a container?

Yes, at the architectural level. The NFT can be the company's public container identity and the root handle through which the application resolves its complete operating environment. ERC-721 itself is a token ownership and transfer interface; it does not define a complete programmable-company data model or account. A practical implementation can store the container record and module manifest directly in the NFT/registry contract, with an optional separate CompanyContainer contract and optional NFT-bound account.

ERC-6551 is a relevant design pattern: it associates smart-contract accounts with NFTs, allowing the NFT to own assets and interact with applications. However, a token-bound account normally grants control to the current NFT holder. That behavior must be constrained for this product because Company NFT transfer is governed and treasury execution must remain mandate-bound. A Company Container or token-bound account must not create a bypass around governance or the execution module.

**Recommended model:** Treat the Company NFT as the company's root identity and container handle. The container may be implemented directly as per-token state in the NFT/registry contract for the MVP, with dedicated modules enforcing governance, treasury, and delegated execution. A separate CompanyContainer contract is optional, not a mandatory second identity object. A token-bound account is another optional association for asset custody and contract interaction, subject to the same execution controls.

## 4. Domain model

### 4.1 Company

The company is the operating entity represented in the system. It has a permanent `companyId`, current status, governance configuration, container reference, treasury, participants, appointments, obligations, and evidence history.

### 4.2 Company Container

The company's composition root, canonical module manifest, and versioned control/configuration boundary.

### 4.3 Company NFT

The unique token associated with a company. It is not a legal share certificate by default.

### 4.4 Governance

The decision system that determines who may create or change company configuration, appoint agents, approve reserved actions, pause operations, and authorize a change of control.

### 4.5 Participant

A person or organization associated with the company. A participant may be a founder, worker, contractor, advisor, investor, vendor, or other counterparty. The participant record is not itself an economic right.

### 4.6 Participation instrument

A separate record defining an economic or governance-related relationship with a participant. Supported instrument families:

- Equity reference.
- Profit participation.
- Revenue participation.
- Compensation.

### 4.7 Agent identity

A persistent identity for an AI agent or agent service. It records identity, operator association, implementation references, capability claims, and version/history information. It does not automatically carry company-specific financial authority.

### 4.8 Appointment

A company-specific association between an agent identity and a company. One agent identity may have multiple appointments, with isolated mandate and execution key per company.

### 4.9 Mandate

The explicit, versioned authority granted to an appointment. It constrains operations, assets, recipients, transaction values, cumulative spend, validity, and approval requirements.

### 4.10 Treasury

An isolated financial execution boundary for one company. It receives and holds supported assets and permits transfers only through authorized governance or an enforced execution path.

### 4.11 Obligation

A record of an amount or performance the company owes to a beneficiary. The obligation is distinct from its payment request and settlement.

### 4.12 Approval

A typed, scoped authorization for a specific action. A high-value payment approval should bind the company, control version, treasury, beneficiary, asset, amount, obligation, nonce, expiry, and mandate version.

### 4.13 Evidence

A structured record of what was requested, who or what proposed it, which policy version evaluated it, which human approved it if required, what transaction was submitted, and what actually settled.

### 4.14 Acquisition

A governed change-of-control process. It coordinates approvals, due diligence, consideration, outstanding obligations, authority rotation, and the final controlled update of the company's controller/Company NFT association.

## 5. Economic participation architecture

The platform should not create one generic "ownership" instrument. Different economic relationships carry different rights and calculation rules.

### 5.1 Equity

Equity represents ownership rights as defined by the applicable legal and corporate framework. For v1, use a reference registry linked to an external legal cap table rather than claiming that a generic onchain token is automatically legally recognized equity.

Possible fields include share class, quantity, percentage, voting rights, vesting, transfer restrictions, distribution rights, legal document references, and effective dates.

### 5.2 Profit participation

A contractual right to a defined percentage or formula over a defined distributable profit pool and accounting period. The terms must specify accounting source, deductions, reserves, adjustments, approvals, payment schedule, and treatment of losses or restatements.

A smart contract cannot independently determine real-world accounting profit. The system must reference an approved accounting process and preserve evidence of the calculation and approval.

### 5.3 Revenue participation

A contractual right calculated over defined qualifying revenue. Terms must define eligible revenue, exclusions, refunds, reversals, caps, thresholds, effective period, and reporting source.

### 5.4 Compensation

Salary, contractor fees, fixed service payments, commission, or other compensation. Terms include amount, asset/currency, frequency, effective dates, accrual method, due date, and payment conditions.

### 5.5 Common instrument lifecycle

`Proposed → Accepted → Active → Suspended ↔ Active → Terminated | Expired`.

Termination does not erase accrued entitlements. An accrued entitlement should create or support a separate obligation, which then enters the payment workflow.

### 5.6 Instrument-to-settlement path

`Participation instrument → economic event → entitlement calculation → accrued entitlement → obligation → approval/policy validation → treasury settlement → evidence`.

For the MVP, implement compensation first. Add profit and revenue participation when accounting source and calculation governance have been designed. Keep equity as a legal-reference record until a jurisdiction-specific legal model is established.

## 6. AI CFO identity, appointment, and mandate

### 6.1 Agent identity

Recommended v1 model: protocol-issued, non-transferable identity with an associated operator or implementation reference. Succession and operator rotation can be explicit later. The identity is not itself a financial key.

### 6.2 Company appointment

A company appoints an agent identity separately. The same identity may serve Company A and Company B, but the appointments and mandates must be independent.

Appointment fields:

- `appointmentId`
- `companyId`
- `agentTokenId` or `agentIdentityId`
- `executionKey`
- `createdAt`
- `expiresAt`
- `mandateVersion`
- `status`

Statuses: `Pending`, `Active`, `Suspended`, `Revoked`, `Expired`.

### 6.3 Mandate

A mandate must define:

- Per-transaction limit.
- Daily and monthly limits.
- Validity window.
- Allowed assets.
- Allowed recipients or recipient rules.
- Spending categories and action types.
- Function selectors or callable module methods.
- Per-recipient limits where required.
- Human approval thresholds and reserved actions.
- Execution key and appointment association.
- Nonce/replay protection.
- Version and active/revoked state.
- Emergency suspension behavior.
- Company `controlVersion` binding.

### 6.4 Hybrid authority model

Three execution classes:

| Class | Behavior | Example |
|---|---|---|
| Autonomous | Executes without per-action human approval, within explicit limits | Approved recurring subscription |
| Conditional | Executes only when deterministic policy conditions pass | Supplier invoice below the approved budget |
| Human authorization | Requires a scoped approval from an authorized person or governance process | Large withdrawal or reserved governance action |

The AI may not approve its own exceptional transaction. The AI proposes, policy checks deterministic conditions, and contracts enforce the final authority boundary.

### 6.5 Approval binding

A human approval should bind to:

- `companyId`
- `controlVersion`
- Treasury address
- Recipient
- Asset
- Amount
- `obligationId`
- Payment/request nonce
- Expiry
- Mandate version

Use EIP-712 or an equivalent typed authorization scheme. This prevents replay and substitution of recipient, amount, asset, obligation, company, or control version.

### 6.6 Execution path

Recommended design: route agent-initiated execution through a dedicated `ExecutionModule`. Do not give the agent execution key unrestricted direct authority over the Treasury.

The execution module checks agent identity, active appointment, active mandate, company version, action scope, cumulative spending, policy conditions, and approval evidence before calling the Treasury.

## 7. Treasury architecture

Each company receives its own Treasury instance. Treasuries are not pooled.

The Treasury should:

- Receive supported ERC-20 assets.
- Expose balances by asset.
- Execute authorized transfers.
- Enforce the final execution gate or accept calls only from a tightly scoped execution module/governance path.
- Support emergency pause.
- Emit auditable events.
- Prevent duplicate or replayed settlement.
- Use safe token transfer handling and reentrancy protection.

There is no unrestricted public withdrawal function. Company-specific isolation must be enforced by contract design, not only by frontend filtering.

Illustrative interface:

```solidity
interface ICompanyTreasury {
    function companyId() external view returns (bytes32);
    function getBalance(address asset) external view returns (uint256);
    function executePayment(
        bytes32 requestId,
        address asset,
        address recipient,
        uint256 amount
    ) external returns (bytes32 settlementId);
    function pause() external;
    function unpause() external;
}
```

This is an architecture sketch, not a final audited interface. The final design should use typed structs, explicit authorization paths, replay protection, and a clearly defined settlement event.

## 8. Obligations and settlement

An obligation records a debt or payment commitment. It does not automatically authorize a transfer.

Core fields:

- `obligationId`
- `companyId`
- `beneficiary`
- `asset`
- `totalAmount`
- `settledAmount`
- `dueDate`
- `status`
- `termsHash`

Statuses: `Proposed`, `Approved`, `Funded`, `PartiallySettled`, `Settled`, `Disputed`, `Cancelled`.

For MVP, use full-payment obligations. Partial settlement introduces additional accounting, retry, idempotency, and reconciliation complexity and can be added after the single-settlement flow is proven.

A successful settlement must be independently verifiable from chain events and token balances. A frontend success message or an AI-generated explanation is not settlement proof.

## 9. Company creation and governance

### 9.1 Creation

The factory creates or initializes:

- Permanent company ID.
- Company Container.
- Company NFT.
- Governance module/configuration.
- Isolated Company Treasury.
- Execution module/configuration.
- Registry references.
- Initial controller and control version.

Initialization should be atomic where possible. A partial deployment must not leave a company with an NFT but no safe treasury or governance reference.

### 9.2 Governance

The governance module determines who may:

- Change company configuration.
- Appoint, suspend, or revoke agents.
- Change mandates.
- Approve reserved or high-value operations.
- Pause/unpause modules.
- Amend participation terms where permitted.
- Propose or execute change of control.

**MVP implementation assumption, not a locked product law:** begin with one founder/controller and a governance interface that can later support multiple signers and threshold rules. Do not hardwire founder control into every module.

### 9.3 Company NFT control

Ordinary transfer paths are disabled. Direct `transferFrom` and both `safeTransferFrom` overloads revert. Approvals and operator pathways must not create an indirect transfer bypass.

Only a controlled registry/acquisition transition may update the NFT's controller/holder association. The system increments `controlVersion` on completed change of control. Old mandates, approvals, and execution keys must become invalid unless explicitly reauthorized under the new control period.

The NFT is therefore not freely transferable. The acquisition process is the only valid control-change path.

## 10. Change of control and acquisition

Target lifecycle:

`Active → AcquisitionProposed → DueDiligence → ApprovalPending → SettlementPending → ControlTransfer → AuthorityRotation → Active`.

Rejection or cancellation returns to `Active`. An active company may also be `Suspended` and later reinstated through governance.

The process should coordinate:

1. Acquisition proposal and proposed buyer/controller.
2. Governance approval according to the company's current rules.
3. Due diligence and disclosure permissions.
4. Conditions precedent and consideration funding.
5. Reconciliation of outstanding obligations and participation rights.
6. Controlled transfer of NFT/controller association.
7. Increment of `controlVersion`.
8. Revocation/rotation of old authorities and keys.
9. New governance initialization and agent appointments.
10. Evidence of completion.

The system must not imply that an onchain control transition, by itself, completes a statutory share sale, merger, or legal transfer of an incorporated company.

## 11. Contract module map

### P0: MVP core

- `CompanyFactory`
- `CompanyRegistry`
- `CompanyNFT` + per-token company/container record (or separate container implementation if justified)
- `CompanyGovernance`
- `CompanyTreasury`
- `ExecutionModule`
- `AgentIdentity`
- `AppointmentRegistry` / `MandateRegistry`
- `ObligationManager`

### P1: Operational completeness

- `ParticipationRegistry`
- `EvidenceRegistry` or onchain evidence-root module
- richer budget and policy modules
- accounting-source adapters

### P2: Full product

- `AcquisitionManager`
- advanced change-of-control workflow
- multiple governance models
- profit/revenue participation calculation adapters
- richer treasury strategies and integrations

The exact P0/P1 boundary may move depending on whether the first demo must show worker participation. The first defensible financial vertical slice should prove company identity, treasury isolation, scoped CFO authority, a payment obligation, and actual settlement.

## 12. Offchain system

Services proposed for the full product:

- Company API.
- Financial indexer.
- Obligation engine.
- AI CFO runtime.
- Policy engine.
- Transaction executor.
- Evidence service.
- Accounting/data-source adapters.
- PostgreSQL operational store and projections.

Reference flow:

`UI → API ↔ database`  
`Blockchain → indexer → database/projections`  
`API/context → CFO runtime → policy engine → evidence + transaction executor → chain → indexer`.

Trust boundaries:

- AI runtime interprets context and proposes actions.
- Policy engine evaluates deterministic policy.
- Smart contracts enforce final authorization and spending constraints.
- Indexer reconstructs state but is not the final source of settlement truth.
- Evidence service stores detailed context and commitments; it cannot make a transaction authorized merely by recording it.

Do not create every service as a separate deployable in the first sprint. Start with a modular monolith or a small number of services and split only when operational boundaries justify it.

## 13. Evidence model

An evidence record should distinguish:

1. Request created.
2. Source obligation or business event.
3. AI recommendation and input/context hash.
4. Policy checks and policy version.
5. Human approval, when required.
6. Transaction construction and submission.
7. Onchain transaction receipt and settlement event.
8. Reconciliation result.

Illustrative fields:

`evidenceId`, `companyId`, `actionType`, `actor`, `subjectId`, `appointmentId`, `mandateId`, `obligationId`, `approvalId`, `inputHash`, `policyVersion`, `transactionHash`, `createdAt`, `outcome`.

AI reasoning is not proof of authorization. A transaction receipt proves an execution occurred, not that the business decision was legitimate. Evidence must preserve those distinctions.

## 14. Security invariants

The implementation must make the following properties testable:

- Company A cannot spend Company B's treasury assets.
- An agent appointed to Company A cannot execute for Company B through the Company A mandate.
- A revoked or expired mandate cannot execute.
- Autonomous spending cannot exceed mandate limits.
- Cumulative spend counters cannot be bypassed by splitting payments or changing request IDs.
- A direct Company NFT transfer cannot occur.
- An unauthorized actor cannot change company control.
- A control change requires the company's approved transition path.
- Old approvals cannot authorize a different recipient, amount, asset, obligation, company, or control version.
- One payment request/obligation cannot be settled twice.
- Terminating a participation instrument does not delete accrued entitlements.
- Actual outgoing token transfers cannot exceed the Treasury's available balance.
- A compromised frontend or API cannot bypass onchain authorization.
- Emergency pause and revocation work even when the AI runtime is unavailable.
- Indexer lag or reorg handling cannot create false settlement finality.
- Public metadata does not expose private worker, payroll, or confidential company data.

Additional implementation controls: checks-effects-interactions, safe ERC-20 handling, reentrancy protection, EIP-712 domain separation, chain/contract binding, explicit nonces, deadline checks, safe module upgrades, key rotation, event reconciliation, and threat modeling for privileged roles.

## 15. MVP definition

### 15.1 MVP objective

Prove that a programmable company can be created with an identifiable container, isolated treasury, scoped AI CFO appointment, enforceable mandate, payment obligation, and independently verifiable stablecoin settlement.

### 15.2 MVP scope

- One test network and one test stablecoin, chosen only after verifying the target chain and token contract.
- Company creation and unique Company NFT.
- Company Container with canonical module references.
- Isolated Treasury per company.
- Single-founder governance configuration behind a replaceable governance interface.
- Protocol-issued or registered agent identity.
- Company-specific appointment and execution key.
- Versioned mandate with per-transaction and cumulative limits.
- Dedicated execution module.
- Full-payment obligation flow.
- Human approval path for actions above the autonomous threshold.
- Mandate suspension/revocation.
- Evidence trail and chain-based settlement verification.
- Basic UI: company overview, people/agents, treasury, obligations, approvals, activity/evidence.

### 15.3 Explicit MVP exclusions

- Legally tokenized equity.
- Automated determination of accounting profit.
- Full revenue-share accounting.
- Partial obligation settlement.
- Open-ended arbitrary agent execution.
- Unrestricted direct TBA withdrawals.
- Multi-company pooled treasury.
- Full acquisition marketplace and automated legal transfer.
- General-purpose company document management.
- Complex governance configurations unless needed for a pilot.
- Production mainnet security claims before audits and operational review.

### 15.4 Demonstration scenario

Company: **Northstar Systems**.

- Treasury begins with 100 test stablecoin units.
- Two workers are registered as participants.
- AI CFO is appointed under a 20-unit per-transaction mandate.
- An approved 15-unit worker obligation is paid successfully.
- A 30-unit payment request is rejected by the enforced mandate.
- The founder revokes the mandate.
- A subsequent payment attempt is rejected.
- Final Treasury balance is 85 units, assuming no other transactions or fees.

The demo is only valid when the transactions and resulting balance can be verified independently on the target test network. Token name, decimals, address, and network must be verified before being presented as real integration evidence.

### 15.5 MVP exit criteria

- Two companies can be created and their treasuries proven isolated.
- Company NFT direct transfers and approval-based transfer routes revert.
- A valid, in-scope payment succeeds.
- Over-limit, expired, revoked, replayed, and cross-company execution attempts fail.
- A human approval is bound to the exact payment parameters.
- Obligation settlement cannot be duplicated.
- Settlement evidence links the obligation, approval, mandate, transaction, and actual onchain event.
- Tests prove the listed security invariants.

## 16. Full product concept

The complete product extends the MVP into a company lifecycle and operating platform.

### Establishment

Create the company container, select a governance model, initialize an isolated treasury, define participants, configure operational modules, and establish the company's legal and operational references.

### Organization and participation

Manage founders, workers, contractors, advisors, investors, and counterparties. Issue separate equity references, profit participation, revenue participation, and compensation instruments. Capture terms, acceptance, amendments, vesting/accrual, suspension, and termination while retaining accrued obligations.

### Delegated operations

Appoint persistent AI agents to companies under scoped mandates. Agents can monitor budgets, reconcile invoices, prepare payments, identify anomalies, manage recurring operations, and recommend decisions. Their actions remain bounded by policy, approvals, and onchain execution controls.

### Financial operations

Manage treasury assets, budgets, obligations, payment approvals, recurring payments, compensation, reconciliations, and evidence. Each company remains financially isolated unless a deliberate intercompany transaction is separately authorized and recorded.

### Governance and control

Support founder, multisig, board, member, and threshold governance models as appropriate. Govern mandate changes, reserved matters, emergency actions, module upgrades, and change of control.

### Acquisitions and succession

Support a documented and controlled transfer process, including due diligence, conditions, consideration, obligation reconciliation, key rotation, governance replacement, and evidence. The onchain workflow coordinates but does not replace offchain legal completion.

### Interoperability

Expose versioned APIs, contract interfaces, events, SDKs, and agent/MCP interfaces so external accounting tools, payment providers, identity systems, and business applications can integrate without bypassing the company policy boundary.

## 17. Proposed repository structure

```text
programmable-company/
├── README.md
├── PRODUCT.md
├── SPEC.md
├── WHITEPAPER.md
├── ARCHITECTURE.md
├── SYSTEM_DESIGN.md
├── SECURITY.md
├── IMPLEMENTATION_PLAN.md
├── contracts/
│   ├── src/company/
│   ├── src/treasury/
│   ├── src/agents/
│   ├── src/participation/
│   ├── src/obligations/
│   ├── src/acquisition/
│   ├── test/
│   └── script/
├── apps/web/
├── services/
│   ├── api/
│   ├── indexer/
│   ├── cfo-runtime/
│   ├── policy-engine/
│   ├── transaction-executor/
│   ├── obligation-engine/
│   └── evidence-service/
├── packages/
│   ├── shared-types/
│   ├── contract-abis/
│   └── schemas/
└── docs/
    ├── DOMAIN_MODEL.md
    ├── CONTRACT_SPEC.md
    ├── STATE_MACHINES.md
    ├── CFO_MANDATE_SPEC.md
    ├── PARTICIPATION_SPEC.md
    ├── SETTLEMENT_SPEC.md
    ├── ACQUISITION_SPEC.md
    └── THREAT_MODEL.md
```

This is the target layout, not a mandate to create empty services. Build vertical slices and extract services only when useful.

## 18. Implementation roadmap

### Phase 0: Foundation and company container

Set up Foundry, implement CompanyFactory and CompanyNFT/CompanyRegistry with a tokenId-keyed container record, then add Governance, Treasury, and ExecutionModule. Keep a separate CompanyContainer contract optional. Verify atomic initialization, treasury isolation, controller permissions, and non-transferability.

**Exit:** create two companies, independently fund each Treasury, prove no cross-company access, and verify the Company NFT resolves to the correct container.

### Phase 1: Agent identity and authority

Implement AgentIdentity, appointments, mandate registry, execution keys, spending counters, approvals, suspension, revocation, and control-version binding.

**Exit:** valid CFO payment succeeds; over-limit, revoked, expired, replayed, and wrong-company calls fail.

### Phase 2: Obligations and settlement

Implement full-payment obligation lifecycle, approval, Treasury settlement, events, evidence, and reconciliation.

**Exit:** an authorized worker payment settles exactly once and can be independently verified.

### Phase 3: Participation and operational UI

Implement compensation instruments, worker acceptance, accrual, obligation creation, basic people/rights UI, and activity/evidence.

**Exit:** a worker compensation instrument can produce an obligation that is paid through the same authorized settlement path.

### Phase 4: Broader economic instruments

Add profit/revenue participation only after accounting-source definitions, calculation rules, dispute handling, and evidence standards have been agreed.

### Phase 5: Governance and acquisitions

Add multi-signer/threshold governance, acquisition workflow, consideration/escrow integrations where appropriate, obligation reconciliation, authority rotation, and control transition.

### Phase 6: Production hardening and integrations

Independent security review, audits, monitoring, incident response, recovery, upgrade governance, accounting/payment integrations, API/SDK stabilization, and chain-specific deployment validation.

## 19. Open decisions and provisional defaults

These items require explicit confirmation before the corresponding implementation becomes immutable:

| Decision | Provisional direction | Reason |
|---|---|---|
| Initial governance | Single founder/controller in MVP behind a governance interface | Fastest testable path without hardwiring a permanent governance model |
| Agent identity issuance | Protocol-issued, non-transferable identity associated with an operator | Separates stable identity from company authority |
| Company creation | Permissionless testnet creation; optional registration/verification metadata | Avoids premature identity gate while preserving room for trust tiers |
| Agent treasury route | Dedicated ExecutionModule | Prevents agent key from obtaining unrestricted treasury authority |
| Equity handling | Reference registry linked to external legal cap table | Avoids claiming legal share issuance without jurisdiction-specific work |
| Company NFT account | Optional restricted token-bound account or equivalent | Useful for asset association, but must not bypass governance or mandate enforcement |
| Container topology | Company NFT is the root handle; MVP may store container record/module manifest in the NFT registry, with a separate container contract only if justified | Avoids an unnecessary second contract and duplicate source of truth |

## 20. Non-goals and claims discipline

Do not describe the product as a replacement for incorporation, legal shareholder registers, regulated payroll, audited accounting, or professional fiduciary duties unless those capabilities are separately established.

Do not describe the AI CFO as autonomous in an unrestricted sense. Its authority is an explicit appointment plus a versioned mandate, enforced at the execution boundary.

Do not claim that a contract has verified the business truth of an invoice, profit calculation, worker performance, or acquisition. Contracts can validate structured data and authorization rules; the business data source and approval process remain explicit dependencies.

Do not claim production readiness from a working testnet demo. Evidence levels should be stated precisely: local tests, live read, or independently verified remote transaction.

---

## 21. Technical references for the container model

- ERC-721 defines a standard API for tracking and transferring unique tokens; the NFT's unique identity is the contract address plus token ID. It is not, by itself, a complete programmable-company container. See [EIP-721](https://eips.ethereum.org/EIPS/eip-721).
- ERC-6551 defines token-bound accounts that associate smart-contract accounts with NFTs, allowing NFTs to own assets and interact with applications. Control is tied to the NFT holder, so a company implementation must constrain transfer and execution semantics. See [ERC-6551](https://ercs.ethereum.org/ERCS/erc-6551).

These references establish relevant interface patterns, not a requirement to adopt either standard without chain and security validation.
