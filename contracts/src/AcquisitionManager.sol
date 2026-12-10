// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CompanyRegistry} from "./CompanyRegistry.sol";
import {AppointmentRegistry} from "./AppointmentRegistry.sol";
import {MandateRegistry} from "./MandateRegistry.sol";
import {ObligationManager} from "./ObligationManager.sol";

/// @title AcquisitionManager
/// @notice Coordinates a governed change of control: proposal, disclosure, approval, consideration,
///         obligation reconciliation, the control transition itself, and authority rotation.
/// @dev The scope of this module is deliberately narrow, and three things it does NOT do are worth
///      stating before anything it does:
///
///      1. **It does not perform the control change.** Authority of record lives in
///         `ICompanyGovernance`; `CompanyRegistry.controllerOf` delegates there and the registry's
///         `bumpControlVersion` is callable only by its registered mutators. The only existing path
///         that moves a company's controller is `FounderGovernance.proposeFounder` -> `acceptFounder`
///         (two signatures, one atomic handover, one epoch bump). This module witnesses and records
///         that handover; it cannot cause it. `isTransferAuthorized` is the predicate the governance
///         module can consult to make the acquisition the *only* accepted transition — until it does,
///         a plain founder rotation remains a second path, and that dependency is stated rather than
///         hidden.
///
///      2. **The Company NFT does not move.** `CompanyNFT` is soulbound and refuses every transfer.
///         The token is identity; the controller of record is the authority that can spend. An
///         acquisition changes the second and not the first, so there is no marketplace sale and no
///         implied legal transfer of an incorporated company (baseline s10).
///
///      3. **A due-diligence grant is an attestation, not a cryptogram.** Chain state is public and
///         this contract cannot hide it. A grant records *who* the controller permitted to read
///         *which* named scope, until *when*, and whether it was withdrawn. Offchain readers and
///         indexers are expected to honour it; nothing here enforces it, and this module must never
///         be described as providing confidentiality.
///
///      The lifecycle follows the brief's target state machine:
///      Active -> Proposed -> DueDiligence -> Approved -> SettlementPending -> Reconciled
///             -> (governance handover) -> Completed -> Active.
///
///      Authority rotation policy: **require the successor to re-charter.** Every appointment from
///      the previous control period must be dead before the handover, and the successor must revise
///      the mandate under its own epoch before the acquisition can complete. The alternative —
///      carrying the old appointments forward and letting the successor tidy up when convenient —
///      is the silent survival the brief forbids: an execution key appointed by the seller would
///      keep signing autonomous payments in the buyer's company. Mandates are *not* revoked for
///      rotation, because `MandateRegistry.revoke` is a permanent halt (`CompanyHalted` latch) and
///      would leave the successor unable to charter the company at all; appointments are the right
///      lever because they are per-key, revocable, and checked on every execution.
contract AcquisitionManager {
    enum Phase {
        None,
        Proposed,
        DueDiligence,
        Approved,
        SettlementPending,
        Reconciled,
        Completed,
        Rejected,
        Cancelled,
        Expired
    }

    struct Proposal {
        uint256 proposalId;
        uint256 companyId;
        address proposer;
        address acquirer;
        address considerationAsset;
        uint256 considerationAmount;
        bytes32 termsHash;
        uint64 proposedAt;
        uint64 expiresAt;
        Phase phase;
        uint256 approvalEpoch;
        uint256 transferEpoch;
        bool considerationEscrowed;
        bytes32 considerationHash;
        bytes32 reconciliationHash;
        uint256 reconciledObligations;
        uint256 inheritedMandateId;
        uint256 inheritedMandateVersion;
        uint256 inheritedAgentCount;
        uint64 reconciledAt;
        uint64 authoritiesFrozenAt;
        bytes32 rotationHash;
    }

    /// @notice A disclosure permission. `scope` is the role tag the controller names; it is a label
    ///         the record carries, not an access rule this chain can enforce.
    struct DueDiligenceGrant {
        address grantee;
        bytes32 scope;
        uint64 grantedAt;
        uint64 expiresAt;
        bool revoked;
        bool exists;
    }

    error NotController(uint256 companyId);
    error UnknownProposal(uint256 proposalId);
    error NoLiveProposal(uint256 companyId);
    error ProposalNotLive(uint256 proposalId, Phase phase);
    error ProposalExpired(uint256 proposalId, uint64 expiresAt);
    error ProposalAlreadyLive(uint256 companyId, uint256 proposalId);
    error InvalidExpiry(uint64 expiresAt);
    error InvalidPhase(uint256 proposalId, Phase expected, Phase actual);
    error UnknownCompany(uint256 companyId);
    error CompanyClosed(uint256 companyId);
    error ZeroAddress();
    error SelfAcquisition(uint256 companyId);
    error InvalidConsideration();
    error ConsiderationMismatch(address asset, uint256 amount);
    error DueDiligenceExpired(uint64 expiresAt);
    error UnknownDueDiligence(address grantee, bytes32 scope);
    error LiveAppointmentRemains(uint256 companyId, uint256 agentId);
    error AuthoritiesNotFrozen(uint256 proposalId);
    error TransferNotObserved(uint256 companyId, address current, address acquirer);
    error ApprovalNotPrecededTransfer(uint256 approvalEpoch, uint256 currentVersion);
    error ReconciliationDrift(bytes32 recorded, bytes32 current);
    error MandateNotRechartered(uint256 mandateId, uint256 issuedAtEpoch, uint256 approvalEpoch);

    string internal constant RECONCILIATION_DOMAIN = "ProgrammableCompanyOS/AcquisitionReconciliation/v1";

    CompanyRegistry public immutable registry;
    AppointmentRegistry public immutable appointments;
    MandateRegistry public immutable mandates;
    ObligationManager public immutable obligations;

    uint256 public proposalCount;
    mapping(uint256 proposalId => Proposal) private _proposals;
    mapping(uint256 companyId => uint256 proposalId) private _liveProposalOf;
    mapping(uint256 proposalId => mapping(bytes32 grantKey => DueDiligenceGrant)) private _grants;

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
    event DueDiligenceGranted(
        uint256 indexed proposalId, uint256 indexed companyId, address indexed grantee, bytes32 scope, uint64 expiresAt
    );
    event DueDiligenceRevoked(
        uint256 indexed proposalId, uint256 indexed companyId, address indexed grantee, bytes32 scope
    );
    event AcquisitionApproved(
        uint256 indexed proposalId, uint256 indexed companyId, address indexed approver, uint256 approvalEpoch
    );
    event ConsiderationRecorded(
        uint256 indexed proposalId,
        uint256 indexed companyId,
        address asset,
        uint256 amount,
        bool escrowed,
        bytes32 considerationHash
    );
    event ObligationReconciled(
        uint256 indexed proposalId,
        uint256 indexed companyId,
        bytes32 reconciliationHash,
        uint256 openObligations,
        uint256 inheritedMandateId,
        uint256 inheritedAgentCount
    );
    event AuthoritiesFrozen(
        uint256 indexed proposalId, uint256 indexed companyId, uint256 agentCount, bytes32 rotationHash
    );
    event AcquisitionCompleted(
        uint256 indexed proposalId,
        uint256 indexed companyId,
        address indexed previousController,
        address acquirer,
        uint256 approvalEpoch,
        uint256 transferEpoch,
        bytes32 reconciliationHash
    );
    event AcquisitionRejected(uint256 indexed proposalId, uint256 indexed companyId, address indexed by);
    event AcquisitionCancelled(uint256 indexed proposalId, uint256 indexed companyId, address indexed by);
    event AcquisitionExpired(uint256 indexed proposalId, uint256 indexed companyId);

    constructor(
        CompanyRegistry registry_,
        AppointmentRegistry appointments_,
        MandateRegistry mandates_,
        ObligationManager obligations_
    ) {
        registry = registry_;
        appointments = appointments_;
        mandates = mandates_;
        obligations = obligations_;
    }

    // ------------------------------------------------------------------ 1. propose

    /// @notice Propose an acquisition. Current controller only; that signature is the seller's intent.
    /// @param acquirer The address that is to become the controller.
    /// @param considerationAsset Token paid, or `address(0)` for a non-cash deal.
    /// @param considerationAmount Amount in the asset's base units.
    /// @param termsHash Commitment to the offchain terms document.
    /// @param expiresAt Last instant at which this proposal can be approved or executed.
    function propose(
        uint256 companyId,
        address acquirer,
        address considerationAsset,
        uint256 considerationAmount,
        bytes32 termsHash,
        uint64 expiresAt
    ) external returns (uint256 proposalId) {
        address controller = _controller(companyId);
        if (msg.sender != controller) revert NotController(companyId);
        if (registry.isClosed(companyId)) revert CompanyClosed(companyId);
        if (acquirer == address(0)) revert ZeroAddress();
        if (acquirer == controller) revert SelfAcquisition(companyId);
        // A cash deal needs an asset and vice versa: half a consideration is a silent term change.
        if ((considerationAsset == address(0)) != (considerationAmount == 0)) revert InvalidConsideration();
        if (expiresAt <= block.timestamp) revert InvalidExpiry(expiresAt);

        uint256 live = _liveProposalOf[companyId];
        if (live != 0) {
            // An expired proposal is not a live one: recording that and moving on is what keeps a
            // dead deal from blocking every later one.
            if (block.timestamp > _proposals[live].expiresAt) {
                _proposals[live].phase = Phase.Expired;
                delete _liveProposalOf[companyId];
                emit AcquisitionExpired(live, companyId);
            } else {
                revert ProposalAlreadyLive(companyId, live);
            }
        }

        proposalId = ++proposalCount;
        _proposals[proposalId] = Proposal({
            proposalId: proposalId,
            companyId: companyId,
            proposer: controller,
            acquirer: acquirer,
            considerationAsset: considerationAsset,
            considerationAmount: considerationAmount,
            termsHash: termsHash,
            proposedAt: uint64(block.timestamp),
            expiresAt: expiresAt,
            phase: Phase.Proposed,
            approvalEpoch: 0,
            transferEpoch: 0,
            considerationEscrowed: false,
            considerationHash: bytes32(0),
            reconciliationHash: bytes32(0),
            reconciledObligations: 0,
            inheritedMandateId: 0,
            inheritedMandateVersion: 0,
            inheritedAgentCount: 0,
            reconciledAt: 0,
            authoritiesFrozenAt: 0,
            rotationHash: bytes32(0)
        });
        _liveProposalOf[companyId] = proposalId;

        emit AcquisitionProposed(
            proposalId, companyId, controller, acquirer, considerationAsset, considerationAmount, termsHash, expiresAt
        );
    }

    // ------------------------------------------------------------------ 2. due diligence

    /// @notice Record that `grantee` may read the named scope until `expiresAt`. Controller only.
    /// @dev This is a permission record. It grants no onchain capability and hides no onchain state;
    ///      see the contract-level note. Registered with a grant key of (grantee, scope).
    function grantDueDiligence(uint256 companyId, address grantee, bytes32 scope, uint64 expiresAt) external {
        Proposal storage p = _liveProposal(companyId);
        if (msg.sender != _controller(companyId)) revert NotController(companyId);
        _requirePhase(p, Phase.Proposed, Phase.DueDiligence);
        _requireLive(p);
        if (grantee == address(0)) revert ZeroAddress();
        if (expiresAt <= block.timestamp || expiresAt > p.expiresAt) revert DueDiligenceExpired(expiresAt);

        bytes32 key = _grantKey(grantee, scope);
        DueDiligenceGrant storage grant = _grants[p.proposalId][key];

        grant.grantee = grantee;
        grant.scope = scope;
        grant.grantedAt = uint64(block.timestamp);
        grant.expiresAt = expiresAt;
        grant.revoked = false;
        grant.exists = true;

        if (p.phase == Phase.Proposed) p.phase = Phase.DueDiligence;

        emit DueDiligenceGranted(p.proposalId, companyId, grantee, scope, expiresAt);
    }

    /// @notice Withdraw a disclosure permission. Controller only.
    function revokeDueDiligence(uint256 companyId, address grantee, bytes32 scope) external {
        Proposal storage p = _liveProposal(companyId);
        if (msg.sender != _controller(companyId)) revert NotController(companyId);
        if (p.phase == Phase.Completed || p.phase == Phase.Rejected || p.phase == Phase.Cancelled) {
            revert ProposalNotLive(p.proposalId, p.phase);
        }

        bytes32 key = _grantKey(grantee, scope);
        DueDiligenceGrant storage grant = _grants[p.proposalId][key];
        if (!grant.exists) revert UnknownDueDiligence(grantee, scope);

        grant.revoked = true;
        emit DueDiligenceRevoked(p.proposalId, companyId, grantee, scope);
    }

    // ------------------------------------------------------------------ 3. approve

    /// @notice Record the company's governance approval of this acquisition.
    /// @dev The approver is the company's controller, read from the governance module. This module
    ///      does not define a second authority and cannot approve an acquisition the governance
    ///      module would not: `msg.sender` has to be `controllerOf(companyId)` at call time.
    ///      The epoch is captured because it is what makes the approval attributable to one control
    ///      period; a later transfer must land at a strictly higher epoch.
    function approve(uint256 companyId) external returns (uint256 approvalEpoch) {
        Proposal storage p = _liveProposal(companyId);
        if (msg.sender != _controller(companyId)) revert NotController(companyId);
        _requirePhase(p, Phase.Proposed, Phase.DueDiligence);
        _requireLive(p);

        approvalEpoch = registry.controlVersion(companyId);
        p.approvalEpoch = approvalEpoch;
        p.phase = Phase.Approved;

        emit AcquisitionApproved(p.proposalId, companyId, msg.sender, approvalEpoch);
    }

    // ------------------------------------------------------------------ 4. consideration

    /// @notice Record that the consideration was paid or escrowed, with a commitment to the evidence.
    /// @dev Full payment handling is out of scope: no token is moved here. What lands is the
    ///      commitment — asset, amount, whether it was escrowed, and a hash of the funding reference —
    ///      so a successor or an auditor can tie the transfer to a payment without trusting a memo.
    function recordConsideration(
        uint256 companyId,
        address asset,
        uint256 amount,
        bool escrowed,
        bytes32 considerationHash
    ) external {
        Proposal storage p = _liveProposal(companyId);
        if (msg.sender != _controller(companyId)) revert NotController(companyId);
        _requirePhase(p, Phase.Approved);
        _requireLive(p);
        // The payment that was actually made must be the payment that was approved. Recording a
        // different asset or amount would silently rewrite the deal after consent.
        if (asset != p.considerationAsset || amount != p.considerationAmount) {
            revert ConsiderationMismatch(asset, amount);
        }

        p.considerationEscrowed = escrowed;
        p.considerationHash = considerationHash;
        p.phase = Phase.SettlementPending;

        emit ConsiderationRecorded(
            p.proposalId, companyId, p.considerationAsset, p.considerationAmount, escrowed, considerationHash
        );
    }

    // ------------------------------------------------------------------ 5. obligation reconciliation

    /// @notice Enumerate the company's open obligations and commit to the set in one hash.
    /// @dev Open means `Proposed`, `Approved` or `Funded`: what a successor inherits as a liability.
    ///      The hash is defined over obligation ids in ascending order, so a reader can recompute it
    ///      exactly from `obligationOf` and compare with `openObligationsHash`. The control epoch is
    ///      recorded beside the hash but is not part of it, so the same obligation set hashes
    ///      identically before and after the handover — which is what lets `complete` prove the set
    ///      did not move across the transfer.
    ///
    ///      Callable again while the proposal is `Reconciled`, by whoever is controller then. That is
    ///      the remedy when the set did move between the snapshot and completion.
    function reconcile(uint256 companyId) external returns (bytes32 reconciliationHash, uint256 openCount) {
        Proposal storage p = _liveProposal(companyId);
        if (msg.sender != _controller(companyId)) revert NotController(companyId);
        _requirePhase(p, Phase.SettlementPending, Phase.Reconciled);

        (reconciliationHash, openCount) = openObligationsHash(companyId);
        uint256 mandateId = mandates.currentMandateId(companyId);

        p.reconciliationHash = reconciliationHash;
        p.reconciledObligations = openCount;
        p.inheritedMandateId = mandateId;
        p.inheritedMandateVersion = mandateId == 0 ? 0 : mandates.mandateOf(mandateId).version;
        p.inheritedAgentCount = appointments.agentsOfCompany(companyId).length;
        p.reconciledAt = uint64(block.timestamp);
        p.phase = Phase.Reconciled;

        emit ObligationReconciled(
            p.proposalId, companyId, reconciliationHash, openCount, p.inheritedMandateId, p.inheritedAgentCount
        );
    }

    /// @notice Prove that no execution key from the previous control period can still act, and record it.
    /// @dev The controller must have revoked every live appointment first (`AppointmentRegistry.revoke`).
    ///      This is the freeze that closes the gap between the handover and the successor's
    ///      re-charter: with every appointment dead, `ExecutionModule` refuses every submitter with
    ///      `NotAppointedExecutionKey`, whatever mandate is still on record.
    function freezeAuthorities(uint256 companyId) external returns (bytes32 rotationHash) {
        Proposal storage p = _liveProposal(companyId);
        if (msg.sender != _controller(companyId)) revert NotController(companyId);
        _requirePhase(p, Phase.Reconciled);
        _requireLive(p);

        uint256 liveAgentId;
        (rotationHash, liveAgentId) = _liveAppointmentRotation(companyId);
        if (liveAgentId != 0) revert LiveAppointmentRemains(companyId, liveAgentId);
        p.rotationHash = rotationHash;
        p.authoritiesFrozenAt = uint64(block.timestamp);

        emit AuthoritiesFrozen(p.proposalId, companyId, appointments.agentsOfCompany(companyId).length, rotationHash);
    }

    // ------------------------------------------------------------------ 6. control transfer

    /// @notice Record and verify the completed handover. Permissionless: anyone may finalise the record.
    /// @dev The handover itself happened through the governance module
    ///      (`proposeFounder` -> `acceptFounder`), which bumped `controlVersion`. This function is the
    ///      audit that the acquisition actually happened as approved:
    ///        - the epoch moved past the one the approval was recorded under;
    ///        - the controller of record is the acquirer named in the proposal;
    ///        - every appointment from the previous period is dead;
    ///        - the successor has re-chartered the mandate under its own epoch;
    ///        - the open-obligation set is the one that was reconciled (or it is re-reconciled first).
    ///      Only then does the acquisition reach `Completed`.
    function complete(uint256 companyId) external returns (bytes32 reconciliationHash) {
        Proposal storage p = _liveProposal(companyId);
        _requirePhase(p, Phase.Reconciled);
        _requireLive(p);
        if (p.authoritiesFrozenAt == 0) revert AuthoritiesNotFrozen(p.proposalId);

        address current = registry.controllerOf(companyId);
        if (current != p.acquirer) revert TransferNotObserved(companyId, current, p.acquirer);

        uint256 version = registry.controlVersion(companyId);
        if (version <= p.approvalEpoch) revert ApprovalNotPrecededTransfer(p.approvalEpoch, version);

        uint256 liveAgentId;
        (, liveAgentId) = _liveAppointmentRotation(companyId);
        if (liveAgentId != 0) revert LiveAppointmentRemains(companyId, liveAgentId);

        uint256 openCount;
        (reconciliationHash, openCount) = openObligationsHash(companyId);
        if (reconciliationHash != p.reconciliationHash) {
            revert ReconciliationDrift(p.reconciliationHash, reconciliationHash);
        }

        uint256 mandateId = mandates.currentMandateId(companyId);
        if (mandateId != 0) {
            MandateRegistry.Mandate memory mandate = mandates.mandateOf(mandateId);
            if (mandate.issuedAtControlVersion <= p.approvalEpoch) {
                revert MandateNotRechartered(mandateId, mandate.issuedAtControlVersion, p.approvalEpoch);
            }
        }

        p.transferEpoch = version;
        p.reconciledObligations = openCount;
        p.phase = Phase.Completed;
        delete _liveProposalOf[companyId];

        emit AcquisitionCompleted(
            p.proposalId, companyId, p.proposer, p.acquirer, p.approvalEpoch, version, reconciliationHash
        );
    }

    // ------------------------------------------------------------------ terminal states

    /// @notice Governance refuses the acquisition. Returns the company to normal operation.
    function reject(uint256 companyId) external {
        Proposal storage p = _liveProposal(companyId);
        if (msg.sender != _controller(companyId)) revert NotController(companyId);
        _requirePreTransfer(p);

        _closeWithoutTransfer(p, companyId, Phase.Rejected);
        emit AcquisitionRejected(p.proposalId, companyId, msg.sender);
    }

    /// @notice The proposer withdraws the acquisition. Returns the company to normal operation.
    function cancel(uint256 companyId) external {
        Proposal storage p = _liveProposal(companyId);
        if (msg.sender != _controller(companyId)) revert NotController(companyId);
        _requirePreTransfer(p);

        Phase terminal = block.timestamp > p.expiresAt ? Phase.Expired : Phase.Cancelled;
        _closeWithoutTransfer(p, companyId, terminal);
        if (terminal == Phase.Expired) emit AcquisitionExpired(p.proposalId, companyId);
        else emit AcquisitionCancelled(p.proposalId, companyId, msg.sender);
    }

    /// @notice Record that a live proposal has run out of time. Permissionless.
    /// @dev Only records what is already true, and only to release the one-live-proposal slot.
    function expire(uint256 companyId) external {
        Proposal storage p = _liveProposal(companyId);
        if (block.timestamp <= p.expiresAt) revert ProposalNotLive(p.proposalId, p.phase);
        _closeWithoutTransfer(p, companyId, Phase.Expired);
        emit AcquisitionExpired(p.proposalId, companyId);
    }

    // ------------------------------------------------------------------ views

    function proposalOf(uint256 proposalId) external view returns (Proposal memory) {
        Proposal memory p = _proposals[proposalId];
        if (p.proposalId == 0) revert UnknownProposal(proposalId);
        return p;
    }

    function liveProposalOf(uint256 companyId) external view returns (uint256) {
        return _liveProposalOf[companyId];
    }

    /// @notice The phase, resolving expiry on read so a dead proposal never reads as live.
    function phaseOf(uint256 proposalId) external view returns (Phase) {
        Proposal storage p = _proposals[proposalId];
        if (p.proposalId == 0) revert UnknownProposal(proposalId);
        if (_isPreTransfer(p.phase) && block.timestamp > p.expiresAt) return Phase.Expired;
        return p.phase;
    }

    function dueDiligenceGrant(uint256 proposalId, address grantee, bytes32 scope)
        external
        view
        returns (DueDiligenceGrant memory)
    {
        return _grants[proposalId][_grantKey(grantee, scope)];
    }

    /// @notice True only while the grant exists, is not withdrawn, and has not expired.
    function isDueDiligenceLive(uint256 proposalId, address grantee, bytes32 scope) external view returns (bool) {
        DueDiligenceGrant storage grant = _grants[proposalId][_grantKey(grantee, scope)];
        return grant.exists && !grant.revoked && block.timestamp <= grant.expiresAt;
    }

    /// @notice Hash over the company's open obligations, recomputable by any reader.
    /// @dev Walks the global obligation list and filters by company, because `ObligationManager` has
    ///      no per-company index. That is fine for a commit-time reconciliation and linear in the
    ///      platform's obligation count; a per-company index is the fix if this ever runs hot.
    function openObligationsHash(uint256 companyId) public view returns (bytes32 hash, uint256 openCount) {
        uint256 total = obligations.obligationCount();
        hash = keccak256(abi.encodePacked(RECONCILIATION_DOMAIN, companyId));
        for (uint256 id = 1; id <= total; ++id) {
            ObligationManager.Obligation memory o = obligations.obligationOf(id);
            if (o.companyId != companyId) continue;
            if (
                o.status != ObligationManager.Status.Proposed && o.status != ObligationManager.Status.Approved
                    && o.status != ObligationManager.Status.Funded
            ) {
                continue;
            }
            hash = keccak256(
                abi.encode(
                    hash,
                    o.obligationId,
                    o.beneficiary,
                    o.asset,
                    o.totalAmount,
                    o.settledAmount,
                    o.status,
                    o.requestId,
                    o.termsHash,
                    o.createdAt
                )
            );
            ++openCount;
        }
    }

    /// @notice The acquirer an approved acquisition names, or zero when there is no approved one.
    /// @dev This is the tri-state the governance module needs: zero means "no acquisition governs
    ///      this control change", non-zero means "this address is the only acceptable nominee". A
    ///      proposal that has been made but not approved answers zero, so a pending deal neither
    ///      blocks a recovery rotation nor authorises one.
    function approvedAcquirerOf(uint256 companyId) public view returns (address) {
        uint256 proposalId = _liveProposalOf[companyId];
        if (proposalId == 0) return address(0);
        Proposal storage p = _proposals[proposalId];
        if (p.approvalEpoch == 0 || block.timestamp > p.expiresAt) return address(0);
        if (p.phase != Phase.Approved && p.phase != Phase.SettlementPending && p.phase != Phase.Reconciled) {
            return address(0);
        }
        return p.acquirer;
    }

    /// @notice Whether `nominee` may take control of `companyId` under an approved acquisition.
    /// @dev The hook `FounderGovernance.acceptFounder` would call to make the acquisition the only
    ///      control-change path. Exposed here so that change is a one-line dependency in the
    ///      governance module rather than a rewrite of either side.
    function isTransferAuthorized(uint256 companyId, address nominee) external view returns (bool) {
        if (approvedAcquirerOf(companyId) != nominee) return false;
        uint256 proposalId = _liveProposalOf[companyId];
        return registry.controlVersion(companyId) >= _proposals[proposalId].approvalEpoch;
    }

    // ------------------------------------------------------------------ internal

    function _controller(uint256 companyId) private view returns (address) {
        return registry.controllerOf(companyId);
    }

    function _liveProposal(uint256 companyId) private view returns (Proposal storage p) {
        uint256 proposalId = _liveProposalOf[companyId];
        if (proposalId == 0) revert NoLiveProposal(companyId);
        p = _proposals[proposalId];
    }

    function _requirePhase(Proposal storage p, Phase a, Phase b) private view {
        if (p.phase != a && p.phase != b) revert InvalidPhase(p.proposalId, a, p.phase);
    }

    function _requirePhase(Proposal storage p, Phase only) private view {
        if (p.phase != only) revert InvalidPhase(p.proposalId, only, p.phase);
    }

    function _requireLive(Proposal storage p) private view {
        if (block.timestamp > p.expiresAt) revert ProposalExpired(p.proposalId, p.expiresAt);
    }

    /// @dev A proposal that never reached the handover can always be unwound. Once the controller of
    ///      record is the acquirer the handover has happened, and unwinding the record would erase the
    ///      one artefact the successor has; that state is closed only by `complete`.
    function _requirePreTransfer(Proposal storage p) private view {
        if (!_isPreTransfer(p.phase)) revert ProposalNotLive(p.proposalId, p.phase);
        if (registry.controllerOf(p.companyId) == p.acquirer) revert ProposalNotLive(p.proposalId, p.phase);
    }

    function _closeWithoutTransfer(Proposal storage p, uint256 companyId, Phase terminal) private {
        p.phase = terminal;
        delete _liveProposalOf[companyId];
    }

    function _isPreTransfer(Phase phase) private pure returns (bool) {
        return phase != Phase.None && phase != Phase.Completed && phase != Phase.Rejected && phase != Phase.Cancelled
            && phase != Phase.Expired;
    }

    function _grantKey(address grantee, bytes32 scope) private pure returns (bytes32) {
        return keccak256(abi.encode(grantee, scope));
    }

    /// @dev Walks every agent the company has ever appointed and returns a hash of the dead ones
    ///      together with the count that are still live. The hash is the record of *which*
    ///      appointments were retired for this acquisition; the count is the gate.
    function _liveAppointmentRotation(uint256 companyId) private view returns (bytes32 hash, uint256 liveAgentId) {
        uint256[] memory agentIds = appointments.agentsOfCompany(companyId);
        hash = keccak256(abi.encodePacked(RECONCILIATION_DOMAIN, "rotation", companyId, agentIds.length));
        for (uint256 i = 0; i < agentIds.length; ++i) {
            AppointmentRegistry.Status status = appointments.statusOf(companyId, agentIds[i]);
            uint256 appointmentId = appointments.currentAppointmentId(companyId, agentIds[i]);
            hash = keccak256(abi.encode(hash, agentIds[i], appointmentId, status));
            if (
                status == AppointmentRegistry.Status.Active || status == AppointmentRegistry.Status.Pending
                    || status == AppointmentRegistry.Status.Suspended
            ) {
                if (liveAgentId == 0) liveAgentId = agentIds[i];
            }
        }
    }
}
