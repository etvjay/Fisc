// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "./base/BaseTest.sol";
import {AgentIdentity} from "../src/AgentIdentity.sol";
import {CompanyRegistry} from "../src/CompanyRegistry.sol";
import {AppointmentRegistry} from "../src/AppointmentRegistry.sol";
import {MandateRegistry} from "../src/MandateRegistry.sol";
import {ObligationManager} from "../src/ObligationManager.sol";
import {CompanyNFT} from "../src/CompanyNFT.sol";
import {PaymentApprovalLib} from "../src/libraries/PaymentApprovalLib.sol";
import {ExecutionModule} from "../src/ExecutionModule.sol";
import {ICompanyRegistry} from "../src/interfaces/ICompanyRegistry.sol";

/// @notice Unit coverage for the registry-level guards the acceptance scenarios don't isolate.
contract ModulesTest is BaseTest {
    // ------------------------------------------------------------- identity

    function test_agent_identity_is_persistent_across_operator_rotation() public {
        address newOperator = makeAddr("newOperator");
        vm.prank(agentOperator);
        agents.rotateOperator(agentIdA, newOperator);

        assertEq(agents.operatorOf(agentIdA), newOperator);
        assertEq(agentIdA, 1, "agent id never changes");
        // The appointment and its execution key are unaffected by an operator rotation.
        assertEq(appointments.agentOfKey(companyA, agentKeyA), agentIdA);
    }

    function test_only_current_operator_can_rotate() public {
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(AgentIdentity.NotOperator.selector, agentIdA));
        agents.rotateOperator(agentIdA, attacker);
    }

    function test_unknown_agent_cannot_be_rotated() public {
        vm.prank(agentOperator);
        vm.expectRevert(abi.encodeWithSelector(AgentIdentity.UnknownAgent.selector, 999));
        agents.rotateOperator(999, agentOperator);
    }

    // ------------------------------------------------------------ registry

    function test_token_binds_to_one_company_permanently() public {
        assertEq(registry.companyIdOfToken(tokenA), companyA);
        // A second registration of the same token must fail even from the factory's own address.
        vm.prank(address(factory));
        vm.expectRevert(abi.encodeWithSelector(CompanyRegistry.TokenAlreadyRegistered.selector, tokenA));
        registry.register(tokenA, controllerB);
    }

    function test_only_factory_registers_companies() public {
        vm.prank(attacker);
        vm.expectRevert(CompanyRegistry.NotFactory.selector);
        registry.register(4242, attacker);
    }

    function test_only_factory_sets_manifest() public {
        vm.prank(attacker);
        vm.expectRevert(CompanyRegistry.NotFactory.selector);
        registry.setManifest(
            companyA,
            ICompanyRegistry.ModuleManifest({
                governance: attacker,
                treasury: attacker,
                executionModule: attacker,
                obligationManager: attacker,
                mandateRegistry: attacker,
                appointmentRegistry: attacker,
                participationRegistry: attacker,
                participantRegistry: attacker,
                evidenceRegistry: attacker,
                manifestVersion: 0
            })
        );
    }

    function test_only_control_mutators_bump_epoch() public {
        vm.prank(attacker);
        vm.expectRevert(CompanyRegistry.NotAuthorizedMutator.selector);
        registry.bumpControlVersion(companyA);
    }

    function test_control_epoch_monotonically_increases() public {
        uint256 before = registry.controlVersion(companyA);
        vm.prank(controllerA);
        mandates.suspend(companyA);
        uint256 after_ = registry.controlVersion(companyA);
        assertGt(after_, before, "epoch advances on control change");

        vm.prank(controllerA);
        mandates.revoke(companyA);
        assertGt(registry.controlVersion(companyA), after_);
    }

    // -------------------------------------------------------- appointments

    function test_only_controller_can_appoint() public {
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(AppointmentRegistry.NotController.selector, companyA));
        appointments.appoint(companyA, agentIdA, attacker);
    }

    function test_appointing_unknown_agent_reverts() public {
        vm.prank(controllerA);
        vm.expectRevert(abi.encodeWithSelector(AppointmentRegistry.UnknownAgent.selector, 999));
        appointments.appoint(companyA, 999, makeAddr("k"));
    }

    function test_zero_execution_key_reverts() public {
        vm.prank(controllerA);
        vm.expectRevert(AppointmentRegistry.ZeroExecutionKey.selector);
        appointments.appoint(companyA, agentIdA, address(0));
    }

    function test_reappointing_deactivates_previous_key() public {
        address newKey = makeAddr("newKeyA");
        vm.prank(controllerA);
        appointments.appoint(companyA, agentIdA, newKey);

        assertEq(appointments.agentOfKey(companyA, agentKeyA), 0, "old key revoked");
        assertEq(appointments.agentOfKey(companyA, newKey), agentIdA, "new key live");
    }

    function test_revoked_appointment_blocks_settlement() public {
        uint256 id = _obligationA(_requestId("rv"), contractor, 5e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, _requestId("rv"), contractor, 5e6);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(controllerA);
        appointments.revoke(companyA, agentIdA);

        vm.prank(agentKeyA);
        vm.expectRevert(abi.encodeWithSelector(ExecutionModule.NotAppointedExecutionKey.selector, companyA, agentKeyA));
        moduleA.executePayment(approval, sig);
    }

    function test_cannot_revoke_twice() public {
        vm.prank(controllerA);
        appointments.revoke(companyA, agentIdA);
        vm.prank(controllerA);
        vm.expectRevert(abi.encodeWithSelector(AppointmentRegistry.NotAppointed.selector, companyA, agentIdA));
        appointments.revoke(companyA, agentIdA);
    }

    // ------------------------------------------------------------ mandates

    function test_mandate_records_the_epoch_it_was_issued_under() public view {
        MandateRegistry.Mandate memory m = mandates.mandateOf(mandateA);
        assertEq(m.issuedAtControlVersion, registry.controlVersion(companyA), "recorded epoch is the live one");
    }

    function test_mandate_epoch_tracks_each_revision() public {
        vm.prank(controllerA);
        uint256 revised = mandates.revise(
            companyA, address(usd), PER_TX_CAP, DAILY_CAP, MONTHLY_CAP, validFrom, uint64(block.timestamp + 60 days)
        );
        assertEq(
            mandates.mandateOf(revised).issuedAtControlVersion,
            registry.controlVersion(companyA),
            "revision records the new epoch"
        );
    }

    function test_second_issue_reverts_use_revise() public {
        vm.prank(controllerA);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.MandateNotActive.selector, mandateA));
        mandates.issue(companyA, address(usd), 1e6, 1e6, 1e6, validFrom, validUntil);
    }

    function test_revision_bumps_version_and_carries_spend_counters() public {
        _settleA(_requestId("revise-1"), contractor, 20e6);
        MandateRegistry.WindowSpend memory before = mandates.spendOf(companyA, address(usd));

        vm.prank(controllerA);
        uint256 revised = mandates.revise(
            companyA, address(usd), 20e6, DAILY_CAP, MONTHLY_CAP, validFrom, uint64(block.timestamp + 60 days)
        );

        MandateRegistry.Mandate memory m = mandates.mandateOf(revised);
        assertEq(m.version, 2);
        assertEq(uint256(m.status), uint256(MandateRegistry.Status.Active));

        // Counters survive the revision: a revision cannot be used to reset the daily budget.
        MandateRegistry.WindowSpend memory after_ = mandates.spendOf(companyA, address(usd));
        assertEq(after_.daySpent, before.daySpent, "daily spend carried over");
        assertEq(after_.monthSpent, before.monthSpent, "monthly spend carried over");

        // Old mandate is retired.
        assertEq(uint256(mandates.mandateOf(mandateA).status), uint256(MandateRegistry.Status.Superseded));
        assertEq(mandates.currentMandateId(companyA), revised);
    }

    function test_old_mandate_id_reverts_after_revision() public {
        vm.prank(controllerA);
        mandates.revise(
            companyA, address(usd), PER_TX_CAP, DAILY_CAP, MONTHLY_CAP, validFrom, uint64(block.timestamp + 60 days)
        );

        uint256 id = _obligationA(_requestId("oldid"), contractor, 5e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, _requestId("oldid"), contractor, 5e6);
        approval.mandateId = mandateA; // the superseded one
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(agentKeyA);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.MandateNotActive.selector, mandateA));
        moduleA.executePayment(approval, sig);
    }

    function test_mandate_rejects_expired_window_at_issue() public {
        vm.prank(controllerA);
        vm.expectRevert(MandateRegistry.InvalidWindow.selector);
        mandates.revise(
            companyA, address(usd), 1e6, 1e6, 1e6, uint64(block.timestamp - 2 days), uint64(block.timestamp - 1)
        );
    }

    function test_mandate_rejects_inverted_window() public {
        vm.prank(controllerA);
        vm.expectRevert(MandateRegistry.InvalidWindow.selector);
        mandates.revise(companyA, address(usd), 1e6, 1e6, 1e6, validUntil, validFrom);
    }

    function test_mandate_rejects_window_in_the_past_at_issue() public {
        // A brand new company can have an expired window refused on the very first issue.
        (uint256 fresh,,,) = factory.createCompany("Fresh Co", controllerA);
        vm.prank(controllerA);
        vm.expectRevert(MandateRegistry.InvalidWindow.selector);
        mandates.issue(
            fresh, address(usd), 1e6, 1e6, 1e6, uint64(block.timestamp - 2 days), uint64(block.timestamp - 1)
        );
    }

    function test_mandate_not_yet_valid_reverts() public {
        uint64 future = uint64(block.timestamp + 10 days);
        vm.prank(controllerA);
        uint256 newMandate = mandates.revise(
            companyA, address(usd), PER_TX_CAP, DAILY_CAP, MONTHLY_CAP, future, uint64(block.timestamp + 40 days)
        );

        uint256 id = _obligationA(_requestId("future"), contractor, 5e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, _requestId("future"), contractor, 5e6);
        approval.mandateId = newMandate;
        approval.mandateVersion = 2;
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(agentKeyA);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.MandateNotYetValid.selector, newMandate));
        moduleA.executePayment(approval, sig);
    }

    function test_wrong_mandate_version_reverts() public {
        uint256 id = _obligationA(_requestId("ver"), contractor, 5e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, _requestId("ver"), contractor, 5e6);
        approval.mandateVersion = 99;
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(agentKeyA);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.StaleMandateVersion.selector, 1, 99));
        moduleA.executePayment(approval, sig);
    }

    function test_monthly_cap_enforced_across_days() public {
        // Raise the daily cap so the monthly ceiling, not the daily one, is what bites.
        vm.prank(controllerA);
        uint256 m = mandates.revise(
            companyA, address(usd), PER_TX_CAP, 100e6, MONTHLY_CAP, validFrom, uint64(block.timestamp + 60 days)
        );
        mandateA = m;

        // daily cap 100, monthly cap 100: two days of 50 exhausts the monthly budget.
        _settleA(_requestId("m1"), contractor, 20e6);
        _settleA(_requestId("m2"), contractor, 20e6);
        _settleA(_requestId("m3"), contractor, 10e6);
        vm.warp(block.timestamp + 1 days);
        _settleA(_requestId("m4"), contractor, 20e6);
        _settleA(_requestId("m5"), contractor, 20e6);
        _settleA(_requestId("m6"), contractor, 10e6);

        uint256 id = _obligationA(_requestId("m7"), contractor, 5e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, _requestId("m7"), contractor, 5e6);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(agentKeyA);
        vm.expectRevert(
            abi.encodeWithSelector(MandateRegistry.MonthlyCapExceeded.selector, 105e6, MONTHLY_CAP - 0 gwei)
        );
        moduleA.executePayment(approval, sig);

        assertEq(usd.balanceOf(contractor), 100e6);
    }

    // --------------------------------------------------------- obligations

    function test_request_id_is_one_shot_per_company() public {
        vm.prank(controllerA);
        obligations.propose(companyA, _requestId("dup"), contractor, address(usd), 1e6);
        vm.prank(controllerA);
        vm.expectRevert(abi.encodeWithSelector(ObligationManager.RequestIdTaken.selector, _requestId("dup")));
        obligations.propose(companyA, _requestId("dup"), contractor, address(usd), 1e6);
    }

    function test_same_request_id_allowed_across_companies() public {
        vm.prank(controllerA);
        obligations.propose(companyA, _requestId("shared"), contractor, address(usd), 1e6);
        vm.prank(controllerB);
        obligations.propose(companyB, _requestId("shared"), contractor, address(usd), 1e6);
        // Request ids are namespaced by company, so no collision.
    }

    function test_non_controller_cannot_approve() public {
        vm.prank(controllerA);
        uint256 id = obligations.propose(companyA, _requestId("appr"), contractor, address(usd), 1e6);
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(ObligationManager.NotController.selector, companyA));
        obligations.approve(id);
    }

    function test_stranger_cannot_propose() public {
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(ObligationManager.NotAgent.selector, companyA));
        obligations.propose(companyA, _requestId("stranger"), attacker, address(usd), 1e6);
    }

    function test_appointed_agent_can_propose() public {
        vm.prank(agentKeyA);
        uint256 id = obligations.propose(companyA, _requestId("agentprop"), contractor, address(usd), 1e6);
        assertEq(id, 1);
    }

    function test_only_module_can_mark_settled() public {
        uint256 id = _obligationA(_requestId("ms"), contractor, 1e6);
        vm.prank(controllerA);
        vm.expectRevert(abi.encodeWithSelector(ObligationManager.NotExecutionModule.selector, companyA));
        obligations.markSettled(id, 1e6);
    }

    function test_cancelled_obligation_cannot_settle() public {
        vm.prank(controllerA);
        uint256 id = obligations.propose(companyA, _requestId("cancel"), contractor, address(usd), 1e6);
        vm.prank(controllerA);
        obligations.approve(id);
        vm.prank(controllerA);
        obligations.cancel(id);

        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, _requestId("cancel"), contractor, 1e6);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));
        vm.prank(agentKeyA);
        vm.expectRevert(
            abi.encodeWithSelector(ObligationManager.InvalidStatus.selector, id, ObligationManager.Status.Cancelled)
        );
        moduleA.executePayment(approval, sig);
    }

    function test_payment_must_match_obligation_terms() public {
        // Approved obligation for 10. A validly signed approval for 15 is more than the remainder,
        // so it must fail on the obligation's remainder check, not on the signature. (A smaller
        // amount is no longer a mismatch: settlement is partial by design.)
        uint256 id = _obligationA(_requestId("terms"), contractor, 10e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, _requestId("terms"), contractor, 15e6);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(agentKeyA);
        vm.expectRevert(
            abi.encodeWithSelector(ObligationManager.SettlementExceedsRemainder.selector, 15e6, 10e6)
        );
        moduleA.executePayment(approval, sig);
    }

    function test_wrong_request_id_in_approval_reverts() public {
        uint256 id = _obligationA(_requestId("rid"), contractor, 5e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, _requestId("different"), contractor, 5e6);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(agentKeyA);
        vm.expectRevert(ObligationManager.RequestIdMismatch.selector);
        moduleA.executePayment(approval, sig);
    }
}

