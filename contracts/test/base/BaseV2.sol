// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "./BaseTest.sol";
import {PaymentApprovalLib} from "../../src/libraries/PaymentApprovalLib.sol";
import {MandateRegistry} from "../../src/MandateRegistry.sol";

/// @notice Fixture for the v2 authority model: a keyed execution agent and a banded mandate.
/// @dev `BaseTest` issues a v1-shaped mandate (no autonomous band). This fixture adds a key whose
///      private key the test holds, so the autonomous class can actually be exercised, and revises
///      company A's mandate to the three-band shape the design specifies.
abstract contract BaseV2 is BaseTest {
    // Bands for company A: autonomous at or below 2, conditional at or below 10, Human above.
    uint256 internal constant AUTONOMOUS_LIMIT = 2e6;
    uint256 internal constant CONDITIONAL_LIMIT = 10e6;

    uint256 internal execKeyPk = 0xE1EC;
    address internal execKey;

    bytes32 internal constant CATEGORY_COMP = keccak256("compensation");

    function setUp() public virtual override {
        super.setUp();

        execKey = vm.addr(execKeyPk);
        vm.prank(controllerA);
        appointments.appoint(companyA, agentIdA, execKey);

        vm.prank(controllerA);
        mandateA = mandates.revise(
            companyA,
            address(usd),
            PER_TX_CAP,
            DAILY_CAP,
            MONTHLY_CAP,
            AUTONOMOUS_LIMIT,
            CONDITIONAL_LIMIT,
            validFrom,
            validUntil
        );
    }

    /// @dev Build an approval for company A bound to current state.
    function _approval(
        uint256 obligationId,
        bytes32 requestId,
        address recipient,
        uint256 amount,
        bytes32 category
    ) internal view returns (PaymentApprovalLib.PaymentApproval memory) {
        return PaymentApprovalLib.PaymentApproval({
            companyId: companyA,
            treasury: address(treasuryA),
            obligationId: obligationId,
            requestId: requestId,
            recipient: recipient,
            asset: address(usd),
            amount: amount,
            category: category,
            mandateId: mandateA,
            mandateVersion: mandates.mandateOf(mandateA).version,
            controlVersion: registry.controlVersion(companyA),
            nonce: nonceCursor,
            deadline: block.timestamp + 1 hours
        });
    }

    /// @dev Approve the obligation, sign with `signerKey`, and submit from `submitter`.
    function _settleAs(
        uint256 signerKey,
        address submitter,
        bytes32 requestId,
        address recipient,
        uint256 amount,
        bytes32 category
    ) internal returns (bytes32 digest) {
        uint256 id = _obligationWithCategory(requestId, recipient, amount, category);
        PaymentApprovalLib.PaymentApproval memory approval = _approval(id, requestId, recipient, amount, category);
        bytes memory sig = _sign(signerKey, moduleA.approvalDigest(approval));
        nonceCursor++;
        vm.prank(submitter);
        digest = moduleA.executePayment(approval, sig);
    }

    /// @dev Propose and approve an obligation in `category`, as the controller.
    function _obligationWithCategory(bytes32 requestId, address recipient, uint256 amount, bytes32 category)
        internal
        returns (uint256 id)
    {
        vm.prank(controllerA);
        id = obligations.propose(companyA, requestId, recipient, address(usd), amount, category);
        vm.prank(controllerA);
        obligations.approve(id);
    }

    /// @dev Pay the controller-signed conditional band once, so `recipient` becomes established.
    function _establish(address recipient) internal {
        _settleAs(controllerAKey, execKey, _requestId(string(abi.encodePacked("establish-", recipient))), recipient, 3e6, CATEGORY_COMP);
    }

    function _classOf(uint256 amount) internal view returns (MandateRegistry.AuthorityClass) {
        return mandates.authorityClass(mandateA, amount, block.timestamp);
    }
}
