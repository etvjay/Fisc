// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {SystemBootstrap} from "../src/libraries/SystemBootstrap.sol";
import {CompanyFactory} from "../src/CompanyFactory.sol";
import {MockERC20} from "../test/mocks/MockERC20.sol";

/// @title V3Provision
/// @notice Local-only mirror of the v3 state the migration funds, for rehearsing before it is live.
/// @dev One company holding 0.4 tUSD8, which is the whole of what v2 company 2 can relinquish. A
///      demo rehearsed with more than that is not a rehearsal of this deployment.
///
///      Usage: forge script script/V3Provision.s.sol --rpc-url $ANVIL --broadcast --legacy
contract V3Provision is Script {
    function run() external {
        uint256 deployerKey = vm.envUint("ANVIL_PRIVATE_KEY");
        address deployer = vm.addr(deployerKey);
        uint256 funding = vm.envOr("V3_FUNDING", uint256(400_000));

        vm.startBroadcast(deployerKey);

        CompanyFactory factory = SystemBootstrap.deploy();
        MockERC20 usd = new MockERC20("tUSD8", "tUSD8", 6);

        (uint256 company1,, address treasury1,) = factory.createCompany("Northstar Labs", deployer);
        usd.mint(treasury1, funding);

        vm.stopBroadcast();

        console2.log("FACTORY      ", address(factory));
        console2.log("REGISTRY     ", address(factory.registry()));
        console2.log("NFT          ", address(factory.nft()));
        console2.log("GOVERNANCE   ", address(factory.governance()));
        console2.log("AGENTS       ", address(factory.agents()));
        console2.log("APPOINTMENTS ", address(factory.appointments()));
        console2.log("MANDATES     ", address(factory.mandates()));
        console2.log("OBLIGATIONS  ", address(factory.obligations()));
        console2.log("PARTICIPANTS ", address(factory.participants()));
        console2.log("PARTICIPATION", address(factory.participation()));
        console2.log("EVIDENCE     ", address(factory.evidence()));
        console2.log("TOKEN        ", address(usd));
        console2.log("COMPANY1     ", company1);
        console2.log("TREASURY1    ", treasury1);
        console2.log("MODULE1      ", factory.registry().executionModuleOf(company1));
        console2.log("funded       ", usd.balanceOf(treasury1));
    }
}
