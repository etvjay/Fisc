// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CompanyNFT} from "./CompanyNFT.sol";
import {CompanyRegistry} from "./CompanyRegistry.sol";
import {FounderGovernance} from "./FounderGovernance.sol";
import {AgentIdentity} from "./AgentIdentity.sol";
import {AppointmentRegistry} from "./AppointmentRegistry.sol";
import {MandateRegistry} from "./MandateRegistry.sol";
import {ObligationManager} from "./ObligationManager.sol";
import {ParticipantRegistry} from "./ParticipantRegistry.sol";
import {ParticipationRegistry} from "./ParticipationRegistry.sol";
import {EvidenceRegistry} from "./EvidenceRegistry.sol";
import {ExecutionModule} from "./ExecutionModule.sol";
import {ICompanyRegistry} from "./interfaces/ICompanyRegistry.sol";

/// @title CompanyFactory
/// @notice Creates one company atomically against an already-deployed module set.
/// @dev `createCompany` is one transaction: it mints the identity NFT, binds a permanent company
///      id, registers the founder with governance, deploys the company's treasury and execution
///      module, and attaches the module manifest. If any step reverts, the whole creation reverts.
///
///      The shared modules are passed in rather than deployed here, because deploying ten of them
///      in this constructor exceeds EIP-3860's initcode limit (see `SystemBootstrap`, which is the
///      canonical way to deploy the set). The factory still owns company creation, and the registry
///      still refuses every mutation that does not come from it.
contract CompanyFactory {
    error ZeroController();
    error ZeroModule(string which);

    struct Modules {
        address nft;
        address registry;
        address governance;
        address agents;
        address appointments;
        address mandates;
        address obligations;
        address participants;
        address participation;
        address evidence;
    }

    CompanyNFT public immutable nft;
    CompanyRegistry public immutable registry;
    FounderGovernance public immutable governance;
    AgentIdentity public immutable agents;
    AppointmentRegistry public immutable appointments;
    MandateRegistry public immutable mandates;
    ObligationManager public immutable obligations;
    ParticipantRegistry public immutable participants;
    ParticipationRegistry public immutable participation;
    EvidenceRegistry public immutable evidence;

    event CompanyCreated(
        uint256 indexed companyId,
        uint256 indexed tokenId,
        address indexed controller,
        address treasury,
        address executionModule,
        string name
    );

    constructor(Modules memory modules) {
        if (modules.nft == address(0)) revert ZeroModule("nft");
        if (modules.registry == address(0)) revert ZeroModule("registry");
        if (modules.governance == address(0)) revert ZeroModule("governance");
        if (modules.agents == address(0)) revert ZeroModule("agents");
        if (modules.appointments == address(0)) revert ZeroModule("appointments");
        if (modules.mandates == address(0)) revert ZeroModule("mandates");
        if (modules.obligations == address(0)) revert ZeroModule("obligations");
        if (modules.participants == address(0)) revert ZeroModule("participants");
        if (modules.participation == address(0)) revert ZeroModule("participation");
        if (modules.evidence == address(0)) revert ZeroModule("evidence");

        nft = CompanyNFT(modules.nft);
        registry = CompanyRegistry(modules.registry);
        governance = FounderGovernance(modules.governance);
        agents = AgentIdentity(modules.agents);
        appointments = AppointmentRegistry(modules.appointments);
        mandates = MandateRegistry(modules.mandates);
        obligations = ObligationManager(modules.obligations);
        participants = ParticipantRegistry(modules.participants);
        participation = ParticipationRegistry(modules.participation);
        evidence = EvidenceRegistry(modules.evidence);
    }

    /// @notice Create a company owned by `controller`. Everything lands in one transaction.
    function createCompany(string calldata name, address controller)
        external
        returns (uint256 companyId, uint256 tokenId, address treasury, address executionModule)
    {
        if (controller == address(0)) revert ZeroController();

        tokenId = nft.mint(controller, name);
        companyId = registry.register(tokenId, controller);
        governance.initialize(companyId, controller);

        ExecutionModule module =
            new ExecutionModule(registry, appointments, mandates, obligations, evidence, companyId);
        executionModule = address(module);
        treasury = address(module.treasury());

        registry.setManifest(companyId, _manifestOf(treasury, executionModule));

        emit CompanyCreated(companyId, tokenId, controller, treasury, executionModule, name);
    }

    function _manifestOf(address treasury, address executionModule)
        private
        view
        returns (ICompanyRegistry.ModuleManifest memory)
    {
        return ICompanyRegistry.ModuleManifest({
            governance: address(governance),
            treasury: treasury,
            executionModule: executionModule,
            obligationManager: address(obligations),
            mandateRegistry: address(mandates),
            appointmentRegistry: address(appointments),
            participationRegistry: address(participation),
            participantRegistry: address(participants),
            evidenceRegistry: address(evidence),
            manifestVersion: 0
        });
    }
}
