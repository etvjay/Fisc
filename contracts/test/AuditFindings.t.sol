// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "./base/BaseTest.sol";
import {PaymentApprovalLib} from "../src/libraries/PaymentApprovalLib.sol";
import {MandateRegistry} from "../src/MandateRegistry.sol";
import {AppointmentRegistry} from "../src/AppointmentRegistry.sol";

/// @notice Regression tests for the independent security audit. Each one fails against the code as
///         it stood before the finding was fixed, so they are genuine guards, not decoration.
contract AuditFindingsTest is BaseTest {
    // M1 ------------------------------------------------------------------------
    // `revoke` is a durable halt. Revising the mandate after a revoke must not re-arm spending.

    function test_M1_revise_after_revoke_cannot_rearm_spending() public {
        vm.prank(controllerA);
        mandates.revoke(companyA);
        assertTrue(mandates.isHalted(companyA), "halt latched");

        // The obvious escape hatch: revise the mandate back into existence.
        vm.prank(controllerA);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.CompanyHalted.selector, companyA));
        mandates.revise(
            companyA, address(usd), PER_TX_CAP, DAILY_CAP, MONTHLY_CAP, validFrom, uint64(block.timestamp + 60 days)
        );

        // And re-issuing is refused too.
        vm.prank(controllerA);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.CompanyHalted.selector, companyA));
        mandates.issue(companyA, address(usd), PER_TX_CAP, DAILY_CAP, MONTHLY_CAP, validFrom, validUntil);
    }

    function test_M1_revoked_company_cannot_settle_even_with_fresh_approval() public {
        vm.prank(controllerA);
        mandates.revoke(companyA);

        uint256 id = _obligationA(_requestId("m1"), contractor, 10e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, _requestId("m1"), contractor, 10e6);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(agentKeyA);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.MandateRevoked.selector, mandateA));
        moduleA.executePayment(approval, sig);
        assertEq(usd.balanceOf(address(treasuryA)), 100e6);
    }

    // L1 ------------------------------------------------------------------------
    // A shared execution key must not let one agent's revoke disarm another.

    function test_L1_two_agents_cannot_share_an_execution_key() public {
        vm.prank(agentOperator);
        uint256 secondAgent = agents.register(agentOperator);

        vm.prank(controllerA);
        vm.expectRevert(abi.encodeWithSelector(AppointmentRegistry.ExecutionKeyInUse.selector, agentKeyA, agentIdA));
        appointments.appoint(companyA, secondAgent, agentKeyA);
    }

    function test_L1_revoke_of_one_agent_leaves_another_intact() public {
        // Give two agents distinct keys, then revoke the first. The second must still settle.
        address secondKey = makeAddr("secondKey");
        vm.prank(agentOperator);
        uint256 secondAgent = agents.register(agentOperator);
        vm.prank(controllerA);
        appointments.appoint(companyA, secondAgent, secondKey);

        vm.prank(controllerA);
        appointments.revoke(companyA, agentIdA);

        assertEq(appointments.agentOfKey(companyA, secondKey), secondAgent, "unrelated key still live");

        bytes32 requestId = _requestId("l1");
        uint256 id = _obligationA(requestId, contractor, 5e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, requestId, contractor, 5e6);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(secondKey);
        moduleA.executePayment(approval, sig);
        assertEq(usd.balanceOf(contractor), 5e6);
    }

    // L2 ------------------------------------------------------------------------
    function test_L2_revision_history_lists_every_mandate() public {
        vm.prank(controllerA);
        mandates.revise(
            companyA, address(usd), PER_TX_CAP, DAILY_CAP, MONTHLY_CAP, validFrom, uint64(block.timestamp + 60 days)
        );
        vm.prank(controllerA);
        mandates.revise(
            companyA, address(usd), PER_TX_CAP, DAILY_CAP, MONTHLY_CAP, validFrom, uint64(block.timestamp + 90 days)
        );

        uint256[] memory history = mandates.revisionsOf(companyA);
        assertEq(history.length, 3, "three mandates in history");
        assertEq(history[0], mandateA, "version 1 first");
        assertEq(history[2], mandates.currentMandateId(companyA), "current last");
        assertEq(mandates.mandateOf(history[1]).version, 2);
        assertEq(mandates.mandateOf(history[2]).version, 3);
    }

    // L3 ------------------------------------------------------------------------
    function test_L3_headroom_rejects_a_foreign_mandate() public {
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.MandateCompanyMismatch.selector, mandateB));
        mandates.headroom(companyA, mandateB, block.timestamp);
    }

    // L4 ------------------------------------------------------------------------
    function test_L4_spend_view_reports_zero_after_rollover() public {
        _settleA(_requestId("l4"), contractor, 20e6);
        assertEq(mandates.spendOf(companyA, address(usd)).daySpent, 20e6);

        vm.warp(block.timestamp + 1 days);
        assertEq(mandates.spendOf(companyA, address(usd)).daySpent, 0, "stale window reads zero");
    }

    // Cosmetic -------------------------------------------------------------------
    function test_asset_mismatch_uses_a_precise_error() public {
        uint256 id = _obligationA(_requestId("asset"), contractor, 5e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, _requestId("asset"), contractor, 5e6);
        // Validly signed, but for a different asset than the mandate allows.
        approval.asset = address(0xA55E7);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(agentKeyA);
        vm.expectRevert(
            abi.encodeWithSelector(
                MandateRegistry.MandateAssetMismatch.selector, mandateA, address(usd), address(0xA55E7)
            )
        );
        moduleA.executePayment(approval, sig);
    }
}
