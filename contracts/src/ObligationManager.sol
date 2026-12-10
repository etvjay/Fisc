// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {CompanyRegistry} from "./CompanyRegistry.sol";
import {AppointmentRegistry} from "./AppointmentRegistry.sol";

/// @title ObligationManager
/// @notice A payment obligation owed by a company to a beneficiary, and its settlement lifecycle.
/// @dev State machine (SPEC 5.6): Proposed -> Approved -> Funded -> (PartiallySettled*) -> Settled,
///      with Cancelled reachable from any state that is not fully settled. Settlement is callable
///      only by the company's ExecutionModule.
///
///      Partial settlement is explicit. Each `markSettled(id, amount)` adds to `settledAmount` and
///      moves the obligation to `PartiallySettled` while a remainder is outstanding; only the call
///      that brings `settledAmount` to `totalAmount` reaches terminal `Settled`. `PartiallySettled`
///      is its own status rather than an inference from `settledAmount` for two reasons: a reader of
///      `obligationOf` learns the truth without arithmetic, and `requireSettleable` then has one
///      status list to check instead of a status plus a range. It was appended at the END of the
///      enum so every pre-existing ordinal (`Settled == 4`, `Cancelled == 5`) still decodes the same
///      way in the indexer and the runtime.
///
///      `Funded` is an attestation, not a gate. `markFunded` requires that the treasury actually holds
///      the total at that moment, so the state records that someone verified solvency rather than
///      asserting it. Settlement accepts Approved as well as Funded, because requiring the
///      attestation first would break the autonomous class: the agent would have to wait for a human
///      to press a button before a payment it is already permitted to make alone.
///
///      Field names follow SPEC 4.9 — `beneficiary`, `totalAmount` — because the clause is the
///      vocabulary.
contract ObligationManager {
    error UnknownCompany(uint256 companyId);
    error NotController(uint256 companyId);
    error NotAgent(uint256 companyId);
    error UnknownObligation(uint256 obligationId);
    error CompanyMismatch(uint256 obligationId);
    error InvalidStatus(uint256 obligationId, Status status);
    error ZeroBeneficiary();
    error ZeroAmount();
    error RequestIdTaken(bytes32 requestId);
    error RequestIdMismatch();
    error SettlementTermMismatch();
    error CategoryMismatch(bytes32 expected, bytes32 actual);
    error NotExecutionModule(uint256 companyId);
    error TreasuryUnderfunded(uint256 required, uint256 available);
    error ZeroSettlementAmount();
    /// @notice A settlement larger than what is still owed. This is the over-settlement guard.
    error SettlementExceedsRemainder(uint256 amount, uint256 remaining);

    enum Status {
        None,
        Proposed,
        Approved,
        Funded,
        Settled,
        Cancelled,
        PartiallySettled
    }

    struct Obligation {
        uint256 obligationId;
        uint256 companyId;
        address beneficiary;
        address asset;
        uint256 totalAmount;
        uint256 settledAmount;
        bytes32 requestId;
        bytes32 category;
        bytes32 termsHash;
        address createdBy;
        uint64 dueDate;
        Status status;
        uint64 createdAt;
        uint64 settledAt;
    }

    CompanyRegistry public immutable registry;
    AppointmentRegistry public immutable appointments;

    uint256 public obligationCount;
    mapping(uint256 obligationId => Obligation) private _obligations;
    mapping(uint256 companyId => mapping(bytes32 requestId => uint256 obligationId)) private _obligationOfRequest;

    event ObligationProposed(
        uint256 indexed obligationId,
        uint256 indexed companyId,
        address indexed beneficiary,
        address asset,
        uint256 totalAmount,
        bytes32 requestId
    );
    event ObligationApproved(uint256 indexed obligationId, uint256 indexed companyId);
    event ObligationFunded(uint256 indexed obligationId, uint256 indexed companyId, uint256 available);
    /// @dev Emitted for every settlement, partial or final. `settledAmount` is the CUMULATIVE figure
    ///      after this settlement; `totalAmount` is unchanged, so `settledAmount == totalAmount` is
    ///      the "this one finished it" test. The shape is unchanged from v3 on purpose: a partial
    ///      settlement is a smaller cumulative number in the same event, not a new event.
    event ObligationSettled(
        uint256 indexed obligationId,
        uint256 indexed companyId,
        bytes32 indexed requestId,
        address beneficiary,
        address asset,
        uint256 totalAmount,
        uint256 settledAmount
    );
    event ObligationCancelled(uint256 indexed obligationId, uint256 indexed companyId);

    constructor(CompanyRegistry registry_, AppointmentRegistry appointments_) {
        registry = registry_;
        appointments = appointments_;
    }

    /// @notice Propose a bare obligation. Category, terms and due date default to zero.
    function propose(uint256 companyId, bytes32 requestId, address beneficiary, address asset, uint256 totalAmount)
        external
        returns (uint256 obligationId)
    {
        return propose(companyId, requestId, beneficiary, asset, totalAmount, bytes32(0), bytes32(0), 0);
    }

    /// @notice Propose an obligation in a budget category. Terms and due date default to zero.
    function propose(
        uint256 companyId,
        bytes32 requestId,
        address beneficiary,
        address asset,
        uint256 totalAmount,
        bytes32 category
    ) external returns (uint256 obligationId) {
        return propose(companyId, requestId, beneficiary, asset, totalAmount, category, bytes32(0), 0);
    }

    /// @notice Propose a full obligation per SPEC 4.9. Callable by the controller or an appointed agent.
    function propose(
        uint256 companyId,
        bytes32 requestId,
        address beneficiary,
        address asset,
        uint256 totalAmount,
        bytes32 category,
        bytes32 termsHash,
        uint64 dueDate
    ) public returns (uint256 obligationId) {
        if (beneficiary == address(0)) revert ZeroBeneficiary();
        if (totalAmount == 0) revert ZeroAmount();
        if (msg.sender != registry.controllerOf(companyId) && appointments.agentOfKey(companyId, msg.sender) == 0) {
            revert NotAgent(companyId);
        }

        obligationId = _writeObligation(
            companyId, requestId, beneficiary, asset, totalAmount, category, termsHash, dueDate, msg.sender, Status.Proposed
        );
    }

    /// @notice Approve a proposed obligation. Controller only.
    function approve(uint256 obligationId) external {
        Obligation storage obligation = _require(obligationId);
        if (msg.sender != registry.controllerOf(obligation.companyId)) revert NotController(obligation.companyId);
        if (obligation.status != Status.Proposed) revert InvalidStatus(obligationId, obligation.status);
        obligation.status = Status.Approved;
        emit ObligationApproved(obligationId, obligation.companyId);
    }

    /// @notice Attest that the treasury holds this obligation's total. Controller only.
    /// @dev Checks the balance at this moment and records it, so the state is evidence rather than a
    ///      label. It does not reserve funds and it does not gate settlement — a later payment can
    ///      still drain the treasury, which `TreasuryUnderfunded` would then catch at the transfer.
    function markFunded(uint256 obligationId) external {
        Obligation storage obligation = _require(obligationId);
        if (msg.sender != registry.controllerOf(obligation.companyId)) revert NotController(obligation.companyId);
        if (obligation.status != Status.Approved) revert InvalidStatus(obligationId, obligation.status);

        uint256 available = IERC20(obligation.asset).balanceOf(registry.treasuryOf(obligation.companyId));
        if (available < obligation.totalAmount) revert TreasuryUnderfunded(obligation.totalAmount, available);

        obligation.status = Status.Funded;
        emit ObligationFunded(obligationId, obligation.companyId, available);
    }

    /// @notice Record a settlement of `amount` against an obligation. ExecutionModule only.
    /// @dev `amount` is the size of THIS payment, not the obligation total. It accumulates into
    ///      `settledAmount`; the status becomes `Settled` only when nothing remains, and
    ///      `PartiallySettled` while a remainder does. A settlement of zero, or more than the
    ///      remainder, reverts — so the sum of settlements can never exceed `totalAmount`.
    function markSettled(uint256 obligationId, uint256 amount) external {
        Obligation storage obligation = _require(obligationId);
        uint256 companyId = obligation.companyId;
        if (msg.sender != registry.executionModuleOf(companyId)) revert NotExecutionModule(companyId);

        Status current = obligation.status;
        if (current != Status.Approved && current != Status.Funded && current != Status.PartiallySettled) {
            revert InvalidStatus(obligationId, current);
        }

        uint256 remaining = obligation.totalAmount - obligation.settledAmount;
        if (amount == 0) revert ZeroSettlementAmount();
        if (amount > remaining) revert SettlementExceedsRemainder(amount, remaining);

        uint256 settled = obligation.settledAmount + amount;
        obligation.settledAmount = settled;
        // The most recent settlement. It is the completion time once the status reaches `Settled`.
        obligation.settledAt = uint64(block.timestamp);
        obligation.status = settled == obligation.totalAmount ? Status.Settled : Status.PartiallySettled;

        emit ObligationSettled(
            obligationId, companyId, obligation.requestId, obligation.beneficiary, obligation.asset, obligation.totalAmount, settled
        );
    }

    /// @notice Cancel an obligation that still has something owed. Controller only.
    /// @dev Reachable from Proposed, Approved, Funded and PartiallySettled. Cancelling a partially
    ///      settled obligation abandons the remainder; the settlements already made are untouched,
    ///      because they are money that has already moved.
    function cancel(uint256 obligationId) external {
        Obligation storage obligation = _require(obligationId);
        if (msg.sender != registry.controllerOf(obligation.companyId)) revert NotController(obligation.companyId);
        Status current = obligation.status;
        if (
            current != Status.Proposed && current != Status.Approved && current != Status.Funded
                && current != Status.PartiallySettled
        ) {
            revert InvalidStatus(obligationId, current);
        }
        obligation.status = Status.Cancelled;
        emit ObligationCancelled(obligationId, obligation.companyId);
    }

    // --------------------------------------------------------------------- views

    function obligationOf(uint256 obligationId) external view returns (Obligation memory) {
        return _require(obligationId);
    }

    function obligationIdOfRequest(uint256 companyId, bytes32 requestId) external view returns (uint256) {
        return _obligationOfRequest[companyId][requestId];
    }

    /// @notice Who proposed this obligation. The Human authority class compares it to the controller.
    function createdByOf(uint256 obligationId) external view returns (address) {
        return _require(obligationId).createdBy;
    }

    /// @notice The budget category this obligation draws on.
    function categoryOf(uint256 obligationId) external view returns (bytes32) {
        return _require(obligationId).category;
    }

    /// @notice What is still owed. Zero for a settled or cancelled obligation.
    function remainingOf(uint256 obligationId) external view returns (uint256) {
        Obligation storage obligation = _require(obligationId);
        if (obligation.status == Status.Settled || obligation.status == Status.Cancelled) return 0;
        return obligation.totalAmount - obligation.settledAmount;
    }

    /// @notice Verify that `obligationId` can take a settlement of `amount` and matches the terms.
    /// @dev Read-only; the ExecutionModule calls this before moving any funds. `amount` is the size
    ///      of the settlement being attempted, and the check is against the REMAINDER, not the
    ///      total, so a partially settled obligation is settleable up to what is still owned.
    function requireSettleable(
        uint256 obligationId,
        uint256 companyId,
        bytes32 requestId,
        address beneficiary,
        address asset,
        uint256 amount
    ) external view {
        Obligation storage obligation = _require(obligationId);
        if (obligation.companyId != companyId) revert CompanyMismatch(obligationId);
        Status current = obligation.status;
        if (current != Status.Approved && current != Status.Funded && current != Status.PartiallySettled) {
            revert InvalidStatus(obligationId, current);
        }
        if (obligation.requestId != requestId) revert RequestIdMismatch();
        if (obligation.beneficiary != beneficiary || obligation.asset != asset) revert SettlementTermMismatch();

        uint256 remaining = obligation.totalAmount - obligation.settledAmount;
        if (amount == 0) revert ZeroSettlementAmount();
        if (amount > remaining) revert SettlementExceedsRemainder(amount, remaining);
    }

    // --------------------------------------------------------------------- internal

    /// @dev The one place an obligation is written, so `propose` and the schedule runner cannot drift
    ///      apart in what they record.
    function _writeObligation(
        uint256 companyId,
        bytes32 requestId,
        address beneficiary,
        address asset,
        uint256 totalAmount,
        bytes32 category,
        bytes32 termsHash,
        uint64 dueDate,
        address createdBy,
        Status status
    ) private returns (uint256 obligationId) {
        if (_obligationOfRequest[companyId][requestId] != 0) revert RequestIdTaken(requestId);

        obligationId = ++obligationCount;
        _obligations[obligationId] = Obligation({
            obligationId: obligationId,
            companyId: companyId,
            beneficiary: beneficiary,
            asset: asset,
            totalAmount: totalAmount,
            settledAmount: 0,
            requestId: requestId,
            category: category,
            termsHash: termsHash,
            createdBy: createdBy,
            dueDate: dueDate,
            status: status,
            createdAt: uint64(block.timestamp),
            settledAt: 0
        });
        _obligationOfRequest[companyId][requestId] = obligationId;

        emit ObligationProposed(obligationId, companyId, beneficiary, asset, totalAmount, requestId);
    }

    function _require(uint256 obligationId) private view returns (Obligation storage obligation) {
        obligation = _obligations[obligationId];
        if (obligation.obligationId == 0) revert UnknownObligation(obligationId);
    }
}
