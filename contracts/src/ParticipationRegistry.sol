// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CompanyRegistry} from "./CompanyRegistry.sol";
import {ParticipantRegistry} from "./ParticipantRegistry.sol";

/// @title ParticipationRegistry
/// @notice Typed participation instruments a company issues to people: compensation, and references
///         to equity, profit and revenue participation.
/// @dev The brief forbids encoding different legal instruments in one opaque blob, so the kind is a
///      type rather than a tag. The document itself stays offchain; `termsHash` is the commitment to
///      it, which is what makes the onchain record checkable without publishing the terms.
///
///      The invariant this contract exists to protect: **terminating an instrument must not delete
///      accrued entitlements.** `terminate` changes status only. `accruedAmount` is never zeroed by
///      any lifecycle transition, and `test_terminate_preserves_accrued_amount` asserts exactly that.
///
///      Only `Compensation` has a calculation path in this slice. `EquityReference`,
///      `ProfitParticipation` and `RevenueParticipation` are typed and stored — the vocabulary is
///      real — but nothing computes a distribution, and ROADMAP.md says so.
contract ParticipationRegistry {
    error NotController(uint256 companyId);
    error UnknownInstrument(uint256 instrumentId);
    error NotParticipant(uint256 instrumentId, address caller);
    error InvalidStatus(uint256 instrumentId, Status status);
    error ZeroParticipant();
    error ZeroAmount();
    error InvalidWindow();
    error InvalidKind();
    error UnknownParticipant(uint256 participantId);
    error ParticipantTerminated(uint256 participantId);
    error ParticipantCompanyMismatch(uint256 participantId);

    enum InstrumentType {
        None,
        Compensation,
        EquityReference,
        ProfitParticipation,
        RevenueParticipation
    }

    enum Status {
        None,
        Proposed,
        Accepted,
        Active,
        Suspended,
        Terminated,
        Expired
    }

    struct Instrument {
        uint256 instrumentId;
        uint256 companyId;
        uint256 participantId;
        address participant;
        InstrumentType kind;
        bytes32 termsHash;
        uint64 effectiveFrom;
        uint64 effectiveUntil;
        Status status;
        uint256 accruedAmount;
        uint256 version;
    }

    CompanyRegistry public immutable registry;
    ParticipantRegistry public immutable participants;
    uint256 public instrumentCount;

    mapping(uint256 instrumentId => Instrument) private _instruments;
    mapping(uint256 companyId => uint256[] instrumentIds) private _instrumentsOfCompany;

    event InstrumentProposed(
        uint256 indexed instrumentId,
        uint256 indexed companyId,
        address indexed participant,
        InstrumentType kind,
        bytes32 termsHash
    );
    event InstrumentAccepted(uint256 indexed instrumentId, uint256 indexed companyId, address indexed participant);
    event InstrumentActivated(uint256 indexed instrumentId, uint256 indexed companyId);
    event InstrumentSuspended(uint256 indexed instrumentId, uint256 indexed companyId);
    event InstrumentResumed(uint256 indexed instrumentId, uint256 indexed companyId);
    event InstrumentTerminated(uint256 indexed instrumentId, uint256 indexed companyId, uint256 accruedAmount);
    event InstrumentAccrued(uint256 indexed instrumentId, uint256 amount, uint256 accruedAmount);

    constructor(CompanyRegistry registry_, ParticipantRegistry participants_) {
        registry = registry_;
        participants = participants_;
    }

    modifier onlyController(uint256 companyId) {
        if (msg.sender != registry.controllerOf(companyId)) revert NotController(companyId);
        _;
    }

    /// @notice Offer an instrument to a participant. Controller only.
    function propose(
        uint256 companyId,
        uint256 participantId,
        InstrumentType kind,
        bytes32 termsHash,
        uint64 from,
        uint64 until
    ) external onlyController(companyId) returns (uint256 instrumentId) {
        ParticipantRegistry.Participant memory p = _participant(companyId, participantId);
        if (p.account == address(0)) revert ZeroParticipant();
        address participant = p.account;
        if (kind == InstrumentType.None) revert InvalidKind();
        if (until <= from) revert InvalidWindow();

        instrumentId = ++instrumentCount;
        _instruments[instrumentId] = Instrument({
            instrumentId: instrumentId,
            companyId: companyId,
            participantId: participantId,
            participant: participant,
            kind: kind,
            termsHash: termsHash,
            effectiveFrom: from,
            effectiveUntil: until,
            status: Status.Proposed,
            accruedAmount: 0,
            version: 1
        });
        _instrumentsOfCompany[companyId].push(instrumentId);

        emit InstrumentProposed(instrumentId, companyId, participant, kind, termsHash);
    }

    /// @notice Accept an offered instrument. Participant only.
    function accept(uint256 instrumentId) external {
        Instrument storage instrument = _require(instrumentId);
        if (msg.sender != instrument.participant) revert NotParticipant(instrumentId, msg.sender);
        if (instrument.status != Status.Proposed) revert InvalidStatus(instrumentId, instrument.status);
        instrument.status = Status.Accepted;
        emit InstrumentAccepted(instrumentId, instrument.companyId, msg.sender);
    }

    /// @notice Activate an accepted instrument. Controller only. Accrual requires Active.
    function activate(uint256 instrumentId) external {
        Instrument storage instrument = _require(instrumentId);
        if (msg.sender != registry.controllerOf(instrument.companyId)) revert NotController(instrument.companyId);
        if (instrument.status != Status.Accepted) revert InvalidStatus(instrumentId, instrument.status);
        instrument.status = Status.Active;
        emit InstrumentActivated(instrumentId, instrument.companyId);
    }

    function suspend(uint256 instrumentId) external {
        Instrument storage instrument = _require(instrumentId);
        if (msg.sender != registry.controllerOf(instrument.companyId)) revert NotController(instrument.companyId);
        if (instrument.status != Status.Active) revert InvalidStatus(instrumentId, instrument.status);
        instrument.status = Status.Suspended;
        emit InstrumentSuspended(instrumentId, instrument.companyId);
    }

    function resume(uint256 instrumentId) external {
        Instrument storage instrument = _require(instrumentId);
        if (msg.sender != registry.controllerOf(instrument.companyId)) revert NotController(instrument.companyId);
        if (instrument.status != Status.Suspended) revert InvalidStatus(instrumentId, instrument.status);
        instrument.status = Status.Active;
        emit InstrumentResumed(instrumentId, instrument.companyId);
    }

    /// @notice End an instrument. Controller only. `accruedAmount` is preserved, never zeroed.
    /// @dev Termination is not deletion. What was earned before termination stays owed and stays
    ///      readable; the brief is explicit that terminating an instrument must not delete accrued
    ///      entitlements.
    function terminate(uint256 instrumentId) external {
        Instrument storage instrument = _require(instrumentId);
        if (msg.sender != registry.controllerOf(instrument.companyId)) revert NotController(instrument.companyId);
        Status current = instrument.status;
        if (
            current != Status.Proposed && current != Status.Accepted && current != Status.Active
                && current != Status.Suspended
        ) {
            revert InvalidStatus(instrumentId, current);
        }
        instrument.status = Status.Terminated;
        emit InstrumentTerminated(instrumentId, instrument.companyId, instrument.accruedAmount);
    }

    /// @notice Accrue an entitlement. Controller only, Active instruments only.
    function accrue(uint256 instrumentId, uint256 amount) external {
        Instrument storage instrument = _require(instrumentId);
        if (msg.sender != registry.controllerOf(instrument.companyId)) revert NotController(instrument.companyId);
        if (instrument.status != Status.Active) revert InvalidStatus(instrumentId, instrument.status);
        if (amount == 0) revert ZeroAmount();

        instrument.accruedAmount += amount;
        emit InstrumentAccrued(instrumentId, amount, instrument.accruedAmount);
    }

    // --------------------------------------------------------------------- views

    function instrumentOf(uint256 instrumentId) external view returns (Instrument memory) {
        return _require(instrumentId);
    }

    function instrumentsOf(uint256 companyId) external view returns (uint256[] memory) {
        return _instrumentsOfCompany[companyId];
    }

    /// @notice What this instrument still owes its participant. Readable after termination.
    function accruedOf(uint256 instrumentId) external view returns (uint256) {
        return _require(instrumentId).accruedAmount;
    }

    /// @notice Whether an instrument is currently earning. Suspended and Terminated are not.
    function isActive(uint256 instrumentId) external view returns (bool) {
        return _require(instrumentId).status == Status.Active;
    }

    // --------------------------------------------------------------------- internal

    /// @dev SPEC 5.7: a terminated participant cannot receive a new instrument, but everything
    ///      already accrued to them stands. Only new grants are refused.
    function _participant(uint256 companyId, uint256 participantId)
        private
        view
        returns (ParticipantRegistry.Participant memory p)
    {
        p = participants.participantOf(participantId);
        if (p.companyId != companyId) revert ParticipantCompanyMismatch(participantId);
        if (p.status == ParticipantRegistry.Status.Terminated) revert ParticipantTerminated(participantId);
    }

    function _require(uint256 instrumentId) private view returns (Instrument storage instrument) {
        instrument = _instruments[instrumentId];
        if (instrument.instrumentId == 0) revert UnknownInstrument(instrumentId);
    }
}
