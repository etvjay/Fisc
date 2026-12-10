// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";

/// @title CompanyNFT
/// @notice Soulbound identity token for a company. One token per company, minted by the factory.
/// @dev Every transfer path is refused, including approved-operator transfers. `_update` is the
///      single choke point through which OZ routes transferFrom, safeTransferFrom and internal
///      moves, so one guard closes all of them. Approvals are still permitted to be set (harmless)
///      so that an attempted operator transfer fails at the move rather than silently succeeding.
contract CompanyNFT is ERC721 {
    error CompanyNFTTransferDisabled();
    error NotFactory();
    error NotDeployer();
    error FactoryAlreadyBound();

    address public immutable deployer;
    address public factory;
    uint256 private _nextTokenId = 1;
    mapping(uint256 tokenId => string name) private _companyNames;

    constructor() ERC721("Programmable Company", "PCO") {
        deployer = msg.sender;
    }

    /// @notice Bind the only address that may mint. Once, by the deployer.
    /// @dev Modules are deployed before the factory so the factory's initcode stays under
    ///      EIP-3860's limit, so the factory address is not known when they are constructed.
    function bindFactory(address factory_) external {
        if (msg.sender != deployer) revert NotDeployer();
        if (factory != address(0)) revert FactoryAlreadyBound();
        factory = factory_;
    }

    /// @notice Mint the next identity token to `to` and return its id. Factory only.
    function mint(address to, string calldata name_) external returns (uint256 tokenId) {
        if (factory == address(0) || msg.sender != factory) revert NotFactory();
        tokenId = _nextTokenId++;
        _companyNames[tokenId] = name_;
        _mint(to, tokenId);
    }

    /// @notice Human readable company name bound to a token id.
    function companyName(uint256 tokenId) external view returns (string memory) {
        _requireOwned(tokenId);
        return _companyNames[tokenId];
    }

    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        _requireOwned(tokenId);
        return string(
            abi.encodePacked(
                'data:application/json;utf8,{"name":"',
                _companyNames[tokenId],
                '","description":"Programmable Company OS identity token. Non-transferable."}'
            )
        );
    }

    /// @dev Soulbound: any move of an existing token reverts. Minting (`from == 0`) is allowed.
    function _update(address to, uint256 tokenId, address auth) internal override returns (address) {
        address from = _ownerOf(tokenId);
        if (from != address(0)) revert CompanyNFTTransferDisabled();
        return super._update(to, tokenId, auth);
    }
}
