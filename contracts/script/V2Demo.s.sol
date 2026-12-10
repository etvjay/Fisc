// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {CompanyRegistry} from "../src/CompanyRegistry.sol";
import {AgentIdentity} from "../src/AgentIdentity.sol";
import {AppointmentRegistry} from "../src/AppointmentRegistry.sol";
import {MandateRegistry} from "../src/MandateRegistry.sol";
import {ObligationManager} from "../src/ObligationManager.sol";
import {ParticipantRegistry} from "../src/ParticipantRegistry.sol";
import {ParticipationRegistry} from "../src/ParticipationRegistry.sol";
import {EvidenceRegistry} from "../src/EvidenceRegistry.sol";
import {ExecutionModule} from "../src/ExecutionModule.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PaymentApprovalLib} from "../src/libraries/PaymentApprovalLib.sol";

/// @title V2Demo
/// @notice The live demo for company 1, one step at a time, against an already-deployed v2 system.
/// @dev Nothing here deploys. Every address comes from the environment, so the same script runs
///      against a rehearsal chain and against Aevum without a code change.
///
///      `forge script` will not broadcast a transaction it knows will revert, so the two refusals are
///      emitted as calldata and submitted with `cast send`, exactly as v1's `Refusals.s.sol` did. That
///      produces a real status-0 transaction with a real hash, which is the artefact the demo needs.
///
///      STEP=setup              register agent, appoint, issue mandate, instrument, three settlements
///      STEP=refusal-per-tx      emit the 300,000 attempt that must fail on the per-tx cap
///      STEP=record-denial-1     recordDenial for it (after the status-0 transaction lands)
///      STEP=revoke              revoke the mandate
///      STEP=refusal-revoked     emit the post-revocation attempt
///      STEP=record-denial-2     recordDenial for it
///
///      WHY THE FIRST PAYMENT IS NOT AUTONOMOUS — read this before running it. The autonomous path
///      requires `paidCount(recipient) > 0`: a hijacked agent may repeat a payee, never invent one.
///      The contractor has never been paid by this company, so a first autonomous payment is
///      impossible by construction, not by accident. The demo therefore opens with a controller-signed
///      150,000 "establishing" payment, after which the 100,000 obligation settles with the agent's
///      signature alone. That is the rule working, and the demo says so out loud instead of hiding it.
///
///      The establishing payment is 150,000 and not 50,000 for a second, sharper reason: an amount at
///      or below `autonomousLimit` is classified Autonomous, so a *small* first payment to a new payee
///      is refused whichever key signs it. Opening a payee requires clearing the autonomous band.
contract V2Demo is Script {
    // 6-decimal units. The live chain holds exactly 1.0 tUSD8 between two treasuries.
    // The establishing payment must sit ABOVE autonomousLimit, not below it. A payment inside the
    // autonomous band is classified Autonomous, which requires an already-established payee, so a
    // small first payment to a new contractor is impossible with either signature. Proven by
    // test_a_new_payee_cannot_be_paid_inside_the_autonomous_band.
    // v3 is funded with 0.4 tUSD8, so the three settlements are sized to spend it exactly:
    // 120,000 to open the payee (above the 100,000 autonomous band, as the rule requires),
    // 100,000 autonomous, 180,000 conditional. Override with env when the funding differs.
    function _establish() internal view returns (uint256) {
        return vm.envOr("DEMO_ESTABLISH", uint256(120_000));
    }

    uint256 internal constant OBLIGATION_A = 100_000;

    function _obligationB() internal view returns (uint256) {
        return vm.envOr("DEMO_OBLIGATION_B", uint256(180_000));
    }
    uint256 internal constant ACCRUAL = 50_000;
    uint256 internal constant PER_TX_ATTEMPT = 300_000;
    uint256 internal constant REVOKED_ATTEMPT = 100_000;

    uint256 internal constant AUTONOMOUS_LIMIT = 100_000;
    uint256 internal constant CONDITIONAL_LIMIT = 250_000;
    uint256 internal constant PER_TX_CAP = 250_000;
    uint256 internal constant DAILY_CAP = 600_000;
    uint256 internal constant MONTHLY_CAP = 600_000;

    /// @dev Nonces for the success path. The refusal path starts at 9100 so the two can never collide.
    uint256 internal nonceSeed = 9000;

    struct Ctx {
        CompanyRegistry registry;
        AgentIdentity agents;
        AppointmentRegistry appointments;
        MandateRegistry mandates;
        ObligationManager obligations;
        ParticipantRegistry participants;
        ParticipationRegistry participation;
        EvidenceRegistry evidence;
        ExecutionModule module;
        address treasury;
        address token;
        uint256 companyId;
        uint256 controllerKey;
        uint256 agentKey;
        uint256 contractorKey;
        address agent;
        address contractor;
    }

    function run() external {
        Ctx memory c = _load();
        string memory step = vm.envOr("STEP", string("setup"));

        if (_eq(step, "setup")) _setup(c);
        else if (_eq(step, "refusal-per-tx")) _emitRefusal(c, 1);
        else if (_eq(step, "record-denial-1")) _recordDenial(c, 1);
        else if (_eq(step, "revoke")) _revoke(c);
        else if (_eq(step, "refusal-revoked")) _emitRefusal(c, 2);
        else if (_eq(step, "record-denial-2")) _recordDenial(c, 2);
        else if (_eq(step, "settle-remaining")) _settleRemaining(c);
        else revert("unknown STEP");
    }

    // ------------------------------------------------------------------- setup

    function _setup(Ctx memory c) internal {
        vm.startBroadcast(c.controllerKey);

        uint256 agentId = c.agents.register(vm.addr(c.controllerKey));
        c.appointments.appoint(c.companyId, agentId, c.agent);

        uint256 mandateId = c.mandates.issue(
            c.companyId,
            c.token,
            PER_TX_CAP,
            DAILY_CAP,
            MONTHLY_CAP,
            AUTONOMOUS_LIMIT,
            CONDITIONAL_LIMIT,
            uint64(block.timestamp),
            uint64(block.timestamp + 365 days)
        );

        uint256 participantId = c.participants.register(
            c.companyId, c.contractor, keccak256("contractor"), keccak256("consent:demo:v1")
        );
        c.participants.setStatus(participantId, ParticipantRegistry.Status.Active);

        uint256 instrumentId = c.participation.propose(
            c.companyId,
            participantId,
            ParticipationRegistry.InstrumentType.Compensation,
            keccak256("compensation:contractor:v1"),
            uint64(block.timestamp),
            uint64(block.timestamp + 365 days)
        );

        vm.stopBroadcast();

        vm.startBroadcast(c.contractorKey);
        c.participation.accept(instrumentId);
        vm.stopBroadcast();

        vm.startBroadcast(c.controllerKey);
        c.participation.activate(instrumentId);
        c.participation.accrue(instrumentId, ACCRUAL);
        vm.stopBroadcast();

        console2.log("participantId", participantId);
        console2.log("agentId  ", agentId);
        console2.log("mandateId", mandateId);
        console2.log("instrumentId", instrumentId);
        console2.log("accrued  ", c.participation.accruedOf(instrumentId));

        // Rehearsal affordance: DEMO_STOP_AFTER=n proposes and approves settlement n, then stops
        // before submitting it. That reproduces the exact partial state a network failure leaves
        // behind, so STEP=settle-remaining can be proven against it rather than argued about.
        uint256 stopAfter = vm.envOr("DEMO_STOP_AFTER", uint256(0));

        // 1. Establishing payment. The payee is new, so this one cannot be autonomous, and it must
        //    be above autonomousLimit or the class itself would forbid it.
        uint256 establish = _establish();
        uint256 obligationB = _obligationB();
        if (!_settle(c, "demo-establish", establish, c.controllerKey, "Conditional (establishing the payee)", 1, stopAfter)) {
            return;
        }

        // 2. Obligation A. paidCount is now 1, the amount is at the autonomous limit, so the agent
        //    signs for itself and no controller signature exists anywhere in this transaction.
        if (!_settle(c, "demo-obligation-a", OBLIGATION_A, c.agentKey, "Autonomous (agent signature only)", 2, stopAfter)) {
            return;
        }

        // 3. Obligation B. Above the autonomous band, inside the conditional band: controller signs.
        _settle(c, "demo-obligation-b", obligationB, c.controllerKey, "Conditional (controller signature)", 3, stopAfter);

        console2.log("--- after setup ---");
        console2.log("treasury   ", _balance(c));
        console2.log("paidCount  ", c.module.paidCount(c.contractor));
        console2.log("evidence   ", c.evidence.recordCount());
    }

    /// @dev Propose + approve as the controller, then submit from the execution key with `signerKey`.
    function _settle(
        Ctx memory c,
        string memory label,
        uint256 amount,
        uint256 signerKey,
        string memory expect,
        uint256 index,
        uint256 stopAfter
    ) internal returns (bool proceed) {
        uint256 obligationId = _proposeAndApprove(c, keccak256(bytes(label)), amount);

        if (index == stopAfter) {
            console2.log("--- stopped before submitting ---");
            console2.log(label);
            console2.log("  obligationId", obligationId);
            console2.log("  status Approved, not settled (rehearsal partial state)");
            return false;
        }

        (PaymentApprovalLib.PaymentApproval memory approval, bytes memory sig) =
            _signed(c, obligationId, keccak256(bytes(label)), amount, ++nonceSeed, signerKey);

        vm.startBroadcast(c.agentKey);
        bytes32 digest = c.module.executePayment(approval, sig);
        vm.stopBroadcast();

        _logSettlement(c, label, amount, digest, expect);
        return true;
    }

    function _proposeAndApprove(Ctx memory c, bytes32 requestId, uint256 amount) internal returns (uint256 obligationId) {
        vm.startBroadcast(c.controllerKey);
        obligationId = c.obligations.propose(c.companyId, requestId, c.contractor, c.token, amount);
        c.obligations.approve(obligationId);
        vm.stopBroadcast();
    }

    function _signed(
        Ctx memory c,
        uint256 obligationId,
        bytes32 requestId,
        uint256 amount,
        uint256 nonce,
        uint256 signerKey
    ) internal view returns (PaymentApprovalLib.PaymentApproval memory approval, bytes memory sig) {
        approval = _approval(c, obligationId, requestId, amount, nonce);
        (uint8 v, bytes32 r, bytes32 sigS) = vm.sign(signerKey, c.module.approvalDigest(approval));
        sig = abi.encodePacked(r, sigS, v);
    }

    /// @dev Split out of `_settle` to keep its frame within stack limits.
    function _logSettlement(Ctx memory c, string memory label, uint256 amount, bytes32 digest, string memory expect)
        private
        view
    {
        console2.log("--- settlement ---");
        console2.log(label);
        console2.log("  amount  ", amount);
        console2.log("  class   ", expect);
        console2.log("  digest  ", vm.toString(digest));
        console2.log("  treasury", _balance(c));
    }

    // ------------------------------------------------------- resume after a failure

    /// @notice Finish a run that stopped part-way, driving off current chain state only.
    /// @dev Safe to run twice: a settled obligation is skipped, and an obligation that does not
    ///      exist is created only when it is missing. Nothing here touches the mandate, the
    ///      instrument or the appointment — re-appointing would bump the control epoch and strand the
    ///      mandate the earlier run already issued.
    function _settleRemaining(Ctx memory c) internal {
        // 1. Obligation 2 — the autonomous one the interrupted run left approved but unsettled.
        (bool hasTwo, ObligationManager.Obligation memory two) = _tryObligation(c, 2);
        require(hasTwo, "obligation 2 is missing: this is not the state to resume from");

        if (two.status == ObligationManager.Status.Approved) {
            _submit(c, two, 9200, c.agentKey, "Autonomous (agent signature only)");
        } else {
            console2.log("obligation 2 already settled, skipped");
        }

        // 2. Obligation 3 — created only if it does not exist yet.
        (bool hasThree,) = _tryObligation(c, 3);
        if (!hasThree) {
            bytes32 requestId = keccak256(bytes("demo-obligation-b"));
            vm.startBroadcast(c.controllerKey);
            uint256 id = c.obligations.propose(c.companyId, requestId, c.contractor, c.token, _obligationB());
            c.obligations.approve(id);
            vm.stopBroadcast();
            console2.log("proposed + approved obligation 3 for", _obligationB());
        }

        (bool hasThreeNow, ObligationManager.Obligation memory three) = _tryObligation(c, 3);
        require(hasThreeNow, "obligation 3 could not be created");

        if (three.status == ObligationManager.Status.Approved) {
            _submit(c, three, 9201, c.controllerKey, "Conditional (controller signature)");
        } else {
            console2.log("obligation 3 already settled, skipped");
        }

        uint256 treasury = _balance(c);
        uint256 paid = c.module.paidCount(c.contractor);
        uint256 records = c.evidence.recordCount();

        console2.log("--- after settle-remaining ---");
        console2.log("treasury  ", treasury);
        console2.log("paidCount ", paid);
        console2.log("recordCount", records);

        uint256 expected = vm.envOr("DEMO_EXPECTED_TREASURY", uint256(0));
        require(treasury == expected, "treasury is not the expected remainder");
        require(paid == 3, "paidCount is not 3");
        require(records == 3, "recordCount is not 3");
        console2.log("assertions OK: treasury remainder, paidCount 3, recordCount 3");
    }

    /// @dev Submit an already-approved obligation, taking every field from the chain.
    function _submit(
        Ctx memory c,
        ObligationManager.Obligation memory obligation,
        uint256 nonce,
        uint256 signerKey,
        string memory expect
    ) internal {
        PaymentApprovalLib.PaymentApproval memory approval = PaymentApprovalLib.PaymentApproval({
            companyId: c.companyId,
            treasury: c.treasury,
            obligationId: obligation.obligationId,
            requestId: obligation.requestId,
            recipient: obligation.beneficiary,
            asset: obligation.asset,
            amount: obligation.totalAmount,
            category: obligation.category,
            mandateId: c.mandates.currentMandateId(c.companyId),
            mandateVersion: c.mandates.mandateOf(c.mandates.currentMandateId(c.companyId)).version,
            controlVersion: c.registry.controlVersion(c.companyId),
            nonce: nonce,
            deadline: block.timestamp + 1 days
        });

        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerKey, c.module.approvalDigest(approval));
        bytes memory sig = abi.encodePacked(r, s, v);

        vm.startBroadcast(c.agentKey);
        bytes32 digest = c.module.executePayment(approval, sig);
        vm.stopBroadcast();

        _logSettlement(c, "resumed", obligation.totalAmount, digest, expect);
    }

    function _tryObligation(Ctx memory c, uint256 obligationId)
        internal
        view
        returns (bool exists, ObligationManager.Obligation memory obligation)
    {
        try c.obligations.obligationOf(obligationId) returns (ObligationManager.Obligation memory o) {
            return (true, o);
        } catch {
            return (false, obligation);
        }
    }

    // ----------------------------------------------------------------- refusals

    function _emitRefusal(Ctx memory c, uint256 step) internal {
        bool afterRevoke = step == 2;
        uint256 amount = afterRevoke ? REVOKED_ATTEMPT : PER_TX_ATTEMPT;
        bytes32 requestId = keccak256(abi.encodePacked("demo-refusal-", step));
        uint256 nonce = 9100 + step;

        vm.startBroadcast(c.controllerKey);
        uint256 obligationId = c.obligations.propose(c.companyId, requestId, c.contractor, c.token, amount);
        c.obligations.approve(obligationId);
        vm.stopBroadcast();

        // Signed by the controller and originated by the controller, so nothing here fails on
        // authority: the refusal must come from the cap or the mandate, which is the point.
        PaymentApprovalLib.PaymentApproval memory approval = _approval(c, obligationId, requestId, amount, nonce);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(c.controllerKey, c.module.approvalDigest(approval));
        bytes memory sig = abi.encodePacked(r, s, v);

        bytes memory callData = abi.encodeCall(ExecutionModule.executePayment, (approval, sig));
        _writeRefusal(step, callData, approval, sig);

        console2.log("--- refusal calldata written ---");
        console2.log("step        ", step);
        console2.log("obligationId", obligationId);
        console2.log("amount      ", amount);
        console2.log("controlVersion", approval.controlVersion);
        console2.log("nonce       ", approval.nonce);
        console2.log("to          ", address(c.module));
        console2.log("from        ", c.agent);
        console2.log("data        ", vm.toString(callData));
    }

    function _recordDenial(Ctx memory c, uint256 step) internal {
        PaymentApprovalLib.PaymentApproval memory approval;
        bytes memory sig;
        (approval, sig) = _readRefusal(step);

        vm.startBroadcast(c.agentKey);
        bytes4 reason = c.module.recordDenial(approval, sig);
        vm.stopBroadcast();

        bytes32 digest = c.module.approvalDigest(approval);
        console2.log("--- denial recorded ---");
        console2.log("step    ", step);
        console2.log("reason  ", vm.toString(reason));
        console2.log("digest  ", vm.toString(digest));
        console2.log("decision", c.evidence.evidenceOf(digest).decision);
        console2.log("records ", c.evidence.recordCount());
    }

    function _revoke(Ctx memory c) internal {
        vm.startBroadcast(c.controllerKey);
        c.mandates.revoke(c.companyId);
        vm.stopBroadcast();

        console2.log("--- revoked ---");
        console2.log("halted        ", c.mandates.isHalted(c.companyId));
        console2.log("controlVersion", c.registry.controlVersion(c.companyId));
    }

    // ------------------------------------------------------------------ plumbing

    function _approval(Ctx memory c, uint256 obligationId, bytes32 requestId, uint256 amount, uint256 nonce)
        internal
        view
        returns (PaymentApprovalLib.PaymentApproval memory)
    {
        uint256 mandateId = c.mandates.currentMandateId(c.companyId);
        return PaymentApprovalLib.PaymentApproval({
            companyId: c.companyId,
            treasury: c.treasury,
            obligationId: obligationId,
            requestId: requestId,
            recipient: c.contractor,
            asset: c.token,
            amount: amount,
            category: bytes32(0),
            mandateId: mandateId,
            mandateVersion: c.mandates.mandateOf(mandateId).version,
            controlVersion: c.registry.controlVersion(c.companyId),
            nonce: nonce,
            deadline: block.timestamp + 1 days
        });
    }

    /// @dev Persist the approval, the signature and the calldata as three flat hex files. A single
    ///      JSON literal with thirteen interpolated fields blows solc 0.8.24's stack, and there is no
    ///      reader that wants JSON more than it wants `abi.encode`.
    function _writeRefusal(
        uint256 step,
        bytes memory callData,
        PaymentApprovalLib.PaymentApproval memory a,
        bytes memory sig
    ) internal {
        string memory prefix = string.concat("./out/refusal-", vm.toString(step));
        vm.writeFile(string.concat(prefix, ".approval"), vm.toString(abi.encode(a)));
        vm.writeFile(string.concat(prefix, ".signature"), vm.toString(sig));
        vm.writeFile(string.concat(prefix, ".calldata"), vm.toString(callData));
    }

    function _readRefusal(uint256 step)
        internal
        view
        returns (PaymentApprovalLib.PaymentApproval memory a, bytes memory sig)
    {
        string memory prefix = string.concat("./out/refusal-", vm.toString(step));
        a = abi.decode(vm.parseBytes(vm.readFile(string.concat(prefix, ".approval"))), (PaymentApprovalLib.PaymentApproval));
        sig = vm.parseBytes(vm.readFile(string.concat(prefix, ".signature")));
    }

    function _balance(Ctx memory c) internal view returns (uint256) {
        return IERC20(c.token).balanceOf(c.treasury);
    }

    function _load() internal view returns (Ctx memory c) {
        c.registry = CompanyRegistry(vm.envAddress("REGISTRY"));
        c.agents = AgentIdentity(vm.envAddress("AGENTS"));
        c.appointments = AppointmentRegistry(vm.envAddress("APPOINTMENTS"));
        c.mandates = MandateRegistry(vm.envAddress("MANDATES"));
        c.obligations = ObligationManager(vm.envAddress("OBLIGATIONS"));
        c.participants = ParticipantRegistry(vm.envAddress("PARTICIPANTS"));
        c.participation = ParticipationRegistry(vm.envAddress("PARTICIPATION"));
        c.evidence = EvidenceRegistry(vm.envAddress("EVIDENCE"));
        c.module = ExecutionModule(vm.envAddress("MODULE1"));
        c.treasury = vm.envAddress("TREASURY1");
        c.token = vm.envAddress("TOKEN");
        c.companyId = vm.envUint("COMPANY_ID");

        c.controllerKey = vm.envUint("CONTROLLER_PRIVATE_KEY");
        c.agentKey = vm.envUint("AGENT_PRIVATE_KEY");
        c.contractorKey = vm.envUint("CONTRACTOR_PRIVATE_KEY");
        c.agent = vm.addr(c.agentKey);
        c.contractor = vm.addr(c.contractorKey);

        require(c.registry.controllerOf(c.companyId) == vm.addr(c.controllerKey), "controller key mismatch");
        // The appointment only exists after STEP=setup, so it is checked on every later step.
        if (!_eq(vm.envOr("STEP", string("setup")), "setup")) {
            require(c.appointments.agentOfKey(c.companyId, c.agent) != 0, "execution key not appointed");
        }
    }

    function _eq(string memory a, string memory b) internal pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }
}
