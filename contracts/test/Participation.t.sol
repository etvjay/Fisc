// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseV2} from "./base/BaseV2.sol";
import {ParticipantRegistry} from "../src/ParticipantRegistry.sol";
import {ParticipationRegistry} from "../src/ParticipationRegistry.sol";

/// @notice Typed participation instruments and their lifecycle.
contract ParticipationTest is BaseV2 {
    uint256 internal instrumentId;
    uint256 internal participantId;

    function setUp() public override {
        super.setUp();
        vm.prank(controllerA);
        participantId = participants.register(companyA, contractor, keccak256("contractor"), keccak256("consent:p:v1"));
        vm.prank(controllerA);
        participants.setStatus(participantId, ParticipantRegistry.Status.Active);

        vm.prank(controllerA);
        instrumentId = participation.propose(
            companyA,
            participantId,
            ParticipationRegistry.InstrumentType.Compensation,
            keccak256("terms:v1"),
            uint64(block.timestamp),
            validUntil
        );
    }

    /// @notice The full lifecycle: proposed -> accepted -> active -> accrued -> terminated.
    function test_full_lifecycle() public {
        ParticipationRegistry.Instrument memory instrument = participation.instrumentOf(instrumentId);
        assertEq(uint8(instrument.status), uint8(ParticipationRegistry.Status.Proposed));
        assertEq(uint8(instrument.kind), uint8(ParticipationRegistry.InstrumentType.Compensation));
        assertEq(instrument.participant, contractor);

        vm.prank(contractor);
        participation.accept(instrumentId);
        assertEq(
            uint8(participation.instrumentOf(instrumentId).status), uint8(ParticipationRegistry.Status.Accepted)
        );

        vm.prank(controllerA);
        participation.activate(instrumentId);
        assertTrue(participation.isActive(instrumentId));

        vm.prank(controllerA);
        participation.accrue(instrumentId, 4e6);
        vm.prank(controllerA);
        participation.accrue(instrumentId, 3e6);
        assertEq(participation.accruedOf(instrumentId), 7e6);

        vm.prank(controllerA);
        participation.suspend(instrumentId);
        assertFalse(participation.isActive(instrumentId), "suspended stops accrual");

        vm.prank(controllerA);
        participation.resume(instrumentId);
        assertTrue(participation.isActive(instrumentId));

        vm.prank(controllerA);
        participation.terminate(instrumentId);
        assertEq(
            uint8(participation.instrumentOf(instrumentId).status), uint8(ParticipationRegistry.Status.Terminated)
        );
        assertEq(participation.accruedOf(instrumentId), 7e6, "accrued survives termination");
    }

    /// @notice The invariant the brief states explicitly: terminating an instrument must not delete
    ///         accrued entitlements. Fuzzed over the amount so it is not one happy example.
    function testFuzz_terminate_preserves_accrued_amount(uint256 accrued) public {
        accrued = bound(accrued, 1, type(uint128).max);

        vm.prank(contractor);
        participation.accept(instrumentId);
        vm.prank(controllerA);
        participation.activate(instrumentId);
        vm.prank(controllerA);
        participation.accrue(instrumentId, accrued);

        vm.prank(controllerA);
        participation.terminate(instrumentId);

        assertEq(participation.accruedOf(instrumentId), accrued, "accrued amount preserved exactly");
        assertEq(participation.instrumentOf(instrumentId).accruedAmount, accrued);
    }

    /// @notice Termination from Proposed also preserves whatever had accrued (here, nothing), and a
    ///         second terminate is refused rather than zeroing the record.
    function test_terminate_is_terminal() public {
        vm.prank(controllerA);
        participation.terminate(instrumentId);

        vm.prank(controllerA);
        vm.expectRevert(
            abi.encodeWithSelector(
                ParticipationRegistry.InvalidStatus.selector,
                instrumentId,
                ParticipationRegistry.Status.Terminated
            )
        );
        participation.terminate(instrumentId);
    }

    /// @notice Only the participant may accept.
    function test_only_the_participant_accepts() public {
        vm.prank(attacker);
        vm.expectRevert(
            abi.encodeWithSelector(ParticipationRegistry.NotParticipant.selector, instrumentId, attacker)
        );
        participation.accept(instrumentId);
    }

    /// @notice Accrual requires an Active instrument: an unaccepted offer cannot accrue.
    function test_accrual_requires_activation() public {
        vm.prank(controllerA);
        vm.expectRevert(
            abi.encodeWithSelector(
                ParticipationRegistry.InvalidStatus.selector,
                instrumentId,
                ParticipationRegistry.Status.Proposed
            )
        );
        participation.accrue(instrumentId, 1e6);
    }

    /// @notice Only the controller may propose, accrue, or terminate.
    function test_governance_actions_are_controller_only() public {
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(ParticipationRegistry.NotController.selector, companyA));
        participation.terminate(instrumentId);

        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(ParticipationRegistry.NotController.selector, companyA));
        participation.accrue(instrumentId, 1e6);
    }

    /// @notice Instruments are enumerable per company, which is what an indexer reads.
    function test_instruments_are_enumerable() public {
        uint256[] memory ids = participation.instrumentsOf(companyA);
        assertEq(ids.length, 1);
        assertEq(ids[0], instrumentId);
    }
}
