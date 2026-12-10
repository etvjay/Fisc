// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {CompanyFactory} from "../src/CompanyFactory.sol";
import {SystemBootstrap} from "../src/libraries/SystemBootstrap.sol";

/// @title DeployV3
/// @notice Deploys the full v3 module set and creates N companies, all from configuration.
/// @dev Usage:
///        CHAIN_PROFILE=aevm-testnet forge script script/DeployV3.s.sol \
///            --rpc-url $RPC --broadcast --legacy [--verify]
///
///      Nothing chain-specific lives in this file. `script/config/chain.json` supplies the chain id,
///      RPC, explorer and the *name of the environment variable* holding the deployer key; this
///      script reads that variable and never prints it. `script/config/companies.json` supplies the
///      companies to create, keyed by the same profile.
///
///      The full set is deployed by the factory's constructor in one transaction: CompanyNFT,
///      CompanyRegistry, FounderGovernance, AgentIdentity, AppointmentRegistry, MandateRegistry,
///      ObligationManager, ParticipationRegistry, EvidenceRegistry. Governance is wired into the
///      registry there, so `controllerOf` delegates from the first company onward and there is no
///      window in which a raw controller address is authoritative.
///
///      Each company is still created atomically: NFT, company id, treasury, execution module,
///      manifest and founder registration land in a single `createCompany` call, or none of them do.
contract DeployV3 is Script {
    uint256 internal constant MAX_COMPANIES = 16;

    struct Deployment {
        address factory;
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

    function run() external returns (Deployment memory deployment, uint256[] memory companyIds) {
        string memory profile = vm.envOr("CHAIN_PROFILE", string("local-anvil"));
        string memory chainJson = vm.readFile("./script/config/chain.json");
        string memory companiesJson = vm.readFile("./script/config/companies.json");

        uint256 expectedChainId = vm.parseJsonUint(chainJson, string.concat(".chains.", profile, ".chainId"));
        require(block.chainid == expectedChainId, "chain id does not match CHAIN_PROFILE");

        string memory keyName = vm.parseJsonString(chainJson, string.concat(".chains.", profile, ".deployerKeyEnv"));
        uint256 deployerKey = vm.envUint(keyName);
        address deployer = vm.addr(deployerKey);

        uint256 companyCount = vm.parseJsonUint(companiesJson, string.concat(".profiles.", profile, ".count"));
        require(companyCount > 0 && companyCount <= MAX_COMPANIES, "company count out of range");

        console2.log("profile    ", profile);
        console2.log("chainId    ", block.chainid);
        console2.log("deployer   ", deployer);
        console2.log("companies  ", companyCount);

        vm.startBroadcast(deployerKey);
        CompanyFactory factory = SystemBootstrap.deploy();
        companyIds = _createCompanies(factory, companiesJson, profile, companyCount, deployer);
        vm.stopBroadcast();

        deployment = Deployment({
            factory: address(factory),
            nft: address(factory.nft()),
            registry: address(factory.registry()),
            governance: address(factory.governance()),
            agents: address(factory.agents()),
            appointments: address(factory.appointments()),
            mandates: address(factory.mandates()),
            obligations: address(factory.obligations()),
            participants: address(factory.participants()),
            participation: address(factory.participation()),
            evidence: address(factory.evidence())
        });

        // Read back what was actually deployed. A constructor that silently skipped a module would
        // otherwise print a plausible-looking zero and read as success.
        require(deployment.governance != address(0), "governance not deployed");
        require(deployment.participants != address(0), "participants not deployed");
        require(deployment.participation != address(0), "participation not deployed");
        require(deployment.evidence != address(0), "evidence not deployed");
        require(factory.registry().governance() == address(factory.governance()), "governance not wired");
        for (uint256 i = 0; i < companyIds.length; ++i) {
            require(factory.registry().controllerOf(companyIds[i]) != address(0), "controller not resolved");
            require(factory.registry().manifestVersionOf(companyIds[i]) == 1, "manifest not attached");
        }

        _report(deployment);
    }

    /// @dev Split out of `run` to keep its frame within stack limits.
    function _createCompanies(
        CompanyFactory factory,
        string memory companiesJson,
        string memory profile,
        uint256 count,
        address deployer
    ) private returns (uint256[] memory ids) {
        ids = new uint256[](count);
        for (uint256 i = 0; i < count; ++i) {
            string memory base = string.concat(".profiles.", profile, ".company", vm.toString(i));
            string memory name = vm.parseJsonString(companiesJson, string.concat(base, ".name"));
            string memory raw = vm.parseJsonString(companiesJson, string.concat(base, ".controller"));
            address controller = bytes(raw).length == 0 ? deployer : vm.parseAddress(raw);

            (uint256 companyId,,,) = factory.createCompany(name, controller);
            ids[i] = companyId;

            console2.log("--- company ---");
            console2.log("companyId ", companyId);
            console2.log("name      ", name);
            console2.log("controller", controller);
            console2.log("treasury  ", factory.registry().treasuryOf(companyId));
            console2.log("module    ", factory.registry().executionModuleOf(companyId));
        }
    }

    function _report(Deployment memory deployment) private pure {
        console2.log("=== v3 modules ===");
        console2.log("CompanyFactory        ", deployment.factory);
        console2.log("CompanyNFT            ", deployment.nft);
        console2.log("CompanyRegistry       ", deployment.registry);
        console2.log("FounderGovernance     ", deployment.governance);
        console2.log("AgentIdentity         ", deployment.agents);
        console2.log("AppointmentRegistry   ", deployment.appointments);
        console2.log("MandateRegistry       ", deployment.mandates);
        console2.log("ObligationManager     ", deployment.obligations);
        console2.log("ParticipantRegistry   ", deployment.participants);
        console2.log("ParticipationRegistry ", deployment.participation);
        console2.log("EvidenceRegistry      ", deployment.evidence);
    }
}
