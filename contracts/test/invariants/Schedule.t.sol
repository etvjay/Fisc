// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "../base/BaseTest.sol";
import {SettlementDepthHandler} from "./SettlementDepthHandler.sol";
import {ObligationManager} from "../../src/ObligationManager.sol";

/// @notice Invariants of recurring obligations, driven through the same handler as partial settlement.
/// @dev The handler only ever calls `runSchedule`/`cancelSchedule`; nothing in the suite writes a
///      schedule's counters directly, so a green run means the runner itself keeps these properties
///      under random cadence, random windows, random caps and time travel.
contract ScheduleInvariantsTest is BaseTest {
    SettlementDepthHandler internal handler;

    function setUp() public override {
        super.setUp();
        handler = new SettlementDepthHandler(
            registry, treasuryA, appointments, mandates, obligations, moduleA, usd, companyA, controllerAKey, agentKeyA
        );
        targetContract(address(handler));

        bytes4[] memory selectors = new bytes4[](5);
        selectors[0] = SettlementDepthHandler.openSchedule.selector;
        selectors[1] = SettlementDepthHandler.runNow.selector;
        selectors[2] = SettlementDepthHandler.cancelSchedule.selector;
        selectors[3] = SettlementDepthHandler.warp.selector;
        selectors[4] = SettlementDepthHandler.open.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    /// @notice A schedule never produces more runs than its cap, and never one after its end.
    function invariant_runsRespectTheCapAndTheWindow() public view {
        assertEq(handler.ghostOverCapRuns(), 0, "a run happened past the run cap");
        assertEq(handler.ghostLateRuns(), 0, "a run happened after the schedule's end");
        assertEq(handler.ghostCrampedRuns(), 0, "two runs landed closer than one interval");

        uint256 count = obligations.scheduleCount();
        for (uint256 id = 1; id <= count; id++) {
            ObligationManager.Schedule memory s = obligations.scheduleOf(id);
            assertLe(s.runsDone, s.maxRuns, "runsDone never exceeds maxRuns");
            assertEq(s.runsDone, handler.ghostRunsPerSchedule(id), "chain runs equal the runs that were made");
            if (s.runsDone > 0) assertLe(s.lastRunAt, s.end, "the last run is inside the window");
        }
    }

    /// @notice Cancelling stops future runs and leaves the obligations already created untouched.
    function invariant_cancelStopsFutureRunsAndKeepsPastOnes() public view {
        uint256 count = obligations.scheduleCount();
        for (uint256 id = 1; id <= count; id++) {
            ObligationManager.Schedule memory s = obligations.scheduleOf(id);
            if (!handler.ghostCancelled(id)) continue;
            assertEq(
                uint8(s.status), uint8(ObligationManager.ScheduleStatus.Cancelled), "a cancelled schedule says so"
            );
            assertEq(handler.ghostRunsAfterCancel(id), 0, "no run after the cancel");
            assertEq(s.runsDone, handler.ghostRunsPerSchedule(id), "the counter froze at the cancel");
        }
    }

    /// @notice Every run is exactly one ordinary obligation, and nothing else creates obligations here.
    function invariant_oneObligationPerRun() public view {
        assertEq(
            obligations.obligationCount(),
            handler.ghostScheduleObligations() + handler.openCount(),
            "obligations in existence equal the ones the handler asked for"
        );

        uint256 count = obligations.scheduleCount();
        uint256 runs;
        for (uint256 id = 1; id <= count; id++) {
            runs += obligations.scheduleOf(id).runsDone;
        }
        assertEq(runs, handler.ghostScheduleObligations(), "runs and materialised obligations agree");
    }

    /// @notice Non-vacuity, deterministically: the cap and the window each stop a schedule, and a
    ///         cancel stops one mid-series without touching the obligation it already made.
    function test_schedules_actually_stop() public {
        handler.openSchedule(keccak256("s"), 1e6, 1 days, 3 days, 2);
        handler.runNow(0);
        handler.warp(1 days);
        handler.runNow(0);
        assertEq(obligations.scheduleOf(1).runsDone, 2);
        assertEq(uint8(obligations.scheduleOf(1).status), uint8(ObligationManager.ScheduleStatus.Completed));

        handler.runNow(0);
        handler.warp(10 days);
        handler.runNow(0);
        assertEq(obligations.scheduleOf(1).runsDone, 2, "the cap held");
        assertGt(handler.ghostScheduleObligations(), 0, "runs materialised obligations");

        handler.openSchedule(keccak256("t"), 1e6, 1 days, 5 days, 10);
        handler.runNow(1);
        handler.cancelSchedule(1);
        handler.warp(2 days);
        handler.runNow(1);
        assertEq(obligations.scheduleOf(2).runsDone, 1, "the cancel held");
        assertEq(obligations.obligationCount(), 3, "the two earlier obligations survive the cancel");

        invariant_runsRespectTheCapAndTheWindow();
        invariant_cancelStopsFutureRunsAndKeepsPastOnes();
        invariant_oneObligationPerRun();
    }
}
