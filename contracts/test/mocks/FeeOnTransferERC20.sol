// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title FeeOnTransferERC20
/// @notice A 6-decimal stablecoin that keeps a basis-point fee on every transfer, so the recipient
///         receives less than the sender was asked to send.
/// @dev In the default mode the fee is taken out of the amount in flight and credited to
///      `feeCollector`, which is how the common fee-on-transfer tokens behave: `transfer(to, x)`
///      leaves the sender by `x` and lands `x - fee` at `to`. With `feeFromSender` set, the payee
///      receives the full `x` and the sender is debited `x + fee` instead — the rarer shape, kept
///      because it is the one that costs the treasury more than the counter recorded. Mint and burn
///      are not taxed, so a treasury can be funded for exactly the amount a test expects.
///      Test use only.
contract FeeOnTransferERC20 is ERC20 {
    error FeeTooHigh(uint256 feeBps);

    uint8 private immutable _decimals;

    /// @notice Fee charged per transfer, in basis points of the transferred amount.
    uint256 public feeBps;

    /// @notice When true the fee is charged to the sender on top of the transfer, not deducted from
    ///         it, so the recipient is paid in full while the treasury pays more than it was asked to.
    bool public feeFromSender;

    address public immutable feeCollector;

    constructor(string memory name_, string memory symbol_, uint8 decimals_, uint256 feeBps_, address feeCollector_)
        ERC20(name_, symbol_)
    {
        _decimals = decimals_;
        feeCollector = feeCollector_;
        _setFeeBps(feeBps_);
    }

    function decimals() public view override returns (uint8) {
        return _decimals;
    }

    /// @notice Change the fee, so a test can show that a token's behaviour at execution is what is
    ///         measured rather than anything the approval recorded earlier.
    function setFeeBps(uint256 feeBps_) external {
        _setFeeBps(feeBps_);
    }

    /// @notice Charge the fee to the sender instead of deducting it from the amount in flight.
    function setFeeFromSender(bool feeFromSender_) external {
        feeFromSender = feeFromSender_;
    }

    /// @notice The fee this token would take from `amount`, as the transfer itself would compute it.
    function feeOn(uint256 amount) public view returns (uint256) {
        return (amount * feeBps) / 10_000;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function burn(address from, uint256 amount) external {
        _burn(from, amount);
    }

    function _setFeeBps(uint256 feeBps_) private {
        if (feeBps_ > 10_000) revert FeeTooHigh(feeBps_);
        feeBps = feeBps_;
    }

    /// @dev Take the fee out of the transferred value, or off the sender's balance in addition to it.
    ///      In the default mode `from` is debited the full `value` across the two updates and `to` is
    ///      credited `value - fee`; with `feeFromSender`, `to` is credited all of `value` and `from`
    ///      is debited `value + fee`.
    function _update(address from, address to, uint256 value) internal override {
        uint256 fee = (from == address(0) || to == address(0)) ? 0 : feeOn(value);
        if (fee != 0) {
            super._update(from, feeCollector, fee);
            if (!feeFromSender) value -= fee;
        }
        super._update(from, to, value);
    }
}
