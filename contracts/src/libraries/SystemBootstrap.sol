// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CompanyNFT} from "../CompanyNFT.sol";
import {CompanyRegistry} from "../CompanyRegistry.sol";
import {FounderGovernance} from "../FounderGovernance.sol";
import {AgentIdentity} from "../AgentIdentity.sol";
import {AppointmentRegistry} from "../AppointmentRegistry.sol";
import {MandateRegistry} from "../MandateRegistry.sol";
import {ObligationManager} from "../ObligationManager.sol";
import {ParticipantRegistry} from "../ParticipantRegistry.sol";
import {ParticipationRegistry} from "../ParticipationRegistry.sol";
import {EvidenceRegistry} from "../EvidenceRegistry.sol";
import {AcquisitionManager} from "../AcquisitionManager.sol";
import {CompanyFactory} from "../CompanyFactory.sol";

/// @title SystemBootstrap
/// @notice The one canonical way to stand up a complete v3 system, from nothing or from part of one.
/// @dev The factory used to `new` every module in its own constructor. That made a single deploy
///      transaction, and it stopped working: the embedded creation codes put the factory's initcode
///      over EIP-3860's 49,152-byte limit, so the chain rejected it with `max initcode size exceeded`.
///      Splitting the deployment is not a preference, it is what the limit allows.
///
///      What is preserved is the property that mattered: `registry.initialize` is the only call that
///      grants the factory its powers, it is bound to the original deployer, and it can run exactly
///      once. A factory that is never initialized can create nothing, so there is no window in which
///      a half-wired system accepts companies.
///
///      `complete` is the resumable form. Given the modules that already have code, it deploys only
///      the missing ones and wires only what is not yet wired, so a deployment that ran out of gas
///      half way is finished rather than repeated. Every write is conditional on the state it would
///      overwrite, and a system that disagrees with itself is refused rather than built on top of.
library SystemBootstrap {
    error RegistryMismatch(address found, address expected);
    error FactoryMismatch(string what, address found, address expected);
    error ModuleDisagrees(string what, address onFactory, address given);

    /// @notice The ten original modules, then the factory, then the acquisition manager.
    /// @dev Deployment order is load-bearing: `DeployV3` recovers addresses from the deployer's
    ///      nonce sequence, so this order must not be rearranged without revisiting that recovery.
    ///      `acquisition` is appended after the factory rather than inserted before it, so an
    ///      eleven-slot set deployed before this module existed keeps every slot at the same nonce
    ///      and is finished by deploying one more contract instead of being re-read as a
    ///      different set.
    struct Set {
        address registry;
        address nft;
        address governance;
        address agents;
        address appointments;
        address mandates;
        address obligations;
        address participants;
        address participation;
        address evidence;
        address factory;
        address acquisition;
    }

    uint256 internal constant MODULE_COUNT = 11;

    /// @notice Deploys the whole system from nothing.
    function deploy() internal returns (CompanyFactory factory) {
        Set memory empty;
        return CompanyFactory(complete(empty).factory);
    }

    /// @notice Deploys whatever is missing from `known`, wires what is unwired, returns the full set.
    /// @dev Idempotent: passing a complete, coherent set performs no state write.
    function complete(Set memory known) internal returns (Set memory s) {
        s = known;
        CompanyRegistry registry;
        if (s.registry == address(0)) {
            registry = new CompanyRegistry();
            s.registry = address(registry);
        } else {
            registry = CompanyRegistry(s.registry);
        }

        if (s.nft == address(0)) s.nft = address(new CompanyNFT());
        if (s.governance == address(0)) s.governance = address(new FounderGovernance(registry));
        if (s.agents == address(0)) s.agents = address(new AgentIdentity());
        if (s.appointments == address(0)) {
            s.appointments = address(new AppointmentRegistry(registry, AgentIdentity(s.agents)));
        }
        if (s.mandates == address(0)) s.mandates = address(new MandateRegistry(registry));
        if (s.obligations == address(0)) {
            s.obligations = address(new ObligationManager(registry, AppointmentRegistry(s.appointments)));
        }
        if (s.participants == address(0)) s.participants = address(new ParticipantRegistry(registry));
        if (s.participation == address(0)) {
            s.participation = address(new ParticipationRegistry(registry, ParticipantRegistry(s.participants)));
        }
        if (s.evidence == address(0)) s.evidence = address(new EvidenceRegistry(registry));

        if (s.factory == address(0)) {
            CompanyFactory factory = new CompanyFactory(
                CompanyFactory.Modules({
                    nft: s.nft,
                    registry: s.registry,
                    governance: s.governance,
                    agents: s.agents,
                    appointments: s.appointments,
                    mandates: s.mandates,
                    obligations: s.obligations,
                    participants: s.participants,
                    participation: s.participation,
                    evidence: s.evidence
                })
            );
            s.factory = address(factory);
        }

        // Appended after the factory on purpose; see the struct comment. It reads the modules it
        // depends on and needs no wiring call of its own.
        if (s.acquisition == address(0)) {
            s.acquisition = address(
                new AcquisitionManager(
                    registry,
                    AppointmentRegistry(s.appointments),
                    MandateRegistry(s.mandates),
                    ObligationManager(s.obligations)
                )
            );
        }

        _wire(s);
    }

    /// @notice Number of modules (not counting the factory) that already have code.
    function presentCount(Set memory s) internal view returns (uint256 n) {
        if (s.registry.code.length != 0) ++n;
        if (s.nft.code.length != 0) ++n;
        if (s.governance.code.length != 0) ++n;
        if (s.agents.code.length != 0) ++n;
        if (s.appointments.code.length != 0) ++n;
        if (s.mandates.code.length != 0) ++n;
        if (s.obligations.code.length != 0) ++n;
        if (s.participants.code.length != 0) ++n;
        if (s.participation.code.length != 0) ++n;
        if (s.evidence.code.length != 0) ++n;
        if (s.acquisition.code.length != 0) ++n;
    }

    /// @dev Every wiring call below is one-shot on chain, so each is guarded by a read of the value
    ///      it would set. A value that is already set to something else means the set we were handed
    ///      is not the set that is on chain, and wiring on top of it would produce a system whose
    ///      immutables disagree with its registry.
    function _wire(Set memory s) private {
        CompanyRegistry registry = CompanyRegistry(s.registry);
        CompanyNFT nft = CompanyNFT(s.nft);
        FounderGovernance governance = FounderGovernance(s.governance);
        MandateRegistry mandates = MandateRegistry(s.mandates);
        AppointmentRegistry appointments = AppointmentRegistry(s.appointments);

        if (nft.factory() == address(0)) nft.bindFactory(s.factory);
        else if (nft.factory() != s.factory) revert FactoryMismatch("nft.factory", nft.factory(), s.factory);

        if (governance.factory() == address(0)) {
            governance.bindFactory(s.factory);
        } else if (governance.factory() != s.factory) {
            revert FactoryMismatch("governance.factory", governance.factory(), s.factory);
        }

        if (registry.factory() == address(0)) {
            registry.initialize(s.factory, s.governance, s.appointments, s.mandates);
        } else {
            if (registry.factory() != s.factory) revert RegistryMismatch(registry.factory(), s.factory);
            if (registry.governance() != s.governance) revert RegistryMismatch(registry.governance(), s.governance);
        }

        if (address(mandates.appointments()) == address(0)) {
            mandates.setAppointments(s.appointments);
        } else if (address(mandates.appointments()) != s.appointments) {
            revert FactoryMismatch("mandates.appointments", address(mandates.appointments()), s.appointments);
        }

        if (appointments.mandateRegistry() == address(0)) {
            appointments.setMandateRegistry(s.mandates);
        } else if (appointments.mandateRegistry() != s.mandates) {
            revert FactoryMismatch("appointments.mandateRegistry", appointments.mandateRegistry(), s.mandates);
        }

        // Governance consults the acquisition workflow at acceptance. Bound once, after both exist,
        // and only when a module was supplied, so an older set without one keeps working.
        if (s.acquisition != address(0)) {
            address bound = address(governance.acquisition());
            if (bound == address(0)) governance.bindAcquisition(s.acquisition);
            else if (bound != s.acquisition) revert FactoryMismatch("governance.acquisition", bound, s.acquisition);
        }
    }
}
