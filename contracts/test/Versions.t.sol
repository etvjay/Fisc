// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseV2} from "./base/BaseV2.sol";
import {AppointmentRegistry} from "../src/AppointmentRegistry.sol";
import {CompanyRegistry} from "../src/CompanyRegistry.sol";
import {EvidenceRegistry} from "../src/EvidenceRegistry.sol";
import {PaymentApprovalLib} from "../src/libraries/PaymentApprovalLib.sol";

/// @notice SPEC 9's sixth and seventh version kinds, which the four the system carried were missing:
///         the governance rule set, and the agent implementation that proposed a payment.
/// @dev Neither is in the approval digest, and this file is where that decision is made explicit
///      rather than left as an omission. A governance change does not move authority, and an
///      implementation version is a statement the company recorded — both are read beside a
///      settlement (from the evidence record and from two views), not baked into what was signed.
contract VersionsTest is BaseV2 {
    bytes32 internal constant CFO_RUNTIME = keccak256("cfo-runtime/1.4.0");

    // ------------------------------------------------------------------ governance

    /// @notice A company starts at governance version 1, readable at the registry and at its module.
    function test_governance_version_starts_at_one_and_is_readable_everywhere() public view {
        assertEq(registry.governanceVersion(companyA), 1);
        assertEq(moduleA.governanceVersion(), 1, "the module reports the registry's version");
        assertEq(registry.governanceVersion(companyB), 1, "per company, not global");
    }

    /// @notice Only a registered control mutator may move it. A stranger cannot claim the rules
    ///         changed, and neither can a company's own controller from outside governance.
    function test_only_a_control_mutator_bumps_the_governance_version() public {
        vm.prank(attacker);
        vm.expectRevert(CompanyRegistry.NotAuthorizedMutator.selector);
        registry.bumpGovernanceVersion(companyA);

        vm.prank(controllerA);
        vm.expectRevert(CompanyRegistry.NotAuthorizedMutator.selector);
        registry.bumpGovernanceVersion(companyA);
    }

    /// @notice The governance version moves on a rule change — here the rotation delay — while the
    ///         control epoch does not.
    function test_a_rule_change_bumps_the_governance_version_only() public {
        uint64 before = registry.governanceVersion(companyA);
        uint256 epochBefore = registry.controlVersion(companyA);

        vm.prank(controllerA);
        governance.setRotationTimelock(companyA, 1 days, 5 days);

        assertEq(registry.governanceVersion(companyA), before + 1);
        assertEq(moduleA.governanceVersion(), before + 1);
        assertEq(registry.controlVersion(companyA), epochBefore);
    }

    /// @notice Two documented consequences of not binding the governance version into the approval
    ///         digest: the digest does not change when the rules change, and an approval signed
    ///         before the change still settles after it.
    function test_a_governance_change_does_not_stale_a_signed_approval() public {
        bytes32 requestId = _requestId("gov-version-digest");
        uint256 id = _obligationWithCategory(requestId, contractor, 5e6, CATEGORY_COMP);
        PaymentApprovalLib.PaymentApproval memory approval = _approval(id, requestId, contractor, 5e6, CATEGORY_COMP);
        bytes32 digest = moduleA.approvalDigest(approval);
        bytes memory sig = _sign(controllerAKey, digest);

        vm.prank(controllerA);
        governance.setRotationTimelock(companyA, 1 days, 5 days);
        assertEq(registry.governanceVersion(companyA), 2, "the rules did move");

        assertEq(moduleA.approvalDigest(approval), digest, "the digest is over the frozen struct only");
        assertEq(registry.controlVersion(companyA), approval.controlVersion, "authority did not move");

        vm.prank(execKey);
        moduleA.executePayment(approval, sig);
        assertEq(usd.balanceOf(contractor), 5e6, "the pre-change approval still settles");
    }

    /// @notice The version in force is committed per settlement, so a reader can tell which rules
    ///         governed a payment without trusting an offchain log.
    function test_evidence_records_the_governance_version_at_settlement() public {
        bytes32 requestId = _requestId("gov-version-evidence");
        uint256 id = _obligationWithCategory(requestId, contractor, 5e6, CATEGORY_COMP);
        PaymentApprovalLib.PaymentApproval memory approval = _approval(id, requestId, contractor, 5e6, CATEGORY_COMP);
        bytes32 digest = moduleA.approvalDigest(approval);
        bytes memory sig = _sign(controllerAKey, digest);

        vm.prank(execKey);
        moduleA.executePayment(approval, sig);

        assertEq(evidence.evidenceOf(digest).governanceVersion, 1);
    }

    // --------------------------------------------------------- agent implementation

    /// @notice The controller records the agent software the appointment may run; the operator of the
    ///         agent cannot make that statement about a company.
    function test_the_controller_sets_the_agent_implementation_version() public {
        vm.prank(agentOperator);
        vm.expectRevert(abi.encodeWithSelector(AppointmentRegistry.NotController.selector, companyA));
        appointments.setAgentImplementation(companyA, agentIdA, CFO_RUNTIME);

        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(AppointmentRegistry.NotController.selector, companyA));
        appointments.setAgentImplementation(companyA, agentIdA, CFO_RUNTIME);

        vm.prank(controllerA);
        appointments.setAgentImplementation(companyA, agentIdA, CFO_RUNTIME);
        assertEq(appointments.implementationVersionOf(companyA, agentIdA), CFO_RUNTIME);
    }

    /// @notice An agent with no live appointment has no implementation version to record.
    function test_an_unappointed_agent_has_no_implementation_version() public {
        uint256 strangerAgent = agents.register(agentOperator);
        vm.prank(controllerA);
        vm.expectRevert(abi.encodeWithSelector(AppointmentRegistry.NotAppointed.selector, companyA, strangerAgent));
        appointments.setAgentImplementation(companyA, strangerAgent, CFO_RUNTIME);

        assertEq(appointments.implementationVersionOf(companyA, strangerAgent), bytes32(0));
    }

    /// @notice The settlement names the software that proposed it, not only the key that submitted it.
    function test_evidence_records_the_agent_implementation_version() public {
        vm.prank(controllerA);
        appointments.setAgentImplementation(companyA, agentIdA, CFO_RUNTIME);

        bytes32 requestId = _requestId("impl-version-evidence");
        uint256 id = _obligationWithCategory(requestId, contractor, 5e6, CATEGORY_COMP);
        PaymentApprovalLib.PaymentApproval memory approval = _approval(id, requestId, contractor, 5e6, CATEGORY_COMP);
        bytes32 digest = moduleA.approvalDigest(approval);
        bytes memory sig = _sign(controllerAKey, digest);

        vm.prank(execKey);
        moduleA.executePayment(approval, sig);

        EvidenceRegistry.Evidence memory rec = evidence.evidenceOf(digest);
        assertEq(rec.agentImplementationVersion, CFO_RUNTIME);
        assertEq(rec.actor, controllerA, "the signer is still recorded separately");
    }

    /// @notice A refusal names the software too, so a blocked payment is attributable in the same way
    ///         a settled one is.
    function test_a_recorded_denial_names_the_agent_implementation_version() public {
        vm.prank(controllerA);
        appointments.setAgentImplementation(companyA, agentIdA, CFO_RUNTIME);

        bytes32 requestId = _requestId("impl-version-denial");
        uint256 id = _obligationWithCategory(requestId, contractor, 5e6, CATEGORY_COMP);
        PaymentApprovalLib.PaymentApproval memory approval = _approval(id, requestId, contractor, 5e6, CATEGORY_COMP);
        bytes memory agentSig = _sign(execKeyPk, moduleA.approvalDigest(approval));

        vm.prank(execKey);
        moduleA.recordDenial(approval, agentSig);

        EvidenceRegistry.Evidence memory rec = evidence.evidenceOf(moduleA.approvalDigest(approval));
        assertEq(rec.decision, evidence.DECISION_DENIED());
        assertEq(rec.agentImplementationVersion, CFO_RUNTIME);
    }

    /// @notice Re-appointing the same agent keeps the version the controller approved: a new
    ///         execution key is not new software.
    function test_reappointment_keeps_the_implementation_version() public {
        vm.prank(controllerA);
        appointments.setAgentImplementation(companyA, agentIdA, CFO_RUNTIME);

        address newKey = makeAddr("rotatedExecutionKey");
        vm.prank(controllerA);
        appointments.appoint(companyA, agentIdA, newKey);

        assertEq(appointments.implementationVersionOf(companyA, agentIdA), CFO_RUNTIME);
    }

    /// @notice Recording a new implementation version does not stale approvals: the authority the
    ///         appointment carries is unchanged.
    function test_setting_the_implementation_version_does_not_stale_an_approval() public {
        bytes32 requestId = _requestId("impl-version-no-stale");
        uint256 id = _obligationWithCategory(requestId, contractor, 5e6, CATEGORY_COMP);
        PaymentApprovalLib.PaymentApproval memory approval = _approval(id, requestId, contractor, 5e6, CATEGORY_COMP);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));
        uint256 epochBefore = registry.controlVersion(companyA);

        vm.prank(controllerA);
        appointments.setAgentImplementation(companyA, agentIdA, keccak256("cfo-runtime/2.0.0"));
        assertEq(registry.controlVersion(companyA), epochBefore, "no epoch bump");

        vm.prank(execKey);
        moduleA.executePayment(approval, sig);
        assertEq(usd.balanceOf(contractor), 5e6);
    }
}
