// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title FiscToken
/// @notice A 6-decimal token this project mints itself, so a company's treasury can be funded by its
///         owner and the design documents' scale can be run on a live chain.
/// @dev Deliberately the smallest thing that is honest about what it is: no transfer fee, no
///      blocklist, no proxy, no upgrade path, no supply cap logic beyond the owner's `mint`. This is
///      a testnet token, and it is not a stand-in for the settlement rules — those live in
///      `ExecutionModule` and `MandateRegistry`, which treat any ERC-20 the same way.
///
///      The real Aevum stablecoin, tUSD8, has a fixed minter this project does not hold; that is
///      the limit this token exists to lift. `owner` is fixed at construction and can never be
///      changed, so the minting right is as narrow as it can be while still being a minting right.
contract FiscToken is ERC20 {
    address public immutable owner;
    uint8 private immutable _decimals;

    error NotOwner(address caller);

    constructor(string memory name_, string memory symbol_, uint8 decimals_) ERC20(name_, symbol_) {
        owner = msg.sender;
        _decimals = decimals_;
    }

    function decimals() public view override returns (uint8) {
        return _decimals;
    }

    function mint(address to, uint256 amount) external {
        if (msg.sender != owner) revert NotOwner(msg.sender);
        _mint(to, amount);
    }
}
