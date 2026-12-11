// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title BlocklistERC20
/// @notice A 6-decimal stablecoin that refuses to move funds for addresses its issuer has blocked,
///         the model FiatToken-style tokens (USDC, tUSD8) implement.
/// @dev A blocklisted sender or recipient makes `transfer` revert, so the failure surfaces at
///      settlement rather than at approval time. Test use only.
contract BlocklistERC20 is ERC20 {
    error Blocked(address account);

    uint8 private immutable _decimals;

    mapping(address account => bool) public blocked;

    constructor(string memory name_, string memory symbol_, uint8 decimals_) ERC20(name_, symbol_) {
        _decimals = decimals_;
    }

    function decimals() public view override returns (uint8) {
        return _decimals;
    }

    function setBlocked(address account, bool blocked_) external {
        blocked[account] = blocked_;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function burn(address from, uint256 amount) external {
        _burn(from, amount);
    }

    function _update(address from, address to, uint256 value) internal override {
        if (blocked[from]) revert Blocked(from);
        if (blocked[to]) revert Blocked(to);
        super._update(from, to, value);
    }
}
