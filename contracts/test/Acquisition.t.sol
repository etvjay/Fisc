// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Vm} from "forge-std/Vm.sol";

import {BaseTest} from "./base/BaseTest.sol";
import {FounderGovernance} from "../src/FounderGovernance.sol";
import {AcquisitionManager} from "../src/AcquisitionManager.sol";
import {AppointmentRegistry} from "../src/AppointmentRegistry.sol";
import {MandateRegistry} from "../src/MandateRegistry.sol";
import {ObligationManager} from "../src/ObligationManager.sol";
import {ExecutionModule} from "../src/ExecutionModule.sol";
import {PaymentApprovalLib} from "../src/libraries/PaymentApprovalLib.sol";

/// @notice The acquisition / change-of-control workflow, and the one security invariant out of the
///         sixteen that cannot hold without it: a control change requires the company's approved
///         transition path.
///
///         Each test states the property it pins, because the module is mostly orchestration and an
///         orchestration test that only walks the happy path proves nothing about authority.
contract AcquisitionTest is BaseTest {
    AcquisitionManager.Phase internal constant PROPOSED = AcquisitionManager.Phase.Proposed;
    AcquisitionManager.Phase internal constant COMPLETED = AcquisitionManager.Phase.Completed;

    uint256 internal buyerKey = 0xB0B5;
    address internal buyer;
    bytes32 internal termsHash = keccak256("terms:v1");
    uint256 internal proposalId;

    function setUp() public override {
        super.setUp();
        buyer = vm.addr(buyerKey);
    }

    // ------------------------------------------------------------------ invariants

    /// @notice An acquisition cannot complete without the company's governance approval. Skipping
    ///         `approve` leaves every later step unreachable, and the handshake alone is not enough.
    function test_acquisition_cannot_complete_without_governance_approval() public {
        proposalId = _propose();

        // No approval: consideration, reconciliation and freeze are all out of phase.
        vm.prank(controllerA);
        vm.expectRevert(
            abi.encodeWithSelector(
                AcquisitionManager.InvalidPhase.selector, proposalId, AcquisitionManager.Phase.Approved, PROPOSED
            )
        );
        acquisition.recordConsideration(companyA, address(usd), 50e6, true, keccak256("funding"));

        // A handover executed outside the approved record still cannot be completed by the manager.
        _handover(buyer);
        assertEq(registry.controllerOf(companyA), buyer, "handover happened");

        vm.expectRevert(
            abi.encodeWithSelector(
                AcquisitionManager.InvalidPhase.selector, proposalId, AcquisitionManager.Phase.Reconciled, PROPOSED
            )
        );
        acquisition.complete(companyA);
    }

    /// @notice Control transfer bumps `controlVersion`, and an approval signed before it fails after.
    function test_transfer_bumps_control_version_and_stales_the_previous_approval() public {
        uint256 obligationId = _obligationA(_requestId("pre-transfer"), contractor, 5e6);
        uint256 epochBefore = registry.controlVersion(companyA);

        PaymentApprovalLib.PaymentApproval memory signedBefore =
            _approval(obligationId, _requestId("pre-transfer"), contractor, 5e6, mandateA, epochBefore);
        bytes memory sigBefore = _sign(controllerAKey, moduleA.approvalDigest(signedBefore));

        proposalId = _propose();
        _approveAndConsider(obligationId);
        vm.prank(controllerA);
        acquisition.reconcile(companyA);

        uint256 epochAtHandover = registry.controlVersion(companyA);
        _handover(buyer);

        assertEq(registry.controlVersion(companyA), epochAtHandover + 1, "control version bumped by the handover");
        assertGt(registry.controlVersion(companyA), epochBefore, "strictly newer epoch");

        uint256 epochAfter = registry.controlVersion(companyA);
        vm.prank(agentKeyA);
        vm.expectRevert(abi.encodeWithSelector(ExecutionModule.StaleControlVersion.selector, epochBefore, epochAfter));
        moduleA.executePayment(signedBefore, sigBefore);
    }

    /// @notice The previous controller cannot move funds after transfer: its signature no longer
    ///         binds the company, even under a freshly built approval at the new epoch.
    function test_previous_controller_cannot_move_funds_after_transfer() public {
        uint256 obligationId = _obligationA(_requestId("post-transfer"), contractor, 5e6);

        // No revocation here on purpose: the appointment is still live, so the only thing between
        // the seller and the treasury is the control epoch and the controller binding itself.
        proposalId = _propose();
        _approveAndConsider(obligationId);
        vm.prank(controllerA);
        acquisition.reconcile(companyA);
        _handover(buyer);

        PaymentApprovalLib.PaymentApproval memory freshApproval = _approval(
            obligationId, _requestId("post-transfer"), contractor, 5e6, mandateA, registry.controlVersion(companyA)
        );
        bytes memory sellerSig = _sign(controllerAKey, moduleA.approvalDigest(freshApproval));

        vm.prank(agentKeyA);
        vm.expectRevert(ExecutionModule.WrongSigner.selector);
        moduleA.executePayment(freshApproval, sellerSig);

        assertEq(registry.controllerOf(companyA), buyer, "buyer governs");
        assertEq(nft.ownerOf(tokenA), controllerA, "the identity token never moves: it is soulbound");
    }

    /// @notice Every execution key appointed by the previous controller is dead at the handover, so a
    ///         surviving mandate cannot be exercised by it. This is the rotation gate.
    function test_old_execution_key_cannot_spend_after_rotation() public {
        uint256 obligationId = _obligationA(_requestId("old-key"), contractor, 5e6);

        _acquisitionThroughFreeze(obligationId);
        _handover(buyer);
        _recharter();

        PaymentApprovalLib.PaymentApproval memory approval = _approval(
            obligationId, _requestId("old-key"), contractor, 5e6, mandateA, registry.controlVersion(companyA)
        );
        bytes memory buyerSig = _sign(controllerBKey, moduleA.approvalDigest(approval));

        vm.prank(agentKeyA);
        vm.expectRevert(abi.encodeWithSelector(ExecutionModule.NotAppointedExecutionKey.selector, companyA, agentKeyA));
        moduleA.executePayment(approval, buyerSig);
    }

    /// @notice A revoked proposal can be neither approved nor executed.
    function test_revoked_proposal_cannot_be_approved_or_executed() public {
        proposalId = _propose();

        vm.prank(controllerA);
        acquisition.cancel(companyA);

        assertEq(uint256(acquisition.phaseOf(proposalId)), uint256(AcquisitionManager.Phase.Cancelled));

        vm.prank(controllerA);
        vm.expectRevert(abi.encodeWithSelector(AcquisitionManager.NoLiveProposal.selector, companyA));
        acquisition.approve(companyA);

        vm.expectRevert(abi.encodeWithSelector(AcquisitionManager.NoLiveProposal.selector, companyA));
        acquisition.complete(companyA);

        // Rejection is the same terminal state, and it frees the company for a later proposal.
        proposalId = _propose();
        vm.prank(controllerA);
        acquisition.reject(companyA);
        assertEq(uint256(acquisition.phaseOf(proposalId)), uint256(AcquisitionManager.Phase.Rejected));
    }

    /// @notice An expired proposal can be neither approved nor executed, and it stops blocking the
    ///         company once it is recorded as expired.
    function test_expired_proposal_cannot_be_approved_or_executed() public {
        uint64 expiry = uint64(block.timestamp + 1 days);
        vm.prank(controllerA);
        proposalId = acquisition.propose(companyA, buyer, address(usd), 50e6, termsHash, expiry);

        vm.warp(expiry + 1);

        vm.prank(controllerA);
        vm.expectRevert(abi.encodeWithSelector(AcquisitionManager.ProposalExpired.selector, proposalId, expiry));
        acquisition.approve(companyA);

        assertEq(uint256(acquisition.phaseOf(proposalId)), uint256(AcquisitionManager.Phase.Expired));

        // Expiry is recorded by anyone, because it only writes what is already true.
        acquisition.expire(companyA);
        assertEq(acquisition.liveProposalOf(companyA), 0, "expired proposal releases the slot");

        proposalId = _propose();
        assertEq(acquisition.liveProposalOf(companyA), proposalId, "a new acquisition can start");
    }

    /// @notice A deal that expires after everything is prepared still cannot be executed: the window
    ///         is a term of the approval, not a suggestion.
    function test_expired_proposal_cannot_be_executed_after_the_handover() public {
        uint256 obligationId = _obligationA(_requestId("late"), contractor, 5e6);
        uint64 expiry = uint64(block.timestamp + 2 days);

        vm.prank(controllerA);
        proposalId = acquisition.propose(companyA, buyer, address(usd), 50e6, termsHash, expiry);
        _approveAndConsider(obligationId);
        vm.prank(controllerA);
        acquisition.reconcile(companyA);
        vm.prank(controllerA);
        appointments.revoke(companyA, agentIdA);
        vm.prank(controllerA);
        acquisition.freezeAuthorities(companyA);
        _handover(buyer);
        _recharter();

        vm.warp(expiry + 1);

        vm.expectRevert(abi.encodeWithSelector(AcquisitionManager.ProposalExpired.selector, proposalId, expiry));
        acquisition.complete(companyA);
    }

    /// @notice The reconciliation records the obligations that were open at transfer, and refuses to
    ///         complete if that set moved after the snapshot.
    function test_reconciliation_records_open_obligations_at_transfer() public {
        uint256 openApproved = _obligationA(_requestId("open-approved"), contractor, 5e6);

        bytes32 proposedOnly = _requestId("open-proposed");
        vm.prank(controllerA);
        obligations.propose(companyA, proposedOnly, contractor, address(usd), 3e6);

        // A settled obligation is not inherited, so it must not appear in the reconciliation.
        _settleA(_requestId("settled-before"), contractor, 1e6);

        (bytes32 expected, uint256 expectedCount) = acquisition.openObligationsHash(companyA);
        assertEq(expectedCount, 2, "two obligations are open");

        proposalId = _propose();
        _approveAndConsider(openApproved);

        vm.prank(controllerA);
        (bytes32 recorded, uint256 countRecorded) = acquisition.reconcile(companyA);
        assertEq(recorded, expected, "reconciliation commits to the open set");
        assertEq(countRecorded, expectedCount, "count matches");

        // Everyone in the seller's company knows: one more obligation appears after the snapshot.
        vm.prank(controllerA);
        obligations.propose(companyA, _requestId("opened-late"), contractor, address(usd), 1e6);

        vm.prank(controllerA);
        appointments.revoke(companyA, agentIdA);
        vm.prank(controllerA);
        acquisition.freezeAuthorities(companyA);
        _handover(buyer);
        _recharter();

        (bytes32 drifted,) = acquisition.openObligationsHash(companyA);
        vm.expectRevert(abi.encodeWithSelector(AcquisitionManager.ReconciliationDrift.selector, recorded, drifted));
        acquisition.complete(companyA);

        // The successor re-snapshots under its own control and completes against the recorded set.
        vm.prank(buyer);
        (bytes32 successorHash, uint256 successorCount) = acquisition.reconcile(companyA);
        assertEq(successorCount, 3, "the late obligation is in the successor's reconciliation");

        bytes32 completed = acquisition.complete(companyA);
        assertEq(completed, successorHash, "completion records the reconciled set");
        assertEq(uint256(acquisition.phaseOf(proposalId)), uint256(COMPLETED));
    }

    /// @notice Freezing is refused while any appointment is live, so the rotation cannot be recorded
    ///         as done while an old key could still sign.
    function test_freeze_refuses_while_an_appointment_is_live() public {
        uint256 obligationId = _obligationA(_requestId("freeze"), contractor, 5e6);
        proposalId = _propose();
        _approveAndConsider(obligationId);

        vm.prank(controllerA);
        acquisition.reconcile(companyA);

        vm.prank(controllerA);
        vm.expectRevert(abi.encodeWithSelector(AcquisitionManager.LiveAppointmentRemains.selector, companyA, agentIdA));
        acquisition.freezeAuthorities(companyA);
    }

    /// @notice A handover followed by no re-charter does not complete: the successor must issue the
    ///         mandate under its own epoch rather than inherit the seller's.
    function test_complete_refuses_an_inherited_mandate() public {
        uint256 obligationId = _obligationA(_requestId("mandate"), contractor, 5e6);
        _acquisitionThroughFreeze(obligationId);
        _handover(buyer);

        MandateRegistry.Mandate memory mandate = mandates.mandateOf(mandateA);
        uint256 approvalEpoch = acquisition.proposalOf(proposalId).approvalEpoch;
        vm.expectRevert(
            abi.encodeWithSelector(
                AcquisitionManager.MandateNotRechartered.selector,
                mandateA,
                mandate.issuedAtControlVersion,
                approvalEpoch
            )
        );
        acquisition.complete(companyA);

        _recharter();
        acquisition.complete(companyA);
    }

    /// @notice If the controller of record is no longer the acquirer when completion is attempted,
    ///         the record is not written: the acquisition names one successor, not whichever address
    ///         happens to hold control next.
    function test_complete_refuses_when_the_controller_is_no_longer_the_acquirer() public {
        uint256 obligationId = _obligationA(_requestId("moved-on"), contractor, 5e6);
        _acquisitionThroughFreeze(obligationId);
        _handover(buyer);

        address newOwner = makeAddr("newOwner");
        vm.prank(buyer);
        governance.proposeFounder(companyA, newOwner);
        vm.warp(block.timestamp + governance.DEFAULT_PROPOSE_DELAY() + 1);
        vm.prank(newOwner);
        governance.acceptFounder(companyA);

        vm.expectRevert(
            abi.encodeWithSelector(AcquisitionManager.TransferNotObserved.selector, companyA, newOwner, buyer)
        );
        acquisition.complete(companyA);
    }

    /// @notice The governance hook: while an acquisition is approved, `isTransferAuthorized` is the
    ///         predicate that names exactly one next controller.
    function test_transfer_authorization_names_only_the_approved_acquirer() public {
        uint256 obligationId = _obligationA(_requestId("hook"), contractor, 5e6);
        proposalId = _propose();

        assertFalse(acquisition.isTransferAuthorized(companyA, buyer), "nothing approved yet");
        assertFalse(acquisition.isTransferAuthorized(companyA, attacker), "stranger");

        _approveAndConsider(obligationId);
        assertTrue(acquisition.isTransferAuthorized(companyA, buyer), "approved acquirer");
        assertFalse(acquisition.isTransferAuthorized(companyA, attacker), "stranger still refused");

        vm.warp(block.timestamp + 8 days);
        assertFalse(acquisition.isTransferAuthorized(companyA, buyer), "an expired deal authorizes nothing");
    }

    // ------------------------------------------------------------------ the governance gate

    /// @notice With an approved acquisition in force, the governance module refuses any nominee but
    ///         the one the approval names. This is the invariant, enforced where control actually moves.
    function test_governance_refuses_a_nominee_the_approval_does_not_name() public {
        uint256 obligationId = _obligationA(_requestId("gate"), contractor, 5e6);
        proposalId = _propose();
        _approveAndConsider(obligationId);

        address interloper = makeAddr("interloper");
        vm.prank(controllerA);
        governance.proposeFounder(companyA, interloper);
        vm.warp(block.timestamp + governance.DEFAULT_PROPOSE_DELAY() + 1);

        vm.prank(interloper);
        vm.expectRevert(
            abi.encodeWithSelector(FounderGovernance.AcquisitionNomineeMismatch.selector, companyA, interloper, buyer)
        );
        governance.acceptFounder(companyA);

        assertEq(registry.controllerOf(companyA), controllerA, "control did not move");
    }

    /// @notice With no acquisition, rotation is a recovery: it is allowed, and it is marked as a
    ///         control change that did not come through the acquisition path. Requiring an approved
    ///         acquisition here would mean a founder who lost a key could never recover the company.
    function test_recovery_rotation_is_allowed_and_marked() public {
        address successor = makeAddr("successor");

        vm.prank(controllerA);
        governance.proposeFounder(companyA, successor);
        vm.warp(block.timestamp + governance.DEFAULT_PROPOSE_DELAY() + 1);

        vm.recordLogs();
        vm.prank(successor);
        governance.acceptFounder(companyA);

        assertEq(registry.controllerOf(companyA), successor, "recovery rotation landed");
        assertEq(
            _countEvent(keccak256("ControlChangeOutsideAcquisition(uint256,address,address)")),
            1,
            "the bypass is recorded, not silent"
        );
    }

    /// @notice A pending but unapproved acquisition neither blocks a recovery nor authorises the
    ///         would-be acquirer: the acquirer gains nothing until governance approves.
    function test_pending_acquisition_neither_blocks_recovery_nor_authorises() public {
        proposalId = _propose();
        assertFalse(acquisition.isTransferAuthorized(companyA, buyer), "pending authorises nothing");
        assertEq(acquisition.approvedAcquirerOf(companyA), address(0), "pending names no acquirer");

        address successor = makeAddr("successor");
        vm.prank(controllerA);
        governance.proposeFounder(companyA, successor);
        vm.warp(block.timestamp + governance.DEFAULT_PROPOSE_DELAY() + 1);

        vm.recordLogs();
        vm.prank(successor);
        governance.acceptFounder(companyA);

        assertEq(registry.controllerOf(companyA), successor, "recovery was not blocked by a pending deal");
        assertEq(
            _countEvent(keccak256("ControlChangeOutsideAcquisition(uint256,address,address)")),
            1,
            "marked as outside the acquisition path"
        );

        // The acquirer still holds nothing: the proposal never reached approval, and the new
        // controller is the one who can drive it from here.
        assertFalse(acquisition.isTransferAuthorized(companyA, buyer), "still unauthorised");
        assertEq(uint256(acquisition.phaseOf(proposalId)), uint256(PROPOSED), "proposal unchanged");
    }

    /// @notice The gate's dead end is bounded, and this pins the bound. While an approved deal is in
    ///         flight the seller cannot hand control to a third party — that is the point, since the
    ///         acquirer may already have escrowed consideration. Past the proposal's expiry the
    ///         approval lapses, so a seller who lost their key is never permanently stuck.
    function test_approved_acquisition_blocks_rotation_until_it_expires() public {
        uint64 acqExpiry = uint64(block.timestamp + 5 days);
        vm.prank(controllerA);
        proposalId = acquisition.propose(companyA, buyer, address(usd), 50e6, termsHash, acqExpiry);
        vm.prank(controllerA);
        acquisition.approve(companyA);

        address interloper = makeAddr("interloper");
        vm.prank(controllerA);
        governance.proposeFounder(companyA, interloper);
        vm.warp(block.timestamp + governance.DEFAULT_PROPOSE_DELAY() + 1);

        assertEq(acquisition.approvedAcquirerOf(companyA), buyer, "the deal is live");
        vm.prank(interloper);
        vm.expectRevert(
            abi.encodeWithSelector(FounderGovernance.AcquisitionNomineeMismatch.selector, companyA, interloper, buyer)
        );
        governance.acceptFounder(companyA);

        vm.warp(acqExpiry + 1);
        assertEq(acquisition.approvedAcquirerOf(companyA), address(0), "expiry bounds the gate");

        vm.recordLogs();
        vm.prank(interloper);
        governance.acceptFounder(companyA);

        assertEq(registry.controllerOf(companyA), interloper, "recovery is open once the window closes");
        assertEq(
            _countEvent(keccak256("ControlChangeOutsideAcquisition(uint256,address,address)")),
            1,
            "and it is marked as outside the acquisition"
        );
    }

    /// @notice The predicate is consulted, not merely available: with an approved acquisition naming
    ///         the buyer, the buyer's acceptance is the one that lands.
    function test_governance_accepts_the_named_acquirer() public {
        uint256 obligationId = _obligationA(_requestId("named"), contractor, 5e6);
        proposalId = _propose();
        _approveAndConsider(obligationId);

        vm.recordLogs();
        _handover(buyer);

        assertEq(registry.controllerOf(companyA), buyer, "the named acquirer took control");
        assertEq(
            _countEvent(keccak256("ControlChangeOutsideAcquisition(uint256,address,address)")),
            0,
            "an approved acquisition is not marked as a bypass"
        );
    }

    /// @notice After control has moved to the acquirer, a later rotation is a recovery again rather
    ///         than a dead end. A completed acquisition leaves no gate behind.
    function test_rotation_after_the_handover_is_a_recovery_not_a_dead_end() public {
        uint256 obligationId = _obligationA(_requestId("after"), contractor, 5e6);
        _acquisitionThroughFreeze(obligationId);
        _handover(buyer);

        address newOwner = makeAddr("newOwner");
        vm.prank(buyer);
        governance.proposeFounder(companyA, newOwner);
        vm.warp(block.timestamp + governance.DEFAULT_PROPOSE_DELAY() + 1);

        vm.recordLogs();
        vm.prank(newOwner);
        governance.acceptFounder(companyA);

        assertEq(registry.controllerOf(companyA), newOwner, "rotation after the handover is allowed");
        assertEq(
            _countEvent(keccak256("ControlChangeOutsideAcquisition(uint256,address,address)")),
            1,
            "and it is marked as outside the acquisition"
        );
    }

    // ------------------------------------------------------------------ the whole workflow

    /// @notice End to end: propose, disclose, approve, record consideration, reconcile, freeze,
    ///         hand over, re-charter, complete, and the successor pays under its own authority.
    function test_full_acquisition_workflow() public {
        uint256 open = _obligationA(_requestId("inherited"), contractor, 5e6);

        proposalId = _propose();
        assertEq(acquisition.liveProposalOf(companyA), proposalId, "one live proposal");

        _dueDiligence();
        _approveAndConsider(open);

        (bytes32 expectedHash, uint256 expectedCount) = acquisition.openObligationsHash(companyA);
        vm.prank(controllerA);
        (bytes32 hash, uint256 count) = acquisition.reconcile(companyA);
        assertEq(hash, expectedHash, "reconciliation hash");
        assertEq(count, expectedCount, "one inherited obligation");

        vm.prank(controllerA);
        appointments.revoke(companyA, agentIdA);
        vm.prank(controllerA);
        acquisition.freezeAuthorities(companyA);

        _handover(buyer);
        _recharter();

        bytes32 completedHash = acquisition.complete(companyA);

        AcquisitionManager.Proposal memory p = acquisition.proposalOf(proposalId);
        assertEq(uint256(p.phase), uint256(COMPLETED), "completed");
        assertEq(p.acquirer, buyer, "acquirer recorded");
        assertEq(p.proposer, controllerA, "seller recorded");
        assertEq(completedHash, p.reconciliationHash, "the reconciliation is what the successor signs for");
        assertEq(p.transferEpoch, registry.controlVersion(companyA), "transfer epoch recorded");
        assertGt(p.transferEpoch, p.approvalEpoch, "the transfer landed after the approval epoch");
        assertEq(p.inheritedMandateId, mandateA, "the inherited mandate is named, not hidden");
        assertEq(p.inheritedAgentCount, 1, "the inherited appointment is named");

        // The successor re-appoints under its own authority and the company is operational again.
        vm.prank(buyer);
        appointments.appoint(companyA, agentIdA, agentKeyA);

        uint256 newMandateId = mandates.currentMandateId(companyA);
        (uint256 obligationId,) = _obligationFor(buyer, _requestId("successor"), contractor, 2e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approval(
            obligationId, _requestId("successor"), contractor, 2e6, newMandateId, registry.controlVersion(companyA)
        );
        bytes memory buyerSig = _sign(buyerKey, moduleA.approvalDigest(approval));

        vm.prank(agentKeyA);
        moduleA.executePayment(approval, buyerSig);

        assertEq(usd.balanceOf(contractor), 2e6, "the successor's payment settled under its own authority");
        assertEq(nft.ownerOf(tokenA), controllerA, "the NFT stayed with the seller; control did not");
    }

    // ------------------------------------------------------------------ due diligence

    /// @notice Grants are per-scope, revocable, time-boxed, and never a claim about onchain privacy.
    function test_due_diligence_grants_are_scoped_revocable_and_time_boxed() public {
        proposalId = _propose();

        uint64 until = uint64(block.timestamp + 3 days);
        vm.prank(controllerA);
        acquisition.grantDueDiligence(companyA, buyer, "audit.ledger", until);
        vm.prank(controllerA);
        acquisition.grantDueDiligence(companyA, buyer, "audit.contracts", until);

        assertTrue(acquisition.isDueDiligenceLive(proposalId, buyer, "audit.ledger"), "ledger live");
        assertTrue(acquisition.isDueDiligenceLive(proposalId, buyer, "audit.contracts"), "contracts live");

        vm.prank(controllerA);
        acquisition.revokeDueDiligence(companyA, buyer, "audit.ledger");

        assertFalse(acquisition.isDueDiligenceLive(proposalId, buyer, "audit.ledger"), "withdrawn");
        assertTrue(acquisition.isDueDiligenceLive(proposalId, buyer, "audit.contracts"), "other scope untouched");

        AcquisitionManager.DueDiligenceGrant memory grant =
            acquisition.dueDiligenceGrant(proposalId, buyer, "audit.contracts");
        assertEq(grant.grantee, buyer, "grantee recorded");
        assertEq(grant.expiresAt, until, "window recorded");
        assertFalse(grant.revoked, "still open");

        vm.warp(until + 1);
        assertFalse(acquisition.isDueDiligenceLive(proposalId, buyer, "audit.contracts"), "window closed");
    }

    /// @notice A grant cannot outlive the proposal it was issued under.
    function test_due_diligence_cannot_outlive_the_proposal() public {
        uint64 expiry = uint64(block.timestamp + 1 days);
        vm.prank(controllerA);
        proposalId = acquisition.propose(companyA, buyer, address(usd), 50e6, termsHash, expiry);

        vm.prank(controllerA);
        vm.expectRevert(abi.encodeWithSelector(AcquisitionManager.DueDiligenceExpired.selector, expiry + 1));
        acquisition.grantDueDiligence(companyA, buyer, "audit.ledger", expiry + 1);
    }

    // ------------------------------------------------------------------ authority

    /// @notice Only the controller drives the workflow. Not the acquirer, not a stranger.
    function test_only_the_controller_can_drive_the_workflow() public {
        proposalId = _propose();

        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(AcquisitionManager.NotController.selector, companyA));
        acquisition.approve(companyA);

        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(AcquisitionManager.NotController.selector, companyA));
        acquisition.grantDueDiligence(companyA, buyer, "audit.ledger", uint64(block.timestamp + 1 days));

        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(AcquisitionManager.NotController.selector, companyA));
        acquisition.cancel(companyA);
    }

    /// @notice A second live proposal is refused, and a completed acquisition frees the company.
    function test_one_live_proposal_at_a_time() public {
        proposalId = _propose();

        vm.prank(controllerA);
        vm.expectRevert(abi.encodeWithSelector(AcquisitionManager.ProposalAlreadyLive.selector, companyA, proposalId));
        acquisition.propose(
            companyA, makeAddr("secondBuyer"), address(usd), 1e6, termsHash, uint64(block.timestamp + 1 days)
        );

        vm.prank(controllerA);
        acquisition.cancel(companyA);

        vm.prank(controllerA);
        uint256 second = acquisition.propose(
            companyA, makeAddr("secondBuyer"), address(usd), 1e6, termsHash, uint64(block.timestamp + 1 days)
        );
        assertEq(acquisition.liveProposalOf(companyA), second, "a fresh proposal is allowed");
    }

    // ------------------------------------------------------------------ helpers

    function _countEvent(bytes32 topic0) internal returns (uint256 n) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i = 0; i < logs.length; ++i) {
            if (logs[i].topics.length != 0 && logs[i].topics[0] == topic0) ++n;
        }
    }

    function _propose() internal returns (uint256) {
        vm.prank(controllerA);
        return acquisition.propose(companyA, buyer, address(usd), 50e6, termsHash, uint64(block.timestamp + 7 days));
    }

    function _dueDiligence() internal {
        uint64 until = uint64(block.timestamp + 3 days);
        vm.prank(controllerA);
        acquisition.grantDueDiligence(companyA, buyer, "audit.ledger", until);
        vm.prank(controllerA);
        acquisition.grantDueDiligence(companyA, buyer, "audit.contracts", until);
    }

    function _approveAndConsider(uint256 obligationId) internal {
        vm.prank(controllerA);
        acquisition.approve(companyA);
        vm.prank(controllerA);
        acquisition.recordConsideration(companyA, address(usd), 50e6, true, keccak256("funding:tx"));
        obligationId;
    }

    /// @dev Everything up to and including the freeze, without touching the money.
    function _acquisitionThroughFreeze(uint256 obligationId) internal {
        proposalId = _propose();
        _approveAndConsider(obligationId);
        vm.prank(controllerA);
        acquisition.reconcile(companyA);
        vm.prank(controllerA);
        appointments.revoke(companyA, agentIdA);
        vm.prank(controllerA);
        acquisition.freezeAuthorities(companyA);
    }

    /// @dev The existing control-change path, driven by its two parties. The manager never does this.
    function _handover(address to) internal {
        address seller = registry.controllerOf(companyA);
        vm.prank(seller);
        governance.proposeFounder(companyA, to);
        // Rotation is timelocked: the nominee cannot accept until the proposal matures.
        vm.warp(block.timestamp + governance.DEFAULT_PROPOSE_DELAY() + 1);
        vm.prank(to);
        governance.acceptFounder(companyA);
    }

    /// @dev The successor charters the company itself: a new mandate at a new epoch.
    function _recharter() internal {
        vm.prank(buyer);
        mandates.revise(companyA, address(usd), PER_TX_CAP, DAILY_CAP, MONTHLY_CAP, validFrom, validUntil);
    }

    function _obligationFor(address owner, bytes32 requestId, address recipient, uint256 amount)
        internal
        returns (uint256 id, bytes32)
    {
        vm.prank(owner);
        id = obligations.propose(companyA, requestId, recipient, address(usd), amount);
        vm.prank(owner);
        obligations.approve(id);
        return (id, requestId);
    }

    function _approval(
        uint256 obligationId,
        bytes32 requestId,
        address recipient,
        uint256 amount,
        uint256 mandateId,
        uint256 controlVersion
    ) internal returns (PaymentApprovalLib.PaymentApproval memory) {
        return PaymentApprovalLib.PaymentApproval({
            companyId: companyA,
            controlVersion: controlVersion,
            treasury: address(treasuryA),
            requestId: requestId,
            obligationId: obligationId,
            recipient: recipient,
            asset: address(usd),
            amount: amount,
            category: bytes32(0),
            mandateId: mandateId,
            mandateVersion: mandates.mandateOf(mandateId).version,
            nonce: _nextNonce(),
            // Long enough to outlive a timelocked handover, so the refusal under test is the epoch
            // and not the deadline.
            deadline: block.timestamp + 30 days
        });
    }
}
