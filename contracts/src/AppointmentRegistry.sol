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
///      Every appointment change advances the company's control epoch.
contract AppointmentRegistry {
    error UnknownCompany(uint256 companyId);
    error UnknownAgent(uint256 agentId);
    error NotController(uint256 companyId);
    error ZeroExecutionKey();
    error NotAppointed(uint256 companyId, uint256 agentId);
    error ExecutionKeyInUse(address executionKey, uint256 heldByAgentId);

    struct Appointment {
        uint256 companyId;
        uint256 agentId;
        address executionKey;
        uint64 appointedAt;
        bool active;
    }

    CompanyRegistry public immutable registry;
    AgentIdentity public immutable agents;

    mapping(uint256 companyId => mapping(uint256 agentId => Appointment)) private _appointments;
    mapping(uint256 companyId => mapping(address key => uint256 agentId)) private _agentOfKey;

    event AgentAppointed(
        uint256 indexed companyId, uint256 indexed agentId, address indexed executionKey, uint256 controlVersion
    );
    event AppointmentRevoked(uint256 indexed companyId, uint256 indexed agentId, uint256 controlVersion);

    constructor(CompanyRegistry registry_, AgentIdentity agents_) {
        registry = registry_;
        agents = agents_;
    }

    modifier onlyController(uint256 companyId) {
        if (msg.sender != registry.controllerOf(companyId)) revert NotController(companyId);
        _;
    }

    /// @notice Appoint `agentId` to company `companyId` with `executionKey`. Controller only.
    /// @dev Re-appointing an existing agent replaces and deactivates its previous key.
    function appoint(uint256 companyId, uint256 agentId, address executionKey) external onlyController(companyId) {
        if (executionKey == address(0)) revert ZeroExecutionKey();
        if (!agents.exists(agentId)) revert UnknownAgent(agentId);
        // A key belongs to exactly one agent per company. Without this, revoking the first agent
        // holding a shared key would silently disarm the second.
        uint256 holder = _agentOfKey[companyId][executionKey];
        if (holder != 0 && holder != agentId) revert ExecutionKeyInUse(executionKey, holder);

        Appointment storage current = _appointments[companyId][agentId];
        if (current.active) {
            delete _agentOfKey[companyId][current.executionKey];
        }
        current.companyId = companyId;
        current.agentId = agentId;
        current.executionKey = executionKey;
        current.appointedAt = uint64(block.timestamp);
        current.active = true;
        _agentOfKey[companyId][executionKey] = agentId;

        uint256 version = registry.bumpControlVersion(companyId);
        emit AgentAppointed(companyId, agentId, executionKey, version);
    }

    /// @notice Revoke an agent's authority over a company. Controller only.
    function revoke(uint256 companyId, uint256 agentId) external onlyController(companyId) {
        Appointment storage current = _appointments[companyId][agentId];
        if (!current.active) revert NotAppointed(companyId, agentId);
        // Only clear the key mapping if it still points at this agent, so a revoke can never
        // disarm a different live appointment that happens to share the key.
        if (_agentOfKey[companyId][current.executionKey] == agentId) {
            delete _agentOfKey[companyId][current.executionKey];
        }
        current.active = false;
        current.executionKey = address(0);

        uint256 version = registry.bumpControlVersion(companyId);
        emit AppointmentRevoked(companyId, agentId, version);
    }

    /// @notice The agent id a caller key resolves to within a company, or zero if not appointed.
    function agentOfKey(uint256 companyId, address key) external view returns (uint256) {
        return _agentOfKey[companyId][key];
    }

    /// @notice Full appointment record.
    function appointmentOf(uint256 companyId, uint256 agentId) external view returns (Appointment memory) {
        return _appointments[companyId][agentId];
    }

    /// @notice Whether `agentId` is appointed and active for `companyId`.
    function isAppointed(uint256 companyId, uint256 agentId) external view returns (bool) {
        return _appointments[companyId][agentId].active;
    }
}
