// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CompanyRegistry} from "./CompanyRegistry.sol";
import {AppointmentRegistry} from "./AppointmentRegistry.sol";
import {TimeLib} from "./libraries/TimeLib.sol";

/// @title MandateRegistry
/// @notice The spending mandate a company grants its agent: authority bands, caps, validity and lifecycle.
/// @dev Enforcement model
///      - Caps are per transaction, per UTC day, per UTC calendar month, and optionally per recipient
///        (cumulative, lifetime) and per category (per UTC calendar month). A cap of `0` means "no
///        specific cap"; the per-tx and window caps still apply. `type(uint256).max` is the explicit
///        way to say "unbounded at this level".
///      - Spend counters are keyed by (companyId, asset, window), NOT by mandate id, even though a
///        recipient or category *cap* is written against a mandate id. A revision creates a new
///        mandate record but the counters carry over, so revising the mandate can never reset spend
///        and thereby bypass a cap. Splitting one payment across two calls hits the same counter.
///      - `consume` is the single state-mutating entry point and is callable only by the company's
///        ExecutionModule, so no other path can move the counters.
///      - Authority bands decide *who must authorise*, not just how large a payment may be. See
///        `authorityClass`.
///      - Every lifecycle change (create, revise, suspend, resume, revoke, cap change) advances the
///        company's control epoch, invalidating approvals signed under the previous epoch.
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
    error RecipientCapExceeded(address recipient, uint256 projected, uint256 cap);
    error CategoryCapExceeded(bytes32 category, uint256 projected, uint256 cap);
    error AssetCapExceeded(address asset, uint256 projected, uint256 cap);
    error InvalidWindow();
    error ZeroAsset();
    error MandateAssetMismatch(uint256 mandateId, address expected, address actual);
    error CompanyHalted(uint256 companyId);
    error InvalidAuthorityBands(uint256 autonomousLimit, uint256 conditionalLimit, uint256 perTxCap);
    error ZeroRecipient();
    error RecipientNotAllowed(address recipient);

    enum Status {
        None,
        Active,
        Suspended,
        Revoked,
        Superseded
    }

    /// @notice Who must authorise a payment of a given size.
    /// @dev `None` is returned only for a mandate that does not exist; live mandates answer one of
    ///      the other three. The numeric order is monotonic in required authority.
    enum AuthorityClass {
        None,
        Autonomous,
        Conditional,
        Human
    }

    struct Mandate {
        uint256 mandateId;
        uint256 companyId;
        uint256 version;
        address asset;
        uint256 perTxCap;
        uint256 dailyCap;
        uint256 monthlyCap;
        uint256 autonomousLimit;
        uint256 conditionalLimit;
        uint64 validFrom;
        uint64 validUntil;
        Status status;
        uint256 issuedAtControlVersion;
        uint64 createdAt;
    }

    /// @notice One spend under evaluation. Grouped because eight positional arguments push the
    ///         optimizer past the stack limit, and because the seven fields belong to one thing.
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

    struct WindowSpend {
        uint256 dayIndex;
        uint256 daySpent;
        uint256 monthIndex;
        uint256 monthSpent;
    }

    CompanyRegistry public immutable registry;
    /// @notice Kept current through `setAppointments`, because the mandate registry notifies it when a
    ///         mandate is issued or revised (SPEC 4.7 wants the appointment's mandate to be live).
    AppointmentRegistry public appointments;

    mapping(uint256 companyId => uint256 mandateId) private _currentMandate;
    mapping(uint256 mandateId => Mandate) private _mandates;
    // Revision history is keyed by company, so the full chain of caps stays auditable.
    mapping(uint256 companyId => uint256[] mandateIds) private _revisionHistory;
    // A revoke is a durable halt: once set, no mandate can be issued or revised for the company.
    mapping(uint256 companyId => bool halted) private _halted;
    // (companyId, asset) => rolling window counters. Company-scoped so no mandate can reset spend.
    mapping(uint256 companyId => mapping(address asset => WindowSpend)) private _spend;
    // Optional per-recipient and per-category caps, written against a mandate id.
    mapping(uint256 mandateId => mapping(address recipient => uint256 cap)) private _recipientCap;
    mapping(uint256 mandateId => mapping(bytes32 category => uint256 cap)) private _categoryCap;
    // Spend is company-scoped, so a cap cannot be reset by revising the mandate it was written on.
    mapping(uint256 companyId => mapping(address recipient => uint256 spent)) private _recipientSpent;
    mapping(uint256 companyId => mapping(bytes32 category => uint256 monthIndex)) private _categoryMonth;
    mapping(uint256 companyId => mapping(bytes32 category => uint256 monthSpent)) private _categorySpent;
    // Optional asset-specific cap: cumulative lifetime spend per (company, asset).
    mapping(uint256 companyId => mapping(address asset => uint256 cap)) private _assetCap;
    mapping(uint256 companyId => mapping(address asset => uint256 spent)) private _assetSpent;
    // Optional allowed-recipient rules (SPEC 4.8). Presence of any entry makes the list governing.
    mapping(uint256 mandateId => mapping(address recipient => bool)) private _recipientAllowed;
    mapping(uint256 mandateId => uint256 count) private _allowlistCount;
    uint256 public mandateCount;

    event MandateIssued(
        uint256 indexed mandateId,
        uint256 indexed companyId,
        uint256 indexed version,
        address asset,
        uint256 perTxCap,
        uint256 dailyCap,
        uint256 monthlyCap,
        uint256 autonomousLimit,
        uint256 conditionalLimit,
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
    event RecipientCapSet(uint256 indexed mandateId, address indexed recipient, uint256 cap);
    event CategoryCapSet(uint256 indexed mandateId, bytes32 indexed category, uint256 cap);
    event AssetCapSet(uint256 indexed mandateId, address indexed asset, uint256 cap);
    event RecipientAllowedSet(uint256 indexed mandateId, address indexed recipient, bool allowed);
    event AppointmentsSet(address indexed appointments);
    event SpendConsumed(
        uint256 indexed companyId,
        address indexed asset,
        uint256 amount,
        address indexed recipient,
        bytes32 category,
        AuthorityClass authorityClass,
        uint256 daySpent,
        uint256 monthSpent
    );

    constructor(CompanyRegistry registry_) {
        registry = registry_;
    }

    /// @notice Bind the appointment registry. Factory only, once.
    function setAppointments(address appointments_) external {
        if (msg.sender != registry.deployer()) revert NotController(0);
        if (address(appointments) != address(0)) revert NotController(0);
        appointments = AppointmentRegistry(appointments_);
        emit AppointmentsSet(appointments_);
    }

    /// @notice Add or remove an allowed recipient. Controller only.
    /// @dev If a mandate has any allowlisted recipient, every payment must go to one of them. A
    ///      mandate with none keeps the v2 behaviour: the caps govern.
    function setRecipientAllowed(uint256 mandateId, address recipient, bool allowed) external {
        Mandate storage mandate = _require(mandateId);
        if (msg.sender != registry.controllerOf(mandate.companyId)) revert NotController(mandate.companyId);
        if (recipient == address(0)) revert ZeroRecipient();

        bool wasAllowed = _recipientAllowed[mandateId][recipient];
        if (allowed && !wasAllowed) {
            _recipientAllowed[mandateId][recipient] = true;
            _allowlistCount[mandateId] += 1;
        } else if (!allowed && wasAllowed) {
            _recipientAllowed[mandateId][recipient] = false;
            _allowlistCount[mandateId] -= 1;
        }
        registry.bumpControlVersion(mandate.companyId);
        emit RecipientAllowedSet(mandateId, recipient, allowed);
    }

    function isRecipientAllowed(uint256 mandateId, address recipient) external view returns (bool) {
        return _recipientAllowed[mandateId][recipient];
    }

    function hasRecipientAllowlist(uint256 mandateId) external view returns (bool) {
        return _allowlistCount[mandateId] != 0;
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
    /// @param autonomousLimit At or below this, the agent's own signature suffices. Zero disables
    ///        autonomous spending entirely, which is the v1 behaviour.
    /// @param conditionalLimit At or below this, the controller's signature suffices. Above it the
    ///        payment is Human: controller signature AND a controller-originated obligation.
    function issue(
        uint256 companyId,
        address asset,
        uint256 perTxCap,
        uint256 dailyCap,
        uint256 monthlyCap,
        uint256 autonomousLimit,
        uint256 conditionalLimit,
        uint64 validFrom,
        uint64 validUntil
    ) external onlyController(companyId) returns (uint256 mandateId) {
        if (_halted[companyId]) revert CompanyHalted(companyId);
        if (_currentMandate[companyId] != 0) revert MandateNotActive(_currentMandate[companyId]);
        (mandateId,) = _createMandate(
            companyId, asset, perTxCap, dailyCap, monthlyCap, autonomousLimit, conditionalLimit, validFrom, validUntil, 1
        );
    }

    /// @notice v1-shaped issue: no autonomous band, controller signs everything up to `perTxCap`.
    /// @dev Kept so a v1 client keeps its exact semantics rather than acquiring an autonomous band
    ///      it never asked for. Equivalent to `issue` with autonomousLimit 0 and conditionalLimit
    ///      equal to perTxCap.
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
        (mandateId,) = _createMandate(
            companyId, asset, perTxCap, dailyCap, monthlyCap, 0, perTxCap, validFrom, validUntil, 1
        );
    }

    /// @notice Revise the mandate. Creates a new mandate record at version+1 and supersedes the old.
    /// @dev Spend counters are company-scoped and carry over; a revision can never reset them.
    function revise(
        uint256 companyId,
        address asset,
        uint256 perTxCap,
        uint256 dailyCap,
        uint256 monthlyCap,
        uint256 autonomousLimit,
        uint256 conditionalLimit,
        uint64 validFrom,
        uint64 validUntil
    ) external onlyController(companyId) returns (uint256 newMandateId) {
        return _revise(
            companyId, asset, perTxCap, dailyCap, monthlyCap, autonomousLimit, conditionalLimit, validFrom, validUntil
        );
    }

    /// @notice v1-shaped revise: no autonomous band, controller signs everything up to `perTxCap`.
    function revise(
        uint256 companyId,
        address asset,
        uint256 perTxCap,
        uint256 dailyCap,
        uint256 monthlyCap,
        uint64 validFrom,
        uint64 validUntil
    ) external onlyController(companyId) returns (uint256 newMandateId) {
        return _revise(companyId, asset, perTxCap, dailyCap, monthlyCap, 0, perTxCap, validFrom, validUntil);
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

    /// @notice Cap cumulative lifetime payments to one recipient under this mandate. Controller only.
    function setRecipientCap(uint256 mandateId, address recipient, uint256 cap) external {
        Mandate storage mandate = _require(mandateId);
        if (msg.sender != registry.controllerOf(mandate.companyId)) revert NotController(mandate.companyId);
        if (recipient == address(0)) revert ZeroRecipient();
        _recipientCap[mandateId][recipient] = cap;
        registry.bumpControlVersion(mandate.companyId);
        emit RecipientCapSet(mandateId, recipient, cap);
    }

    /// @notice Cap spending in one category per UTC month under this mandate. Controller only.
    function setCategoryCap(uint256 mandateId, bytes32 category, uint256 cap) external {
        Mandate storage mandate = _require(mandateId);
        if (msg.sender != registry.controllerOf(mandate.companyId)) revert NotController(mandate.companyId);
        _categoryCap[mandateId][category] = cap;
        registry.bumpControlVersion(mandate.companyId);
        emit CategoryCapSet(mandateId, category, cap);
    }

    /// @notice Cap cumulative lifetime spend of one asset. Controller only.
    function setAssetCap(uint256 mandateId, address asset, uint256 cap) external {
        Mandate storage mandate = _require(mandateId);
        if (msg.sender != registry.controllerOf(mandate.companyId)) revert NotController(mandate.companyId);
        _assetCap[mandate.companyId][asset] = cap;
        registry.bumpControlVersion(mandate.companyId);
        emit AssetCapSet(mandateId, asset, cap);
    }

    /// @notice Atomically validate a spend against every cap and record it. ExecutionModule only.
    /// @dev Reverts with a specific reason so the UI can explain which cap was hit. Mirrors
    ///      `previewConsume`; `test_preview_agrees_with_consume` holds the two together.
    function consume(Spend calldata s) external onlyExecutionModule(s.companyId) returns (AuthorityClass authorityClass_) {
        Mandate storage mandate = _mandates[s.mandateId];
        if (mandate.mandateId == 0) revert UnknownMandate(s.mandateId);
        if (mandate.companyId != s.companyId) revert MandateCompanyMismatch(s.mandateId);
        if (mandate.status == Status.Revoked) revert MandateRevoked(s.mandateId);
        if (mandate.status == Status.Suspended) revert MandateSuspended(s.mandateId);
        if (mandate.status != Status.Active) revert MandateNotActive(s.mandateId);
        if (mandate.version != s.expectedVersion) revert StaleMandateVersion(mandate.version, s.expectedVersion);
        if (mandate.asset != s.asset) revert MandateAssetMismatch(s.mandateId, mandate.asset, s.asset);
        if (s.timestamp < mandate.validFrom) revert MandateNotYetValid(s.mandateId);
        if (s.timestamp > mandate.validUntil) revert MandateExpired(s.mandateId);

        if (_allowlistCount[s.mandateId] != 0 && !_recipientAllowed[s.mandateId][s.recipient]) {
            revert RecipientNotAllowed(s.recipient);
        }

        if (s.amount > mandate.perTxCap) revert PerTxCapExceeded(s.amount, mandate.perTxCap);

        WindowSpend storage spend = _spend[s.companyId][s.asset];
        _rollWindows(spend, s.timestamp);

        uint256 projectedDay = spend.daySpent + s.amount;
        if (projectedDay > mandate.dailyCap) revert DailyCapExceeded(projectedDay, mandate.dailyCap);

        uint256 projectedMonth = spend.monthSpent + s.amount;
        if (projectedMonth > mandate.monthlyCap) revert MonthlyCapExceeded(projectedMonth, mandate.monthlyCap);

        uint256 projectedRecipient = _recipientSpent[s.companyId][s.recipient] + s.amount;
        uint256 recipientCap = _recipientCap[s.mandateId][s.recipient];
        if (recipientCap != 0 && projectedRecipient > recipientCap) {
            revert RecipientCapExceeded(s.recipient, projectedRecipient, recipientCap);
        }

        uint256 month = TimeLib.monthIndex(s.timestamp);
        if (_categoryMonth[s.companyId][s.category] != month) {
            _categoryMonth[s.companyId][s.category] = month;
            _categorySpent[s.companyId][s.category] = 0;
        }
        uint256 projectedCategory = _categorySpent[s.companyId][s.category] + s.amount;
        uint256 categoryCap = _categoryCap[s.mandateId][s.category];
        if (categoryCap != 0 && projectedCategory > categoryCap) {
            revert CategoryCapExceeded(s.category, projectedCategory, categoryCap);
        }

        spend.daySpent = projectedDay;
        spend.monthSpent = projectedMonth;
        _recipientSpent[s.companyId][s.recipient] = projectedRecipient;
        _categorySpent[s.companyId][s.category] = projectedCategory;
        _chargeAssetCap(s.companyId, s.asset, s.amount);

        authorityClass_ = _classOf(mandate, s.amount);

        _emitConsumed(s, authorityClass_);
    }

    /// @notice Read-only twin of `consume`: would this spend pass, and if not, which gate refuses it.
    /// @dev Returns the selector of the error `consume` would raise, so the ExecutionModule can
    ///      record a denial it derived itself rather than one a caller asserted.
    function previewConsume(Spend calldata s) external view returns (bool ok, bytes4 code) {
        Mandate storage mandate = _mandates[s.mandateId];
        if (mandate.mandateId == 0) return (false, UnknownMandate.selector);
        if (mandate.companyId != s.companyId) return (false, MandateCompanyMismatch.selector);
        if (mandate.status == Status.Revoked) return (false, MandateRevoked.selector);
        if (mandate.status == Status.Suspended) return (false, MandateSuspended.selector);
        if (mandate.status != Status.Active) return (false, MandateNotActive.selector);
        if (mandate.version != s.expectedVersion) return (false, StaleMandateVersion.selector);
        if (mandate.asset != s.asset) return (false, MandateAssetMismatch.selector);
        if (s.timestamp < mandate.validFrom) return (false, MandateNotYetValid.selector);
        if (s.timestamp > mandate.validUntil) return (false, MandateExpired.selector);
        if (_allowlistCount[s.mandateId] != 0 && !_recipientAllowed[s.mandateId][s.recipient]) {
            return (false, RecipientNotAllowed.selector);
        }

        if (s.amount > mandate.perTxCap) return (false, PerTxCapExceeded.selector);

        WindowSpend memory spend = _spend[s.companyId][s.asset];
        if (spend.dayIndex != TimeLib.dayIndex(s.timestamp)) spend.daySpent = 0;
        if (spend.monthIndex != TimeLib.monthIndex(s.timestamp)) spend.monthSpent = 0;

        if (spend.daySpent + s.amount > mandate.dailyCap) return (false, DailyCapExceeded.selector);
        if (spend.monthSpent + s.amount > mandate.monthlyCap) return (false, MonthlyCapExceeded.selector);

        uint256 recipientCap = _recipientCap[s.mandateId][s.recipient];
        if (recipientCap != 0 && _recipientSpent[s.companyId][s.recipient] + s.amount > recipientCap) {
            return (false, RecipientCapExceeded.selector);
        }

        uint256 categoryCap = _categoryCap[s.mandateId][s.category];
        uint256 categorySpent = _categoryMonth[s.companyId][s.category] == TimeLib.monthIndex(s.timestamp)
            ? _categorySpent[s.companyId][s.category]
            : 0;
        if (categoryCap != 0 && categorySpent + s.amount > categoryCap) {
            return (false, CategoryCapExceeded.selector);
        }

        uint256 assetCap = _assetCap[s.companyId][s.asset];
        if (assetCap != 0 && _assetSpent[s.companyId][s.asset] + s.amount > assetCap) {
            return (false, AssetCapExceeded.selector);
        }

        return (true, bytes4(0));
    }

    /// @dev Split out of `consume` to keep its frame within stack limits. Reads the window totals
    ///      back from state rather than carrying them across the call boundary.
    function _emitConsumed(Spend calldata s, AuthorityClass authorityClass_) private {
        WindowSpend memory spend = _spend[s.companyId][s.asset];
        emit SpendConsumed(
            s.companyId, s.asset, s.amount, s.recipient, s.category, authorityClass_, spend.daySpent, spend.monthSpent
        );
    }

    // --------------------------------------------------------------------- views

    /// @notice What class a payment of `amount` falls into for this mandate, right now.
    /// @dev Reverts like `consume` for an unknown, revoked, suspended, expired or not-yet-valid
    ///      mandate, so a caller gets one reason rather than a surprising class.
    function authorityClass(uint256 mandateId, uint256 amount, uint256 timestamp)
        external
        view
        returns (AuthorityClass)
    {
        Mandate storage mandate = _require(mandateId);
        if (mandate.status == Status.Revoked) revert MandateRevoked(mandateId);
        if (mandate.status == Status.Suspended) revert MandateSuspended(mandateId);
        if (mandate.status != Status.Active) revert MandateNotActive(mandateId);
        if (timestamp < mandate.validFrom) revert MandateNotYetValid(mandateId);
        if (timestamp > mandate.validUntil) revert MandateExpired(mandateId);
        return _classOf(mandate, amount);
    }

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

    function assetCapOf(uint256 companyId, address asset) external view returns (uint256) {
        return _assetCap[companyId][asset];
    }

    function assetSpentOf(uint256 companyId, address asset) external view returns (uint256) {
        return _assetSpent[companyId][asset];
    }

    function recipientCapOf(uint256 mandateId, address recipient) external view returns (uint256) {
        return _recipientCap[mandateId][recipient];
    }

    function categoryCapOf(uint256 mandateId, bytes32 category) external view returns (uint256) {
        return _categoryCap[mandateId][category];
    }

    function recipientSpentOf(uint256 companyId, address recipient) external view returns (uint256) {
        return _recipientSpent[companyId][recipient];
    }

    /// @notice Spend in `category` for the current UTC month.
    function categorySpentOf(uint256 companyId, bytes32 category) external view returns (uint256) {
        if (_categoryMonth[companyId][category] != TimeLib.monthIndex(block.timestamp)) return 0;
        return _categorySpent[companyId][category];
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

    function _revise(
        uint256 companyId,
        address asset,
        uint256 perTxCap,
        uint256 dailyCap,
        uint256 monthlyCap,
        uint256 autonomousLimit,
        uint256 conditionalLimit,
        uint64 validFrom,
        uint64 validUntil
    ) private returns (uint256 newMandateId) {
        if (_halted[companyId]) revert CompanyHalted(companyId);
        uint256 oldId = _currentMandate[companyId];
        if (oldId == 0) revert UnknownMandate(oldId);

        uint256 version = _mandates[oldId].version + 1;
        _mandates[oldId].status = Status.Superseded;

        uint256 controlVersion;
        (newMandateId, controlVersion) = _createMandate(
            companyId, asset, perTxCap, dailyCap, monthlyCap, autonomousLimit, conditionalLimit, validFrom, validUntil, version
        );

        emit MandateRevised(newMandateId, companyId, version, oldId, controlVersion);
    }

    function _createMandate(
        uint256 companyId,
        address asset,
        uint256 perTxCap,
        uint256 dailyCap,
        uint256 monthlyCap,
        uint256 autonomousLimit,
        uint256 conditionalLimit,
        uint64 validFrom,
        uint64 validUntil,
        uint256 version
    ) private returns (uint256 mandateId, uint256 controlVersion) {
        if (asset == address(0)) revert ZeroAsset();
        if (validUntil <= validFrom || validUntil <= block.timestamp) revert InvalidWindow();
        // The bands must nest inside the per-tx cap. Without this a payment could be autonomous by
        // one threshold and refused outright by another, which is a confusing way to lose a payment.
        if (autonomousLimit > conditionalLimit || conditionalLimit > perTxCap) {
            revert InvalidAuthorityBands(autonomousLimit, conditionalLimit, perTxCap);
        }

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
            autonomousLimit: autonomousLimit,
            conditionalLimit: conditionalLimit,
            validFrom: validFrom,
            validUntil: validUntil,
            status: Status.Active,
            issuedAtControlVersion: controlVersion,
            createdAt: uint64(block.timestamp)
        });
        _currentMandate[companyId] = mandateId;
        _revisionHistory[companyId].push(mandateId);

        // A company moves Created -> Active when its first mandate exists (SPEC 5.1), and every
        // appointment records the mandate now in force (SPEC 4.7).
        registry.markActive(companyId);
        if (address(appointments) != address(0)) {
            appointments.setMandateForCompany(companyId, mandateId, version);
        }

        emit MandateIssued(
            mandateId,
            companyId,
            version,
            asset,
            perTxCap,
            dailyCap,
            monthlyCap,
            autonomousLimit,
            conditionalLimit,
            validFrom,
            validUntil,
            controlVersion
        );
    }

    /// @dev Kept out of `consume` so its frame stays within stack limits.
    function _chargeAssetCap(uint256 companyId, address asset, uint256 amount) private {
        uint256 projected = _assetSpent[companyId][asset] + amount;
        uint256 cap = _assetCap[companyId][asset];
        if (cap != 0 && projected > cap) revert AssetCapExceeded(asset, projected, cap);
        _assetSpent[companyId][asset] = projected;
    }

    function _classOf(Mandate storage mandate, uint256 amount) private view returns (AuthorityClass) {
        // A zero autonomous band means "no autonomous spending", the v1 behaviour. A zero amount is
        // not a payment, so it never earns the autonomous class by that rule alone.
        if (amount != 0 && amount <= mandate.autonomousLimit) return AuthorityClass.Autonomous;
        if (amount <= mandate.conditionalLimit) return AuthorityClass.Conditional;
        return AuthorityClass.Human;
    }

    function _rollWindows(WindowSpend storage spend, uint256 timestamp) private {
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
    }

    function _require(uint256 mandateId) private view returns (Mandate storage mandate) {
        mandate = _mandates[mandateId];
        if (mandate.mandateId == 0) revert UnknownMandate(mandateId);
    }

    function _requireCurrent(uint256 companyId) private view returns (uint256 id) {
        id = _currentMandate[companyId];
        if (id == 0) revert UnknownMandate(id);
    }
}
