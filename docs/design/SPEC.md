# Programmable Company OS

## Product and Functional Specification

**Status:** Draft specification  
**Version:** 0.2-draft  
**Audience:** Product, protocol, smart-contract, backend, frontend, security, and evaluation teams

---

## Foundational normative requirement: Company NFT root namespace

The Company NFT is the canonical **company identity, container handle, and root namespace**. This is a MUST-level architectural requirement, not optional product language.

- **SPEC-COMP-001:** Company creation MUST establish one unique Company NFT and one permanent `companyId` as a single logical company identity.
- **SPEC-COMP-002:** The NFT's token identity MUST resolve to the canonical company container record and authoritative module manifest.
- **SPEC-COMP-003:** Every company-scoped module and resource MUST be associated with the canonical `companyId`/container namespace. A module MUST reject requests whose company scope does not match its registered company.
- **SPEC-COMP-004:** Application services, indexers, and clients MUST resolve company modules through the canonical root rather than maintaining independent, conflicting module-address truth.
- **SPEC-COMP-005:** The root namespace MUST persist through module changes and controlled changes of control. Historical records MUST remain associated with the same permanent company identity.
- **SPEC-COMP-006:** The NFT holder MUST NOT gain unrestricted authority over treasury assets or modules solely by holding the token. Each module MUST enforce its own governance and execution permissions.
- **SPEC-COMP-007:** A separate `CompanyContainer` contract MAY be introduced, but it MUST remain subordinate to the canonical NFT/registry identity and MUST NOT create a second company identity or conflicting source of truth.

**MVP acceptance:** after company creation, a client can start with the Company NFT/token ID, resolve the permanent company ID and module manifest, and reach the company's registered governance and treasury. A resource registered to another company cannot be accessed or acted upon through this namespace.

**Complete-product acceptance:** module additions, version changes, migrations, and control transitions preserve the same root identity, emit inspectable updates, and maintain historical resource association.

## 1. Scope and interpretation

This document translates the product concept into system requirements. Requirements marked **MUST** are required for the stated MVP behavior. Requirements marked **SHOULD** are strongly recommended unless a documented reason exists. Requirements marked **LATER** belong to the complete product but are not required for the MVP.

The specification defines intended behavior. It does not certify that any implementation exists, has been deployed, or has been audited.

## 2. System goals

The system must:

1. Give each company a permanent identifier and canonical container.
2. Associate a unique Company NFT with that company.
3. Keep company treasury assets isolated.
4. Support explicit governance and controlled company configuration changes.
5. Separate agent identity, company appointment, execution key, and mandate.
6. Enforce delegated financial authority at the contract execution boundary.
7. Model obligations independently from payment authorization and settlement.
8. Preserve the relationship between a payment, its authority, and its evidence.
9. Support economic participation without conflating different legal/economic instruments.
10. Support a future controlled change-of-control workflow.

## 3. Actors and permissions

| Actor | Primary capabilities | Restrictions |
|---|---|---|
| Founder/controller | Create company, configure initial governance, fund treasury, appoint CFO, approve reserved actions | Cannot bypass immutable execution checks or erase history |
| Governance signatory | Approve actions within governance scope | Only within current governance policy |
| Finance operator | Create/review obligations, attach evidence, prepare payment requests | Does not receive unrestricted treasury access by default |
| Worker/participant | View relevant relationship and instrument data, accept terms, receive payments | No access to unrelated participant or company-private data |
| AI CFO agent | Read permitted context, create recommendations/requests, execute within mandate | Cannot exceed mandate or approve its own exceptional actions |
| Agent operator | Maintain agent implementation and identity association | Operator status does not itself grant company treasury authority |
| Acquirer/proposed controller | Access approved due-diligence material and submit acquisition terms | No control before approved transition completes |
| Protocol administrator | Perform narrowly defined emergency or upgrade duties if such roles exist | Must be minimized, documented, and transparently governed |

## 4. Domain entities and required fields

### 4.1 Company

Required:

- `companyId: bytes32` permanent identifier.
- `companyTokenId: uint256`.
- Per-token container record and module manifest. A separate `container: address` is optional, not required for the MVP.
- `treasury: address` company Treasury.
- `governance: address` governance module.
- `executionModule: address` execution boundary.
- `controller` or controller-policy reference.
- `status`.
- `controlVersion: uint64`.
- `createdAt`.

The registry must not rely on a mutable display name as the company identifier.

### 4.2 Company Container

Required:

- `companyId`.
- Company NFT contract and token ID association.
- Module manifest (typed module keys and addresses).
- Manifest/version number.
- Configuration version.
- Current `controlVersion`.
- Pause/status fields.

The logical container must expose stable resolution methods. For the MVP, these may be implemented by the CompanyNFT/CompanyRegistry contract using tokenId-keyed records. A separate container contract is optional. Module changes must follow governance and upgrade policy.

### 4.3 Company NFT

Required:

- Unique token ID.
- Permanent association with `companyId` and container.
- Minimal public metadata or manifest URI.
- Controlled transfer state.

Direct transfer and approval-based routes must not permit an uncontrolled holder change.

### 4.4 Participant

Required:

- `participantId`.
- Company association.
- Participant address or privacy-preserving identifier.
- Role/category.
- Status.
- Visibility/consent reference where needed.

Private identity and employment documents should remain offchain or encrypted. Public chain state should contain the minimum necessary commitments and references.

### 4.5 Participation instrument

Common fields:

- `instrumentId`.
- `companyId`.
- `participantId` / beneficiary.
- `instrumentType`.
- `status`.
- `termsHash`.
- `effectiveFrom` and `effectiveUntil`.
- `createdAt`.
- `acceptedAt`.
- `version`.

Type-specific terms must be explicit and validated. Do not encode all types in an opaque blob without a typed schema.

### 4.6 Agent identity

Required:

- Stable `agentIdentityId` or token ID.
- Issuer/registry association.
- Operator association or operator reference.
- Implementation metadata/hash or endpoint reference.
- Capability declarations.
- Version history.
- Status.

Identity must not be confused with an execution key or a company mandate.

### 4.7 Appointment

Required:

- `appointmentId`.
- `companyId`.
- `agentIdentityId`.
- `executionKey`.
- `status`.
- `mandateId` and current `mandateVersion`.
- `createdAt`, `expiresAt`.

An identity may hold multiple appointments. An appointment is scoped to exactly one company.

### 4.8 Mandate

Required:

- `mandateId`.
- `companyId`.
- `appointmentId`.
- `executionKey`.
- `version`.
- `validAfter`, `validUntil`.
- `perTransactionLimit`.
- `dailyLimit`, `monthlyLimit`.
- Allowed assets.
- Allowed recipient rules.
- Allowed action categories/selectors.
- Approval thresholds/rules.
- `controlVersion` binding.
- Active/revoked state.
- Spend counters or counter references.

Daily/monthly windows must use a documented clock convention. Proposed MVP convention: UTC calendar windows.

### 4.9 Obligation

Required:

- `obligationId`.
- `companyId`.
- `beneficiary`.
- `asset`.
- `totalAmount`.
- `settledAmount`.
- `dueDate`.
- `status`.
- `termsHash`.
- `createdBy`.
- `createdAt`.

MVP uses full-payment obligations, so `settledAmount` is either zero or total amount. Retain field compatibility for later partial settlements.

### 4.10 Payment request

Required:

- `requestId`.
- `companyId`.
- `obligationId`.
- `treasury`.
- `asset`.
- `recipient`.
- `amount`.
- `nonce`.
- `deadline`.
- `mandateId` and version where applicable.
- Approval reference/signature where required.
- Request status.

A payment request is not itself a settlement.

### 4.11 Approval

An approval must bind to the complete action tuple:

`chainId, verifyingContract, companyId, controlVersion, treasury, recipient, asset, amount, obligationId, requestId/nonce, expiry, mandateVersion`.

Approvals should be typed and domain-separated (for EVM deployments, EIP-712 is the proposed default).

### 4.12 Evidence record

Required logical fields:

- Evidence ID.
- Company ID and control version.
- Action type and actor.
- Source object IDs.
- Input/context hash.
- Policy version and decision.
- Approval reference.
- Transaction hash and log/event reference.
- Settlement outcome and timestamp.
- Storage location/retention policy for detailed offchain records.

## 5. State machines

### 5.1 Company lifecycle

`Created → Active ↔ Suspended → Closed`.

Closing a company must not erase financial history, accrued rights, or evidence. Closure semantics require later policy for outstanding obligations and treasury balances.

### 5.2 Company control transition

`Active → AcquisitionProposed → DueDiligence → ApprovalPending → SettlementPending → ControlTransfer → AuthorityRotation → Active`.

Failure paths:

- Rejected proposal → `Active`.
- Cancelled proposal → `Active`.
- Failed consideration/conditions → remain pending or cancel according to terms.
- Emergency suspension → `Suspended` with a governed recovery path.

On completion, increment `controlVersion`, rotate/revoke old authority, and reissue or explicitly reauthorize current appointments.

### 5.3 Agent identity lifecycle

Proposed statuses: `Registered`, `Active`, `Suspended`, `Retired`.

Agent identity status and company appointment status are separate. Suspending an identity may affect all appointments; revoking one company appointment must not automatically revoke unrelated appointments unless an explicit identity-level policy says so.

### 5.4 Appointment lifecycle

`Pending → Active ↔ Suspended → Revoked | Expired`.

A revoked or expired appointment cannot execute, even if its execution key remains technically usable at the account layer.

### 5.5 Mandate lifecycle

`Draft → Proposed → Active → Suspended ↔ Active → Revoked | Expired | Superseded`.

Each material change creates a new version. Old approvals bind to the version under which they were created and must not silently authorize a later version.

### 5.6 Obligation lifecycle

`Proposed → Approved → Funded → Settled` for MVP.

Later states: `PartiallySettled`, `Disputed`, `Cancelled`.

Cancellation after an accrued legal/economic entitlement exists must not delete the entitlement. It must create an explicit adjustment, reversal, or dispute process.

### 5.7 Participation lifecycle

`Proposed → Accepted → Active → Suspended ↔ Active → Terminated | Expired`.

Termination preserves already accrued entitlements and related obligations.

## 6. Functional requirements

### FR-01: Create company

- The system MUST assign a permanent `companyId`.
- The factory MUST create or initialize the per-token company/container record, Company NFT association, governance reference, Treasury, and ExecutionModule reference. The record may live in the CompanyNFT/CompanyRegistry contract; a separate CompanyContainer contract is optional.
- Initialization MUST be atomic or have a safe rollback/recovery mechanism.
- The system MUST emit events sufficient to reconstruct the company/module association.

### FR-02: Resolve company container

- A client MUST be able to resolve Company NFT → companyId/container record → module manifest.
- The module manifest MUST be versioned.
- Unrecognized or missing module references MUST fail closed for execution.

### FR-03: Isolate treasury

- Every company MUST have a distinct Treasury instance or an equivalently strong company-isolation boundary.
- A Treasury MUST reject calls that do not originate from approved governance/execution pathways.
- Asset balances and settlement accounting MUST be company-scoped.

### FR-04: Restrict Company NFT transfer

- Direct `transferFrom` MUST revert.
- Both `safeTransferFrom` overloads MUST revert unless called through the authorized change-of-control mechanism.
- Approval and operator APIs MUST not create a transfer bypass.
- A completed control transition MUST be recorded and increment `controlVersion`.

### FR-05: Register agent identity

- The registry MUST associate a stable agent identity with an operator/implementation reference.
- Identity status MUST be queryable.
- Identity registration MUST not grant treasury rights.

### FR-06: Appoint agent

- Governance MUST create an appointment for a specific company and agent identity.
- Appointment MUST specify a separate execution key.
- Appointment MUST be suspendable and revocable onchain.
- Cross-company appointment isolation MUST be enforced.

### FR-07: Enforce mandate

Before execution, the system MUST validate:

1. Company/container is active and not paused.
2. Agent identity is active.
3. Appointment is active and belongs to the same company.
4. Execution key matches the appointment.
5. Mandate is active, in date, and current.
6. Mandate is bound to the current `controlVersion`.
7. Requested action/selector is permitted.
8. Asset and recipient satisfy restrictions.
9. Per-transaction and cumulative limits are not exceeded.
10. Required approval is valid, unexpired, and bound to exact parameters.
11. Nonce/request has not already been consumed.

### FR-08: Create obligation

- An authorized actor or approved process MAY create an obligation.
- The obligation MUST specify company, beneficiary, asset, amount, due date, and terms hash.
- Creating an obligation MUST NOT itself transfer funds.

### FR-09: Settle obligation

- A payment request MUST reference an approved obligation.
- The payment execution path MUST validate authorization and available balance.
- The obligation MUST be marked settled only after successful transfer and valid settlement accounting.
- Duplicate requests and replay attempts MUST fail.
- Settlement events MUST include identifiers linking company, request, obligation, asset, beneficiary, amount, and settlement ID.

### FR-10: Revoke authority

- Revocation MUST take effect at the smart-contract authorization layer.
- Backend cache state alone MUST NOT be the revocation source of truth.
- Emergency revocation must remain possible if the agent runtime is offline.

### FR-11: Preserve evidence

- The system MUST preserve links between request, policy, approval, transaction, and settlement.
- Evidence may include hashes/commitments onchain and detailed records offchain.
- Evidence creation MUST NOT be treated as authorization.

### FR-12: Participation instruments

For the MVP, implement compensation only if participation is in demo scope. The complete product MUST support separately typed equity references, profit participation, revenue participation, and compensation with explicit terms and lifecycle.

## 7. Non-functional requirements

### Security

- Fail closed when module references, mandate state, approval state, or identity state are unavailable or inconsistent.
- No agent key has unrestricted Treasury access.
- Replay, cross-company, stale-version, and duplicate-settlement protections are mandatory.
- All privileged roles and upgrade paths must be documented.

### Reliability

- Indexer must handle missed events, retries, chain reorgs, and confirmation/finality policy.
- Transaction executor must use idempotency keys and reconcile pending/failed transactions.
- UI must distinguish submitted, confirmed, finalized, failed, and unknown status.

### Privacy

- Public chain data should be minimized.
- Sensitive employee data, payroll details, and private contracts should be stored offchain with access control/encryption.
- Hashes prove integrity commitments, not confidentiality.

### Observability

- Log request IDs and company IDs across API, policy, executor, and indexer.
- Track denied actions by reason code.
- Alert on unexpected role changes, module upgrades, high-value transfers, repeated failures, and indexer divergence.

### Interoperability

- Publish versioned contract interfaces and event schemas.
- Publish SDK methods for read, request, approval, revoke, and verify flows.
- Avoid exposing raw internal database schemas as public API contracts.

## 8. MVP acceptance tests

1. Create Company A and Company B; verify distinct `companyId`, container, and Treasury.
2. Fund both Treasuries and confirm balances are isolated.
3. Attempt direct NFT transfer using owner; expect revert.
4. Attempt transfer through approved operator; expect revert.
5. Attempt unauthorized controller change; expect revert.
6. Appoint CFO identity to Company A; attempt use against Company B; expect revert.
7. Execute payment within mandate; expect success and correct settlement event.
8. Execute above per-transaction limit; expect revert.
9. Exceed daily/monthly cumulative limit through multiple small payments; expect revert on limit crossing.
10. Execute after mandate expiry; expect revert.
11. Execute after mandate revocation; expect revert.
12. Reuse approval with modified amount/recipient/asset/company; expect invalid signature or validation failure.
13. Replay payment request/nonce; expect revert.
14. Settle obligation once; repeat settlement; expect revert.
15. Attempt spend greater than available Treasury balance; expect revert.
16. Change control through the approved path; verify `controlVersion` increments and prior authority fails.
17. Terminate a compensation instrument after accrual; verify accrued entitlement remains representable and payable.

## 9. Implementation defaults

These are proposed defaults to unblock an MVP, not permanent product constraints:

- One EVM-compatible test network for the first vertical slice.
- Single-founder governance behind a replaceable interface.
- Permissionless testnet company creation.
- Dedicated ExecutionModule.
- Full-payment obligations only.
- UTC daily/monthly mandate windows.
- External legal cap table reference for equity.
- Restricted/optional token-bound account; no unrestricted TBA execution.
- Minimal offchain services; modular monolith initially.

## 10. Complete product requirements beyond MVP

- Multiple governance models and reserved matters.
- Worker acceptance, vesting/accrual, amendment, suspension, termination, and dispute workflows.
- Profit/revenue accounting source adapters and transparent calculation snapshots.
- Recurring payment and budget engines.
- Multi-asset and potentially fiat/offchain payment integrations.
- Acquisition proposal, due diligence, consideration, conditions, obligation reconciliation, control transfer, and authority rotation.
- Delegated read permissions and privacy scopes for auditors, investors, workers, and advisors.
- Cross-company/intercompany transactions with explicit independent authorization.
- Agent/MCP/API integration with typed scopes.
- Monitoring, incident response, recovery, governance-managed upgrades, and independent security assessment.

## 11. Open specification dependencies

Before production implementation, confirm:

- Target chain and finality model.
- Stablecoin contract and decimals.
- Governance implementation and threshold model.
- Whether a Company Container is a bespoke contract, factory clone, or account-centric topology.
- ERC-6551 adoption or alternative account pattern.
- Upgradeability and emergency administration model.
- Legal entity, equity, employment, contractor, and profit-share jurisdiction requirements.
- Accounting truth sources and dispute process.
- Data retention and privacy requirements.
