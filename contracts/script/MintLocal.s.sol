// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import {Script, console2} from "forge-std/Script.sol";
import {MockERC20} from "../test/mocks/MockERC20.sol";
contract Mint is Script {
    function run() external {
        uint256 k = vm.envUint("ANVIL_PRIVATE_KEY");
        vm.startBroadcast(k);
        MockERC20 usd = new MockERC20("tUSD8", "tUSD8", 6);
        usd.mint(vm.addr(k), 1_000_000);
        vm.stopBroadcast();
        console2.log("TOKEN", address(usd));
    }
}
