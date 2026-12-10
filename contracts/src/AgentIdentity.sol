// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title AgentIdentity
/// @notice Persistent identity for an autonomous spending agent, decoupled from the key that signs.
/// @dev An agent id never changes. The operator address (the human or system that controls the
///      agent) can be rotated without the agent losing its history, appointments or mandates.
///      The execution key used onchain is a separate, per-appointment credential held by
///      AppointmentRegistry, so a leaked agent key can be revoked without touching identity.
contract AgentIdentity {
    error UnknownAgent(uint256 agentId);
    error NotOperator(uint256 agentId);
    error ZeroAddress();

    struct Agent {
        address operator;
        uint64 createdAt;
    }

    uint256 public agentCount;
    mapping(uint256 agentId => Agent agent) private _agents;

    event AgentRegistered(uint256 indexed agentId, address indexed operator);
    event OperatorRotated(uint256 indexed agentId, address indexed previousOperator, address indexed newOperator);

    /// @notice Register a new agent controlled by `operator`. Returns its permanent id.
    function register(address operator) external returns (uint256 agentId) {
        if (operator == address(0)) revert ZeroAddress();
        agentId = ++agentCount;
        _agents[agentId] = Agent({operator: operator, createdAt: uint64(block.timestamp)});
        emit AgentRegistered(agentId, operator);
    }

    /// @notice Rotate the operator of an agent. Current operator only.
    function rotateOperator(uint256 agentId, address newOperator) external {
        Agent storage agent = _agents[agentId];
        if (agent.operator == address(0)) revert UnknownAgent(agentId);
        if (msg.sender != agent.operator) revert NotOperator(agentId);
        if (newOperator == address(0)) revert ZeroAddress();
        address previous = agent.operator;
        agent.operator = newOperator;
        emit OperatorRotated(agentId, previous, newOperator);
    }

    function operatorOf(uint256 agentId) external view returns (address) {
        return _agents[agentId].operator;
    }

    function exists(uint256 agentId) external view returns (bool) {
        return _agents[agentId].operator != address(0);
    }
}
