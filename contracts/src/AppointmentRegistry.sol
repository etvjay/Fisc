// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AgentIdentity} from "./AgentIdentity.sol";
import {CompanyRegistry} from "./CompanyRegistry.sol";

/// @title AppointmentRegistry
/// @notice Companies appoint an agent and give it a dedicated execution key, scoped to that company.
/// @dev The execution key is what signs the onchain call to the ExecutionModule. It is (companyId,
///      agentId) scoped, so a key appointed by Company A carries no authority over Company B: the
///      execution module resolves the caller through this registry using *its own* company id, and a
///      key that was never appointed there resolves to zero and is rejected.
///
///      An appointment carries the mandate it currently operates under (SPEC 4.7). The mandate
///      registry keeps that current on every issue and revision, so the field is a live link rather
///      than a snapshot that silently rots.
///
///      `appointmentId` is monotonic and survives re-appointment of the same agent, because an
///      appointment is a record of a grant, not a slot to be overwritten. Re-appointing retires the
///      previous record as `Revoked` and mints a new one.
///
///      Expiry is enforced at the caller gate: an appointment past `expiresAt` resolves to zero in
///      `agentOfKey`, so an expired key is refused before any other check runs.
contract AppointmentRegistry {
    error UnknownCompany(uint256 companyId);
    error UnknownAgent(uint256 agentId);
    error NotController(uint256 companyId);
    error ZeroExecutionKey();
    error NotAppointed(uint256 companyId, uint256 agentId);
    error ExecutionKeyInUse(address executionKey, uint256 heldByAgentId);
    error UnknownAppointment(uint256 appointmentId);
    error InvalidStatusTransition(uint256 appointmentId, Status from, Status to);
    error NotMandateRegistry();

    enum Status {
        None,
        Pending,
        Active,
        Suspended,
        Revoked,
        Expired
    }

    struct Appointment {
        uint256 appointmentId;
        uint256 companyId;
        uint256 agentId;
        address executionKey;
        uint256 mandateId;
        uint256 mandateVersion;
        Status status;
        uint64 createdAt;
        uint64 expiresAt;
    }

    CompanyRegistry public immutable registry;
    AgentIdentity public immutable agents;
    /// @notice The mandate registry, allowed to keep `mandateId`/`mandateVersion` current.
    address public mandateRegistry;

    mapping(uint256 appointmentId => Appointment) private _appointments;
    mapping(uint256 companyId => mapping(uint256 agentId => uint256 appointmentId)) private _currentAppointment;
    mapping(uint256 appointmentId => bytes32 version) private _implementation;
    mapping(uint256 companyId => mapping(address key => uint256 agentId)) private _agentOfKey;
    mapping(uint256 companyId => uint256[] agentIds) private _agentsOfCompany;

    event AgentAppointed(
        uint256 indexed appointmentId,
        uint256 indexed companyId,
        uint256 indexed agentId,
        address executionKey,
        uint64 expiresAt,
        uint256 controlVersion
    );
    event AppointmentRevoked(
        uint256 indexed appointmentId, uint256 indexed companyId, uint256 indexed agentId, uint256 controlVersion
    );
    event AppointmentSuspended(
        uint256 indexed appointmentId, uint256 indexed companyId, uint256 indexed agentId, uint256 controlVersion
    );
    event AppointmentResumed(
        uint256 indexed appointmentId, uint256 indexed companyId, uint256 indexed agentId, uint256 controlVersion
    );
    event AppointmentMandateUpdated(
        uint256 indexed appointmentId, uint256 indexed mandateId, uint256 mandateVersion
    );
    event AgentImplementationSet(
        uint256 indexed appointmentId, uint256 indexed companyId, uint256 indexed agentId, bytes32 implementationVersion
    );
    event MandateRegistrySet(address indexed mandateRegistry);

    constructor(CompanyRegistry registry_, AgentIdentity agents_) {
        registry = registry_;
        agents = agents_;
    }

    modifier onlyController(uint256 companyId) {
        if (msg.sender != registry.controllerOf(companyId)) revert NotController(companyId);
        _;
    }

    /// @notice Bind the mandate registry, which updates appointments when a mandate is issued or
    ///         revised. Factory-only, once, before any company is created.
    function setMandateRegistry(address mandateRegistry_) external {
        if (msg.sender != registry.deployer()) revert NotMandateRegistry();
        if (mandateRegistry != address(0)) revert NotMandateRegistry();
        mandateRegistry = mandateRegistry_;
        emit MandateRegistrySet(mandateRegistry_);
    }

    /// @notice Appoint `agentId` to `companyId` with `executionKey`. Controller only.
    /// @dev Re-appointing an existing agent retires the previous appointment and issues a new one, so
    ///      `appointmentId` is never reused for a different grant.
    function appoint(uint256 companyId, uint256 agentId, address executionKey, uint64 expiresAt)
        external
        onlyController(companyId)
        returns (uint256 appointmentId)
    {
        return _appoint(companyId, agentId, executionKey, expiresAt);
    }

    /// @notice Appoint with no expiry.
    function appoint(uint256 companyId, uint256 agentId, address executionKey)
        external
        onlyController(companyId)
        returns (uint256 appointmentId)
    {
        return _appoint(companyId, agentId, executionKey, 0);
    }

    function _appoint(uint256 companyId, uint256 agentId, address executionKey, uint64 expiresAt)
        private
        returns (uint256 appointmentId)
    {
        if (executionKey == address(0)) revert ZeroExecutionKey();
        if (!agents.exists(agentId)) revert UnknownAgent(agentId);
        // A key belongs to exactly one agent per company. Without this, revoking the first agent
        // holding a shared key would silently disarm the second.
        uint256 holder = _agentOfKey[companyId][executionKey];
        if (holder != 0 && holder != agentId) revert ExecutionKeyInUse(executionKey, holder);

        uint256 previousId = _currentAppointment[companyId][agentId];
        if (previousId != 0) {
            Appointment storage previous = _appointments[previousId];
            if (previous.status == Status.Active) {
                delete _agentOfKey[companyId][previous.executionKey];
            }
            previous.status = Status.Revoked;
        }

        appointmentId = uint256(keccak256(abi.encode(companyId, agentId, block.number, previousId)));
        _appointments[appointmentId] = Appointment({
            appointmentId: appointmentId,
            companyId: companyId,
            agentId: agentId,
            executionKey: executionKey,
            mandateId: 0,
            mandateVersion: 0,
            status: Status.Active,
            createdAt: uint64(block.timestamp),
            expiresAt: expiresAt
        });
        // Re-appointing the same agent keeps the software version the controller approved for it:
        // a new execution key does not mean new software, and forgetting the version here would make
        // every later settlement's evidence assert a version the company never set.
        _implementation[appointmentId] = previousId == 0 ? bytes32(0) : _implementation[previousId];
        if (previousId == 0) _agentsOfCompany[companyId].push(agentId);
        _currentAppointment[companyId][agentId] = appointmentId;
        _agentOfKey[companyId][executionKey] = agentId;

        uint256 version = registry.bumpControlVersion(companyId);
        emit AgentAppointed(appointmentId, companyId, agentId, executionKey, expiresAt, version);
    }

    /// @notice Revoke an agent's authority over a company. Controller only.
    function revoke(uint256 companyId, uint256 agentId) external onlyController(companyId) {
        uint256 appointmentId = _currentAppointment[companyId][agentId];
        if (appointmentId == 0) revert NotAppointed(companyId, agentId);
        Appointment storage current = _appointments[appointmentId];
        // Revoking something already revoked is "there is no live appointment", not a bad
        // transition: the caller's intent is already satisfied.
        if (current.status == Status.Revoked) revert NotAppointed(companyId, agentId);
        if (current.status != Status.Active && current.status != Status.Suspended) {
            revert InvalidStatusTransition(appointmentId, current.status, Status.Revoked);
        }
        // Only clear the key mapping if it still points at this agent, so a revoke can never
        // disarm a different live appointment that happens to share the key.
        if (_agentOfKey[companyId][current.executionKey] == agentId) {
            delete _agentOfKey[companyId][current.executionKey];
        }
        current.status = Status.Revoked;
        current.executionKey = address(0);

        uint256 version = registry.bumpControlVersion(companyId);
        emit AppointmentRevoked(appointmentId, companyId, agentId, version);
    }

    /// @notice Suspend an appointment without revoking it. Controller only.
    function suspend(uint256 companyId, uint256 agentId) external onlyController(companyId) {
        uint256 appointmentId = _currentAppointment[companyId][agentId];
        Appointment storage current = _appointments[appointmentId];
        if (appointmentId == 0) revert NotAppointed(companyId, agentId);
        if (current.status != Status.Active) revert InvalidStatusTransition(appointmentId, current.status, Status.Suspended);

        current.status = Status.Suspended;
        uint256 version = registry.bumpControlVersion(companyId);
        emit AppointmentSuspended(appointmentId, companyId, agentId, version);
    }

    /// @notice Resume a suspended appointment, if it has not expired. Controller only.
    function resume(uint256 companyId, uint256 agentId) external onlyController(companyId) {
        uint256 appointmentId = _currentAppointment[companyId][agentId];
        if (appointmentId == 0) revert NotAppointed(companyId, agentId);
        Appointment storage current = _appointments[appointmentId];
        if (current.status != Status.Suspended) revert InvalidStatusTransition(appointmentId, current.status, Status.Active);
        if (current.expiresAt != 0 && block.timestamp > current.expiresAt) {
            revert InvalidStatusTransition(appointmentId, Status.Suspended, Status.Expired);
        }

        current.status = Status.Active;
        _agentOfKey[companyId][current.executionKey] = agentId;
        uint256 version = registry.bumpControlVersion(companyId);
        emit AppointmentResumed(appointmentId, companyId, agentId, version);
    }

    /// @notice Record the mandate an appointment operates under. MandateRegistry only.
    /// @dev Called on every issue and revision, so `mandateId` is the mandate in force rather than the
    ///      one that existed at appointment time.
    function setMandateForCompany(uint256 companyId, uint256 mandateId, uint256 mandateVersion) external {
        if (msg.sender != mandateRegistry) revert NotMandateRegistry();
        uint256[] storage agentIds = _agentsOfCompany[companyId];
        for (uint256 i = 0; i < agentIds.length; ++i) {
            uint256 appointmentId = _currentAppointment[companyId][agentIds[i]];
            if (appointmentId == 0) continue;
            Appointment storage current = _appointments[appointmentId];
            if (current.status != Status.Active) continue;
            current.mandateId = mandateId;
            current.mandateVersion = mandateVersion;
            emit AppointmentMandateUpdated(appointmentId, mandateId, mandateVersion);
        }
    }

    function agentsOfCompany(uint256 companyId) external view returns (uint256[] memory) {
        return _agentsOfCompany[companyId];
    }

    /// @notice Record the agent software/configuration the company has approved for this appointment.
    /// @dev SPEC 9's "agent implementation version". The controller sets it, because it is a statement
    ///      the company makes about the software it permits to propose payments, not a claim the agent
    ///      makes about itself. It is carried into every evidence record the appointment settles, so
    ///      "which software proposed this payment" is answerable from the chain alone.
    ///
    ///      It does not bump the control epoch: the authority granted by the appointment is unchanged,
    ///      so approvals already signed remain valid.
    function setAgentImplementation(uint256 companyId, uint256 agentId, bytes32 implementationVersion)
        external
        onlyController(companyId)
    {
        uint256 appointmentId = _currentAppointment[companyId][agentId];
        if (appointmentId == 0 || _appointments[appointmentId].status != Status.Active) {
            revert NotAppointed(companyId, agentId);
        }
        _implementation[appointmentId] = implementationVersion;
        emit AgentImplementationSet(appointmentId, companyId, agentId, implementationVersion);
    }

    // --------------------------------------------------------------------- views

    /// @notice The implementation version the controller set for an agent's current appointment, or
    ///         zero if it has set none (or there is no live appointment).
    function implementationVersionOf(uint256 companyId, uint256 agentId) external view returns (bytes32) {
        return _implementation[_currentAppointment[companyId][agentId]];
    }

    /// @notice The agent id a caller key resolves to within a company, or zero if not appointed,
    ///         revoked, suspended or expired.
    function agentOfKey(uint256 companyId, address key) external view returns (uint256) {
        uint256 agentId = _agentOfKey[companyId][key];
        if (agentId == 0) return 0;
        Appointment storage current = _appointments[_currentAppointment[companyId][agentId]];
        if (current.status != Status.Active) return 0;
        if (current.expiresAt != 0 && block.timestamp > current.expiresAt) return 0;
        return agentId;
    }

    function appointmentOf(uint256 appointmentId) external view returns (Appointment memory) {
        return _requireAppointment(appointmentId);
    }

    function currentAppointmentId(uint256 companyId, uint256 agentId) external view returns (uint256) {
        return _currentAppointment[companyId][agentId];
    }

    /// @notice Whether `agentId` is appointed, active and unexpired for `companyId`.
    function isAppointed(uint256 companyId, uint256 agentId) external view returns (bool) {
        uint256 appointmentId = _currentAppointment[companyId][agentId];
        if (appointmentId == 0) return false;
        Appointment storage current = _appointments[appointmentId];
        if (current.status != Status.Active) return false;
        return current.expiresAt == 0 || block.timestamp <= current.expiresAt;
    }

    /// @notice The status of an agent's current appointment, resolving expiry on read.
    function statusOf(uint256 companyId, uint256 agentId) external view returns (Status) {
        uint256 appointmentId = _currentAppointment[companyId][agentId];
        if (appointmentId == 0) return Status.None;
        Appointment storage current = _appointments[appointmentId];
        if (
            current.expiresAt != 0 && block.timestamp > current.expiresAt && current.status != Status.Revoked
        ) {
            return Status.Expired;
        }
        return current.status;
    }

    function _requireAppointment(uint256 appointmentId) private view returns (Appointment storage a) {
        a = _appointments[appointmentId];
        if (a.appointmentId == 0) revert UnknownAppointment(appointmentId);
    }
}
