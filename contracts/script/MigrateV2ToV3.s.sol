// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PaymentApprovalLib} from "../src/libraries/PaymentApprovalLib.sol";

/// @title MigrateV2ToV3
/// @notice Settles v2 company 2's balance out to a payee, so the funds can fund v3.
/// @dev Company 1 on v2 is halted with its mandate revoked, so its balance is permanently immovable —
///      that is the design working, not a bug. Company 2 still has a live mandate, and this drains it
///      by settling real obligations under that mandate. Nothing is swept; every unit moves through
///      the same `executePayment` gate as any other payment, which is why the migration cannot take
///      money the mandate would not let an agent take.
///
///      The v2 contracts on chain are NOT the contracts in this repository any more: v3 changed the
///      obligation and evidence shapes. So every v2 struct is declared here against the deployed ABI
///      rather than imported from `src/`. `PaymentApproval` is safe to reuse because v3 deliberately
///      did not touch it, and the typehash is unchanged.
///
///      Usage:
///        forge script script/MigrateV2ToV3.s.sol --rpc-url $RPC --broadcast --legacy
///
///      Env: V2_REGISTRY, V2_AGENTS, V2_APPOINTMENTS, V2_MANDATES, V2_OBLIGATIONS,
///           V2_COMPANY_ID, V3_REGISTRY, V3_COMPANY_ID, DESTINATION, CONTROLLER_PRIVATE_KEY,
///           AGENT_PRIVATE_KEY.
contract MigrateV2ToV3 is Script {
    uint256 internal constant MAX_PAYMENTS = 8;

    struct MandateV2 {
        uint256 mandateId;
        uint256 companyId;
        uint256 version;
        address asset;
        uint256 perTxCap;
        uint256 dailyCap;
        uint256 monthlyCap;
        uint256 autonomousLimit;
        uint256 conditionalLimit;
        uint64 validFrom;
        uint64 validUntil;
        uint8 status;
        uint256 issuedAtControlVersion;
        uint64 createdAt;
    }

    struct Ctx {
        IV2Registry registry;
        IV2Agents agents;
        IV2Appointments appointments;
        IV2Mandates mandates;
        IV2Obligations obligations;
        IV2Module module;
        address treasury;
        address token;
        address destination;
        uint256 companyId;
        uint256 controllerKey;
        uint256 agentKey;
        address controller;
        address agent;
    }

    function run() external {
        Ctx memory c = _load();

        uint256 balance = IERC20(c.token).balanceOf(c.treasury);
        console2.log("v2 company   ", c.companyId);
        console2.log("v2 treasury  ", c.treasury);
        console2.log("token balance", balance);
        require(balance > 0, "nothing to migrate: v2 company 2 is empty");

        uint256 mandateId = c.mandates.currentMandateId(c.companyId);
        require(mandateId != 0, "v2 company 2 has no mandate: its funds are immovable");
        MandateV2 memory mandate = c.mandates.mandateOf(mandateId);
        require(mandate.status == 1, "v2 mandate 2 is not Active: its funds are immovable");

        // The execution key must be able to call the module at all. Appointing is controller-only and
        // bumps the epoch, so it happens before any approval is built.
        if (c.appointments.agentOfKey(c.companyId, c.agent) == 0) {
            vm.startBroadcast(c.controllerKey);
            uint256 agentId = c.agents.register(c.controller);
            c.appointments.appoint(c.companyId, agentId, c.agent);
            vm.stopBroadcast();
            console2.log("appointed a fresh agent id", agentId);
        }

        uint256 moved;
        uint256 nonce = 7000;

        for (uint256 i = 0; i < MAX_PAYMENTS; ++i) {
            uint256 remaining = IERC20(c.token).balanceOf(c.treasury);
            if (remaining == 0) break;

            uint256 amount = remaining < mandate.perTxCap ? remaining : mandate.perTxCap;
            uint256 obligationId = _proposeAndApprove(c, i, amount);
            bytes32 digest = _settle(c, obligationId, i, amount, ++nonce);

            moved += amount;
            console2.log("settled", amount);
            console2.log("  digest", vm.toString(digest));

            if (amount < remaining) {
                console2.log("per-tx cap split the migration; continuing");
            }
        }

        uint256 left = IERC20(c.token).balanceOf(c.treasury);
        console2.log("--- migration result ---");
        console2.log("moved to payee", moved);
        console2.log("remaining     ", left);
        console2.log("payee balance ", IERC20(c.token).balanceOf(c.destination));

        require(left == 0, "balance remains: the daily or monthly cap blocked the rest, run again later");
    }

    function _proposeAndApprove(Ctx memory c, uint256 index, uint256 amount) internal returns (uint256 id) {
        bytes32 requestId = _requestId(index);
        vm.startBroadcast(c.controllerKey);
        id = c.obligations.propose(c.companyId, requestId, c.destination, c.token, amount);
        c.obligations.approve(id);
        vm.stopBroadcast();
    }

    function _settle(Ctx memory c, uint256 obligationId, uint256 index, uint256 amount, uint256 nonce)
        internal
        returns (bytes32 digest)
    {
        bytes32 requestId = _requestId(index);
        uint256 mandateId = c.mandates.currentMandateId(c.companyId);

        PaymentApprovalLib.PaymentApproval memory approval = PaymentApprovalLib.PaymentApproval({
            companyId: c.companyId,
            treasury: c.treasury,
            obligationId: obligationId,
            requestId: requestId,
            recipient: c.destination,
            asset: c.token,
            amount: amount,
            category: bytes32(0),
            mandateId: mandateId,
            mandateVersion: c.mandates.mandateOf(mandateId).version,
            controlVersion: c.registry.controlVersion(c.companyId),
            nonce: nonce,
            deadline: block.timestamp + 1 days
        });

        (uint8 v, bytes32 r, bytes32 s) = vm.sign(c.controllerKey, c.module.approvalDigest(approval));

        vm.startBroadcast(c.agentKey);
        digest = c.module.executePayment(approval, abi.encodePacked(r, s, v));
        vm.stopBroadcast();
    }

    /// @dev Salted with the block timestamp so a retry after a partial failure does not collide with
    ///      a requestId an earlier attempt already consumed. A half-finished migration must be
    ///      resumable, because the failure it resumes from is a network failure, not a logic one.
    function _requestId(uint256 index) internal view returns (bytes32) {
        return keccak256(abi.encodePacked("migrate-v3-", block.timestamp, "-", index));
    }

    function _load() internal view returns (Ctx memory c) {
        c.registry = IV2Registry(vm.envAddress("V2_REGISTRY"));
        c.agents = IV2Agents(vm.envAddress("V2_AGENTS"));
        c.appointments = IV2Appointments(vm.envAddress("V2_APPOINTMENTS"));
        c.mandates = IV2Mandates(vm.envAddress("V2_MANDATES"));
        c.obligations = IV2Obligations(vm.envAddress("V2_OBLIGATIONS"));

        c.companyId = vm.envUint("V2_COMPANY_ID");
        c.destination = vm.envAddress("DESTINATION");
        c.controllerKey = vm.envUint("CONTROLLER_PRIVATE_KEY");
        c.agentKey = vm.envUint("AGENT_PRIVATE_KEY");
        c.controller = vm.addr(c.controllerKey);
        c.agent = vm.addr(c.agentKey);

        c.treasury = c.registry.treasuryOf(c.companyId);
        c.module = IV2Module(c.registry.executionModuleOf(c.companyId));
        c.token = vm.envAddress("TOKEN");

        require(c.registry.controllerOf(c.companyId) == c.controller, "controller key does not govern this company");
        require(c.destination != address(0), "no destination");

        // Refuse to run unless the system we are funding really is the v3 one this key controls, and
        // it is not the same registry we are draining.
        address v3Registry = vm.envAddress("V3_REGISTRY");
        require(v3Registry != address(c.registry), "destination registry is the source registry");
        require(v3Registry.code.length != 0, "v3 registry has no code at that address");
        uint256 v3Company = vm.envUint("V3_COMPANY_ID");
        require(
            IV2Registry(v3Registry).controllerOf(v3Company) == c.controller, "v3 company is not governed by this key"
        );
        address v3Treasury = IV2Registry(v3Registry).treasuryOf(v3Company);
        require(v3Treasury != address(0), "v3 company has no treasury in its manifest");

        console2.log("v3 registry  ", v3Registry);
        console2.log("v3 treasury  ", v3Treasury);
        console2.log("payee        ", c.destination);
    }
}

interface IV2Registry {
    function controllerOf(uint256 companyId) external view returns (address);
    function controlVersion(uint256 companyId) external view returns (uint256);
    function treasuryOf(uint256 companyId) external view returns (address);
    function executionModuleOf(uint256 companyId) external view returns (address);
}

interface IV2Agents {
    function register(address operator) external returns (uint256);
}

interface IV2Appointments {
    function appoint(uint256 companyId, uint256 agentId, address executionKey) external returns (uint256);
    function agentOfKey(uint256 companyId, address key) external view returns (uint256);
}

interface IV2Mandates {
    function currentMandateId(uint256 companyId) external view returns (uint256);
    function mandateOf(uint256 mandateId) external view returns (MigrateV2ToV3.MandateV2 memory);
}

interface IV2Obligations {
    function propose(uint256 companyId, bytes32 requestId, address recipient, address asset, uint256 amount)
        external
        returns (uint256);
    function approve(uint256 obligationId) external;
}

interface IV2Module {
    function approvalDigest(PaymentApprovalLib.PaymentApproval calldata approval) external view returns (bytes32);
    function executePayment(PaymentApprovalLib.PaymentApproval calldata approval, bytes calldata signature)
        external
        returns (bytes32);
}
