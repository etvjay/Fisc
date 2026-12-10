// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

import {IERC1271} from "../interfaces/IERC1271.sol";

/// @title AuthoritySignature
/// @notice Checks that an authority address authorised a digest, whether that authority is a key or
///         a contract.
/// @dev The verifier is chosen by the *authority*, never by the shape of the signature. An address
///      with code is asked through EIP-1271 and nothing else; an address without code must have
///      produced an ECDSA signature over the digest. That ordering is the entire security property:
///      if the path were chosen from the signature instead, a 65-byte blob could be offered to a
///      contract authority and read as a key signature, and a contract could be made to look like the
///      holder of a key it does not have.
///
///      A contract authority that reverts, returns fewer than 32 bytes, or returns anything other
///      than the magic value has refused. There is no fallback from that refusal to `ecrecover`, and
///      no fallback from a failed key check to EIP-1271.
library AuthoritySignature {
    /// @dev `bytes4(keccak256("isValidSignature(bytes32,bytes)"))`.
    bytes4 internal constant EIP1271_MAGICVALUE = 0x1626ba7e;

    /// @notice True when `authority` itself authorised `digest`.
    function isValid(bytes32 digest, bytes calldata signature, address authority) internal view returns (bool) {
        if (authority.code.length != 0) {
            (bool ok, bytes memory result) =
                authority.staticcall(abi.encodeCall(IERC1271.isValidSignature, (digest, signature)));
            if (!ok || result.length < 32) return false;
            // Compare the whole first word against the exactly padded magic value rather than
            // `abi.decode`ing it: decode reverts on dirty padding, and a controller's malformed
            // answer should be a refusal the caller can classify, not an unstructured revert.
            bytes32 word;
            assembly {
                word := mload(add(result, 0x20))
            }
            return word == bytes32(EIP1271_MAGICVALUE);
        }
        return recoverOrZero(digest, signature) == authority;
    }

    /// @notice The key that produced `signature`, or zero when it produced nothing usable.
    /// @dev `tryRecover` is used rather than `recover` so a malformed signature is a refusal the
    ///      caller can classify instead of a revert that hides which gate failed. It also rejects a
    ///      65-byte blob whose `v` is anything but 27/28, which bare `ecrecover` would let through as
    ///      an unrelated address.
    function recoverOrZero(bytes32 digest, bytes calldata signature) internal pure returns (address recovered) {
        if (signature.length != 65) return address(0);
        (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecover(digest, signature);
        return err == ECDSA.RecoverError.NoError ? signer : address(0);
    }
}
