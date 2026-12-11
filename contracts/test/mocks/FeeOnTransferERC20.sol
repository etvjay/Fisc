// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title FeeOnTransferERC20
/// @notice A 6-decimal stablecoin that keeps a basis-point fee on every transfer, so the recipient
///         receives less than the sender was asked to send.
/// @dev The fee is debited from the same amount the caller transfers and credited to `feeCollector`,
///      which is how the common fee-on-transfer tokens on the market behave: `transfer(to, x)` leaves
///      the sender by `x` and lands `x - fee` at `to`. Mint and burn are not taxed, so a treasury can
///      be funded for exactly the amount a test expects. Test use only.
contract FeeOnTransferERC20 is ERC20 {
    error FeeTooHigh(uint256 feeBps);

    uint8 private immutable _decimals;

    /// @notice Fee charged per transfer, in basis points of the transferred amount.
    uint256 public feeBps;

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

    /// @dev Take the fee out of the transferred value. `from` is debited the full `value` across the
    ///      two updates, and `to` is credited `value - fee`.
    function _update(address from, address to, uint256 value) internal override {
        uint256 fee = (from == address(0) || to == address(0)) ? 0 : feeOn(value);
        if (fee != 0) {
            super._update(from, feeCollector, fee);
            value -= fee;
        }
        super._update(from, to, value);
    }
}
