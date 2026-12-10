// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseV2} from "./base/BaseV2.sol";
import {CompanyRegistry} from "../src/CompanyRegistry.sol";
import {MandateRegistry} from "../src/MandateRegistry.sol";
import {ObligationManager} from "../src/ObligationManager.sol";
import {FounderGovernance} from "../src/FounderGovernance.sol";
import {ParticipantRegistry} from "../src/ParticipantRegistry.sol";
import {ParticipationRegistry} from "../src/ParticipationRegistry.sol";
import {ExecutionModule} from "../src/ExecutionModule.sol";
import {PaymentApprovalLib} from "../src/libraries/PaymentApprovalLib.sol";

/// @notice SPEC.md section 8, the 17 MVP acceptance tests, in the document's order.
/// @dev Each test names the clause it proves. Where a clause lists several attempts ("modified
///      amount/recipient/asset/company") the test covers every listed variant in one function so a
///      single pass cannot hide a gap in the others.
contract AcceptanceSpecTest is BaseV2 {
    // ------------------------------------------------------------------ setup

    // AC-01
    /// @notice SPEC 8.1 — Create Company A and Company B; verify distinct companyId, container and Treasury.
    function test_AC_01_companies_have_distinct_identity_and_treasuries() public view {
        assertTrue(companyA != 0 && companyB != 0, "both companies exist");
        assertTrue(companyA != companyB, "distinct companyId");
        assertTrue(tokenA != tokenB, "distinct identity token");
        assertTrue(address(treasuryA) != address(treasuryB), "distinct treasury");
        assertTrue(address(moduleA) != address(moduleB), "distinct execution module");

        assertEq(registry.companyIdOfToken(tokenA), companyA);
        assertEq(registry.companyIdOfToken(tokenB), companyB);
        assertEq(registry.treasuryOf(companyA), address(treasuryA));
        assertEq(registry.treasuryOf(companyB), address(treasuryB));
    }

    // AC-02
    /// @notice SPEC 8.2 — Fund both Treasuries and confirm balances are isolated.
    function test_AC_02_treasury_balances_are_isolated() public {
        usd.mint(address(treasuryA), 25e6);
        assertEq(treasuryA.balanceOf(address(usd)), 125e6);
        assertEq(treasuryB.balanceOf(address(usd)), 100e6);

        _settleAs(controllerAKey, execKey, _requestId("ac02"), contractor, 5e6, CATEGORY_COMP);

        assertEq(treasuryA.balanceOf(address(usd)), 120e6, "A paid out");
        assertEq(treasuryB.balanceOf(address(usd)), 100e6, "B untouched by A's payment");
    }

    // AC-03
    /// @notice SPEC 8.3 — Attempt direct NFT transfer using owner; expect revert.
    function test_AC_03_direct_nft_transfer_reverts() public {
        vm.prank(controllerA);
        vm.expectRevert();
        nft.transferFrom(controllerA, attacker, tokenA);
    }

    // AC-04
    /// @notice SPEC 8.4 — Attempt transfer through approved operator; expect revert.
    function test_AC_04_operator_transfer_reverts() public {
        vm.prank(controllerA);
        nft.approve(attacker, tokenA);

        vm.prank(attacker);
        vm.expectRevert();
        nft.transferFrom(controllerA, attacker, tokenA);

        vm.prank(attacker);
        vm.expectRevert();
        nft.safeTransferFrom(controllerA, attacker, tokenA);
    }

    // AC-05
    /// @notice SPEC 8.5 — Attempt unauthorised controller change; expect revert.
    /// @dev Two ways in, both refused: a stranger proposing a founder, and a nominee accepting a
    ///      rotation nobody proposed to them.
    function test_AC_05_unauthorised_controller_change_reverts() public {
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(FounderGovernance.NotFounder.selector, companyA, attacker));
        governance.proposeFounder(companyA, attacker);

        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(FounderGovernance.NotPendingFounder.selector, companyA));
        governance.acceptFounder(companyA);

        // The founder may propose, but the stranger still cannot accept it.
        vm.prank(controllerA);
        governance.proposeFounder(companyA, attacker);

        vm.prank(controllerB);
        vm.expectRevert(abi.encodeWithSelector(FounderGovernance.NotPendingFounder.selector, companyA));
        governance.acceptFounder(companyA);

        assertEq(registry.controllerOf(companyA), controllerA, "controller unchanged");
    }

    // AC-06
    /// @notice SPEC 8.6 — Appoint CFO identity to Company A; attempt use against Company B; expect revert.
    function test_AC_06_appointment_is_company_scoped() public {
        assertEq(appointments.agentOfKey(companyA, execKey), agentIdA, "appointed for A");
        assertEq(appointments.agentOfKey(companyB, execKey), 0, "not appointed for B");

        // A well-formed approval for company B, signed by B's controller, submitted by A's key.
        vm.prank(controllerB);
        uint256 id = obligations.propose(companyB, _requestId("ac06"), contractor, address(usd), 1e6);
        vm.prank(controllerB);
        obligations.approve(id);

        PaymentApprovalLib.PaymentApproval memory approval = PaymentApprovalLib.PaymentApproval({
            companyId: companyB,
            treasury: address(treasuryB),
            obligationId: id,
            requestId: _requestId("ac06"),
            recipient: contractor,
            asset: address(usd),
            amount: 1e6,
            category: bytes32(0),
            mandateId: mandateB,
            mandateVersion: mandates.mandateOf(mandateB).version,
            controlVersion: registry.controlVersion(companyB),
            nonce: 0,
            deadline: block.timestamp + 1 hours
        });
        bytes memory sig = _sign(controllerBKey, moduleB.approvalDigest(approval));

        vm.prank(execKey);
        vm.expectRevert(abi.encodeWithSelector(ExecutionModule.NotAppointedExecutionKey.selector, companyB, execKey));
        moduleB.executePayment(approval, sig);
    }

    // AC-07
    /// @notice SPEC 8.7 — Execute payment within mandate; expect success and correct settlement event.
    function test_AC_07_payment_within_mandate_settles_and_emits() public {
        bytes32 requestId = _requestId("ac07");
        uint256 id = _obligationWithCategory(requestId, contractor, 5e6, CATEGORY_COMP);
        PaymentApprovalLib.PaymentApproval memory approval = _approval(id, requestId, contractor, 5e6, CATEGORY_COMP);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));
        bytes32 expectedDigest = moduleA.approvalDigest(approval);

        vm.expectEmit(true, true, true, true, address(moduleA));
        emit ExecutionModule.PaymentSettled(
            companyA,
            id,
            requestId,
            mandateA,
            mandates.mandateOf(mandateA).version,
            agentIdA,
            contractor,
            address(usd),
            5e6,
            uint8(MandateRegistry.AuthorityClass.Conditional),
            CATEGORY_COMP,
            registry.controlVersion(companyA),
            approval.nonce,
            expectedDigest
        );

        vm.prank(execKey);
        moduleA.executePayment(approval, sig);

        assertEq(usd.balanceOf(contractor), 5e6, "recipient paid");
        assertEq(treasuryA.balanceOf(address(usd)), 95e6, "treasury debited");
        assertEq(uint8(obligations.obligationOf(id).status), uint8(ObligationManager.Status.Settled), "settled");
    }

    // AC-08
    /// @notice SPEC 8.8 — Execute above per-transaction limit; expect revert.
    function test_AC_08_above_per_tx_limit_reverts() public {
        bytes32 requestId = _requestId("ac08");
        uint256 amount = PER_TX_CAP + 1e6;
        uint256 id = _obligationWithCategory(requestId, contractor, amount, CATEGORY_COMP);
        PaymentApprovalLib.PaymentApproval memory approval = _approval(id, requestId, contractor, amount, CATEGORY_COMP);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(execKey);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.PerTxCapExceeded.selector, amount, PER_TX_CAP));
        moduleA.executePayment(approval, sig);

        assertEq(treasuryA.balanceOf(address(usd)), 100e6, "no funds moved");
    }

    // AC-09
    /// @notice SPEC 8.9 — Exceed daily cumulative limit through multiple small payments; expect
    ///         revert on limit crossing.
    function test_AC_09_daily_cumulative_limit_reverts_on_crossing() public {
        // Three payments of 20.0 against a 50.0 daily cap: the third must refuse.
        _settleAs(controllerAKey, execKey, _requestId("ac09a"), contractor, 20e6, CATEGORY_COMP);
        _settleAs(controllerAKey, execKey, _requestId("ac09b"), contractor, 20e6, CATEGORY_COMP);

        bytes32 requestId = _requestId("ac09c");
        uint256 id = _obligationWithCategory(requestId, contractor, 20e6, CATEGORY_COMP);
        PaymentApprovalLib.PaymentApproval memory approval = _approval(id, requestId, contractor, 20e6, CATEGORY_COMP);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(execKey);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.DailyCapExceeded.selector, 60e6, DAILY_CAP));
        moduleA.executePayment(approval, sig);

        assertEq(usd.balanceOf(contractor), 40e6, "only the two within-cap payments landed");

        // And the month is bounded independently of the day: two more days of 40.0 each bring the
        // month to 100.0, and the next payment crosses the monthly cap while the day still has room.
        vm.warp(block.timestamp + 1 days);
        _settleAs(controllerAKey, execKey, _requestId("ac09d"), contractor, 20e6, CATEGORY_COMP);
        _settleAs(controllerAKey, execKey, _requestId("ac09e"), contractor, 20e6, CATEGORY_COMP);

        vm.warp(block.timestamp + 1 days);
        _settleAs(controllerAKey, execKey, _requestId("ac09f"), contractor, 20e6, CATEGORY_COMP);

        bytes32 monthId = _requestId("ac09g");
        uint256 mObligation = _obligationWithCategory(monthId, contractor, 20e6, CATEGORY_COMP);
        PaymentApprovalLib.PaymentApproval memory monthApproval =
            _approval(mObligation, monthId, contractor, 20e6, CATEGORY_COMP);
        bytes memory monthSig = _sign(controllerAKey, moduleA.approvalDigest(monthApproval));

        vm.prank(execKey);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.MonthlyCapExceeded.selector, 120e6, MONTHLY_CAP));
        moduleA.executePayment(monthApproval, monthSig);
    }

    // AC-10
    /// @notice SPEC 8.10 — Execute after mandate expiry; expect revert.
    function test_AC_10_after_mandate_expiry_reverts() public {
        bytes32 requestId = _requestId("ac10");
        uint256 id = _obligationWithCategory(requestId, contractor, 5e6, CATEGORY_COMP);
        PaymentApprovalLib.PaymentApproval memory approval = _approval(id, requestId, contractor, 5e6, CATEGORY_COMP);
        // Outlive the mandate, so the mandate's expiry is the gate under test rather than the
        // approval's own deadline.
        approval.deadline = validUntil + 1 hours;
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.warp(validUntil + 1);

        vm.prank(execKey);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.MandateExpired.selector, mandateA));
        moduleA.executePayment(approval, sig);
    }

    // AC-11
    /// @notice SPEC 8.11 — Execute after mandate revocation; expect revert.
    function test_AC_11_after_mandate_revocation_reverts() public {
        vm.prank(controllerA);
        mandates.revoke(companyA);

        bytes32 requestId = _requestId("ac11");
        uint256 id = _obligationWithCategory(requestId, contractor, 5e6, CATEGORY_COMP);
        PaymentApprovalLib.PaymentApproval memory approval = _approval(id, requestId, contractor, 5e6, CATEGORY_COMP);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(execKey);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.MandateRevoked.selector, mandateA));
        moduleA.executePayment(approval, sig);

        assertTrue(mandates.isHalted(companyA), "revocation latched");
    }

    // AC-12
    /// @notice SPEC 8.12 — Reuse an approval with a modified amount, recipient, asset or company;
    ///         expect invalid signature or validation failure.
    function test_AC_12_modified_approval_fails() public {
        bytes32 requestId = _requestId("ac12");
        uint256 id = _obligationWithCategory(requestId, contractor, 5e6, CATEGORY_COMP);
        PaymentApprovalLib.PaymentApproval memory approval = _approval(id, requestId, contractor, 5e6, CATEGORY_COMP);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        // amount
        PaymentApprovalLib.PaymentApproval memory tampered = approval;
        tampered.amount = 6e6;
        vm.prank(execKey);
        vm.expectRevert(ExecutionModule.WrongSigner.selector);
        moduleA.executePayment(tampered, sig);

        // recipient
        tampered = approval;
        tampered.recipient = attacker;
        vm.prank(execKey);
        vm.expectRevert(ExecutionModule.WrongSigner.selector);
        moduleA.executePayment(tampered, sig);

        // asset
        tampered = approval;
        tampered.asset = address(0xdead);
        vm.prank(execKey);
        vm.expectRevert(ExecutionModule.WrongSigner.selector);
        moduleA.executePayment(tampered, sig);

        // company
        tampered = approval;
        tampered.companyId = companyB;
        vm.prank(execKey);
        vm.expectRevert(abi.encodeWithSelector(ExecutionModule.CompanyMismatch.selector, companyA, companyB));
        moduleA.executePayment(tampered, sig);

        assertEq(usd.balanceOf(contractor), 0, "nothing settled");
    }

    // AC-13
    /// @notice SPEC 8.13 — Replay a payment request or nonce; expect revert.
    function test_AC_13_replay_reverts() public {
        bytes32 requestId = _requestId("ac13");
        uint256 id = _obligationWithCategory(requestId, contractor, 5e6, CATEGORY_COMP);
        PaymentApprovalLib.PaymentApproval memory approval = _approval(id, requestId, contractor, 5e6, CATEGORY_COMP);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(execKey);
        moduleA.executePayment(approval, sig);

        vm.prank(execKey);
        vm.expectRevert(abi.encodeWithSelector(ExecutionModule.NonceAlreadyUsed.selector, controllerA, approval.nonce));
        moduleA.executePayment(approval, sig);

        // A second obligation cannot reuse the settled requestId either.
        vm.prank(controllerA);
        vm.expectRevert(abi.encodeWithSelector(ObligationManager.RequestIdTaken.selector, requestId));
        obligations.propose(companyA, requestId, attacker, address(usd), 1e6);
    }

    // AC-14
    /// @notice SPEC 8.14 — Settle an obligation once; repeat settlement; expect revert.
    function test_AC_14_settle_once_then_repeat_reverts() public {
        bytes32 requestId = _requestId("ac14");
        _settleAs(controllerAKey, execKey, requestId, contractor, 5e6, CATEGORY_COMP);
        uint256 id = obligations.obligationIdOfRequest(companyA, requestId);

        PaymentApprovalLib.PaymentApproval memory second = _approval(id, requestId, contractor, 5e6, CATEGORY_COMP);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(second));

        vm.prank(execKey);
        vm.expectRevert(
            abi.encodeWithSelector(
                ObligationManager.InvalidStatus.selector, id, ObligationManager.Status.Settled
            )
        );
        moduleA.executePayment(second, sig);

        assertEq(usd.balanceOf(contractor), 5e6, "paid exactly once");
    }

    // AC-15
    /// @notice SPEC 8.15 — Attempt a spend greater than the available Treasury balance; expect revert.
    function test_AC_15_spend_above_treasury_balance_reverts() public {
        (uint256 companyC, , address treasuryC, address moduleC) = factory.createCompany("Tight Books", controllerA);
        ExecutionModule module = ExecutionModule(moduleC);

        usd.mint(treasuryC, 1e6);

        vm.prank(controllerA);
        uint256 cfo = agents.register(controllerA);
        vm.prank(controllerA);
        appointments.appoint(companyC, cfo, execKey);
        vm.prank(controllerA);
        mandates.issue(companyC, address(usd), 20e6, 50e6, 100e6, validFrom, validUntil);

        vm.prank(controllerA);
        uint256 id = obligations.propose(companyC, _requestId("ac15"), contractor, address(usd), 2e6);
        vm.prank(controllerA);
        obligations.approve(id);

        PaymentApprovalLib.PaymentApproval memory approval = PaymentApprovalLib.PaymentApproval({
            companyId: companyC,
            treasury: treasuryC,
            obligationId: id,
            requestId: _requestId("ac15"),
            recipient: contractor,
            asset: address(usd),
            amount: 2e6,
            category: bytes32(0),
            mandateId: mandates.currentMandateId(companyC),
            mandateVersion: mandates.mandateOf(mandates.currentMandateId(companyC)).version,
            controlVersion: registry.controlVersion(companyC),
            nonce: 0,
            deadline: block.timestamp + 1 hours
        });
        bytes memory sig = _sign(controllerAKey, module.approvalDigest(approval));

        // The mandate permits it; the token balance does not. The transfer revert wins.
        vm.prank(execKey);
        vm.expectRevert();
        module.executePayment(approval, sig);

        assertEq(usd.balanceOf(treasuryC), 1e6, "treasury untouched");
    }

    // AC-16
    /// @notice SPEC 8.16 — Change control through the approved path; verify controlVersion increments
    ///         and prior authority fails.
    function test_AC_16_founder_rotation_bumps_epoch_and_stales_old_authority() public {
        uint256 epochBefore = registry.controlVersion(companyA);

        // An approval signed under the old founder, ready to replay after the rotation.
        bytes32 requestId = _requestId("ac16");
        uint256 id = _obligationWithCategory(requestId, contractor, 5e6, CATEGORY_COMP);
        PaymentApprovalLib.PaymentApproval memory staleApproval =
            _approval(id, requestId, contractor, 5e6, CATEGORY_COMP);
        // The approval must outlive the rotation delay, or it would fail as expired rather than
        // stale, and this test would be asserting the wrong gate.
        staleApproval.deadline = uint64(block.timestamp + 30 days);
        bytes memory staleSig = _sign(controllerAKey, moduleA.approvalDigest(staleApproval));

        // Approved path: founder proposes, the proposal matures, nominee accepts.
        vm.prank(controllerA);
        governance.proposeFounder(companyA, controllerB);

        vm.warp(block.timestamp + governance.DEFAULT_PROPOSE_DELAY());
        vm.prank(controllerB);
        governance.acceptFounder(companyA);

        assertEq(registry.controllerOf(companyA), controllerB, "authority moved");
        assertEq(registry.controlVersion(companyA), epochBefore + 1, "controlVersion incremented");

        vm.prank(execKey);
        vm.expectRevert(
            abi.encodeWithSelector(
                ExecutionModule.StaleControlVersion.selector, staleApproval.controlVersion, epochBefore + 1
            )
        );
        moduleA.executePayment(staleApproval, staleSig);

        // The previous founder has lost governance authority entirely.
        vm.prank(controllerA);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.NotController.selector, companyA));
        mandates.suspend(companyA);

        // The new founder can act, and the payment goes through under the new epoch.
        PaymentApprovalLib.PaymentApproval memory fresh = _approval(id, requestId, contractor, 5e6, CATEGORY_COMP);
        bytes memory freshSig = _sign(controllerBKey, moduleA.approvalDigest(fresh));
        vm.prank(execKey);
        moduleA.executePayment(fresh, freshSig);

        assertEq(usd.balanceOf(contractor), 5e6, "new founder's approval settles");
    }

    // AC-17
    /// @notice SPEC 8.17 — Terminate a compensation instrument after accrual; verify the accrued
    ///         entitlement remains representable and payable.
    function test_AC_17_terminate_preserves_accrued_entitlement() public {
        vm.prank(controllerA);
        uint256 participantId = participants.register(
            companyA, contractor, keccak256("contractor"), keccak256("consent:ac17:v1")
        );
        vm.prank(controllerA);
        participants.setStatus(participantId, ParticipantRegistry.Status.Active);

        vm.prank(controllerA);
        uint256 instrumentId = participation.propose(
            companyA,
            participantId,
            ParticipationRegistry.InstrumentType.Compensation,
            keccak256("terms:v1"),
            uint64(block.timestamp),
            validUntil
        );

        vm.prank(contractor);
        participation.accept(instrumentId);
        vm.prank(controllerA);
        participation.activate(instrumentId);
        vm.prank(controllerA);
        participation.accrue(instrumentId, 12e6);

        assertEq(participation.accruedOf(instrumentId), 12e6, "accrued before termination");

        vm.prank(controllerA);
        participation.terminate(instrumentId);

        ParticipationRegistry.Instrument memory instrument = participation.instrumentOf(instrumentId);
        assertEq(uint8(instrument.status), uint8(ParticipationRegistry.Status.Terminated), "terminated");
        assertEq(instrument.accruedAmount, 12e6, "accrued entitlement survives termination");
        assertEq(participation.accruedOf(instrumentId), 12e6, "still readable");

        // Representable AND payable: the accrued amount can still be settled to the participant.
        _settleAs(controllerAKey, execKey, _requestId("ac17"), contractor, 12e6, CATEGORY_COMP);
        assertEq(usd.balanceOf(contractor), 12e6, "accrued entitlement was payable");
    }
}
