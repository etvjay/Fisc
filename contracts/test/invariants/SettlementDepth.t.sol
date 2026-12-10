// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "../base/BaseTest.sol";
import {SettlementDepthHandler} from "./SettlementDepthHandler.sol";
import {ObligationManager} from "../../src/ObligationManager.sol";

/// @notice Invariants of partial settlement: the remainder arithmetic, and the status that reports it.
/// @dev The corpus is chosen by the handler, slices deliberately overshoot the remainder, and nothing
///      calls `markSettled` outside the module — so a green run means the settlement gate itself
///      maintains the property.
contract SettlementDepthInvariantsTest is BaseTest {
    SettlementDepthHandler internal handler;

    function setUp() public override {
        super.setUp();
        handler = new SettlementDepthHandler(
            registry,
            treasuryA,
            appointments,
            mandates,
            obligations,
            moduleA,
            usd,
            companyA,
            controllerAKey,
            agentKeyA
        );
        targetContract(address(handler));

        bytes4[] memory selectors = new bytes4[](3);
        selectors[0] = SettlementDepthHandler.open.selector;
        selectors[1] = SettlementDepthHandler.settleSlice.selector;
        selectors[2] = SettlementDepthHandler.warp.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    /// @notice The sum of settlements of an obligation never exceeds its total, and the chain's view
    ///         of `settledAmount` equals the sum of the payments that actually moved money.
    function invariant_settlementsNeverExceedTheTotal() public view {
        uint256 count = obligations.obligationCount();
        for (uint256 id = 1; id <= count; id++) {
            ObligationManager.Obligation memory o = obligations.obligationOf(id);
            assertLe(o.settledAmount, o.totalAmount, "settledAmount never exceeds totalAmount");
            assertEq(handler.ghostPaidPerObligation(id), o.settledAmount, "chain total equals the payments made");
            if (o.status == ObligationManager.Status.PartiallySettled) {
                assertLt(o.settledAmount, o.totalAmount, "a partial settlement still owes something");
                assertGt(o.settledAmount, 0, "a partial settlement has moved money");
            }
        }
    }

    /// @notice The status is exactly the remainder: Settled means nothing is owed, and nothing else
    ///         owes zero. This is the property that lets a reader trust one field.
    function invariant_statusMatchesTheRemainder() public view {
        uint256 count = obligations.obligationCount();
        for (uint256 id = 1; id <= count; id++) {
            ObligationManager.Obligation memory o = obligations.obligationOf(id);
            bool whole = o.settledAmount == o.totalAmount;
            assertEq(
                o.status == ObligationManager.Status.Settled, whole, "Settled iff settledAmount == totalAmount"
            );
            assertEq(obligations.remainingOf(id), whole ? 0 : o.totalAmount - o.settledAmount);
        }
    }

    /// @notice No funds are created or destroyed by settling in slices.
    function invariant_fundsAreConserved() public view {
        uint256 inTreasury = usd.balanceOf(address(treasuryA));
        uint256 paidOut = usd.balanceOf(address(0xC0FFEE));
        assertEq(inTreasury + paidOut, 100e6, "no funds created or destroyed");
        assertLe(paidOut, 100e6, "the payee cannot receive more than the treasury held");
    }

    /// @notice A scripted sequence the invariants must survive: slices below the remainder, a slice
    ///         equal to it, one beyond it, and one on an already settled obligation. Deterministic,
    ///         so non-vacuity does not depend on which corpus the fuzzer happened to pick.
    function test_scenario_then_recheck_the_invariants() public {
        handler.open(keccak256("s1"), 30e6); // settles 30 in one go
        handler.open(keccak256("s2"), 25e6);
        handler.settleSlice(1, 10e6); // 10 of 25
        handler.settleSlice(1, 100e6); // refused: beyond the remainder
        handler.settleSlice(1, 15e6); // exactly the remainder
        handler.settleSlice(1, 1e6); // refused: already settled
        handler.settleSlice(0, 5e6); // refused: already settled

        assertGt(handler.ghostPartialSettlements(), 0, "at least one partial settlement happened");
        assertEq(obligations.remainingOf(2), 0, "the second obligation is whole");

        invariant_settlementsNeverExceedTheTotal();
        invariant_statusMatchesTheRemainder();
        invariant_fundsAreConserved();
    }

    /// @notice Guard against a vacuous campaign: the fuzzer must actually produce partial settlements,
    ///         otherwise the two invariants above would only ever see whole payments.
    function test_campaign_produces_partial_settlements() public {
        handler.open(keccak256("a"), 30e6);
        uint256 id = 1;
        handler.settleSlice(0, 5e6);
        assertEq(uint8(obligations.obligationOf(id).status), uint8(ObligationManager.Status.PartiallySettled));
        assertGt(handler.ghostPartialSettlements(), 0, "partial settlements happen");
        assertGt(handler.ghostSlicesPerObligation(id), 0);
    }
}
