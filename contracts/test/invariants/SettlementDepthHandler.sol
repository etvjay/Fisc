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

/// @notice Stateful fuzz handler for settlement depth: partial slices of obligations.
/// @dev Separate from `Handler` because the unit under test is the remainder arithmetic, not the
///      cap matrix. Every slice goes through `ExecutionModule.executePayment`; the handler never
///      touches `markSettled` directly, so the invariant cannot pass on a path production lacks.
contract SettlementDepthHandler is Test {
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
    address public immutable payee;

    uint256 public nonceCursor;
    uint256 public requestCursor;
    uint256[] public openIds;

    // Ghost ledger, reconciled against the chain by the invariant contract.
    mapping(uint256 obligationId => uint256 paid) public ghostPaidPerObligation;
    mapping(uint256 obligationId => uint256 slices) public ghostSlicesPerObligation;
    uint256 public ghostSettledTotal;
    uint256 public ghostSettleAttempts;
    uint256 public ghostPartialSettlements;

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
        payee = address(0xC0FFEE);
    }

    function openCount() external view returns (uint256) {
        return openIds.length;
    }

    /// @notice Propose and approve an obligation of `total`, sometimes settling one slice at once.
    function open(bytes32 seed, uint256 total) external {
        total = bound(total, 1, 40e6);
        bytes32 requestId = keccak256(abi.encodePacked("depth", seed, requestCursor++));

        vm.prank(controller);
        uint256 id = obligations.propose(companyId, requestId, payee, address(usd), total);
        vm.prank(controller);
        obligations.approve(id);
        openIds.push(id);

        _trySettle(id, requestId, bound(total, 1, total));
    }

    /// @notice Settle a slice of an existing obligation. Sizes are deliberately allowed to overshoot
    ///         the remainder so the guard is exercised rather than avoided.
    function settleSlice(uint256 index, uint256 amount) external {
        if (openIds.length == 0) return;
        uint256 id = openIds[bound(index, 0, openIds.length - 1)];
        ObligationManager.Obligation memory o = obligations.obligationOf(id);
        _trySettle(id, o.requestId, bound(amount, 0, o.totalAmount + 10e6));
    }

    /// @notice Move time so daily and monthly windows roll under the slices.
    function warp(uint256 secondsForward) external {
        vm.warp(block.timestamp + bound(secondsForward, 0, 40 days));
    }

    function _trySettle(uint256 obligationId, bytes32 requestId, uint256 amount) internal {
        PaymentApprovalLib.PaymentApproval memory approval = PaymentApprovalLib.PaymentApproval({
            companyId: companyId,
            treasury: address(treasury),
            obligationId: obligationId,
            requestId: requestId,
            recipient: payee,
            asset: address(usd),
            amount: amount,
            category: bytes32(0),
            mandateId: mandates.currentMandateId(companyId),
            mandateVersion: mandates.mandateOf(mandates.currentMandateId(companyId)).version,
            controlVersion: registry.controlVersion(companyId),
            nonce: nonceCursor++,
            deadline: block.timestamp + 1 hours
        });
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(controllerKey, module.approvalDigest(approval));
        bytes memory sig = abi.encodePacked(r, s, v);

        ghostSettleAttempts++;
        vm.prank(agentKey);
        try module.executePayment(approval, sig) {
            ghostPaidPerObligation[obligationId] += amount;
            ghostSlicesPerObligation[obligationId] += 1;
            ghostSettledTotal += amount;
            if (obligations.obligationOf(obligationId).status == ObligationManager.Status.PartiallySettled) {
                ghostPartialSettlements++;
            }
        } catch {}
    }
}
