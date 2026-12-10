// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CompanyNFT} from "../CompanyNFT.sol";
import {CompanyRegistry} from "../CompanyRegistry.sol";
import {FounderGovernance} from "../FounderGovernance.sol";
import {AgentIdentity} from "../AgentIdentity.sol";
import {AppointmentRegistry} from "../AppointmentRegistry.sol";
import {MandateRegistry} from "../MandateRegistry.sol";
import {ObligationManager} from "../ObligationManager.sol";
import {ParticipationRegistry} from "../ParticipationRegistry.sol";
import {EvidenceRegistry} from "../EvidenceRegistry.sol";
import {CompanyFactory} from "../CompanyFactory.sol";

/// @title SystemBootstrap
/// @notice The one canonical way to stand up a complete v2 system.
/// @dev The factory used to `new` every module in its own constructor. That made a single deploy
///      transaction, and it stopped working: nine embedded creation codes put the factory's initcode
///      at 58.5 KB against EIP-3860's 49,152-byte limit, so the deployment was rejected by the chain
///      with `max initcode size exceeded`. Splitting the deployment is not a preference, it is what
///      the limit allows.
///
///      What is preserved is the property that mattered: `registry.initialize` is the only call that
///      grants the factory its powers, it is bound to the original deployer, and it can run exactly
///      once. A factory that is never initialized can create nothing, so there is no window in which
///      a half-wired system accepts companies.
library SystemBootstrap {
    function deploy() internal returns (CompanyFactory factory) {
        CompanyRegistry registry = new CompanyRegistry();
        CompanyNFT nft = new CompanyNFT();
        FounderGovernance governance = new FounderGovernance(registry);
        AgentIdentity agents = new AgentIdentity();
        AppointmentRegistry appointments = new AppointmentRegistry(registry, agents);
        MandateRegistry mandates = new MandateRegistry(registry);
        ObligationManager obligations = new ObligationManager(registry, appointments);
        ParticipationRegistry participation = new ParticipationRegistry(registry);
        EvidenceRegistry evidence = new EvidenceRegistry(registry);

        factory = new CompanyFactory(
            CompanyFactory.Modules({
                nft: address(nft),
                registry: address(registry),
                governance: address(governance),
                agents: address(agents),
                appointments: address(appointments),
                mandates: address(mandates),
                obligations: address(obligations),
                participation: address(participation),
                evidence: address(evidence)
            })
        );

        nft.bindFactory(address(factory));
        governance.bindFactory(address(factory));
        registry.initialize(address(factory), address(governance), address(appointments), address(mandates));
    }
}
