// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title TimeLib
/// @notice UTC calendar buckets used by mandate spend windows.
/// @dev Both functions are pure functions of the unix timestamp, so an offchain signer and the
///      onchain enforcer always agree on which window a payment falls into.
library TimeLib {
    uint256 internal constant SECONDS_PER_DAY = 1 days;

    /// @notice Days since the unix epoch (1970-01-01 UTC), i.e. the UTC calendar day index.
    function dayIndex(uint256 timestamp) internal pure returns (uint256) {
        return timestamp / SECONDS_PER_DAY;
    }

    /// @notice Months since year 0, i.e. `year * 12 + (month - 1)`, the UTC calendar month index.
    /// @dev Howard Hinnant's civil_from_days over the day index. Correct for all unix timestamps.
    function monthIndex(uint256 timestamp) internal pure returns (uint256) {
        uint256 z = dayIndex(timestamp) + 719468;
        uint256 era = z / 146097;
        uint256 doe = z - era * 146097;
        uint256 yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
        uint256 y = yoe + era * 400;
        uint256 doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        uint256 mp = (5 * doy + 2) / 153;
        uint256 m = mp < 10 ? mp + 3 : mp - 9;
        if (m <= 2) y += 1;
        return y * 12 + (m - 1);
    }
}
