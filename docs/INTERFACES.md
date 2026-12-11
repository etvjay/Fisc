# v2 contract interfaces

This file is the contract between the threads building v2. It is the source of truth for every ABI
change. A thread that needs a field different from this file asks the Captain; it does not silently
diverge, because three other threads are coding against it.

v1 is live on Aevum testnet and stays live as the recorded exhibit. v2 deploys as a fresh set.

## Why v2 exists

v1 implements 9 of the 12 modules the design brief lists, and its authority model is wrong in one
concrete way: **every payment requires a controller signature**, so the "AI CFO" cannot act at all on
its own. The brief specifies three execution classes — autonomous, conditional, human authorisation —
and v1 implements only the third. v2 fixes that, adds the two missing P0/P1 modules, and makes
governance a module instead of a hardcoded address.

## 1. `CompanyGovernance` (new, P0)

Governance becomes a module resolved through the registry, so the founder model can be replaced by a
multisig or threshold model without changing any caller.

```solidity
interface ICompanyGovernance {
    /// The address whose signature currently binds this company's decisions.
    function controllerOf(uint256 companyId) external view returns (address);
    /// True when `actor` may perform a governance action for this company.
    function isGovernor(uint256 companyId, address actor) external view returns (bool);
}

contract FounderGovernance is ICompanyGovernance {
    error NotFounder(uint256 companyId, address caller);
    error NotPendingFounder(uint256 companyId);
    error ZeroAddress();

    event FounderTransferProposed(uint256 indexed companyId, address indexed from, address indexed to);
    event FounderTransferred(uint256 indexed companyId, address indexed from, address indexed to);

    /// Called once by the factory at company creation.
    function initialize(uint256 companyId, address founder) external;   // factory-only
    /// Timelocked rotation. Fixes v1's "a lost controller key bricks the treasury".
    function proposeFounder(uint256 companyId, address next) external;  // founder-only
    function acceptFounder(uint256 companyId) external;                 // pending founder only, once matured
    function cancelFounderTransfer(uint256 companyId) external;         // founder-only
    function setRotationTimelock(uint256 companyId, uint64 proposeDelay, uint64 proposalWindow) external;
    function pendingFounderOf(uint256 companyId) external view returns (address);
    function pendingTransferOf(uint256 companyId) external view returns (Proposal memory);
    function timelockOf(uint256 companyId) external view returns (Timelock memory);
}
```

- `acceptFounder` **must** bump the company's `controlVersion`, so every approval signed under the old
  founder goes stale. This is the invariant the whole design rests on. It also bumps `governanceVersion`.
- A proposal is not acceptable until it has matured for the delay in force **when it was made**, and it
  expires after that proposal's window. Read `pendingTransferOf` for `readyAt` / `expiresAt`; do not
  guess from `timelockOf`, which describes the next proposal, not a live one. Defaults: 2 days and
  7 days, `RotationNotYetDue` / `RotationExpired` on the two edges.
- The controller may be a contract (a Safe, a board). Every controller-only call below must then be
  made by that contract, and its signature on a payment is checked through EIP-1271 rather than
  `ecrecover`.
- `CompanyRegistry.controllerOf(companyId)` now reads `governance.controllerOf(companyId)`. The
  registry stores the governance address in the module manifest at creation.

## 2. `MandateRegistry` (changed)

Two new fields, both meaningful only in combination with the unchanged caps:

```solidity
struct Mandate {
    // ... existing: mandateId, companyId, version, asset, perTxCap, dailyCap, monthlyCap,
    //               validFrom, validUntil, status, issuedAtControlVersion, createdAt
    uint256 autonomousLimit;   // at or below this, the agent's own signature suffices
    uint256 conditionalLimit;  // at or below this, the controller's signature suffices
    // above conditionalLimit, a controller signature is also required, but the mandate
    // records that the payment is exceptional (emit-only distinction in v2)
}
```

Invariants, enforced on `issue` and `revise`:

- `autonomousLimit <= conditionalLimit <= perTxCap`.
- `autonomousLimit = 0` means no autonomous spending (the v1 behaviour).

New view:

```solidity
enum AuthorityClass { None, Autonomous, Conditional, Human }

/// What class a payment of `amount` falls into for this mandate, right now.
/// Reverts like `consume` for a dead/expired/suspended mandate so callers get one reason.
function authorityClass(uint256 mandateId, uint256 amount, uint256 timestamp)
    external view returns (AuthorityClass);
```

Also add the two limit categories the brief lists and v1 lacks:

```solidity
mapping(uint256 mandateId => mapping(address recipient => uint256 cap)) private _recipientCap;
mapping(uint256 mandateId => mapping(bytes32 category => uint256 cap)) private _categoryCap;
function setRecipientCap(uint256 mandateId, address recipient, uint256 cap) external; // controller
function setCategoryCap(uint256 mandateId, bytes32 category, uint256 cap) external;   // controller
```

A cap of `0` means "no specific cap"; the per-tx and window caps still apply. New errors:
`RecipientCapExceeded(recipient, projected, cap)`, `CategoryCapExceeded(category, projected, cap)`.

`consume` takes one struct rather than positional arguments, so the call stays readable as the gate
grows. As built:

```solidity
struct Spend {
    uint256 companyId;
    uint256 mandateId;
    uint256 expectedVersion;
    address asset;
    uint256 amount;
    address recipient;
    bytes32 category;
    uint256 timestamp;
}

/// Charges the caps and returns the authority class the payment was admitted under.
function consume(Spend calldata s) external returns (AuthorityClass);
```

**Scoping, as built and deliberately asymmetric.** The *caps* are mandate-scoped, because a mandate's
terms are what the company agreed to. The *spend counters* are company-scoped per asset, because a
mandate revision must not reset a running total — keying the counter by mandate id would let a revise
clear a recipient's accrued spend and route around the cap. That is a cap bypass, and
`test_limit*` covers it.

## 3. `ExecutionModule` (changed)

Still **one** chokepoint. The authority class changes *who must sign*, not which checks run.

```solidity
/// Settle one approved obligation. The required signer is decided by the mandate:
///   Autonomous  -> the signature must recover to msg.sender, which must be the appointed key
///   Conditional -> the signature must recover to the company controller
///   Human       -> the signature must recover to the company controller
function executePayment(
    PaymentApprovalLib.PaymentApproval calldata approval,
    bytes calldata signature
) external nonReentrant returns (bytes32 settlementDigest);
```

The Human class is strengthened beyond "the controller signs": a payment above `conditionalLimit` also
requires that the **obligation was proposed by the controller**, so an agent cannot originate a large
payment at all. The AI may not bring its own exceptional transaction into existence
(00-CURRENT-BASELINE 6.4). This needs the obligation's proposer on record — see section 4a.

The autonomous path is deliberately narrow. A payment qualifies as autonomous only when **both**:

1. `amount <= mandate.autonomousLimit`, and
2. the recipient has at least one prior `PaymentSettled` from this company
   (`mapping(address => uint256) public paidCount` maintained by the module).

That second condition is the point: a hijacked agent cannot autonomously pay a stranger, because a
stranger has never been paid. It can only autonomously repeat a payee the company already approved.
This is a deliberate, testable definition, and the limitation is documented.

`PaymentApproval` gains one field, so **the typehash changes**:

```solidity
struct PaymentApproval {
    uint256 companyId;
    address treasury;
    uint256 obligationId;
    bytes32 requestId;
    address recipient;
    address asset;
    uint256 amount;
    bytes32 category;
    uint256 mandateId;
    uint256 mandateVersion;
    uint256 controlVersion;
    uint256 nonce;
    uint256 deadline;
}
```

`PaymentSettled` gains `uint8 authorityClass` and `bytes32 category`.

## 3a. `ObligationManager` (changed)

SPEC.md section 4.9 requires `createdBy` on an obligation and SPEC.md section 4.10 requires a category
so category caps mean something. v1 records neither.

```solidity
struct Obligation {
    // ... existing: obligationId, companyId, beneficiary, asset, amount, termsHash,
    //               status, dueDate, settledAt
    address createdBy;      // who proposed it; the Human authority class compares this to the controller
    bytes32 category;       // e.g. keccak256("compensation"), used by category caps
}
```

`propose` records `msg.sender` as `createdBy`. `executePayment` passes the obligation's `category` into
`consume` and requires the approval's `category` to equal it.


### 3a-ii. Exact event signatures (authoritative)

These are read from `contracts/src/` at the commit that implemented them, and the topic hashes are
computed from those signatures rather than transcribed. **Correction of record:** an earlier version of
this section published a `PaymentSettled` with `category` before `authorityClass` and `approvalDigest`
last. The contracts emit the order below, so this section was wrong and the implementation is right;
the topics here are the true ones.

```solidity
event PaymentSettled(
    uint256 indexed companyId,
    uint256 indexed obligationId,
    bytes32 indexed requestId,
    uint256 mandateId,
    uint256 mandateVersion,
    uint256 agentId,
    address recipient,
    address asset,
    uint256 amount,
    uint8 authorityClass,
    bytes32 category,
    uint256 controlVersion,
    uint256 nonce,
    bytes32 approvalDigest
);
// topic0 0xb70b3d85403e6c826a338df0ca4f210fec1243e7a391b1056008d8ab497bfd96

event PaymentDenied(
    uint256 indexed companyId,
    uint256 indexed obligationId,
    bytes32 indexed requestId,
    uint8 authorityClass,
    bytes4 reason,
    bytes32 approvalDigest
);
// topic0 0x22b2a4038e7f8a91f5f6edc3442218ef01b5a1eda6b2b3c606e941c0eafbd987

event EvidenceRecorded(
    bytes32 indexed settlementDigest,
    uint256 indexed companyId,
    uint256 indexed obligationId,
    address actor,
    uint8 decision,
    uint8 authorityClass
);
// topic0 0xf962225ec88a38b826e93892dd07e3da4b369c3ec0161ba663612d0a14cdb68f

event FounderTransferProposed(uint256 indexed companyId, address indexed from, address indexed to);
// topic0 0x2aa542cdf6882d89c2baf89ddd871e5ee77b30d4684d255eabc391e970510dba
event FounderTransferred(uint256 indexed companyId, address indexed from, address indexed to);
// topic0 0x164bdebad3f8239f2092a69f6b39fd3bc59b24a3ad7b94534fab4f421efe1456
event FounderTransferCancelled(uint256 indexed companyId, address indexed from, address indexed to);
// topic0 0xc6b8d08affe3c409463c674c2f857f793efacf7fad700272968a962d38916303
```

`EvidenceRecorded` carries the ids, the actor, the decision and the class (v3 added `actor`; the v2
topic `0x3f1e5f36…` is dead and a client still listening for it will decode nothing). The context commitment itself
(`contextHash`, `policyVersion`, `requestId`, `recordedAt`) is readable with
`evidenceOf(settlementDigest)` and is not in the log, so an indexer that needs it must make that call
once per settlement rather than expect it in the event.

**A refusal is two transactions, not one.** The refused payment is a status-0 transaction and emits
nothing at all. Its evidence is recorded separately: the appointed execution key calls
`recordDenial(approval, signature)`, a transaction that succeeds, re-derives the refusal onchain, and
reverts `DenialWouldSucceed` if the payment would actually have settled — so a denial cannot be forged.
That call writes `PaymentDenied` and the Evidence record.

Two consequences the activity view must not get wrong: a status-0 refusal can exist with **no**
`PaymentDenied` if the agent never reports it, and a **policy denial decided off chain has nothing
onchain at all**, because the module can only re-derive the gates it can evaluate on chain.

## 4. `ParticipationRegistry` (new, P1)

Typed instruments, because the brief forbids encoding different legal instruments in one opaque blob.

```solidity
enum InstrumentType { None, Compensation, EquityReference, ProfitParticipation, RevenueParticipation }
enum Status { None, Proposed, Accepted, Active, Suspended, Terminated, Expired }

struct Instrument {
    uint256 instrumentId;
    uint256 companyId;
    address participant;
    InstrumentType kind;
    bytes32 termsHash;      // the document stays offchain; only the commitment is onchain
    uint64 effectiveFrom;
    uint64 effectiveUntil;
    Status status;
    uint256 accruedAmount;  // preserved on termination
    uint256 version;
}

function propose(uint256 companyId, address participant, InstrumentType kind,
                 bytes32 termsHash, uint64 from, uint64 until) external returns (uint256);
function accept(uint256 instrumentId) external;        // participant only
function activate(uint256 instrumentId) external;      // controller only
function suspend(uint256 instrumentId) external;       // controller only
function resume(uint256 instrumentId) external;        // controller only
function terminate(uint256 instrumentId) external;     // controller only; preserves accruedAmount
function accrue(uint256 instrumentId, uint256 amount) external; // controller only, Active only
function instrumentOf(uint256 instrumentId) external view returns (Instrument memory);
function instrumentsOf(uint256 companyId) external view returns (uint256[] memory);
```

`terminate` sets `status = Terminated` and leaves `accruedAmount` untouched — the brief's
"terminating an instrument must not delete accrued entitlements". A test must assert exactly that.

MVP uses `Compensation` for the demo; the other three are typed and stored but have no calculation
engine, and the docs say so.

## 5. `EvidenceRegistry` (new, P1)

One record per settlement, written by the execution module, so a settlement's context commitment is
onchain without publishing the context.

```solidity
struct Evidence {
    bytes32 settlementDigest;   // the EIP-712 digest that was verified
    uint256 companyId;
    uint256 obligationId;
    bytes32 requestId;
    bytes32 contextHash;        // hash of the obligation context the agent read
    bytes32 policyVersion;      // hash of the policy ruleset in force
    uint8   decision;           // 1 allowed, 2 denied (denials are recorded too)
    uint8   authorityClass;
    uint64  recordedAt;
}

function record(Evidence calldata e) external;   // execution module only
function evidenceOf(bytes32 settlementDigest) external view returns (Evidence memory);
function evidenceOfCompany(uint256 companyId) external view returns (bytes32[] memory);
```

Denials are recorded too, so a refused payment leaves an onchain commitment as well as a status-0
transaction.

## 6. `CompanyRegistry` (changed)

- `governanceOf(companyId)` added; the manifest struct gains `governance`.
- Manifest gains `uint64 manifestVersion`, bumped by every `setManifest`.
- `controllerOf` delegates to governance.
- `pause`/`unpause` per company, controller-only, checked by the execution module. (`FR-07` step 1.)

## 7. What does not change

The treasury, the NFT, the factory's atomicity, the obligation state machine, the EIP-712 domain
(`ProgrammableCompanyOS` / `1`), and the UTC window arithmetic. `CompanyTreasury` stays module-only
with no rescue path: that is what makes revocation mean something, and it is the property company 1 on
the live chain demonstrates.

`CompanyTreasury.execute` measures both balance deltas around its `safeTransfer` and adds two errors,
so a token that does not deliver what it was asked to cannot settle an obligation:
`TransferShortfall(address asset, address recipient, uint256 requested, uint256 received)` when the
payee gains less than the amount the mandate was charged, and
`TransferOverdraw(address asset, uint256 requested, uint256 debited)` when this treasury loses more.
Both revert the whole settlement. The event surface is unchanged.

## 8. The offchain contract

`docs/API.md` (written by the offchain thread) must expose, at minimum:

| Endpoint | Returns |
|---|---|
| `GET /companies/:id` | identity, controller, governance, status, controlVersion, treasury address and balance, manifest version |
| `GET /companies/:id/agents` | agent ids, operators, appointments, execution keys, mandate summary and authority class |
| `GET /companies/:id/treasury` | balance, asset, settled totals, cap headroom for the current UTC window |
| `GET /companies/:id/obligations` | id, beneficiary, amount, status, settledAt |
| `GET /companies/:id/approvals` | pending and recent approvals with the exact bound tuple |
| `GET /companies/:id/activity` | the merged event timeline, newest first, with tx hashes |
| `GET /settlements/:digest/evidence` | the onchain Evidence record plus the offchain context it commits to |
| `POST /companies/:id/run` | run the CFO: intents, policy decisions, and what was executed |

The indexer reads events in chunks of at most 1,000 blocks (the platform's `eth_getLogs` cap), tracks
the last processed block hash, and re-reads a window on a hash mismatch so a reorg cannot create false
finality.

---

# v3 — domain-model closure against SPEC

v3 exists for one reason: SPEC.md names entities and fields that v2 does not model. It is a **fresh
deployment**, like v2 was. v1 and v2 both stay on chain untouched.

Read this section before writing v3 code. It is written first and implemented second, so where the two
disagree the implementation is the bug — and `test/InterfacesDoc.t.sol` fails the suite when a published
topic0 disagrees with the build.

### 3a-iii. v3 event signatures

New, or changed shape in v3. A client that registered any of these against v2 must re-register them.

```solidity
event ObligationProposed(
    uint256 indexed obligationId,
    uint256 indexed companyId,
    address indexed beneficiary,
    address asset,
    uint256 totalAmount,
    bytes32 requestId
);
// topic0 0x7812cf24f0be14c4bc8e0414b945ed2aea5c00b0c5feac96db9230a06bf7e701

event ObligationFunded(uint256 indexed obligationId, uint256 indexed companyId, uint256 available);
// topic0 0x069aa65509c4136e6eab109308ada7a19f4c7f18db261b742500d41571e82103

event ObligationSettled(
    uint256 indexed obligationId,
    uint256 indexed companyId,
    bytes32 indexed requestId,
    address beneficiary,
    address asset,
    uint256 totalAmount,
    uint256 settledAmount
);
// topic0 0x07207958a0bb63eb27f4d077a3c7ac9baa45e210e5931cef75d25aa942067d1f

event ParticipantRegistered(
    uint256 indexed participantId,
    uint256 indexed companyId,
    address indexed account,
    bytes32 role
);
// topic0 0x058b3152ad1b8d359d4e83136c2e0696b6f07d85a38637b2de7ead050acd2911

event ParticipantStatusChanged(uint256 indexed participantId, uint256 indexed companyId, uint8 status);
// topic0 0xa122053ab492abcd16d5614e0fdf6c56b5d32c9ff5348e76ff0ba2296974d22d

event AgentAppointed(
    uint256 indexed appointmentId,
    uint256 indexed companyId,
    uint256 indexed agentId,
    address executionKey,
    uint64 expiresAt,
    uint256 controlVersion
);
// topic0 0xcd978eddd2f9d12601c8c04cc8866ee904c8ab1bbab53474291e1383a47f50bf

event AppointmentRevoked(
    uint256 indexed appointmentId,
    uint256 indexed companyId,
    uint256 indexed agentId,
    uint256 controlVersion
);
// topic0 0x4431ff77da46905ca33e581d61fbc41ad7039675eebd524e18df2f944cc3e49f

event AppointmentMandateUpdated(uint256 indexed appointmentId, uint256 indexed mandateId, uint256 mandateVersion);
// topic0 0x2731829624dee6cfcbdae9112fca2d6afb55bec313e2396d066bee9a6da001d7

event CompanyStatusChanged(uint256 indexed companyId, uint8 status);
// topic0 0x52e678fe02dc9e7eb419188513983e4f05a4b4e48a6a43d26b35393eb1a80a1e

event RecipientAllowedSet(uint256 indexed mandateId, address indexed recipient, bool allowed);
// topic0 0xe05610ff269a83d38419f071ceff6ece813921a03938f22c4bea12ff2d848bac

// Authority layer — governance and agent versions, and the rotation timelock.
event GovernanceVersionBumped(uint256 indexed companyId, uint64 version, address indexed by);
// topic0 0x0b211798503a02abf0134c74120d9e7b17c98efc72aad755bd6244fdb2035d9e

event AgentImplementationSet(
    uint256 indexed appointmentId,
    uint256 indexed companyId,
    uint256 indexed agentId,
    bytes32 implementationVersion
);
// topic0 0xb6af1d2016fc8af854ac897307c57cf01f95c31bf6469b7891448f943df0cb90

event RotationTimelockSet(
    uint256 indexed companyId, uint64 proposeDelay, uint64 proposalWindow, uint64 governanceVersion
);
// topic0 0x17ec1e9b7fe19bd30de2896171097e793ce630d47f72ad6aa798ab3280f6ebbe
```

`CompanyStatusChanged` and `ParticipantStatusChanged` carry the enum as `uint8`; the member order is
`None, Created, Active, Suspended, Closed` and `None, Proposed, Active, Suspended, Terminated`
respectively. Read the enum from the contract, not from memory.

## 9.0 What does not change

`ExecutionModule` remains the single chokepoint and `PaymentApproval` keeps its exact v2 shape and
typehash: SPEC 4.10 defines the payment request with `recipient` and `amount`, so the approval is not
touched by the obligation rename. The EIP-712 domain stays `ProgrammableCompanyOS` / `1`. The treasury
stays module-only with no rescue path. `SystemBootstrap` still deploys the set, for the same EIP-3860
reason.

## 9.1 `ParticipantRegistry` (new) — SPEC 4.4

A participant is a person or entity the company has a relationship with. Private identity documents
stay offchain; the chain holds the minimum commitment.

```solidity
enum Status { None, Proposed, Active, Suspended, Terminated }

struct Participant {
    uint256 participantId;   // monotonic, global
    uint256 companyId;
    address account;         // the address, or a commitment if the participant is pseudonymous
    bytes32 role;            // bytes32 category, e.g. keccak256("contractor")
    bytes32 consentRef;      // visibility / consent / privacy-policy reference
    Status status;
    uint64 createdAt;
    uint64 terminatedAt;
}

function register(uint256 companyId, address account, bytes32 role, bytes32 consentRef)
    external returns (uint256 participantId);           // controller only
function setStatus(uint256 participantId, Status status) external;   // controller only
function participantOf(uint256 participantId) external view returns (Participant memory);
function participantsOf(uint256 companyId) external view returns (uint256[] memory);
function activeParticipantCount(uint256 companyId) external view returns (uint256);
```

Rules:

- `Terminated` is terminal. A terminated participant cannot be reactivated; register a new one.
- Moving to `Terminated` records `terminatedAt` and never touches financial history.
- `ParticipationRegistry` links to it: see 9.4.

## 9.2 `ObligationManager` (changed) — SPEC 4.9, 5.6

Field names are renamed to the clause's own vocabulary. This is a breaking change for every client
that reads an obligation.

```solidity
struct Obligation {
    uint256 obligationId;
    uint256 companyId;
    address beneficiary;     // was: recipient
    address asset;
    uint256 totalAmount;     // was: amount
    uint256 settledAmount;   // cumulative; 0 until the first settlement, == totalAmount when settled
    bytes32 requestId;
    bytes32 category;
    bytes32 termsHash;       // new: commitment to the obligation document
    address createdBy;
    uint64 dueDate;          // new
    Status status;           // see below, Funded inserted
    uint64 createdAt;
    uint64 settledAt;
}
```

`Status` gains `Funded` between `Approved` and `Settled`: `None, Proposed, Approved, Funded, Settled,
Cancelled`. v4 appends `PartiallySettled` after `Cancelled` (see 9.11), so no ordinal above moves.

**On `Funded` — the state the Captain asked me to justify rather than ship dead.** Without partial
settlement a "funded" state that is entered and left inside one transaction is unobservable, and one
that is merely a label would be a claim that the treasury holds the money when nothing has checked. So
`markFunded` is an **attestation with a check**: it requires `treasury.balanceOf(asset) >= totalAmount`
at that moment, and it does not block settlement. `Approved` and `Funded` are both settleable, because
requiring the attestation first would break the autonomous class — the agent would have to wait for a
human to press a button before a payment it is allowed to make alone. The state is therefore honest
(it records that someone verified solvency at a time) and it is never a gate. `settledAmount` accumulates per settlement as of v4; see 9.11.

```solidity
function markFunded(uint256 obligationId) external;   // controller, Approved -> Funded, checks balance
```

## 9.3 `AppointmentRegistry` (changed) — SPEC 4.7

```solidity
enum Status { None, Pending, Active, Suspended, Revoked, Expired }

struct Appointment {
    uint256 appointmentId;   // monotonic
    uint256 companyId;
    uint256 agentId;
    address executionKey;
    uint256 mandateId;       // current mandate, kept current by MandateRegistry
    uint256 mandateVersion;
    Status status;
    uint64 createdAt;
    uint64 expiresAt;        // 0 = no expiry
}
```

- `appoint(companyId, agentId, executionKey, expiresAt)` returns `appointmentId` and records the
  company's current mandate. `MandateRegistry.issue`/`revise` update `mandateId`/`mandateVersion` on
  every appointment of that company, so the field is always current rather than a snapshot.
- The boolean is gone: `isAppointed(a, g)` now means `status == Active` and not expired.
- `executionKey` is still the onchain caller. An expired or revoked appointment resolves to zero in
  `agentOfKey`, so the ExecutionModule refuses it at the caller gate before anything else runs.

## 9.4 `ParticipationRegistry` (changed) — SPEC 4.5, 5.7

`propose` takes a `participantId` instead of a bare address, and `Instrument` carries it.

```solidity
function propose(uint256 companyId, uint256 participantId, InstrumentType kind, bytes32 termsHash,
                 uint64 from, uint64 until) external returns (uint256);
```

- An unknown participant reverts `UnknownParticipant`.
- A `Terminated` participant reverts `ParticipantTerminated`. Accrual on their instrument still stands;
  only new instruments are refused.
- `Instrument.participantId` is added and `Instrument.participant` (address) is kept, resolved at
  propose time, so a client that only needs the payee address does not have to call two contracts.

## 9.5 `CompanyRegistry` (changed) — SPEC 4.1, 5.1

```solidity
enum CompanyStatus { None, Created, Active, Suspended, Closed }
```

- `register` creates the company as `Created`; the first mandate issued moves it to `Active`.
- `pause` → `Suspended`, `unpause` → `Active`. Both keep their current meaning for settlement.
- `close(companyId)` is controller-only, from `Active` or `Suspended`, and terminal.
- **Closing erases nothing.** Obligations, evidence records, participation instruments and control
  history all remain readable. `Closed` blocks new payments and new obligations; it does not delete.
- A `Closed` company refuses issuance of a mandate (`CompanyClosed`), and the ExecutionModule refuses
  payment with `CompanyClosed` before any other gate.

`CompanyStatus` is separate from `MandateRegistry.isHalted`: a revoke latches the *spending authority*,
a close ends the *company*. A closed company that was never revoked still cannot pay.

## 9.6 `MandateRegistry` (changed) — SPEC 4.8

Allowed-recipient rules, alongside the caps that already exist.

```solidity
function setRecipientAllowed(uint256 mandateId, address recipient, bool allowed) external; // controller
function isRecipientAllowed(uint256 mandateId, address recipient) external view returns (bool);
```

- If a mandate has **any** allowlisted recipient, a payment must be to one of them, or it reverts
  `RecipientNotAllowed(recipient)`. If it has none, the caps govern exactly as they do today.
- The allowlist is checked in `consume` and mirrored in `previewConsume`, so a denial records the right
  gate.
- Changing the allowlist bumps the control epoch, like every other authority change.

## 9.7 `EvidenceRegistry` (changed) — SPEC 4.12

```solidity
struct Evidence {
    bytes32 settlementDigest;
    uint256 companyId;
    uint256 controlVersion;   // new
    uint256 obligationId;
    bytes32 requestId;
    address actor;            // new: the address that authorised (controller or execution key)
    bytes32 contextHash;
    bytes32 policyVersion;
    bytes32 storageRef;       // new: location/retention reference for the offchain record
    uint8 decision;
    uint8 authorityClass;
    uint64 recordedAt;
}
```

`actor` is the recovered signer for a Conditional/Human payment and the execution key for an Autonomous
one: whoever actually authorised, not whoever submitted.

**The transaction hash cannot be in the record.** It is a function of the signed transaction, which
does not exist while the transaction is executing. SPEC 4.12 lists it as a logical field, and it is
satisfied by the chain itself: the `EvidenceRecorded` event is in the same transaction, so the hash is
the log's `transactionHash`. Anything else would be a fabricated value.

## 9.8 `companyId` stays `uint256` — a documented deviation from SPEC 4.1

SPEC 4.1 asks for `companyId: bytes32`. I am keeping `uint256` for v3 and recording the deviation, for
three reasons:

1. **It buys nothing behavioural.** The id is opaque and permanent either way. `bytes32(uint256(id))`
   is not a better identifier than `uint256(id)`; it is the same number with more zeros.
2. **It is not a local change.** The id appears in every event topic, every mapping key, every test
   fixture, all three offchain threads' code, the API path param and the indexer's schema. Changing it
   eleven hours from a deadline would put a rename through four codebases at once for zero gain.
3. **The reverse is cheap later.** If a bytes32 id ever becomes necessary — a content-addressed
   company, or an id that must carry provenance — the migration is `bytes32(uint256(id))` and the
   registry can expose both during a transition.

Everything else in SPEC 4.1 is implemented: `companyTokenId`, manifest, `treasury`, `governance`,
`executionModule`, controller, `status`, `controlVersion`, `createdAt`.

## 9.9 Events published by v3

Every event listed here is added to section 3a-ii with its computed topic0 when the implementation
lands, and `test/InterfacesDoc.t.sol` enforces that the two agree. The v2 events that change shape
(`ObligationSettled`, `EvidenceRecorded`, `Appointment*`, `MandateIssued`) get new topic0s; clients
must re-register them rather than assume the v2 hashes.

## 9.10 The v2 → v3 funding migration

v2 company 1 is halted and its 150,000 tUSD8 is permanently immovable, by the same design that makes
revocation mean something. v3 is therefore funded from v2 company 2's 400,000, settled out under its
still-active mandate by `script/MigrateV2ToV3.s.sol`. Rehearsals use 0.4 tUSD8, not 0.6.

## 9.11 v4 — settlement depth: partial, recurring, multi-asset

Three additions, no change to `PaymentApproval`. The EIP-712 domain stays
`("ProgrammableCompanyOS", "1")`, so a v3-signed approval still verifies against a v4 module.

### Partial settlement

`markSettled(obligationId, amount)` records a settlement of `amount`, not the whole obligation.
`Obligation.settledAmount` accumulates; `Status.PartiallySettled` (appended AFTER `Cancelled`, so
`Settled == 4` and `Cancelled == 5` are unchanged) holds the middle state. `requireSettleable`'s last
argument is the settlement amount, checked against the remainder. `remainingOf(id)` returns what is
still owed. `ObligationSettled` fires once per settlement with the cumulative `settledAmount`.

### Recurring obligations

```solidity
function createSchedule(uint256 companyId, address beneficiary, address asset, uint256 amount,
    bytes32 category, uint64 interval, uint64 start, uint64 end, uint32 maxRuns)
    external returns (uint256 scheduleId);                                        // controller only
function runSchedule(uint256 scheduleId) external returns (uint256 obligationId); // permissionless
function cancelSchedule(uint256 scheduleId) external;                            // controller only

function scheduleOf(uint256 scheduleId) external view returns (Schedule memory);
function runsRemaining(uint256 scheduleId) external view returns (uint32);
function nextRunAt(uint256 scheduleId) external view returns (uint64);

enum ScheduleStatus { None, Active, Cancelled, Completed }
```

`runSchedule` writes ONE ordinary `Approved` obligation (category = the schedule's, `createdBy` = the
schedule's creator) and moves no money. The payment is still `executePayment` against that obligation,
so the mandate's caps and the authority class apply unchanged. A run id is
`keccak256("fisc.schedule.run", scheduleId, runIndex)`; the indexer that joins `ScheduleRan` to
`PaymentSettled` should correlate on `obligationId`.

### Multi-asset mandates

```solidity
struct AssetPolicy { uint256 perTxCap; uint256 dailyCap; uint256 monthlyCap; bool covered; }
struct AssetCaps   { address asset; uint256 perTxCap; uint256 dailyCap; uint256 monthlyCap; }

function issueMulti(uint256 companyId, AssetCaps[] caps, uint256 autonomousLimit,
    uint256 conditionalLimit, uint64 validFrom, uint64 validUntil) external returns (uint256);
function reviseMulti(uint256 companyId, AssetCaps[] caps, uint256 autonomousLimit,
    uint256 conditionalLimit, uint64 validFrom, uint64 validUntil) external returns (uint256);
function coverAsset(uint256 mandateId, AssetCaps caps) external;                  // controller only

function assetPolicyOf(uint256 mandateId, address asset) external view returns (AssetPolicy memory);
function isAssetCovered(uint256 mandateId, address asset) external view returns (bool);
function coveredAssets(uint256 mandateId) external view returns (address[] memory);
function headroomFor(uint256 companyId, uint256 mandateId, address asset, uint256 timestamp)
    external view returns (uint256 dailyRemaining, uint256 monthlyRemaining);
```

`Mandate.asset` and `Mandate.perTxCap/dailyCap/monthlyCap` are the PRIMARY asset's (first entry) and
still decode exactly as before. Caps for every asset live in `assetPolicyOf`. `consume`,
`previewConsume` and `headroomFor` refuse an asset the mandate does not cover with
`MandateAssetMismatch(mandateId, primary, actual)` — the same selector v3 used, so a client that
already handles it needs no change. Authority bands are mandate-wide, not per asset.

### 3a-iv. v4 signatures (authoritative)

New declarations only; no v3 signature changed shape.

```solidity
event ScheduleCreated(
    uint256 indexed scheduleId,
    uint256 indexed companyId,
    address indexed beneficiary,
    address asset,
    uint256 amount,
    bytes32 category,
    uint64 interval,
    uint64 start,
    uint64 end,
    uint32 maxRuns
);
// topic0 0xad8b74f46e27f0899b5745ca1440de04facfcca4e3edced2310331a3c0996e48

event ScheduleRan(uint256 indexed scheduleId, uint256 indexed companyId, uint256 indexed obligationId, uint32 runIndex);
// topic0 0x8fb4e0cf48c1ecd3d4ba399515ff0fdb6a4a150bb1918c9b4f16de1cd35c84b8

event ScheduleCancelled(uint256 indexed scheduleId, uint256 indexed companyId, uint32 runsDone);
// topic0 0x5fa4c7e98fc4e81ab14169b5b5ff7c23d91d5e367b723b28520daf20915aab54

event ScheduleCompleted(uint256 indexed scheduleId, uint256 indexed companyId, uint32 runsDone);
// topic0 0xbc94e3eec3f6184b4135aadb605dd0c39fd9886f08a57d30cf70aa0a28a3b1fd

event MandateAssetCovered(
    uint256 indexed mandateId, address indexed asset, uint256 perTxCap, uint256 dailyCap, uint256 monthlyCap
);
// topic0 0xd878253b62fd61f45476df3ec6d372f78398d24a1f9f514262a1d710a890f665
```

<!-- end of v4 events -->
## 9.12 `AcquisitionManager` (new, P2) — the change-of-control workflow

Added for the sixteen-invariant gap the baseline names in section 10: without an acquisition path,
"a control change requires the company's approved transition path" cannot hold. The module is
appended to the deploy sequence after the factory, so an existing eleven-slot set keeps every
address at the same nonce and is finished by deploying one more contract.

It does **not** move control itself. `CompanyRegistry.controllerOf` delegates to the governance
module and the registry's epoch is bumped only by its registered mutators; the handover is
`FounderGovernance.proposeFounder` -> `acceptFounder`, unchanged. The manager verifies and records it.

`acceptFounder` consults `AcquisitionManager.approvedAcquirerOf(companyId)`: while an approved
acquisition governs the company and the approving controller still holds it, only the named acquirer
may accept, and any other nominee reverts `AcquisitionNomineeMismatch`. With no approved acquisition
— none at all, or one still pending — the rotation is a recovery, is allowed, and emits
`ControlChangeOutsideAcquisition`. The gate's one dead end is bounded by the proposal's expiry, after
which `approvedAcquirerOf` answers zero again.

Event signatures, topic0 computed from the compiled ABI:

```solidity
event AcquisitionProposed(
    uint256 indexed proposalId,
    uint256 indexed companyId,
    address indexed proposer,
    address acquirer,
    address considerationAsset,
    uint256 considerationAmount,
    bytes32 termsHash,
    uint64 expiresAt
);
// topic0 0x9bfcc65d242a48b669faa59cbcf6013b0427b803186832ebbbc5fe0feda9dfdf

event DueDiligenceGranted(
    uint256 indexed proposalId, uint256 indexed companyId, address indexed grantee, bytes32 scope, uint64 expiresAt
);
// topic0 0x5831abab2778948463153e9ac3f2b37eb173540231ee3112f91e4f214dcf4a44

event DueDiligenceRevoked(
    uint256 indexed proposalId, uint256 indexed companyId, address indexed grantee, bytes32 scope
);
// topic0 0x551e20db45e45021d8d62c71820ea6744d8b493fbbcabd1d680c3084a07f165d

event AcquisitionApproved(
    uint256 indexed proposalId, uint256 indexed companyId, address indexed approver, uint256 approvalEpoch
);
// topic0 0xefc04c02f6c7769d94d275cd20e6dca3c5a26f6b1c7f1815c8fea3bee3b9eada

event ConsiderationRecorded(
    uint256 indexed proposalId,
    uint256 indexed companyId,
    address asset,
    uint256 amount,
    bool escrowed,
    bytes32 considerationHash
);
// topic0 0x3f2693655e7654a3f7bf486f725cba3045a9524ab2e1e063a7ee85b7d6e20f5c

event ObligationReconciled(
    uint256 indexed proposalId,
    uint256 indexed companyId,
    bytes32 reconciliationHash,
    uint256 openObligations,
    uint256 inheritedMandateId,
    uint256 inheritedAgentCount
);
// topic0 0xac8f081e71723c3056e744fafe0c2014c383e24508ef55dd5902afcdf18f02e4

event AuthoritiesFrozen(uint256 indexed proposalId, uint256 indexed companyId, uint256 agentCount, bytes32 rotationHash);
// topic0 0xa66c7223b2c1c708b81ed5aff46ab9921847d69158d3c9245c2cbb5fb35711b7

event AcquisitionCompleted(
    uint256 indexed proposalId,
    uint256 indexed companyId,
    address indexed previousController,
    address acquirer,
    uint256 approvalEpoch,
    uint256 transferEpoch,
    bytes32 reconciliationHash
);
// topic0 0x0a5b43ef842d115c518ca05a1ebeabd9e9f9f68309fc41929c18fe5886f865ea

event AcquisitionRejected(uint256 indexed proposalId, uint256 indexed companyId, address indexed by);
// topic0 0x9484104a0333d097c96ba863060f9d19616d9b64a158d0750ef28b4b7ef25f2d

event AcquisitionCancelled(uint256 indexed proposalId, uint256 indexed companyId, address indexed by);
// topic0 0x8da6b76c4eaa573272537fead0e580a35360def442ec49584af5400e78b2fdda

event AcquisitionExpired(uint256 indexed proposalId, uint256 indexed companyId);
// topic0 0xe45457484fdf5b630231621d9c485a6ce2c947777bc7601b5d7bddd47300bd22
```

`AcquisitionCompleted` is the successor's receipt: it names the previous controller, both epochs and
the reconciliation hash, and it is the only event that means control actually moved under an approved
acquisition.

Emitted by `FounderGovernance`, listed here because they exist for the acquisition path:

```solidity
event AcquisitionBound(address indexed acquisition);
// topic0 0x816eb1241d41bc8f6e0d1fb9d9abdb48913588110f6637fff4c2820bd61f31fd

event ControlChangeOutsideAcquisition(uint256 indexed companyId, address indexed from, address indexed to);
// topic0 0xe514c20dfb081c73149295845d87f4d12cf8e233096fc8a3274aa6c6808855b3
```

`ControlChangeOutsideAcquisition` is the bypass marker. `acceptFounder` consults
`AcquisitionManager.approvedAcquirerOf`: while an approved acquisition governs the company and the
approving controller still holds it, only the named acquirer may accept, and a different nominee is
refused with `AcquisitionNomineeMismatch`. With no approved acquisition — none at all, or one still
pending — the rotation is treated as a recovery, is allowed, and fires this event, because an epoch
bump alone cannot tell an auditor a sale from a key rotation.

`test/InterfacesDoc.t.sol` parses this section and pins every signature and topic0 above to the build.
