// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";

import {SystemBootstrap} from "../src/libraries/SystemBootstrap.sol";
import {CompanyFactory} from "../src/CompanyFactory.sol";
import {CompanyRegistry} from "../src/CompanyRegistry.sol";
import {MockERC20} from "../test/mocks/MockERC20.sol";

/// @title V4Provision
/// @notice Local-only: a fresh v4 set and the state V4Live expects, for rehearsing before the live run.
/// @dev This script deploys. It is for `anvil --hardfork shanghai`, never for Aevum — the live set
///      already exists and V4Live reads it from a deployment file.
///
///      The controller is minted exactly 0.25 tUSD8, which is the whole of what the live controller
///      holds. A scenario rehearsed with more than that is not a rehearsal of this deployment.
///
///      It writes `deployments/v4-<chainId>.json` in the same shape as `aevum-testnet-v4.json`, so
///      V4Live takes its addresses from a file either way and the two runs differ only in the chain.
///
///      Usage:
///        CHAIN_PROFILE=v4-anvil anvil --chain-id 31337 ... then
///        forge script script/V4Provision.s.sol --rpc-url http://127.0.0.1:8546 --broadcast --legacy
contract V4Provision is Script {
    uint256 internal constant CONTROLLER_TUSD8 = 250_000; // 0.25 at 6 decimals

    function run() external {
        string memory profile = vm.envOr("CHAIN_PROFILE", string("v4-anvil"));
        string memory json = vm.readFile("./script/config/chain.json");
        string memory base = string.concat(".chains.", profile, ".");

        require(block.chainid == vm.parseJsonUint(json, string.concat(base, "chainId")), "wrong chain for profile");

        uint256 key = vm.envUint(vm.parseJsonString(json, string.concat(base, "deployerKeyEnv")));
        address controller = vm.addr(key);

        vm.startBroadcast(key);

        CompanyFactory factory = SystemBootstrap.deploy();
        MockERC20 usd = new MockERC20("tUSD8", "tUSD8", 6);

        (uint256 company1,, address treasury1,) = factory.createCompany("Northstar Labs", controller);
        (uint256 company2,, address treasury2,) = factory.createCompany("Orbit Metals", controller);

        usd.mint(controller, CONTROLLER_TUSD8);

        vm.stopBroadcast();

        CompanyRegistry registry = factory.registry();

        Set memory set;
        set.registry = address(registry);
        set.factory = address(factory);
        set.governance = address(factory.governance());
        set.acquisition = address(factory.governance().acquisition());
        set.mandates = address(factory.mandates());
        set.obligations = address(factory.obligations());
        set.appointments = address(factory.appointments());
        set.agents = address(factory.agents());
        set.evidence = address(factory.evidence());
        set.usd = address(usd);
        set.controller = controller;
        set.treasury1 = treasury1;
        set.treasury2 = treasury2;
        set.module1 = registry.executionModuleOf(company1);
        set.module2 = registry.executionModuleOf(company2);

        string memory out = _deploymentJson(set);
        string memory path = string.concat("../deployments/v4-", vm.toString(block.chainid), ".json");
        vm.writeFile(path, out);

        console2.log("wrote             ", path);
        console2.log("factory           ", address(factory));
        console2.log("registry          ", address(registry));
        console2.log("governance        ", address(factory.governance()));
        console2.log("acquisition       ", address(factory.governance().acquisition()));
        console2.log("agents            ", address(factory.agents()));
        console2.log("appointments      ", address(factory.appointments()));
        console2.log("mandates          ", address(factory.mandates()));
        console2.log("obligations       ", address(factory.obligations()));
        console2.log("evidence          ", address(factory.evidence()));
        console2.log("tusd8             ", address(usd));
        console2.log("controller        ", controller);
        console2.log("company1          ", company1);
        console2.log("treasury1         ", treasury1);
        console2.log("module1           ", registry.executionModuleOf(company1));
        console2.log("company2          ", company2);
        console2.log("treasury2         ", treasury2);
        console2.log("module2           ", registry.executionModuleOf(company2));
        console2.log("controller tUSD8  ", usd.balanceOf(controller));
        console2.log("companyCount      ", registry.companyCount());
    }

    struct Set {
        address registry;
        address factory;
        address governance;
        address acquisition;
        address mandates;
        address obligations;
        address appointments;
        address agents;
        address evidence;
        address usd;
        address controller;
        address treasury1;
        address treasury2;
        address module1;
        address module2;
    }

    /// @dev Emits the SAME shape as `deployments/aevum-testnet-v4.json`: module addresses under
    ///      `contracts`, keyed by contract name, and companies keyed by id. One reader, one shape — a
    ///      local rehearsal must not need a different parser than the live record.
    function _deploymentJson(Set memory set) private view returns (string memory out) {
        out = "{\n";
        out = string.concat(out, '  "chainId": ', vm.toString(block.chainid), ",\n");
        out = string.concat(out, '  "network": "local anvil",\n');
        out = string.concat(out, '  "note": "a throwaway v4 set from script/V4Provision.s.sol, not a live deployment",\n');
        out = _kv(out, "deployer", vm.toString(set.controller));
        out = _kv(out, "tusd8", vm.toString(set.usd));
        out = string.concat(out, '  "tusd8Decimals": 6,\n');
        out = string.concat(out, '  "contracts": {\n');
        out = _kvModule(out, "CompanyRegistry", set.registry);
        out = _kvModule(out, "FounderGovernance", set.governance);
        out = _kvModule(out, "AgentIdentity", set.agents);
        out = _kvModule(out, "AppointmentRegistry", set.appointments);
        out = _kvModule(out, "MandateRegistry", set.mandates);
        out = _kvModule(out, "ObligationManager", set.obligations);
        out = _kvModule(out, "EvidenceRegistry", set.evidence);
        out = _kvModule(out, "CompanyFactory", set.factory);
        out = string.concat(out, '    "AcquisitionManager": "', vm.toString(set.acquisition), '"\n  },\n');
        out = string.concat(out, '  "companies": {\n');
        out = string.concat(out, _companyJson(1, "Northstar Labs", set.controller, set.treasury1, set.module1), ",\n");
        out = string.concat(out, _companyJson(2, "Orbit Metals", set.controller, set.treasury2, set.module2), "\n  }\n}\n");
    }

    function _kv(string memory out, string memory key, string memory value) private pure returns (string memory) {
        return string.concat(out, '  "', key, '": "', value, '",\n');
    }

    function _kvModule(string memory out, string memory key, address value) private pure returns (string memory) {
        return string.concat(out, '    "', key, '": "', vm.toString(value), '",\n');
    }

    function _companyJson(uint256 id, string memory name, address controller, address treasury, address module)
        private
        pure
        returns (string memory)
    {
        return string.concat(
            '    "',
            vm.toString(id),
            '": { "name": "',
            name,
            '", "controller": "',
            vm.toString(controller),
            '", "treasury": "',
            vm.toString(treasury),
            '", "executionModule": "',
            vm.toString(module),
            '" }'
        );
    }
}
