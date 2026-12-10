// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ICompanyRegistry} from "./interfaces/ICompanyRegistry.sol";

/// @title CompanyRegistry
/// @notice Permanent company identity, the module manifest for each company, and the control epoch.
/// @dev `companyId` is assigned once and bound to a token id permanently. `controlVersion` is a
///      monotonic epoch that is bumped by every authority that changes who may spend on the
///      company's behalf (appointments, mandates). Signed payment approvals embed the epoch they
///      were issued under, so any control change invalidates approvals signed before it.
contract CompanyRegistry is ICompanyRegistry {
    error NotFactory();
    error NotAuthorizedMutator();
    error UnknownCompany(uint256 companyId);
    error TokenAlreadyRegistered(uint256 tokenId);
    error ManifestAlreadySet(uint256 companyId);

    address public immutable factory;
    uint256 public companyCount;

    mapping(uint256 tokenId => uint256 companyId) private _companyIdOfToken;
    mapping(uint256 companyId => uint256 tokenId) private _tokenIdOf;
    mapping(uint256 companyId => address controller) private _controllerOf;
    mapping(uint256 companyId => uint256 version) private _controlVersion;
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
    event ManifestAttached(uint256 indexed companyId, address treasury, address executionModule);
    event ControlMutatorSet(address indexed mutator, bool allowed);

    constructor() {
        factory = msg.sender;
    }

    modifier onlyFactory() {
        if (msg.sender != factory) revert NotFactory();
        _;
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

        emit CompanyRegistered(companyId, tokenId, controller, address(0), address(0));
        emit ControlVersionBumped(companyId, 1, msg.sender);
    }

    /// @notice Attach the module manifest to a registered company. Factory only, one time.
    function setManifest(uint256 companyId, ICompanyRegistry.ModuleManifest calldata manifest) external onlyFactory {
        if (_tokenIdOf[companyId] == 0) revert UnknownCompany(companyId);
        ICompanyRegistry.ModuleManifest storage existing = _manifestOf[companyId];
        if (existing.executionModule != address(0)) revert ManifestAlreadySet(companyId);
        _manifestOf[companyId] = manifest;
        emit ManifestAttached(companyId, manifest.treasury, manifest.executionModule);
    }

    /// @notice Allow an authority (appointment or mandate registry) to advance a company's epoch.
    function setControlMutator(address mutator, bool allowed) external onlyFactory {
        isControlMutator[mutator] = allowed;
        emit ControlMutatorSet(mutator, allowed);
    }

    /// @notice Advance the control epoch of a company. Only registered mutators.
    function bumpControlVersion(uint256 companyId) external returns (uint256 newVersion) {
        if (!isControlMutator[msg.sender]) revert NotAuthorizedMutator();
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

    function controllerOf(uint256 companyId) public view returns (address) {
        address controller = _controllerOf[companyId];
        if (controller == address(0)) revert UnknownCompany(companyId);
        return controller;
    }

    function controlVersion(uint256 companyId) external view returns (uint256) {
        return _controlVersion[companyId];
    }

    function manifestOf(uint256 companyId) external view returns (ICompanyRegistry.ModuleManifest memory) {
        return _manifestOf[companyId];
    }

    function treasuryOf(uint256 companyId) external view returns (address) {
        return _manifestOf[companyId].treasury;
    }

    function executionModuleOf(uint256 companyId) external view returns (address) {
        return _manifestOf[companyId].executionModule;
    }
}
