// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {CompanyRegistry} from "./CompanyRegistry.sol";
import {AppointmentRegistry} from "./AppointmentRegistry.sol";

/// @title ObligationManager
/// @notice A payment obligation owed by a company to a beneficiary, and its settlement lifecycle.
/// @dev State machine (SPEC 5.6): Proposed -> Approved -> Funded -> Settled, with Cancelled reachable
///      from any non-terminal state. Settlement is terminal and one-shot: `markSettled` is callable
///      only by the company's ExecutionModule and only from Approved or Funded, so a second
///      settlement attempt on the same obligation — or on the same requestId — always reverts.
///
///      `Funded` is an attestation, not a gate. `markFunded` requires that the treasury actually holds
///      the total at that moment, so the state records that someone verified solvency rather than
///      asserting it. Settlement accepts Approved as well as Funded, because requiring the
///      attestation first would break the autonomous class: the agent would have to wait for a human
///      to press a button before a payment it is already permitted to make alone.
///
///      Field names follow SPEC 4.9 — `beneficiary`, `totalAmount` — because the clause is the
///      vocabulary, and `settledAmount` is carried at zero until settlement so partial settlement can
///      arrive later without a schema change.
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

    enum Status {
        None,
        Proposed,
        Approved,
        Funded,
        Settled,
        Cancelled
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
            createdBy: msg.sender,
            dueDate: dueDate,
            status: Status.Proposed,
            createdAt: uint64(block.timestamp),
            settledAt: 0
        });
        _obligationOfRequest[companyId][requestId] = obligationId;

        emit ObligationProposed(obligationId, companyId, beneficiary, asset, totalAmount, requestId);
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
    ///      still drain the treasury, which `TrearyUnderfunded` would then catch at the transfer.
    function markFunded(uint256 obligationId) external {
        Obligation storage obligation = _require(obligationId);
        if (msg.sender != registry.controllerOf(obligation.companyId)) revert NotController(obligation.companyId);
        if (obligation.status != Status.Approved) revert InvalidStatus(obligationId, obligation.status);

        uint256 available = IERC20(obligation.asset).balanceOf(registry.treasuryOf(obligation.companyId));
        if (available < obligation.totalAmount) revert TreasuryUnderfunded(obligation.totalAmount, available);

        obligation.status = Status.Funded;
        emit ObligationFunded(obligationId, obligation.companyId, available);
    }

    /// @notice Mark an obligation settled. ExecutionModule only, and only once.
    function markSettled(uint256 obligationId) external {
        Obligation storage obligation = _require(obligationId);
        uint256 companyId = obligation.companyId;
        if (msg.sender != registry.executionModuleOf(companyId)) revert NotExecutionModule(companyId);
        if (obligation.status != Status.Approved && obligation.status != Status.Funded) {
            revert InvalidStatus(obligationId, obligation.status);
        }
        obligation.status = Status.Settled;
        obligation.settledAmount = obligation.totalAmount;
        obligation.settledAt = uint64(block.timestamp);
        emit ObligationSettled(
            obligationId,
            companyId,
            obligation.requestId,
            obligation.beneficiary,
            obligation.asset,
            obligation.totalAmount,
            obligation.settledAmount
        );
    }

    /// @notice Cancel a proposed, approved or funded obligation. Controller only, never after settlement.
    function cancel(uint256 obligationId) external {
        Obligation storage obligation = _require(obligationId);
        if (msg.sender != registry.controllerOf(obligation.companyId)) revert NotController(obligation.companyId);
        Status current = obligation.status;
        if (current != Status.Proposed && current != Status.Approved && current != Status.Funded) {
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

    /// @notice Verify that `obligationId` is settleable and matches the given terms exactly.
    /// @dev Read-only; the ExecutionModule calls this before moving any funds.
    function requireSettleable(
        uint256 obligationId,
        uint256 companyId,
        bytes32 requestId,
        address beneficiary,
        address asset,
        uint256 totalAmount
    ) external view {
        Obligation storage obligation = _require(obligationId);
        if (obligation.companyId != companyId) revert CompanyMismatch(obligationId);
        if (obligation.status != Status.Approved && obligation.status != Status.Funded) {
            revert InvalidStatus(obligationId, obligation.status);
        }
        if (obligation.requestId != requestId) revert RequestIdMismatch();
        if (obligation.beneficiary != beneficiary || obligation.asset != asset || obligation.totalAmount != totalAmount) {
            revert SettlementTermMismatch();
        }
    }

    // --------------------------------------------------------------------- internal

    function _require(uint256 obligationId) private view returns (Obligation storage obligation) {
        obligation = _obligations[obligationId];
        if (obligation.obligationId == 0) revert UnknownObligation(obligationId);
    }
}
