// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseV2} from "./base/BaseV2.sol";
import {ExecutionModule} from "../src/ExecutionModule.sol";
import {EvidenceRegistry} from "../src/EvidenceRegistry.sol";
import {ObligationManager} from "../src/ObligationManager.sol";
import {AppointmentRegistry} from "../src/AppointmentRegistry.sol";
import {MandateRegistry} from "../src/MandateRegistry.sol";
import {CompanyTreasury} from "../src/CompanyTreasury.sol";
import {PaymentApprovalLib} from "../src/libraries/PaymentApprovalLib.sol";
import {ThresholdController} from "../src/test/ThresholdController.sol";

/// @notice A real 2-of-3 contract controller, not a mock: a company is owned from birth by a
///         threshold multisig that has no key, and a payment is settled through EIP-1271 with two
///         of its three owners having signed the approval digest.
contract ThresholdControllerTest is BaseV2 {
    uint256 internal o1Key = 0x01111;
    uint256 internal o2Key = 0x02222;
    uint256 internal o3Key = 0x03333;
    uint256 internal outsiderKey = 0xDEADBEEF;
    uint256 internal execKeyTKey = 0xE1EC347;

    address internal o1;
    address internal o2;
    address internal o3;
    address internal outsider;
    address internal execKeyT;

    ThresholdController internal controller;
    uint256 internal companyT;
    CompanyTreasury internal treasuryT;
    ExecutionModule internal moduleT;
    uint256 internal agentIdT;
    uint256 internal mandateT;

    uint256 internal execNonce;

    function setUp() public override {
        super.setUp();

        o1 = vm.addr(o1Key);
        o2 = vm.addr(o2Key);
        o3 = vm.addr(o3Key);
        outsider = vm.addr(outsiderKey);
        execKeyT = vm.addr(execKeyTKey);

        controller = new ThresholdController([o1, o2, o3], 2);

        address t;
        address m;
        (companyT,, t, m) = factory.createCompany("Kestrel Vault Co", address(controller));
        treasuryT = CompanyTreasury(payable(t));
        moduleT = ExecutionModule(m);

        vm.prank(agentOperator);
        agentIdT = agents.register(agentOperator);

        // Everything the controller must authorise goes through its own 2-of-3 execute path.
        _exec(
            address(appointments),
            abi.encodeWithSignature("appoint(uint256,uint256,address)", companyT, agentIdT, execKeyT)
        );
        _exec(
            address(mandates),
            abi.encodeWithSignature(
                "issue(uint256,address,uint256,uint256,uint256,uint256,uint256,uint64,uint64)",
                companyT,
                address(usd),
                5e5,
                2e6,
                5e6,
                0,
                5e5,
                validFrom,
                validUntil
            )
        );
        mandateT = mandates.currentMandateId(companyT);

        usd.mint(address(treasuryT), 100e6);
    }

    // ------------------------------------------------------------------ helpers

    /// @dev Sign `digest` with two owners and run one controller call.
    function _exec(address target, bytes memory data) internal returns (bytes memory) {
        bytes32 digest = controller.executeDigest(target, 0, data, execNonce);
        bytes memory sig = abi.encodePacked(_sign(o1Key, digest), _sign(o2Key, digest));
        return controller.execute(target, 0, data, execNonce++, sig);
    }

    function _obligationT(bytes32 requestId, address recipient, uint256 amount) internal returns (uint256 id) {
        bytes memory data = abi.encodeWithSignature(
            "propose(uint256,bytes32,address,address,uint256,bytes32)",
            companyT,
            requestId,
            recipient,
            address(usd),
            amount,
            CATEGORY_COMP
        );
        id = abi.decode(_exec(address(obligations), data), (uint256));
        _exec(address(obligations), abi.encodeCall(ObligationManager.approve, (id)));
    }

    function _approvalT(uint256 obligationId, bytes32 requestId, address recipient, uint256 amount)
        internal
        returns (PaymentApprovalLib.PaymentApproval memory)
    {
        return PaymentApprovalLib.PaymentApproval({
            companyId: companyT,
            treasury: address(treasuryT),
            obligationId: obligationId,
            requestId: requestId,
            recipient: recipient,
            asset: address(usd),
            amount: amount,
            category: CATEGORY_COMP,
            mandateId: mandateT,
            mandateVersion: mandates.mandateOf(mandateT).version,
            controlVersion: registry.controlVersion(companyT),
            nonce: nonceCursor++,
            deadline: block.timestamp + 1 hours
        });
    }

    function _twoOwners(bytes32 digest, uint256 a, uint256 b) internal pure returns (bytes memory) {
        return abi.encodePacked(_sign(a, digest), _sign(b, digest));
    }

    // -------------------------------------------------------------- the controller

    /// @notice The full path on one real controller: a company born owned by a contract, its agent
    ///         appointed and its mandate issued by that contract, and a Conditional payment
    ///         authorised by two of three owners through EIP-1271.
    function test_two_of_three_owners_settle_a_conditional_payment() public {
        bytes32 requestId = _requestId("threshold-conditional");
        uint256 id = _obligationT(requestId, contractor, 2e5);

        assertEq(uint8(mandates.authorityClass(mandateT, 2e5, block.timestamp)), uint8(2), "conditional band");
        assertEq(registry.controllerOf(companyT), address(controller), "the company is owned by the contract");
        assertEq(obligations.createdByOf(id), address(controller), "the contract originated the obligation");

        PaymentApprovalLib.PaymentApproval memory approval = _approvalT(id, requestId, contractor, 2e5);
        bytes32 digest = moduleT.approvalDigest(approval);

        vm.prank(execKeyT);
        assertEq(moduleT.executePayment(approval, _twoOwners(digest, o1Key, o3Key)), digest);

        assertEq(usd.balanceOf(contractor), 2e5, "paid through the contract controller");
        assertEq(usd.balanceOf(address(treasuryT)), 99.8e6);

        EvidenceRegistry.Evidence memory rec = evidence.evidenceOf(digest);
        assertEq(rec.actor, address(controller), "evidence names the controller, not an owner");
        assertEq(rec.decision, evidence.DECISION_ALLOWED());
        assertEq(rec.companyId, companyT);
    }

    /// @notice Two owners is the threshold; three is not a special case.
    function test_three_of_three_owners_also_settle() public {
        bytes32 requestId = _requestId("threshold-three");
        uint256 id = _obligationT(requestId, contractor, 1e5);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalT(id, requestId, contractor, 1e5);
        bytes32 digest = moduleT.approvalDigest(approval);

        bytes memory sig = abi.encodePacked(_sign(o1Key, digest), _sign(o2Key, digest), _sign(o3Key, digest));
        vm.prank(execKeyT);
        moduleT.executePayment(approval, sig);
        assertEq(usd.balanceOf(contractor), 1e5);
    }

    /// @notice One owner is not the controller. The contract answers "no", and the module reports a
    ///         signature failure rather than falling back to reading the blob as a key signature.
    function test_one_of_three_is_refused() public {
        bytes32 requestId = _requestId("threshold-one");
        uint256 id = _obligationT(requestId, contractor, 1e5);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalT(id, requestId, contractor, 1e5);

        bytes32 digest = moduleT.approvalDigest(approval);
        vm.prank(execKeyT);
        vm.expectRevert(ExecutionModule.InvalidApprovalSignature.selector);
        moduleT.executePayment(approval, _sign(o1Key, digest));

        assertEq(usd.balanceOf(contractor), 0, "nothing moved");
    }

    /// @notice Two owners who signed a different digest have authorised nothing.
    function test_wrong_digest_is_refused() public {
        bytes32 requestId = _requestId("threshold-wrong-digest");
        uint256 id = _obligationT(requestId, contractor, 1e5);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalT(id, requestId, contractor, 1e5);

        bytes32 wrong = keccak256("not this approval");
        vm.prank(execKeyT);
        vm.expectRevert(ExecutionModule.InvalidApprovalSignature.selector);
        moduleT.executePayment(approval, _twoOwners(wrong, o1Key, o2Key));
    }

    /// @notice A duplicate signature counts once, so one owner cannot pad the payload into a
    ///         threshold by repeating himself.
    function test_a_duplicate_signer_does_not_reach_the_threshold() public {
        bytes32 requestId = _requestId("threshold-duplicate");
        uint256 id = _obligationT(requestId, contractor, 1e5);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalT(id, requestId, contractor, 1e5);
        bytes32 digest = moduleT.approvalDigest(approval);

        bytes memory dup = abi.encodePacked(_sign(o1Key, digest), _sign(o1Key, digest));
        vm.prank(execKeyT);
        vm.expectRevert(ExecutionModule.InvalidApprovalSignature.selector);
        moduleT.executePayment(approval, dup);

        // The same payload plus a second, distinct owner does pass.
        bytes memory ok = abi.encodePacked(_sign(o1Key, digest), _sign(o1Key, digest), _sign(o2Key, digest));
        vm.prank(execKeyT);
        moduleT.executePayment(approval, ok);
        assertEq(usd.balanceOf(contractor), 1e5);
    }

    /// @notice A signer the controller does not recognise is ignored, not counted: one owner plus a
    ///         stranger is still one owner.
    function test_a_non_owner_signature_is_ignored() public {
        bytes32 requestId = _requestId("threshold-outsider");
        uint256 id = _obligationT(requestId, contractor, 1e5);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalT(id, requestId, contractor, 1e5);
        bytes32 digest = moduleT.approvalDigest(approval);

        vm.prank(execKeyT);
        vm.expectRevert(ExecutionModule.InvalidApprovalSignature.selector);
        moduleT.executePayment(approval, _twoOwners(digest, o1Key, outsiderKey));

        vm.prank(execKeyT);
        moduleT.executePayment(approval, _twoOwners(digest, o1Key, o2Key));
        assertEq(usd.balanceOf(contractor), 1e5);
    }

    /// @notice The controller's own calls obey the same threshold, and a nonce cannot be replayed.
    function test_execute_requires_two_owners_and_refuses_replay() public {
        bytes memory data = abi.encodeCall(MandateRegistry.suspend, (companyT));

        (uint8 v, bytes32 r, bytes32 s) = vm.sign(o1Key, controller.executeDigest(address(mandates), 0, data, 900));
        vm.expectRevert(abi.encodeWithSelector(ThresholdController.BelowThreshold.selector, 0, 2));
        controller.execute(address(mandates), 0, data, 900, abi.encodePacked(r, s, v));

        bytes32 digest = controller.executeDigest(address(mandates), 0, data, 901);
        bytes memory sig = _twoOwners(digest, o1Key, o2Key);
        controller.execute(address(mandates), 0, data, 901, sig);

        vm.expectRevert(abi.encodeWithSelector(ThresholdController.NonceAlreadyExecuted.selector, 901));
        controller.execute(address(mandates), 0, data, 901, sig);
    }

    /// @notice The EIP-1271 surface itself: malformed and over-long payloads are refusals, never a
    ///         shorter-than-threshold read that happens to return the magic value.
    function test_isValidSignature_rejects_malformed_payloads() public view {
        bytes32 digest = keccak256("payload-shape");

        assertEq(controller.isValidSignature(digest, hex""), bytes4(0xffffffff));
        assertEq(controller.isValidSignature(digest, hex"1234"), bytes4(0xffffffff));
        assertEq(controller.isValidSignature(digest, _sign(o1Key, digest)), bytes4(0xffffffff));
        assertEq(controller.isValidSignature(digest, _twoOwners(digest, o1Key, o2Key)), bytes4(0x1626ba7e));
    }

    /// @notice The owners and threshold the company actually points at, as the record will state.
    function test_controller_is_the_configured_two_of_three() public view {
        address[3] memory configured = controller.owners();
        assertEq(configured[0], o1);
        assertEq(configured[1], o2);
        assertEq(configured[2], o3);
        assertEq(controller.threshold(), 2);
    }
}
