// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CompanyRegistry} from "./CompanyRegistry.sol";
import {ICompanyGovernance} from "./interfaces/ICompanyGovernance.sol";

/// @title FounderGovernance
/// @notice Single-founder topology of ICompanyGovernance for this slice.
/// @dev Two-step founder rotation. The founder proposes a nominee; nothing moves until the nominee
///      accepts. Acceptance is the only transition that changes authority, and it advances the
///      company's control epoch, so every approval signed by the previous founder is stale the
///      moment the rotation lands. That is what closes v1's "a lost controller key bricks the
///      treasury" gap without introducing a window in which two addresses both govern.
///
///      A proposal deliberately does not bump the epoch. An intent that moved authority would be a
///      one-step transfer wearing a two-step name.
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

    event FounderTransferProposed(uint256 indexed companyId, address indexed from, address indexed to);
    /// @dev Named and shaped exactly as docs/INTERFACES.md section 1 specifies, because the
    ///      indexer thread registers this signature. The epoch the rotation landed at is readable
    ///      from `ControlVersionBumped` in the same transaction, so it is not duplicated here.
    event FounderTransferred(uint256 indexed companyId, address indexed from, address indexed to);
    event FounderTransferCancelled(uint256 indexed companyId, address indexed from, address indexed to);

    CompanyRegistry public immutable registry;
    address public immutable deployer;
    address public factory;

    mapping(uint256 companyId => address founder) private _founder;
    mapping(uint256 companyId => address nominee) private _pending;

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

    /// @notice Bind a company's founder. Called once by the factory at creation.
    function initialize(uint256 companyId, address founder) external {
        if (factory == address(0) || msg.sender != factory) revert NotFactory();
        if (_founder[companyId] != address(0)) revert FounderAlreadySet(companyId);
        if (founder == address(0)) revert ZeroAddress();
        _founder[companyId] = founder;
    }

    /// @notice Propose a founder rotation. Founder only.
    function proposeFounder(uint256 companyId, address next) external {
        if (next == address(0)) revert ZeroAddress();
        address current = _requireFounder(companyId);
        if (msg.sender != current) revert NotFounder(companyId, msg.sender);
        if (next == current) revert NomineeIsFounder();

        _pending[companyId] = next;
        emit FounderTransferProposed(companyId, current, next);
    }

    /// @notice Withdraw a pending rotation. Founder only.
    function cancelFounderTransfer(uint256 companyId) external {
        address current = _requireFounder(companyId);
        if (msg.sender != current) revert NotFounder(companyId, msg.sender);
        address nominee = _pending[companyId];
        if (nominee == address(0)) revert NotPendingFounder(companyId);

        _pending[companyId] = address(0);
        emit FounderTransferCancelled(companyId, current, nominee);
    }

    /// @notice Accept a pending rotation. Nominee only. Where authority actually moves.
    /// @dev The epoch bump is not decoration: it is the reason an approval signed under the old
    ///      founder cannot be replayed after control changes hands (SPEC 8, test 16).
    function acceptFounder(uint256 companyId) external {
        address nominee = _pending[companyId];
        if (nominee == address(0) || msg.sender != nominee) revert NotPendingFounder(companyId);

        address previous = _requireFounder(companyId);
        _founder[companyId] = nominee;
        _pending[companyId] = address(0);

        registry.bumpControlVersion(companyId);
        emit FounderTransferred(companyId, previous, nominee);
    }

    // --------------------------------------------------------------------- views

    function controllerOf(uint256 companyId) external view returns (address) {
        return _requireFounder(companyId);
    }

    function isGovernor(uint256 companyId, address actor) external view returns (bool) {
        return _founder[companyId] != address(0) && _founder[companyId] == actor;
    }

    function pendingFounderOf(uint256 companyId) external view returns (address) {
        return _pending[companyId];
    }

    // --------------------------------------------------------------------- internal

    function _requireFounder(uint256 companyId) private view returns (address founder) {
        founder = _founder[companyId];
        if (founder == address(0)) revert UnknownCompany(companyId);
    }
}
