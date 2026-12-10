// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseV2} from "./base/BaseV2.sol";
import {MandateRegistry} from "../src/MandateRegistry.sol";
import {ObligationManager} from "../src/ObligationManager.sol";
import {PaymentApprovalLib} from "../src/libraries/PaymentApprovalLib.sol";

/// @notice SYSTEM_DESIGN section 7: the full cap set, UTC windows, and the counter semantics.
/// @dev Three properties here are easy to claim and easy to get wrong, so each has its own test:
///      a recipient/category/asset cap actually refuses, `previewConsume` agrees with `consume`,
///      and a reverted payment consumes no spend because the EVM rolls the counters back.
contract LimitAccountingTest is BaseV2 {
    bytes32 internal constant CATEGORY_PAYROLL = keccak256("payroll");

    function _spend(uint256 mandateId, address recipient, uint256 amount, bytes32 category)
        internal
        view
        returns (MandateRegistry.Spend memory)
    {
        return MandateRegistry.Spend({
            companyId: companyA,
            mandateId: mandateId,
            expectedVersion: mandates.mandateOf(mandateId).version,
            asset: address(usd),
            amount: amount,
            recipient: recipient,
            category: category,
            timestamp: block.timestamp
        });
    }

    // ------------------------------------------------------------- recipient cap

    /// @notice A recipient cap bounds cumulative lifetime payments, not one payment.
    function test_recipient_cap_refuses_the_crossing_payment() public {
        vm.prank(controllerA);
        mandates.setRecipientCap(mandateA, contractor, 7e6);

        _settleAs(controllerAKey, execKey, _requestId("rc1"), contractor, 5e6, CATEGORY_COMP);

        bytes32 requestId = _requestId("rc2");
        uint256 id = _obligationWithCategory(requestId, contractor, 5e6, CATEGORY_COMP);
        PaymentApprovalLib.PaymentApproval memory approval = _approval(id, requestId, contractor, 5e6, CATEGORY_COMP);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(execKey);
        vm.expectRevert(
            abi.encodeWithSelector(MandateRegistry.RecipientCapExceeded.selector, contractor, 10e6, 7e6)
        );
        moduleA.executePayment(approval, sig);

        assertEq(mandates.recipientSpentOf(companyA, contractor), 5e6, "counter holds at the settled amount");
    }

    // -------------------------------------------------------------- category cap

    /// @notice A category cap bounds a UTC month, and only the named category.
    function test_category_cap_bounds_one_bucket_only() public {
        vm.prank(controllerA);
        mandates.setCategoryCap(mandateA, CATEGORY_PAYROLL, 8e6);

        _settleAs(controllerAKey, execKey, _requestId("cc1"), contractor, 5e6, CATEGORY_PAYROLL);

        // A different category is untouched by that bucket's cap.
        _settleAs(controllerAKey, execKey, _requestId("cc2"), contractor, 5e6, CATEGORY_COMP);

        bytes32 requestId = _requestId("cc3");
        uint256 id = _obligationWithCategory(requestId, contractor, 5e6, CATEGORY_PAYROLL);
        PaymentApprovalLib.PaymentApproval memory approval = _approval(id, requestId, contractor, 5e6, CATEGORY_PAYROLL);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(execKey);
        vm.expectRevert(
            abi.encodeWithSelector(MandateRegistry.CategoryCapExceeded.selector, CATEGORY_PAYROLL, 10e6, 8e6)
        );
        moduleA.executePayment(approval, sig);

        // And the bucket resets with the calendar month.
        vm.warp(block.timestamp + 31 days);
        assertEq(mandates.categorySpentOf(companyA, CATEGORY_PAYROLL), 0, "month rolled over");
    }

    // ----------------------------------------------------------------- asset cap

    /// @notice An asset-specific cap bounds cumulative lifetime spend of that asset.
    function test_asset_cap_refuses_the_crossing_payment() public {
        vm.prank(controllerA);
        mandates.setAssetCap(mandateA, address(usd), 6e6);

        _settleAs(controllerAKey, execKey, _requestId("ac1"), contractor, 5e6, CATEGORY_COMP);

        bytes32 requestId = _requestId("ac2");
        uint256 id = _obligationWithCategory(requestId, contractor, 5e6, CATEGORY_COMP);
        PaymentApprovalLib.PaymentApproval memory approval = _approval(id, requestId, contractor, 5e6, CATEGORY_COMP);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(execKey);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.AssetCapExceeded.selector, address(usd), 10e6, 6e6));
        moduleA.executePayment(approval, sig);

        assertEq(mandates.assetSpentOf(companyA, address(usd)), 5e6);
    }

    // --------------------------------------------------------- preview agreement

    /// @notice The view twin of `consume` must refuse exactly what `consume` refuses. If it drifted,
    ///         every denial the module records would name the wrong gate.
    function test_preview_agrees_with_consume_on_every_cap() public {
        address payrollPayee = makeAddr("payrollPayee");
        address assetPayee = makeAddr("assetPayee");

        vm.prank(controllerA);
        mandates.setRecipientCap(mandateA, contractor, 7e6);
        vm.prank(controllerA);
        mandates.setCategoryCap(mandateA, CATEGORY_PAYROLL, 8e6);
        vm.prank(controllerA);
        mandates.setAssetCap(mandateA, address(usd), 6e6);

        // Per-tx, before any other gate can speak.
        (bool ok, bytes4 code) = mandates.previewConsume(_spend(mandateA, contractor, 25e6, CATEGORY_COMP));
        assertFalse(ok, "per-tx");
        assertEq(code, MandateRegistry.PerTxCapExceeded.selector);

        // Recipient.
        (ok, code) = mandates.previewConsume(_spend(mandateA, contractor, 8e6, CATEGORY_COMP));
        assertFalse(ok, "recipient");
        assertEq(code, MandateRegistry.RecipientCapExceeded.selector);

        // Category, on a recipient with no cap of its own so the category gate is the one reached.
        (ok, code) = mandates.previewConsume(_spend(mandateA, payrollPayee, 9e6, CATEGORY_PAYROLL));
        assertFalse(ok, "category");
        assertEq(code, MandateRegistry.CategoryCapExceeded.selector);

        // Asset.
        (ok, code) = mandates.previewConsume(_spend(mandateA, assetPayee, 7e6, CATEGORY_COMP));
        assertFalse(ok, "asset");
        assertEq(code, MandateRegistry.AssetCapExceeded.selector);

        // A permitted spend agrees too, so the view is not refusing everything.
        (ok, code) = mandates.previewConsume(_spend(mandateA, assetPayee, 5e6, CATEGORY_COMP));
        assertTrue(ok, "permitted");
        assertEq(code, bytes4(0));
    }

    // ----------------------------------------------------------- counter semantics

    /// @notice A reverted payment consumes nothing. The transfer revert happens after the counters
    ///         are written, so this is the EVM rollback doing the work — and it is worth a test,
    ///         because a counter that drifted up would silently shrink a company's real headroom.
    function test_a_reverted_payment_consumes_no_spend() public {
        bytes32 requestId = _requestId("rollback");
        PaymentApprovalLib.PaymentApproval memory approval;
        bytes memory sig;

        // Unapproved obligation: the module charges caps, then `requireSettleable` reverts.
        vm.prank(controllerA);
        uint256 id = obligations.propose(companyA, requestId, contractor, address(usd), 20e6, CATEGORY_COMP);
        approval = _approval(id, requestId, contractor, 20e6, CATEGORY_COMP);
        sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(execKey);
        vm.expectRevert(
            abi.encodeWithSelector(ObligationManager.InvalidStatus.selector, id, ObligationManager.Status.Proposed)
        );
        moduleA.executePayment(approval, sig);

        MandateRegistry.WindowSpend memory spend = mandates.spendOf(companyA, address(usd));
        assertEq(spend.daySpent, 0, "no day spend consumed by the revert");
        assertEq(spend.monthSpent, 0, "no month spend consumed by the revert");
        assertEq(mandates.recipientSpentOf(companyA, contractor), 0, "no recipient spend consumed");

        // The full daily cap is still available, which is the consequence that matters.
        _settleAs(controllerAKey, execKey, _requestId("rollback-1"), contractor, 20e6, CATEGORY_COMP);
        _settleAs(controllerAKey, execKey, _requestId("rollback-2"), contractor, 20e6, CATEGORY_COMP);
        _settleAs(controllerAKey, execKey, _requestId("rollback-3"), contractor, 10e6, CATEGORY_COMP);
        assertEq(mandates.spendOf(companyA, address(usd)).daySpent, 50e6, "the whole day was still spendable");
    }

    /// @notice Revising the mandate does not reset spend, so a revision cannot be used to bypass a
    ///         cap by starting the counter again.
    function test_revising_the_mandate_does_not_reset_spend() public {
        _settleAs(controllerAKey, execKey, _requestId("rs1"), contractor, 20e6, CATEGORY_COMP);

        vm.prank(controllerA);
        uint256 revised =
            mandates.revise(companyA, address(usd), 20e6, 50e6, 100e6, AUTONOMOUS_LIMIT, CONDITIONAL_LIMIT, validFrom, validUntil);

        assertEq(mandates.spendOf(companyA, address(usd)).daySpent, 20e6, "carried over");

        bytes32 requestId = _requestId("rs2");
        uint256 id = _obligationWithCategory(requestId, contractor, 20e6, CATEGORY_COMP);
        PaymentApprovalLib.PaymentApproval memory approval = _approval(id, requestId, contractor, 20e6, CATEGORY_COMP);
        approval.mandateId = revised;
        approval.mandateVersion = mandates.mandateOf(revised).version;
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(execKey);
        moduleA.executePayment(approval, sig);

        bytes32 requestId3 = _requestId("rs3");
        uint256 id3 = _obligationWithCategory(requestId3, contractor, 20e6, CATEGORY_COMP);
        PaymentApprovalLib.PaymentApproval memory third = _approval(id3, requestId3, contractor, 20e6, CATEGORY_COMP);
        third.mandateId = revised;
        third.mandateVersion = mandates.mandateOf(revised).version;
        third.nonce = approval.nonce + 1;
        bytes memory thirdSig = _sign(controllerAKey, moduleA.approvalDigest(third));

        vm.prank(execKey);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.DailyCapExceeded.selector, 60e6, 50e6));
        moduleA.executePayment(third, thirdSig);
    }
}
