// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseV2} from "./base/BaseV2.sol";
import {MandateRegistry} from "../src/MandateRegistry.sol";
import {ExecutionModule} from "../src/ExecutionModule.sol";
import {ObligationManager} from "../src/ObligationManager.sol";
import {PaymentApprovalLib} from "../src/libraries/PaymentApprovalLib.sol";

/// @notice Recurring obligations: a schedule materialises ordinary obligations, one per run.
/// @dev The point of this suite is that a run is NOT a payment. Every successful run here creates an
///      obligation that has moved no money and consumed no cap; the payment then goes through
///      `executePayment` and can be refused by the mandate like any other.
contract RecurringObligationsTest is BaseV2 {
    bytes32 internal constant CATEGORY_PAYROLL = keccak256("payroll");

    uint64 internal start;
    uint64 internal end;

    function setUp() public override {
        super.setUp();
        start = uint64(block.timestamp);
        end = uint64(block.timestamp + 30 days);

        // The mandate must outlive the schedule windows exercised here; one test rolls a month.
        vm.prank(controllerA);
        mandateA = mandates.revise(
            companyA,
            address(usd),
            PER_TX_CAP,
            DAILY_CAP,
            MONTHLY_CAP,
            AUTONOMOUS_LIMIT,
            CONDITIONAL_LIMIT,
            uint64(block.timestamp),
            uint64(block.timestamp + 120 days)
        );
    }

    // ------------------------------------------------------------------ helpers

    function _schedule(uint256 amount, bytes32 category) internal returns (uint256 id) {
        vm.prank(controllerA);
        id = obligations.createSchedule(
            companyA, contractor, address(usd), amount, category, 7 days, start, end, 4
        );
    }

    function _payRun(uint256 obligationId, uint256 amount, bytes32 category) internal returns (bytes32 digest) {
        bytes32 requestId = obligations.obligationOf(obligationId).requestId;
        PaymentApprovalLib.PaymentApproval memory approval = _approval(obligationId, requestId, contractor, amount, category);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));
        nonceCursor++;
        vm.prank(execKey);
        digest = moduleA.executePayment(approval, sig);
    }

    // ------------------------------------------------------------ creation rules

    function test_only_the_controller_can_create_a_schedule() public {
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(ObligationManager.NotController.selector, companyA));
        obligations.createSchedule(companyA, contractor, address(usd), 5e6, CATEGORY_COMP, 7 days, start, end, 4);
    }

    function test_schedule_rejects_an_empty_window_and_a_missing_cap() public {
        vm.startPrank(controllerA);
        vm.expectRevert(abi.encodeWithSelector(ObligationManager.InvalidScheduleInterval.selector));
        obligations.createSchedule(companyA, contractor, address(usd), 5e6, CATEGORY_COMP, 0, start, end, 4);

        vm.expectRevert(abi.encodeWithSelector(ObligationManager.ZeroRunCap.selector));
        obligations.createSchedule(companyA, contractor, address(usd), 5e6, CATEGORY_COMP, 7 days, start, end, 0);

        vm.expectRevert(abi.encodeWithSelector(ObligationManager.InvalidScheduleWindow.selector, end, start));
        obligations.createSchedule(companyA, contractor, address(usd), 5e6, CATEGORY_COMP, 7 days, end, start, 4);

        vm.expectRevert(abi.encodeWithSelector(ObligationManager.ZeroBeneficiary.selector));
        obligations.createSchedule(companyA, address(0), address(usd), 5e6, CATEGORY_COMP, 7 days, start, end, 4);

        vm.expectRevert(abi.encodeWithSelector(ObligationManager.ZeroAmount.selector));
        obligations.createSchedule(companyA, contractor, address(usd), 0, CATEGORY_COMP, 7 days, start, end, 4);
        vm.stopPrank();
    }

    // --------------------------------------------------------------- a run is a record

    /// @notice A run creates an approved obligation with the schedule's terms and moves nothing.
    function test_run_materialises_an_approved_obligation_and_moves_no_money() public {
        uint256 scheduleId = _schedule(4e6, CATEGORY_PAYROLL);

        uint256 id = obligations.runSchedule(scheduleId);
        ObligationManager.Obligation memory o = obligations.obligationOf(id);

        assertEq(o.beneficiary, contractor);
        assertEq(o.asset, address(usd));
        assertEq(o.totalAmount, 4e6);
        assertEq(o.category, CATEGORY_PAYROLL, "the run draws on the schedule's category");
        assertEq(uint8(o.status), uint8(ObligationManager.Status.Approved), "arrives approved");
        assertEq(o.createdBy, controllerA, "the schedule carries the controller's identity");
        assertEq(o.settledAmount, 0);

        assertEq(usd.balanceOf(contractor), 0, "a run is not a payment");
        assertEq(mandates.spendOf(companyA, address(usd)).daySpent, 0, "a run consumes no cap");
        assertEq(obligations.scheduleOf(scheduleId).runsDone, 1);
    }

    /// @notice A run is payable through the same gate as any obligation, and the mandate sees it.
    function test_run_pays_through_the_execution_gate() public {
        uint256 scheduleId = _schedule(4e6, CATEGORY_PAYROLL);
        uint256 id = obligations.runSchedule(scheduleId);

        _payRun(id, 4e6, CATEGORY_PAYROLL);

        assertEq(usd.balanceOf(contractor), 4e6);
        assertEq(mandates.spendOf(companyA, address(usd)).daySpent, 4e6);
        assertEq(uint8(obligations.obligationOf(id).status), uint8(ObligationManager.Status.Settled));
    }

    /// @notice The run's category is enforced: paying it under a different category reverts at the
    ///         module before any money moves.
    function test_a_run_must_be_paid_in_its_own_category() public {
        uint256 scheduleId = _schedule(4e6, CATEGORY_PAYROLL);
        uint256 id = obligations.runSchedule(scheduleId);

        bytes32 requestId = obligations.obligationOf(id).requestId;
        PaymentApprovalLib.PaymentApproval memory approval = _approval(id, requestId, contractor, 4e6, CATEGORY_COMP);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(execKey);
        vm.expectRevert(abi.encodeWithSelector(ExecutionModule.CategoryMismatch.selector, CATEGORY_COMP, CATEGORY_PAYROLL));
        moduleA.executePayment(approval, sig);
    }

    // ------------------------------------------------------------------- cadence

    function test_a_run_before_start_is_refused() public {
        vm.prank(controllerA);
        uint256 id = obligations.createSchedule(
            companyA, contractor, address(usd), 4e6, CATEGORY_COMP, 7 days, start + 1 days, end, 4
        );
        vm.expectRevert(abi.encodeWithSelector(ObligationManager.ScheduleNotStarted.selector, id, start + 1 days));
        obligations.runSchedule(id);
    }

    /// @notice One run per interval, not a catch-up burst.
    function test_a_second_run_waits_for_the_interval() public {
        uint256 scheduleId = _schedule(4e6, CATEGORY_COMP);
        obligations.runSchedule(scheduleId);

        vm.expectRevert(
            abi.encodeWithSelector(ObligationManager.ScheduleIntervalNotElapsed.selector, scheduleId, start + 7 days)
        );
        obligations.runSchedule(scheduleId);

        vm.warp(start + 7 days);
        uint256 second = obligations.runSchedule(scheduleId);
        assertEq(obligations.scheduleOf(scheduleId).runsDone, 2);
        assertEq(obligations.obligationOf(second).requestId, keccak256(abi.encodePacked("fisc.schedule.run", scheduleId, uint32(2))));
    }

    /// @notice The run cap binds: four runs, then `Completed`, then nothing.
    function test_the_run_cap_binds_and_completes_the_schedule() public {
        uint256 scheduleId = _schedule(1e6, CATEGORY_COMP);

        for (uint256 i = 0; i < 4; i++) {
            obligations.runSchedule(scheduleId);
            vm.warp(block.timestamp + 7 days);
        }

        ObligationManager.Schedule memory s = obligations.scheduleOf(scheduleId);
        assertEq(s.runsDone, 4);
        assertEq(uint8(s.status), uint8(ObligationManager.ScheduleStatus.Completed));
        assertEq(obligations.runsRemaining(scheduleId), 0);

        vm.expectRevert(
            abi.encodeWithSelector(ObligationManager.ScheduleNotActive.selector, scheduleId, ObligationManager.ScheduleStatus.Completed)
        );
        obligations.runSchedule(scheduleId);

        assertEq(obligations.obligationCount(), 4, "exactly the capped number of obligations exists");
    }

    /// @notice The window binds even when the cap is not reached: no run after `end`.
    function test_no_run_after_the_end_of_the_window() public {
        vm.prank(controllerA);
        uint256 scheduleId = obligations.createSchedule(
            companyA, contractor, address(usd), 1e6, CATEGORY_COMP, 7 days, start, start + 10 days, 100
        );
        obligations.runSchedule(scheduleId);

        vm.warp(start + 11 days);
        vm.expectRevert(abi.encodeWithSelector(ObligationManager.ScheduleEnded.selector, scheduleId, start + 10 days));
        obligations.runSchedule(scheduleId);
        assertEq(obligations.scheduleOf(scheduleId).runsDone, 1, "the window stopped the schedule");
    }

    /// @notice `runsRemaining` and `nextRunAt` tell the truth about both bounds.
    function test_the_views_report_both_bounds() public {
        vm.prank(controllerA);
        uint256 bounded = obligations.createSchedule(
            companyA, contractor, address(usd), 1e6, CATEGORY_COMP, 7 days, start, start + 14 days, 100
        );
        // 14 days of window at a 7 day interval leaves slots at start, +7 and +14: three.
        assertEq(obligations.runsRemaining(bounded), 3);
        assertEq(obligations.nextRunAt(bounded), start);

        obligations.runSchedule(bounded);
        assertEq(obligations.runsRemaining(bounded), 2);
        assertEq(obligations.nextRunAt(bounded), start + 7 days);
    }

    // ------------------------------------------------------------------ budget

    /// @notice A run cannot exceed its category budget: the seed is over the cap and the payment is
    ///         refused at the same gate a one-off would be.
    function test_a_run_cannot_exceed_its_category_budget() public {
        vm.prank(controllerA);
        mandates.setCategoryCap(mandateA, CATEGORY_PAYROLL, 5e6);

        uint256 scheduleId = _schedule(3e6, CATEGORY_PAYROLL);
        uint256 first = obligations.runSchedule(scheduleId);
        _payRun(first, 3e6, CATEGORY_PAYROLL);

        vm.warp(block.timestamp + 7 days);
        uint256 second = obligations.runSchedule(scheduleId);
        bytes32 requestId = obligations.obligationOf(second).requestId;
        PaymentApprovalLib.PaymentApproval memory approval = _approval(second, requestId, contractor, 3e6, CATEGORY_PAYROLL);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(execKey);
        vm.expectRevert(
            abi.encodeWithSelector(MandateRegistry.CategoryCapExceeded.selector, CATEGORY_PAYROLL, 6e6, 5e6)
        );
        moduleA.executePayment(approval, sig);

        assertEq(usd.balanceOf(contractor), 3e6, "only the affordable run was paid");
        // The obligation still exists and can be paid once the month rolls.
        assertEq(uint8(obligations.obligationOf(second).status), uint8(ObligationManager.Status.Approved));

        vm.warp(block.timestamp + 31 days);
        _payRun(second, 3e6, CATEGORY_PAYROLL);
        assertEq(usd.balanceOf(contractor), 6e6, "carried into the next month's budget");
    }

    // ------------------------------------------------------------------ cancel

    /// @notice Cancelling stops future runs and leaves the ones already made payable.
    function test_cancel_stops_future_runs_and_keeps_past_ones() public {
        // Above the autonomous band, so the controller's own signature settles it.
        uint256 scheduleId = _schedule(3e6, CATEGORY_COMP);
        uint256 first = obligations.runSchedule(scheduleId);

        vm.prank(controllerA);
        obligations.cancelSchedule(scheduleId);

        uint256 fixedCount = obligations.obligationCount();
        vm.warp(block.timestamp + 7 days);
        vm.expectRevert(
            abi.encodeWithSelector(
                ObligationManager.ScheduleNotActive.selector, scheduleId, ObligationManager.ScheduleStatus.Cancelled
            )
        );
        obligations.runSchedule(scheduleId);
        assertEq(obligations.obligationCount(), fixedCount, "no obligation was created after the cancel");

        // The obligation created before the cancel is untouched and still settles.
        assertEq(uint8(obligations.obligationOf(first).status), uint8(ObligationManager.Status.Approved));
        _payRun(first, 3e6, CATEGORY_COMP);
        assertEq(usd.balanceOf(contractor), 3e6);
    }

    function test_only_the_controller_can_cancel() public {
        uint256 scheduleId = _schedule(2e6, CATEGORY_COMP);
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(ObligationManager.NotController.selector, companyA));
        obligations.cancelSchedule(scheduleId);
    }

    // ------------------------------------------------------------ permissionless

    /// @notice A keeper may trigger the run; the obligation still belongs to the controller's series.
    function test_a_stranger_may_trigger_a_run_without_changing_its_origin() public {
        uint256 scheduleId = _schedule(2e6, CATEGORY_COMP);
        vm.prank(attacker);
        uint256 id = obligations.runSchedule(scheduleId);

        assertEq(obligations.createdByOf(id), controllerA, "origin is the schedule, not the keeper");
        assertEq(obligations.obligationOf(id).companyId, companyA);
    }

    /// @notice An agent occupying a run's request id blocks that run and cannot forge its way past it.
    function test_a_taken_run_request_id_blocks_the_run() public {
        uint256 scheduleId = _schedule(2e6, CATEGORY_COMP);
        bytes32 nextRunId = keccak256(abi.encodePacked("fisc.schedule.run", scheduleId, uint32(1)));

        vm.prank(execKey);
        obligations.propose(companyA, nextRunId, contractor, address(usd), 1);

        vm.expectRevert(abi.encodeWithSelector(ObligationManager.ScheduleRunBlocked.selector, scheduleId, nextRunId));
        obligations.runSchedule(scheduleId);
    }
}
