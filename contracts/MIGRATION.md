# v1 → v2 migration

One line per ABI change, so the runtime, indexer and console threads can follow without reading
Solidity. `docs/INTERFACES.md` is the contract; this file is the diff against v1.

v1 stays live on Aevum testnet (chain 44005) and is **not** touched by v2. Nothing here is
backwards-compatible on chain: v2 is a fresh deployment.

## Breaking — a v1 client cannot talk to v2 unchanged

| # | Contract | Change | What a client must do |
|---|---|---|---|
| 1 | `PaymentApprovalLib` | `PaymentApproval` gains `bytes32 category` after `amount`, and the struct is **reordered**: `companyId, treasury, obligationId, requestId, recipient, asset, amount, category, mandateId, mandateVersion, controlVersion, nonce, deadline`. | Rebuild the struct in this order and add `category`. The v1 ordering is gone. |
| 2 | `PaymentApprovalLib` | The EIP-712 typehash changes accordingly. | Recompute the digest from the contract (`approvalDigest`) or from the new canonical string; a v1-signed approval is unrecoverable in v2. |
| 3 | `ExecutionModule` | `PaymentSettled` gains `uint8 authorityClass` and `bytes32 category`. | Re-decode the event; both fields sit before `controlVersion`. |
| 4 | `ExecutionModule` | The required signer is decided by the mandate's authority class, not always the controller. | Sign with the controller for Conditional/Human, and with the appointed execution key for Autonomous. |
| 5 | `CompanyFactory` | Constructor takes a `Modules` struct instead of deploying the module set itself. | Use `SystemBootstrap.deploy()` (or the `DeployV2` script) rather than `new CompanyFactory()`. |
| 6 | `CompanyRegistry` | `ModuleManifest` gains `governance`, `participationRegistry`, `evidenceRegistry`, `uint64 manifestVersion`, and its fields are reordered with `governance` first. | Re-decode the manifest; read `manifestVersionOf(companyId)` for the version. |
| 7 | `MandateRegistry` | `Mandate` gains `uint256 autonomousLimit` and `uint256 conditionalLimit`. | Re-decode `mandateOf`; the two fields sit after `monthlyCap`. |
| 8 | `ObligationManager` | `Obligation` gains `address createdBy` and `bytes32 category`. | Re-decode `obligationOf`; use `createdByOf` / `categoryOf` for the two fields on their own. |

## Exact v2 signatures, for the indexer and the console

Copy these verbatim. The services thread left `PaymentSettled` v2 unregistered on purpose rather than
guess its argument order; this is the order the contract emits.

```solidity
// ExecutionModule
event PaymentSettled(uint256 indexed companyId, uint256 indexed obligationId, bytes32 indexed requestId,
    uint256 mandateId, uint256 mandateVersion, uint256 agentId, address recipient, address asset,
    uint256 amount, uint8 authorityClass, bytes32 category, uint256 controlVersion, uint256 nonce,
    bytes32 approvalDigest);

event PaymentDenied(uint256 indexed companyId, uint256 indexed obligationId, bytes32 indexed requestId,
    uint8 authorityClass, bytes4 reason, bytes32 approvalDigest);

event PolicyVersionSet(uint256 indexed companyId, bytes32 policyVersion);

// FounderGovernance — section 1 of docs/INTERFACES.md, plus one additive event
event FounderTransferProposed(uint256 indexed companyId, address indexed from, address indexed to);
event FounderTransferred(uint256 indexed companyId, address indexed from, address indexed to);
event FounderTransferCancelled(uint256 indexed companyId, address indexed from, address indexed to);

// EvidenceRegistry
event EvidenceRecorded(bytes32 indexed settlementDigest, uint256 indexed companyId,
    uint256 indexed obligationId, uint8 decision, uint8 authorityClass);

// ParticipationRegistry
event InstrumentProposed(uint256 indexed instrumentId, uint256 indexed companyId,
    address indexed participant, InstrumentType kind, bytes32 termsHash);
event InstrumentAccepted(uint256 indexed instrumentId, uint256 indexed companyId, address indexed participant);
event InstrumentActivated(uint256 indexed instrumentId, uint256 indexed companyId);
event InstrumentSuspended(uint256 indexed instrumentId, uint256 indexed companyId);
event InstrumentResumed(uint256 indexed instrumentId, uint256 indexed companyId);
event InstrumentTerminated(uint256 indexed instrumentId, uint256 indexed companyId, uint256 accruedAmount);
event InstrumentAccrued(uint256 indexed instrumentId, uint256 amount, uint256 accruedAmount);

// MandateRegistry — additions only; every v1 event keeps its signature
event RecipientCapSet(uint256 indexed mandateId, address indexed recipient, uint256 cap);
event CategoryCapSet(uint256 indexed mandateId, bytes32 indexed category, uint256 cap);
event AssetCapSet(uint256 indexed mandateId, address indexed asset, uint256 cap);
// SpendConsumed and MandateIssued changed shape; both are listed as breaking above.
```

`authorityClass` is `0 = None` only for a mandate that does not exist, `1 = Autonomous`, `2 = Conditional`,
`3 = Human`. An `Evidence.decision` of `1` is allowed and `2` is denied.

## Additive — new surface, nothing existing removed

| # | Contract | Added |
|---|---|---|
| 9 | `FounderGovernance` (new) | `ICompanyGovernance` with `controllerOf`, `isGovernor`; plus `initialize`, `proposeFounder`, `acceptFounder`, `cancelFounderTransfer`, `pendingFounderOf`; events `FounderTransferProposed`, `FounderTransferAccepted`, `FounderTransferCancelled`. |
| 10 | `CompanyRegistry` | `governanceOf`, `participationRegistryOf`, `evidenceRegistryOf`, `manifestVersionOf`, `registeredControllerOf`, `pause`, `unpause`, `isPaused`, `initialize`; event `CompanyPauseSet`, `GovernanceSet`. |
| 11 | `MandateRegistry` | `AuthorityClass { None, Autonomous, Conditional, Human }`; `authorityClass(mandateId, amount, timestamp)`; `previewConsume(Spend)`; `setRecipientCap`, `setCategoryCap`, `setAssetCap`; `recipientCapOf`, `recipientSpentOf`, `categoryCapOf`, `categorySpentOf`, `assetCapOf`, `assetSpentOf`; errors `RecipientCapExceeded`, `CategoryCapExceeded`, `AssetCapExceeded`, `InvalidAuthorityBands`, `ZeroRecipient`; events `RecipientCapSet`, `CategoryCapSet`, `AssetCapSet`. |
| 12 | `MandateRegistry` | `issue`/`revise` gain a nine-argument form carrying the two bands; `consume` takes a `Spend` struct that adds `recipient` and `bytes32 category`; `MandateIssued` gains both limits; `SpendConsumed` gains `recipient`, `category`, `authorityClass`. | 
| 13 | `ExecutionModule` | `recordDenial`, `checkPayment(approval, signature, submitter)`, `setPolicyVersion`, `paidCount(address)`, `policyVersion`; events `PaymentDenied`, `PolicyVersionSet`; errors `RecipientNotEstablished`, `ObligationNotControllerOriginated`, `CategoryMismatch`, `MandateRefused`, `DenialWouldSucceed`, `CompanyPaused`, `NotController`. |
| 14 | `ObligationManager` | `propose` gains a six-argument form taking `bytes32 category`; `createdByOf`, `categoryOf`; error `CategoryMismatch`. |
| 15 | `ParticipationRegistry` (new) | `propose`, `accept`, `activate`, `suspend`, `resume`, `terminate`, `accrue`, `instrumentOf`, `instrumentsOf`, `accruedOf`, `isActive`; `InstrumentType` and `Status` enums. |
| 16 | `EvidenceRegistry` (new) | `record`, `evidenceOf(bytes32)`, `evidenceOfCompany(uint256)`, `isRecorded`; `DECISION_ALLOWED = 1`, `DECISION_DENIED = 2`; event `EvidenceRecorded`. |
| 17 | `CompanyFactory` | Getters `governance`, `participation`, `evidence` added alongside the existing module getters. |

## Changed behaviour that is not an ABI change

- `CompanyRegistry.factory` is no longer `immutable`: it is bound once by `initialize`, because the
  modules must be deployed before the factory to keep its initcode under EIP-3860's 49,152-byte
  limit. Until `initialize` runs, the registry accepts no company.
- `CompanyNFT.factory` and `FounderGovernance.factory` are likewise bound once via `bindFactory`,
  by their deployer only.
- `setManifest` is repeatable by the factory and bumps `manifestVersion` each time; it used to be
  one-shot. Replacing a manifest is how a module is upgraded without moving the company.
- A per-company pause lives on `CompanyRegistry`, not on the mandate: revising the mandate while
  paused does not un-pause the company.
- `consume` and `previewConsume` charge recipient, category and asset caps. Recipient and category
  *caps* are written against a mandate id (as `docs/INTERFACES.md` specifies) while their *spend
  counters* are company-scoped, so revising the mandate cannot reset spend.
- `terminate` on a participation instrument preserves `accruedAmount`; no lifecycle transition
  zeroes it.
- Refusals still revert, so a refusal is still a status-0 transaction. `recordDenial` is the
  separate call that writes the onchain evidence for one, and it re-derives the refusal before
  writing, so it cannot be used to attest to a payment that would have succeeded.

## v1 shapes retained on purpose

`MandateRegistry.issue` and `revise` keep their seven-argument forms: they mean `autonomousLimit = 0`
and `conditionalLimit = perTxCap`, which is exactly v1's "the controller signs every payment". The
89 v1 tests run against v2 unchanged because of this, which is the cheapest proof that the
compatibility shim is faithful rather than approximately right.

---

# Authority layer — EIP-1271 controllers, rotation timelock, version kinds

Everything below is additive to v3 except the two items marked breaking. The payment path is
unchanged: `PaymentApproval` keeps its v2 shape and typehash, the EIP-712 domain stays
`ProgrammableCompanyOS` / `1`, and `PaymentSettled` keeps its argument order.

## Breaking

| # | Contract | Change | What a client must do |
|---|---|---|---|
| 1 | `EvidenceRegistry` | `Evidence` gains `uint64 governanceVersion` and `bytes32 agentImplementationVersion` at the end. | Re-decode `evidenceOf` / `record`: 14 fields instead of 12. Both sit after `recordedAt`. |
| 2 | `FounderGovernance` | `acceptFounder` no longer succeeds immediately. A proposal must mature for `proposeDelay` and expires after `proposalWindow`. | Read `pendingTransferOf(companyId)` for `readyAt`/`expiresAt` and wait for the first before accepting. A client that proposes and accepts in one step now gets `RotationNotYetDue`. |

## Additive

| # | Contract | Added |
|---|---|---|
| 3 | `ExecutionModule` | Contract controllers: a controller address with code is verified through EIP-1271 (`isValidSignature` returning `0x1626ba7e`) instead of `ecrecover`. New view `governanceVersion()`. Errors: a contract refusal is `InvalidApprovalSignature`; a well-formed signature by a key that is not the required authority is still `WrongSigner`. |
| 4 | `CompanyRegistry` | `governanceVersion(companyId)`, `bumpGovernanceVersion(companyId)`; event `GovernanceVersionBumped`. Starts at 1 for every company. |
| 5 | `FounderGovernance` | `setRotationTimelock(companyId, proposeDelay, proposalWindow)`, `timelockOf`, `pendingTransferOf`; `DEFAULT_PROPOSE_DELAY = 2 days`, `DEFAULT_PROPOSAL_WINDOW = 7 days`; errors `RotationNotYetDue`, `RotationExpired`, `InvalidTimelock`; event `RotationTimelockSet`. |
| 6 | `AppointmentRegistry` | `setAgentImplementation(companyId, agentId, bytes32)`, `implementationVersionOf(companyId, agentId)`; event `AgentImplementationSet`. |
| 7 | `libraries/AuthoritySignature` | `isValid(digest, signature, authority)` and `recoverOrZero(digest, signature)`. |
| 8 | `interfaces/IERC1271` | The minimal standard interface. |

## Why the governance version is not in the approval digest

`PaymentApproval` is frozen (`test/Meta.t.sol` pins both the typehash and the domain), and a domain
version bump would void every approval already signed. It is also the wrong binding: a governance
rule change does not move authority, so it should not stale approvals the way a control-epoch change
does. The version is readable at `CompanyRegistry.governanceVersion`, mirrored on the module as
`governanceVersion()`, and committed per decision in the evidence record. See `DECISIONS.md` D8.

## Controller signatures

A company can now be owned by a contract. `controllerOf` returns that contract, so the controller-only
calls (`pause`, `appoint`, `issue`, `propose`) must be invoked by the contract itself, typically
through its own proposal/execution path. On the payment path the contract answers EIP-1271; the module
never asks `ecrecover` about an address with code, and never asks EIP-1271 about an address without.

# v3 → v4 — settlement depth

Partial settlement, recurring obligations, multi-asset mandates. The `PaymentApproval` EIP-712 struct
is **unchanged**, so the domain version stays `("ProgrammableCompanyOS", "1")` and a v3 approval digest
is still valid against a v4 module. Every change below is in the obligation record, the schedule
surface, or the mandate's internal cap storage.

## Breaking for a client that calls these directly

| # | Contract | Change | What a client must do |
|---|---|---|---|
| 1 | `ObligationManager` | `markSettled(uint256)` → `markSettled(uint256 obligationId, uint256 amount)`. ExecutionModule only; `amount` is the size of this settlement. | Pass the settled amount. A caller that passed only the id will not compile. |
| 2 | `ObligationManager` | `requireSettleable(..., uint256 totalAmount)` now reads its last argument as the **settlement amount** and checks it against the remaining balance, not the total. | Pass the amount being paid. Passing `totalAmount` after a partial settlement now reverts `SettlementExceedsRemainder`. |
| 3 | `ObligationManager` | `Status` gains `PartiallySettled`, appended after `Cancelled`. Ordinals `None..Cancelled` are unchanged (`Settled == 4`, `Cancelled == 5`). | Decode the new ordinal or, better, compare against the enum. A status of `6` now exists. |
| 4 | `MandateRegistry` | `Mandate.perTxCap/dailyCap/monthlyCap` describe the mandate's **primary** asset. Caps for every covered asset (including the primary) live in `assetPolicyOf(mandateId, asset)`. | Read per-asset caps from `assetPolicyOf`, not from `mandateOf`, when the mandate may span assets. `mandateOf` decoding is unchanged. |

## Behaviour a client will notice even though no signature moved

- A settlement smaller than the remainder now **succeeds** instead of reverting `SettlementTermMismatch`.
  The refusal for an amount above the remainder is `SettlementExceedsRemainder(amount, remaining)`.
- `ObligationSettled` fires once per settlement, not once per obligation. `settledAmount` in the event is
  cumulative; `totalAmount` is the obligation's total.
- `cancel` is now reachable from `PartiallySettled` as well as `Proposed/Approved/Funded`.
- `requireSettleable` no longer rejects a settlement whose amount differs from the obligation total; it
  still rejects a mismatched `beneficiary`, `asset` or `requestId` with `SettlementTermMismatch`.

## Additive — recurring obligations

`ObligationManager` gains a schedule. Nothing existing changes shape; a client that never creates a
schedule is unaffected.

```solidity
function createSchedule(uint256 companyId, address beneficiary, address asset, uint256 amount,
    bytes32 category, uint64 interval, uint64 start, uint64 end, uint32 maxRuns)
    external returns (uint256 scheduleId);      // controller only
function runSchedule(uint256 scheduleId) external returns (uint256 obligationId); // permissionless
function cancelSchedule(uint256 scheduleId) external;                            // controller only

function scheduleOf(uint256 scheduleId) external view returns (Schedule memory);
function runsRemaining(uint256 scheduleId) external view returns (uint32);
function nextRunAt(uint256 scheduleId) external view returns (uint64);

enum ScheduleStatus { None, Active, Cancelled, Completed }
```

A run creates an ordinary `Approved` obligation with the schedule's category and `createdBy` = the
schedule's creator, and emits `ObligationProposed`, `ObligationApproved` and `ScheduleRan`. It does not
pay. The indexer should treat the following `PaymentSettled` as the payment of that obligation, exactly
as for a hand-proposed one.

## Multi-asset mandates

```solidity
struct AssetPolicy { uint256 perTxCap; uint256 dailyCap; uint256 monthlyCap; bool covered; }
struct AssetCaps   { address asset; uint256 perTxCap; uint256 dailyCap; uint256 monthlyCap; }

function issueMulti(uint256 companyId, AssetCaps[] caps, uint256 autonomousLimit,
    uint256 conditionalLimit, uint64 validFrom, uint64 validUntil) external returns (uint256);
function reviseMulti(uint256 companyId, AssetCaps[] caps, uint256 autonomousLimit,
    uint256 conditionalLimit, uint64 validFrom, uint64 validUntil) external returns (uint256);
function coverAsset(uint256 mandateId, AssetCaps caps) external;

function assetPolicyOf(uint256 mandateId, address asset) external view returns (AssetPolicy memory);
function isAssetCovered(uint256 mandateId, address asset) external view returns (bool);
function coveredAssets(uint256 mandateId) external view returns (address[] memory);
function headroomFor(uint256 companyId, uint256 mandateId, address asset, uint256 timestamp)
    external view returns (uint256 dailyRemaining, uint256 monthlyRemaining);
```

- `Mandate.asset` and the three cap fields on `Mandate` remain the PRIMARY asset's (the first entry of
  `caps`). `mandateOf` decoding is unchanged.
- `consume`, `previewConsume` and `headroomFor` refuse an uncovered asset with `MandateAssetMismatch`,
  the same selector v3 raised for an asset mismatch. No client change is required.
- `headroom(companyId, mandateId, timestamp)` still reports the primary asset.
- `revise` and `reviseMulti` cover only the assets they name; coverage is not inherited.
- Bands (`autonomousLimit`, `conditionalLimit`) stay mandate-wide. The single-asset entry points keep
  the v3 nesting rule (`conditional <= perTxCap`); `issueMulti`/`reviseMulti` require only
  `autonomous <= conditional`, because per-asset caps make the old global rule meaningless.
