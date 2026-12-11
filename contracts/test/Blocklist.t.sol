// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "./base/BaseTest.sol";
import {BlocklistERC20} from "./mocks/BlocklistERC20.sol";
import {ExecutionModule} from "../src/ExecutionModule.sol";
import {ObligationManager} from "../src/ObligationManager.sol";
import {PaymentApprovalLib} from "../src/libraries/PaymentApprovalLib.sol";

/// @notice A blocklist token refuses to move funds for a blocked address, which turns a settlement
///         into a revert. That is safe, and this suite proves it is safe for the right reason: the
///         whole call unwinds, so no cap is charged and nothing is recorded as settled.
contract BlocklistTest is BaseTest {
    BlocklistERC20 internal blUsd;

    uint256 internal companyC;
    address internal treasuryC;
    ExecutionModule internal moduleC;
    uint256 internal mandateC;
    address internal agentKeyC = makeAddr("agentKeyC");
    uint256 internal agentIdC;

    function setUp() public override {
        super.setUp();

        blUsd = new BlocklistERC20("Blocklist USD", "bUSD", 6);

        address tC;
        address mC;
        (companyC,, tC, mC) = factory.createCompany("Toll Road Trust", controllerA);
        treasuryC = tC;
        moduleC = ExecutionModule(mC);

        vm.prank(agentOperator);
        agentIdC = agents.register(agentOperator);
        vm.prank(controllerA);
        appointments.appoint(companyC, agentIdC, agentKeyC);

        vm.prank(controllerA);
        mandateC = mandates.issue(
            companyC,
            address(blUsd),
            PER_TX_CAP,
            DAILY_CAP,
            MONTHLY_CAP,
            uint64(block.timestamp),
            uint64(block.timestamp + 30 days)
        );

        blUsd.mint(treasuryC, 100e6);
    }

    // ------------------------------------------------------------------ helpers

    function _obligationC(bytes32 requestId, address recipient, uint256 amount) internal returns (uint256 id) {
        vm.prank(controllerA);
        id = obligations.propose(companyC, requestId, recipient, address(blUsd), amount);
        vm.prank(controllerA);
        obligations.approve(id);
    }

    function _approvalC(uint256 obligationId, bytes32 requestId, address recipient, uint256 amount)
        internal
        returns (PaymentApprovalLib.PaymentApproval memory approval)
    {
        approval = PaymentApprovalLib.PaymentApproval({
            companyId: companyC,
            controlVersion: registry.controlVersion(companyC),
            treasury: treasuryC,
            requestId: requestId,
            obligationId: obligationId,
            recipient: recipient,
            asset: address(blUsd),
            amount: amount,
            category: bytes32(0),
            mandateId: mandateC,
            mandateVersion: mandates.mandateOf(mandateC).version,
            nonce: _nextNonce(),
            deadline: block.timestamp + 1 hours
        });
    }

    function _settleC(uint256 obligationId, bytes32 requestId, address recipient, uint256 amount) internal {
        PaymentApprovalLib.PaymentApproval memory approval = _approvalC(obligationId, requestId, recipient, amount);
        bytes memory sig = _sign(controllerAKey, moduleC.approvalDigest(approval));
        vm.prank(agentKeyC);
        moduleC.executePayment(approval, sig);
    }

    // ------------------------------------------------------------------ tests

    /// @notice A blocked beneficiary makes the settlement revert with the token's own error, and
    ///         leaves no trace: no cap charged, no settlement recorded, no nonce consumed.
    function test_blocked_recipient_reverts_the_whole_settlement() public {
        bytes32 requestId = _requestId("bl-recipient");
        uint256 id = _obligationC(requestId, contractor, 10e6);
        blUsd.setBlocked(contractor, true);

        PaymentApprovalLib.PaymentApproval memory approval = _approvalC(id, requestId, contractor, 10e6);
        bytes memory sig = _sign(controllerAKey, moduleC.approvalDigest(approval));

        vm.prank(agentKeyC);
        vm.expectRevert(abi.encodeWithSelector(BlocklistERC20.Blocked.selector, contractor));
        moduleC.executePayment(approval, sig);

        ObligationManager.Obligation memory o = obligations.obligationOf(id);
        assertEq(uint8(o.status), uint8(ObligationManager.Status.Approved), "obligation still approved");
        assertEq(o.settledAmount, 0, "nothing recorded as settled");
        assertEq(mandates.spendOf(companyC, address(blUsd)).daySpent, 0, "no cap charged");
        assertEq(blUsd.balanceOf(treasuryC), 100e6, "treasury untouched");
        assertFalse(moduleC.nonceUsed(agentKeyC, approval.nonce), "nonce not consumed");
    }

    /// @notice A blocked treasury is refused the same way: the failure is the token's, and it
    ///         unwinds the settlement rather than leaving it half-done.
    function test_blocked_treasury_reverts_the_whole_settlement() public {
        bytes32 requestId = _requestId("bl-treasury");
        uint256 id = _obligationC(requestId, contractor, 10e6);
        blUsd.setBlocked(treasuryC, true);

        PaymentApprovalLib.PaymentApproval memory approval = _approvalC(id, requestId, contractor, 10e6);
        bytes memory sig = _sign(controllerAKey, moduleC.approvalDigest(approval));

        vm.prank(agentKeyC);
        vm.expectRevert(abi.encodeWithSelector(BlocklistERC20.Blocked.selector, treasuryC));
        moduleC.executePayment(approval, sig);

        assertEq(obligations.obligationOf(id).settledAmount, 0);
        assertEq(mandates.spendOf(companyC, address(blUsd)).daySpent, 0);
    }

    /// @notice Unblocking the recipient lets the same approval settle: a blocklist refusal consumes
    ///         nothing, so the approval it refused is still good.
    function test_unblocking_the_recipient_lets_the_same_approval_settle() public {
        bytes32 requestId = _requestId("bl-retry");
        uint256 id = _obligationC(requestId, contractor, 10e6);
        blUsd.setBlocked(contractor, true);

        PaymentApprovalLib.PaymentApproval memory approval = _approvalC(id, requestId, contractor, 10e6);
        bytes memory sig = _sign(controllerAKey, moduleC.approvalDigest(approval));

        vm.prank(agentKeyC);
        vm.expectRevert(abi.encodeWithSelector(BlocklistERC20.Blocked.selector, contractor));
        moduleC.executePayment(approval, sig);

        blUsd.setBlocked(contractor, false);

        vm.prank(agentKeyC);
        moduleC.executePayment(approval, sig);

        assertEq(blUsd.balanceOf(contractor), 10e6);
        assertEq(obligations.obligationOf(id).settledAmount, 10e6);
        assertEq(mandates.spendOf(companyC, address(blUsd)).daySpent, 10e6, "charged once, in full");
    }
}
