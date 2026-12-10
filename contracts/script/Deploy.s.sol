// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {SystemBootstrap} from "../src/libraries/SystemBootstrap.sol";
import {CompanyFactory} from "../src/CompanyFactory.sol";
import {SystemBootstrap} from "../src/libraries/SystemBootstrap.sol";

/// @title Deploy
/// @notice Deploys the shared registry set plus one company. Chain values come from chain.json.
/// @dev Usage:
///        forge script script/Deploy.s.sol --rpc-url $RPC --broadcast --legacy [--verify]
///      Every chain-specific value (rpc, chain id, explorer, tUSD8) is read from
///      `script/config/chain.json` under `CHAIN_PROFILE`; the private key is read from the env var
///      that file names. Nothing here assumes a network.
contract Deploy is Script {
    function run() external returns (address factory, uint256 companyId, address treasury, address module) {
        string memory profile = vm.envOr("CHAIN_PROFILE", string("local-anvil"));
        string memory json = vm.readFile("./script/config/chain.json");

        uint256 expectedChainId = vm.parseJsonUint(json, string.concat(".chains.", profile, ".chainId"));
        require(block.chainid == expectedChainId, "chain id does not match CHAIN_PROFILE");

        string memory keyName = vm.parseJsonString(json, string.concat(".chains.", profile, ".deployerKeyEnv"));
        uint256 deployerKey = vm.envUint(keyName);
        address controller = vm.addr(deployerKey);

        console2.log("profile    ", profile);
        console2.log("chainId    ", block.chainid);
        console2.log("deployer   ", controller);

        vm.startBroadcast(deployerKey);
        CompanyFactory f = SystemBootstrap.deploy();
        (uint256 id, , address t, address m) = f.createCompany("Northstar Labs", controller);
        vm.stopBroadcast();

        factory = address(f);
        companyId = id;
        treasury = t;
        module = m;

        console2.log("CompanyFactory      ", factory);
        console2.log("CompanyNFT          ", address(f.nft()));
        console2.log("CompanyRegistry     ", address(f.registry()));
        console2.log("AgentIdentity       ", address(f.agents()));
        console2.log("AppointmentRegistry ", address(f.appointments()));
        console2.log("MandateRegistry     ", address(f.mandates()));
        console2.log("ObligationManager   ", address(f.obligations()));
        console2.log("--- company ---");
        console2.log("companyId           ", companyId);
        console2.log("treasury            ", treasury);
        console2.log("executionModule     ", module);
    }
}
