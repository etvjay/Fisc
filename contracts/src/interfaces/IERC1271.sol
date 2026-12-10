// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IERC1271
/// @notice The standard interface a contract controller (a Safe, a board, a threshold signer)
///         implements so the rest of the system can ask it one question: did you authorise this?
/// @dev `isValidSignature` must return `0x1626ba7e` for yes. Any other return value, a revert, or a
///      short return is a no. None of those cases may be read as "try ecrecover instead".
interface IERC1271 {
    function isValidSignature(bytes32 hash, bytes memory signature) external view returns (bytes4 magicValue);
}
