// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "./base/BaseTest.sol";
import {PaymentApprovalLib} from "../src/libraries/PaymentApprovalLib.sol";
import {CompanyTreasury} from "../src/CompanyTreasury.sol";
import {ExecutionModule} from "../src/ExecutionModule.sol";
import {CompanyNFT} from "../src/CompanyNFT.sol";
import {MandateRegistry} from "../src/MandateRegistry.sol";
import {ObligationManager} from "../src/ObligationManager.sol";
import {AppointmentRegistry} from "../src/AppointmentRegistry.sol";
import {IERC20Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";

/// @notice The nine acceptance checks from the brief, each as its own test.
contract AcceptanceTest is BaseTest {
    // 1 ---------------------------------------------------------------- identity
    function test_01_companies_have_distinct_identity_and_treasuries() public view {
        assertTrue(companyA != companyB, "company ids distinct");
        assertTrue(tokenA != tokenB, "token ids distinct");
        assertTrue(address(treasuryA) != address(treasuryB), "treasuries distinct");
        assertTrue(address(moduleA) != address(moduleB), "modules distinct");

        assertEq(registry.companyIdOfToken(tokenA), companyA);
        assertEq(registry.companyIdOfToken(tokenB), companyB);
        assertEq(registry.tokenIdOf(companyA), tokenA);
        assertEq(nft.ownerOf(tokenA), controllerA);
        assertEq(nft.ownerOf(tokenB), controllerB);
        assertEq(moduleA.companyId(), companyA);
        assertEq(moduleB.companyId(), companyB);
        // The manifest points at the real objects.
        ICompanyRegistryView manifest = ICompanyRegistryView(address(registry));
        assertEq(manifest.treasuryOf(companyA), address(treasuryA));
        assertEq(manifest.executionModuleOf(companyA), address(moduleA));
    }

    // 2 ------------------------------------------------------------------ funds
    function test_02_treasury_balances_are_isolated() public {
        assertEq(usd.balanceOf(address(treasuryA)), 100e6);
        assertEq(usd.balanceOf(address(treasuryB)), 100e6);

        _settleA(_requestId("iso"), contractor, 15e6);

        assertEq(usd.balanceOf(address(treasuryA)), 85e6, "A debited");
        assertEq(usd.balanceOf(address(treasuryB)), 100e6, "B untouched");
        assertEq(usd.balanceOf(contractor), 15e6);
    }

    // 3 ------------------------------------------------------------- soulbound
    function test_03_direct_nft_transfer_reverts() public {
        vm.prank(controllerA);
        vm.expectRevert(CompanyNFT.CompanyNFTTransferDisabled.selector);
        nft.transferFrom(controllerA, attacker, tokenA);
    }

    function test_03_safe_transfer_reverts() public {
        vm.prank(controllerA);
        vm.expectRevert(CompanyNFT.CompanyNFTTransferDisabled.selector);
        nft.safeTransferFrom(controllerA, attacker, tokenA);
    }

    function test_03_operator_transfer_reverts() public {
        // Controller sets an operator, the operator then tries to move it.
        vm.prank(controllerA);
        nft.setApprovalForAll(attacker, true);
        vm.prank(controllerA);
        nft.approve(attacker, tokenA);

        vm.prank(attacker);
        vm.expectRevert(CompanyNFT.CompanyNFTTransferDisabled.selector);
        nft.transferFrom(controllerA, attacker, tokenA);

        assertEq(nft.ownerOf(tokenA), controllerA, "ownership unchanged");
    }

    // 4 -------------------------------------------------------- cross-company
    function test_04_company_a_execution_key_cannot_act_on_company_b() public {
        uint256 idB;
        vm.prank(controllerB);
        idB = obligations.propose(companyB, _requestId("b"), contractor, address(usd), 5e6);
        vm.prank(controllerB);
        obligations.approve(idB);

        // Build an approval that is valid for B in every respect.
        PaymentApprovalLib.PaymentApproval memory approval = PaymentApprovalLib.PaymentApproval({
            companyId: companyB,
            controlVersion: registry.controlVersion(companyB),
            treasury: address(treasuryB),
            requestId: _requestId("b"),
            obligationId: idB,
            recipient: contractor,
            asset: address(usd),
            amount: 5e6,
            category: bytes32(0),
            mandateId: mandateB,
            mandateVersion: mandates.mandateOf(mandateB).version,
            nonce: _nextNonce(),
            deadline: block.timestamp + 1 hours
        });
        // Even signed by B's own controller, A's key is not appointed for B.
        bytes memory sig = _sign(controllerBKey, moduleB.approvalDigest(approval));

        vm.prank(agentKeyA);
        vm.expectRevert(abi.encodeWithSelector(ExecutionModule.NotAppointedExecutionKey.selector, companyB, agentKeyA));
        moduleB.executePayment(approval, sig);
    }

    function test_04_appointment_is_company_scoped_in_registry() public view {
        assertEq(appointments.agentOfKey(companyA, agentKeyA), agentIdA);
        assertEq(appointments.agentOfKey(companyB, agentKeyA), 0, "A's key unknown to B");
        assertEq(appointments.agentOfKey(companyB, agentKeyB), agentIdB);
        assertEq(appointments.agentOfKey(companyA, agentKeyB), 0, "B's key unknown to A");
    }

    function test_04_agent_cannot_hit_company_a_module_with_company_b_approval() public {
        // A's key calling A's module but with B's companyId in the payload.
        uint256 idA = _obligationA(_requestId("x"), contractor, 5e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(idA, _requestId("x"), contractor, 5e6);
        approval.companyId = companyB;

        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));
        vm.prank(agentKeyA);
        vm.expectRevert(abi.encodeWithSelector(ExecutionModule.CompanyMismatch.selector, companyA, companyB));
        moduleA.executePayment(approval, sig);
    }

    // 5 ------------------------------------------------------- the Northstar pay
    function test_05_fifteen_unit_obligation_settles_and_moves_85_15() public {
        bytes32 requestId = _requestId("northstar-15");
        uint256 before = usd.balanceOf(contractor);

        bytes32 digest = _settleA(requestId, contractor, 15e6);

        assertEq(usd.balanceOf(address(treasuryA)), 85e6, "treasury 100 -> 85");
        assertEq(usd.balanceOf(contractor), before + 15e6, "recipient +15");
        assertTrue(digest != bytes32(0), "settlement digest recorded");

        ObligationManager.Obligation memory o = obligations.obligationOf(1);
        assertEq(uint256(o.status), uint256(ObligationManager.Status.Settled));
        assertEq(o.totalAmount, 15e6);
    }

    // 6 ------------------------------------------------------------- per-tx cap
    function test_06_thirty_unit_payment_reverts_on_per_tx_cap() public {
        uint256 id = _obligationA(_requestId("northstar-30"), contractor, 30e6);
        PaymentApprovalLib.PaymentApproval memory approval =
            _approvalA(id, _requestId("northstar-30"), contractor, 30e6);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(agentKeyA);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.PerTxCapExceeded.selector, 30e6, PER_TX_CAP));
        moduleA.executePayment(approval, sig);

        assertEq(usd.balanceOf(address(treasuryA)), 100e6, "no funds moved");
        assertEq(usd.balanceOf(contractor), 0);
    }

    // 7 ------------------------------------------------------- mandate lifecycle
    function test_07_daily_cap_crossing_reverts_mid_sequence() public {
        // daily cap 50, per-tx 20: 20 + 20 + 20 crosses on the third.
        _settleA(_requestId("d1"), contractor, 20e6);
        _settleA(_requestId("d2"), contractor, 20e6);
        assertEq(mandates.spendOf(companyA, address(usd)).daySpent, 40e6);

        uint256 id = _obligationA(_requestId("d3"), contractor, 15e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, _requestId("d3"), contractor, 15e6);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(agentKeyA);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.DailyCapExceeded.selector, 55e6, DAILY_CAP));
        moduleA.executePayment(approval, sig);

        assertEq(usd.balanceOf(address(treasuryA)), 60e6, "only the two that fit moved");
        assertEq(mandates.spendOf(companyA, address(usd)).daySpent, 40e6, "counter not double charged");
    }

    function test_07_splitting_a_payment_cannot_bypass_daily_cap() public {
        // Two 20s fit (40), a third 20 would make 60 > 50. Splitting the third into 10+10 still fails
        // on the second half because the counter is company-scoped, not per-call.
        _settleA(_requestId("s1"), contractor, 20e6);
        _settleA(_requestId("s2"), contractor, 20e6);

        _settleA(_requestId("s3"), contractor, 10e6); // 50 exactly, fits

        uint256 id = _obligationA(_requestId("s4"), contractor, 5e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, _requestId("s4"), contractor, 5e6);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));
        vm.prank(agentKeyA);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.DailyCapExceeded.selector, 55e6, DAILY_CAP));
        moduleA.executePayment(approval, sig);
    }

    function test_07_daily_window_resets_next_utc_day() public {
        _settleA(_requestId("w1"), contractor, 20e6);
        _settleA(_requestId("w2"), contractor, 20e6);

        vm.warp(block.timestamp + 1 days);
        _settleA(_requestId("w3"), contractor, 20e6);

        assertEq(usd.balanceOf(contractor), 60e6, "new day has a fresh daily budget");
        assertEq(mandates.spendOf(companyA, address(usd)).daySpent, 20e6);
    }

    function test_07_expired_mandate_reverts() public {
        vm.warp(validUntil + 1);

        uint256 id = _obligationA(_requestId("exp"), contractor, 10e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, _requestId("exp"), contractor, 10e6);
        approval.deadline = block.timestamp + 1 hours;
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(agentKeyA);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.MandateExpired.selector, mandateA));
        moduleA.executePayment(approval, sig);
    }

    function test_07_revoked_mandate_reverts() public {
        uint256 id = _obligationA(_requestId("rev"), contractor, 10e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, _requestId("rev"), contractor, 10e6);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(controllerA);
        mandates.revoke(companyA);

        // Revocation advanced the control epoch, so this reverts on the epoch check first:
        // the signature was issued under the mandate that just died.
        vm.prank(agentKeyA);
        vm.expectRevert();
        moduleA.executePayment(approval, sig);

        assertEq(usd.balanceOf(address(treasuryA)), 100e6, "revocation stopped the payment");
    }

    function test_07_revoked_mandate_reverts_on_mandate_check_when_epoch_matches() public {
        // Sign after revocation to isolate the mandate-status check from the epoch check.
        vm.prank(controllerA);
        mandates.revoke(companyA);

        uint256 id = _obligationA(_requestId("rev2"), contractor, 10e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, _requestId("rev2"), contractor, 10e6);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(agentKeyA);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.MandateRevoked.selector, mandateA));
        moduleA.executePayment(approval, sig);
    }

    function test_07_suspended_mandate_reverts_and_resume_restores() public {
        vm.prank(controllerA);
        mandates.suspend(companyA);

        uint256 id = _obligationA(_requestId("sus"), contractor, 10e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, _requestId("sus"), contractor, 10e6);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(agentKeyA);
        vm.expectRevert(abi.encodeWithSelector(MandateRegistry.MandateSuspended.selector, mandateA));
        moduleA.executePayment(approval, sig);

        vm.prank(controllerA);
        mandates.resume(companyA);

        // Re-sign at the new epoch and it settles.
        PaymentApprovalLib.PaymentApproval memory fresh = _approvalA(id, _requestId("sus"), contractor, 10e6);
        bytes memory sig2 = _sign(controllerAKey, moduleA.approvalDigest(fresh));
        vm.prank(agentKeyA);
        moduleA.executePayment(fresh, sig2);
        assertEq(usd.balanceOf(contractor), 10e6);
    }

    function test_07_stale_control_version_reverts() public {
        uint256 id = _obligationA(_requestId("stale"), contractor, 10e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, _requestId("stale"), contractor, 10e6);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));
        uint256 signedAt = approval.controlVersion;

        // A control change that leaves agentKeyA itself intact: appoint a second, unrelated agent.
        // The epoch advances, so an approval signed before it is stale even though the caller is
        // still legitimately appointed.
        vm.prank(agentOperator);
        uint256 secondAgent = agents.register(agentOperator);
        vm.prank(controllerA);
        appointments.appoint(companyA, secondAgent, makeAddr("secondKeyA"));
        assertGt(registry.controlVersion(companyA), signedAt);
        assertEq(appointments.agentOfKey(companyA, agentKeyA), agentIdA, "caller still appointed");

        // Read the current epoch before the prank: an external call inside the expectRevert
        // argument list would consume the pending prank.
        uint256 currentVersion = registry.controlVersion(companyA);
        vm.prank(agentKeyA);
        vm.expectRevert(abi.encodeWithSelector(ExecutionModule.StaleControlVersion.selector, signedAt, currentVersion));
        moduleA.executePayment(approval, sig);
    }

    // 8 --------------------------------------------------------- settle exactly once
    function test_08_obligation_settles_once_and_second_settlement_reverts() public {
        bytes32 requestId = _requestId("once");
        uint256 id = _obligationA(requestId, contractor, 15e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, requestId, contractor, 15e6);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));
        vm.prank(agentKeyA);
        moduleA.executePayment(approval, sig);

        // A brand-new approval (fresh nonce) over the same, already-settled obligation.
        PaymentApprovalLib.PaymentApproval memory again = _approvalA(id, requestId, contractor, 15e6);
        bytes memory sig2 = _sign(controllerAKey, moduleA.approvalDigest(again));
        vm.prank(agentKeyA);
        vm.expectRevert(
            abi.encodeWithSelector(ObligationManager.InvalidStatus.selector, id, ObligationManager.Status.Settled)
        );
        moduleA.executePayment(again, sig2);

        assertEq(usd.balanceOf(contractor), 15e6, "paid exactly once");
        assertEq(usd.balanceOf(address(treasuryA)), 85e6);
    }

    function test_08_replayed_approval_reverts_on_nonce() public {
        bytes32 requestId = _requestId("replay");
        uint256 id = _obligationA(requestId, contractor, 15e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, requestId, contractor, 15e6);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(agentKeyA);
        moduleA.executePayment(approval, sig);

        vm.prank(agentKeyA);
        vm.expectRevert(abi.encodeWithSelector(ExecutionModule.NonceAlreadyUsed.selector, controllerA, approval.nonce));
        moduleA.executePayment(approval, sig);

        assertEq(usd.balanceOf(contractor), 15e6);
    }

    function test_08_modified_amount_reverts_on_signature() public {
        bytes32 requestId = _requestId("mod-amount");
        uint256 id = _obligationA(requestId, contractor, 15e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, requestId, contractor, 15e6);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        approval.amount = 5e6; // tamper post-signature

        vm.prank(agentKeyA);
        vm.expectRevert(ExecutionModule.WrongSigner.selector);
        moduleA.executePayment(approval, sig);
    }

    function test_08_modified_recipient_reverts_on_signature() public {
        bytes32 requestId = _requestId("mod-recipient");
        uint256 id = _obligationA(requestId, contractor, 15e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, requestId, contractor, 15e6);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        approval.recipient = attacker;

        vm.prank(agentKeyA);
        vm.expectRevert(ExecutionModule.WrongSigner.selector);
        moduleA.executePayment(approval, sig);
        assertEq(usd.balanceOf(attacker), 0);
    }

    function test_08_modified_asset_reverts_on_signature() public {
        bytes32 requestId = _requestId("mod-asset");
        uint256 id = _obligationA(requestId, contractor, 15e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, requestId, contractor, 15e6);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        approval.asset = address(0xDEAD);

        vm.prank(agentKeyA);
        vm.expectRevert(ExecutionModule.WrongSigner.selector);
        moduleA.executePayment(approval, sig);
    }

    function test_08_expired_approval_reverts() public {
        bytes32 requestId = _requestId("deadline");
        uint256 id = _obligationA(requestId, contractor, 15e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, requestId, contractor, 15e6);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        uint256 deadline = approval.deadline;
        vm.warp(deadline + 1);
        vm.prank(agentKeyA);
        vm.expectRevert(abi.encodeWithSelector(ExecutionModule.ApprovalExpired.selector, deadline, block.timestamp));
        moduleA.executePayment(approval, sig);
    }

    function test_08_approval_signed_by_non_controller_reverts() public {
        bytes32 requestId = _requestId("not-controller");
        uint256 id = _obligationA(requestId, contractor, 15e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, requestId, contractor, 15e6);
        // The agent's own operator signs, pretending to be the controller.
        bytes memory sig = _sign(controllerBKey, moduleA.approvalDigest(approval));

        vm.prank(agentKeyA);
        vm.expectRevert(ExecutionModule.WrongSigner.selector);
        moduleA.executePayment(approval, sig);
    }

    function test_08_unapproved_obligation_cannot_settle() public {
        bytes32 requestId = _requestId("unapproved");
        vm.prank(controllerA);
        uint256 id = obligations.propose(companyA, requestId, contractor, address(usd), 15e6);

        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, requestId, contractor, 15e6);
        bytes memory sig = _sign(controllerAKey, moduleA.approvalDigest(approval));

        vm.prank(agentKeyA);
        vm.expectRevert(
            abi.encodeWithSelector(ObligationManager.InvalidStatus.selector, id, ObligationManager.Status.Proposed)
        );
        moduleA.executePayment(approval, sig);
    }

    // 9 ----------------------------------------------------------- drain defence
    function test_09_treasury_cannot_be_drained_by_controller() public {
        // The only entry point is `execute`, module-gated. There is no owner sweep.
        vm.prank(controllerA);
        vm.expectRevert(CompanyTreasury.NotExecutionModule.selector);
        treasuryA.execute(address(usd), controllerA, 100e6);

        vm.prank(attacker);
        vm.expectRevert(CompanyTreasury.NotExecutionModule.selector);
        treasuryA.execute(address(usd), attacker, 1);

        // The agent's key cannot reach the treasury directly either.
        vm.prank(agentKeyA);
        vm.expectRevert(CompanyTreasury.NotExecutionModule.selector);
        treasuryA.execute(address(usd), attacker, 1);

        assertEq(usd.balanceOf(address(treasuryA)), 100e6);
    }

    function test_09_treasury_rejects_native_value() public {
        vm.deal(controllerA, 1 ether);
        vm.prank(controllerA);
        (bool ok,) = address(treasuryA).call{value: 1 ether}("");
        assertFalse(ok, "native transfers refused");
    }

    function test_09_execution_module_is_immutable_chokepoint() public view {
        assertEq(treasuryA.executionModule(), address(moduleA));
        assertEq(treasuryB.executionModule(), address(moduleB));
    }

    // ------------------------------------------------------------- EIP-712 shape
    function test_eip712_typehash_matches_canonical_string() public view {
        bytes32 expected = keccak256(
            "PaymentApproval(uint256 companyId,address treasury,uint256 obligationId,bytes32 requestId,"
            "address recipient,address asset,uint256 amount,bytes32 category,uint256 mandateId,"
            "uint256 mandateVersion,uint256 controlVersion,uint256 nonce,uint256 deadline)"
        );
        assertEq(moduleA.PAYMENT_APPROVAL_TYPEHASH(), expected);
    }

    function test_eip712_digest_matches_offchain_reconstruction() public {
        uint256 id = _obligationA(_requestId("domain"), contractor, 15e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, _requestId("domain"), contractor, 15e6);

        bytes32 structHash = PaymentApprovalLib.hash(approval);
        bytes32 domainSeparator = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("ProgrammableCompanyOS"),
                keccak256("1"),
                block.chainid,
                address(moduleA)
            )
        );
        bytes32 expected = keccak256(abi.encodePacked("\x19\x01", domainSeparator, structHash));
        assertEq(moduleA.approvalDigest(approval), expected);
        assertEq(moduleA.domainSeparator(), domainSeparator);
    }
}

interface ICompanyRegistryView {
    function treasuryOf(uint256 companyId) external view returns (address);

    function executionModuleOf(uint256 companyId) external view returns (address);
}
