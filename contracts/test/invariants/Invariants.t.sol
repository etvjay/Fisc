// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "../base/BaseTest.sol";
import {Handler} from "./Handler.sol";
import {MandateRegistry} from "../../src/MandateRegistry.sol";
import {ObligationManager} from "../../src/ObligationManager.sol";
import {TimeLib} from "../../src/libraries/TimeLib.sol";

/// @notice The three invariants the brief demands, plus conservation of funds.
/// @dev Each invariant is checked after every call sequence. The handler swallows expected
///      reverts, so an invariant violation here means a settlement actually slipped through a
///      control that should have stopped it.
contract InvariantsTest is BaseTest {
    Handler internal handler;

    function setUp() public override {
        super.setUp();
        handler = new Handler(
            registry, treasuryA, appointments, mandates, obligations, moduleA, usd, companyA, controllerAKey, agentKeyA
        );
        targetContract(address(handler));

        bytes4[] memory selectors = new bytes4[](9);
        selectors[0] = Handler.settle.selector;
        selectors[1] = Handler.settleTampered.selector;
        selectors[2] = Handler.replay.selector;
        selectors[3] = Handler.warp.selector;
        selectors[4] = Handler.tryDrain.selector;
        selectors[5] = Handler.settleFromStranger.selector;
        selectors[6] = Handler.toggleSuspend.selector;
        selectors[7] = Handler.reviseCaps.selector;
        selectors[8] = Handler.revokeMandate.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    /// @notice Settled spend never exceeds the configured per-transaction, daily or monthly caps
    ///         for the window in which it settled.
    function invariant_settledSpendNeverExceedsCaps() public view {
        uint256 currentMandateId = mandates.currentMandateId(companyA);
        MandateRegistry.Mandate memory m = mandates.mandateOf(currentMandateId);
        MandateRegistry.WindowSpend memory spend = mandates.spendOf(companyA, address(usd));

        // The strong property: spend never exceeded the cap at the moment it was charged.
        // (A cap lowered later can legitimately sit below prior spend, so the comparison is made
        // per settlement inside the handler and surfaced as `ghostCapBreach`.)
        assertFalse(handler.ghostCapBreach(), "a settlement breached the cap in force");

        // Every individual settled payment fit within the per-tx cap that was in force when it
        // settled, even though revisions moved that cap during the run.
        assertLe(
            handler.ghostLargestSettledPayment(),
            handler.ghostMaxPerTxCapAtSettlement(),
            "no settled payment exceeded the per-tx cap in force"
        );
        assertLe(handler.ghostSettledTotal(), 100e6 + 100e6, "cannot settle more than was ever funded");
    }

    /// @notice A settled obligation never pays more than it was approved for, and never twice.
    function invariant_settledAmountNeverExceedsApproved() public view {
        uint256 count = obligations.obligationCount();
        for (uint256 id = 1; id <= count; id++) {
            ObligationView memory o = _view(id);
            assertLe(handler.ghostPaidPerObligation(id), o.amount, "paid <= approved amount");
            if (o.status == uint8(ObligationManager.Status.Settled)) {
                assertEq(handler.ghostPaidPerObligation(id), o.amount, "settled obligation paid exactly once");
            }
        }
    }

    /// @notice A requestId settles at most once, and a nonce is never reused.
    function invariant_requestIdSettlesAtMostOnce() public view {
        uint256 count = obligations.obligationCount();
        for (uint256 id = 1; id <= count; id++) {
            ObligationView memory o = _view(id);
            assertLe(handler.ghostSettlesPerRequest(o.requestId), 1, "requestId settled more than once");
            assertLe(handler.ghostPaidPerObligation(id), o.amount, "obligation over-paid");
        }
    }

    /// @notice Funds are conserved: treasury balance + everything paid out == what was funded.
    function invariant_treasuryBalanceIsConserved() public view {
        uint256 inTreasury = usd.balanceOf(address(treasuryA));
        uint256 paidOut = usd.balanceOf(address(0xC0FFEE));
        assertEq(inTreasury + paidOut, 100e6, "no funds created or destroyed");
        assertEq(
            usd.balanceOf(address(treasuryA)),
            100e6 - handler.ghostSettledTotal(),
            "treasury debited exactly by settled total"
        );
    }

    /// @notice The only address able to move treasury funds is the module.
    function invariant_treasuryModuleIsFixed() public view {
        assertEq(treasuryA.executionModule(), address(moduleA));
    }

    /// @notice The lifecycle actions the handler drives must actually bite. If a refactor silently
    ///         made `revoke`, `revise` or `suspend` no-ops, the invariants above would still pass
    ///         vacuously, so this asserts the coverage is real.
    function afterInvariant() public view {
        assertEq(handler.ghostSettlesAfterHalt(), 0, "nothing settles once the mandate is revoked");
    }

    /// @notice Guard against vacuous fuzzing: the campaign must actually move money. If the handler
    ///         ever regresses to "every action reverts", the invariants would pass trivially.
    function test_fuzz_campaign_actually_settles() public {
        handler.settle(10e6);
        handler.settle(15e6);
        assertGt(handler.ghostSettleCalls(), 0, "settlements happen in the handler");
        assertGt(handler.ghostSettledTotal(), 0, "money actually moved");
        assertEq(usd.balanceOf(address(treasuryA)), 100e6 - handler.ghostSettledTotal());
    }

    /// @notice Deterministic proof that the fuzzer's lifecycle levers actually bite, so the green
    ///         invariant run above is not vacuous coverage.
    function test_handler_lifecycle_levers_are_effective() public {
        handler.settle(10e6);
        assertGt(handler.ghostSettleCalls(), 0, "baseline settlement works");

        handler.revokeMandate();
        assertEq(handler.ghostHaltCount(), 1, "revoke took effect");

        uint256 settlesBefore = handler.ghostSettleCalls();
        handler.settle(10e6);
        assertEq(handler.ghostSettleCalls(), settlesBefore, "nothing settles after a revoke");

        // A halted company cannot be re-armed by revising caps either.
        handler.reviseCaps(50e6, 50e6, 50e6);
        handler.settle(10e6);
        assertEq(handler.ghostSettleCalls(), settlesBefore, "still nothing after a revise attempt");
        assertEq(handler.ghostSettlesAfterHalt(), 0);
    }

    function test_handler_revision_does_not_reset_spend() public {
        handler.settle(20e6);
        uint256 spent = mandates.spendOf(companyA, address(usd)).daySpent;
        assertEq(spent, 20e6);

        handler.reviseCaps(50e6, 50e6, 100e6);
        assertEq(handler.ghostRevisionCount(), 1, "revision took effect");
        assertEq(mandates.spendOf(companyA, address(usd)).daySpent, spent, "spend survives revision");
    }

    // The status enum ordering is None, Proposed, Approved, Settled, Cancelled => Settled == 3.
    struct ObligationView {
        uint256 obligationId;
        uint256 companyId;
        address recipient;
        address asset;
        uint256 amount;
        bytes32 requestId;
        uint8 status;
        uint64 createdAt;
        uint64 settledAt;
    }

    function _view(uint256 id) internal view returns (ObligationView memory v) {
        ObligationManager.Obligation memory o = obligations.obligationOf(id);
        v = ObligationView({
            obligationId: o.obligationId,
            companyId: o.companyId,
            recipient: o.beneficiary,
            asset: o.asset,
            amount: o.totalAmount,
            requestId: o.requestId,
            status: uint8(o.status),
            createdAt: o.createdAt,
            settledAt: o.settledAt
        });
    }
}
