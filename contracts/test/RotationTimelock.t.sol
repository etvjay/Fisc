// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseV2} from "./base/BaseV2.sol";
import {FounderGovernance} from "../src/FounderGovernance.sol";

/// @notice The rotation timelock: a nominee cannot take control the moment it is named.
/// @dev Two-step rotation without a delay is a one-step transfer wearing two names. The delay is the
///      window in which the sitting founder can see a proposal they did not make and withdraw it — so
///      these tests care about three edges (just before `readyAt`, at it, past expiry) and about the
///      proposal keeping the timings it was created under.
contract RotationTimelockTest is BaseV2 {
    uint64 internal delay;
    uint64 internal window;

    function setUp() public override {
        super.setUp();
        delay = governance.DEFAULT_PROPOSE_DELAY();
        window = governance.DEFAULT_PROPOSAL_WINDOW();
    }

    function _propose() internal returns (uint64 proposedAt) {
        proposedAt = uint64(block.timestamp);
        vm.prank(controllerA);
        governance.proposeFounder(companyA, controllerB);
    }

    // ------------------------------------------------------------------ the delay

    /// @notice The defaults are in force from the moment the company exists, so a company cannot be
    ///         created with an instant transfer just because nobody configured one.
    function test_defaults_are_set_at_initialization() public view {
        FounderGovernance.Timelock memory lock = governance.timelockOf(companyA);
        assertEq(lock.proposeDelay, governance.DEFAULT_PROPOSE_DELAY());
        assertEq(lock.proposalWindow, governance.DEFAULT_PROPOSAL_WINDOW());
        assertGt(lock.proposeDelay, 0, "an instant transfer is not the default");
    }

    /// @notice One second before maturity the nominee is refused, with the instant it may try again.
    function test_accept_before_the_delay_reverts() public {
        uint64 proposedAt = _propose();
        uint256 epochBefore = registry.controlVersion(companyA);

        vm.warp(uint256(proposedAt) + delay - 1);
        vm.prank(controllerB);
        vm.expectRevert(
            abi.encodeWithSelector(FounderGovernance.RotationNotYetDue.selector, companyA, uint256(proposedAt) + delay)
        );
        governance.acceptFounder(companyA);

        assertEq(registry.controllerOf(companyA), controllerA, "authority did not move early");
        assertEq(registry.controlVersion(companyA), epochBefore, "no epoch bump on a refused acceptance");
        assertEq(governance.pendingFounderOf(companyA), controllerB, "the proposal is still live");
    }

    /// @notice At maturity the transfer lands, and both the control epoch and the governance version
    ///         move: who governs changed, and so did the topology that decides who may.
    function test_accept_at_the_delay_succeeds_and_bumps_both_versions() public {
        uint64 proposedAt = _propose();
        uint256 epochBefore = registry.controlVersion(companyA);
        uint64 governanceBefore = registry.governanceVersion(companyA);

        vm.warp(uint256(proposedAt) + delay);
        vm.prank(controllerB);
        governance.acceptFounder(companyA);

        assertEq(registry.controllerOf(companyA), controllerB, "authority moved");
        assertEq(registry.controlVersion(companyA), epochBefore + 1, "epoch bumped");
        assertEq(registry.governanceVersion(companyA), governanceBefore + 1, "governance version bumped");
        assertEq(governance.pendingFounderOf(companyA), address(0), "proposal consumed");
        assertEq(governance.timelockOf(companyA).proposeDelay, delay, "the timelock outlives its founder");
    }

    /// @notice A proposal does not mature into a standing offer. After the window it is dead.
    function test_accept_after_expiry_reverts() public {
        uint64 proposedAt = _propose();
        uint64 expiresAt = proposedAt + delay + window;

        vm.warp(expiresAt + 1);
        vm.prank(controllerB);
        vm.expectRevert(abi.encodeWithSelector(FounderGovernance.RotationExpired.selector, companyA, expiresAt));
        governance.acceptFounder(companyA);

        assertEq(registry.controllerOf(companyA), controllerA, "authority did not move");
    }

    /// @notice An expired proposal is not merely refused at the moment of expiry: the nominee cannot
    ///         wait, retry, or re-submit to revive it. Only the founder can open a new one.
    function test_an_expired_proposal_cannot_be_revived_by_the_nominee() public {
        uint64 proposedAt = _propose();
        uint64 expiresAt = proposedAt + delay + window;
        vm.warp(expiresAt + 1);

        for (uint256 i = 0; i < 3; ++i) {
            vm.prank(controllerB);
            vm.expectRevert(abi.encodeWithSelector(FounderGovernance.RotationExpired.selector, companyA, expiresAt));
            governance.acceptFounder(companyA);
            vm.warp(block.timestamp + 1 days);
        }

        assertEq(governance.pendingFounderOf(companyA), controllerB, "the dead proposal is still recorded");
        assertEq(registry.controllerOf(companyA), controllerA, "and it still holds no authority");

        // Reviving it means proposing again, which only the founder can do — and that starts a fresh
        // delay rather than resuming the old one.
        uint64 reopened = _propose();
        vm.warp(uint256(reopened) + delay);
        vm.prank(controllerB);
        governance.acceptFounder(companyA);
        assertEq(registry.controllerOf(companyA), controllerB, "a new proposal does move authority");
    }

    // --------------------------------------------------------------- the timelock

    /// @notice The delay is a governance rule: only the founder may change it.
    function test_only_the_founder_sets_the_timelock() public {
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(FounderGovernance.NotFounder.selector, companyA, attacker));
        governance.setRotationTimelock(companyA, 0, 1 days);

        vm.prank(controllerB);
        vm.expectRevert(abi.encodeWithSelector(FounderGovernance.NotFounder.selector, companyA, controllerB));
        governance.setRotationTimelock(companyA, 0, 1 days);

        assertEq(governance.timelockOf(companyA).proposeDelay, delay, "unchanged");
    }

    /// @notice Changing the delay is a change to the rules, so it bumps the governance version and
    ///         deliberately leaves the control epoch alone: no approval is invalidated by it.
    function test_changing_the_timelock_bumps_only_the_governance_version() public {
        uint256 epochBefore = registry.controlVersion(companyA);
        uint64 governanceBefore = registry.governanceVersion(companyA);

        vm.prank(controllerA);
        governance.setRotationTimelock(companyA, 12 hours, 3 days);

        FounderGovernance.Timelock memory lock = governance.timelockOf(companyA);
        assertEq(lock.proposeDelay, 12 hours);
        assertEq(lock.proposalWindow, 3 days);
        assertEq(registry.governanceVersion(companyA), governanceBefore + 1, "rules version moved");
        assertEq(registry.controlVersion(companyA), epochBefore, "authority did not move");
    }

    /// @notice A window shorter than the delay would make every proposal unconsumable, so it is
    ///         refused rather than silently bricking rotation.
    function test_a_window_shorter_than_the_delay_is_refused() public {
        vm.prank(controllerA);
        vm.expectRevert(abi.encodeWithSelector(FounderGovernance.InvalidTimelock.selector, uint256(2 days), uint256(1 hours)));
        governance.setRotationTimelock(companyA, 2 days, 1 hours);
    }

    /// @notice Shortening the delay does not shorten a proposal already in flight. Otherwise a
    ///         founder could propose at the long delay and cut it to zero before the nominee accepted,
    ///         which is an instant transfer with a receipt.
    function test_a_shorter_timelock_does_not_shorten_a_live_proposal() public {
        uint64 proposedAt = _propose();

        vm.prank(controllerA);
        governance.setRotationTimelock(companyA, 0, 1 days);

        // Under the new rule a fresh proposal would be accept-able at once; this one is not.
        vm.prank(controllerB);
        vm.expectRevert(
            abi.encodeWithSelector(FounderGovernance.RotationNotYetDue.selector, companyA, uint256(proposedAt) + delay)
        );
        governance.acceptFounder(companyA);

        vm.warp(uint256(proposedAt) + delay);
        vm.prank(controllerB);
        governance.acceptFounder(companyA);
        assertEq(registry.controllerOf(companyA), controllerB, "accepted once it matured");
    }

    /// @notice A zero delay is reachable, but only through the governance path, so it is a deliberate
    ///         act by the sitting founder rather than something a nominee can arrange for itself.
    function test_a_zero_delay_is_reachable_only_through_governance() public {
        vm.prank(controllerA);
        governance.setRotationTimelock(companyA, 0, 1 days);

        _propose();
        vm.prank(controllerB);
        governance.acceptFounder(companyA);
        assertEq(registry.controllerOf(companyA), controllerB);
    }

    /// @notice Cancelling clears the proposal including its window: nothing survives to be accepted
    ///         later, even after the delay would have elapsed.
    function test_cancelling_clears_the_proposal_and_its_window() public {
        uint64 proposedAt = _propose();

        vm.prank(controllerA);
        governance.cancelFounderTransfer(companyA);

        FounderGovernance.Proposal memory gone = governance.pendingTransferOf(companyA);
        assertEq(gone.nominee, address(0));
        assertEq(gone.readyAt, 0);
        assertEq(gone.expiresAt, 0);

        vm.warp(uint256(proposedAt) + delay);
        vm.prank(controllerB);
        vm.expectRevert(abi.encodeWithSelector(FounderGovernance.NotPendingFounder.selector, companyA));
        governance.acceptFounder(companyA);
    }

    /// @notice The nominee can read when the proposal becomes acceptable, rather than guessing.
    function test_the_pending_window_is_readable() public {
        uint64 proposedAt = _propose();

        FounderGovernance.Proposal memory p = governance.pendingTransferOf(companyA);
        assertEq(p.nominee, controllerB);
        assertEq(p.proposedAt, proposedAt);
        assertEq(p.readyAt, proposedAt + delay);
        assertEq(p.expiresAt, proposedAt + delay + window);
    }
}
