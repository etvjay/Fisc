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
    /// Two-step rotation. Fixes v1's "a lost controller key bricks the treasury".
    function proposeFounder(uint256 companyId, address next) external;  // founder-only
    function acceptFounder(uint256 companyId) external;                 // pending founder only
    function pendingFounderOf(uint256 companyId) external view returns (address);
}
```

- `acceptFounder` **must** bump the company's `controlVersion`, so every approval signed under the old
  founder goes stale. This is the invariant the whole design rests on.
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
    uint8 decision,
    uint8 authorityClass
);
// topic0 0x3f1e5f368a194925c97dfefa5ba21ad5e4c025c921ddb188542d41c5bb3e26ca

event FounderTransferProposed(uint256 indexed companyId, address indexed from, address indexed to);
// topic0 0x2aa542cdf6882d89c2baf89ddd871e5ee77b30d4684d255eabc391e970510dba
event FounderTransferred(uint256 indexed companyId, address indexed from, address indexed to);
// topic0 0x164bdebad3f8239f2092a69f6b39fd3bc59b24a3ad7b94534fab4f421efe1456
event FounderTransferCancelled(uint256 indexed companyId, address indexed from, address indexed to);
// topic0 0xc6b8d08affe3c409463c674c2f857f793efacf7fad700272968a962d38916303
```

`EvidenceRecorded` carries only the ids, the decision and the class. The context commitment itself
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
