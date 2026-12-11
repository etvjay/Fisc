// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title CompanyTreasury
/// @notice Custody for one company's ERC-20 balance.
/// @dev The only outflow path is `execute`, callable exclusively by the company's ExecutionModule.
///      There is deliberately no owner, no sweep and no arbitrary-call entry point: nothing but
///      the module can move funds, and the module can only move them under a verified approval.
///
///      `execute` measures both balances around the transfer, because a token can charge a fee and
///      deliver less than it was asked to deliver. The module charges the mandate and marks the
///      obligation for the amount it requested, so a short delivery would settle an obligation the
///      company has not actually discharged. It reverts instead: an obligation of X is settled by
///      delivering X, and a token that cannot do that is a token this company cannot pay with.
contract CompanyTreasury {
    using SafeERC20 for IERC20;

    error NotExecutionModule();
    error ZeroRecipient();
    /// @notice The recipient gained less than the amount the module asked the treasury to send.
    error TransferShortfall(address asset, address recipient, uint256 requested, uint256 received);
    /// @notice This treasury lost more than the amount the module asked it to send, so the cap
    ///         counters would understate what the company spent.
    error TransferOverdraw(address asset, uint256 requested, uint256 debited);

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
    /// @dev Measures both sides of the transfer rather than trusting it to have moved the amount it
    ///      was given. The recipient must gain `amount` — a fee-on-transfer token takes its cut out
    ///      of the amount in flight, so `transfer` succeeds while the payee receives less, and
    ///      settling that would record an obligation as paid while the beneficiary is still owed part
    ///      of it. This treasury must also lose no more than `amount`: a token that charges the fee
    ///      to the sender moves more money than the module charged the caps, so the counter would
    ///      understate what the company spent. Either way the whole settlement reverts, which is why
    ///      a shortfall leaves no cap charged and nothing marked settled.
    function execute(address asset, address recipient, uint256 amount) external onlyModule {
        if (recipient == address(0)) revert ZeroRecipient();
        IERC20 token = IERC20(asset);
        uint256 heldBefore = token.balanceOf(address(this));
        uint256 before = token.balanceOf(recipient);
        token.safeTransfer(recipient, amount);
        uint256 afterBalance = token.balanceOf(recipient);
        uint256 heldAfter = token.balanceOf(address(this));

        // A token may also debit either party mid-transfer. Reading a fall as zero reports a mismatch
        // rather than panicking on an underflow, which is the same refusal with a clearer reason.
        uint256 received = afterBalance > before ? afterBalance - before : 0;
        if (received < amount) revert TransferShortfall(asset, recipient, amount, received);

        uint256 debited = heldBefore > heldAfter ? heldBefore - heldAfter : 0;
        if (debited > amount) revert TransferOverdraw(asset, amount, debited);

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
