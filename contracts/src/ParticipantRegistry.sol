// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CompanyRegistry} from "./CompanyRegistry.sol";

/// @title ParticipantRegistry
/// @notice The people and entities a company has a relationship with. SPEC 4.4.
/// @dev Private identity documents stay offchain. The chain holds a commitment — `account` for a
///      named participant, or a privacy-preserving identifier — plus `consentRef`, which points at
///      the visibility and consent record governing what may be read about them.
///
///      A participant is a company-scoped relationship, not a global identity: the same person at two
///      companies is two participants, because their role, consent and termination are per company.
///
///      `Terminated` is terminal. Termination preserves everything already accrued against the
///      participant — instruments and obligations are unaffected — it only prevents new instruments
///      being issued to them (SPEC 5.7).
contract ParticipantRegistry {
    error NotController(uint256 companyId);
    error UnknownParticipant(uint256 participantId);
    error ParticipantCompanyMismatch(uint256 participantId);
    error ZeroParticipant();
    error AlreadyTerminated(uint256 participantId);
    error InvalidStatusTransition(uint256 participantId, Status from, Status to);

    enum Status {
        None,
        Proposed,
        Active,
        Suspended,
        Terminated
    }

    struct Participant {
        uint256 participantId;
        uint256 companyId;
        address account;
        bytes32 role;
        bytes32 consentRef;
        Status status;
        uint64 createdAt;
        uint64 terminatedAt;
    }

    CompanyRegistry public immutable registry;
    uint256 public participantCount;

    mapping(uint256 participantId => Participant) private _participants;
    mapping(uint256 companyId => uint256[] ids) private _participantsOfCompany;
    mapping(uint256 companyId => uint256 count) private _activeCount;

    event ParticipantRegistered(
        uint256 indexed participantId,
        uint256 indexed companyId,
        address indexed account,
        bytes32 role
    );
    event ParticipantStatusChanged(uint256 indexed participantId, uint256 indexed companyId, Status status);
    event ParticipantConsentSet(uint256 indexed participantId, bytes32 consentRef);

    constructor(CompanyRegistry registry_) {
        registry = registry_;
    }

    /// @notice Enrol a participant for a company. Controller only.
    function register(uint256 companyId, address account, bytes32 role, bytes32 consentRef)
        external
        returns (uint256 participantId)
    {
        if (msg.sender != registry.controllerOf(companyId)) revert NotController(companyId);
        if (account == address(0)) revert ZeroParticipant();

        participantId = ++participantCount;
        _participants[participantId] = Participant({
            participantId: participantId,
            companyId: companyId,
            account: account,
            role: role,
            consentRef: consentRef,
            status: Status.Proposed,
            createdAt: uint64(block.timestamp),
            terminatedAt: 0
        });
        _participantsOfCompany[companyId].push(participantId);

        emit ParticipantRegistered(participantId, companyId, account, role);
    }

    /// @notice Move a participant through its lifecycle. Controller only.
    /// @dev Proposed -> Active -> Suspended <-> Active -> Terminated. Terminated is terminal: a
    ///      terminated participant cannot be reactivated, because reactivating the same relationship
    ///      would silently revive a consent record the participant may have withdrawn.
    function setStatus(uint256 participantId, Status status) external {
        Participant storage p = _require(participantId);
        if (msg.sender != registry.controllerOf(p.companyId)) revert NotController(p.companyId);
        if (p.status == Status.Terminated) revert AlreadyTerminated(participantId);
        if (status == Status.None || status == Status.Proposed) {
            revert InvalidStatusTransition(participantId, p.status, status);
        }
        if (p.status == Status.Active && status == Status.Active) {
            revert InvalidStatusTransition(participantId, p.status, status);
        }

        if (p.status == Status.Active && status != Status.Active) _activeCount[p.companyId] -= 1;
        if (status == Status.Active) _activeCount[p.companyId] += 1;
        if (status == Status.Terminated) p.terminatedAt = uint64(block.timestamp);

        p.status = status;
        emit ParticipantStatusChanged(participantId, p.companyId, status);
    }

    /// @notice Replace the consent / visibility reference. Controller only.
    function setConsentRef(uint256 participantId, bytes32 consentRef) external {
        Participant storage p = _require(participantId);
        if (msg.sender != registry.controllerOf(p.companyId)) revert NotController(p.companyId);
        p.consentRef = consentRef;
        emit ParticipantConsentSet(participantId, consentRef);
    }

    // --------------------------------------------------------------------- views

    function participantOf(uint256 participantId) external view returns (Participant memory) {
        return _require(participantId);
    }

    function participantsOf(uint256 companyId) external view returns (uint256[] memory) {
        return _participantsOfCompany[companyId];
    }

    function activeParticipantCount(uint256 companyId) external view returns (uint256) {
        return _activeCount[companyId];
    }

    function isTerminated(uint256 participantId) external view returns (bool) {
        return _require(participantId).status == Status.Terminated;
    }

    function companyOf(uint256 participantId) external view returns (uint256) {
        return _require(participantId).companyId;
    }

    // --------------------------------------------------------------------- internal

    function _require(uint256 participantId) private view returns (Participant storage p) {
        p = _participants[participantId];
        if (p.participantId == 0) revert UnknownParticipant(participantId);
    }
}
