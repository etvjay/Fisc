// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {CompanyFactory} from "../src/CompanyFactory.sol";
import {CompanyRegistry} from "../src/CompanyRegistry.sol";
import {CompanyNFT} from "../src/CompanyNFT.sol";
import {FounderGovernance} from "../src/FounderGovernance.sol";
import {AppointmentRegistry} from "../src/AppointmentRegistry.sol";
import {MandateRegistry} from "../src/MandateRegistry.sol";
import {ParticipantRegistry} from "../src/ParticipantRegistry.sol";
import {ParticipationRegistry} from "../src/ParticipationRegistry.sol";
import {EvidenceRegistry} from "../src/EvidenceRegistry.sol";

/// @title FinishV3
/// @notice Completes a v3 deployment whose broadcast stopped part-way for want of gas.
/// @dev DeployV3 spends the whole set in one broadcast. On Aevum it ran out of native token after
///      seven modules, leaving ParticipantRegistry, ParticipationRegistry, EvidenceRegistry and the
///      factory undeployed, with the seven already mined perfectly usable. Redeploying everything
///      would cost twice what the wallet holds, so this deploys only what is missing, wires it as
///      `SystemBootstrap.deploy` does, and reads the wiring back instead of trusting the transcript.
///
///      Every existing address is passed in, never guessed, and any address without code aborts.
contract FinishV3 is Script {
    error NoCode(string which, address at);
    error WiringFailed(string what);

    struct Ctx {
        CompanyRegistry registry;
        CompanyNFT nft;
        FounderGovernance governance;
        address agents;
        address appointments;
        address mandates;
        address obligations;
        ParticipantRegistry participants;
        ParticipationRegistry participation;
        EvidenceRegistry evidence;
        CompanyFactory factory;
    }

    function run() external {
        string memory profile = vm.envOr("CHAIN_PROFILE", string("v3-aevm"));
        uint256 deployerKey = _deployerKey(profile);
        Ctx memory c = _readExisting();
        uint256 companyCount =
            vm.parseJsonUint(vm.readFile("./script/config/companies.json"), string.concat(".profiles.", profile, ".count"));

        vm.startBroadcast(deployerKey);
        _deployMissing(c);
        _wire(c);
        uint256[] memory ids = _createCompanies(c, profile, companyCount, vm.addr(deployerKey));
        vm.stopBroadcast();

        _verify(c, ids);
        _report(c, ids);
    }

    function _deployerKey(string memory profile) private view returns (uint256) {
        string memory chainJson = vm.readFile("./script/config/chain.json");
        require(
            block.chainid == vm.parseJsonUint(chainJson, string.concat(".chains.", profile, ".chainId")),
            "chain id does not match CHAIN_PROFILE"
        );
        string memory keyName = vm.parseJsonString(chainJson, string.concat(".chains.", profile, ".deployerKeyEnv"));
        return vm.envUint(keyName);
    }

    function _readExisting() private view returns (Ctx memory c) {
        c.registry = CompanyRegistry(vm.envAddress("V3_REGISTRY"));
        c.nft = CompanyNFT(vm.envAddress("V3_NFT"));
        c.governance = FounderGovernance(vm.envAddress("V3_GOVERNANCE"));
        c.agents = vm.envAddress("V3_AGENTS");
        c.appointments = vm.envAddress("V3_APPOINTMENTS");
        c.mandates = vm.envAddress("V3_MANDATES");
        c.obligations = vm.envAddress("V3_OBLIGATIONS");

        _requireCode("registry", address(c.registry));
        _requireCode("nft", address(c.nft));
        _requireCode("governance", address(c.governance));
        _requireCode("agents", c.agents);
        _requireCode("appointments", c.appointments);
        _requireCode("mandates", c.mandates);
        _requireCode("obligations", c.obligations);
    }

    function _deployMissing(Ctx memory c) private {
        // Idempotent: a piece that already has code at the address we were handed is reused rather
        // than paid for twice. A previous attempt can leave any subset of the three deployed.
        c.participants = ParticipantRegistry(_reuseOrDeploy("V3_PARTICIPANTS"));
        if (address(c.participants) == address(0)) c.participants = new ParticipantRegistry(c.registry);

        c.participation = ParticipationRegistry(_reuseOrDeploy("V3_PARTICIPATION"));
        if (address(c.participation) == address(0)) {
            c.participation = new ParticipationRegistry(c.registry, c.participants);
        }

        c.evidence = EvidenceRegistry(_reuseOrDeploy("V3_EVIDENCE"));
        if (address(c.evidence) == address(0)) c.evidence = new EvidenceRegistry(c.registry);
        c.factory = new CompanyFactory(
            CompanyFactory.Modules({
                nft: address(c.nft),
                registry: address(c.registry),
                governance: address(c.governance),
                agents: c.agents,
                appointments: c.appointments,
                mandates: c.mandates,
                obligations: c.obligations,
                participants: address(c.participants),
                participation: address(c.participation),
                evidence: address(c.evidence)
            })
        );
    }

    function _wire(Ctx memory c) private {
        c.nft.bindFactory(address(c.factory));
        c.governance.bindFactory(address(c.factory));
        c.registry.initialize(address(c.factory), address(c.governance), c.appointments, c.mandates);
        MandateRegistry(c.mandates).setAppointments(c.appointments);
        AppointmentRegistry(c.appointments).setMandateRegistry(c.mandates);
    }

    function _createCompanies(Ctx memory c, string memory profile, uint256 count, address deployer)
        private
        returns (uint256[] memory ids)
    {
        ids = new uint256[](count);
        string memory companiesJson = vm.readFile("./script/config/companies.json");
        for (uint256 i = 0; i < count; ++i) {
            string memory base = string.concat(".profiles.", profile, ".company", vm.toString(i));
            string memory name = vm.parseJsonString(companiesJson, string.concat(base, ".name"));
            string memory raw = vm.parseJsonString(companiesJson, string.concat(base, ".controller"));
            address controller = bytes(raw).length == 0 ? deployer : vm.parseAddress(raw);
            (ids[i],,,) = c.factory.createCompany(name, controller);
        }
    }

    function _verify(Ctx memory c, uint256[] memory ids) private view {
        if (c.registry.governance() != address(c.governance)) revert WiringFailed("registry.governance");
        if (c.registry.factory() != address(c.factory)) revert WiringFailed("registry.factory");
        if (c.governance.factory() != address(c.factory)) revert WiringFailed("governance.factory");
        if (address(c.factory.participants()) != address(c.participants)) revert WiringFailed("participants");
        if (address(c.factory.participation()) != address(c.participation)) revert WiringFailed("participation");
        if (address(c.factory.evidence()) != address(c.evidence)) revert WiringFailed("evidence");
        for (uint256 i = 0; i < ids.length; ++i) {
            if (c.registry.controllerOf(ids[i]) == address(0)) revert WiringFailed("controller");
            if (c.registry.manifestVersionOf(ids[i]) != 1) revert WiringFailed("manifest");
        }
    }

    function _report(Ctx memory c, uint256[] memory ids) private view {
        console2.log("COMPANY_FACTORY       ", address(c.factory));
        console2.log("PARTICIPANT_REGISTRY  ", address(c.participants));
        console2.log("PARTICIPATION_REGISTRY", address(c.participation));
        console2.log("EVIDENCE_REGISTRY     ", address(c.evidence));
        for (uint256 i = 0; i < ids.length; ++i) {
            console2.log("company", ids[i]);
            console2.log("  treasury", c.registry.treasuryOf(ids[i]));
            console2.log("  module  ", c.registry.executionModuleOf(ids[i]));
        }
    }

    /// @dev An address passed in that already has code is reused; anything else means deploy it.
    function _reuseOrDeploy(string memory envName) private view returns (address at) {
        at = vm.envOr(envName, address(0));
        if (at.code.length == 0) return address(0);
    }

    function _requireCode(string memory which, address at) private view {
        if (at.code.length == 0) revert NoCode(which, at);
    }
}
