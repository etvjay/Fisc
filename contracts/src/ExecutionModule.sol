// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {CompanyRegistry} from "./CompanyRegistry.sol";
import {CompanyTreasury} from "./CompanyTreasury.sol";
import {AppointmentRegistry} from "./AppointmentRegistry.sol";
import {MandateRegistry} from "./MandateRegistry.sol";
import {ObligationManager} from "./ObligationManager.sol";
import {PaymentApprovalLib} from "./libraries/PaymentApprovalLib.sol";

/// @title ExecutionModule
/// @notice The single chokepoint through which a company's treasury can pay out.
/// @dev Deployed one per company by the factory. A payment executes only when ALL of the following
///      hold, checked in a fixed order so the caller always gets the most specific denial:
///        1. the caller is the execution key the controller appointed for this company
///        2. the approval is signed by the company controller over this module's EIP-712 domain
///        3. the approval is not expired and its nonce is unused
///        4. the approval was issued at the company's current control epoch
///        5. the mandate is live, valid at `block.timestamp`, and has cap headroom
///        6. the obligation exists, is Approved, and matches the approved terms exactly
///      The nonce is consumed and caps are charged before the transfer, and the obligation is
///      marked settled after it; any revert unwinds all of it, so a partial settlement is
///      impossible.
contract ExecutionModule is EIP712, ReentrancyGuard {
    using PaymentApprovalLib for PaymentApprovalLib.PaymentApproval;

    error NotAppointedExecutionKey(uint256 companyId, address caller);
    error CompanyMismatch(uint256 expected, uint256 actual);
    error TreasuryMismatch(address expected, address actual);
    error ApprovalExpired(uint256 deadline, uint256 nowTs);
    error ApprovalNotYetValid();
    error NonceAlreadyUsed(address signer, uint256 nonce);
    error StaleControlVersion(uint256 signed, uint256 current);
    error InvalidApprovalSignature();
    error WrongSigner();

    event PaymentSettled(
        uint256 indexed companyId,
        uint256 indexed obligationId,
        bytes32 indexed requestId,
        uint256 mandateId,
        uint256 mandateVersion,
        uint256 agentId,
        address recipient,
        address asset,
        uint256 amount,
        uint256 controlVersion,
        uint256 nonce,
        bytes32 approvalDigest
    );

    bytes32 public constant PAYMENT_APPROVAL_TYPEHASH = PaymentApprovalLib.PAYMENT_APPROVAL_TYPEHASH;

    CompanyRegistry public immutable registry;
    CompanyTreasury public immutable treasury;
    AppointmentRegistry public immutable appointments;
    MandateRegistry public immutable mandates;
    ObligationManager public immutable obligations;
    uint256 public immutable companyId;

    mapping(address signer => mapping(uint256 nonce => bool used)) public nonceUsed;

    constructor(
        CompanyRegistry registry_,
        AppointmentRegistry appointments_,
        MandateRegistry mandates_,
        ObligationManager obligations_,
        uint256 companyId_
    ) EIP712("ProgrammableCompanyOS", "1") {
        registry = registry_;
        // The module deploys its own treasury so `CompanyTreasury.executionModule` is this
        // address by construction, with no setter that could ever re-point it.
        treasury = new CompanyTreasury();
        appointments = appointments_;
        mandates = mandates_;
        obligations = obligations_;
        companyId = companyId_;
    }

    /// @notice Settle one approved obligation under a controller-signed payment approval.
    /// @param approval The EIP-712 payload the controller signed.
    /// @param signature The controller's signature over the approval.
    /// @return settlementDigest The digest that was verified, emitted for audit correlation.
    function executePayment(PaymentApprovalLib.PaymentApproval calldata approval, bytes calldata signature)
        external
        nonReentrant
        returns (bytes32 settlementDigest)
    {
        if (approval.companyId != companyId) revert CompanyMismatch(companyId, approval.companyId);
        if (approval.treasury != address(treasury)) revert TreasuryMismatch(address(treasury), approval.treasury);

        uint256 agentId = appointments.agentOfKey(companyId, msg.sender);
        if (agentId == 0) revert NotAppointedExecutionKey(companyId, msg.sender);

        if (block.timestamp > approval.deadline) revert ApprovalExpired(approval.deadline, block.timestamp);

        uint256 currentControlVersion = registry.controlVersion(companyId);
        if (approval.controlVersion != currentControlVersion) {
            revert StaleControlVersion(approval.controlVersion, currentControlVersion);
        }

        bytes32 digest = _hashTypedDataV4(PaymentApprovalLib.hash(approval));
        address signer = ECDSA.recover(digest, signature);
        address controller = registry.controllerOf(companyId);
        if (signer != controller) revert WrongSigner();

        if (nonceUsed[signer][approval.nonce]) revert NonceAlreadyUsed(signer, approval.nonce);

        // Charges per-tx / daily / monthly caps and the UTC-window counters atomically.
        mandates.consume(
            companyId, approval.mandateId, approval.mandateVersion, approval.asset, approval.amount, block.timestamp
        );

        obligations.requireSettleable(
            approval.obligationId, companyId, approval.requestId, approval.recipient, approval.asset, approval.amount
        );

        nonceUsed[signer][approval.nonce] = true;

        treasury.execute(approval.asset, approval.recipient, approval.amount);
        obligations.markSettled(approval.obligationId);

        _emitSettled(approval, agentId, digest, currentControlVersion);

        return digest;
    }

    /// @dev Split out of `executePayment` to keep the hot path within stack limits.
    function _emitSettled(
        PaymentApprovalLib.PaymentApproval calldata approval,
        uint256 agentId,
        bytes32 digest,
        uint256 controlVersion
    ) private {
        emit PaymentSettled(
            companyId,
            approval.obligationId,
            approval.requestId,
            approval.mandateId,
            approval.mandateVersion,
            agentId,
            approval.recipient,
            approval.asset,
            approval.amount,
            controlVersion,
            approval.nonce,
            digest
        );
    }

    /// @notice The digest a controller must sign for this module. Client-side helper.
    function approvalDigest(PaymentApprovalLib.PaymentApproval calldata approval) external view returns (bytes32) {
        return _hashTypedDataV4(PaymentApprovalLib.hash(approval));
    }

    /// @notice The EIP-712 domain separator, exposed so offchain signers never reconstruct it.
    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }
}
