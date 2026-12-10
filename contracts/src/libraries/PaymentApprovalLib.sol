// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title PaymentApprovalLib
/// @notice The EIP-712 payload a company controller signs to authorise one payment.
/// @dev Field order below IS the canonical type string. Changing either requires bumping the
///      domain version, because every pre-existing approval becomes unrecoverable.
library PaymentApprovalLib {
    struct PaymentApproval {
        uint256 companyId;
        uint256 controlVersion;
        address treasury;
        bytes32 requestId;
        uint256 obligationId;
        address recipient;
        address asset;
        uint256 amount;
        uint256 mandateId;
        uint256 mandateVersion;
        uint256 nonce;
        uint256 deadline;
    }

    bytes32 internal constant PAYMENT_APPROVAL_TYPEHASH = keccak256(
        "PaymentApproval(uint256 companyId,uint256 controlVersion,address treasury,bytes32 requestId,"
        "uint256 obligationId,address recipient,address asset,uint256 amount,uint256 mandateId,"
        "uint256 mandateVersion,uint256 nonce,uint256 deadline)"
    );

    function hash(PaymentApproval memory approval) internal pure returns (bytes32) {
        return keccak256(
            abi.encode(
                PAYMENT_APPROVAL_TYPEHASH,
                approval.companyId,
                approval.controlVersion,
                approval.treasury,
                approval.requestId,
                approval.obligationId,
                approval.recipient,
                approval.asset,
                approval.amount,
                approval.mandateId,
                approval.mandateVersion,
                approval.nonce,
                approval.deadline
            )
        );
    }
}
