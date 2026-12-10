// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CompanyRegistry} from "./CompanyRegistry.sol";
import {AcquisitionManager} from "./AcquisitionManager.sol";
import {ICompanyGovernance} from "./interfaces/ICompanyGovernance.sol";

/// @title FounderGovernance
/// @notice Single-founder topology of ICompanyGovernance for this slice.
/// @dev Founder rotation is three gates, not two: the founder proposes, the proposal must mature for
///      `proposeDelay` seconds, and only then may the nominee accept. A mature proposal also expires
///      after `proposalWindow`, so an acceptance cannot be produced from a proposal signed in a
///      different world — a founder who has changed their mind, a nominee whose authority was
///      arranged months ago.
///
///      Acceptance is the only transition that changes authority, and it advances the company's
///      control epoch, so every approval signed by the previous founder is stale the moment the
///      rotation lands. That is what closes v1's "a lost controller key bricks the treasury" gap
///      without introducing a window in which two addresses both govern.
///
///      A proposal deliberately does not bump the epoch. An intent that moved authority would be a
///      one-step transfer wearing a two-step name.
///
///      The delay is a governance rule, so changing it bumps the registry's governance version and
///      never the control epoch: the rule changed, authority did not. Each proposal snapshots the
///      delay and window that were in force when it was made, so shortening the delay afterwards
///      cannot shorten a live proposal — otherwise the founder could mint an instant transfer by
///      proposing at the long delay and cutting it before the nominee accepted.
contract FounderGovernance is ICompanyGovernance {
    error NotFounder(uint256 companyId, address caller);
    error NotPendingFounder(uint256 companyId);
    error NotFactory();
    error UnknownCompany(uint256 companyId);
    error ZeroAddress();
    error FounderAlreadySet(uint256 companyId);
    error NotDeployer();
    error FactoryAlreadyBound();
    error NomineeIsFounder();
    error RotationNotYetDue(uint256 companyId, uint256 readyAt);
    error RotationExpired(uint256 companyId, uint256 expiredAt);
    error InvalidTimelock(uint256 proposeDelay, uint256 proposalWindow);
    error AcquisitionAlreadyBound();
    error AcquisitionNomineeMismatch(uint256 companyId, address nominee, address approvedAcquirer);

    /// @dev A rotation is a control transition; two days is long enough for a founder to notice a
    ///      proposal they did not make and withdraw it, short enough to be usable during a handover.
    uint64 public constant DEFAULT_PROPOSE_DELAY = 2 days;
    /// @dev A week. Long enough that a legitimate handover does not have to be orchestrated to the
    ///      minute, short enough that a stale nominee cannot accept last quarter's proposal.
    uint64 public constant DEFAULT_PROPOSAL_WINDOW = 7 days;

    struct Timelock {
        uint64 proposeDelay;
        uint64 proposalWindow;
    }

    struct Proposal {
        address nominee;
        uint64 proposedAt;
        uint64 readyAt;
        uint64 expiresAt;
    }

    CompanyRegistry public immutable registry;
    address public immutable deployer;
    address public factory;
    /// @notice The acquisition workflow, consulted on acceptance. Zero until bound, and zero on a
    ///         deployment that predates the module: an unbound governance module keeps the recovery
    ///         path and simply records that control changed outside an acquisition.
    AcquisitionManager public acquisition;

    mapping(uint256 companyId => address founder) private _founder;
    mapping(uint256 companyId => Timelock timelock) private _timelock;
    mapping(uint256 companyId => Proposal proposal) private _proposal;

    event FounderTransferProposed(uint256 indexed companyId, address indexed from, address indexed to);
    /// @dev Named and shaped exactly as docs/INTERFACES.md section 1 specifies, because the
    ///      indexer thread registers this signature. The epoch the rotation landed at is readable
    ///      from `ControlVersionBumped` in the same transaction, so it is not duplicated here.
    event FounderTransferred(uint256 indexed companyId, address indexed from, address indexed to);
    event FounderTransferCancelled(uint256 indexed companyId, address indexed from, address indexed to);
    event RotationTimelockSet(
        uint256 indexed companyId, uint64 proposeDelay, uint64 proposalWindow, uint64 governanceVersion
    );
    event AcquisitionBound(address indexed acquisition);
    /// @dev A control change that did not pass through an approved acquisition: a recovery rotation,
    ///      a key rotation, or a handover of a company mid-deal but already transferred. The epoch
    ///      bump alone cannot tell an auditor which kind of change happened, so this event does.
    event ControlChangeOutsideAcquisition(uint256 indexed companyId, address indexed from, address indexed to);

    constructor(CompanyRegistry registry_) {
        registry = registry_;
        deployer = msg.sender;
    }

    /// @notice Bind the only address that may register a founder. Once, by the deployer.
    function bindFactory(address factory_) external {
        if (msg.sender != deployer) revert NotDeployer();
        if (factory != address(0)) revert FactoryAlreadyBound();
        factory = factory_;
    }

    /// @notice Bind the acquisition workflow. Once, by the deployer, after both are deployed.
    function bindAcquisition(address acquisition_) external {
        if (msg.sender != deployer) revert NotDeployer();
        if (address(acquisition) != address(0)) revert AcquisitionAlreadyBound();
        acquisition = AcquisitionManager(acquisition_);
        emit AcquisitionBound(acquisition_);
    }

    /// @notice Bind a company's founder and its default rotation timelock. Called once by the factory.
    function initialize(uint256 companyId, address founder) external {
        if (factory == address(0) || msg.sender != factory) revert NotFactory();
        if (_founder[companyId] != address(0)) revert FounderAlreadySet(companyId);
        if (founder == address(0)) revert ZeroAddress();
        _founder[companyId] = founder;
        _timelock[companyId] = Timelock({proposeDelay: DEFAULT_PROPOSE_DELAY, proposalWindow: DEFAULT_PROPOSAL_WINDOW});
    }

    /// @notice Change the rotation timelock for a company. Founder only.
    /// @dev Binding the new delay here would be a governance change that a nominee's proposal could
    ///      exploit, so each proposal snapshots its own window at `proposeFounder` time instead.
    ///      `proposalWindow` must be at least `proposeDelay`, or no proposal could ever mature.
    function setRotationTimelock(uint256 companyId, uint64 proposeDelay, uint64 proposalWindow) external {
        address current = _requireFounder(companyId);
        if (msg.sender != current) revert NotFounder(companyId, msg.sender);
        if (proposalWindow < proposeDelay) revert InvalidTimelock(proposeDelay, proposalWindow);

        _timelock[companyId] = Timelock({proposeDelay: proposeDelay, proposalWindow: proposalWindow});
        uint64 version = registry.bumpGovernanceVersion(companyId);
        emit RotationTimelockSet(companyId, proposeDelay, proposalWindow, version);
    }

    /// @notice Propose a founder rotation. Founder only.
    function proposeFounder(uint256 companyId, address next) external {
        if (next == address(0)) revert ZeroAddress();
        address current = _requireFounder(companyId);
        if (msg.sender != current) revert NotFounder(companyId, msg.sender);
        if (next == current) revert NomineeIsFounder();

        Timelock memory lock = _timelock[companyId];
        uint64 readyAt = uint64(block.timestamp) + lock.proposeDelay;
        _proposal[companyId] = Proposal({
            nominee: next,
            proposedAt: uint64(block.timestamp),
            readyAt: readyAt,
            expiresAt: readyAt + lock.proposalWindow
        });
        emit FounderTransferProposed(companyId, current, next);
    }

    /// @notice Withdraw a pending rotation. Founder only.
    function cancelFounderTransfer(uint256 companyId) external {
        address current = _requireFounder(companyId);
        if (msg.sender != current) revert NotFounder(companyId, msg.sender);
        address nominee = _proposal[companyId].nominee;
        if (nominee == address(0)) revert NotPendingFounder(companyId);

        delete _proposal[companyId];
        emit FounderTransferCancelled(companyId, current, nominee);
    }

    /// @notice Accept a pending rotation, once it has matured and before it expires. Nominee only.
    /// @dev The epoch bump is not decoration: it is the reason an approval signed under the old
    ///      founder cannot be replayed after control changes hands (SPEC 8, test 16). The governance
    ///      version moves too, because the controller topology is part of the rule set.
    function acceptFounder(uint256 companyId) external {
        Proposal memory p = _proposal[companyId];
        if (p.nominee == address(0) || msg.sender != p.nominee) revert NotPendingFounder(companyId);
        if (block.timestamp < p.readyAt) revert RotationNotYetDue(companyId, p.readyAt);
        if (block.timestamp > p.expiresAt) revert RotationExpired(companyId, p.expiresAt);

        address previous = _requireFounder(companyId);
        bool viaAcquisition = _requireAcquisitionPath(companyId, previous, p.nominee);

        _founder[companyId] = p.nominee;
        delete _proposal[companyId];

        if (!viaAcquisition) emit ControlChangeOutsideAcquisition(companyId, previous, p.nominee);

        registry.bumpGovernanceVersion(companyId);
        registry.bumpControlVersion(companyId);
        emit FounderTransferred(companyId, previous, p.nominee);
    }

    // --------------------------------------------------------------------- views

    function controllerOf(uint256 companyId) external view returns (address) {
        return _requireFounder(companyId);
    }

    function isGovernor(uint256 companyId, address actor) external view returns (bool) {
        return _founder[companyId] != address(0) && _founder[companyId] == actor;
    }

    function pendingFounderOf(uint256 companyId) external view returns (address) {
        return _proposal[companyId].nominee;
    }

    /// @notice The live proposal with the window it was created under, whether or not it has matured
    ///         or expired. A nominee reads `readyAt`/`expiresAt` from here rather than guessing.
    function pendingTransferOf(uint256 companyId) external view returns (Proposal memory) {
        return _proposal[companyId];
    }

    /// @notice The rotation timelock in force. New proposals use these; live ones keep their own.
    function timelockOf(uint256 companyId) external view returns (Timelock memory) {
        return _timelock[companyId];
    }

    // --------------------------------------------------------------------- internal

    /// @dev The acquisition gate, and the reason it is conditional. Requiring an approved acquisition
    ///      every time would mean a founder who lost their key could never recover the company, which
    ///      is the failure two-step rotation exists to prevent; it would also add no security, because
    ///      a compromised founder key can already approve an acquisition as the founder.
    ///
    ///      So: while an approved acquisition governs the company and the approving controller still
    ///      holds it, only the acquirer it names may accept. With no approved acquisition — none, or a
    ///      pending one — the rotation is a recovery and is allowed, marked by
    ///      `ControlChangeOutsideAcquisition`. Once control has already moved to the acquirer, the gate
    ///      has done its work and a later rotation is a recovery again rather than a dead end.
    ///
    ///      The remaining dead end is bounded, and deliberately so: while an approved deal is live, a
    ///      compromised seller key must not be able to hand control to a third party and strand an
    ///      acquirer who may already have escrowed consideration. It ends at `p.expiresAt`, because
    ///      `approvedAcquirerOf` answers zero once the proposal has expired — so a seller who lost
    ///      their key is delayed by the deal's expiry, never blocked forever. The bound is pinned by
    ///      `test_approved_acquisition_blocks_rotation_until_it_expires`.
    function _requireAcquisitionPath(uint256 companyId, address previous, address nominee) private view returns (bool) {
        AcquisitionManager manager = acquisition;
        if (address(manager) == address(0)) return false;

        address approved = manager.approvedAcquirerOf(companyId);
        if (approved == address(0)) return false;
        if (approved == nominee) return true;
        // Control already moved to the acquirer: this is a rotation after the fact, not a sale.
        if (approved == previous) return false;

        revert AcquisitionNomineeMismatch(companyId, nominee, approved);
    }

    function _requireFounder(uint256 companyId) private view returns (address founder) {
        founder = _founder[companyId];
        if (founder == address(0)) revert UnknownCompany(companyId);
    }
}
