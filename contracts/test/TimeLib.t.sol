// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {TimeLib} from "../src/libraries/TimeLib.sol";

/// @notice The UTC window functions must agree with a calendar, because caps are keyed by them.
contract TimeLibTest is Test {
    function test_day_index_is_utc_calendar_day() public pure {
        // 2026-01-01T00:00:00Z is day 20454 since the epoch.
        assertEq(TimeLib.dayIndex(1_767_225_600), 20_454);
        assertEq(TimeLib.dayIndex(1_767_225_600 + 86399), 20_454, "last second of the day");
        assertEq(TimeLib.dayIndex(1_767_225_600 + 86400), 20_455, "next day");
    }

    function test_month_index_matches_calendar_months() public pure {
        // Months since year 0: 1970-01 is 1970*12 = 23640.
        assertEq(TimeLib.monthIndex(0), 1970 * 12);
        assertEq(TimeLib.monthIndex(1_767_225_600), 2026 * 12, "2026-01-01T00:00:00Z");
        assertEq(TimeLib.monthIndex(1_769_904_000), 2026 * 12 + 1, "2026-02-01T00:00:00Z");
        assertEq(TimeLib.monthIndex(1_796_083_200), 2026 * 12 + 11, "2026-12-01T00:00:00Z");
        assertEq(TimeLib.monthIndex(1_798_761_600), 2027 * 12, "2027-01-01T00:00:00Z");
    }

    function test_month_boundary_is_exact_midnight() public pure {
        uint256 feb1 = 1_769_904_000; // 2026-02-01T00:00:00Z
        assertEq(TimeLib.monthIndex(feb1 - 1), 2026 * 12, "last second of January");
        assertEq(TimeLib.monthIndex(feb1), 2026 * 12 + 1, "first second of February");
    }

    function test_month_index_is_monotonic_over_a_year() public pure {
        uint256 previous = TimeLib.monthIndex(1_767_225_600);
        for (uint256 i = 1; i <= 365; i++) {
            uint256 current = TimeLib.monthIndex(1_767_225_600 + i * 1 days);
            assertGe(current, previous, "never goes backwards");
            assertLe(current - previous, 1, "never skips a month");
            previous = current;
        }
    }

    function testFuzz_day_index_is_monotonic(uint64 a, uint64 b) public pure {
        vm.assume(a <= b);
        assertLe(TimeLib.dayIndex(a), TimeLib.dayIndex(b));
        assertLe(TimeLib.monthIndex(a), TimeLib.monthIndex(b));
    }
}
