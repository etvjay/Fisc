// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "./base/BaseTest.sol";
import {PaymentApprovalLib} from "../src/libraries/PaymentApprovalLib.sol";
import {MandateRegistry} from "../src/MandateRegistry.sol";

/// @notice Property test: no sequence of payments can move more than the caps allow, no matter how
///         the payment sizes are chosen.
contract CapFuzzTest is BaseTest {
    /// @dev Attempt each of `amounts`; return the total that actually settled.
    function _attemptAll(uint256[] memory amounts) internal returns (uint256 settledTotal) {
        for (uint256 i = 0; i < amounts.length; i++) {
            uint256 amount = bound(amounts[i], 1, 200e6);
            bytes32 requestId = keccak256(abi.encodePacked("fuzz", i));
            uint256 id = _obligationA(requestId, contractor, amount);
            PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, requestId, contractor, amount);
            bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));
            vm.prank(agentKeyA);
            try moduleA.executePayment(approval, sig) {
                settledTotal += amount;
            } catch {}
        }
    }

    function testFuzz_settled_total_never_exceeds_daily_cap(uint256[6] memory amounts) public {
        uint256 total = _attemptAll(_toArray(amounts));
        assertLe(total, DAILY_CAP, "aggregate settled spend never exceeds the daily cap");
        assertLe(usd.balanceOf(address(treasuryA)), 100e6);
        assertEq(usd.balanceOf(contractor), total, "paid out equals settled total");
    }

    function testFuzz_no_single_payment_exceeds_per_tx_cap(uint256 amount) public {
        amount = bound(amount, PER_TX_CAP + 1, 1000e6);
        bytes32 requestId = keccak256(abi.encodePacked("single", amount));
        uint256 id = _obligationA(requestId, contractor, amount);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, requestId, contractor, amount);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(agentKeyA);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.PerTxCapExceeded.selector, amount, PER_TX_CAP));
        moduleA.executePayment(approval, sig);
        assertEq(usd.balanceOf(contractor), 0);
    }

    function testFuzz_counter_equals_sum_of_settled(uint256[4] memory amounts) public {
        uint256 total = _attemptAll(_toArray(amounts));
        assertEq(mandates.spendOf(companyA, address(usd)).daySpent, total, "counter equals actual outflow");
    }

    function _toArray(uint256[6] memory a) internal pure returns (uint256[] memory out) {
        out = new uint256[](a.length);
        for (uint256 i = 0; i < a.length; i++) {
            out[i] = a[i];
        }
    }

    function _toArray(uint256[4] memory a) internal pure returns (uint256[] memory out) {
        out = new uint256[](a.length);
        for (uint256 i = 0; i < a.length; i++) {
            out[i] = a[i];
        }
    }
}
