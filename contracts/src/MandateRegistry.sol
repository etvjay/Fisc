// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CompanyRegistry} from "./CompanyRegistry.sol";
import {TimeLib} from "./libraries/TimeLib.sol";

/// @title MandateRegistry
/// @notice The spending mandate a company grants its agent: caps, validity window and lifecycle.
/// @dev Enforcement model
///      - Caps are per transaction, per UTC day and per UTC calendar month. A cap of
///        `type(uint256).max` means "no cap at this level".
///      - Spend counters are keyed by (companyId, asset, window index), NOT by mandate id. A
///        revision creates a new mandate record but the counters carry over, and splitting a
///        payment across two calls hits the same counter. Neither revising nor re-appointing can
///        reset spend.
///      - `consume` is the single state-mutating entry point and is callable only by the company's
///        ExecutionModule, so no other path can move the counters.
///      - Every lifecycle change (create, revise, suspend, resume, revoke) advances the company's
///        control epoch, which invalidates approvals signed under the previous epoch.
contract MandateRegistry {
    using TimeLib for uint256;

    error UnknownCompany(uint256 companyId);
    error NotController(uint256 companyId);
    error NotExecutionModule(uint256 companyId);
    error UnknownMandate(uint256 mandateId);
    error MandateNotActive(uint256 mandateId);
    error MandateSuspended(uint256 mandateId);
    error MandateRevoked(uint256 mandateId);
    error MandateNotYetValid(uint256 mandateId);
    error MandateExpired(uint256 mandateId);
    error StaleMandateVersion(uint256 expected, uint256 actual);
    error MandateCompanyMismatch(uint256 mandateId);
    error PerTxCapExceeded(uint256 amount, uint256 cap);
    error DailyCapExceeded(uint256 projected, uint256 cap);
    error MonthlyCapExceeded(uint256 projected, uint256 cap);
    error InvalidWindow();
    error ZeroAsset();
    error MandateAssetMismatch(uint256 mandateId, address expected, address actual);
    error CompanyHalted(uint256 companyId);

    enum Status {
        None,
        Active,
        Suspended,
        Revoked,
        Superseded
    }

    struct Mandate {
        uint256 mandateId;
        uint256 companyId;
        uint256 version;
        address asset;
        uint256 perTxCap;
        uint256 dailyCap;
        uint256 monthlyCap;
        uint64 validFrom;
        uint64 validUntil;
        Status status;
        uint256 issuedAtControlVersion;
        uint64 createdAt;
    }

    struct WindowSpend {
        uint256 dayIndex;
        uint256 daySpent;
        uint256 monthIndex;
        uint256 monthSpent;
    }

    CompanyRegistry public immutable registry;

    mapping(uint256 companyId => uint256 mandateId) private _currentMandate;
    mapping(uint256 mandateId => Mandate) private _mandates;
    // Revision history is keyed by company, so the full chain of caps stays auditable.
    mapping(uint256 companyId => uint256[] mandateIds) private _revisionHistory;
    // A revoke is a durable halt: once set, no mandate can be issued or revised for the company.
    mapping(uint256 companyId => bool halted) private _halted;
    // (companyId, asset) => rolling window counters. Company-scoped so no mandate can reset spend.
    mapping(uint256 companyId => mapping(address asset => WindowSpend)) private _spend;
    uint256 public mandateCount;

    event MandateIssued(
        uint256 indexed mandateId,
        uint256 indexed companyId,
        uint256 indexed version,
        address asset,
        uint256 perTxCap,
        uint256 dailyCap,
        uint256 monthlyCap,
        uint64 validFrom,
        uint64 validUntil,
        uint256 controlVersion
    );
    event MandateRevised(
        uint256 indexed mandateId,
        uint256 indexed companyId,
        uint256 indexed version,
        uint256 supersededMandateId,
        uint256 controlVersion
    );
    event MandatePaused(uint256 indexed mandateId, uint256 indexed companyId, uint256 controlVersion);
    event MandateResumedEvent(uint256 indexed mandateId, uint256 indexed companyId, uint256 controlVersion);
    event MandateRevokedEvent(uint256 indexed mandateId, uint256 indexed companyId, uint256 controlVersion);
    event SpendConsumed(
        uint256 indexed companyId, address indexed asset, uint256 amount, uint256 daySpent, uint256 monthSpent
    );

    constructor(CompanyRegistry registry_) {
        registry = registry_;
    }

    modifier onlyController(uint256 companyId) {
        if (msg.sender != registry.controllerOf(companyId)) revert NotController(companyId);
        _;
    }

    modifier onlyExecutionModule(uint256 companyId) {
        if (msg.sender != registry.executionModuleOf(companyId)) revert NotExecutionModule(companyId);
        _;
    }

    /// @notice Issue a mandate. The first mandate for a company; use `revise` afterwards.
    function issue(
        uint256 companyId,
        address asset,
        uint256 perTxCap,
        uint256 dailyCap,
        uint256 monthlyCap,
        uint64 validFrom,
        uint64 validUntil
    ) external onlyController(companyId) returns (uint256 mandateId) {
        if (_halted[companyId]) revert CompanyHalted(companyId);
        if (_currentMandate[companyId] != 0) revert MandateNotActive(_currentMandate[companyId]);
        (mandateId,) = _createMandate(companyId, asset, perTxCap, dailyCap, monthlyCap, validFrom, validUntil, 1);
    }

    /// @notice Revise the mandate. Creates a new mandate record at version+1 and supersedes the old.
    /// @dev Spend counters are company-scoped and carry over; a revision can never reset them.
    function revise(
        uint256 companyId,
        address asset,
        uint256 perTxCap,
        uint256 dailyCap,
        uint256 monthlyCap,
        uint64 validFrom,
        uint64 validUntil
    ) external onlyController(companyId) returns (uint256 newMandateId) {
        if (_halted[companyId]) revert CompanyHalted(companyId);
        uint256 oldId = _currentMandate[companyId];
        if (oldId == 0) revert UnknownMandate(oldId);

        uint256 version = _mandates[oldId].version + 1;
        _mandates[oldId].status = Status.Superseded;

        uint256 controlVersion;
        (newMandateId, controlVersion) =
            _createMandate(companyId, asset, perTxCap, dailyCap, monthlyCap, validFrom, validUntil, version);

        emit MandateRevised(newMandateId, companyId, version, oldId, controlVersion);
    }

    function suspend(uint256 companyId) external onlyController(companyId) {
        uint256 id = _requireCurrent(companyId);
        if (_mandates[id].status != Status.Active) revert MandateNotActive(id);
        _mandates[id].status = Status.Suspended;
        uint256 controlVersion = registry.bumpControlVersion(companyId);
        emit MandatePaused(id, companyId, controlVersion);
    }

    function resume(uint256 companyId) external onlyController(companyId) {
        uint256 id = _requireCurrent(companyId);
        if (_mandates[id].status != Status.Suspended) revert MandateNotActive(id);
        _mandates[id].status = Status.Active;
        uint256 controlVersion = registry.bumpControlVersion(companyId);
        emit MandateResumedEvent(id, companyId, controlVersion);
    }

    /// @notice Permanent revocation. The current mandate can never become active again.
    function revoke(uint256 companyId) external onlyController(companyId) {
        uint256 id = _requireCurrent(companyId);
        if (_mandates[id].status == Status.Revoked) revert MandateRevoked(id);
        _mandates[id].status = Status.Revoked;
        // Latch: a revoked company cannot be re-armed by a later issue or revise.
        _halted[companyId] = true;
        uint256 controlVersion = registry.bumpControlVersion(companyId);
        emit MandateRevokedEvent(id, companyId, controlVersion);
    }

    /// @notice Atomically validate a spend against every cap and record it. ExecutionModule only.
    /// @dev Reverts with a specific reason so the UI can explain which cap was hit.
    function consume(
        uint256 companyId,
        uint256 mandateId,
        uint256 expectedVersion,
        address asset,
        uint256 amount,
        uint256 timestamp
    ) external onlyExecutionModule(companyId) {
        Mandate storage mandate = _mandates[mandateId];
        if (mandate.mandateId == 0) revert UnknownMandate(mandateId);
        if (mandate.companyId != companyId) revert MandateCompanyMismatch(mandateId);
        if (mandate.status == Status.Revoked) revert MandateRevoked(mandateId);
        if (mandate.status == Status.Suspended) revert MandateSuspended(mandateId);
        if (mandate.status != Status.Active) revert MandateNotActive(mandateId);
        if (mandate.version != expectedVersion) revert StaleMandateVersion(mandate.version, expectedVersion);
        if (mandate.asset != asset) revert MandateAssetMismatch(mandateId, mandate.asset, asset);
        if (timestamp < mandate.validFrom) revert MandateNotYetValid(mandateId);
        if (timestamp > mandate.validUntil) revert MandateExpired(mandateId);

        if (amount > mandate.perTxCap) revert PerTxCapExceeded(amount, mandate.perTxCap);

        WindowSpend storage spend = _spend[companyId][asset];
        uint256 day = TimeLib.dayIndex(timestamp);
        uint256 month = TimeLib.monthIndex(timestamp);

        if (spend.dayIndex != day) {
            spend.dayIndex = day;
            spend.daySpent = 0;
        }
        if (spend.monthIndex != month) {
            spend.monthIndex = month;
            spend.monthSpent = 0;
        }

        uint256 projectedDay = spend.daySpent + amount;
        if (projectedDay > mandate.dailyCap) revert DailyCapExceeded(projectedDay, mandate.dailyCap);

        uint256 projectedMonth = spend.monthSpent + amount;
        if (projectedMonth > mandate.monthlyCap) revert MonthlyCapExceeded(projectedMonth, mandate.monthlyCap);

        spend.daySpent = projectedDay;
        spend.monthSpent = projectedMonth;

        emit SpendConsumed(companyId, asset, amount, projectedDay, projectedMonth);
    }

    // --------------------------------------------------------------------- views

    function currentMandateId(uint256 companyId) external view returns (uint256) {
        return _currentMandate[companyId];
    }

    function mandateOf(uint256 mandateId) external view returns (Mandate memory) {
        return _mandates[mandateId];
    }

    /// @notice Every mandate id issued for a company, in order. First element is version 1.
    function revisionsOf(uint256 companyId) external view returns (uint256[] memory) {
        return _revisionHistory[companyId];
    }

    /// @notice Whether the company's spending authority has been permanently revoked.
    function isHalted(uint256 companyId) external view returns (bool) {
        return _halted[companyId];
    }

    /// @notice Spend for the *current* UTC day and month. A window that has rolled over reads zero
    ///         rather than the previous window's total, so offchain readers cannot be misled.
    function spendOf(uint256 companyId, address asset) external view returns (WindowSpend memory spend) {
        spend = _spend[companyId][asset];
        if (spend.dayIndex != TimeLib.dayIndex(block.timestamp)) {
            spend.dayIndex = TimeLib.dayIndex(block.timestamp);
            spend.daySpent = 0;
        }
        if (spend.monthIndex != TimeLib.monthIndex(block.timestamp)) {
            spend.monthIndex = TimeLib.monthIndex(block.timestamp);
            spend.monthSpent = 0;
        }
    }

    /// @notice Remaining headroom today and this month for a company's asset.
    function headroom(uint256 companyId, uint256 mandateId, uint256 timestamp)
        external
        view
        returns (uint256 dailyRemaining, uint256 monthlyRemaining)
    {
        Mandate memory mandate = _mandates[mandateId];
        if (mandate.mandateId == 0) revert UnknownMandate(mandateId);
        if (mandate.companyId != companyId) revert MandateCompanyMismatch(mandateId);
        WindowSpend memory spend = _spend[companyId][mandate.asset];
        uint256 daySpent = spend.dayIndex == TimeLib.dayIndex(timestamp) ? spend.daySpent : 0;
        uint256 monthSpent = spend.monthIndex == TimeLib.monthIndex(timestamp) ? spend.monthSpent : 0;
        dailyRemaining = mandate.dailyCap > daySpent ? mandate.dailyCap - daySpent : 0;
        monthlyRemaining = mandate.monthlyCap > monthSpent ? mandate.monthlyCap - monthSpent : 0;
    }

    // --------------------------------------------------------------------- internal

    function _createMandate(
        uint256 companyId,
        address asset,
        uint256 perTxCap,
        uint256 dailyCap,
        uint256 monthlyCap,
        uint64 validFrom,
        uint64 validUntil,
        uint256 version
    ) private returns (uint256 mandateId, uint256 controlVersion) {
        if (asset == address(0)) revert ZeroAsset();
        if (validUntil <= validFrom || validUntil <= block.timestamp) revert InvalidWindow();

        mandateId = ++mandateCount;
        // Bump first so the mandate records the epoch it was actually issued under.
        controlVersion = registry.bumpControlVersion(companyId);

        _mandates[mandateId] = Mandate({
            mandateId: mandateId,
            companyId: companyId,
            version: version,
            asset: asset,
            perTxCap: perTxCap,
            dailyCap: dailyCap,
            monthlyCap: monthlyCap,
            validFrom: validFrom,
            validUntil: validUntil,
            status: Status.Active,
            issuedAtControlVersion: controlVersion,
            createdAt: uint64(block.timestamp)
        });
        _currentMandate[companyId] = mandateId;
        _revisionHistory[companyId].push(mandateId);

        emit MandateIssued(
            mandateId, companyId, version, asset, perTxCap, dailyCap, monthlyCap, validFrom, validUntil, controlVersion
        );
    }

    function _requireCurrent(uint256 companyId) private view returns (uint256 id) {
        id = _currentMandate[companyId];
        if (id == 0) revert UnknownMandate(id);
    }
}
