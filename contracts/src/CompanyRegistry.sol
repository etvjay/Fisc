// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ICompanyRegistry} from "./interfaces/ICompanyRegistry.sol";
import {ICompanyGovernance} from "./interfaces/ICompanyGovernance.sol";

/// @title CompanyRegistry
/// @notice Permanent company identity, the module manifest for each company, and the control epoch.
/// @dev `companyId` is assigned once and bound to a token id permanently. `controlVersion` is a
///      monotonic epoch that is bumped by every authority that changes who may spend on the
///      company's behalf (appointments, mandates, founder rotation). Signed payment approvals embed
///      the epoch they were issued under, so any control change invalidates approvals signed before it.
///
///      `controllerOf` delegates to the governance module, which is recorded in the manifest. The
///      registry therefore holds no second copy of authority that a caller could act on after a
///      founder rotation.
contract CompanyRegistry is ICompanyRegistry {
    error NotFactory();
    error NotAuthorizedMutator();
    error UnknownCompany(uint256 companyId);
    error TokenAlreadyRegistered(uint256 tokenId);
    error GovernanceAlreadySet(address governance);
    error AlreadyInitialized();
    error NotDeployer();
    error NotController(uint256 companyId);
    error InvalidStatusTransition(uint256 companyId, CompanyStatus from, CompanyStatus to);

    enum CompanyStatus {
        None,
        Created,
        Active,
        Suspended,
        Closed
    }

    address public immutable deployer;
    address public factory;
    uint256 public companyCount;
    address public governance;

    mapping(uint256 tokenId => uint256 companyId) private _companyIdOfToken;
    mapping(uint256 companyId => uint256 tokenId) private _tokenIdOf;
    mapping(uint256 companyId => address controller) private _controllerOf;
    mapping(uint256 companyId => uint256 version) private _controlVersion;
    mapping(uint256 companyId => bool paused) private _paused;
    mapping(uint256 companyId => CompanyStatus) private _status;
    mapping(uint256 companyId => uint64 version) private _governanceVersion;
    mapping(uint256 companyId => ICompanyRegistry.ModuleManifest manifest) private _manifestOf;
    mapping(address mutator => bool allowed) public isControlMutator;

    event CompanyRegistered(
        uint256 indexed companyId,
        uint256 indexed tokenId,
        address indexed controller,
        address treasury,
        address executionModule
    );
    event ControlVersionBumped(uint256 indexed companyId, uint256 newVersion, address indexed by);
    event GovernanceVersionBumped(uint256 indexed companyId, uint64 version, address indexed by);
    event ManifestAttached(uint256 indexed companyId, uint256 manifestVersion, address treasury, address executionModule);
    event ControlMutatorSet(address indexed mutator, bool allowed);
    event GovernanceSet(address indexed governance);
    event CompanyPauseSet(uint256 indexed companyId, bool paused, uint256 controlVersion);
    event CompanyStatusChanged(uint256 indexed companyId, CompanyStatus status);

    constructor() {
        deployer = msg.sender;
    }

    modifier onlyFactory() {
        if (factory == address(0) || msg.sender != factory) revert NotFactory();
        _;
    }

    /// @notice Bind the factory and the governance module. Once, by the deployer, before any company.
    /// @dev This is the only call that grants the factory its powers. Until it runs, `register`,
    ///      `setManifest` and `bumpControlVersion` refuse everything, so a registry that was never
    ///      initialized cannot produce a half-wired company.
    function initialize(address factory_, address governance_, address appointments_, address mandates_)
        external
    {
        if (msg.sender != deployer) revert NotDeployer();
        if (factory != address(0) || governance != address(0)) revert AlreadyInitialized();
        if (factory_ == address(0) || governance_ == address(0)) revert GovernanceAlreadySet(address(0));

        factory = factory_;
        governance = governance_;
        isControlMutator[governance_] = true;
        isControlMutator[appointments_] = true;
        isControlMutator[mandates_] = true;

        emit GovernanceSet(governance_);
        emit ControlMutatorSet(governance_, true);
        emit ControlMutatorSet(appointments_, true);
        emit ControlMutatorSet(mandates_, true);
    }

    /// @notice Bind a freshly minted token id to a permanent company id. Factory only, one way.
    /// @dev The manifest is attached in a second call by the same factory within the same
    ///      transaction, because the treasury and module addresses are derived from the company id
    ///      this function returns.
    function register(uint256 tokenId, address controller) external onlyFactory returns (uint256 companyId) {
        if (_companyIdOfToken[tokenId] != 0) revert TokenAlreadyRegistered(tokenId);
        companyId = ++companyCount;
        _companyIdOfToken[tokenId] = companyId;
        _tokenIdOf[companyId] = tokenId;
        _controllerOf[companyId] = controller;
        _controlVersion[companyId] = 1;
        _governanceVersion[companyId] = 1;
        _status[companyId] = CompanyStatus.Created;

        emit CompanyRegistered(companyId, tokenId, controller, address(0), address(0));
        emit ControlVersionBumped(companyId, 1, msg.sender);
    }

    /// @notice Attach or replace the module manifest. Factory only.
    /// @dev Every call bumps `manifestVersion`, so an offchain reader can tell which manifest it is
    ///      looking at. Replacing a manifest is how a module is upgraded without moving the company.
    function setManifest(uint256 companyId, ICompanyRegistry.ModuleManifest calldata manifest)
        external
        onlyFactory
        returns (uint64 manifestVersion)
    {
        if (_tokenIdOf[companyId] == 0) revert UnknownCompany(companyId);
        ICompanyRegistry.ModuleManifest storage stored = _manifestOf[companyId];
        manifestVersion = stored.manifestVersion + 1;

        ICompanyRegistry.ModuleManifest memory next = manifest;
        next.manifestVersion = manifestVersion;
        _manifestOf[companyId] = next;

        emit ManifestAttached(companyId, manifestVersion, manifest.treasury, manifest.executionModule);
    }

    /// @notice Allow an authority (appointment or mandate registry) to advance a company's epoch.
    function setControlMutator(address mutator, bool allowed) external onlyFactory {
        isControlMutator[mutator] = allowed;
        emit ControlMutatorSet(mutator, allowed);
    }

    /// @notice Advance the control epoch of a company. Only registered mutators.
    function bumpControlVersion(uint256 companyId) external returns (uint256 newVersion) {
        if (!isControlMutator[msg.sender]) revert NotAuthorizedMutator();
        return _bump(companyId);
    }

    /// @notice Advance the governance-rule-set version of a company. Only registered mutators.
    /// @dev Separate from the control epoch on purpose. The epoch is "who may spend", and a change to
    ///      it must stale every signed approval. This is "what the rules are" — a rotation delay, a
    ///      controller topology — and a rule change does not move authority, so bumping the epoch
    ///      here would invalidate approvals for a reason that does not affect them.
    function bumpGovernanceVersion(uint256 companyId) external returns (uint64 newVersion) {
        if (!isControlMutator[msg.sender]) revert NotAuthorizedMutator();
        if (_tokenIdOf[companyId] == 0) revert UnknownCompany(companyId);
        newVersion = ++_governanceVersion[companyId];
        emit GovernanceVersionBumped(companyId, newVersion, msg.sender);
    }

    /// @notice Stop all settlement for a company. Controller only. FR-07 step 1.
    /// @dev Checked by the ExecutionModule before anything else, so a paused company refuses with
    ///      one reason regardless of the state of any individual mandate.
    function pause(uint256 companyId) external {
        if (msg.sender != controllerOf(companyId)) revert NotController(companyId);
        CompanyStatus current = _status[companyId];
        if (current == CompanyStatus.Closed) {
            revert InvalidStatusTransition(companyId, current, CompanyStatus.Suspended);
        }
        _paused[companyId] = true;
        _status[companyId] = CompanyStatus.Suspended;
        uint256 controlVersion = _bump(companyId);
        emit CompanyPauseSet(companyId, true, controlVersion);
        emit CompanyStatusChanged(companyId, CompanyStatus.Suspended);
    }

    /// @notice Lift a pause. Controller only.
    function unpause(uint256 companyId) external {
        if (msg.sender != controllerOf(companyId)) revert NotController(companyId);
        CompanyStatus current = _status[companyId];
        if (current == CompanyStatus.Closed) {
            revert InvalidStatusTransition(companyId, current, CompanyStatus.Active);
        }
        _paused[companyId] = false;
        _status[companyId] = CompanyStatus.Active;
        uint256 controlVersion = _bump(companyId);
        emit CompanyPauseSet(companyId, false, controlVersion);
        emit CompanyStatusChanged(companyId, CompanyStatus.Active);
    }

    /// @notice Close a company. Controller only, from Active or Suspended, terminal.
    /// @dev Closing erases nothing: obligations, evidence, instruments and control history stay
    ///      readable. It stops new payments and new obligations. A closed company cannot be reopened,
    ///      because a company that can be reopened is not closed.
    function close(uint256 companyId) external {
        if (msg.sender != controllerOf(companyId)) revert NotController(companyId);
        CompanyStatus current = _status[companyId];
        if (current != CompanyStatus.Active && current != CompanyStatus.Suspended) {
            revert InvalidStatusTransition(companyId, current, CompanyStatus.Closed);
        }
        _status[companyId] = CompanyStatus.Closed;
        _paused[companyId] = true;
        uint256 controlVersion = _bump(companyId);
        emit CompanyStatusChanged(companyId, CompanyStatus.Closed);
        emit CompanyPauseSet(companyId, true, controlVersion);
    }

    /// @notice Move a Created company to Active. Called when its first mandate is issued.
    /// @dev Control mutators only: the mandate and appointment registries are the authorities that
    ///      bring a company into operation.
    function markActive(uint256 companyId) external {
        if (!isControlMutator[msg.sender]) revert NotAuthorizedMutator();
        if (_status[companyId] == CompanyStatus.Created) {
            _status[companyId] = CompanyStatus.Active;
            emit CompanyStatusChanged(companyId, CompanyStatus.Active);
        }
    }

    function statusOf(uint256 companyId) external view returns (CompanyStatus) {
        return _status[companyId];
    }

    function isClosed(uint256 companyId) external view returns (bool) {
        return _status[companyId] == CompanyStatus.Closed;
    }

    function _bump(uint256 companyId) private returns (uint256 newVersion) {
        if (_tokenIdOf[companyId] == 0) revert UnknownCompany(companyId);
        newVersion = ++_controlVersion[companyId];
        emit ControlVersionBumped(companyId, newVersion, msg.sender);
    }

    function companyIdOfToken(uint256 tokenId) external view returns (uint256) {
        return _companyIdOfToken[tokenId];
    }

    function tokenIdOf(uint256 companyId) external view returns (uint256) {
        uint256 tokenId = _tokenIdOf[companyId];
        if (tokenId == 0) revert UnknownCompany(companyId);
        return tokenId;
    }

    /// @notice The address that governs the company right now. Delegates to governance.
    function controllerOf(uint256 companyId) public view returns (address) {
        address governor = governance;
        if (governor != address(0)) {
            address controller = ICompanyGovernance(governor).controllerOf(companyId);
            if (controller == address(0)) revert UnknownCompany(companyId);
            return controller;
        }
        address controller = _controllerOf[companyId];
        if (controller == address(0)) revert UnknownCompany(companyId);
        return controller;
    }

    /// @notice The controller recorded at creation, before any founder rotation.
    function registeredControllerOf(uint256 companyId) public view returns (address) {
        address controller = _controllerOf[companyId];
        if (controller == address(0)) revert UnknownCompany(companyId);
        return controller;
    }

    function controlVersion(uint256 companyId) external view returns (uint256) {
        return _controlVersion[companyId];
    }

    /// @notice The governance rule-set version in force for a company. Starts at 1 and moves when the
    ///         rules change: a rotation delay, or a change of controller topology.
    function governanceVersion(uint256 companyId) external view returns (uint64) {
        return _governanceVersion[companyId];
    }

    function isPaused(uint256 companyId) external view returns (bool) {
        return _paused[companyId];
    }

    function manifestOf(uint256 companyId) external view returns (ICompanyRegistry.ModuleManifest memory) {
        return _manifestOf[companyId];
    }

    function manifestVersionOf(uint256 companyId) external view returns (uint64) {
        return _manifestOf[companyId].manifestVersion;
    }

    function treasuryOf(uint256 companyId) external view returns (address) {
        return _manifestOf[companyId].treasury;
    }

    function executionModuleOf(uint256 companyId) external view returns (address) {
        return _manifestOf[companyId].executionModule;
    }

    function governanceOf(uint256 companyId) external view returns (address) {
        return _manifestOf[companyId].governance;
    }

    function participationRegistryOf(uint256 companyId) external view returns (address) {
        return _manifestOf[companyId].participationRegistry;
    }

    function participantRegistryOf(uint256 companyId) external view returns (address) {
        return _manifestOf[companyId].participantRegistry;
    }

    function evidenceRegistryOf(uint256 companyId) external view returns (address) {
        return _manifestOf[companyId].evidenceRegistry;
    }
}
