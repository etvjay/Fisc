// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title CompanyTreasury
/// @notice Custody for one company's ERC-20 balance.
/// @dev The only outflow path is `execute`, callable exclusively by the company's ExecutionModule.
///      There is deliberately no owner, no sweep and no arbitrary-call entry point: nothing but
///      the module can move funds, and the module can only move them under a verified approval.
contract CompanyTreasury {
    using SafeERC20 for IERC20;

    error NotExecutionModule();
    error ZeroRecipient();

    address public immutable executionModule;

    event PaymentExecuted(address indexed asset, address indexed recipient, uint256 amount);

    constructor() {
        executionModule = msg.sender;
    }

    modifier onlyModule() {
        if (msg.sender != executionModule) revert NotExecutionModule();
        _;
    }

    /// @notice Move `amount` of `asset` to `recipient`. ExecutionModule only.
    function execute(address asset, address recipient, uint256 amount) external onlyModule {
        if (recipient == address(0)) revert ZeroRecipient();
        IERC20(asset).safeTransfer(recipient, amount);
        emit PaymentExecuted(asset, recipient, amount);
    }

    /// @notice Balance of a given asset held by this treasury.
    function balanceOf(address asset) external view returns (uint256) {
        return IERC20(asset).balanceOf(address(this));
    }

    /// @dev ERC-20 custody only. Accidental native sends revert rather than stranding value.
    receive() external payable {
        revert NotExecutionModule();
    }
}
