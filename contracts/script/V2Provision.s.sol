// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {SystemBootstrap} from "../src/libraries/SystemBootstrap.sol";
import {CompanyFactory} from "../src/CompanyFactory.sol";
import {MockERC20} from "../test/mocks/MockERC20.sol";

/// @title V2Provision
/// @notice Local-only mirror of the live v2 state, for rehearsing `V2Demo` before it is broadcast.
/// @dev Deploys the v2 set, a 6-decimal stand-in token, two companies, and funds their treasuries
///      0.6 / 0.4 — the same split the live chain carries, because the live run has exactly 1.0
///      tUSD8 in the world and a demo that only works with more is not a demo of that system.
///
///      Usage: forge script script/V2Provision.s.sol --rpc-url $ANVIL --broadcast --legacy
///      Prints the addresses V2Demo then reads from the environment.
contract V2Provision is Script {
    function run() external {
        uint256 deployerKey = vm.envUint("ANVIL_PRIVATE_KEY");
        address deployer = vm.addr(deployerKey);

        vm.startBroadcast(deployerKey);

        CompanyFactory factory = SystemBootstrap.deploy();
        MockERC20 usd = new MockERC20("tUSD8", "tUSD8", 6);

        (uint256 company1,, address treasury1,) = factory.createCompany("Northstar Labs", deployer);
        (uint256 company2,, address treasury2,) = factory.createCompany("Northstar Ops", deployer);

        usd.mint(treasury1, 600_000);
        usd.mint(treasury2, 400_000);

        vm.stopBroadcast();

        console2.log("FACTORY      ", address(factory));
        console2.log("REGISTRY     ", address(factory.registry()));
        console2.log("NFT          ", address(factory.nft()));
        console2.log("GOVERNANCE   ", address(factory.governance()));
        console2.log("AGENTS       ", address(factory.agents()));
        console2.log("APPOINTMENTS ", address(factory.appointments()));
        console2.log("MANDATES     ", address(factory.mandates()));
        console2.log("OBLIGATIONS  ", address(factory.obligations()));
        console2.log("PARTICIPATION", address(factory.participation()));
        console2.log("EVIDENCE     ", address(factory.evidence()));
        console2.log("TOKEN        ", address(usd));
        console2.log("COMPANY1     ", company1);
        console2.log("TREASURY1    ", treasury1);
        console2.log("MODULE1      ", factory.registry().executionModuleOf(company1));
        console2.log("COMPANY2     ", company2);
        console2.log("TREASURY2    ", treasury2);
        console2.log("--- funding ---");
        console2.log("company 1 balance", usd.balanceOf(treasury1));
        console2.log("company 2 balance", usd.balanceOf(treasury2));
    }
}
