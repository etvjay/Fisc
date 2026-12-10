// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "./base/BaseTest.sol";
import {ObligationManager} from "../src/ObligationManager.sol";
import {MandateRegistry} from "../src/MandateRegistry.sol";
import {PaymentApprovalLib} from "../src/libraries/PaymentApprovalLib.sol";

/// @notice Partial settlement: an obligation may be paid down in slices, never beyond its total.
/// @dev Every path here goes through `ExecutionModule.executePayment`, because the obligation is a
///      record and the module is the only thing that may write to it. Nothing in this file calls
///      `markSettled` directly except the access-control test.
contract PartialSettlementTest is BaseTest {
    address internal execKey;

    function setUp() public override {
        super.setUp();
        execKey = agentKeyA;
    }

    // ------------------------------------------------------------------ helpers

    function _settleSlice(uint256 obligationId, bytes32 requestId, uint256 amount) internal returns (bytes32) {
        PaymentApprovalLib.PaymentApproval memory approval =
            _approvalA(obligationId, requestId, contractor, amount);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));
        vm.prank(execKey);
        return moduleA.executePayment(approval, sig);
    }

    function _settleSliceExpectRevert(uint256 obligationId, bytes32 requestId, uint256 amount, bytes memory reason)
        internal
    {
        PaymentApprovalLib.PaymentApproval memory approval =
            _approvalA(obligationId, requestId, contractor, amount);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));
        vm.prank(execKey);
        vm.expectRevert(reason);
        moduleA.executePayment(approval, sig);
    }

    // -------------------------------------------------------------- accumulation

    /// @notice Three slices of a 30 obligation: 10, 10, 10. Only the last one is terminal.
    function test_settlement_accumulates_and_only_the_last_slice_is_terminal() public {
        uint256 id = _obligationA(_requestId("p-acc"), contractor, 30e6);

        _settleSlice(id, _requestId("p-acc"), 10e6);
        ObligationManager.Obligation memory o = obligations.obligationOf(id);
        assertEq(o.settledAmount, 10e6);
        assertEq(uint8(o.status), uint8(ObligationManager.Status.PartiallySettled), "not settled with 20 owed");
        assertEq(obligations.remainingOf(id), 20e6);
        assertEq(usd.balanceOf(contractor), 10e6);

        _settleSlice(id, _requestId("p-acc"), 10e6);
        o = obligations.obligationOf(id);
        assertEq(o.settledAmount, 20e6);
        assertEq(uint8(o.status), uint8(ObligationManager.Status.PartiallySettled));

        _settleSlice(id, _requestId("p-acc"), 10e6);
        o = obligations.obligationOf(id);
        assertEq(o.settledAmount, 30e6);
        assertEq(uint8(o.status), uint8(ObligationManager.Status.Settled));
        assertEq(obligations.remainingOf(id), 0);
        assertEq(usd.balanceOf(contractor), 30e6, "the payee received the whole total, in three payments");
    }

    /// @notice The settlement event carries the cumulative figure, so the final event says "done".
    function test_partial_settlement_event_carries_the_cumulative_amount() public {
        uint256 id = _obligationA(_requestId("p-evt"), contractor, 10e6);
        bytes32 requestId = _requestId("p-evt");

        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, requestId, contractor, 4e6);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.expectEmit(true, true, true, true, address(obligations));
        emit ObligationManager.ObligationSettled(id, companyA, requestId, contractor, address(usd), 10e6, 4e6);
        vm.prank(execKey);
        moduleA.executePayment(approval, sig);

        approval = _approvalA(id, requestId, contractor, 6e6);
        sig = _sign(controllerAKey, moduleA.approvalDigest(approval));
        vm.expectEmit(true, true, true, true, address(obligations));
        emit ObligationManager.ObligationSettled(id, companyA, requestId, contractor, address(usd), 10e6, 10e6);
        vm.prank(execKey);
        moduleA.executePayment(approval, sig);
    }

    /// @notice A fully paid obligation refuses another payment, even a validly signed approval.
    function test_fully_settled_obligation_cannot_be_settled_again() public {
        uint256 id = _obligationA(_requestId("p-full"), contractor, 10e6);
        _settleSlice(id, _requestId("p-full"), 10e6);

        _settleSliceExpectRevert(
            id,
            _requestId("p-full"),
            1e6,
            abi.encodeWithSelector(ObligationManager.InvalidStatus.selector, id, ObligationManager.Status.Settled)
        );
        assertEq(usd.balanceOf(contractor), 10e6, "no value escaped after settlement");
    }

    /// @notice The old one-shot payment is still exactly one shot: full amount, terminal immediately.
    function test_full_amount_settlement_is_unchanged() public {
        uint256 id = _obligationA(_requestId("p-once"), contractor, 7e6);
        _settleSlice(id, _requestId("p-once"), 7e6);

        ObligationManager.Obligation memory o = obligations.obligationOf(id);
        assertEq(uint8(o.status), uint8(ObligationManager.Status.Settled));
        assertEq(o.settledAmount, 7e6);
        assertGt(o.settledAt, 0, "settledAt recorded");
    }

    // ------------------------------------------------------------------ refusals

    /// @notice Over-settlement: a slice larger than the remainder reverts and moves nothing.
    function test_over_settlement_reverts_and_moves_nothing() public {
        uint256 id = _obligationA(_requestId("p-over"), contractor, 10e6);
        _settleSlice(id, _requestId("p-over"), 8e6);

        _settleSliceExpectRevert(
            id,
            _requestId("p-over"),
            3e6,
            abi.encodeWithSelector(ObligationManager.SettlementExceedsRemainder.selector, 3e6, 2e6)
        );

        ObligationManager.Obligation memory o = obligations.obligationOf(id);
        assertEq(o.settledAmount, 8e6, "the refused slice charged nothing");
        assertEq(usd.balanceOf(contractor), 8e6);
        assertEq(usd.balanceOf(address(treasuryA)), 100e6 - 8e6);

        // The exact remainder is still payable, so the refusal did not wedge the obligation.
        _settleSlice(id, _requestId("p-over"), 2e6);
        assertEq(uint8(obligations.obligationOf(id).status), uint8(ObligationManager.Status.Settled));
    }

    /// @notice A zero-amount settlement is not a settlement.
    function test_zero_settlement_reverts() public {
        uint256 id = _obligationA(_requestId("p-zero"), contractor, 10e6);
        _settleSliceExpectRevert(
            id, _requestId("p-zero"), 0, abi.encodeWithSelector(ObligationManager.ZeroSettlementAmount.selector)
        );
    }

    /// @notice The remainder check is in `requireSettleable`, so a bare view agrees with the payment.
    function test_require_settleable_accepts_exactly_the_remainder_only() public {
        uint256 id = _obligationA(_requestId("p-view"), contractor, 10e6);
        _settleSlice(id, _requestId("p-view"), 6e6);

        // Exactly the remainder: allowed.
        obligations.requireSettleable(id, companyA, _requestId("p-view"), contractor, address(usd), 4e6);

        vm.expectRevert(
            abi.encodeWithSelector(ObligationManager.SettlementExceedsRemainder.selector, 4e6 + 1, 4e6)
        );
        obligations.requireSettleable(id, companyA, _requestId("p-view"), contractor, address(usd), 4e6 + 1);

        // Terms still have to match.
        vm.expectRevert(ObligationManager.SettlementTermMismatch.selector);
        obligations.requireSettleable(id, companyA, _requestId("p-view"), attacker, address(usd), 1e6);
    }

    /// @notice Each slice is charged to the mandate on its own: the daily counter sees the sum.
    function test_each_slice_is_charged_to_the_mandate() public {
        uint256 id = _obligationA(_requestId("p-caps"), contractor, 30e6);
        _settleSlice(id, _requestId("p-caps"), 10e6);
        _settleSlice(id, _requestId("p-caps"), 10e6);

        assertEq(mandates.spendOf(companyA, address(usd)).daySpent, 20e6, "daily counter accumulated");
        assertEq(mandates.recipientSpentOf(companyA, contractor), 20e6, "recipient counter accumulated");

        // The per-tx cap is 20, and the mandate is checked before the obligation, so a slice above
        // it is refused at the cap: the gate did not become "whatever the obligation allows".
        _settleSliceExpectRevert(
            id,
            _requestId("p-caps"),
            PER_TX_CAP + 1,
            abi.encodeWithSelector(MandateRegistry.PerTxCapExceeded.selector, PER_TX_CAP + 1, PER_TX_CAP)
        );
    }

    // ------------------------------------------------------------------ lifecycle

    /// @notice Cancelling a partly paid obligation abandons the remainder and keeps what was paid.
    function test_cancel_after_partial_settlement_keeps_the_paid_part() public {
        uint256 id = _obligationA(_requestId("p-cancel"), contractor, 10e6);
        _settleSlice(id, _requestId("p-cancel"), 4e6);

        vm.prank(controllerA);
        obligations.cancel(id);

        ObligationManager.Obligation memory o = obligations.obligationOf(id);
        assertEq(uint8(o.status), uint8(ObligationManager.Status.Cancelled));
        assertEq(o.settledAmount, 4e6, "the settled part is still recorded");
        assertEq(obligations.remainingOf(id), 0);

        _settleSliceExpectRevert(
            id,
            _requestId("p-cancel"),
            1e6,
            abi.encodeWithSelector(ObligationManager.InvalidStatus.selector, id, ObligationManager.Status.Cancelled)
        );
        assertEq(usd.balanceOf(contractor), 4e6);
    }

    /// @notice A partially settled obligation is still attributable to its creator for the Human class.
    function test_partial_settlement_does_not_disturb_the_origin_record() public {
        uint256 id = _obligationA(_requestId("p-origin"), contractor, 10e6);
        _settleSlice(id, _requestId("p-origin"), 5e6);
        assertEq(obligations.createdByOf(id), controllerA, "createdBy survives settlement");
    }
}
