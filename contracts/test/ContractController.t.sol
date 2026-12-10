// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseV2} from "./base/BaseV2.sol";
import {ExecutionModule} from "../src/ExecutionModule.sol";
import {EvidenceRegistry} from "../src/EvidenceRegistry.sol";
import {PaymentApprovalLib} from "../src/libraries/PaymentApprovalLib.sol";
import {AuthoritySignature} from "../src/libraries/AuthoritySignature.sol";
import {
    MockSmartWallet,
    MockRefusingController,
    MockOpaqueController,
    MockDirtyMagicController
} from "./mocks/MockControllers.sol";

/// @dev Forwards calldata to the library, which takes `bytes calldata` so the hot path never copies
///      a signature. Test code holds bytes in memory, so it goes through an external frame.
contract SignatureHarness {
    function isValid(bytes32 digest, bytes calldata signature, address authority) external view returns (bool) {
        return AuthoritySignature.isValid(digest, signature, authority);
    }
}

/// @notice A company owned by a contract: a Safe, a board, a threshold signer.
/// @dev Before this, `_validate` recovered every signature with `ecrecover`, so only a key could
///      govern a company. These tests pin the replacement: the controller decides *how* it is asked,
///      and neither path can be satisfied with the other's answer.
contract ContractControllerTest is BaseV2 {
    uint256 internal walletOwnerKey = 0xC0FFEE;
    uint256 internal outsiderKey = 0xBADBAD;
    address internal walletOwner;
    address internal outsider;

    uint256 internal companyC;
    ExecutionModule internal moduleC;
    address internal treasuryC;
    uint256 internal agentIdC;
    uint256 internal mandateC;
    uint256 internal execKeyCPk = 0xE1EC2;
    address internal execKeyC;

    MockSmartWallet internal wallet;

    function setUp() public override {
        super.setUp();

        walletOwner = vm.addr(walletOwnerKey);
        outsider = vm.addr(outsiderKey);
        wallet = new MockSmartWallet(walletOwner);

        address t;
        address m;
        (companyC, , t, m) = factory.createCompany("Vault Co", address(wallet));
        treasuryC = t;
        moduleC = ExecutionModule(m);

        execKeyC = vm.addr(execKeyCPk);
        vm.prank(agentOperator);
        agentIdC = agents.register(agentOperator);

        // The contract is the controller, so it is the contract that appoints and issues mandates.
        vm.prank(address(wallet));
        appointments.appoint(companyC, agentIdC, execKeyC);

        validFrom = uint64(block.timestamp);
        validUntil = uint64(block.timestamp + 30 days);
        vm.prank(address(wallet));
        mandateC = mandates.issue(companyC, address(usd), PER_TX_CAP, DAILY_CAP, MONTHLY_CAP, validFrom, validUntil);
        vm.prank(address(wallet));
        mandateC = mandates.revise(
            companyC, address(usd), PER_TX_CAP, DAILY_CAP, MONTHLY_CAP, AUTONOMOUS_LIMIT, CONDITIONAL_LIMIT,
            validFrom, validUntil
        );

        usd.mint(treasuryC, 100e6);
    }

    // ------------------------------------------------------------------ helpers

    function _approvalC(uint256 obligationId, bytes32 requestId, address recipient, uint256 amount)
        internal
        view
        returns (PaymentApprovalLib.PaymentApproval memory)
    {
        return PaymentApprovalLib.PaymentApproval({
            companyId: companyC,
            treasury: treasuryC,
            obligationId: obligationId,
            requestId: requestId,
            recipient: recipient,
            asset: address(usd),
            amount: amount,
            category: CATEGORY_COMP,
            mandateId: mandateC,
            mandateVersion: mandates.mandateOf(mandateC).version,
            controlVersion: registry.controlVersion(companyC),
            nonce: nonceCursor,
            deadline: block.timestamp + 1 hours
        });
    }

    function _obligationC(bytes32 requestId, address recipient, uint256 amount) internal returns (uint256 id) {
        vm.prank(address(wallet));
        id = obligations.propose(companyC, requestId, recipient, address(usd), amount, CATEGORY_COMP);
        vm.prank(address(wallet));
        obligations.approve(id);
    }

    function _settleC(uint256 signerKey, bytes32 requestId, address recipient, uint256 amount)
        internal
        returns (bytes32 digest)
    {
        uint256 id = _obligationC(requestId, recipient, amount);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalC(id, requestId, recipient, amount);
        bytes memory sig = _sign(signerKey, moduleC.approvalDigest(approval));
        nonceCursor++;
        vm.prank(execKeyC);
        digest = moduleC.executePayment(approval, sig);
    }

    // -------------------------------------------------- the contract controller

    /// @notice A contract controller governs exactly as a key does: its EIP-1271 answer authorises a
    ///         conditional payment, and the settlement names the contract as the actor.
    function test_contract_controller_settles_a_conditional_payment() public {
        bytes32 requestId = _requestId("cc-conditional");
        uint256 id = _obligationC(requestId, contractor, 5e6);

        assertEq(uint8(mandates.authorityClass(mandateC, 5e6, block.timestamp)), uint8(2), "conditional band");
        assertEq(obligations.createdByOf(id), address(wallet), "the contract originated the obligation");

        PaymentApprovalLib.PaymentApproval memory approval = _approvalC(id, requestId, contractor, 5e6);
        bytes32 digest = moduleC.approvalDigest(approval);
        bytes memory walletSig = _sign(walletOwnerKey, digest);

        vm.prank(execKeyC);
        assertEq(moduleC.executePayment(approval, walletSig), digest);

        assertEq(usd.balanceOf(contractor), 5e6, "paid through the contract controller");

        EvidenceRegistry.Evidence memory rec = evidence.evidenceOf(digest);
        assertEq(rec.actor, address(wallet), "evidence names the controller, not the owner key");
        assertEq(rec.decision, evidence.DECISION_ALLOWED());
        assertEq(rec.companyId, companyC);
    }

    /// @notice The same company's Human band works too: the contract proposed the obligation, so the
    ///         controller-originated gate is satisfied by a contract address.
    function test_contract_controller_settles_a_human_payment() public {
        bytes32 requestId = _requestId("cc-human");
        uint256 id = _obligationC(requestId, contractor, 15e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalC(id, requestId, contractor, 15e6);
        bytes memory sig = _sign(walletOwnerKey, moduleC.approvalDigest(approval));

        vm.prank(execKeyC);
        moduleC.executePayment(approval, sig);
        assertEq(usd.balanceOf(contractor), 15e6);
    }

    /// @notice `checkPayment` is a view and must reach the same verdict, including the staticcall
    ///         into the contract controller that EIP-1271 requires.
    function test_check_payment_supports_a_contract_controller() public {
        bytes32 requestId = _requestId("cc-check");
        uint256 id = _obligationC(requestId, contractor, 5e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalC(id, requestId, contractor, 5e6);
        bytes memory sig = _sign(walletOwnerKey, moduleC.approvalDigest(approval));

        moduleC.checkPayment(approval, sig, execKeyC);
    }

    /// @notice A refusal is recorded onchain for a contract controller too, and the record names the
    ///         software version the company approved.
    function test_record_denial_supports_a_contract_controller() public {
        vm.prank(address(wallet));
        appointments.setAgentImplementation(companyC, agentIdC, keccak256("cfo-runtime/1.4.0"));

        bytes32 requestId = _requestId("cc-denial");
        uint256 id = _obligationC(requestId, contractor, 15e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalC(id, requestId, contractor, 15e6);
        // Signed by a key the wallet does not recognise, so the wallet refuses it.
        bytes memory outsiderSig = _sign(outsiderKey, moduleC.approvalDigest(approval));

        vm.prank(execKeyC);
        bytes4 reason = moduleC.recordDenial(approval, outsiderSig);
        assertEq(reason, ExecutionModule.InvalidApprovalSignature.selector, "contract refusal, not a wrong key");

        EvidenceRegistry.Evidence memory rec = evidence.evidenceOf(moduleC.approvalDigest(approval));
        assertEq(rec.decision, evidence.DECISION_DENIED());
        assertEq(rec.agentImplementationVersion, keccak256("cfo-runtime/1.4.0"));
    }

    // ----------------------------------------------------------- the EIP-1271 pitfalls

    /// @notice A 65-byte signature is not a contract's authorisation. The wallet here rejects a key
    ///         it does not own, and the module must not fall back to reading that same blob as an
    ///         ECDSA signature by some other key.
    function test_a_65_byte_signature_cannot_satisfy_a_contract_controller() public {
        bytes32 requestId = _requestId("cc-65-bytes");
        uint256 id = _obligationC(requestId, contractor, 5e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalC(id, requestId, contractor, 5e6);
        bytes memory outsiderSig = _sign(outsiderKey, moduleC.approvalDigest(approval));
        assertEq(outsiderSig.length, 65, "the blob is a well-formed ECDSA signature");

        vm.prank(execKeyC);
        vm.expectRevert(ExecutionModule.InvalidApprovalSignature.selector);
        moduleC.executePayment(approval, outsiderSig);

        // The wallet's own owner key does produce a usable signature: the contract authorised it.
        bytes memory ownerSig = _sign(walletOwnerKey, moduleC.approvalDigest(approval));
        vm.prank(execKeyC);
        moduleC.executePayment(approval, ownerSig);
        assertEq(usd.balanceOf(contractor), 5e6);
    }

    /// @notice A contract that answers with the wrong magic value has refused. Any four bytes are not
    ///         a yes.
    function test_a_contract_returning_the_wrong_magic_value_is_refused() public {
        MockRefusingController refusing = new MockRefusingController(MockRefusingController.Refusal.WrongMagic);
        (uint256 company, ExecutionModule module) = _companyOwnedBy(address(refusing));

        PaymentApprovalLib.PaymentApproval memory approval = _approvalFor(company, 5e6);
        bytes memory sig = _sign(walletOwnerKey, module.approvalDigest(approval));

        vm.prank(execKeyC);
        vm.expectRevert(ExecutionModule.InvalidApprovalSignature.selector);
        module.executePayment(approval, sig);
    }

    /// @notice A contract that reverts on the EIP-1271 call has refused, and the module reports a
    ///         signature failure rather than propagating the contract's own reason.
    function test_a_contract_that_reverts_is_refused() public {
        MockRefusingController refusing = new MockRefusingController(MockRefusingController.Refusal.Revert);
        (uint256 company, ExecutionModule module) = _companyOwnedBy(address(refusing));

        PaymentApprovalLib.PaymentApproval memory approval = _approvalFor(company, 5e6);
        bytes memory sig = _sign(walletOwnerKey, module.approvalDigest(approval));

        vm.prank(execKeyC);
        vm.expectRevert(ExecutionModule.InvalidApprovalSignature.selector);
        module.executePayment(approval, sig);
    }

    /// @notice A contract that returns nothing has refused. A module that treated a successful
    ///         staticcall as consent would accept this one.
    function test_a_contract_with_no_return_value_is_refused() public {
        MockRefusingController silent = new MockRefusingController(MockRefusingController.Refusal.Silent);
        (uint256 company, ExecutionModule module) = _companyOwnedBy(address(silent));

        PaymentApprovalLib.PaymentApproval memory approval = _approvalFor(company, 5e6);

        vm.prank(execKeyC);
        vm.expectRevert(ExecutionModule.InvalidApprovalSignature.selector);
        module.executePayment(approval, hex"");
    }

    /// @notice A contract with no `isValidSignature` at all: the fallback accepts the call and
    ///         returns nothing. Refused.
    function test_a_contract_without_the_interface_is_refused() public {
        MockOpaqueController opaque = new MockOpaqueController();
        (uint256 company, ExecutionModule module) = _companyOwnedBy(address(opaque));

        PaymentApprovalLib.PaymentApproval memory approval = _approvalFor(company, 5e6);

        vm.prank(execKeyC);
        vm.expectRevert(ExecutionModule.InvalidApprovalSignature.selector);
        module.executePayment(approval, hex"");
    }

    /// @notice The magic value with dirty padding is not the magic value. The refusal is a typed one:
    ///         a verifier that decoded the return would revert out of the gate instead.
    function test_a_dirty_magic_value_is_refused_without_reverting() public {
        MockDirtyMagicController dirty = new MockDirtyMagicController();
        (uint256 company, ExecutionModule module) = _companyOwnedBy(address(dirty));

        PaymentApprovalLib.PaymentApproval memory approval = _approvalFor(company, 5e6);

        vm.prank(execKeyC);
        vm.expectRevert(ExecutionModule.InvalidApprovalSignature.selector);
        module.executePayment(approval, hex"");
    }

    /// @notice An address with no code is a key authority: EIP-1271 is never called on it, and a
    ///         signature it could not have made is refused.
    function test_an_address_with_no_code_is_held_to_ecdsa() public {
        SignatureHarness verifier = new SignatureHarness();
        bytes32 digest = keccak256("no-code");

        // A contract that would say yes is not consulted for an address with no code.
        MockRefusingController refusing = new MockRefusingController(MockRefusingController.Refusal.WrongMagic);
        assertFalse(verifier.isValid(digest, _sign(outsiderKey, digest), address(refusing)));

        // An address with no code accepts only its own signature.
        assertTrue(verifier.isValid(digest, _sign(outsiderKey, digest), outsider));
        assertFalse(verifier.isValid(digest, _sign(walletOwnerKey, digest), outsider));

        // Malformed: empty, four bytes, and a 65-byte blob whose v is neither 27 nor 28.
        bytes memory zeroV = abi.encodePacked(bytes32(uint256(1)), bytes32(uint256(2)), uint8(0));
        assertFalse(verifier.isValid(digest, hex"", outsider));
        assertFalse(verifier.isValid(digest, hex"1234", outsider));
        assertFalse(verifier.isValid(digest, zeroV, outsider));
    }

    /// @notice The authority's shape decides the verifier, in both directions, at the library level.
    function test_verifier_follows_the_authority_not_the_signature() public {
        SignatureHarness verifier = new SignatureHarness();
        bytes32 digest = keccak256("shape");
        bytes memory ownerSig = _sign(walletOwnerKey, digest);

        assertTrue(verifier.isValid(digest, ownerSig, walletOwner), "key path accepts its own key");
        assertTrue(verifier.isValid(digest, ownerSig, address(wallet)), "contract path via 1271");
        assertFalse(
            verifier.isValid(
                digest, ownerSig, address(new MockRefusingController(MockRefusingController.Refusal.WrongMagic))
            )
        );
    }

    // ------------------------------------------------------------------- internals

    /// @dev A fresh company whose controller is `controller_`, funded and mandated the same way as
    ///      company C, and whose execution key is `execKeyC`.
    function _companyOwnedBy(address controller_) internal returns (uint256 company, ExecutionModule module) {
        address t;
        address m;
        (company, , t, m) = factory.createCompany("Owned By Contract", controller_);
        module = ExecutionModule(m);
        vm.prank(controller_);
        appointments.appoint(company, agentIdC, execKeyC);
        vm.prank(controller_);
        mandates.issue(company, address(usd), PER_TX_CAP, DAILY_CAP, MONTHLY_CAP, validFrom, validUntil);
        vm.prank(controller_);
        mandates.revise(
            company, address(usd), PER_TX_CAP, DAILY_CAP, MONTHLY_CAP, AUTONOMOUS_LIMIT, CONDITIONAL_LIMIT,
            validFrom, validUntil
        );
        usd.mint(t, 100e6);
    }

    /// @dev One conditional-band approval for `company`, built against its live state.
    function _approvalFor(uint256 company, uint256 amount)
        internal
        returns (PaymentApprovalLib.PaymentApproval memory)
    {
        bytes32 requestId = _requestId(string(abi.encodePacked("cc-owned-", vm.toString(company))));
        address controller = registry.controllerOf(company);
        vm.prank(controller);
        uint256 id = obligations.propose(company, requestId, contractor, address(usd), amount, CATEGORY_COMP);
        vm.prank(controller);
        obligations.approve(id);

        uint256 mandate = mandates.currentMandateId(company);
        return PaymentApprovalLib.PaymentApproval({
            companyId: company,
            treasury: registry.treasuryOf(company),
            obligationId: id,
            requestId: requestId,
            recipient: contractor,
            asset: address(usd),
            amount: amount,
            category: CATEGORY_COMP,
            mandateId: mandate,
            mandateVersion: mandates.mandateOf(mandate).version,
            controlVersion: registry.controlVersion(company),
            nonce: nonceCursor,
            deadline: block.timestamp + 1 hours
        });
    }
}
