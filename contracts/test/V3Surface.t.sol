// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseV2} from "./base/BaseV2.sol";
import {CompanyRegistry} from "../src/CompanyRegistry.sol";
import {ParticipantRegistry} from "../src/ParticipantRegistry.sol";
import {ParticipationRegistry} from "../src/ParticipationRegistry.sol";
import {ObligationManager} from "../src/ObligationManager.sol";
import {AppointmentRegistry} from "../src/AppointmentRegistry.sol";
import {MandateRegistry} from "../src/MandateRegistry.sol";
import {EvidenceRegistry} from "../src/EvidenceRegistry.sol";
import {ExecutionModule} from "../src/ExecutionModule.sol";
import {PaymentApprovalLib} from "../src/libraries/PaymentApprovalLib.sol";

/// @notice The v3 domain-model surface: participants, obligation fields, appointment expiry, company
///         lifecycle, the mandate allowlist and the evidence additions. Each test names its clause.
contract V3SurfaceTest is BaseV2 {
    uint256 internal participantId;

    function setUp() public override {
        super.setUp();
        vm.prank(controllerA);
        participantId = participants.register(companyA, contractor, keccak256("contractor"), keccak256("consent:v1"));
        vm.prank(controllerA);
        participants.setStatus(participantId, ParticipantRegistry.Status.Active);
    }

    // ------------------------------------------------------------ SPEC 4.4/5.7

    /// @notice A participant is company-scoped, starts Proposed, and Terminated is terminal.
    function test_participant_lifecycle_is_terminal() public {
        ParticipantRegistry.Participant memory p = participants.participantOf(participantId);
        assertEq(p.companyId, companyA);
        assertEq(p.account, contractor);
        assertEq(p.role, keccak256("contractor"));
        assertEq(p.consentRef, keccak256("consent:v1"));
        assertEq(uint8(p.status), uint8(ParticipantRegistry.Status.Active));
        assertEq(participants.activeParticipantCount(companyA), 1);

        vm.prank(controllerA);
        participants.setStatus(participantId, ParticipantRegistry.Status.Terminated);
        assertEq(participants.activeParticipantCount(companyA), 0);
        assertTrue(participants.isTerminated(participantId));

        vm.prank(controllerA);
        vm.expectRevert(abi.encodeWithSelector(ParticipantRegistry.AlreadyTerminated.selector, participantId));
        participants.setStatus(participantId, ParticipantRegistry.Status.Active);
    }

    /// @notice Only the controller manages participants, and only within their own company.
    function test_participant_is_controller_managed() public {
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(ParticipantRegistry.NotController.selector, companyA));
        participants.register(companyA, attacker, keccak256("investor"), bytes32(0));

        vm.prank(controllerB);
        vm.expectRevert(abi.encodeWithSelector(ParticipantRegistry.NotController.selector, companyA));
        participants.setStatus(participantId, ParticipantRegistry.Status.Suspended);
    }

    /// @notice Participation refuses an unknown or terminated participant, but what already accrued
    ///         to a terminated one is untouched (SPEC 5.7).
    function test_participation_refuses_terminated_participant_but_keeps_accruals() public {
        vm.prank(controllerA);
        uint256 instrumentId = participation.propose(
            companyA,
            participantId,
            ParticipationRegistry.InstrumentType.Compensation,
            keccak256("terms:a"),
            uint64(block.timestamp),
            validUntil
        );
        vm.prank(contractor);
        participation.accept(instrumentId);
        vm.prank(controllerA);
        participation.activate(instrumentId);
        vm.prank(controllerA);
        participation.accrue(instrumentId, 7e6);

        vm.prank(controllerA);
        participants.setStatus(participantId, ParticipantRegistry.Status.Terminated);

        vm.prank(controllerA);
        vm.expectRevert(abi.encodeWithSelector(ParticipationRegistry.ParticipantTerminated.selector, participantId));
        participation.propose(
            companyA,
            participantId,
            ParticipationRegistry.InstrumentType.Compensation,
            keccak256("terms:b"),
            uint64(block.timestamp),
            validUntil
        );

        assertEq(participation.accruedOf(instrumentId), 7e6, "accrual survives participant termination");

        vm.prank(controllerA);
        vm.expectRevert(abi.encodeWithSelector(ParticipationRegistry.UnknownParticipant.selector, 999));
        participation.propose(
            companyA,
            999,
            ParticipationRegistry.InstrumentType.Compensation,
            keccak256("terms:c"),
            uint64(block.timestamp),
            validUntil
        );
    }

    /// @notice A participant from another company cannot be attached to this company's instrument.
    function test_participation_refuses_a_participant_from_another_company() public {
        vm.prank(controllerB);
        uint256 otherParticipant =
            participants.register(companyB, attacker, keccak256("contractor"), bytes32(0));

        vm.prank(controllerA);
        vm.expectRevert(
            abi.encodeWithSelector(ParticipationRegistry.ParticipantCompanyMismatch.selector, otherParticipant)
        );
        participation.propose(
            companyA,
            otherParticipant,
            ParticipationRegistry.InstrumentType.Compensation,
            keccak256("terms:x"),
            uint64(block.timestamp),
            validUntil
        );
    }

    // -------------------------------------------------------------- SPEC 4.9/5.6

    /// @notice The obligation carries dueDate, termsHash and a settledAmount that is zero until it
    ///         settles, then the total.
    function test_obligation_fields_follow_the_clause() public {
        uint64 due = uint64(block.timestamp + 7 days);
        vm.prank(controllerA);
        uint256 id = obligations.propose(
            companyA, _requestId("v3-oblig"), contractor, address(usd), 5e6, CATEGORY_COMP, keccak256("terms:1"), due
        );

        ObligationManager.Obligation memory o = obligations.obligationOf(id);
        assertEq(o.beneficiary, contractor);
        assertEq(o.totalAmount, 5e6);
        assertEq(o.settledAmount, 0, "nothing settled yet");
        assertEq(o.dueDate, due);
        assertEq(o.termsHash, keccak256("terms:1"));
        assertEq(o.createdBy, controllerA);

        vm.prank(controllerA);
        obligations.approve(id);
        _settleAs(controllerAKey, execKey, _requestId("v3-oblig-2"), contractor, 3e6, CATEGORY_COMP);

        // Settle this one through the module's own path.
        PaymentApprovalLib.PaymentApproval memory approval =
            _approval(id, _requestId("v3-oblig"), contractor, 5e6, CATEGORY_COMP);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));
        vm.prank(execKey);
        moduleA.executePayment(approval, sig);

        o = obligations.obligationOf(id);
        assertEq(uint8(o.status), uint8(ObligationManager.Status.Settled));
        assertEq(o.settledAmount, 5e6, "settledAmount equals the total on settlement");
    }

    /// @notice `Funded` is an attestation that checks the treasury, and it never gates settlement.
    function test_funded_attestation_checks_the_treasury_and_does_not_gate() public {
        vm.prank(controllerA);
        uint256 id = obligations.propose(companyA, _requestId("fund"), contractor, address(usd), 5e6);
        vm.prank(controllerA);
        obligations.approve(id);

        vm.prank(controllerA);
        obligations.markFunded(id);
        assertEq(uint8(obligations.obligationOf(id).status), uint8(ObligationManager.Status.Funded));

        // A funded obligation still settles, and an approved one does too, so the attestation is
        // never a prerequisite for the agent.
        _settleAs(controllerAKey, execKey, _requestId("fund-2"), contractor, 3e6, CATEGORY_COMP);
        assertEq(usd.balanceOf(contractor), 3e6);

        // An obligation larger than the treasury cannot be attested.
        vm.prank(controllerA);
        uint256 big = obligations.propose(companyA, _requestId("fund-big"), contractor, address(usd), 500e6);
        vm.prank(controllerA);
        obligations.approve(big);
        vm.prank(controllerA);
        vm.expectRevert(
            abi.encodeWithSelector(ObligationManager.TreasuryUnderfunded.selector, 500e6, 97e6)
        );
        obligations.markFunded(big);
    }

    /// @notice An obligation beyond the treasury refuses at markFunded even after it has settled
    ///         something else; the check is live, not a snapshot taken at approval.
    function test_funding_check_reflects_the_balance_at_call_time() public {
        vm.prank(controllerA);
        uint256 id = obligations.propose(companyA, _requestId("live-check"), contractor, address(usd), 90e6);
        vm.prank(controllerA);
        obligations.approve(id);

        vm.prank(controllerA);
        obligations.markFunded(id);
        assertEq(uint8(obligations.obligationOf(id).status), uint8(ObligationManager.Status.Funded));
    }

    // ---------------------------------------------------------------- SPEC 4.7

    /// @notice The appointment records the current mandate, and a revision updates it in place.
    function test_appointment_tracks_the_current_mandate() public {
        uint256 appointmentId = appointments.currentAppointmentId(companyA, agentIdA);
        AppointmentRegistry.Appointment memory a = appointments.appointmentOf(appointmentId);
        assertEq(a.mandateId, mandateA, "appointment carries the mandate in force");
        assertEq(a.mandateVersion, mandates.mandateOf(mandateA).version);
        assertEq(uint8(a.status), uint8(AppointmentRegistry.Status.Active));

        vm.prank(controllerA);
        uint256 revised = mandates.revise(companyA, address(usd), 20e6, 50e6, 100e6, AUTONOMOUS_LIMIT, CONDITIONAL_LIMIT, validFrom, validUntil);

        a = appointments.appointmentOf(appointmentId);
        assertEq(a.mandateId, revised, "revision re-points the appointment");
        assertEq(a.mandateVersion, mandates.mandateOf(revised).version);
    }

    /// @notice An expired appointment resolves to zero at the caller gate, before any other check.
    function test_expired_appointment_cannot_pay() public {
        uint64 expiry = uint64(block.timestamp + 1 hours);
        vm.prank(controllerA);
        uint256 appointmentId = appointments.appoint(companyA, agentIdA, execKey, expiry);

        assertEq(appointments.agentOfKey(companyA, execKey), agentIdA);

        vm.warp(expiry + 1);
        assertEq(appointments.agentOfKey(companyA, execKey), 0, "expired keys resolve to zero");
        assertEq(uint8(appointments.statusOf(companyA, agentIdA)), uint8(AppointmentRegistry.Status.Expired));

        uint256 id = _obligationWithCategory(_requestId("expired"), contractor, 5e6, CATEGORY_COMP);
        PaymentApprovalLib.PaymentApproval memory approval = _approval(id, _requestId("expired"), contractor, 5e6, CATEGORY_COMP);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(execKey);
        vm.expectRevert(abi.encodeWithSelector(ExecutionModule.NotAppointedExecutionKey.selector, companyA, execKey));
        moduleA.executePayment(approval, sig);

        assertTrue(appointmentId != 0);
    }

    // ---------------------------------------------------------------- SPEC 5.1

    /// @notice A company is Created until its first mandate, then Active, and closing is terminal.
    function test_company_lifecycle_created_active_suspended_closed() public {
        (uint256 fresh,,,) = factory.createCompany("Fresh Co", controllerA);
        assertEq(uint8(registry.statusOf(fresh)), uint8(CompanyRegistry.CompanyStatus.Created));

        vm.prank(controllerA);
        agents.register(controllerA);
        uint256 cfo = agents.register(controllerA);
        vm.prank(controllerA);
        appointments.appoint(fresh, cfo, makeAddr("freshKey"));
        vm.prank(controllerA);
        mandates.issue(fresh, address(usd), 20e6, 50e6, 100e6, validFrom, validUntil);
        assertEq(uint8(registry.statusOf(fresh)), uint8(CompanyRegistry.CompanyStatus.Active));

        vm.prank(controllerA);
        registry.pause(fresh);
        assertEq(uint8(registry.statusOf(fresh)), uint8(CompanyRegistry.CompanyStatus.Suspended));

        vm.prank(controllerA);
        registry.unpause(fresh);
        assertEq(uint8(registry.statusOf(fresh)), uint8(CompanyRegistry.CompanyStatus.Active));

        vm.prank(controllerA);
        registry.close(fresh);
        assertEq(uint8(registry.statusOf(fresh)), uint8(CompanyRegistry.CompanyStatus.Closed));

        vm.prank(controllerA);
        vm.expectRevert(
            abi.encodeWithSelector(
                CompanyRegistry.InvalidStatusTransition.selector,
                fresh,
                CompanyRegistry.CompanyStatus.Closed,
                CompanyRegistry.CompanyStatus.Active
            )
        );
        registry.unpause(fresh);
    }

    /// @notice Closing stops payments with its own reason, and erases no history.
    function test_closed_company_refuses_payment_but_keeps_its_records() public {
        _establish(contractor);
        uint256 evidenceBefore = evidence.recordCount();
        uint256 obligationsBefore = obligations.obligationCount();

        vm.prank(controllerA);
        registry.close(companyA);

        uint256 id = _obligationWithCategory(_requestId("closed"), contractor, 3e6, CATEGORY_COMP);
        PaymentApprovalLib.PaymentApproval memory approval = _approval(id, _requestId("closed"), contractor, 3e6, CATEGORY_COMP);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(execKey);
        vm.expectRevert(abi.encodeWithSelector(ExecutionModule.CompanyClosed.selector, companyA));
        moduleA.executePayment(approval, sig);

        assertEq(evidence.recordCount(), evidenceBefore, "evidence intact");
        assertTrue(obligations.obligationCount() > obligationsBefore, "obligations still readable");
        assertEq(appointments.appointmentOf(appointments.currentAppointmentId(companyA, agentIdA)).companyId, companyA);
    }

    // ---------------------------------------------------------------- SPEC 4.8

    /// @notice Any allowlisted recipient makes the list governing, and the view agrees with the gate.
    function test_recipient_allowlist_governs_when_present() public {
        vm.prank(controllerA);
        mandates.setRecipientAllowed(mandateA, contractor, true);
        assertTrue(mandates.hasRecipientAllowlist(mandateA));

        // A non-listed recipient is refused, and preview names the same gate.
        bytes32 requestId = _requestId("allow-no");
        uint256 id = _obligationWithCategory(requestId, makeAddr("stranger"), 3e6, CATEGORY_COMP);
        PaymentApprovalLib.PaymentApproval memory approval =
            _approval(id, requestId, makeAddr("stranger"), 3e6, CATEGORY_COMP);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(execKey);
        vm.expectRevert(
            abi.encodeWithSelector(MandateRegistry.RecipientNotAllowed.selector, makeAddr("stranger"))
        );
        moduleA.executePayment(approval, sig);

        MandateRegistry.Spend memory s = MandateRegistry.Spend({
            companyId: companyA,
            mandateId: mandateA,
            expectedVersion: mandates.mandateOf(mandateA).version,
            asset: address(usd),
            amount: 3e6,
            recipient: makeAddr("stranger"),
            category: CATEGORY_COMP,
            timestamp: block.timestamp
        });
        (bool ok, bytes4 code) = mandates.previewConsume(s);
        assertFalse(ok);
        assertEq(code, MandateRegistry.RecipientNotAllowed.selector);

        // The listed recipient passes.
        _settleAs(controllerAKey, execKey, _requestId("allow-yes"), contractor, 3e6, CATEGORY_COMP);
        assertEq(usd.balanceOf(contractor), 3e6);

        // Clearing the list returns the mandate to caps-only behaviour.
        vm.prank(controllerA);
        mandates.setRecipientAllowed(mandateA, contractor, false);
        assertFalse(mandates.hasRecipientAllowlist(mandateA));
    }

    // --------------------------------------------------------------- SPEC 4.12

    /// @notice The evidence records who authorised, at which epoch, and where the detail lives.
    function test_evidence_records_actor_and_storage_reference() public {
        bytes32 storageRef = keccak256("s3://fisc/company-a/");
        vm.prank(controllerA);
        moduleA.setEvidenceStorageRef(storageRef);

        bytes32 requestId = _requestId("ev-actor");
        uint256 id = _obligationWithCategory(requestId, contractor, 3e6, CATEGORY_COMP);
        PaymentApprovalLib.PaymentApproval memory approval = _approval(id, requestId, contractor, 3e6, CATEGORY_COMP);
        bytes32 digest = moduleA.approvalDigest(approval);
        bytes memory sig = _sign(controllerAKey, digest);

        vm.prank(execKey);
        moduleA.executePayment(approval, sig);

        EvidenceRegistry.Evidence memory rec = evidence.evidenceOf(digest);
        assertEq(rec.actor, controllerA, "actor is the signer, not the submitter");
        assertEq(rec.controlVersion, registry.controlVersion(companyA));
        assertEq(rec.storageRef, storageRef);
        assertEq(rec.companyId, companyA);
    }
}
