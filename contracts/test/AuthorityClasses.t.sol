// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseV2} from "./base/BaseV2.sol";
import {MandateRegistry} from "../src/MandateRegistry.sol";
import {ExecutionModule} from "../src/ExecutionModule.sol";
import {PaymentApprovalLib} from "../src/libraries/PaymentApprovalLib.sol";

/// @notice The three authority classes of 00-CURRENT-BASELINE 6.4, enforced by who must sign.
/// @dev v1 required a controller signature for every payment, which is why the agent could never
///      act. These tests are the proof that each class now decides the required signer, and that the
///      autonomous class is narrow in the two ways the design names: a small amount, and a recipient
///      this company has already paid.
contract AuthorityClassesTest is BaseV2 {
    // ------------------------------------------------------------ classification

    /// @notice The band boundaries are inclusive and monotonic.
    function test_class_boundaries_are_exact() public view {
        assertEq(uint8(_classOf(AUTONOMOUS_LIMIT)), uint8(MandateRegistry.AuthorityClass.Autonomous));
        assertEq(uint8(_classOf(AUTONOMOUS_LIMIT + 1)), uint8(MandateRegistry.AuthorityClass.Conditional));
        assertEq(uint8(_classOf(CONDITIONAL_LIMIT)), uint8(MandateRegistry.AuthorityClass.Conditional));
        assertEq(uint8(_classOf(CONDITIONAL_LIMIT + 1)), uint8(MandateRegistry.AuthorityClass.Human));
    }

    /// @notice An autonomous band of zero reproduces the v1 behaviour: controller signs everything.
    function test_zero_autonomous_band_means_no_agent_only_spending() public {
        vm.prank(controllerA);
        uint256 flat = mandates.revise(companyA, address(usd), 20e6, 50e6, 100e6, 0, 20e6, validFrom, validUntil);

        assertEq(uint8(mandates.authorityClass(flat, 1, block.timestamp)), uint8(MandateRegistry.AuthorityClass.Conditional));
        assertEq(
            uint8(mandates.authorityClass(flat, 20e6, block.timestamp)), uint8(MandateRegistry.AuthorityClass.Conditional)
        );
    }

    /// @notice The bands must nest inside the per-tx cap.
    function test_bands_above_per_tx_cap_are_refused() public {
        vm.prank(controllerA);
        vm.expectRevert(
            abi.encodeWithSelector(MandateRegistry.InvalidAuthorityBands.selector, uint256(0), uint256(25e6), uint256(20e6))
        );
        mandates.revise(companyA, address(usd), 20e6, 50e6, 100e6, 0, 25e6, validFrom, validUntil);
    }

    /// @notice A dead mandate cannot classify anything; the view reverts like `consume` would.
    function test_authority_class_reverts_for_a_dead_mandate() public {
        vm.prank(controllerA);
        mandates.suspend(companyA);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.MandateSuspended.selector, mandateA));
        mandates.authorityClass(mandateA, 1e6, block.timestamp);
    }

    // ---------------------------------------------------------------- autonomous

    /// @notice Within the autonomous band and to an established recipient, the agent needs no
    ///         controller signature at all. This is the whole point of v2.
    function test_autonomous_payment_needs_only_the_agents_signature() public {
        _establish(contractor);

        bytes32 requestId = _requestId("auto-ok");
        uint256 id = _obligationWithCategory(requestId, contractor, 2e6, CATEGORY_COMP);
        PaymentApprovalLib.PaymentApproval memory approval = _approval(id, requestId, contractor, 2e6, CATEGORY_COMP);
        bytes memory agentSig = _sign(execKeyPk, moduleA.approvalDigest(approval));

        vm.prank(execKey);
        moduleA.executePayment(approval, agentSig);

        assertEq(usd.balanceOf(contractor), 5e6, "established 3.0 plus autonomous 2.0");
        assertEq(moduleA.paidCount(contractor), 2, "two settlements recorded");
    }

    /// @notice A hijacked agent cannot autonomously pay a stranger: nobody has ever paid them.
    function test_autonomous_payment_to_an_unknown_recipient_is_refused() public {
        bytes32 requestId = _requestId("auto-stranger");
        uint256 id = _obligationWithCategory(requestId, attacker, 2e6, CATEGORY_COMP);
        PaymentApprovalLib.PaymentApproval memory approval = _approval(id, requestId, attacker, 2e6, CATEGORY_COMP);
        bytes memory agentSig = _sign(execKeyPk, moduleA.approvalDigest(approval));

        vm.prank(execKey);
        vm.expectRevert(abi.encodeWithSelector(ExecutionModule.RecipientNotEstablished.selector, attacker));
        moduleA.executePayment(approval, agentSig);
    }

    /// @notice Autonomy is not a blank signature: it must recover to the submitting agent key.
    function test_autonomous_payment_signed_by_the_controller_is_refused() public {
        _establish(contractor);

        bytes32 requestId = _requestId("auto-wrong-signer");
        uint256 id = _obligationWithCategory(requestId, contractor, 2e6, CATEGORY_COMP);
        PaymentApprovalLib.PaymentApproval memory approval = _approval(id, requestId, contractor, 2e6, CATEGORY_COMP);
        bytes memory controllerSig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(execKey);
        vm.expectRevert(ExecutionModule.WrongSigner.selector);
        moduleA.executePayment(approval, controllerSig);
    }

    /// @notice A consequence of the rule that is worth stating in a test rather than discovering on
    ///         chain: a payee the company has never paid cannot be paid an amount inside the
    ///         autonomous band at all. The class says the agent signs alone, and the payee rule says
    ///         only an established payee may be paid that way, so neither signature works. The first
    ///         payment to a new contractor must therefore be *above* `autonomousLimit`.
    function test_a_new_payee_cannot_be_paid_inside_the_autonomous_band() public {
        bytes32 requestId = _requestId("new-payee-deadlock");
        address newPayee = makeAddr("neverPaidBefore");
        uint256 id = _obligationWithCategory(requestId, newPayee, AUTONOMOUS_LIMIT, CATEGORY_COMP);

        assertEq(uint8(_classOf(AUTONOMOUS_LIMIT)), uint8(MandateRegistry.AuthorityClass.Autonomous));
        assertEq(moduleA.paidCount(newPayee), 0, "the payee is new");

        PaymentApprovalLib.PaymentApproval memory approval =
            _approval(id, requestId, newPayee, AUTONOMOUS_LIMIT, CATEGORY_COMP);

        // Signatures are produced before the prank and the expectation, because building them is
        // itself an external call and would consume both.
        bytes32 digest = moduleA.approvalDigest(approval);
        bytes memory agentSig = _sign(execKeyPk, digest);
        bytes memory controllerSig = _sign(controllerAKey, digest);

        // The agent signs alone: refused, because this payee has never been paid.
        vm.prank(execKey);
        vm.expectRevert(abi.encodeWithSelector(ExecutionModule.RecipientNotEstablished.selector, newPayee));
        moduleA.executePayment(approval, agentSig);

        // The controller signs: refused, because the class demands the agent's own signature.
        vm.prank(execKey);
        vm.expectRevert(ExecutionModule.WrongSigner.selector);
        moduleA.executePayment(approval, controllerSig);

        // Above the band it works, which is the only way to open a new payee.
        _settleAs(controllerAKey, execKey, _requestId("new-payee-open"), newPayee, AUTONOMOUS_LIMIT + 1, CATEGORY_COMP);
        assertEq(moduleA.paidCount(newPayee), 1, "the payee is now established");
    }

    // --------------------------------------------------------------- conditional

    /// @notice The conditional band still needs the controller, so an agent alone cannot reach it.
    function test_conditional_payment_requires_the_controller_signature() public {
        bytes32 requestId = _requestId("cond-agent");
        uint256 id = _obligationWithCategory(requestId, contractor, 5e6, CATEGORY_COMP);
        PaymentApprovalLib.PaymentApproval memory approval = _approval(id, requestId, contractor, 5e6, CATEGORY_COMP);
        bytes memory agentSig = _sign(execKeyPk, moduleA.approvalDigest(approval));

        vm.prank(execKey);
        vm.expectRevert(ExecutionModule.WrongSigner.selector);
        moduleA.executePayment(approval, agentSig);

        bytes memory controllerSig = _sign(controllerAKey, moduleA.approvalDigest(approval));
        vm.prank(execKey);
        moduleA.executePayment(approval, controllerSig);
        assertEq(usd.balanceOf(contractor), 5e6, "controller-signed conditional payment settles");
    }

    // --------------------------------------------------------------------- human

    /// @notice Above the conditional band, a controller signature is not enough: the obligation
    ///         itself must have been proposed by the controller. The agent cannot originate an
    ///         exceptional payment and then shop for a signature.
    function test_human_payment_is_refused_when_the_agent_proposed_the_obligation() public {
        bytes32 requestId = _requestId("human-agent-origin");
        vm.prank(execKey);
        uint256 id = obligations.propose(companyA, requestId, contractor, address(usd), 15e6, CATEGORY_COMP);
        vm.prank(controllerA);
        obligations.approve(id);

        assertEq(obligations.createdByOf(id), execKey, "agent originated it");

        PaymentApprovalLib.PaymentApproval memory approval = _approval(id, requestId, contractor, 15e6, CATEGORY_COMP);
        bytes memory controllerSig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(execKey);
        vm.expectRevert(
            abi.encodeWithSelector(ExecutionModule.ObligationNotControllerOriginated.selector, id, execKey)
        );
        moduleA.executePayment(approval, controllerSig);
    }

    /// @notice A controller-originated obligation above the conditional band settles normally.
    function test_human_payment_with_controller_origin_settles() public {
        _settleAs(controllerAKey, execKey, _requestId("human-ok"), contractor, 15e6, CATEGORY_COMP);
        assertEq(usd.balanceOf(contractor), 15e6);
    }

    /// @notice The obligation's category and the approved category must agree, or a category cap
    ///         could be dodged by approving a different bucket than the obligation draws on.
    function test_category_must_match_the_obligation() public {
        bytes32 requestId = _requestId("cat-mismatch");
        uint256 id = _obligationWithCategory(requestId, contractor, 5e6, CATEGORY_COMP);
        PaymentApprovalLib.PaymentApproval memory approval =
            _approval(id, requestId, contractor, 5e6, keccak256("payroll"));
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(execKey);
        vm.expectRevert(
            abi.encodeWithSelector(ExecutionModule.CategoryMismatch.selector, keccak256("payroll"), CATEGORY_COMP)
        );
        moduleA.executePayment(approval, sig);
    }
}
