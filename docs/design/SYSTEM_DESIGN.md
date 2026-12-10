# Programmable Company OS

## System Design and Implementation Plan

**Status:** Engineering design draft  
**Version:** 0.2-draft

---

## Foundational implementation contract: root identity and namespace resolution

Implementation MUST treat the Company NFT as the company's identity, container handle, and root namespace. The NFT token ID is the externally discoverable handle; the permanent `companyId` is the internal cross-module key. The canonical registry/root record maps between them and exposes the authoritative module manifest.

All module records, events, API resources, database projections, and authorization checks MUST carry the permanent `companyId`. Where a request begins with a token ID, resolve it through the canonical registry before performing company-scoped work. Never trust a caller-supplied company ID without validating it against the registered module/root relationship. The indexer must derive module ownership from canonical registration events/state and detect unregistered or mismatched module references.

**MVP implementation:** one atomic factory flow creates the Company NFT, permanent `companyId`, root record, isolated treasury, governance, execution module, and initial manifest. A registry-backed per-token record is sufficient; no separate container contract is required. Add tests for tokenId-to-companyId resolution, manifest completeness, cross-company isolation, and rejection of a module/resource registered under the wrong company.

**Complete-product implementation:** add manifest versioning, governed module registration/removal, migration plans, historical manifest snapshots, and namespace-preserving control transitions. The root remains stable while modules evolve. The NFT's holder is not a universal execution principal; permissions continue to be checked by governance and module-specific authorization.

## 1. Purpose

This document turns the architecture into implementable boundaries, workflows, state transitions, security invariants, APIs, storage projections, tests, and a staged delivery plan.

It distinguishes the MVP vertical slice from the complete product. The design is implementation guidance, not final audited Solidity or production deployment instructions.

## 2. MVP vertical slice

Build one complete path:

`Create company → initialize container and treasury → appoint CFO → set mandate → create obligation → approve/request payment → enforce mandate → settle → verify evidence → revoke → prove denial`.

Do not begin by building every service or every economic instrument. The first objective is to prove an end-to-end authority and settlement loop.

## 3. Suggested repository structure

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
│   ├── foundry.toml
│   ├── src/
│   │   ├── company/CompanyFactory.sol
│   │   ├── company/CompanyRegistry.sol
│   │   ├── company/CompanyContainer.sol  # optional; MVP may keep record in registry
│   │   ├── company/CompanyNFT.sol
│   │   ├── company/CompanyGovernance.sol
│   │   ├── treasury/CompanyTreasury.sol
│   │   ├── treasury/ExecutionModule.sol
│   │   ├── agents/AgentIdentity.sol
│   │   ├── agents/AppointmentRegistry.sol
│   │   ├── agents/MandateRegistry.sol
│   │   ├── obligations/ObligationManager.sol
│   │   ├── participation/ParticipationRegistry.sol
│   │   └── acquisition/AcquisitionManager.sol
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

This is the intended destination structure. Implement only the components needed by the active vertical slice.

## 4. Onchain interfaces (conceptual)

Use typed structs and explicit return values in the final Solidity implementation. The following sketches clarify boundaries only.

### 4.1 Company registry

```solidity
interface ICompanyRegistry {
    struct CompanyRecord {
        bytes32 companyId;
        uint256 tokenId;
        address container; // optional separate container; zero if registry record is canonical
        address treasury;
        address governance;
        address executionModule;
        uint64 controlVersion;
        uint64 manifestVersion;
        uint8 status;
    }

    function getCompany(bytes32 companyId)
        external view returns (CompanyRecord memory);

    function companyOfToken(uint256 tokenId)
        external view returns (bytes32);

    function resolveModule(bytes32 companyId, bytes32 moduleKey)
        external view returns (address);
}
```

### 4.2 Agent identity and appointment

```solidity
interface IAgentIdentity {
    function isActive(bytes32 agentIdentityId) external view returns (bool);
    function operatorOf(bytes32 agentIdentityId) external view returns (address);
}

interface IAppointmentRegistry {
    struct AppointmentView {
        bytes32 appointmentId;
        bytes32 companyId;
        bytes32 agentIdentityId;
        address executionKey;
        uint8 status;
        uint64 expiresAt;
        uint64 mandateVersion;
    }

    function getAppointment(bytes32 appointmentId)
        external view returns (AppointmentView memory);

    function isExecutionKeyAuthorized(
        bytes32 companyId,
        bytes32 appointmentId,
        address executionKey
    ) external view returns (bool);
}
```

### 4.3 Mandate

```solidity
interface IMandateRegistry {
    struct MandateView {
        bytes32 mandateId;
        bytes32 companyId;
        bytes32 appointmentId;
        uint64 version;
        uint64 validAfter;
        uint64 validUntil;
        uint128 perTransactionLimit;
        uint128 dailyLimit;
        uint128 monthlyLimit;
        uint64 controlVersion;
        bool active;
    }

    function getMandate(bytes32 mandateId)
        external view returns (MandateView memory);

    function consumeSpend(
        bytes32 mandateId,
        uint64 version,
        address asset,
        address recipient,
        uint256 amount,
        bytes32 requestId
    ) external;
}
```

A production mandate also needs allowed assets, recipient rules, action selectors/categories, approval thresholds, UTC window counters, nonce/replay policy, and possibly budget/category sublimits. Keep the data typed rather than storing opaque serialized mandate bytes.

### 4.4 Obligation manager

```solidity
interface IObligationManager {
    struct ObligationView {
        bytes32 obligationId;
        bytes32 companyId;
        address beneficiary;
        address asset;
        uint256 amount;
        uint256 settledAmount;
        uint64 dueDate;
        uint8 status;
    }

    function getObligation(bytes32 obligationId)
        external view returns (ObligationView memory);

    function markSettled(bytes32 obligationId, bytes32 settlementId)
        external;
}
```

The final implementation should enforce that only the valid Treasury settlement route can mark an obligation settled.

### 4.5 Treasury and execution

```solidity
interface ICompanyTreasury {
    function companyId() external view returns (bytes32);
    function getBalance(address asset) external view returns (uint256);
    function executeAuthorizedPayment(
        bytes32 requestId,
        bytes32 obligationId,
        address asset,
        address recipient,
        uint256 amount
    ) external returns (bytes32 settlementId);
    function pause() external;
    function unpause() external;
}

interface IExecutionModule {
    function executeAgentPayment(
        bytes32 appointmentId,
        bytes32 mandateId,
        bytes32 requestId,
        bytes32 obligationId,
        address asset,
        address recipient,
        uint256 amount,
        uint256 deadline,
        bytes calldata approval
    ) external returns (bytes32 settlementId);
}
```

The actual interface may split human-approved and autonomous calls. All payment paths must converge on the same Treasury enforcement boundary.

## 5. Payment execution algorithm

A payment must be validated at execution time, not only when a request is first created.

```text
executeAgentPayment(request):
  1. Load company and container manifest.
  2. Require company active and not paused.
  3. Require module manifest valid and current.
  4. Load agent identity; require active.
  5. Load appointment; require active and companyId matches.
  6. Require msg.sender == appointment.executionKey.
  7. Load mandate; require active and appointment/company match.
  8. Require mandate time window is valid.
  9. Require mandate.controlVersion == company.controlVersion.
 10. Require mandate version is the current approved version.
 11. Validate allowed action, asset, recipient, and amount.
 12. Validate per-transaction and cumulative spend limits.
 13. Load obligation; require approved, unpaid, same company,
     same beneficiary, same asset, and same amount.
 14. Validate required human approval over exact parameters.
 15. Validate request nonce/idempotency and deadline.
 16. Consume nonce and spending allowance.
 17. Execute token transfer from company Treasury.
 18. Mark obligation settled after successful transfer.
 19. Emit settlement event with all correlated IDs.
 20. Return settlement ID.
```

The contract must be designed carefully around revert semantics. If the token transfer fails, all state updates in the transaction must revert. Use checks-effects-interactions appropriately, safe token transfer wrappers, and reentrancy protection.

## 6. Approval model

For a human-approved payment, use typed data that binds the approver's authorization to the exact request.

Suggested signed fields:

```text
PaymentApproval {
  chainId,
  verifyingContract,
  companyId,
  controlVersion,
  treasury,
  requestId,
  obligationId,
  recipient,
  asset,
  amount,
  mandateId,
  mandateVersion,
  nonce,
  deadline
}
```

The contract must verify:

- The signer is currently authorized under company governance.
- The signature domain matches the chain and verifying contract.
- The company and control version are current.
- The request fields exactly match the signed fields.
- The nonce has not been consumed.
- The deadline has not passed.
- The relevant mandate version is still current.

A signature should not be reusable for another payment or a later control period.

## 7. Spending limit accounting

The mandate must enforce:

- Per-transaction cap.
- Daily cumulative cap.
- Monthly cumulative cap.
- Optional recipient cap.
- Optional category cap.
- Optional asset-specific cap.

The initial design should use UTC calendar windows to avoid ambiguity between agent runtime, backend, and contract. Counters must be keyed so that switching request IDs or splitting one payment into multiple requests does not bypass limits.

Be explicit about how failed transfers affect counters. Because EVM reverts roll back state, a reverted payment should not consume spend. A submitted but pending transaction should not be counted as settled spend; offchain reservation can prevent concurrent oversubscription, while onchain counters are the final execution gate.

## 8. Obligation and payment state

MVP states:

```text
Obligation:
Proposed → Approved → Settled
       └→ Cancelled (only before settlement, under authorized policy)

PaymentRequest:
Created → AwaitingApproval → Authorized → Submitted
                                      ├→ Settled
                                      ├→ Reverted
                                      └→ Expired
```

The UI must not label a payment as settled merely because it has been submitted. Use explicit statuses such as `Draft`, `AwaitingApproval`, `Ready`, `Submitted`, `Confirmed`, `Finalized`, `Failed`, and `Unknown` offchain, mapped to contract events and chain finality rules.

## 9. API design (illustrative)

Use company-scoped routes and typed payloads.

### Company

- `POST /v1/companies`
- `GET /v1/companies/{companyId}`
- `GET /v1/companies/{companyId}/modules`
- `GET /v1/companies/{companyId}/activity`

### Agents

- `POST /v1/companies/{companyId}/appointments`
- `GET /v1/companies/{companyId}/appointments`
- `POST /v1/companies/{companyId}/appointments/{appointmentId}/suspend`
- `POST /v1/companies/{companyId}/appointments/{appointmentId}/revoke`
- `POST /v1/companies/{companyId}/mandates`
- `POST /v1/companies/{companyId}/mandates/{mandateId}/revise`

### Obligations and payments

- `POST /v1/companies/{companyId}/obligations`
- `GET /v1/companies/{companyId}/obligations`
- `GET /v1/companies/{companyId}/obligations/{obligationId}`
- `POST /v1/companies/{companyId}/payment-requests`
- `GET /v1/companies/{companyId}/payment-requests/{requestId}`
- `POST /v1/companies/{companyId}/payment-requests/{requestId}/approvals`
- `POST /v1/companies/{companyId}/payment-requests/{requestId}/execute`

### Evidence

- `GET /v1/companies/{companyId}/evidence/{evidenceId}`
- `GET /v1/companies/{companyId}/obligations/{obligationId}/evidence`

These are suggested routes, not a finalized public API. Every endpoint must authenticate the caller and scope access to the requested company. Mutation endpoints should use idempotency keys.

## 10. Data model and offchain persistence

Suggested relational tables/projections:

- `companies`
- `company_modules`
- `company_governance_versions`
- `participants`
- `participation_instruments`
- `agent_identities`
- `appointments`
- `mandates`
- `obligations`
- `payment_requests`
- `approvals`
- `transactions`
- `settlements`
- `evidence_records`
- `chain_events`
- `indexer_cursors`
- `policy_versions`

Store chain-derived records with chain ID, contract address, block number, block hash, transaction hash, log index, and finality status. This allows reorg correction and traceability.

Do not store the only copy of authorization state in the database. The contract must verify the current appointment, mandate, limits, and nonce.

## 11. Evidence format

A normalized evidence package should contain:

```json
{
  "evidenceId": "...",
  "companyId": "...",
  "controlVersion": 1,
  "actionType": "TREASURY_PAYMENT",
  "actor": "agent-or-human-reference",
  "appointmentId": "...",
  "mandateId": "...",
  "mandateVersion": 1,
  "obligationId": "...",
  "paymentRequestId": "...",
  "inputHash": "0x...",
  "policyVersion": "policy-1",
  "policyDecision": "ALLOW",
  "approvalId": "...",
  "transactionHash": "0x...",
  "settlementId": "...",
  "outcome": "SETTLED",
  "createdAt": "ISO-8601 timestamp"
}
```

This schema is illustrative. Detailed invoice or employment records should be encrypted and permissioned; the onchain transaction should reference only the information required for verification.

## 12. Frontend information architecture

### MVP screens

1. **Company Home:** identity, container status, treasury balance, outstanding obligations, active CFO, recent activity.
2. **People & Agents:** participants, agent identity, company appointment, mandate summary, suspend/revoke action.
3. **Treasury:** asset balances and verified transactions.
4. **Obligations:** list, detail, approval, payment state.
5. **Approvals:** exact recipient, asset, amount, obligation, mandate, policy explanation, expiry, approve/reject.
6. **Evidence:** trace from request to settlement.
7. **Settings:** company metadata, governance, module versions, pause controls.

The UI must show the difference between proposed, approved, submitted, confirmed, finalized, and settled. It should expose why an action was denied rather than displaying a generic error.

## 13. Testing strategy

### Unit tests

- Company creation and module initialization.
- NFT transfer/approval denial.
- Container module resolution.
- Governance authorization.
- Appointment status and company binding.
- Mandate time/amount/recipient/asset validation.
- Spend counter windows.
- Approval signature validation.
- Obligation transitions.
- Treasury transfers and balance handling.

### Integration tests

- Company creation to Treasury funding.
- Appointment and mandate creation.
- Valid CFO payment.
- Human-approved payment.
- Over-limit denial.
- Revocation denial.
- Obligation duplicate-settlement denial.
- Cross-company isolation.
- Control-version change invalidates old mandate/approval.

### Fuzz and invariant tests

- Treasury cannot transfer more than its actual supported token balance.
- Settled amount never exceeds approved obligation amount.
- A request ID settles at most once.
- Mandate cumulative spend never exceeds configured limits.
- Revoked appointments never execute.
- No direct NFT holder transition occurs outside the authorized flow.
- Company A state cannot authorize Company B payments.
- Accrued entitlements survive instrument termination.

### Operational tests

- Executor crash after submission and before receipt persistence.
- Duplicate job delivery.
- RPC timeout/unknown transaction status.
- Reorg or dropped transaction.
- Indexer restart and backfill.
- Emergency revocation while the CFO runtime is offline.

## 14. Security review checklist

- Who can change the Company Container manifest?
- Who can replace the Treasury or ExecutionModule?
- Can an NFT approval or operator pathway move the Company NFT?
- Can a TBA execute arbitrary calls?
- Can an agent call Treasury through an alternate function?
- Can two simultaneous requests overspend a daily cap?
- Are spend counters keyed by company, mandate, asset, and time window correctly?
- Can an approval be replayed on another chain or contract?
- Are all version numbers included in the signature where relevant?
- Can a stale indexer cause a duplicate payment request?
- Can a token with nonstandard ERC-20 behavior break settlement accounting?
- What happens if an agent identity is globally suspended while some appointments are active?
- How are lost founder keys and compromised governance handled?
- Can a module upgrade silently change authorization semantics?

## 15. Delivery sequence

### Slice 1: Company container and treasury

Implement factory, CompanyNFT/CompanyRegistry with tokenId-keyed container record and module manifest, governance stub, Treasury, and ExecutionModule. Add a separate CompanyContainer contract only if the registry implementation proves insufficient. Test creation, resolution, isolation, and transfer denial.

### Slice 2: Agent appointment and mandate

Implement agent identity, appointment, mandate, execution keys, spend counters, and revocation. Test cross-company, limit, expiry, and revoked behavior.

### Slice 3: Obligations and settlement

Implement full-payment obligation, payment request, human approval, Treasury transfer, settlement event, and duplicate prevention.

### Slice 4: Backend and evidence

Add indexer, API, policy engine, transaction executor, evidence record, and operational reconciliation.

### Slice 5: UI and demo

Implement company home, people/agents, treasury, obligations, approvals, activity/evidence. Demonstrate the Northstar scenario using a verified test token and network.

### Slice 6: Participation

Add compensation instrument and entitlement-to-obligation path. Keep equity as an external legal-cap-table reference.

### Slice 7: Complete product extensions

Add profit/revenue participation, richer governance, acquisitions/change of control, integrations, privacy scopes, and production operations.

## 16. Demo scenario

**Northstar Systems**

- Create company and container.
- Initialize isolated Treasury with 100 test stablecoin units.
- Register two workers as participants.
- Register and appoint the AI CFO.
- Set per-transaction limit to 20 units.
- Create and approve a 15-unit worker obligation.
- Execute the 15-unit payment and verify recipient balance and Treasury balance.
- Request a 30-unit payment and show onchain rejection.
- Revoke the CFO mandate.
- Attempt another otherwise-valid payment and show onchain rejection.
- Confirm final Treasury balance is 85 units if no fees or other transfers occurred.

Before presenting this as a live integration, verify the exact test network, chain ID, token contract address, token decimals, deployed contract addresses, transaction receipts, and explorer records.

## 17. Production requirements that can wait until after the MVP

- Independent smart-contract audit and remediation.
- Formal verification or deeper invariant testing for critical modules.
- Robust governance and upgrade timelocks.
- Recovery and key-rotation mechanisms.
- Chain-specific finality and reorg policy.
- Privacy review and encrypted data lifecycle.
- Accounting/legal integrations and jurisdictional review.
- Incident response, monitoring, alerting, and operational runbooks.
- Service-level objectives and disaster recovery.
- Public SDK/API versioning and partner integration review.

The MVP must not claim these have been delivered until evidence exists.
