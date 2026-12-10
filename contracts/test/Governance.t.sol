// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseV2} from "./base/BaseV2.sol";
import {FounderGovernance} from "../src/FounderGovernance.sol";
import {CompanyRegistry} from "../src/CompanyRegistry.sol";
import {ExecutionModule} from "../src/ExecutionModule.sol";
import {MandateRegistry} from "../src/MandateRegistry.sol";
import {ICompanyRegistry} from "../src/interfaces/ICompanyRegistry.sol";
import {PaymentApprovalLib} from "../src/libraries/PaymentApprovalLib.sol";

/// @notice The governance module: two-step founder rotation, manifest resolution, and per-company pause.
contract GovernanceTest is BaseV2 {
    /// @notice A proposal alone moves no authority. A two-step transfer where step one already
    ///         transfers would just be a one-step transfer with extra steps.
    function test_proposal_does_not_move_authority() public {
        uint256 epochBefore = registry.controlVersion(companyA);

        vm.prank(controllerA);
        governance.proposeFounder(companyA, controllerB);

        assertEq(registry.controllerOf(companyA), controllerA, "still the founder");
        assertEq(registry.controlVersion(companyA), epochBefore, "no epoch bump on a proposal");
        assertEq(governance.pendingFounderOf(companyA), controllerB, "nominee recorded");
        assertFalse(governance.isGovernor(companyA, controllerB), "nominee is not yet a governor");
    }

    /// @notice Acceptance is the transfer, and it bumps the epoch.
    function test_acceptance_transfers_authority_and_bumps_the_epoch() public {
        uint256 epochBefore = registry.controlVersion(companyA);

        vm.prank(controllerA);
        governance.proposeFounder(companyA, controllerB);
        // The proposal matures for the founder's rotation delay before the nominee may accept.
        vm.warp(block.timestamp + governance.DEFAULT_PROPOSE_DELAY());
        vm.prank(controllerB);
        governance.acceptFounder(companyA);

        assertEq(registry.controllerOf(companyA), controllerB);
        assertEq(registry.controlVersion(companyA), epochBefore + 1);
        assertEq(governance.pendingFounderOf(companyA), address(0), "proposal cleared");
        assertTrue(governance.isGovernor(companyA, controllerB));
        assertFalse(governance.isGovernor(companyA, controllerA));
    }

    /// @notice The founder can withdraw a proposal, and the nominee then cannot accept.
    function test_cancelling_a_proposal_voids_the_acceptance() public {
        vm.prank(controllerA);
        governance.proposeFounder(companyA, controllerB);
        vm.prank(controllerA);
        governance.cancelFounderTransfer(companyA);

        vm.prank(controllerB);
        vm.expectRevert(abi.encodeWithSelector(FounderGovernance.NotPendingFounder.selector, companyA));
        governance.acceptFounder(companyA);

        assertEq(registry.controllerOf(companyA), controllerA);
    }

    /// @notice Only the factory may bind a founder, so a stranger cannot enrol themselves.
    function test_only_the_factory_initialises_a_founder() public {
        vm.prank(attacker);
        vm.expectRevert(FounderGovernance.NotFactory.selector);
        governance.initialize(companyA, attacker);

        // The factory already bound the founder, and a second binding would be unreachable from
        // outside the factory, so the guard is asserted where it can be reached: authority is intact.
        assertEq(governance.controllerOf(companyA), controllerA, "founder unchanged");
    }

    /// @notice The manifest resolves governance, and carries a version that the factory bumps.
    function test_manifest_carries_governance_and_a_version() public view {
        ICompanyRegistry.ModuleManifest memory manifest = registry.manifestOf(companyA);
        assertEq(manifest.governance, address(governance), "governance in the manifest");
        assertEq(registry.governanceOf(companyA), address(governance));
        assertEq(manifest.manifestVersion, 1, "first manifest");
        assertEq(manifest.participationRegistry, address(participation));
        assertEq(manifest.evidenceRegistry, address(evidence));
    }

    /// @notice FR-07 step 1: a per-company pause stops settlement and unpausing restores it.
    function test_pause_stops_settlement_and_unpause_restores_it() public {
        vm.prank(controllerA);
        registry.pause(companyA);
        assertTrue(registry.isPaused(companyA));

        bytes32 requestId = _requestId("paused");
        uint256 id = _obligationWithCategory(requestId, contractor, 5e6, CATEGORY_COMP);
        PaymentApprovalLib.PaymentApproval memory approval = _approval(id, requestId, contractor, 5e6, CATEGORY_COMP);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(execKey);
        vm.expectRevert(abi.encodeWithSelector(ExecutionModule.CompanyPaused.selector, companyA));
        moduleA.executePayment(approval, sig);

        vm.prank(controllerA);
        registry.unpause(companyA);

        PaymentApprovalLib.PaymentApproval memory fresh = _approval(id, requestId, contractor, 5e6, CATEGORY_COMP);
        bytes memory freshSig = _sign(controllerAKey, moduleA.approvalDigest(fresh));
        vm.prank(execKey);
        moduleA.executePayment(fresh, freshSig);

        assertEq(usd.balanceOf(contractor), 5e6, "settled after unpause");
    }

    /// @notice Only the controller may pause, and a pause bumps the epoch.
    function test_only_the_controller_pauses() public {
        uint256 epochBefore = registry.controlVersion(companyA);

        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(CompanyRegistry.NotController.selector, companyA));
        registry.pause(companyA);

        vm.prank(controllerA);
        registry.pause(companyA);
        assertEq(registry.controlVersion(companyA), epochBefore + 1);
    }

    /// @notice A founder rotation does not disturb the mandate's own lifecycle: the new founder
    ///         governs every module the old one did.
    function test_new_founder_governs_every_module() public {
        vm.prank(controllerA);
        governance.proposeFounder(companyA, controllerB);
        vm.warp(block.timestamp + governance.DEFAULT_PROPOSE_DELAY());
        vm.prank(controllerB);
        governance.acceptFounder(companyA);

        vm.prank(controllerB);
        mandates.suspend(companyA);
        assertEq(uint8(mandates.mandateOf(mandateA).status), uint8(MandateRegistry.Status.Suspended));

        vm.prank(controllerA);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.NotController.selector, companyA));
        mandates.resume(companyA);
    }
}
