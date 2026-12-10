// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CompanyNFT} from "./CompanyNFT.sol";
import {CompanyRegistry} from "./CompanyRegistry.sol";
import {AgentIdentity} from "./AgentIdentity.sol";
import {AppointmentRegistry} from "./AppointmentRegistry.sol";
import {MandateRegistry} from "./MandateRegistry.sol";
import {ObligationManager} from "./ObligationManager.sol";
import {ExecutionModule} from "./ExecutionModule.sol";
import {ICompanyRegistry} from "./interfaces/ICompanyRegistry.sol";

/// @title CompanyFactory
/// @notice Deploys the full set of shared registries once, and creates one company atomically.
/// @dev The shared registries are deployed by this factory so a single deploy script produces a
///      coherent system. `createCompany` is one transaction: it mints the identity NFT, binds a
///      permanent company id, deploys the company's treasury and execution module, and attaches the
///      module manifest. If any step reverts, the whole company creation reverts with it.
contract CompanyFactory {
    error ZeroController();

    CompanyNFT public immutable nft;
    CompanyRegistry public immutable registry;
    AgentIdentity public immutable agents;
    AppointmentRegistry public immutable appointments;
    MandateRegistry public immutable mandates;
    ObligationManager public immutable obligations;

    event CompanyCreated(
        uint256 indexed companyId,
        uint256 indexed tokenId,
        address indexed controller,
        address treasury,
        address executionModule,
        string name
    );

    constructor() {
        nft = new CompanyNFT();
        registry = new CompanyRegistry();
        agents = new AgentIdentity();
        appointments = new AppointmentRegistry(registry, agents);
        mandates = new MandateRegistry(registry);
        obligations = new ObligationManager(registry, appointments);

        registry.setControlMutator(address(appointments), true);
        registry.setControlMutator(address(mandates), true);
    }

    /// @notice Create a company owned by `controller`. Everything lands in one transaction.
    function createCompany(string calldata name, address controller)
        external
        returns (uint256 companyId, uint256 tokenId, address treasury, address executionModule)
    {
        if (controller == address(0)) revert ZeroController();

        tokenId = nft.mint(controller, name);
        companyId = registry.register(tokenId, controller);

        ExecutionModule module = new ExecutionModule(registry, appointments, mandates, obligations, companyId);
        executionModule = address(module);
        treasury = address(module.treasury());

        registry.setManifest(
            companyId,
            ICompanyRegistry.ModuleManifest({
                treasury: treasury,
                executionModule: executionModule,
                obligationManager: address(obligations),
                mandateRegistry: address(mandates),
                appointmentRegistry: address(appointments)
            })
        );

        emit CompanyCreated(companyId, tokenId, controller, treasury, executionModule, name);
    }
}
