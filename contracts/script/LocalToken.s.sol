// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {MockERC20} from "../test/mocks/MockERC20.sol";

/// @notice Deploys and funds a local 6-decimal tUSD8 stand-in, for rehearsing the live flow on anvil.
/// @dev Not used against Aevum, where the real token address comes from chain.json.
contract LocalToken is Script {
    function run() external returns (address token) {
        uint256 key = vm.envUint("ANVIL_PRIVATE_KEY");
        address deployer = vm.addr(key);

        vm.startBroadcast(key);
        MockERC20 t = new MockERC20("tUSD8", "tUSD8", 6);
        t.mint(deployer, 100_000e6);
        vm.stopBroadcast();

        token = address(t);
        console2.log("MockERC20 (6dp)", token);
        console2.log("deployer balance", t.balanceOf(deployer));
    }
}
