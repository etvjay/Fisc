// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

import {IERC1271} from "../../src/interfaces/IERC1271.sol";

/// @notice A one-owner smart wallet: exactly what a Safe or a board looks like to the execution
///         module. It accepts a signature only when it recovers to its owner over the digest it was
///         handed, and it answers the standard magic value when it does.
contract MockSmartWallet is IERC1271 {
    bytes4 internal constant MAGICVALUE = 0x1626ba7e;

    address public immutable owner;

    constructor(address owner_) {
        owner = owner_;
    }

    function isValidSignature(bytes32 hash, bytes memory signature) external view returns (bytes4) {
        if (signature.length != 65) return bytes4(0);
        (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecover(hash, signature);
        if (err != ECDSA.RecoverError.NoError || signer != owner) return bytes4(0);
        return MAGICVALUE;
    }
}

/// @notice A controller whose answer is chosen by the test: the wrong magic value, a revert, or a
///         zero-length return. Each is a distinct way for a contract to refuse.
contract MockRefusingController is IERC1271 {
    enum Refusal {
        WrongMagic,
        Revert,
        Silent
    }

    Refusal public immutable refusal;

    constructor(Refusal refusal_) {
        refusal = refusal_;
    }

    function isValidSignature(bytes32, bytes memory) external view returns (bytes4) {
        if (refusal == Refusal.Revert) revert("controller refused");
        if (refusal == Refusal.Silent) {
            assembly {
                return(0, 0)
            }
        }
        return bytes4(0xdeadbeef);
    }
}

/// @notice A controller with no `isValidSignature` at all: it accepts the call through its fallback
///         and returns nothing useful. A module that trusted a bare `staticcall` success rather than
///         the magic value would be fooled by this one.
contract MockOpaqueController {
    fallback() external {}
}

/// @notice A controller that answers with the magic value in the first four bytes and garbage in the
///         padding. A verifier that `abi.decode`s this reverts; one that compares the word refuses it.
contract MockDirtyMagicController is IERC1271 {
    function isValidSignature(bytes32, bytes memory) external pure returns (bytes4) {
        bytes32 dirty = bytes32(bytes4(0x1626ba7e)) | bytes32(uint256(0xff));
        assembly {
            mstore(0x00, dirty)
            return(0x00, 0x20)
        }
    }
}
