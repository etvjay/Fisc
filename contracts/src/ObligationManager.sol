// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CompanyRegistry} from "./CompanyRegistry.sol";
import {AppointmentRegistry} from "./AppointmentRegistry.sol";

/// @title ObligationManager
/// @notice A payment obligation owed by a company to a recipient, and its settlement lifecycle.
/// @dev State machine: Proposed -> Approved -> Settled, with Cancelled reachable from either
///      non-terminal state. Settlement is terminal and one-shot: `markSettled` is callable only by
///      the company's ExecutionModule and only from Approved, so a second settlement attempt on the
///      same obligation — or on the same requestId — always reverts.
///
///      v2 records two things v1 did not (SPEC 4.9, 4.10): `createdBy`, the address that proposed
///      the obligation, and `category`, the budget bucket it draws on. The Human authority class
///      compares `createdBy` to the controller, so an agent cannot originate an exceptional payment
///      even if it later obtains a controller signature for one.
contract ObligationManager {
    error UnknownCompany(uint256 companyId);
    error NotController(uint256 companyId);
    error NotAgent(uint256 companyId);
    error UnknownObligation(uint256 obligationId);
    error CompanyMismatch(uint256 obligationId);
    error InvalidStatus(uint256 obligationId, Status status);
    error ZeroRecipient();
    error ZeroAmount();
    error RequestIdTaken(bytes32 requestId);
    error RequestIdMismatch();
    error SettlementTermMismatch();
    error CategoryMismatch(bytes32 expected, bytes32 actual);
    error NotExecutionModule(uint256 companyId);

    enum Status {
        None,
        Proposed,
        Approved,
        Settled,
        Cancelled
    }

    struct Obligation {
        uint256 obligationId;
        uint256 companyId;
        address recipient;
        address asset;
        uint256 amount;
        bytes32 requestId;
        bytes32 category;
        address createdBy;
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
        address indexed recipient,
        address asset,
        uint256 amount,
        bytes32 requestId
    );
    event ObligationApproved(uint256 indexed obligationId, uint256 indexed companyId);
    event ObligationSettled(
        uint256 indexed obligationId,
        uint256 indexed companyId,
        bytes32 indexed requestId,
        address recipient,
        address asset,
        uint256 amount
    );
    event ObligationCancelled(uint256 indexed obligationId, uint256 indexed companyId);

    constructor(CompanyRegistry registry_, AppointmentRegistry appointments_) {
        registry = registry_;
        appointments = appointments_;
    }

    /// @notice Propose a new obligation in the default category. Callable by the controller or an
    ///         appointed agent.
    function propose(uint256 companyId, bytes32 requestId, address recipient, address asset, uint256 amount)
        external
        returns (uint256 obligationId)
    {
        return propose(companyId, requestId, recipient, asset, amount, bytes32(0));
    }

    /// @notice Propose a new obligation in `category`. Callable by the controller or an appointed agent.
    function propose(
        uint256 companyId,
        bytes32 requestId,
        address recipient,
        address asset,
        uint256 amount,
        bytes32 category
    ) public returns (uint256 obligationId) {
        if (recipient == address(0)) revert ZeroRecipient();
        if (amount == 0) revert ZeroAmount();
        if (msg.sender != registry.controllerOf(companyId) && appointments.agentOfKey(companyId, msg.sender) == 0) {
            revert NotAgent(companyId);
        }
        if (_obligationOfRequest[companyId][requestId] != 0) revert RequestIdTaken(requestId);

        obligationId = ++obligationCount;
        _obligations[obligationId] = Obligation({
            obligationId: obligationId,
            companyId: companyId,
            recipient: recipient,
            asset: asset,
            amount: amount,
            requestId: requestId,
            category: category,
            createdBy: msg.sender,
            status: Status.Proposed,
            createdAt: uint64(block.timestamp),
            settledAt: 0
        });
        _obligationOfRequest[companyId][requestId] = obligationId;

        emit ObligationProposed(obligationId, companyId, recipient, asset, amount, requestId);
    }

    /// @notice Approve a proposed obligation. Controller only.
    function approve(uint256 obligationId) external {
        Obligation storage obligation = _require(obligationId);
        if (msg.sender != registry.controllerOf(obligation.companyId)) revert NotController(obligation.companyId);
        if (obligation.status != Status.Proposed) revert InvalidStatus(obligationId, obligation.status);
        obligation.status = Status.Approved;
        emit ObligationApproved(obligationId, obligation.companyId);
    }

    /// @notice Mark an approved obligation settled. ExecutionModule only, and only once.
    function markSettled(uint256 obligationId) external {
        Obligation storage obligation = _require(obligationId);
        uint256 companyId = obligation.companyId;
        if (msg.sender != registry.executionModuleOf(companyId)) revert NotExecutionModule(companyId);
        if (obligation.status != Status.Approved) revert InvalidStatus(obligationId, obligation.status);
        obligation.status = Status.Settled;
        obligation.settledAt = uint64(block.timestamp);
        emit ObligationSettled(
            obligationId, companyId, obligation.requestId, obligation.recipient, obligation.asset, obligation.amount
        );
    }

    /// @notice Cancel a proposed or approved obligation. Controller only, never after settlement.
    function cancel(uint256 obligationId) external {
        Obligation storage obligation = _require(obligationId);
        if (msg.sender != registry.controllerOf(obligation.companyId)) revert NotController(obligation.companyId);
        if (obligation.status != Status.Proposed && obligation.status != Status.Approved) {
            revert InvalidStatus(obligationId, obligation.status);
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

    /// @notice Verify that `obligationId` is an approved obligation matching the given terms exactly.
    /// @dev Read-only; the ExecutionModule calls this before moving any funds.
    function requireSettleable(
        uint256 obligationId,
        uint256 companyId,
        bytes32 requestId,
        address recipient,
        address asset,
        uint256 amount
    ) external view {
        Obligation storage obligation = _require(obligationId);
        if (obligation.companyId != companyId) revert CompanyMismatch(obligationId);
        if (obligation.status != Status.Approved) revert InvalidStatus(obligationId, obligation.status);
        if (obligation.requestId != requestId) revert RequestIdMismatch();
        if (obligation.recipient != recipient || obligation.asset != asset || obligation.amount != amount) {
            revert SettlementTermMismatch();
        }
    }

    // --------------------------------------------------------------------- internal

    function _require(uint256 obligationId) private view returns (Obligation storage obligation) {
        obligation = _obligations[obligationId];
        if (obligation.obligationId == 0) revert UnknownObligation(obligationId);
    }
}
