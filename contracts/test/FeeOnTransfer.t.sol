// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "./base/BaseTest.sol";
import {CompanyTreasury} from "../src/CompanyTreasury.sol";
import {ExecutionModule} from "../src/ExecutionModule.sol";
import {ObligationManager} from "../src/ObligationManager.sol";
import {PaymentApprovalLib} from "../src/libraries/PaymentApprovalLib.sol";
import {FeeOnTransferERC20} from "./mocks/FeeOnTransferERC20.sol";

/// @notice A token that delivers less than it is asked to send must not settle an obligation as if
///         it had delivered the whole amount.
/// @dev The settlement contract this pins is `CompanyTreasury.execute`: it measures the recipient's
///      balance delta and reverts `TransferShortfall` rather than let the module record a payment the
///      beneficiary did not receive. Before that guard existed these same scenarios settled: the
///      obligation reached `Settled` for the full amount, the mandate was charged the full amount and
///      the recipient held the amount minus the fee. That behaviour is recorded in this repository's
///      history (`test_fee_on_transfer_pins_the_documented_shortfall`) and is now refused.
///
///      Every assertion about "what happened" is a read of chain state after the call, not a log. The
///      suite goes through `ExecutionModule.executePayment`, because that is the only path that can
///      move a treasury at all.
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

    function _settleCExpectShortfall(
        uint256 obligationId,
        bytes32 requestId,
        address recipient,
        uint256 amount,
        uint256 received
    ) internal {
        PaymentApprovalLib.PaymentApproval memory approval = _approvalC(obligationId, requestId, recipient, amount);
        bytes memory sig = _sign(controllerAKey, moduleC.approvalDigest(approval));
        vm.prank(agentKeyC);
        vm.expectRevert(
            abi.encodeWithSelector(
                CompanyTreasury.TransferShortfall.selector, address(feeUsd), recipient, amount, received
            )
        );
        moduleC.executePayment(approval, sig);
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

    // ----------------------------------------------- what the guard refuses, and why

    /// @notice The documented scenario, now refused: a 10 obligation under a 1% fee token would
    ///         deliver 9.9, so the treasury refuses and names both amounts.
    function test_fee_on_transfer_settlement_reverts_instead_of_delivering_short() public {
        bytes32 requestId = _requestId("fee-short");
        uint256 id = _obligationC(requestId, contractor, 10e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalC(id, requestId, contractor, 10e6);
        bytes memory sig = _sign(controllerAKey, moduleC.approvalDigest(approval));

        vm.prank(agentKeyC);
        vm.expectRevert(
            abi.encodeWithSelector(CompanyTreasury.TransferShortfall.selector, address(feeUsd), contractor, 10e6, 9.9e6)
        );
        moduleC.executePayment(approval, sig);
    }

    /// @notice A refusal at the treasury leaves nothing behind: the caps are uncharged, the obligation
    ///         is untouched, the nonce is free and the treasury holds every unit it started with. The
    ///         revert is atomic, which is why a short delivery cannot half-settle.
    function test_a_short_delivery_charges_no_cap_and_settles_nothing() public {
        bytes32 requestId = _requestId("fee-atomic");
        uint256 id = _obligationC(requestId, contractor, 10e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalC(id, requestId, contractor, 10e6);
        bytes memory sig = _sign(controllerAKey, moduleC.approvalDigest(approval));

        vm.prank(agentKeyC);
        vm.expectRevert(
            abi.encodeWithSelector(CompanyTreasury.TransferShortfall.selector, address(feeUsd), contractor, 10e6, 9.9e6)
        );
        moduleC.executePayment(approval, sig);

        ObligationManager.Obligation memory o = obligations.obligationOf(id);
        assertEq(uint8(o.status), uint8(ObligationManager.Status.Approved), "obligation still approved");
        assertEq(o.settledAmount, 0, "nothing recorded as settled");
        assertEq(obligations.remainingOf(id), 10e6, "the full obligation is still owed");
        assertEq(mandates.spendOf(companyC, address(feeUsd)).daySpent, 0, "no cap charged");
        assertEq(feeUsd.balanceOf(treasuryC), 100e6, "treasury untouched");
        assertEq(feeUsd.balanceOf(contractor), 0, "recipient untouched");
        assertFalse(moduleC.nonceUsed(agentKeyC, approval.nonce), "nonce not consumed");
    }

    /// @notice A partial slice is refused for the same reason: the slice would have delivered less
    ///         than the slice it recorded, leaving an obligation it believed it had paid down.
    function test_a_partial_slice_under_a_fee_token_is_refused() public {
        bytes32 requestId = _requestId("fee-partial");
        uint256 id = _obligationC(requestId, contractor, 10e6);

        PaymentApprovalLib.PaymentApproval memory approval = _approvalC(id, requestId, contractor, 4e6);
        bytes memory sig = _sign(controllerAKey, moduleC.approvalDigest(approval));
        vm.prank(agentKeyC);
        vm.expectRevert(
            abi.encodeWithSelector(CompanyTreasury.TransferShortfall.selector, address(feeUsd), contractor, 4e6, 3.96e6)
        );
        moduleC.executePayment(approval, sig);

        assertEq(obligations.obligationOf(id).settledAmount, 0);
        assertEq(obligations.remainingOf(id), 10e6);
        assertEq(mandates.spendOf(companyC, address(feeUsd)).daySpent, 0);
    }

    /// @notice The same approval settles once the token stops charging a fee: the refusal was about
    ///         what the token did, not about the approval, so nothing about it was burned.
    function test_the_same_approval_settles_once_the_token_stops_charging() public {
        bytes32 requestId = _requestId("fee-retry");
        uint256 id = _obligationC(requestId, contractor, 10e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalC(id, requestId, contractor, 10e6);
        bytes memory sig = _sign(controllerAKey, moduleC.approvalDigest(approval));

        vm.prank(agentKeyC);
        vm.expectRevert(
            abi.encodeWithSelector(CompanyTreasury.TransferShortfall.selector, address(feeUsd), contractor, 10e6, 9.9e6)
        );
        moduleC.executePayment(approval, sig);

        feeUsd.setFeeBps(0);

        vm.prank(agentKeyC);
        moduleC.executePayment(approval, sig);

        assertEq(feeUsd.balanceOf(contractor), 10e6, "the whole amount arrived");
        assertEq(obligations.obligationOf(id).settledAmount, 10e6, "settled for the whole amount");
        assertEq(uint8(obligations.obligationOf(id).status), uint8(ObligationManager.Status.Settled));
        assertEq(mandates.spendOf(companyC, address(feeUsd)).daySpent, 10e6, "charged once, in full");
    }

    /// @notice A zero-fee token settles exactly as a plain one, so the guard rejects a shortfall
    ///         rather than a token type.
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

    /// @notice A fee of one basis point on a large amount is still a shortfall: the guard compares
    ///         what arrived against what was asked, with no tolerance and no rounding in the payee's
    ///         disfavour.
    function test_a_one_basis_point_fee_is_still_refused() public {
        feeUsd.setFeeBps(1);
        bytes32 requestId = _requestId("fee-one-bp");
        uint256 id = _obligationC(requestId, contractor, 10e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalC(id, requestId, contractor, 10e6);
        bytes memory sig = _sign(controllerAKey, moduleC.approvalDigest(approval));

        vm.prank(agentKeyC);
        vm.expectRevert(
            abi.encodeWithSelector(
                CompanyTreasury.TransferShortfall.selector, address(feeUsd), contractor, 10e6, 9.999e6
            )
        );
        moduleC.executePayment(approval, sig);
    }

    /// @notice A token that charges its fee to the sender pays the payee in full while debiting the
    ///         treasury more than the mandate charged. That is the other half of "never a cap
    ///         breach": the counter would understate the spend, so it is refused too.
    function test_a_sender_side_fee_is_refused_because_the_treasury_would_overpay() public {
        feeUsd.setFeeFromSender(true);
        bytes32 requestId = _requestId("fee-sender-side");
        uint256 id = _obligationC(requestId, contractor, 10e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalC(id, requestId, contractor, 10e6);
        bytes memory sig = _sign(controllerAKey, moduleC.approvalDigest(approval));

        vm.prank(agentKeyC);
        vm.expectRevert(
            abi.encodeWithSelector(CompanyTreasury.TransferOverdraw.selector, address(feeUsd), 10e6, 10.1e6)
        );
        moduleC.executePayment(approval, sig);

        assertEq(feeUsd.balanceOf(treasuryC), 100e6, "treasury untouched");
        assertEq(mandates.spendOf(companyC, address(feeUsd)).daySpent, 0, "no cap charged");
        assertEq(obligations.obligationOf(id).settledAmount, 0);
    }

    /// @notice A payment to the treasury itself delivers nothing to a beneficiary, so it is refused
    ///         for the same reason a short delivery is: the obligation would be recorded as paid
    ///         without anyone receiving it.
    function test_a_payment_to_the_treasury_itself_is_refused() public {
        bytes32 requestId = _requestId("fee-self");
        uint256 id = _obligationC(requestId, treasuryC, 10e6);

        _settleCExpectShortfall(id, requestId, treasuryC, 10e6, 0);
        assertEq(obligations.obligationOf(id).settledAmount, 0);
    }

    /// @notice The guard lives at the transfer, so `checkPayment` cannot predict it: the preflight is
    ///         a view and a fee is a property of the token, not of anything it can read. The
    ///         consequence is pinned here rather than left as a surprise — a token-level shortfall is
    ///         not recordable through `recordDenial`, because the module refuses to attest a denial it
    ///         cannot reproduce. The settlement simply reverts, and the reason is in the revert data.
    function test_a_token_level_shortfall_cannot_be_recorded_as_a_denial() public {
        bytes32 requestId = _requestId("fee-denial");
        uint256 id = _obligationC(requestId, contractor, 10e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalC(id, requestId, contractor, 10e6);
        bytes memory sig = _sign(controllerAKey, moduleC.approvalDigest(approval));

        // The preflight passes: nothing a view can read says the token will deliver short.
        moduleC.checkPayment(approval, sig, agentKeyC);

        vm.prank(agentKeyC);
        vm.expectRevert(ExecutionModule.DenialWouldSucceed.selector);
        moduleC.recordDenial(approval, sig);
    }
}
