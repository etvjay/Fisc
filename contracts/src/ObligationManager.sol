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
///
///      Schedules. A `Schedule` is a standing instruction: amount, asset, beneficiary, category,
///      interval, first run, last run and a cap on the number of runs. Each run MATERIALISES an
///      ordinary obligation and stops there — it moves no money and consults no cap. Payment is
///      still `ExecutionModule.executePayment`, so a recurring payment passes exactly the gates a
///      one-off does: the mandate's per-tx/daily/monthly/recipient/category caps, the authority class
///      of that amount, the signature, the epoch and the nonce. There is no second payment path to
///      keep in sync, because there is no second payment path.
///      A run is written with `createdBy` = the schedule's creator and arrives already `Approved`:
///      the controller authorised the series when it created the schedule, and keeping the origin
///      on the schedule is what lets a Human-class sum still prove it was controller-originated
///      even though a keeper, not the controller, triggered the run.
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
    error UnknownSchedule(uint256 scheduleId);
    error ScheduleNotActive(uint256 scheduleId, ScheduleStatus status);
    error ScheduleNotStarted(uint256 scheduleId, uint64 start);
    error ScheduleEnded(uint256 scheduleId, uint64 end);
    error RunCapReached(uint256 scheduleId, uint32 maxRuns);
    error ScheduleIntervalNotElapsed(uint256 scheduleId, uint64 nextRunAt);
    error InvalidScheduleWindow(uint64 start, uint64 end);
    error InvalidScheduleInterval();
    error ZeroRunCap();
    /// @notice The request id a run derives is already taken. Only the company's own controller or
    ///         agent can occupy it, and the controller clears it by cancelling the schedule.
    error ScheduleRunBlocked(uint256 scheduleId, bytes32 requestId);

    enum Status {
        None,
        Proposed,
        Approved,
        Funded,
        Settled,
        Cancelled,
        PartiallySettled
    }

    enum ScheduleStatus {
        None,
        Active,
        Cancelled,
        Completed
    }

    /// @notice A standing instruction to create one obligation per interval, up to `maxRuns`.
    /// @dev `runsDone` counts materialised obligations, whether or not they were ever paid. A run
    ///      that the mandate then refuses has still happened; the obligation it created can be paid
    ///      later, when the window or the budget allows.
    struct Schedule {
        uint256 scheduleId;
        uint256 companyId;
        address beneficiary;
        address asset;
        uint256 amount;
        bytes32 category;
        uint64 interval;
        uint64 start;
        uint64 end;
        uint32 maxRuns;
        uint32 runsDone;
        uint64 lastRunAt;
        address createdBy;
        ScheduleStatus status;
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

    uint256 public scheduleCount;
    mapping(uint256 scheduleId => Schedule) private _schedules;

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
    event ScheduleCreated(
        uint256 indexed scheduleId,
        uint256 indexed companyId,
        address indexed beneficiary,
        address asset,
        uint256 amount,
        bytes32 category,
        uint64 interval,
        uint64 start,
        uint64 end,
        uint32 maxRuns
    );
    /// @dev One per materialised run. `obligationId` is the ordinary obligation the run created; the
    ///      payment itself is a separate `PaymentSettled` event from the ExecutionModule.
    event ScheduleRan(
        uint256 indexed scheduleId, uint256 indexed companyId, uint256 indexed obligationId, uint32 runIndex
    );
    event ScheduleCancelled(uint256 indexed scheduleId, uint256 indexed companyId, uint32 runsDone);
    event ScheduleCompleted(uint256 indexed scheduleId, uint256 indexed companyId, uint32 runsDone);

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

    // ----------------------------------------------------------------- schedules

    /// @notice Create a standing payment instruction. Controller only.
    /// @dev The controller is authorising a series, so the series carries the controller's identity:
    ///      every run records `createdBy = msg.sender` and arrives `Approved`. A schedule in a
    ///      category draws on that category's cap at payment time, exactly like a one-off obligation,
    ///      because a run IS a one-off obligation by the time anything is paid.
    /// @param start First moment a run may be materialised. Use `block.timestamp` for "now".
    /// @param end Last moment a run may be materialised. No run exists after it.
    /// @param maxRuns Hard cap on materialised runs, independent of the window.
    function createSchedule(
        uint256 companyId,
        address beneficiary,
        address asset,
        uint256 amount,
        bytes32 category,
        uint64 interval,
        uint64 start,
        uint64 end,
        uint32 maxRuns
    ) external returns (uint256 scheduleId) {
        if (msg.sender != registry.controllerOf(companyId)) revert NotController(companyId);
        if (beneficiary == address(0)) revert ZeroBeneficiary();
        if (amount == 0) revert ZeroAmount();
        if (interval == 0) revert InvalidScheduleInterval();
        if (maxRuns == 0) revert ZeroRunCap();
        if (end <= start || end < block.timestamp) revert InvalidScheduleWindow(start, end);

        scheduleId = ++scheduleCount;
        _schedules[scheduleId] = Schedule({
            scheduleId: scheduleId,
            companyId: companyId,
            beneficiary: beneficiary,
            asset: asset,
            amount: amount,
            category: category,
            interval: interval,
            start: start,
            end: end,
            maxRuns: maxRuns,
            runsDone: 0,
            lastRunAt: 0,
            createdBy: msg.sender,
            status: ScheduleStatus.Active
        });

        emit ScheduleCreated(scheduleId, companyId, beneficiary, asset, amount, category, interval, start, end, maxRuns);
    }

    /// @notice Materialise the next run of a schedule as an ordinary, approved obligation.
    /// @dev Permissionless: a keeper, the agent, or the controller may trigger a run. Nothing
    ///      valuable happens here — no funds move and no cap is charged — so the caller is not a
    ///      trust boundary. The gate that matters is `executePayment`, which the obligation must
    ///      then pass like any other.
    function runSchedule(uint256 scheduleId) external returns (uint256 obligationId) {
        Schedule storage schedule = _requireSchedule(scheduleId);
        if (schedule.status != ScheduleStatus.Active) revert ScheduleNotActive(scheduleId, schedule.status);
        if (block.timestamp < schedule.start) revert ScheduleNotStarted(scheduleId, schedule.start);
        if (block.timestamp > schedule.end) revert ScheduleEnded(scheduleId, schedule.end);
        if (schedule.runsDone >= schedule.maxRuns) revert RunCapReached(scheduleId, schedule.maxRuns);

        uint64 earliest = schedule.lastRunAt == 0 ? schedule.start : schedule.lastRunAt + schedule.interval;
        if (block.timestamp < earliest) revert ScheduleIntervalNotElapsed(scheduleId, earliest);

        uint32 runIndex = schedule.runsDone + 1;
        bytes32 runRequestId = _runRequestId(scheduleId, runIndex);
        if (_obligationOfRequest[schedule.companyId][runRequestId] != 0) {
            revert ScheduleRunBlocked(scheduleId, runRequestId);
        }

        schedule.runsDone = runIndex;
        schedule.lastRunAt = uint64(block.timestamp);

        obligationId = _writeObligation(
            schedule.companyId,
            runRequestId,
            schedule.beneficiary,
            schedule.asset,
            schedule.amount,
            schedule.category,
            bytes32(0),
            0,
            schedule.createdBy,
            Status.Proposed
        );
        _obligations[obligationId].status = Status.Approved;

        emit ObligationApproved(obligationId, schedule.companyId);
        emit ScheduleRan(scheduleId, schedule.companyId, obligationId, runIndex);

        if (schedule.runsDone == schedule.maxRuns) {
            schedule.status = ScheduleStatus.Completed;
            emit ScheduleCompleted(scheduleId, schedule.companyId, schedule.runsDone);
        }
    }

    /// @notice Stop a schedule. Controller only. Obligations it already created are untouched.
    function cancelSchedule(uint256 scheduleId) external {
        Schedule storage schedule = _requireSchedule(scheduleId);
        if (msg.sender != registry.controllerOf(schedule.companyId)) revert NotController(schedule.companyId);
        if (schedule.status != ScheduleStatus.Active) revert ScheduleNotActive(scheduleId, schedule.status);
        schedule.status = ScheduleStatus.Cancelled;
        emit ScheduleCancelled(scheduleId, schedule.companyId, schedule.runsDone);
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

    function scheduleOf(uint256 scheduleId) external view returns (Schedule memory) {
        return _requireSchedule(scheduleId);
    }

    /// @notice Runs still available to a schedule: the smaller of what the cap leaves and what the
    ///         window leaves. Zero means the schedule can never run again.
    /// @dev Counts slots, not elapsed time: a run is possible at `nextSlot + k * interval` for every
    ///      k with that instant at or before `end`, inclusive of `end` itself.
    function runsRemaining(uint256 scheduleId) external view returns (uint32) {
        Schedule storage schedule = _requireSchedule(scheduleId);
        if (schedule.status != ScheduleStatus.Active) return 0;
        uint32 byCap = schedule.maxRuns - schedule.runsDone;
        uint64 nextSlot = schedule.lastRunAt == 0 ? schedule.start : schedule.lastRunAt + schedule.interval;
        if (nextSlot > schedule.end) return 0;
        uint64 byWindow = (schedule.end - nextSlot) / schedule.interval + 1;
        return byWindow < byCap ? uint32(byWindow) : byCap;
    }

    /// @notice The earliest timestamp the next run may be materialised, or 0 if none can be.
    function nextRunAt(uint256 scheduleId) external view returns (uint64) {
        Schedule storage schedule = _requireSchedule(scheduleId);
        if (schedule.status != ScheduleStatus.Active) return 0;
        if (schedule.runsDone >= schedule.maxRuns) return 0;
        uint64 at = schedule.lastRunAt == 0 ? schedule.start : schedule.lastRunAt + schedule.interval;
        return at > schedule.end ? 0 : at;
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

    /// @dev Namespaced so a schedule run's request id cannot collide with a hand-chosen one except
    ///      deliberately; a deliberate collision is caught and refused in `runSchedule`.
    function _runRequestId(uint256 scheduleId, uint32 runIndex) private pure returns (bytes32) {
        return keccak256(abi.encodePacked("fisc.schedule.run", scheduleId, runIndex));
    }

    function _requireSchedule(uint256 scheduleId) private view returns (Schedule storage schedule) {
        schedule = _schedules[scheduleId];
        if (schedule.scheduleId == 0) revert UnknownSchedule(scheduleId);
    }

    function _require(uint256 obligationId) private view returns (Obligation storage obligation) {
        obligation = _obligations[obligationId];
        if (obligation.obligationId == 0) revert UnknownObligation(obligationId);
    }
}
