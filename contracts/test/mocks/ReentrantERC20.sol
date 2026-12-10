// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

interface IAttackable {
    function attack() external;
}

/// @title ReentrantERC20
/// @notice Malicious ERC-20 that calls back into the settlement module during `transferFrom`.
/// @dev Used only to prove the reentrancy guard holds. On every transfer initiated to a configured
///      target it fires a callback, which the test points back at `ExecutionModule.executePayment`.
contract ReentrantERC20 is ERC20 {
    address public target;
    bool public reentered;
    bool public reentrySucceeded;
    bytes public lastError;

    constructor() ERC20("Reentrant", "REENT") {}

    function decimals() public view override returns (uint8) {
        return 8;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function setTarget(address target_) external {
        target = target_;
    }

    function _update(address from, address to, uint256 value) internal override {
        if (target != address(0) && !reentered) {
            reentered = true;
            (bool ok, bytes memory data) = target.call(abi.encodeWithSignature("reenter()"));
            if (!ok) {
                lastError = data;
            } else {
                reentrySucceeded = abi.decode(data, (bool));
            }
        }
        super._update(from, to, value);
    }
}
