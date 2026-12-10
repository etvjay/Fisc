// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title PaymentApprovalLib
/// @notice The EIP-712 payload that authorises one payment.
/// @dev Field order below IS the canonical type string. Changing either requires bumping the
///      domain version, because every pre-existing approval becomes unrecoverable.
///
///      v2 changed this payload twice: `category` (bytes32) was inserted after `amount`, and the
///      struct was reordered so `controlVersion` sits beside `mandateVersion`. Both are recorded in
///      contracts/MIGRATION.md. The v1 typehash is no longer producible from this file.
library PaymentApprovalLib {
    struct PaymentApproval {
        uint256 companyId;
        address treasury;
        uint256 obligationId;
        bytes32 requestId;
        address recipient;
        address asset;
        uint256 amount;
        bytes32 category;
        uint256 mandateId;
        uint256 mandateVersion;
        uint256 controlVersion;
        uint256 nonce;
        uint256 deadline;
    }

    bytes32 internal constant PAYMENT_APPROVAL_TYPEHASH = keccak256(
        "PaymentApproval(uint256 companyId,address treasury,uint256 obligationId,bytes32 requestId,"
        "address recipient,address asset,uint256 amount,bytes32 category,uint256 mandateId,"
        "uint256 mandateVersion,uint256 controlVersion,uint256 nonce,uint256 deadline)"
    );

    function hash(PaymentApproval memory approval) internal pure returns (bytes32) {
        return keccak256(
            abi.encode(
                PAYMENT_APPROVAL_TYPEHASH,
                approval.companyId,
                approval.treasury,
                approval.obligationId,
                approval.requestId,
                approval.recipient,
                approval.asset,
                approval.amount,
                approval.category,
                approval.mandateId,
                approval.mandateVersion,
                approval.controlVersion,
                approval.nonce,
                approval.deadline
            )
        );
    }
}
