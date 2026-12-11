// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

import {IERC1271} from "../interfaces/IERC1271.sol";

/// @title ThresholdController
/// @notice A minimal N-of-M owner multisig that can govern a company: it answers EIP-1271 for the
///         approval digests `AuthoritySignature` sends it, and it can make the controller-only calls
///         a company needs (appoint an agent, issue a mandate, originate an obligation) under the
///         same owners and the same threshold.
/// @dev This is a demonstration controller, not a product: no upgradeability, no modules, no
///      delegatecall, no owner rotation. It exists to prove onchain that a company can be owned by a
///      contract rather than a key, end to end, and that two of three owners can authorise a payment.
///
///      Both entry points verify the same way. A signature payload is the concatenation of 65-byte
///      ECDSA signatures; every recovered signer that is an owner counts once, a signature by a
///      non-owner is ignored, a malformed blob is a refusal, and the check passes as soon as
///      `threshold` distinct owners have signed. Duplicates, therefore, can never reach the
///      threshold on their own.
///
///      `execute` is domain-separated from approval digests by its own type hash, its own nonce and
///      this contract's address + chain id, so an approval signature can never be replayed as an
///      execution and an execution can never be replayed at all.
contract ThresholdController is IERC1271 {
    bytes4 internal constant MAGICVALUE = 0x1626ba7e;

    bytes32 public constant EXECUTE_TYPEHASH =
        keccak256("Execute(address target,uint256 value,bytes32 dataHash,uint256 nonce)");

    uint256 public constant OWNER_COUNT = 3;

    address[OWNER_COUNT] private _owners;
    uint8 public immutable threshold;

    /// @notice Nonces consumed by `execute`. Monotonic but not enforced in order, so a failed or
    ///         dropped transaction does not wedge the controller.
    mapping(uint256 nonce => bool used) public executed;

    error ZeroOwner();
    error DuplicateOwner(address owner);
    error InvalidThreshold(uint256 threshold);
    error InvalidSignatureLength(uint256 length);
    error BelowThreshold(uint256 valid, uint256 required);
    error NonceAlreadyExecuted(uint256 nonce);
    error CallFailed(address target, bytes reason);

    constructor(address[OWNER_COUNT] memory owners_, uint8 threshold_) {
        if (threshold_ == 0 || threshold_ > OWNER_COUNT) revert InvalidThreshold(threshold_);
        for (uint256 i = 0; i < OWNER_COUNT; ++i) {
            if (owners_[i] == address(0)) revert ZeroOwner();
            for (uint256 j = 0; j < i; ++j) {
                if (owners_[j] == owners_[i]) revert DuplicateOwner(owners_[i]);
            }
            _owners[i] = owners_[i];
        }
        threshold = threshold_;
    }

    /// @notice The owners this controller answers to.
    function owners() external view returns (address[OWNER_COUNT] memory) {
        return _owners;
    }

    function isOwner(address candidate) public view returns (bool) {
        return _ownerBit(candidate) != 0;
    }

    /// @notice EIP-1271. `0x1626ba7e` means these owners authorised `hash`.
    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        return _threshold(hash, signature) ? MAGICVALUE : bytes4(0xffffffff);
    }

    /// @notice Run one controller call once `threshold` owners have signed it.
    /// @param nonce Chosen by the signers; single use. Kept in the digest so a replayed payload is
    ///        rejected before any call is made.
    function execute(address target, uint256 value, bytes calldata data, uint256 nonce, bytes calldata signature)
        external
        returns (bytes memory result)
    {
        if (executed[nonce]) revert NonceAlreadyExecuted(nonce);
        if (!_threshold(executeDigest(target, value, data, nonce), signature)) {
            revert BelowThreshold(0, threshold);
        }
        executed[nonce] = true;

        (bool ok, bytes memory reason) = target.call{value: value}(data);
        if (!ok) revert CallFailed(target, reason);
        return reason;
    }

    /// @notice The digest owners sign to authorise an `execute` call.
    function executeDigest(address target, uint256 value, bytes calldata data, uint256 nonce)
        public
        view
        returns (bytes32)
    {
        return keccak256(
            abi.encode(EXECUTE_TYPEHASH, target, value, keccak256(data), nonce, address(this), block.chainid)
        );
    }

    // ------------------------------------------------------------------- internal

    function _threshold(bytes32 digest, bytes calldata signature) internal view returns (bool) {
        if (signature.length == 0 || signature.length % 65 != 0) {
            return false;
        }
        uint256 chunks = signature.length / 65;
        if (chunks > OWNER_COUNT) return false;

        uint256 seen;
        uint256 valid;
        for (uint256 i = 0; i < chunks; ++i) {
            (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecover(digest, signature[i * 65:(i + 1) * 65]);
            if (err != ECDSA.RecoverError.NoError) return false;

            uint256 bit = _ownerBit(signer);
            if (bit == 0 || (seen & bit) != 0) continue;
            seen |= bit;
            if (++valid == threshold) return true;
        }
        return false;
    }

    function _ownerBit(address candidate) internal view returns (uint256) {
        for (uint256 i = 0; i < OWNER_COUNT; ++i) {
            if (_owners[i] == candidate) return 1 << i;
        }
        return 0;
    }
}
