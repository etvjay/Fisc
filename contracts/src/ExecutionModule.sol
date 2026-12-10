// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {CompanyRegistry} from "./CompanyRegistry.sol";
import {CompanyTreasury} from "./CompanyTreasury.sol";
import {AppointmentRegistry} from "./AppointmentRegistry.sol";
import {MandateRegistry} from "./MandateRegistry.sol";
import {ObligationManager} from "./ObligationManager.sol";
import {EvidenceRegistry} from "./EvidenceRegistry.sol";
import {PaymentApprovalLib} from "./libraries/PaymentApprovalLib.sol";
import {AuthoritySignature} from "./libraries/AuthoritySignature.sol";

/// @title ExecutionModule
/// @notice The single chokepoint through which a company's treasury can pay out.
/// @dev Deployed one per company by the factory. A payment executes only when ALL of the following
///      hold, checked in a fixed order so the caller always gets the most specific denial:
///        1. the caller is the execution key the controller appointed for this company
///        2. the company is not paused
///        3. the approval is not expired and was issued at the current control epoch
///        4. the mandate is live and classifies the amount
///        5. the required signer for that class signed it
///        6. the nonce is unused and the obligation matches the approved terms exactly
///        7. every cap has headroom
///
///      The authority class decides *who must authorise*, which is the whole point of v2:
///        - Autonomous: the signature must recover to `msg.sender`, the appointed execution key, so
///          the agent authorises its own small payment. Additionally, the recipient must already
///          have been paid by this company at least once, so a hijacked agent can only repeat a
///          payee the company has already approved — never invent one.
///        - Conditional: the company controller must have authorised the approval.
///        - Human: as Conditional, and the obligation must have been proposed by the controller, so
///          an agent cannot bring an exceptional payment into existence even holding a signature.
///
///      "Authorised" is not "signed by a key": a controller may be a contract (a Safe, a board, any
///      threshold). `AuthoritySignature` decides how to check it from the controller itself — EIP-1271
///      when it has code, `ecrecover` when it does not — so a company can be owned by a contract
///      without any other gate in this module changing.
///
///      The nonce is consumed and caps are charged before the transfer, and the obligation is marked
///      settled after it; any revert unwinds all of it, so a refused payment never consumes spend.
///      `approval.amount` is the size of THIS settlement: it is charged to the caps in full and
///      recorded against the obligation's remainder, so an obligation larger than a per-tx cap can
///      be paid down in slices, each slice gated on its own.
contract ExecutionModule is EIP712, ReentrancyGuard {
    using PaymentApprovalLib for PaymentApprovalLib.PaymentApproval;

    error NotAppointedExecutionKey(uint256 companyId, address caller);
    error CompanyMismatch(uint256 expected, uint256 actual);
    error TreasuryMismatch(address expected, address actual);
    error CompanyPaused(uint256 companyId);
    error CompanyClosed(uint256 companyId);
    error ApprovalExpired(uint256 deadline, uint256 nowTs);
    error ApprovalNotYetValid();
    error NonceAlreadyUsed(address signer, uint256 nonce);
    error StaleControlVersion(uint256 signed, uint256 current);
    error InvalidApprovalSignature();
    error WrongSigner();
    error RecipientNotEstablished(address recipient);
    error ObligationNotControllerOriginated(uint256 obligationId, address createdBy);
    error CategoryMismatch(bytes32 approved, bytes32 obligationCategory);
    error MandateRefused(bytes4 reason);
    error DenialWouldSucceed();
    error NotController(uint256 companyId);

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
        uint8 authorityClass,
        bytes32 category,
        uint256 controlVersion,
        uint256 nonce,
        bytes32 approvalDigest
    );
    event PaymentDenied(
        uint256 indexed companyId,
        uint256 indexed obligationId,
        bytes32 indexed requestId,
        uint8 authorityClass,
        bytes4 reason,
        bytes32 approvalDigest
    );
    event PolicyVersionSet(uint256 indexed companyId, bytes32 policyVersion);
    event EvidenceStorageRefSet(uint256 indexed companyId, bytes32 storageRef);

    bytes32 public constant PAYMENT_APPROVAL_TYPEHASH = PaymentApprovalLib.PAYMENT_APPROVAL_TYPEHASH;

    CompanyRegistry public immutable registry;
    CompanyTreasury public immutable treasury;
    AppointmentRegistry public immutable appointments;
    MandateRegistry public immutable mandates;
    ObligationManager public immutable obligations;
    EvidenceRegistry public immutable evidence;
    uint256 public immutable companyId;

    /// @notice How many times this company has settled a payment to a recipient. The autonomous
    ///         band requires at least one, which is what stops an agent paying a stranger alone.
    mapping(address recipient => uint256 count) public paidCount;

    mapping(address signer => mapping(uint256 nonce => bool used)) public nonceUsed;

    /// @notice Hash of the policy ruleset in force for this company, committed into every record.
    bytes32 public policyVersion;

    /// @notice Where the offchain detail for this company's evidence is retained (SPEC 4.12).
    bytes32 public evidenceStorageRef;

    /// @notice Decision codes written into the EvidenceRegistry. Mirrors its constants.
    uint8 internal constant DECISION_ALLOWED = 1;
    uint8 internal constant DECISION_DENIED = 2;

    struct Gate {
        uint256 agentId;
        uint256 controlVersion;
        address signer;
        MandateRegistry.AuthorityClass authorityClass;
        bytes32 digest;
    }

    constructor(
        CompanyRegistry registry_,
        AppointmentRegistry appointments_,
        MandateRegistry mandates_,
        ObligationManager obligations_,
        EvidenceRegistry evidence_,
        uint256 companyId_
    ) EIP712("ProgrammableCompanyOS", "1") {
        registry = registry_;
        // The module deploys its own treasury so `CompanyTreasury.executionModule` is this
        // address by construction, with no setter that could ever re-point it.
        treasury = new CompanyTreasury();
        appointments = appointments_;
        mandates = mandates_;
        obligations = obligations_;
        evidence = evidence_;
        companyId = companyId_;
    }

    /// @notice Settle one approved obligation. The mandate decides which signer is required.
    /// @return settlementDigest The digest that was verified, emitted for audit correlation.
    function executePayment(PaymentApprovalLib.PaymentApproval calldata approval, bytes calldata signature)
        external
        nonReentrant
        returns (bytes32 settlementDigest)
    {
        Gate memory gate = _validate(approval, signature, msg.sender);

        // Charges per-tx / daily / monthly / recipient / category caps atomically. Reverts with a
        // typed reason, which `checkPayment` mirrors as a selector.
        mandates.consume(
            MandateRegistry.Spend({
                companyId: companyId,
                mandateId: approval.mandateId,
                expectedVersion: approval.mandateVersion,
                asset: approval.asset,
                amount: approval.amount,
                recipient: approval.recipient,
                category: approval.category,
                timestamp: block.timestamp
            })
        );

        obligations.requireSettleable(
            approval.obligationId, companyId, approval.requestId, approval.recipient, approval.asset, approval.amount
        );

        nonceUsed[gate.signer][approval.nonce] = true;

        treasury.execute(approval.asset, approval.recipient, approval.amount);
        obligations.markSettled(approval.obligationId, approval.amount);
        paidCount[approval.recipient] += 1;

        _recordEvidence(approval, gate, DECISION_ALLOWED);
        _emitSettled(approval, gate);

        return gate.digest;
    }

    /// @notice Re-derive and record a refusal onchain. Neither a revert nor a log can carry it, so
    ///         the agent asks the module for a record; the module re-checks first.
    /// @dev Reverts with `DenialWouldSucceed` if the payment would actually settle. That is what
    ///      makes a denial record evidence rather than a claim: the module will not attest to a
    ///      refusal it cannot reproduce.
    function recordDenial(
        PaymentApprovalLib.PaymentApproval calldata approval,
        bytes calldata signature
    ) external nonReentrant returns (bytes4 reason) {
        if (approval.companyId != companyId) revert CompanyMismatch(companyId, approval.companyId);
        // Only the company's own agent may ask for a refusal to be recorded. The module re-derives
        // the refusal below, so this gate is about attribution, not about trust in the claim.
        uint256 callerAgentId = appointments.agentOfKey(companyId, msg.sender);
        if (callerAgentId == 0) revert NotAppointedExecutionKey(companyId, msg.sender);

        (bool wouldSettle,) =
            address(this).staticcall(abi.encodeCall(this.checkPayment, (approval, signature, msg.sender)));
        if (wouldSettle) revert DenialWouldSucceed();

        reason = _refusalOf(approval, signature, msg.sender);
        MandateRegistry.AuthorityClass claimed = _classOrHuman(approval);
        bytes32 digest = _hashTypedDataV4(PaymentApprovalLib.hash(approval));

        if (evidence.isRecorded(digest)) {
            // A denial that was later retried and settled is already represented by its settlement
            // record; rewriting it would make the trail lie about the order of events.
            emit PaymentDenied(companyId, approval.obligationId, approval.requestId, uint8(claimed), reason, digest);
            return reason;
        }

        evidence.record(
            EvidenceRegistry.Evidence({
                settlementDigest: digest,
                companyId: companyId,
                controlVersion: registry.controlVersion(companyId),
                obligationId: approval.obligationId,
                requestId: approval.requestId,
                actor: msg.sender,
                contextHash: _contextHash(approval),
                policyVersion: policyVersion,
                storageRef: evidenceStorageRef,
                decision: DECISION_DENIED,
                authorityClass: uint8(claimed),
                recordedAt: 0,
                governanceVersion: registry.governanceVersion(companyId),
                // The caller's appointment is proved above: this is the agent that asked for the
                // refusal to be recorded.
                agentImplementationVersion: appointments.implementationVersionOf(companyId, callerAgentId)
            })
        );

        emit PaymentDenied(companyId, approval.obligationId, approval.requestId, uint8(claimed), reason, digest);
    }

    /// @notice Every gate `executePayment` applies, as a view. Reverts with the same reason.
    /// @param submitter The address that would call `executePayment`. Passed explicitly because a
    ///        static self-call reports the module as `msg.sender`, which would make every replay of
    ///        this check fail at the appointment gate and turn it into a rubber stamp.
    function checkPayment(
        PaymentApprovalLib.PaymentApproval calldata approval,
        bytes calldata signature,
        address submitter
    ) external view {
        Gate memory gate = _validate(approval, signature, submitter);
        (bool ok, bytes4 code) = mandates.previewConsume(
            MandateRegistry.Spend({
                companyId: companyId,
                mandateId: approval.mandateId,
                expectedVersion: approval.mandateVersion,
                asset: approval.asset,
                amount: approval.amount,
                recipient: approval.recipient,
                category: approval.category,
                timestamp: block.timestamp
            })
        );
        if (!ok) revert MandateRefused(code);

        obligations.requireSettleable(
            approval.obligationId, companyId, approval.requestId, approval.recipient, approval.asset, approval.amount
        );
        if (nonceUsed[gate.signer][approval.nonce]) revert NonceAlreadyUsed(gate.signer, approval.nonce);
    }

    /// @notice Set the hash of the policy ruleset in force. Controller only.
    function setPolicyVersion(bytes32 policyVersion_) external {
        if (msg.sender != registry.controllerOf(companyId)) revert NotController(companyId);
        policyVersion = policyVersion_;
        emit PolicyVersionSet(companyId, policyVersion_);
    }

    /// @notice Point at the offchain retention record for this company's evidence. Controller only.
    function setEvidenceStorageRef(bytes32 storageRef) external {
        if (msg.sender != registry.controllerOf(companyId)) revert NotController(companyId);
        evidenceStorageRef = storageRef;
        emit EvidenceStorageRefSet(companyId, storageRef);
    }

    /// @notice The digest that must be signed for this module. Client-side helper.
    function approvalDigest(PaymentApprovalLib.PaymentApproval calldata approval) external view returns (bytes32) {
        return _hashTypedDataV4(PaymentApprovalLib.hash(approval));
    }

    /// @notice The EIP-712 domain separator, exposed so offchain signers never reconstruct it.
    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    /// @notice The governance rule-set version in force for this company, as the registry holds it.
    /// @dev Readable here as well as at the registry so a settlement can be read beside the rules it
    ///      executed under. It is deliberately not in the approval digest: `PaymentApproval` is frozen
    ///      (see `MetaTest`) and binding it would mean a domain version bump that voids every approval
    ///      already signed. It is recorded per settlement in `EvidenceRegistry` instead, which is
    ///      where "which rules were in force" belongs: a rule change does not move authority, so it
    ///      must not stale approvals the way a control-epoch change does.
    function governanceVersion() external view returns (uint64) {
        return registry.governanceVersion(companyId);
    }

    // --------------------------------------------------------------------- internal

    /// @dev The identity and authority gates. Everything here is view, so `checkPayment` and
    ///      `recordDenial` can reuse it unchanged.
    function _validate(
        PaymentApprovalLib.PaymentApproval calldata approval,
        bytes calldata signature,
        address submitter
    ) private view returns (Gate memory gate) {
        if (approval.companyId != companyId) revert CompanyMismatch(companyId, approval.companyId);
        if (approval.treasury != address(treasury)) revert TreasuryMismatch(address(treasury), approval.treasury);

        gate.agentId = appointments.agentOfKey(companyId, submitter);
        if (gate.agentId == 0) revert NotAppointedExecutionKey(companyId, submitter);

        if (registry.isClosed(companyId)) revert CompanyClosed(companyId);
        if (registry.isPaused(companyId)) revert CompanyPaused(companyId);
        if (block.timestamp > approval.deadline) revert ApprovalExpired(approval.deadline, block.timestamp);

        gate.controlVersion = registry.controlVersion(companyId);
        if (approval.controlVersion != gate.controlVersion) {
            revert StaleControlVersion(approval.controlVersion, gate.controlVersion);
        }

        gate.authorityClass = mandates.authorityClass(approval.mandateId, approval.amount, block.timestamp);
        gate.digest = _hashTypedDataV4(PaymentApprovalLib.hash(approval));

        // Who must authorise is decided by the class. It may be a contract, which is why the check
        // goes through `_verifiedSigner` rather than `ecrecover` directly.
        address required = gate.authorityClass == MandateRegistry.AuthorityClass.Autonomous
            ? submitter
            : registry.controllerOf(companyId);
        gate.signer = _verifiedSigner(gate.digest, signature, required);

        if (gate.authorityClass == MandateRegistry.AuthorityClass.Autonomous) {
            // The agent signs for itself, and only to a payee the company has already paid.
            if (paidCount[approval.recipient] == 0) revert RecipientNotEstablished(approval.recipient);
        } else if (gate.authorityClass == MandateRegistry.AuthorityClass.Human) {
            if (obligations.createdByOf(approval.obligationId) != required) {
                revert ObligationNotControllerOriginated(
                    approval.obligationId, obligations.createdByOf(approval.obligationId)
                );
            }
        }

        if (nonceUsed[gate.signer][approval.nonce]) revert NonceAlreadyUsed(gate.signer, approval.nonce);

        bytes32 obligationCategory = obligations.categoryOf(approval.obligationId);
        if (approval.category != obligationCategory) revert CategoryMismatch(approval.category, obligationCategory);
    }

    /// @dev The address whose authority this approval carries, having proved it is `required`.
    ///      A key authority must have produced an ECDSA signature over the digest; a contract
    ///      authority must have returned the EIP-1271 magic value. Neither path can stand in for the
    ///      other, and the failure a caller sees distinguishes "wrong signer" from "no usable
    ///      signature at all": a well-formed signature by a key that is not the required authority is
    ///      `WrongSigner`, everything else is `InvalidApprovalSignature`.
    function _verifiedSigner(bytes32 digest, bytes calldata signature, address required)
        private
        view
        returns (address)
    {
        if (AuthoritySignature.isValid(digest, signature, required)) return required;
        // A contract authority that did not return the magic value has refused. Offering its
        // signature to `ecrecover` would be asking a different question and accepting a different
        // answer.
        if (required.code.length != 0) revert InvalidApprovalSignature();
        address other = AuthoritySignature.recoverOrZero(digest, signature);
        if (other == address(0)) revert InvalidApprovalSignature();
        revert WrongSigner();
    }

    function _refusalOf(
        PaymentApprovalLib.PaymentApproval calldata approval,
        bytes calldata signature,
        address submitter
    ) private view returns (bytes4) {
        (bool ok, bytes memory data) =
            address(this).staticcall(abi.encodeCall(this.checkPayment, (approval, signature, submitter)));
        if (!ok && data.length >= 4) {
            bytes4 selector;
            assembly {
                selector := mload(add(data, 0x20))
            }
            return selector;
        }
        return ok ? DenialWouldSucceed.selector : InvalidApprovalSignature.selector;
    }

    function _classOrHuman(PaymentApprovalLib.PaymentApproval calldata approval)
        private
        view
        returns (MandateRegistry.AuthorityClass claimed)
    {
        try mandates.authorityClass(approval.mandateId, approval.amount, block.timestamp) returns (
            MandateRegistry.AuthorityClass actual
        ) {
            return actual;
        } catch {
            // A dead mandate cannot classify anything; the most restrictive class is the honest
            // label for a refusal recorded against it.
            return MandateRegistry.AuthorityClass.Human;
        }
    }

    /// @dev A commitment to the context the module actually verified: the terms of the obligation
    ///      and the category it draws on. Cheap to recompute, impossible to dispute.
    function _contextHash(PaymentApprovalLib.PaymentApproval calldata approval) private pure returns (bytes32) {
        return keccak256(
            abi.encode(
                approval.obligationId,
                approval.requestId,
                approval.recipient,
                approval.asset,
                approval.amount,
                approval.category
            )
        );
    }

    /// @dev Split out of `executePayment` to keep the hot path within stack limits.
    function _emitSettled(PaymentApprovalLib.PaymentApproval calldata approval, Gate memory gate) private {
        emit PaymentSettled(
            companyId,
            approval.obligationId,
            approval.requestId,
            approval.mandateId,
            approval.mandateVersion,
            gate.agentId,
            approval.recipient,
            approval.asset,
            approval.amount,
            uint8(gate.authorityClass),
            approval.category,
            gate.controlVersion,
            approval.nonce,
            gate.digest
        );
    }

    function _recordEvidence(
        PaymentApprovalLib.PaymentApproval calldata approval,
        Gate memory gate,
        uint8 decision
    ) private {
        evidence.record(
            EvidenceRegistry.Evidence({
                settlementDigest: gate.digest,
                companyId: companyId,
                controlVersion: gate.controlVersion,
                obligationId: approval.obligationId,
                requestId: approval.requestId,
                actor: gate.signer,
                contextHash: _contextHash(approval),
                policyVersion: policyVersion,
                storageRef: evidenceStorageRef,
                decision: decision,
                authorityClass: uint8(gate.authorityClass),
                recordedAt: 0,
                governanceVersion: registry.governanceVersion(companyId),
                agentImplementationVersion: appointments.implementationVersionOf(companyId, gate.agentId)
            })
        );
    }
}
