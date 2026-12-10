// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseV2} from "./base/BaseV2.sol";
import {EvidenceRegistry} from "../src/EvidenceRegistry.sol";
import {ExecutionModule} from "../src/ExecutionModule.sol";
import {PaymentApprovalLib} from "../src/libraries/PaymentApprovalLib.sol";

/// @notice One record per settlement decision, written by the execution module, denials included.
contract EvidenceTest is BaseV2 {
    /// @notice A settlement writes an ALLOWED record carrying the class that authorised it.
    function test_settlement_writes_an_allowed_record() public {
        bytes32 requestId = _requestId("ev-ok");
        uint256 id = _obligationWithCategory(requestId, contractor, 5e6, CATEGORY_COMP);
        PaymentApprovalLib.PaymentApproval memory approval = _approval(id, requestId, contractor, 5e6, CATEGORY_COMP);
        bytes32 digest = moduleA.approvalDigest(approval);
        bytes memory sig = _sign(controllerAKey, digest);

        vm.prank(execKey);
        moduleA.executePayment(approval, sig);

        EvidenceRegistry.Evidence memory record = evidence.evidenceOf(digest);
        assertEq(record.decision, evidence.DECISION_ALLOWED(), "allowed");
        assertEq(record.companyId, companyA);
        assertEq(record.obligationId, id);
        assertEq(record.requestId, requestId);
        assertEq(uint8(record.authorityClass), uint8(1) + 1, "Conditional is class 2");
        assertTrue(record.contextHash != bytes32(0), "context committed");
        assertEq(record.recordedAt, uint64(block.timestamp));
        assertEq(evidence.recordCount(), 1);
    }

    /// @notice A refused payment leaves an onchain commitment too, and the reason is the module's
    ///         own derivation, not the caller's claim.
    function test_denial_is_recorded_with_the_derived_reason() public {
        // An autonomous-band payment to a recipient this company has never paid: refused.
        bytes32 requestId = _requestId("ev-denied");
        uint256 id = _obligationWithCategory(requestId, attacker, 2e6, CATEGORY_COMP);
        PaymentApprovalLib.PaymentApproval memory approval = _approval(id, requestId, attacker, 2e6, CATEGORY_COMP);
        bytes32 digest = moduleA.approvalDigest(approval);
        bytes memory sig = _sign(execKeyPk, digest);

        vm.prank(execKey);
        vm.expectRevert(abi.encodeWithSelector(ExecutionModule.RecipientNotEstablished.selector, attacker));
        moduleA.executePayment(approval, sig);

        vm.prank(execKey);
        bytes4 reason = moduleA.recordDenial(approval, sig);
        assertEq(reason, ExecutionModule.RecipientNotEstablished.selector, "module derived the refusal");

        EvidenceRegistry.Evidence memory record = evidence.evidenceOf(digest);
        assertEq(record.decision, evidence.DECISION_DENIED(), "denied");
        assertEq(record.companyId, companyA);
        assertEq(record.obligationId, id);
        assertTrue(evidence.isRecorded(digest));
    }

    /// @notice The module will not attest to a refusal it cannot reproduce.
    function test_a_denial_for_a_payment_that_would_settle_is_refused() public {
        bytes32 requestId = _requestId("ev-fake");
        uint256 id = _obligationWithCategory(requestId, contractor, 5e6, CATEGORY_COMP);
        PaymentApprovalLib.PaymentApproval memory approval = _approval(id, requestId, contractor, 5e6, CATEGORY_COMP);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(execKey);
        vm.expectRevert(ExecutionModule.DenialWouldSucceed.selector);
        moduleA.recordDenial(approval, sig);
    }

    /// @notice Only the company's execution module may write evidence.
    function test_only_the_execution_module_writes_evidence() public {
        EvidenceRegistry.Evidence memory forged = EvidenceRegistry.Evidence({
            settlementDigest: keccak256("forged"),
            companyId: companyA,
            controlVersion: 1,
            obligationId: 1,
            requestId: bytes32(0),
            actor: attacker,
            contextHash: bytes32(0),
            policyVersion: bytes32(0),
            storageRef: bytes32(0),
            decision: 1,
            authorityClass: 0,
            recordedAt: 0,
            governanceVersion: 1,
            agentImplementationVersion: bytes32(0)
        });

        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(EvidenceRegistry.NotExecutionModule.selector, companyA));
        evidence.record(forged);

        // Even a correctly-formed record from another company's module is refused.
        vm.prank(address(moduleB));
        vm.expectRevert(abi.encodeWithSelector(EvidenceRegistry.NotExecutionModule.selector, companyA));
        evidence.record(forged);
    }

    /// @notice A digest can be recorded once. Rewriting it would let the trail be edited.
    function test_a_digest_is_recorded_once() public {
        bytes32 requestId = _requestId("ev-once");
        _settleAs(controllerAKey, execKey, requestId, contractor, 3e6, CATEGORY_COMP);

        bytes32[] memory digests = evidence.evidenceOfCompany(companyA);
        assertEq(digests.length, 1);

        EvidenceRegistry.Evidence memory again = EvidenceRegistry.Evidence({
            settlementDigest: digests[0],
            companyId: companyA,
            controlVersion: 1,
            obligationId: 1,
            requestId: requestId,
            actor: attacker,
            contextHash: bytes32(0),
            policyVersion: bytes32(0),
            storageRef: bytes32(0),
            decision: 1,
            authorityClass: 2,
            recordedAt: 0,
            governanceVersion: 1,
            agentImplementationVersion: bytes32(0)
        });

        vm.prank(address(moduleA));
        vm.expectRevert(abi.encodeWithSelector(EvidenceRegistry.AlreadyRecorded.selector, digests[0]));
        evidence.record(again);
    }

    /// @notice The policy version in force is the controller's to set, and is committed per record.
    function test_policy_version_is_recorded() public {
        bytes32 policy = keccak256("policy:v2");
        vm.prank(controllerA);
        moduleA.setPolicyVersion(policy);

        bytes32 requestId = _requestId("ev-policy");
        _settleAs(controllerAKey, execKey, requestId, contractor, 3e6, CATEGORY_COMP);

        bytes32[] memory digests = evidence.evidenceOfCompany(companyA);
        assertEq(evidence.evidenceOf(digests[0]).policyVersion, policy);

        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(ExecutionModule.NotController.selector, companyA));
        moduleA.setPolicyVersion(keccak256("policy:evil"));
    }
}
