// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CompanyRegistry} from "./CompanyRegistry.sol";

/// @title EvidenceRegistry
/// @notice One onchain record per settlement decision, written by the company's execution module.
/// @dev The chain already carries the settlement event. This registry adds the two commitments an
///      auditor needs to reconstruct *why* a payment happened without the context being published:
///      a hash of the obligation context the agent read, and a hash of the policy ruleset in force.
///
///      Denials are recorded too. A revert cannot write state, so a refused payment leaves its
///      evidence through `ExecutionModule.recordDenial`, which re-derives the refusal before writing
///      it: a caller cannot manufacture a denial for a payment that would have succeeded.
contract EvidenceRegistry {
    error NotExecutionModule(uint256 companyId);
    error AlreadyRecorded(bytes32 settlementDigest);
    error InvalidDecision(uint8 decision);
    error ZeroDigest();

    uint8 public constant DECISION_ALLOWED = 1;
    uint8 public constant DECISION_DENIED = 2;

    /// @dev SPEC 4.12. `actor` is the address that authorised — the recovered signer for a
    ///      Conditional/Human payment, the execution key for an Autonomous one. The transaction hash
    ///      is deliberately absent: it cannot exist while the transaction runs, and it is already the
    ///      chain's own record of this event. `storageRef` points at the offchain retention record.
    struct Evidence {
        bytes32 settlementDigest;
        uint256 companyId;
        uint256 controlVersion;
        uint256 obligationId;
        bytes32 requestId;
        address actor;
        bytes32 contextHash;
        bytes32 policyVersion;
        bytes32 storageRef;
        uint8 decision;
        uint8 authorityClass;
        uint64 recordedAt;
        /// @dev The governance rule set in force (rotation delay, controller topology) at the moment
        ///      of the decision. Version kinds 4 and 6 of SPEC 9 that are not in the approval digest.
        uint64 governanceVersion;
        /// @dev The agent software/configuration the controller approved for this appointment. A
        ///      settlement names the software that proposed it, not only the key that submitted it.
        bytes32 agentImplementationVersion;
    }

    CompanyRegistry public immutable registry;

    mapping(bytes32 settlementDigest => Evidence) private _evidence;
    mapping(uint256 companyId => bytes32[] digests) private _byCompany;
    uint256 public recordCount;

    event EvidenceRecorded(
        bytes32 indexed settlementDigest,
        uint256 indexed companyId,
        uint256 indexed obligationId,
        address actor,
        uint8 decision,
        uint8 authorityClass
    );

    constructor(CompanyRegistry registry_) {
        registry = registry_;
    }

    /// @notice Record the evidence for one settlement decision. ExecutionModule only.
    function record(Evidence calldata e) external {
        if (e.companyId == 0) revert NotExecutionModule(e.companyId);
        if (msg.sender != registry.executionModuleOf(e.companyId)) revert NotExecutionModule(e.companyId);
        if (e.settlementDigest == bytes32(0)) revert ZeroDigest();
        if (e.decision != DECISION_ALLOWED && e.decision != DECISION_DENIED) revert InvalidDecision(e.decision);
        if (_evidence[e.settlementDigest].settlementDigest != bytes32(0)) revert AlreadyRecorded(e.settlementDigest);

        _evidence[e.settlementDigest] = Evidence({
            settlementDigest: e.settlementDigest,
            companyId: e.companyId,
            controlVersion: e.controlVersion,
            obligationId: e.obligationId,
            requestId: e.requestId,
            actor: e.actor,
            contextHash: e.contextHash,
            policyVersion: e.policyVersion,
            storageRef: e.storageRef,
            decision: e.decision,
            authorityClass: e.authorityClass,
            recordedAt: uint64(block.timestamp),
            governanceVersion: e.governanceVersion,
            agentImplementationVersion: e.agentImplementationVersion
        });
        _byCompany[e.companyId].push(e.settlementDigest);
        recordCount += 1;

        emit EvidenceRecorded(
            e.settlementDigest, e.companyId, e.obligationId, e.actor, e.decision, e.authorityClass
        );
    }

    // --------------------------------------------------------------------- views

    function evidenceOf(bytes32 settlementDigest) external view returns (Evidence memory) {
        return _evidence[settlementDigest];
    }

    /// @notice Every settlement digest recorded for a company, in order.
    function evidenceOfCompany(uint256 companyId) external view returns (bytes32[] memory) {
        return _byCompany[companyId];
    }

    function isRecorded(bytes32 settlementDigest) external view returns (bool) {
        return _evidence[settlementDigest].settlementDigest != bytes32(0);
    }
}
