// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";

import {CompanyFactory} from "../src/CompanyFactory.sol";
import {CompanyRegistry} from "../src/CompanyRegistry.sol";
import {CompanyNFT} from "../src/CompanyNFT.sol";
import {FounderGovernance} from "../src/FounderGovernance.sol";
import {AppointmentRegistry} from "../src/AppointmentRegistry.sol";
import {MandateRegistry} from "../src/MandateRegistry.sol";
import {EvidenceRegistry} from "../src/EvidenceRegistry.sol";
import {ObligationManager} from "../src/ObligationManager.sol";
import {AgentIdentity} from "../src/AgentIdentity.sol";
import {SystemBootstrap} from "../src/libraries/SystemBootstrap.sol";
import {AcquisitionManager} from "../src/AcquisitionManager.sol";

/// @notice The bootstrap has to be finishable from part of itself: a deploy that runs out of gas
///         leaves modules on chain that cost real money to replace, so resuming must reuse them
///         rather than start beside them.
contract SystemBootstrapResumeTest is Test {
    function test_fresh_deploy_produces_a_complete_wired_set() public {
        SystemBootstrap.Set memory s = SystemBootstrap.complete(_emptySet());
        _assertComplete(s);
    }

    /// @notice The property the Aevum failure needed: given the modules already deployed, finish the
    ///         rest and wire the whole thing instead of starting over.
    function test_complete_deploys_only_what_is_missing() public {
        SystemBootstrap.Set memory landed7 = _sevenModules();

        SystemBootstrap.Set memory done = SystemBootstrap.complete(_copy(landed7));

        _assertComplete(done);
        assertEq(done.registry, landed7.registry, "registry reused");
        assertEq(done.nft, landed7.nft, "nft reused");
        assertEq(done.governance, landed7.governance, "governance reused");
        assertEq(done.agents, landed7.agents, "agents reused");
        assertEq(done.appointments, landed7.appointments, "appointments reused");
        assertEq(done.mandates, landed7.mandates, "mandates reused");
        assertEq(done.obligations, landed7.obligations, "obligations reused");
        assertTrue(done.participants != address(0), "participants deployed");
        assertTrue(done.participation != address(0), "participation deployed");
        assertTrue(done.evidence != address(0), "evidence deployed");
    }

    /// @notice A second call against the finished set must write nothing at all. This is what makes
    ///         a re-run after a success free instead of another 25M gas.
    function test_complete_is_idempotent() public {
        SystemBootstrap.Set memory s = SystemBootstrap.complete(_emptySet());
        _assertComplete(s);

        uint256 nonceBefore = vm.getNonce(address(this));
        SystemBootstrap.Set memory again = SystemBootstrap.complete(_copy(s));
        uint256 nonceAfter = vm.getNonce(address(this));

        assertEq(nonceAfter, nonceBefore, "no transactions on a finished set");
        assertEq(again.factory, s.factory, "factory unchanged");
        _assertComplete(again);
    }

    function test_present_count_counts_only_deployed_modules() public {
        SystemBootstrap.Set memory part;
        part.registry = address(new CompanyRegistry());
        part.nft = address(new CompanyNFT());
        assertEq(SystemBootstrap.presentCount(part), 2, "two present");

        part.evidence = address(new EvidenceRegistry(CompanyRegistry(part.registry)));
        assertEq(SystemBootstrap.presentCount(part), 3, "three present");
    }

    // ---------------------------------------------------------------- helpers

    function _emptySet() private pure returns (SystemBootstrap.Set memory s) {}

    function _copy(SystemBootstrap.Set memory s) private pure returns (SystemBootstrap.Set memory c) {
        c.registry = s.registry;
        c.nft = s.nft;
        c.governance = s.governance;
        c.agents = s.agents;
        c.appointments = s.appointments;
        c.mandates = s.mandates;
        c.obligations = s.obligations;
        c.participants = s.participants;
        c.participation = s.participation;
        c.evidence = s.evidence;
        c.factory = s.factory;
        c.acquisition = s.acquisition;
    }

    /// @dev Seven of the ten modules, as a run that stopped early would leave them.
    function _sevenModules() private returns (SystemBootstrap.Set memory s) {
        s.registry = address(new CompanyRegistry());
        CompanyRegistry registry = CompanyRegistry(s.registry);
        s.nft = address(new CompanyNFT());
        s.governance = address(new FounderGovernance(registry));
        s.agents = address(new AgentIdentity());
        s.appointments = address(new AppointmentRegistry(registry, AgentIdentity(s.agents)));
        s.mandates = address(new MandateRegistry(registry));
        s.obligations = address(new ObligationManager(registry, AppointmentRegistry(s.appointments)));
    }

    function _assertComplete(SystemBootstrap.Set memory s) private view {
        assertEq(SystemBootstrap.presentCount(s), SystemBootstrap.MODULE_COUNT, "eleven modules with code");
        assertTrue(s.factory.code.length > 0, "factory has code");

        CompanyFactory factory = CompanyFactory(s.factory);
        assertEq(address(factory.registry()), s.registry, "factory.registry");
        assertEq(address(factory.governance()), s.governance, "factory.governance");
        assertEq(address(factory.participants()), s.participants, "factory.participants");
        assertEq(address(factory.participation()), s.participation, "factory.participation");
        assertEq(address(factory.evidence()), s.evidence, "factory.evidence");

        CompanyRegistry registry = CompanyRegistry(s.registry);
        assertEq(registry.factory(), s.factory, "registry.factory");
        assertEq(registry.governance(), s.governance, "registry.governance");
        assertEq(CompanyNFT(s.nft).factory(), s.factory, "nft.factory");
        assertEq(FounderGovernance(s.governance).factory(), s.factory, "governance.factory");
        assertEq(address(MandateRegistry(s.mandates).appointments()), s.appointments, "mandates.appointments");
        assertEq(AppointmentRegistry(s.appointments).mandateRegistry(), s.mandates, "appointments.mandateRegistry");
        assertTrue(s.acquisition.code.length > 0, "acquisition has code");
        AcquisitionManager acquisition = AcquisitionManager(s.acquisition);
        assertEq(address(acquisition.registry()), s.registry, "acquisition.registry");
        assertEq(address(acquisition.appointments()), s.appointments, "acquisition.appointments");
        assertEq(address(acquisition.mandates()), s.mandates, "acquisition.mandates");
        assertEq(address(acquisition.obligations()), s.obligations, "acquisition.obligations");
    }
}
