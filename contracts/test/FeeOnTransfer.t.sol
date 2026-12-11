// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "./base/BaseTest.sol";
import {ExecutionModule} from "../src/ExecutionModule.sol";
import {ObligationManager} from "../src/ObligationManager.sol";
import {PaymentApprovalLib} from "../src/libraries/PaymentApprovalLib.sol";
import {FeeOnTransferERC20} from "./mocks/FeeOnTransferERC20.sol";

/// @notice What a fee-on-transfer token actually does to a settlement.
/// @dev Every assertion about "what happened" is a read of chain state after the call, not a log.
///      The suite goes through `ExecutionModule.executePayment`, because that is the only path that
///      can move a treasury at all.
contract FeeOnTransferTest is BaseTest {
    uint256 internal constant FEE_BPS = 100; // 1%

    FeeOnTransferERC20 internal feeUsd;
    address internal feeCollector = makeAddr("feeCollector");

    uint256 internal companyC;
    address internal treasuryC;
    ExecutionModule internal moduleC;
    uint256 internal mandateC;
    address internal agentKeyC = makeAddr("agentKeyC");
    uint256 internal agentIdC;

    function setUp() public override {
        super.setUp();

        feeUsd = new FeeOnTransferERC20("Fee USD", "fUSD", 6, FEE_BPS, feeCollector);

        address tC;
        address mC;
        (companyC,, tC, mC) = factory.createCompany("Courier Freight", controllerA);
        treasuryC = tC;
        moduleC = ExecutionModule(mC);

        vm.prank(agentOperator);
        agentIdC = agents.register(agentOperator);
        vm.prank(controllerA);
        appointments.appoint(companyC, agentIdC, agentKeyC);

        vm.prank(controllerA);
        mandateC = mandates.issue(
            companyC,
            address(feeUsd),
            PER_TX_CAP,
            DAILY_CAP,
            MONTHLY_CAP,
            uint64(block.timestamp),
            uint64(block.timestamp + 30 days)
        );

        feeUsd.mint(treasuryC, 100e6);
    }

    // ------------------------------------------------------------------ helpers

    function _obligationC(bytes32 requestId, address recipient, uint256 amount) internal returns (uint256 id) {
        vm.prank(controllerA);
        id = obligations.propose(companyC, requestId, recipient, address(feeUsd), amount);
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
            asset: address(feeUsd),
            amount: amount,
            category: bytes32(0),
            mandateId: mandateC,
            mandateVersion: mandates.mandateOf(mandateC).version,
            nonce: _nextNonce(),
            deadline: block.timestamp + 1 hours
        });
    }

    function _settleC(uint256 obligationId, bytes32 requestId, address recipient, uint256 amount)
        internal
        returns (bytes32)
    {
        PaymentApprovalLib.PaymentApproval memory approval = _approvalC(obligationId, requestId, recipient, amount);
        bytes memory sig = _sign(controllerAKey, moduleC.approvalDigest(approval));
        vm.prank(agentKeyC);
        return moduleC.executePayment(approval, sig);
    }

    // ------------------------------------------------------- the token's own behaviour

    /// @notice The mock really does deliver less than it is asked to, so the settlement tests below
    ///         measure the module and not the fixture.
    function test_fee_token_itself_delivers_less_than_it_is_asked_to_send() public {
        feeUsd.mint(address(this), 10e6);
        feeUsd.transfer(contractor, 10e6);
        assertEq(feeUsd.balanceOf(contractor), 9.9e6, "recipient received the amount minus the fee");
        assertEq(feeUsd.balanceOf(feeCollector), 0.1e6, "the fee went to the collector");
    }

    /// @notice The token's fee is what the transfer itself computes, not an estimate in the test.
    function test_fee_token_reports_the_fee_it_charges() public view {
        assertEq(feeUsd.feeOn(10e6), 0.1e6);
        assertEq(feeUsd.feeOn(1), 0, "a sub-basis-point transfer carries no fee");
    }

    // ------------------------------------------------------------- settlement: today

    /// @notice The README's claim, stated as a test rather than as prose: with a fee-on-transfer
    ///         token the mandate charges the full requested amount, the recipient receives less, the
    ///         obligation is recorded as settled for the full amount, and no cap is breached.
    function test_fee_on_transfer_pins_the_documented_shortfall() public {
        bytes32 requestId = _requestId("fee-short");
        uint256 id = _obligationC(requestId, contractor, 10e6);

        _settleC(id, requestId, contractor, 10e6);

        ObligationManager.Obligation memory o = obligations.obligationOf(id);
        assertEq(uint8(o.status), uint8(ObligationManager.Status.Settled), "obligation marked settled");
        assertEq(o.settledAmount, 10e6, "the obligation is settled for the FULL requested amount");
        assertEq(obligations.remainingOf(id), 0, "no remainder is owed");

        assertEq(feeUsd.balanceOf(contractor), 9.9e6, "the recipient received LESS than the obligation");
        assertEq(feeUsd.balanceOf(treasuryC), 90e6, "the treasury was debited the full 10");
        assertEq(feeUsd.balanceOf(feeCollector), 0.1e6, "the fee went to the collector");

        // The counter charges the requested amount, not what arrived. That is the conservative half
        // of the claim: the counter never under-charges relative to what left the treasury.
        assertEq(mandates.spendOf(companyC, address(feeUsd)).daySpent, 10e6, "the counter charged the full amount");
        assertLe(mandates.spendOf(companyC, address(feeUsd)).daySpent, DAILY_CAP, "no cap breached");
    }

    /// @notice A partial slice behaves the same way, so the shortfall is not a property of paying an
    ///         obligation in one go.
    function test_fee_on_transfer_pins_the_shortfall_on_a_partial_slice() public {
        bytes32 requestId = _requestId("fee-partial");
        uint256 id = _obligationC(requestId, contractor, 10e6);

        _settleC(id, requestId, contractor, 4e6);

        assertEq(feeUsd.balanceOf(contractor), 3.96e6, "the slice delivered less than it recorded");
        assertEq(obligations.obligationOf(id).settledAmount, 4e6, "the slice recorded the full 4");
        assertEq(obligations.remainingOf(id), 6e6);
        assertEq(mandates.spendOf(companyC, address(feeUsd)).daySpent, 4e6);
    }

    /// @notice A zero-fee token settles exactly as a plain one, so the shortfall above is caused by
    ///         the fee and not by the token's type.
    function test_a_zero_fee_token_settles_exactly_as_a_plain_token() public {
        feeUsd.setFeeBps(0);
        bytes32 requestId = _requestId("fee-zero");
        uint256 id = _obligationC(requestId, contractor, 10e6);

        _settleC(id, requestId, contractor, 10e6);

        assertEq(feeUsd.balanceOf(contractor), 10e6);
        assertEq(feeUsd.balanceOf(treasuryC), 90e6);
        assertEq(obligations.obligationOf(id).settledAmount, 10e6);
        assertEq(uint8(obligations.obligationOf(id).status), uint8(ObligationManager.Status.Settled));
    }
}
