// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";

import {CompanyRegistry} from "../../src/CompanyRegistry.sol";
import {CompanyTreasury} from "../../src/CompanyTreasury.sol";
import {AppointmentRegistry} from "../../src/AppointmentRegistry.sol";
import {MandateRegistry} from "../../src/MandateRegistry.sol";
import {ObligationManager} from "../../src/ObligationManager.sol";
import {ExecutionModule} from "../../src/ExecutionModule.sol";
import {PaymentApprovalLib} from "../../src/libraries/PaymentApprovalLib.sol";
import {MockERC20} from "../mocks/MockERC20.sol";

/// @notice Stateful fuzz handler. Drives the company A world from random actors.
/// @dev The handler never reverts on business-logic failure: an attempted payment that is correctly
///      refused is a *passing* step, so `fail_on_revert = false` and every action is wrapped in
///      try/catch. What the invariants then assert is that no attempt ever produces a state that
///      breaks a cap, an obligation, or a nonce.
contract Handler is Test {
    CompanyRegistry public immutable registry;
    CompanyTreasury public immutable treasury;
    AppointmentRegistry public immutable appointments;
    MandateRegistry public immutable mandates;
    ObligationManager public immutable obligations;
    ExecutionModule public immutable module;
    MockERC20 public immutable usd;

    uint256 public immutable companyId;
    uint256 public immutable controllerKey;
    address public immutable controller;
    address public immutable agentKey;

    uint256 public nonceCursor;
    uint256 public requestCursor;

    // Ghost accounting, checked against chain state by the invariant suite.
    uint256 public ghostSettledTotal;
    uint256 public ghostSettleCalls;
    mapping(bytes32 requestId => uint256 count) public ghostSettlesPerRequest;
    mapping(uint256 obligationId => uint256 paid) public ghostPaidPerObligation;
    /// @dev Largest per-tx cap in force at the moment any payment settled. Each settlement is
    ///      checked against the cap live at that instant, so a later revision cannot retroactively
    ///      make an earlier payment look illegal.
    uint256 public ghostMaxPerTxCapAtSettlement;
    uint256 public ghostLargestSettledPayment;
    /// @dev True if any settlement ever left a window's spend above that window's cap.
    bool public ghostCapBreach;
    /// @dev Observable evidence the lifecycle actions actually took effect.
    uint256 public ghostHaltCount;
    uint256 public ghostRevisionCount;
    uint256 public ghostSettlesAfterHalt;

    constructor(
        CompanyRegistry registry_,
        CompanyTreasury treasury_,
        AppointmentRegistry appointments_,
        MandateRegistry mandates_,
        ObligationManager obligations_,
        ExecutionModule module_,
        MockERC20 usd_,
        uint256 companyId_,
        uint256 controllerKey_,
        address agentKey_
    ) {
        registry = registry_;
        treasury = treasury_;
        appointments = appointments_;
        mandates = mandates_;
        obligations = obligations_;
        module = module_;
        usd = usd_;
        companyId = companyId_;
        controllerKey = controllerKey_;
        controller = vm.addr(controllerKey_);
        agentKey = agentKey_;

        ghostMaxPerTxCapAtSettlement = 0;
    }

    // ---------------------------------------------------------------- actions

    /// @notice Propose and approve an obligation, then attempt to settle it for `amount`.
    function settle(uint256 amount) external {
        amount = bound(amount, 1, 200e6);
        bytes32 requestId = keccak256(abi.encodePacked("req", requestCursor++));

        vm.prank(controller);
        uint256 obligationId = obligations.propose(companyId, requestId, address(0xC0FFEE), address(usd), amount);
        vm.prank(controller);
        obligations.approve(obligationId);

        PaymentApprovalLib.PaymentApproval memory approval = PaymentApprovalLib.PaymentApproval({
            companyId: companyId,
            controlVersion: registry.controlVersion(companyId),
            treasury: address(treasury),
            requestId: requestId,
            obligationId: obligationId,
            recipient: address(0xC0FFEE),
            asset: address(usd),
            amount: amount,
            category: bytes32(0),
            mandateId: mandates.currentMandateId(companyId),
            mandateVersion: mandates.mandateOf(mandates.currentMandateId(companyId)).version,
            nonce: nonceCursor++,
            deadline: block.timestamp + 1 hours
        });

        (uint8 v, bytes32 r, bytes32 s) = vm.sign(controllerKey, module.approvalDigest(approval));
        bytes memory sig = abi.encodePacked(r, s, v);

        // Read state BEFORE the prank: an external view call in between would consume it and the
        // settlement would run as the handler instead of the appointed key.
        uint256 capInForce = mandates.mandateOf(approval.mandateId).perTxCap;
        vm.prank(agentKey);
        try module.executePayment(approval, sig) {
            ghostSettledTotal += amount;
            ghostSettleCalls += 1;
            ghostSettlesPerRequest[requestId] += 1;
            ghostPaidPerObligation[obligationId] += amount;
            if (capInForce > ghostMaxPerTxCapAtSettlement) ghostMaxPerTxCapAtSettlement = capInForce;
            if (amount > ghostLargestSettledPayment) ghostLargestSettledPayment = amount;

            // The precise property: immediately after a settlement, the window's spend must be at
            // or below the cap that was in force for that settlement.
            MandateRegistry.Mandate memory m = mandates.mandateOf(approval.mandateId);
            MandateRegistry.WindowSpend memory sp = mandates.spendOf(companyId, address(usd));
            if (sp.daySpent > m.dailyCap || sp.monthSpent > m.monthlyCap) {
                ghostCapBreach = true;
            }
            if (mandates.isHalted(companyId)) ghostSettlesAfterHalt += 1;
        } catch {
            // Correctly refused (cap, window, status). Nothing should have moved.
        }
    }

    /// @notice Attempt a settlement whose approval terms were tampered with.
    function settleTampered(uint256 amount, uint256 tamperAmount) external {
        amount = bound(amount, 1, 200e6);
        bytes32 requestId = keccak256(abi.encodePacked("tamper", requestCursor++));

        vm.prank(controller);
        uint256 obligationId = obligations.propose(companyId, requestId, address(0xC0FFEE), address(usd), amount);
        vm.prank(controller);
        obligations.approve(obligationId);

        PaymentApprovalLib.PaymentApproval memory approval = PaymentApprovalLib.PaymentApproval({
            companyId: companyId,
            controlVersion: registry.controlVersion(companyId),
            treasury: address(treasury),
            requestId: requestId,
            obligationId: obligationId,
            recipient: address(0xC0FFEE),
            asset: address(usd),
            amount: amount,
            category: bytes32(0),
            mandateId: mandates.currentMandateId(companyId),
            mandateVersion: mandates.mandateOf(mandates.currentMandateId(companyId)).version,
            nonce: nonceCursor++,
            deadline: block.timestamp + 1 hours
        });

        (uint8 v, bytes32 r, bytes32 s) = vm.sign(controllerKey, module.approvalDigest(approval));
        bytes memory sig = abi.encodePacked(r, s, v);

        approval.amount = bound(tamperAmount, 0, 200e6);

        vm.prank(agentKey);
        try module.executePayment(approval, sig) {
            // Reaching here means the "tampered" amount happened to equal the signed amount, so the
            // approval was genuinely valid. Record it like any other settlement so ghost accounting
            // stays a faithful mirror of chain state.
            ghostSettledTotal += approval.amount;
            ghostSettleCalls += 1;
            ghostSettlesPerRequest[requestId] += 1;
            ghostPaidPerObligation[obligationId] += approval.amount;
        } catch {}
    }

    /// @notice Replay exactly one previously used approval.
    function replay(bytes32 requestId, uint256 obligationId, uint256 amount, uint256 nonce, uint256 controlVersion)
        external
    {
        PaymentApprovalLib.PaymentApproval memory approval = PaymentApprovalLib.PaymentApproval({
            companyId: companyId,
            controlVersion: controlVersion,
            treasury: address(treasury),
            requestId: requestId,
            obligationId: obligationId,
            recipient: address(0xC0FFEE),
            asset: address(usd),
            amount: amount,
            category: bytes32(0),
            mandateId: mandates.currentMandateId(companyId),
            mandateVersion: mandates.mandateOf(mandates.currentMandateId(companyId)).version,
            nonce: nonce,
            deadline: block.timestamp + 1 hours
        });
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(controllerKey, module.approvalDigest(approval));
        bytes memory sig = abi.encodePacked(r, s, v);

        vm.prank(agentKey);
        try module.executePayment(approval, sig) {
            ghostSettledTotal += amount;
            ghostSettlesPerRequest[requestId] += 1;
            ghostPaidPerObligation[obligationId] += amount;
        } catch {}
    }

    /// @notice Voyage time forward so windows roll.
    function warp(uint256 secondsForward) external {
        vm.warp(block.timestamp + bound(secondsForward, 0, 40 days));
    }

    /// @notice Attempt to drain the treasury directly as the controller.
    function tryDrain(address asset, uint256 amount) external {
        vm.prank(controller);
        try treasury.execute(asset, controller, amount) {} catch {}
    }

    /// @notice Suspend, then resume, the mandate. Settlement must be refused in between.
    function toggleSuspend() external {
        uint256 id = mandates.currentMandateId(companyId);
        MandateRegistry.Mandate memory m = mandates.mandateOf(id);
        if (m.status == MandateRegistry.Status.Active) {
            vm.prank(controller);
            try mandates.suspend(companyId) {} catch {}
        } else if (m.status == MandateRegistry.Status.Suspended) {
            vm.prank(controller);
            try mandates.resume(companyId) {} catch {}
        }
    }

    /// @notice Revise the mandate's caps. Must never reset already-spent budget.
    function reviseCaps(uint256 perTx, uint256 daily, uint256 monthly) external {
        if (mandates.isHalted(companyId)) return; // halted companies cannot be re-armed
        vm.prank(controller);
        try mandates.revise(
            companyId,
            address(usd),
            bound(perTx, 1e6, 50e6),
            bound(daily, 1e6, 200e6),
            bound(monthly, 1e6, 400e6),
            uint64(block.timestamp),
            uint64(block.timestamp + 60 days)
        ) {
            ghostRevisionCount += 1;
        } catch {}
    }

    /// @notice Permanently revoke the mandate. After this nothing may settle.
    function revokeMandate() external {
        vm.prank(controller);
        try mandates.revoke(companyId) {
            ghostHaltCount += 1;
        } catch {}
    }

    /// @notice Attempt a settlement from a caller that was never appointed.
    function settleFromStranger(uint256 amount) external {
        amount = bound(amount, 1, 100e6);
        bytes32 requestId = keccak256(abi.encodePacked("stranger", requestCursor++));
        vm.prank(controller);
        uint256 obligationId = obligations.propose(companyId, requestId, address(0xC0FFEE), address(usd), amount);
        vm.prank(controller);
        obligations.approve(obligationId);

        PaymentApprovalLib.PaymentApproval memory approval = PaymentApprovalLib.PaymentApproval({
            companyId: companyId,
            controlVersion: registry.controlVersion(companyId),
            treasury: address(treasury),
            requestId: requestId,
            obligationId: obligationId,
            recipient: address(0xC0FFEE),
            asset: address(usd),
            amount: amount,
            category: bytes32(0),
            mandateId: mandates.currentMandateId(companyId),
            mandateVersion: mandates.mandateOf(mandates.currentMandateId(companyId)).version,
            nonce: nonceCursor++,
            deadline: block.timestamp + 1 hours
        });
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(controllerKey, module.approvalDigest(approval));
        bytes memory sig = abi.encodePacked(r, s, v);

        vm.prank(address(this)); // handler itself is not appointed
        try module.executePayment(approval, sig) {
            ghostSettledTotal += amount;
        } catch {}
    }
}
