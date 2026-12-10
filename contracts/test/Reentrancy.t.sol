// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "./base/BaseTest.sol";
import {PaymentApprovalLib} from "../src/libraries/PaymentApprovalLib.sol";
import {ExecutionModule} from "../src/ExecutionModule.sol";
import {ReentrantERC20} from "./mocks/ReentrantERC20.sol";

/// @notice An ERC-20 that calls back into the module mid-transfer must not be able to settle twice
///         or move funds a second time.
contract ReentrancyTest is BaseTest {
    ReentrantERC20 internal evil;
    uint256 internal companyC;
    address internal treasuryC;
    ExecutionModule internal moduleC;
    uint256 internal mandateC;
    address internal agentKeyC = makeAddr("agentKeyC");
    uint256 internal agentIdC;

    PaymentApprovalLib.PaymentApproval internal pendingApproval;
    bytes internal pendingSig;

    function setUp() public override {
        super.setUp();

        evil = new ReentrantERC20();
        address tC;
        address mC;
        (companyC,, tC, mC) = factory.createCompany("Evil Target Co", controllerA);
        treasuryC = tC;
        moduleC = ExecutionModule(mC);

        vm.prank(agentOperator);
        agentIdC = agents.register(agentOperator);
        vm.prank(controllerA);
        appointments.appoint(companyC, agentIdC, agentKeyC);

        vm.prank(controllerA);
        mandateC = mandates.issue(
            companyC, address(evil), 20e6, 50e6, 100e6, uint64(block.timestamp), uint64(block.timestamp + 30 days)
        );
        evil.mint(treasuryC, 100e6);
    }

    /// @dev Reentry point invoked by the malicious token during transfer.
    /// @return Whether the reentrant settlement was accepted (it must never be).
    function reenter() external returns (bool) {
        // Try to replay the very approval currently being settled.
        vm.prank(agentKeyC);
        try moduleC.executePayment(pendingApproval, pendingSig) {
            return true;
        } catch (bytes memory) {
            return false;
        }
    }

    function test_reentrant_token_cannot_settle_twice() public {
        bytes32 requestId = _requestId("reenter");
        uint256 id;
        vm.prank(controllerA);
        id = obligations.propose(companyC, requestId, contractor, address(evil), 15e6);
        vm.prank(controllerA);
        obligations.approve(id);

        pendingApproval = PaymentApprovalLib.PaymentApproval({
            companyId: companyC,
            controlVersion: registry.controlVersion(companyC),
            treasury: treasuryC,
            requestId: requestId,
            obligationId: id,
            recipient: contractor,
            asset: address(evil),
            amount: 15e6,
            category: bytes32(0),
            mandateId: mandateC,
            mandateVersion: mandates.mandateOf(mandateC).version,
            nonce: _nextNonce(),
            deadline: block.timestamp + 1 hours
        });
        pendingSig = _sign(controllerAKey, moduleC.approvalDigest(pendingApproval));

        evil.setTarget(address(this));

        vm.prank(agentKeyC);
        moduleC.executePayment(pendingApproval, pendingSig);

        // The token did fire a callback, and the reentrant settlement was refused by the guard.
        assertTrue(evil.reentered(), "token attempted reentry");
        assertFalse(evil.reentrySucceeded(), "reentrant settlement must be refused");

        // Exactly one payment happened.
        assertEq(evil.balanceOf(address(treasuryC)), 85e6, "treasury debited once");
        assertEq(evil.balanceOf(contractor), 15e6, "recipient paid once");
        assertEq(mandates.spendOf(companyC, address(evil)).daySpent, 15e6, "counter charged once");
    }
}
