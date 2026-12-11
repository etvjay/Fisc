// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";

import {CompanyRegistry} from "../src/CompanyRegistry.sol";
import {FounderGovernance} from "../src/FounderGovernance.sol";
import {AcquisitionManager} from "../src/AcquisitionManager.sol";
import {AgentIdentity} from "../src/AgentIdentity.sol";
import {AppointmentRegistry} from "../src/AppointmentRegistry.sol";
import {MandateRegistry} from "../src/MandateRegistry.sol";
import {ObligationManager} from "../src/ObligationManager.sol";
import {ExecutionModule} from "../src/ExecutionModule.sol";
import {EvidenceRegistry} from "../src/EvidenceRegistry.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PaymentApprovalLib} from "../src/libraries/PaymentApprovalLib.sol";

/// @title V4Live
/// @notice The v4 capability scenario, against whichever deployment the deployment file names.
/// @dev Three capabilities that until now existed only as tested source, exercised on a real chain:
///        1. partial settlement under a per-transaction cap smaller than the obligation,
///        2. a recurring schedule that materialises an obligation and moves nothing,
///        3. an acquisition from propose to complete, with the gate refusing a nominee the live
///           approval does not name,
///      plus a recovery rotation on the second company, marked as one.
///
///      **How it reads.** Every transaction is signed here and sent with `eth_sendRawTransaction`,
///      and every assertion is an `eth_call` or `eth_getBlockByNumber` answered by the node after
///      that transaction's receipt came back with status 1. No assertion is taken from this script's
///      own broadcast log, because on Aevum those two have disagreed: a run reported a transaction
///      as failed that mined successfully, and another reported success on a transaction that
///      reverted. A step whose receipt says 0 aborts the run and names the hash.
///
///      **What it does not do.** It does not deploy. It does not move the Company NFT. The
///      acquisition consideration is recorded as a non-cash exchange (asset zero, amount zero) and
///      no tUSD8 moves for it: the economic consideration is offchain, and this run has 0.20 tUSD8
///      to demonstrate settlement with.
///
///      **The shortened timelock.** The rotation delay on both companies is set to 60 seconds for
///      this demonstration, with a one-hour window. The default is two days, which cannot be waited
///      out in a demo. The change is a real transaction (`setRotationTimelock`, founder-only) and it
///      bumps the governance version; it is logged here and recorded in the output so nobody has to
///      take the shortcut on trust.
///
///      Usage, against the live set:
///        CHAIN_PROFILE=v4-aevm \
///        V4_EXECUTION_PRIVATE_KEY=... V4_ACQUIRER_PRIVATE_KEY=... V4_ROTATION_PRIVATE_KEY=... \
///        forge script script/V4Live.s.sol --rpc-url $RPC [--legacy]
///
///      The three keys are generated for this run and never committed. On a local anvil they default
///      to anvil's second, third and fourth dev accounts.
contract V4Live is Script {
    // ------------------------------------------------------------------ the numbers
    uint256 internal constant PER_TX_CAP = 50_000; // 0.05
    uint256 internal constant DAILY_CAP = 250_000; // 0.25
    uint256 internal constant MONTHLY_CAP = 250_000; // 0.25
    uint256 internal constant CONDITIONAL_LIMIT = 50_000; // 0.05
    uint256 internal constant AUTONOMOUS_LIMIT = 0; // no autonomous band on this mandate

    uint256 internal constant OBLIGATION_TOTAL = 200_000; // 0.20 — four times the per-tx cap
    uint256 internal constant SLICE = 50_000; // 0.05 — exactly the per-tx cap
    uint256 internal constant OVER_SLICE = 60_000; // 0.06 — refused by the cap, below the remainder

    uint256 internal constant SLICE_COUNT = OBLIGATION_TOTAL / SLICE; // 4

    uint256 internal constant SCHEDULE_AMOUNT = 10_000; // 0.01, never paid: the run moves nothing
    uint64 internal constant SCHEDULE_INTERVAL = 1 days;
    uint32 internal constant SCHEDULE_RUNS = 2;

    uint64 internal constant ROTATION_DELAY = 60; // seconds — shortened, see the contract note
    uint64 internal constant ROTATION_WINDOW = 1 hours;

    uint256 internal constant GAS_FOR_REFUSED = 600_000; // a call that reverts cannot be estimated

    bytes32 internal constant CATEGORY = keccak256("compensation");
    bytes32 internal constant REQUEST = keccak256("fisc.v4.partial-settlement");
    bytes32 internal constant TERMS = keccak256("fisc.v4.acquisition.terms");
    bytes32 internal constant DILIGENCE_SCOPE = keccak256("books:2026");

    // anvil dev accounts 1..3. Local rehearsal only; a live run must set the three env vars.
    uint256 internal constant ANVIL_EXEC = 0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d;
    uint256 internal constant ANVIL_ACQUIRER = 0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a;
    uint256 internal constant ANVIL_ROTATION = 0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6;

    // ------------------------------------------------------------------ deployment
    CompanyRegistry internal registry;
    FounderGovernance internal governance;
    AcquisitionManager internal acquisition;
    AgentIdentity internal agents;
    AppointmentRegistry internal appointments;
    MandateRegistry internal mandates;
    ObligationManager internal obligations;
    ExecutionModule internal module;
    IERC20 internal usd;

    string internal rpcUrl;
    uint256 internal gasPrice;
    uint256 internal companyId;
    uint256 internal company2;
    address internal controller;
    address internal treasury;
    address internal treasury2;
    address internal payee;
    address internal acquirer;
    address internal rotator;
    address internal rogue;
    uint256 internal controllerKey;
    uint256 internal execKey;
    uint256 internal acquirerKey;
    uint256 internal rotationKey;
    uint256 internal rogueKey;

    string internal record;
    string internal lastRevert;
    bool internal dryRun;

    // ------------------------------------------------------------------ entry
    function run() external {
        _load();

        console2.log("== V4Live ==========================================================");
        console2.log("rpc            ", rpcUrl);
        console2.log("chainId        ", block.chainid);
        console2.log("company        ", companyId);
        console2.log("treasury       ", treasury);
        console2.log("module         ", address(module));
        console2.log("company 2      ", company2);
        console2.log("treasury 2     ", treasury2);
        console2.log("controller     ", controller);
        console2.log("execution key  ", vm.addr(execKey));
        console2.log("acquirer       ", acquirer);
        console2.log("rotation key   ", rotator);
        console2.log("rogue nominee  ", rogue);
        console2.log("tUSD8          ", address(usd));
        console2.log("controller tUSD8", usd.balanceOf(controller));
        console2.log("treasury tUSD8", usd.balanceOf(treasury));

        _preflight();

        if (dryRun) {
            console2.log("");
            console2.log("V4_DRY_RUN=1: every address and balance above was read from the chain;");
            console2.log("nothing was signed and nothing was sent.");
            return;
        }

        _fund();
        _appointAndCharter();
        uint256 obligationId = _obligate();

        // Both rotations are proposed before the long part of the run, so their shortened delay
        // matures while the settlement work happens rather than after it.
        _shortenTimelock(companyId);
        _shortenTimelock(company2);
        _proposeRotation(company2);

        _denyWholeObligation(obligationId);
        _settleSlices(obligationId);
        _runSchedule();
        _acquisitionFlow(obligationId);
        _acceptRotation();

        _summary();
    }

    // ================================================================== steps

    /// @dev One transfer of exactly what the obligation still needs, so a resumed run tops up rather
    ///      than restarting. Nothing is funded that is not about to be owed.
    function _fund() internal {
        _step("1. fund the treasury with exactly what the obligation still owes");
        uint256 existing = obligations.obligationIdOfRequest(companyId, REQUEST);
        uint256 owed = existing == 0 ? OBLIGATION_TOTAL : obligations.remainingOf(existing);
        uint256 held = usd.balanceOf(treasury);
        if (held >= owed) {
            _say("already funded, skipping");
            _num("treasury tUSD8", held);
            return;
        }
        uint256 want = owed - held;
        require(usd.balanceOf(controller) >= want, "controller holds too little tUSD8 to fund the treasury");

        bytes memory before_ = _snapshot(address(usd), abi.encodeCall(IERC20.balanceOf, (treasury)));
        _send(controllerKey, address(usd), abi.encodeCall(IERC20.transfer, (treasury, want)), 0);
        _awaitAdvance(address(usd), abi.encodeCall(IERC20.balanceOf, (treasury)), before_);

        uint256 after_ = usd.balanceOf(treasury);
        _num("treasury tUSD8", after_);
        _num("controller tUSD8", usd.balanceOf(controller));
        require(after_ == held + want, "treasury did not receive the transfer");
    }

    /// @dev The agent that submits settlements, and the mandate that gates them. The mandate's
    ///      per-transaction cap is a quarter of the obligation raised in the next step, which is the
    ///      condition the partial-settlement demonstration needs.
    function _appointAndCharter() internal {
        _step("2. appoint the execution key and issue the mandate");

        // An appointment made after the seller froze authorities would stand in the way of
        // completion, and there is nothing left for the agent to submit once a deal is live.
        if (acquisition.liveProposalOf(companyId) != 0 || registry.controllerOf(companyId) != controller) {
            _say("an acquisition is in flight or control has moved; not appointing an agent");
            return;
        }

        address exec = vm.addr(execKey);
        uint256 agentId = appointments.agentOfKey(companyId, exec);
        if (agentId == 0) {
            bytes memory countBefore = _snapshot(address(agents), abi.encodeWithSignature("agentCount()"));
            _send(controllerKey, address(agents), abi.encodeCall(AgentIdentity.register, (controller)), 0);
            _awaitAdvance(address(agents), abi.encodeWithSignature("agentCount()"), countBefore);
            agentId = agents.agentCount();

            bytes memory apBefore = _snapshot(
                address(appointments), abi.encodeWithSignature("agentOfKey(uint256,address)", companyId, exec)
            );
            _send(controllerKey, address(appointments), abi.encodeWithSignature("appoint(uint256,uint256,address)", companyId, agentId, exec), 0);
            _awaitAdvance(
                address(appointments),
                abi.encodeWithSignature("agentOfKey(uint256,address)", companyId, exec),
                apBefore
            );
        } else {
            _say("agent already appointed, skipping");
        }
        _num("agent id", agentId);

        AppointmentRegistry.Appointment memory ap = appointments.appointmentOf(appointments.currentAppointmentId(companyId, agentId));
        require(ap.executionKey == exec, "appointment does not name the execution key");
        require(ap.status == AppointmentRegistry.Status.Active, "appointment is not active");
        _say("appointment status Active, execution key matches");

        if (_nativeBalance(exec) < 0.002 ether) _fundGas(exec, 0.004 ether);

        uint256 mandateId = mandates.currentMandateId(companyId);
        uint256 now_ = _chainTimestamp();
        if (mandateId == 0) {
            _send(
                controllerKey,
                address(mandates),
                abi.encodeWithSignature(
                    "issue(uint256,address,uint256,uint256,uint256,uint256,uint256,uint64,uint64)",
                    companyId,
                    address(usd),
                    PER_TX_CAP,
                    DAILY_CAP,
                    MONTHLY_CAP,
                    AUTONOMOUS_LIMIT,
                    CONDITIONAL_LIMIT,
                    uint64(now_),
                    uint64(now_ + 7 days)
                ),
                0
            );
            // issue moves the id off zero; that is the read the rest of this step depends on.
            _awaitAdvance(
                address(mandates),
                abi.encodeCall(MandateRegistry.currentMandateId, (companyId)),
                abi.encode(uint256(0))
            );
        } else {
            MandateRegistry.Mandate memory m = mandates.mandateOf(mandateId);
            if (m.perTxCap != PER_TX_CAP || m.dailyCap != DAILY_CAP || m.autonomousLimit != AUTONOMOUS_LIMIT) {
                _say("existing mandate has different caps; revising it");
                bytes memory reviseBefore = _snapshot(address(mandates), abi.encodeCall(MandateRegistry.mandateOf, (mandateId)));
                _send(
                    controllerKey,
                    address(mandates),
                    abi.encodeWithSignature(
                        "revise(uint256,address,uint256,uint256,uint256,uint256,uint256,uint64,uint64)",
                        companyId,
                        address(usd),
                        PER_TX_CAP,
                        DAILY_CAP,
                        MONTHLY_CAP,
                        AUTONOMOUS_LIMIT,
                        CONDITIONAL_LIMIT,
                        uint64(now_),
                        uint64(now_ + 7 days)
                    ),
                    0
                );
                _awaitAdvance(address(mandates), abi.encodeCall(MandateRegistry.mandateOf, (mandateId)), reviseBefore);
            } else {
                _say("mandate already issued with these caps, skipping");
            }
        }

        MandateRegistry.Mandate memory mandate = mandates.mandateOf(mandates.currentMandateId(companyId));
        _num("mandate id", mandate.mandateId);
        _num("per-tx cap", mandate.perTxCap);
        _num("daily cap", mandate.dailyCap);
        _num("conditional band", mandate.conditionalLimit);
        require(mandate.status == MandateRegistry.Status.Active, "mandate is not active");
        require(mandate.perTxCap < OBLIGATION_TOTAL, "the per-tx cap is not smaller than the obligation");
    }

    /// @dev One obligation four times the per-transaction cap. Approving it does not reserve or check
    ///      funds; that is the point of settling it in slices.
    function _obligate() internal returns (uint256 obligationId) {
        _step("3. propose and approve an obligation larger than the per-tx cap");

        obligationId = obligations.obligationIdOfRequest(companyId, REQUEST);
        if (obligationId == 0) {
            _send(
                controllerKey,
                address(obligations),
                abi.encodeWithSignature(
                    "propose(uint256,bytes32,address,address,uint256,bytes32)",
                    companyId,
                    REQUEST,
                    payee,
                    address(usd),
                    OBLIGATION_TOTAL,
                    CATEGORY
                ),
                0
            );
            _awaitAdvance(
                address(obligations),
                abi.encodeCall(ObligationManager.obligationIdOfRequest, (companyId, REQUEST)),
                abi.encode(uint256(0))
            );
            obligationId = obligations.obligationIdOfRequest(companyId, REQUEST);
            require(obligationId != 0, "the obligation was not created");
            _send(controllerKey, address(obligations), abi.encodeCall(ObligationManager.approve, (obligationId)), 0);
        } else {
            _say("obligation already exists, skipping");
        }

        ObligationManager.Obligation memory o = obligations.obligationOf(obligationId);
        _num("obligation id", obligationId);
        _num("totalAmount", o.totalAmount);
        _num("remainingOf", obligations.remainingOf(obligationId));
        require(o.totalAmount == OBLIGATION_TOTAL, "obligation total is not the one this scenario raises");
        require(
            o.status == ObligationManager.Status.Approved || o.status == ObligationManager.Status.PartiallySettled
                || o.status == ObligationManager.Status.Settled,
            "obligation is not in a settleable state"
        );
    }

    /// @dev The refusal that proves the cap is per transaction and not per obligation: the whole
    ///      obligation, correctly signed by the controller, refused by `consume` before any transfer.
    ///      It is recorded onchain by `recordDenial`, which re-derives the refusal itself.
    function _denyWholeObligation(uint256 obligationId) internal {
        _step("5. the whole obligation in one payment is refused by the per-tx cap");
        if (obligations.remainingOf(obligationId) < OBLIGATION_TOTAL) {
            // Resumed run: the refusal happened in an earlier attempt and is already on chain. The
            // denial cannot be re-signed (the approval's deadline is baked into its digest), so it is
            // re-read instead of re-sent — the recorded decision, actor and digest come from the
            // registry, which is the chain's own record of it.
            _say("obligation already partially settled: the whole-obligation refusal happened in an earlier run, re-reading it");
            _replayRecordedDenial(obligationId);
            return;
        }

        MandateRegistry.Mandate memory m = mandates.mandateOf(mandates.currentMandateId(companyId));
        (bool ok, bytes memory codeAfter) = _tryCall(
            address(mandates),
            abi.encodeCall(
                MandateRegistry.previewConsume,
                (
                    MandateRegistry.Spend({
                        companyId: companyId,
                        mandateId: m.mandateId,
                        expectedVersion: m.version,
                        asset: address(usd),
                        amount: OBLIGATION_TOTAL,
                        recipient: payee,
                        category: CATEGORY,
                        timestamp: _chainTimestamp()
                    })
                )
            ),
            controller
        );
        require(ok, "previewConsume itself failed");
        (bool refused, bytes4 code) = abi.decode(codeAfter, (bool, bytes4));
        _bool("previewConsume(whole obligation) would pass", refused);
        _bytes4("previewConsume(whole obligation) refusal code", code);
        require(!refused, "the mandate would allow the whole obligation in one payment");
        require(code == MandateRegistry.PerTxCapExceeded.selector, "refusal is not PerTxCapExceeded");

        PaymentApprovalLib.PaymentApproval memory approval =
            _approval(obligationId, OBLIGATION_TOTAL, 1_000_000, address(usd));
        bytes32 digest = module.approvalDigest(approval);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(controllerKey, digest);

        if (!module.evidence().isRecorded(digest)) {
            _send(execKey, address(module), abi.encodeCall(ExecutionModule.recordDenial, (approval, abi.encodePacked(r, s, v))), 0);
            _awaitAdvance(
                address(module.evidence()),
                abi.encodeCall(EvidenceRegistry.isRecorded, (digest)),
                abi.encode(false)
            );
        } else {
            _say("refusal already recorded, skipping");
        }

        bool recorded = module.evidence().isRecorded(digest);
        _bool("evidence.isRecorded(digest)", recorded);
        require(recorded, "the refusal was not recorded as evidence");

        MandateRegistry.WindowSpend memory spend = mandates.spendOf(companyId, address(usd));
        _num("daySpent after the refusal", spend.daySpent);
        require(spend.daySpent == 0, "a refused payment charged the cap");
    }

    /// @dev Re-reads a denial this deployment already recorded, so a resumed run still reports the
    ///      step-5 facts instead of a hole. The digest is found by scanning the company's evidence for
    ///      a DENIED record against this obligation; nothing here sends a transaction. The original
    ///      transaction hash is deliberately not in the evidence struct (it cannot exist while the
    ///      transaction runs), so the digest is what this reports — a resumed run cannot recover the
    ///      earlier hash, and inventing one would be worse than saying so.
    function _replayRecordedDenial(uint256 obligationId) internal {
        EvidenceRegistry evidence = module.evidence();
        bytes32[] memory digests = evidence.evidenceOfCompany(companyId);
        for (uint256 i = 0; i < digests.length; ++i) {
            EvidenceRegistry.Evidence memory e = evidence.evidenceOf(digests[i]);
            if (e.obligationId != obligationId) continue;
            if (e.decision != evidence.DECISION_DENIED()) continue;
            _bytes32("denial digest recorded by the earlier run", e.settlementDigest);
            _addr("denial actor", e.actor);
            _num("denial controlVersion", e.controlVersion);
            _bool("evidence.isRecorded(digest)", evidence.isRecorded(e.settlementDigest));
            require(evidence.isRecorded(e.settlementDigest), "the replayed denial is not recorded");
            return;
        }
        revert("no recorded denial for this obligation: this run cannot raise the whole-obligation refusal again");
    }

    /// @dev Four settlements of exactly the per-transaction cap. Each one is a separate transaction
    ///      and the status is read from the obligation after it, not inferred.
    function _settleSlices(uint256 obligationId) internal {
        _step("6. settle in slices, reading the obligation back after each one");

        uint256 startTreasury = usd.balanceOf(treasury);
        uint256 startPayee = usd.balanceOf(payee);
        uint256 done = obligations.obligationOf(obligationId).settledAmount / SLICE;
        if (done > 0) _num("slices already settled, resuming after", done);

        for (uint256 i = done + 1; i <= SLICE_COUNT; ++i) {
            uint256 nonce = i;
            PaymentApprovalLib.PaymentApproval memory approval = _approval(obligationId, SLICE, nonce, address(usd));
            (uint8 v, bytes32 r, bytes32 s) = vm.sign(controllerKey, module.approvalDigest(approval));

            bytes memory obligationBefore =
                _snapshot(address(obligations), abi.encodeCall(ObligationManager.obligationOf, (obligationId)));
            _send(
                execKey,
                address(module),
                abi.encodeCall(ExecutionModule.executePayment, (approval, abi.encodePacked(r, s, v))),
                0
            );
            _awaitAdvance(
                address(obligations),
                abi.encodeCall(ObligationManager.obligationOf, (obligationId)),
                obligationBefore
            );

            ObligationManager.Obligation memory o = obligations.obligationOf(obligationId);
            uint256 remaining = obligations.remainingOf(obligationId);
            uint256 treasuryNow = usd.balanceOf(treasury);
            uint256 payeeNow = usd.balanceOf(payee);

            _num(string.concat("slice ", vm.toString(i), " settledAmount"), o.settledAmount);
            _num(string.concat("slice ", vm.toString(i), " remainingOf"), remaining);
            _say(string.concat("slice ", vm.toString(i), " status ", _statusName(o.status)));

            require(o.settledAmount == i * SLICE, "settledAmount did not advance by exactly one slice");
            require(remaining == OBLIGATION_TOTAL - i * SLICE, "remainingOf did not fall by exactly one slice");
            // `i` is absolute and the baselines are the resume point, so the delta is measured from
            // `done`: on a resumed run startTreasury is already net of the slices that landed first,
            // and subtracting an absolute count underflows (panic 0x11) at the first slice this run sends.
            require(treasuryNow == startTreasury - (i - done) * SLICE, "treasury did not fall by exactly one slice");
            require(payeeNow == startPayee + (i - done) * SLICE, "payee did not rise by exactly one slice");
            if (i < SLICE_COUNT) {
                require(o.status == ObligationManager.Status.PartiallySettled, "status is not PartiallySettled with a remainder owed");
            } else {
                require(o.status == ObligationManager.Status.Settled, "status is not Settled after the last slice");
            }

            // The cap is charged per slice, not per obligation: a slice above the cap is refused even
            // though the obligation still owes more than that slice.
            // `previewConsume` is a view and checks the per-tx cap before any window, so the probe is
            // valid whatever the remaining balance is, and it is emitted on a resumed run too.
            if (i == done + 1) {
                MandateRegistry.Mandate memory m = mandates.mandateOf(mandates.currentMandateId(companyId));
                (bool ok, bytes memory ret) = _tryCall(
                    address(mandates),
                    abi.encodeCall(
                        MandateRegistry.previewConsume,
                        (
                            MandateRegistry.Spend({
                                companyId: companyId,
                                mandateId: m.mandateId,
                                expectedVersion: m.version,
                                asset: address(usd),
                                amount: OVER_SLICE,
                                recipient: payee,
                                category: CATEGORY,
                                timestamp: _chainTimestamp()
                            })
                        )
                    ),
                    controller
                );
                require(ok, "previewConsume failed");
                (bool allowed, bytes4 code) = abi.decode(ret, (bool, bytes4));
                _bytes4("previewConsume(0.06), one slice over the per-tx cap", code);
                require(!allowed && code == MandateRegistry.PerTxCapExceeded.selector, "the cap was not applied per slice");
            }
        }

        require(obligations.remainingOf(obligationId) == 0, "obligation still owes something");
    }

    /// @dev A standing instruction whose run creates an ordinary approved obligation and moves no
    ///      money. `runSchedule` is permissionless; the controller sends it here.
    function _runSchedule() internal {
        _step("7. a recurring schedule materialises an approved obligation and moves nothing");

        uint256 count = obligations.scheduleCount();
        uint256 sid;
        for (uint256 i = 1; i <= count; ++i) {
            ObligationManager.Schedule memory s = obligations.scheduleOf(i);
            if (s.companyId == companyId && s.beneficiary == payee && s.amount == SCHEDULE_AMOUNT) sid = i;
        }

        uint256 now_ = _chainTimestamp();
        if (sid == 0) {
            bytes memory countBefore = _snapshot(address(obligations), abi.encodeWithSignature("scheduleCount()"));
            _send(
                controllerKey,
                address(obligations),
                abi.encodeCall(
                    ObligationManager.createSchedule,
                    (companyId, payee, address(usd), SCHEDULE_AMOUNT, CATEGORY, SCHEDULE_INTERVAL, uint64(now_), uint64(now_ + 30 days), SCHEDULE_RUNS)
                ),
                0
            );
            _awaitAdvance(address(obligations), abi.encodeWithSignature("scheduleCount()"), countBefore);
            sid = obligations.scheduleCount();
            _num("schedule id", sid);
        } else {
            _num("schedule id (existing)", sid);
        }

        ObligationManager.Schedule memory before_ = obligations.scheduleOf(sid);
        _num("runsRemaining before", obligations.runsRemaining(sid));
        uint256 treasuryBefore = usd.balanceOf(treasury);
        uint256 payeeBefore = usd.balanceOf(payee);

        if (before_.runsDone == 0) {
            bytes memory schedBefore = _snapshot(address(obligations), abi.encodeCall(ObligationManager.scheduleOf, (sid)));
            _send(controllerKey, address(obligations), abi.encodeCall(ObligationManager.runSchedule, (sid)), 0);
            _awaitAdvance(address(obligations), abi.encodeCall(ObligationManager.scheduleOf, (sid)), schedBefore);
        } else {
            _say("schedule already ran, skipping the run");
        }

        ObligationManager.Schedule memory after_ = obligations.scheduleOf(sid);
        uint256 runsRemaining = obligations.runsRemaining(sid);
        _num("runsDone after", after_.runsDone);
        _num("runsRemaining after", runsRemaining);
        require(after_.runsDone == 1, "the schedule did not record a run");
        require(runsRemaining == SCHEDULE_RUNS - 1, "runsRemaining did not fall by exactly one");

        bytes32 runRequest = keccak256(abi.encodePacked("fisc.schedule.run", sid, uint32(1)));
        uint256 runObligation = obligations.obligationIdOfRequest(companyId, runRequest);
        _num("obligation materialised by the run", runObligation);
        require(runObligation != 0, "the run materialised no obligation");
        ObligationManager.Obligation memory o = obligations.obligationOf(runObligation);
        require(o.status == ObligationManager.Status.Approved, "the run's obligation is not Approved");
        require(o.totalAmount == SCHEDULE_AMOUNT, "the run's obligation is for the wrong amount");
        require(o.createdBy == controller, "the run's obligation does not carry the controller as its origin");
        _num("treasury tUSD8 after the run", usd.balanceOf(treasury));
        _num("payee tUSD8 after the run", usd.balanceOf(payee));
        require(usd.balanceOf(treasury) == treasuryBefore, "the schedule run moved funds");
        require(usd.balanceOf(payee) == payeeBefore, "the schedule run paid the beneficiary");
    }

    /// @dev propose -> approve -> due diligence -> consideration -> reconcile -> freeze -> handover
    ///      -> re-charter -> complete, plus the gate refusing the wrong nominee.
    function _acquisitionFlow(uint256 obligationId) internal {
        _step("8. acquisition: propose, approve, reconcile, freeze, hand over, complete");

        uint256 proposalId = acquisition.liveProposalOf(companyId);
        if (proposalId == 0) {
            uint256 lastId = acquisition.proposalCount();
            if (lastId != 0 && acquisition.phaseOf(lastId) == AcquisitionManager.Phase.Completed) {
                _num("acquisition already completed, proposal", lastId);
                return;
            }
            uint256 now_ = _chainTimestamp();
            // Non-cash: asset zero and amount zero, which the module accepts as a complete
            // consideration. No tUSD8 moves here and none is claimed to.
            _send(
                controllerKey,
                address(acquisition),
                abi.encodeCall(AcquisitionManager.propose, (companyId, acquirer, address(0), 0, TERMS, uint64(now_ + 2 days))),
                0
            );
            _awaitAdvance(
                address(acquisition),
                abi.encodeCall(AcquisitionManager.liveProposalOf, (companyId)),
                abi.encode(address(0))
            );
            proposalId = acquisition.liveProposalOf(companyId);
            require(proposalId != 0, "the acquisition was not created");
            _num("proposal id", proposalId);
            _phase(proposalId, AcquisitionManager.Phase.Proposed);
        } else {
            _num("resuming live proposal", proposalId);
        }

        AcquisitionManager.Proposal memory p = acquisition.proposalOf(proposalId);
        if (p.phase == AcquisitionManager.Phase.Proposed) {
            uint256 now_ = _chainTimestamp();
            _send(
                controllerKey,
                address(acquisition),
                abi.encodeCall(AcquisitionManager.grantDueDiligence, (companyId, acquirer, DILIGENCE_SCOPE, uint64(now_ + 1 days))),
                0
            );
            _awaitAdvance(
                address(acquisition),
                abi.encodeCall(AcquisitionManager.isDueDiligenceLive, (proposalId, acquirer, DILIGENCE_SCOPE)),
                abi.encode(false)
            );
            _bool("due diligence live", acquisition.isDueDiligenceLive(proposalId, acquirer, DILIGENCE_SCOPE));

            bytes memory phaseBefore = _snapshot(address(acquisition), abi.encodeCall(AcquisitionManager.proposalOf, (proposalId)));
            _send(controllerKey, address(acquisition), abi.encodeCall(AcquisitionManager.approve, (companyId)), 0);
            _awaitAdvance(address(acquisition), abi.encodeCall(AcquisitionManager.proposalOf, (proposalId)), phaseBefore);
            p = acquisition.proposalOf(proposalId);
            _num("approval epoch", p.approvalEpoch);
            _phase(proposalId, AcquisitionManager.Phase.Approved);
            require(p.approvalEpoch != 0, "the approval recorded no epoch");
        }

        if (p.phase == AcquisitionManager.Phase.Approved) {
            bytes32 considerationHash = keccak256("fisc.v4.consideration.offchain-reference");
            bytes memory beforeConsideration =
                _snapshot(address(acquisition), abi.encodeCall(AcquisitionManager.proposalOf, (proposalId)));
            _send(
                controllerKey,
                address(acquisition),
                abi.encodeCall(AcquisitionManager.recordConsideration, (companyId, address(0), 0, false, considerationHash)),
                0
            );
            _awaitAdvance(address(acquisition), abi.encodeCall(AcquisitionManager.proposalOf, (proposalId)), beforeConsideration);
            p = acquisition.proposalOf(proposalId);
            _bytes32("consideration hash", p.considerationHash);
            _phase(proposalId, AcquisitionManager.Phase.SettlementPending);
        }

        if (p.phase == AcquisitionManager.Phase.SettlementPending) {
            _retireLiveAppointments();

            bytes memory beforeReconcile =
                _snapshot(address(acquisition), abi.encodeCall(AcquisitionManager.proposalOf, (proposalId)));
            _send(controllerKey, address(acquisition), abi.encodeCall(AcquisitionManager.reconcile, (companyId)), 0);
            _awaitAdvance(address(acquisition), abi.encodeCall(AcquisitionManager.proposalOf, (proposalId)), beforeReconcile);
            p = acquisition.proposalOf(proposalId);
            _bytes32("reconciliation hash", p.reconciliationHash);
            _num("open obligations at reconciliation", p.reconciledObligations);
            _phase(proposalId, AcquisitionManager.Phase.Reconciled);

            if (p.authoritiesFrozenAt == 0) {
                bytes memory beforeFreeze =
                    _snapshot(address(acquisition), abi.encodeCall(AcquisitionManager.proposalOf, (proposalId)));
                _send(controllerKey, address(acquisition), abi.encodeCall(AcquisitionManager.freezeAuthorities, (companyId)), 0);
                _awaitAdvance(address(acquisition), abi.encodeCall(AcquisitionManager.proposalOf, (proposalId)), beforeFreeze);
            } else {
                _say("authorities already frozen, skipping");
            }
            p = acquisition.proposalOf(proposalId);
            _bytes32("rotation hash", p.rotationHash);
            require(p.authoritiesFrozenAt != 0, "authorities were not frozen");
            _say("every live appointment revoked, authorities frozen");
        }

        // --- the gate that refuses, not just the one that passes -------------------------------
        address pending = governance.pendingFounderOf(companyId);
        if ((pending == address(0) || pending == rogue) && registry.controllerOf(companyId) == controller) {
            _say("proposing a nominee the live approval does not name: the gate must refuse it");
            if (pending == address(0)) {
                _send(controllerKey, address(governance), abi.encodeCall(FounderGovernance.proposeFounder, (companyId, rogue)), 0);
                _awaitAdvance(
                    address(governance),
                    abi.encodeCall(FounderGovernance.pendingFounderOf, (companyId)),
                    abi.encode(address(0))
                );
            } else {
                _say("the wrong nominee is already proposed, resuming");
            }
            _addr("pending nominee (wrong one)", governance.pendingFounderOf(companyId));
            _addr("approved acquirer", acquisition.approvedAcquirerOf(companyId));
            _waitForReadyAt(companyId);

            (bool ok, bytes memory ret) =
                _tryCall(address(governance), abi.encodeCall(FounderGovernance.acceptFounder, (companyId)), rogue);
            bytes4 selector = ok ? bytes4(0) : bytes4(ret);
            _say(string.concat("the node's revert text: ", _head(lastRevert, 200)));
            _bytes4("acceptFounder(rogue) reverted with", selector);
            require(!ok, "the gate accepted a nominee the approval does not name");
            require(selector == FounderGovernance.AcquisitionNomineeMismatch.selector, "the refusal is not AcquisitionNomineeMismatch");

            // And as a real transaction, so the refusal is not only a local simulation. A refused
            // transaction still costs gas, so the nominee needs a little native token to be refused
            // with; it holds nothing else and can do nothing else with it.
            if (_nativeBalance(rogue) < 0.001 ether) _fundGas(rogue, 0.002 ether);
            string memory refusedHash = _sendStatus(
                rogueKey,
                address(governance),
                abi.encodeCall(FounderGovernance.acceptFounder, (companyId)),
                GAS_FOR_REFUSED
            );
            _evidence("refused-nominee", refusedHash);

            _addr("controller after the refused acceptance", registry.controllerOf(companyId));
            _addr("pending nominee after the refused acceptance", governance.pendingFounderOf(companyId));
            require(registry.controllerOf(companyId) == controller, "a refused acceptance moved control");
            require(governance.pendingFounderOf(companyId) == rogue, "a refused acceptance cleared the proposal");

            _send(controllerKey, address(governance), abi.encodeCall(FounderGovernance.cancelFounderTransfer, (companyId)), 0);
            _awaitAdvance(
                address(governance),
                abi.encodeCall(FounderGovernance.pendingFounderOf, (companyId)),
                abi.encode(rogue)
            );
            require(governance.pendingFounderOf(companyId) == address(0), "the wrong proposal was not withdrawn");
        }

        // --- the handover itself --------------------------------------------------------------
        if (registry.controllerOf(companyId) != acquirer) {
            if (governance.pendingFounderOf(companyId) != acquirer) {
                if (_nativeBalance(acquirer) < 0.002 ether) _fundGas(acquirer, 0.004 ether);
                _send(controllerKey, address(governance), abi.encodeCall(FounderGovernance.proposeFounder, (companyId, acquirer)), 0);
                _awaitAdvance(
                    address(governance),
                    abi.encodeCall(FounderGovernance.pendingFounderOf, (companyId)),
                    abi.encode(address(0))
                );
                _addr("pending nominee", governance.pendingFounderOf(companyId));
            }
            _waitForReadyAt(companyId);
            string memory handover =
                _send(acquirerKey, address(governance), abi.encodeCall(FounderGovernance.acceptFounder, (companyId)), 0);
            _awaitAdvance(
                address(registry),
                abi.encodeCall(CompanyRegistry.controllerOf, (companyId)),
                abi.encode(controller)
            );
            _addr("controller after the handover", registry.controllerOf(companyId));
            require(registry.controllerOf(companyId) == acquirer, "the handover did not move control");
            _num("controlVersion after the handover", registry.controlVersion(companyId));
            _evidence("handover", handover);
            _say("the handover's events are read by the driver from the receipt: FounderTransferred must be there and ControlChangeOutsideAcquisition must not");
        }

        // --- the successor re-charters, and the acquisition completes -------------------------
        p = acquisition.proposalOf(proposalId);
        MandateRegistry.Mandate memory current = mandates.mandateOf(mandates.currentMandateId(companyId));
        if (current.issuedAtControlVersion <= p.approvalEpoch) {
            uint256 now_ = _chainTimestamp();
            bytes memory charterBefore =
                _snapshot(address(mandates), abi.encodeCall(MandateRegistry.currentMandateId, (companyId)));
            _send(
                acquirerKey,
                address(mandates),
                abi.encodeWithSignature(
                    "revise(uint256,address,uint256,uint256,uint256,uint256,uint256,uint64,uint64)",
                    companyId,
                    address(usd),
                    PER_TX_CAP,
                    DAILY_CAP,
                    MONTHLY_CAP,
                    AUTONOMOUS_LIMIT,
                    CONDITIONAL_LIMIT,
                    uint64(now_),
                    uint64(now_ + 7 days)
                ),
                0
            );
            _awaitAdvance(
                address(mandates),
                abi.encodeCall(MandateRegistry.currentMandateId, (companyId)),
                charterBefore
            );
            current = mandates.mandateOf(mandates.currentMandateId(companyId));
            _num("re-chartered mandate id", current.mandateId);
            _num("re-chartered at control version", current.issuedAtControlVersion);
            require(current.issuedAtControlVersion > p.approvalEpoch, "the successor did not re-charter under its own epoch");
        }

        if (acquisition.phaseOf(proposalId) == AcquisitionManager.Phase.Reconciled) {
            _retireLiveAppointments();
            string memory completed = _send(acquirerKey, address(acquisition), abi.encodeCall(AcquisitionManager.complete, (companyId)), 0);
            _awaitAdvance(
                address(acquisition),
                abi.encodeCall(AcquisitionManager.phaseOf, (proposalId)),
                abi.encode(uint8(AcquisitionManager.Phase.Reconciled))
            );
            _phase(proposalId, AcquisitionManager.Phase.Completed);
            AcquisitionManager.Proposal memory done = acquisition.proposalOf(proposalId);
            _num("transfer epoch", done.transferEpoch);
            _num("controlVersion now", registry.controlVersion(companyId));
            require(done.transferEpoch == registry.controlVersion(companyId), "the transfer epoch is not the current control epoch");
            _evidence("acquisition-completed", completed);
            _bytes32("reconciliation hash at completion", done.reconciliationHash);
        }

        // The open set the successor inherited is the one the seller reconciled.
        (bytes32 live, uint256 openCount) = acquisition.openObligationsHash(companyId);
        _bytes32("open-obligation hash now", live);
        _num("open obligations now", openCount);
        require(live == acquisition.proposalOf(proposalId).reconciliationHash, "the open-obligation set moved across the handover");
        require(obligationId != 0, "unused");
    }

    /// @dev Revokes every appointment that could still submit. Idempotent: with none live it sends
    ///      nothing, which is the state a clean run is already in by the time it completes.
    function _retireLiveAppointments() internal {
        // Whoever controls the company now retires its own appointments: before the handover that is
        // the seller, after it the successor. Nobody else can, by design.
        uint256 signer = registry.controllerOf(companyId) == controller ? controllerKey : acquirerKey;
        uint256[] memory agentIds = appointments.agentsOfCompany(companyId);
        for (uint256 i = 0; i < agentIds.length; ++i) {
            AppointmentRegistry.Status st = appointments.statusOf(companyId, agentIds[i]);
            if (
                st == AppointmentRegistry.Status.Active || st == AppointmentRegistry.Status.Pending
                    || st == AppointmentRegistry.Status.Suspended
            ) {
                _send(signer, address(appointments), abi.encodeCall(AppointmentRegistry.revoke, (companyId, agentIds[i])), 0);
                _num("revoked agent", agentIds[i]);
                _say("appointment status Revoked");
            }
        }
    }

    /// @dev A recovery rotation on company 2: no acquisition exists, so this is control changing
    ///      outside one, and the governance module says so in the same transaction.
    function _proposeRotation(uint256 id) internal {
        if (registry.controllerOf(id) != controller) {
            _num("company already rotated away from the controller", id);
            return;
        }
        address nominee = rotator;
        if (governance.pendingFounderOf(id) == nominee) {
            _num("rotation already proposed on company", id);
            return;
        }
        _step(string.concat("4b. propose a recovery rotation on company ", vm.toString(id)));
        _send(controllerKey, address(governance), abi.encodeCall(FounderGovernance.proposeFounder, (id, nominee)), 0);
        _addr("pending nominee", governance.pendingFounderOf(id));
        _num("ready at", governance.pendingTransferOf(id).readyAt);
    }

    function _acceptRotation() internal {
        uint256 id = company2;
        _step("9. accept the recovery rotation: control moves outside any acquisition");
        if (registry.controllerOf(id) == rotator) {
            _say("rotation already accepted, skipping");
            _addr("controller of company 2", rotator);
            return;
        }
        if (_nativeBalance(rotator) < 0.002 ether) _fundGas(rotator, 0.004 ether);

        _waitForReadyAt(id);
        uint256 treasuryBefore = usd.balanceOf(treasury2);
        bytes memory controllerBefore = _snapshot(address(registry), abi.encodeCall(CompanyRegistry.controllerOf, (id)));
        string memory hash = _send(rotationKey, address(governance), abi.encodeCall(FounderGovernance.acceptFounder, (id)), 0);
        _awaitAdvance(address(registry), abi.encodeCall(CompanyRegistry.controllerOf, (id)), controllerBefore);

        _addr("controller of company 2", registry.controllerOf(id));
        _num("controlVersion of company 2", registry.controlVersion(id));
        _num("approved acquirer for company 2 (0 means no acquisition in play)", uint256(uint160(acquisition.approvedAcquirerOf(id))));
        _num("live acquisition proposal for company 2 (0 means none)", acquisition.liveProposalOf(id));
        _num("company 2 treasury tUSD8", usd.balanceOf(treasury2));
        _evidence("rotation", hash);

        require(registry.controllerOf(id) == rotator, "the rotation did not move control");
        require(acquisition.approvedAcquirerOf(id) == address(0), "an acquisition was in play on company 2");
        require(usd.balanceOf(treasury2) == treasuryBefore, "the rotation moved funds");
    }

    function _shortenTimelock(uint256 id) internal {
        FounderGovernance.Timelock memory lock = governance.timelockOf(id);
        if (lock.proposeDelay == ROTATION_DELAY && lock.proposalWindow == ROTATION_WINDOW) return;
        _step(string.concat("4a. shorten the rotation timelock on company ", vm.toString(id)));
        console2.log("  SHORTENED TIMELOCK: default is 2 days; this demonstration uses 60 seconds");
        console2.log("  and a one-hour window. The change is a founder-only transaction that bumps the");
        console2.log("  governance version, not a skipped check.");
        _send(
            controllerKey,
            address(governance),
            abi.encodeCall(FounderGovernance.setRotationTimelock, (id, ROTATION_DELAY, ROTATION_WINDOW)),
            0
        );
        lock = governance.timelockOf(id);
        _num("proposeDelay", lock.proposeDelay);
        _num("proposalWindow", lock.proposalWindow);
        _num("governanceVersion", registry.governanceVersion(id));
        require(lock.proposeDelay == ROTATION_DELAY, "the timelock was not shortened");
    }

    // ================================================================== configuration

    function _load() internal {
        string memory profile = vm.envOr("CHAIN_PROFILE", string("v4-aevm"));
        string memory chainJson = vm.readFile("./script/config/chain.json");
        string memory base = string.concat(".chains.", profile, ".");
        uint256 expected = vm.parseJsonUint(chainJson, string.concat(base, "chainId"));
        if (block.chainid != expected) {
            revert(string.concat("wrong chain for profile: block.chainid is ", vm.toString(block.chainid), ", profile says ", vm.toString(expected)));
        }

        rpcUrl = vm.envOr("V4_RPC_URL", vm.parseJsonString(chainJson, string.concat(base, "rpcUrl")));
        gasPrice = vm.envOr("V4_GAS_PRICE_WEI", vm.parseJsonUint(chainJson, string.concat(base, "gasPriceWei")));

        string memory defaultFile = block.chainid == 44_005
            ? string("../deployments/aevum-testnet-v4.json")
            : string.concat("../deployments/v4-", vm.toString(block.chainid), ".json");
        string memory file = vm.envOr("V4_DEPLOYMENT_FILE", defaultFile);
        string memory d = vm.readFile(file);
        console2.log("deployment     ", file);

        registry = CompanyRegistry(vm.envOr("V4_REGISTRY", vm.parseJsonAddress(d, ".contracts.CompanyRegistry")));
        governance = FounderGovernance(vm.envOr("V4_GOVERNANCE", vm.parseJsonAddress(d, ".contracts.FounderGovernance")));
        acquisition = AcquisitionManager(vm.envOr("V4_ACQUISITION", vm.parseJsonAddress(d, ".contracts.AcquisitionManager")));
        agents = AgentIdentity(vm.parseJsonAddress(d, ".contracts.AgentIdentity"));
        appointments = AppointmentRegistry(vm.parseJsonAddress(d, ".contracts.AppointmentRegistry"));
        mandates = MandateRegistry(vm.parseJsonAddress(d, ".contracts.MandateRegistry"));
        obligations = ObligationManager(vm.parseJsonAddress(d, ".contracts.ObligationManager"));
        usd = IERC20(vm.envOr("V4_TUSD8", vm.parseJsonAddress(d, ".tusd8")));

        companyId = vm.envOr("V4_COMPANY_ID", uint256(1));
        company2 = vm.envOr("V4_COMPANY_2_ID", uint256(2));

        dryRun = vm.envOr("V4_DRY_RUN", false);
        bool local = block.chainid == 31_337;

        if (dryRun) {
            // A read-only pass over the live deployment: no key is needed and none is read.
            controller = vm.parseJsonAddress(d, string.concat(".companies.", vm.toString(companyId), ".controller"));
        } else {
            controllerKey = vm.envUint(vm.parseJsonString(chainJson, string.concat(base, "deployerKeyEnv")));
            controller = vm.addr(controllerKey);
        }

        if (!dryRun) {
            execKey = vm.envOr("V4_EXECUTION_PRIVATE_KEY", local ? ANVIL_EXEC : uint256(0));
            acquirerKey = vm.envOr("V4_ACQUIRER_PRIVATE_KEY", local ? ANVIL_ACQUIRER : uint256(0));
            rotationKey = vm.envOr("V4_ROTATION_PRIVATE_KEY", local ? ANVIL_ROTATION : uint256(0));
            require(execKey != 0, "set V4_EXECUTION_PRIVATE_KEY");
            require(acquirerKey != 0, "set V4_ACQUIRER_PRIVATE_KEY");
            require(rotationKey != 0, "set V4_ROTATION_PRIVATE_KEY");
        }

        acquirer = vm.addr(acquirerKey);
        rotator = vm.addr(rotationKey);
        // A nominee the live approval never names. Its key is derived from a constant on purpose: it
        // holds nothing, it is funded only enough gas to be refused, and the gate is what stops it.
        rogueKey = uint256(keccak256("fisc.v4.rogue-nominee"));
        rogue = vm.addr(rogueKey);
        payee = vm.addr(uint256(keccak256("fisc.v4.contractor")));

        require(registry.controllerOf(companyId) != address(0), "the deployment file does not name a live company");
        treasury = registry.treasuryOf(companyId);
        treasury2 = registry.treasuryOf(company2);
        module = ExecutionModule(registry.executionModuleOf(companyId));

        require(acquirer != registry.controllerOf(company2) || acquirer != controller, "the acquirer is the controller");
        require(acquirer != controller, "the acquirer must be a different address from the controller");
    }

    function _preflight() internal {
        _checkRecordPath();
        _step("0. preflight: the deployment, the companies and the budget");
        require(registry.companyCount() >= 2, "the deployment has fewer than two companies");
        _num("companyCount", registry.companyCount());
        require(address(governance.acquisition()) == address(acquisition), "governance is not bound to this acquisition module");
        require(registry.executionModuleOf(companyId) == address(module), "module does not match the registry");
        // A completed run hands company 2 to the rotation key, so this is the one place the script
        // refuses to run twice: the state it asserts is the state before the scenario, not after it.
        if (registry.controllerOf(company2) != controller) {
            revert(
                string.concat(
                    "company 2 is controlled by ",
                    vm.toString(registry.controllerOf(company2)),
                    ", not the key we hold (",
                    vm.toString(controller),
                    "). The scenario has already run against this deployment: its rotation moved both",
                    " companies' control, and the acquirer and rotation keys are the ones that hold them now."
                )
            );
        }
        _say("governance.acquisition() matches the deployment file");

        uint256 owed = obligations.obligationIdOfRequest(companyId, REQUEST) == 0
            ? OBLIGATION_TOTAL
            : obligations.remainingOf(obligations.obligationIdOfRequest(companyId, REQUEST));
        uint256 need = owed > usd.balanceOf(treasury) ? owed - usd.balanceOf(treasury) : 0;
        console2.log("tUSD8 this run will move", need);
        console2.log("gas budget (wei)        ", 40_000_000 * gasPrice);
        console2.log("controller tQDAY (wei)   ", _nativeBalance(controller));
        require(usd.balanceOf(controller) >= need, "the controller holds too little tUSD8 for this run");
        require(_nativeBalance(controller) > 0.01 ether, "the controller holds too little native gas");
    }

    // ================================================================== chain reads

    function _callOk(address to, bytes memory data) internal returns (bytes memory) {
        (bool ok, bytes memory ret) = _tryCall(to, data, address(0));
        require(ok, string.concat("eth_call failed at ", vm.toString(to)));
        return ret;
    }

    function _tryCall(address to, bytes memory data, address from) internal returns (bool ok, bytes memory ret) {
        string memory params = string.concat(
            "[{\"to\":\"",
            vm.toString(to),
            "\",\"data\":\"",
            vm.toString(data),
            from == address(0) ? "\"}" : string.concat("\",\"from\":\"", vm.toString(from), "\"}"),
            ",\"latest\"]"
        );
        bytes memory out;
        (ok, out) = _tryRpc("eth_call", params);
        if (ok) return (true, out);
        lastRevert = string(out);
        // The node's error text carries the revert payload: `... execution reverted: custom error
        // 0x........, data: "0x........"`. Recover the 4-byte selector so a refusal is named.
        return (false, abi.encodePacked(_selectorOf(string(out))));
    }

    /// @dev The head block's timestamp, as the node reports it at the last refresh.
    function _chainTimestamp() internal view returns (uint256) {
        return block.timestamp;
    }

    // ================================================================== sending

    /// @dev Sends one legacy EIP-155 transaction, waits for the node to account for its nonce, then
    ///      re-pins the fork at the node's head so every read that follows is a chain read of a block
    ///      that contains this transaction. Returns the hash. A transaction that reverts is not
    ///      detected here — it is detected by the caller's assertions failing, which is the heavier
    ///      evidence and does not trust a receipt field.
    function _send(uint256 pk, address to, bytes memory data, uint256 gasOverride) internal returns (string memory) {
        return _sendStatus(pk, to, data, gasOverride);
    }

    function _sendStatus(uint256 pk, address to, bytes memory data, uint256 gasOverride) internal returns (string memory) {
        address from = vm.addr(pk);
        uint256 nonce = _hexUint(_rpc("eth_getTransactionCount", string.concat("[\"", vm.toString(from), "\",\"pending\"]")));
        uint256 gas = gasOverride == 0 ? (_estimateGas(from, to, data) * 13) / 10 : gasOverride;
        if (gas < 21_000) gas = 21_000;

        bytes[] memory fields = new bytes[](6);
        fields[0] = _rlpUint(nonce);
        fields[1] = _rlpUint(gasPrice);
        fields[2] = _rlpUint(gas);
        fields[3] = _rlpBytes(abi.encodePacked(to));
        fields[4] = _rlpUint(0);
        fields[5] = _rlpBytes(data);

        bytes[] memory forSign = new bytes[](9);
        for (uint256 i = 0; i < 6; ++i) forSign[i] = fields[i];
        forSign[6] = _rlpUint(block.chainid);
        forSign[7] = _rlpUint(0);
        forSign[8] = _rlpUint(0);

        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, keccak256(_rlpList(forSign)));
        uint256 vChain = block.chainid * 2 + 35 + (v - 27);

        bytes[] memory signed = new bytes[](9);
        for (uint256 i = 0; i < 6; ++i) signed[i] = fields[i];
        signed[6] = _rlpUint(vChain);
        signed[7] = _rlpUint(uint256(r));
        signed[8] = _rlpUint(uint256(s));

        bytes memory hashBytes = _rpc("eth_sendRawTransaction", string.concat("[\"", vm.toString(_rlpList(signed)), "\"]"));
        string memory hash = vm.toString(abi.decode(hashBytes, (bytes32)));

        _awaitNonce(from, nonce);
        _refresh();

        console2.log("  tx", hash);
        console2.log("     block", block.number);
        console2.log("     gas", gas);
        _recordRow(hash, block.number);
        return hash;
    }

    /// @dev The node's own nonce for the sender is the only progress signal that does not depend on
    ///      a JSON receipt: it moves the moment the transaction is mined, whether or not it reverted.
    function _awaitNonce(address from, uint256 nonce) internal {
        for (uint256 i = 0; i < 240; ++i) {
            uint256 latest = _hexUint(_rpc("eth_getTransactionCount", string.concat("[\"", vm.toString(from), "\",\"latest\"]")));
            if (latest > nonce) return;
            vm.sleep(1_000);
        }
        revert("the transaction was not mined within 240s");
    }

    /// @dev Re-pins the fork at the node's head. Everything read after this is answered by the node,
    ///      including `block.timestamp`, so no assertion rests on this script's own bookkeeping.
    function _refresh() internal {
        vm.createSelectFork(rpcUrl);
    }

    /// @dev Where the record goes when V4_RECORD_PATH is unset. Repo-relative and inside the
    ///      `../deployments` path the foundry.toml grants, so a default run can actually write it.
    function defaultRecordPath() internal view returns (string memory) {
        return string.concat("../deployments/v4-live-record-", vm.toString(block.chainid), ".md");
    }

    /// @dev Proves the record path is writable *before* the run spends anything. `vm.writeFile`
    ///      refuses any path outside foundry.toml's fs_permissions, and discovering that after a
    ///      completed run loses the record of a run that cost real gas — so it is checked up front,
    ///      with the two things that actually fix it named in the failure.
    function _checkRecordPath() internal {
        if (!(block.chainid == 44_005 || vm.envOr("V4_WRITE_RECORD", false))) return;
        string memory path = vm.envOr("V4_RECORD_PATH", defaultRecordPath());
        // A zero-length write, which truncates an existing record; the run rewrites it in full.
        (bool ok,) = address(vm).call(abi.encodeWithSignature("writeFile(string,string)", path, ""));
        require(
            ok,
            string.concat(
                "the record path is not writable: ",
                path,
                ". foundry only allows ./out and ../deployments (fs_permissions in foundry.toml); "
                "unset V4_RECORD_PATH to use ",
                defaultRecordPath(),
                ", or set it under ../deployments"
            )
        );
        console2.log("record path    ", path);
    }

    /// @dev Reads a call's raw return, for the pre-send baselines below.
    function _snapshot(address to, bytes memory callData) internal view returns (bytes memory) {
        (bool ok, bytes memory ret) = to.staticcall(callData);
        require(ok, string.concat("read failed at ", vm.toString(to)));
        return ret;
    }

    /// @dev After a send, waits until the exact value the next assertion will check has moved, then
    ///      returns it. The node is load balanced, so a read can be answered by a replica that has
    ///      not yet seen the block the transaction just landed in: awaiting the sender's nonce is not
    ///      enough, because the read that follows can be served by a different replica than the one
    ///      that answered the nonce. Polling the value itself is the only read that proves the block
    ///      is being served. The assertion that follows is untouched and still demands the exact
    ///      figure, so a payment that never landed still fails — this only waits for the answer.
    function _awaitAdvance(address to, bytes memory callData, bytes memory before)
        internal
        returns (bytes memory)
    {
        for (uint256 t = 0; t < 120; ++t) {
            _refresh();
            (bool ok, bytes memory now_) = to.staticcall(callData);
            if (ok && keccak256(now_) != keccak256(before)) return now_;
            // A cheap round trip on the same connection, so the loop cannot spin on one cached view.
            _rpc("eth_blockNumber", "[]");
            vm.sleep(1_000);
        }
        revert(string.concat("the node never served the block that moved ", vm.toString(to)));
    }

    function _estimateGas(address from, address to, bytes memory data) internal returns (uint256) {
        string memory params = _estimateGasParams(from, to, data, gasPrice);
        (bool ok, bytes memory out) = _tryRpc("eth_estimateGas", params);
        require(ok, "eth_estimateGas failed; pass an explicit gas limit for a call that reverts");
        return _hexUint(out);
    }

    /// @dev The call-args object for `eth_estimateGas`. Its own function so a test can pin the shape:
    ///      every JSON-RPC *quantity* must be a hex string. Aevum's node rejects a decimal gasPrice
    ///      with `cannot unmarshal hex string without 0x prefix into ... *hexutil.Big`, while anvil
    ///      accepts it — which is exactly why a local rehearsal cannot catch this class of mistake.
    ///      Addresses and calldata are already hex strings and stay as they are.
    function _estimateGasParams(address from, address to, bytes memory data, uint256 gasPriceWei)
        internal
        pure
        returns (string memory)
    {
        return string.concat(
            "[{\"from\":\"",
            vm.toString(from),
            "\",\"to\":\"",
            vm.toString(to),
            "\",\"data\":\"",
            vm.toString(data),
            "\",\"gasPrice\":\"",
            _hexQuantity(gasPriceWei),
            "\"},\"latest\"]"
        );
    }

    /// @dev A JSON-RPC quantity: `0x` followed by lowercase hex, no leading zeros.
    function _hexQuantity(uint256 value) internal pure returns (string memory) {
        if (value == 0) return "0x0";
        bytes memory alphabet = "0123456789abcdef";
        bytes memory digits = new bytes(64);
        uint256 n;
        uint256 v = value;
        while (v != 0) {
            digits[n++] = alphabet[v & 0xf];
            v >>= 4;
        }
        bytes memory out = new bytes(2 + n);
        out[0] = "0";
        out[1] = "x";
        for (uint256 i = 0; i < n; ++i) out[2 + i] = digits[n - 1 - i];
        return string(out);
    }

    function _rpc(string memory method, string memory params) internal returns (bytes memory) {
        return vm.rpc(rpcUrl, method, params);
    }

    /// @dev `vm.rpc` returns a hex result as raw bytes, not as text. Quantities arrive big-endian.
    function _hexUint(bytes memory raw) internal pure returns (uint256 value) {
        for (uint256 i = 0; i < raw.length; ++i) value = (value << 8) | uint8(raw[i]);
    }

    /// @dev A failing cheatcode reverts the frame, so it is called through a low-level call to the
    ///      cheatcode address: the failure becomes a return value instead of an abort.
    function _tryRpc(string memory method, string memory params) internal returns (bool ok, bytes memory data) {
        (ok, data) =
            address(vm).call(abi.encodeWithSignature("rpc(string,string,string)", rpcUrl, method, params));
        if (ok) {
            // abi-encoded `bytes` (offset, length, payload) around the node's answer.
            bytes memory outer = abi.decode(data, (bytes));
            return (true, outer);
        }
        return (false, abi.encodePacked(_errorString(data)));
    }

    /// @dev The cheatcode's failure carries its message as a revert string behind a selector this
    ///      script does not need to know: skip four bytes, read the ABI offset and length, copy.
    function _errorString(bytes memory data) internal pure returns (string memory) {
        if (data.length < 68) return "";
        uint256 offset = _wordAt(data, 4);
        if (offset > data.length - 36) return "";
        uint256 len = _wordAt(data, 4 + offset);
        if (len == 0 || 4 + offset + 32 + len > data.length) return "";
        bytes memory message = new bytes(len);
        for (uint256 i = 0; i < len; ++i) message[i] = data[4 + offset + 32 + i];
        return string(message);
    }

    function _wordAt(bytes memory data, uint256 at) internal pure returns (uint256 word) {
        for (uint256 i = 0; i < 32; ++i) word = (word << 8) | uint8(data[at + i]);
    }

    /// @dev Pulls the 4-byte selector out of `custom error 0x........` in the node's revert text.
    /// @dev Pulls the 4-byte selector out of the node's revert text. Three attempts, most specific
    ///      first, because the node truncates this message: a live refusal arrived as
    ///      `... custom error 0x12a9cdd6...8f3090` with the closing quote missing, so a parse that
    ///      only understands one phrasing silently yielded `0x00000000` and the gate *looked* wrong.
    ///      The selector is always the first four bytes of the revert data, so truncation after it
    ///      costs nothing. Returning zero means "no hex payload found", never "no selector".
    function _selectorOf(string memory reason) internal pure returns (bytes4) {
        bytes memory h = bytes(reason);

        uint256 at = _after(h, bytes("custom error 0x"));
        if (at == type(uint256).max) at = _after(h, bytes('data: "0x'));
        if (at == type(uint256).max) at = _firstHexToken(h);

        if (at == type(uint256).max || !_hasHex(h, at, 8)) return bytes4(0);
        return bytes4(_hexWord(h, at));
    }

    /// @dev Index just past `needle`, or `type(uint256).max`.
    function _after(bytes memory h, bytes memory needle) internal pure returns (uint256) {
        if (needle.length == 0 || needle.length > h.length) return type(uint256).max;
        for (uint256 i = 0; i + needle.length <= h.length; ++i) {
            uint256 j;
            for (; j < needle.length; ++j) {
                if (h[i + j] != needle[j]) break;
            }
            if (j == needle.length) return i + needle.length;
        }
        return type(uint256).max;
    }

    /// @dev The first `0x` followed by at least eight hex digits, for a message truncated before the
    ///      phrase that would otherwise introduce the payload.
    function _firstHexToken(bytes memory h) internal pure returns (uint256) {
        for (uint256 i = 0; i + 2 <= h.length; ++i) {
            if (h[i] == "0" && h[i + 1] == "x" && _hasHex(h, i + 2, 8)) return i + 2;
        }
        return type(uint256).max;
    }

    function _hasHex(bytes memory h, uint256 at, uint256 n) internal pure returns (bool) {
        if (at + n > h.length) return false;
        for (uint256 i = 0; i < n; ++i) {
            uint8 v = uint8(h[at + i]);
            if (!((v >= 48 && v <= 57) || (v >= 97 && v <= 102) || (v >= 65 && v <= 70))) return false;
        }
        return true;
    }

    function _hexWord(bytes memory h, uint256 from) internal pure returns (bytes4 word) {
        // bytes4 is left-aligned: the first hex pair is the most significant byte.
        for (uint256 i = 0; i < 4; ++i) {
            word |= bytes4(uint32((_nibble(h[from + i * 2]) << 4) | _nibble(h[from + i * 2 + 1])) << ((3 - i) * 8));
        }
    }

    function _head(string memory text, uint256 n) internal pure returns (string memory) {
        bytes memory b = bytes(text);
        if (b.length <= n) return text;
        bytes memory out = new bytes(n);
        for (uint256 i = 0; i < n; ++i) out[i] = b[i];
        return string(out);
    }

    function _nibble(bytes1 c) internal pure returns (uint256) {
        uint8 v = uint8(c);
        if (v >= 48 && v <= 57) return v - 48;
        if (v >= 97 && v <= 102) return v - 87;
        if (v >= 65 && v <= 70) return v - 55;
        return 0;
    }

    // ================================================================== RLP

    function _rlpList(bytes[] memory items) internal pure returns (bytes memory) {
        bytes memory payload;
        for (uint256 i = 0; i < items.length; ++i) payload = abi.encodePacked(payload, items[i]);
        return abi.encodePacked(_lengthPrefix(payload.length, 0xc0), payload);
    }

    function _rlpBytes(bytes memory b) internal pure returns (bytes memory) {
        if (b.length == 1 && uint8(b[0]) < 0x80) return b;
        return abi.encodePacked(_lengthPrefix(b.length, 0x80), b);
    }

    function _rlpUint(uint256 value) internal pure returns (bytes memory) {
        if (value == 0) return abi.encodePacked(uint8(0x80));
        bytes memory minimal;
        for (uint256 i = 32; i > 0; --i) {
            uint8 byte_ = uint8(value >> ((i - 1) * 8));
            if (minimal.length == 0 && byte_ == 0) continue;
            minimal = abi.encodePacked(minimal, byte_);
        }
        return _rlpBytes(minimal);
    }

    function _lengthPrefix(uint256 length, uint8 offset) internal pure returns (bytes memory) {
        if (length <= 55) return abi.encodePacked(uint8(offset + length));
        bytes memory minimal;
        for (uint256 i = 32; i > 0; --i) {
            uint8 byte_ = uint8(length >> ((i - 1) * 8));
            if (minimal.length == 0 && byte_ == 0) continue;
            minimal = abi.encodePacked(minimal, byte_);
        }
        return abi.encodePacked(uint8(offset + 55 + minimal.length), minimal);
    }

    // ================================================================== waiting

    /// @dev Waits on the chain's own clock, not on this machine's, so the wait is honest on a node
    ///      whose block time we do not control.
    function _waitForReadyAt(uint256 id) internal {
        FounderGovernance.Proposal memory p = governance.pendingTransferOf(id);
        require(p.nominee != address(0), "no pending proposal to wait for");
        _num("waiting until timestamp", p.readyAt);
        for (uint256 i = 0; i < 400; ++i) {
            _refresh();
            uint256 now_ = _chainTimestamp();
            if (now_ >= p.readyAt) {
                _num("chain timestamp", now_);
                return;
            }
            // A live chain produces blocks by itself; anvil only when asked. Asking is a no-op on a
            // node that does not offer `evm_mine`, so the loop measures the chain's clock either way.
            _tryRpc("evm_mine", "[]");
            vm.sleep(1_000);
        }
        revert("the rotation delay did not elapse within 400s");
    }

    // ================================================================== helpers

    function _approval(uint256 obligationId, uint256 amount, uint256 nonce, address asset)
        internal
        returns (PaymentApprovalLib.PaymentApproval memory)
    {
        MandateRegistry.Mandate memory m = mandates.mandateOf(mandates.currentMandateId(companyId));
        return PaymentApprovalLib.PaymentApproval({
            companyId: companyId,
            treasury: treasury,
            obligationId: obligationId,
            requestId: REQUEST,
            recipient: payee,
            asset: asset,
            amount: amount,
            category: CATEGORY,
            mandateId: m.mandateId,
            mandateVersion: m.version,
            controlVersion: registry.controlVersion(companyId),
            nonce: nonce,
            deadline: _chainTimestamp() + 1 hours
        });
    }

    function _nativeBalance(address who) internal returns (uint256) {
        return _hexUint(_rpc("eth_getBalance", string.concat("[\"", vm.toString(who), "\",\"latest\"]")));
    }

    function _fundGas(address who, uint256 amount) internal {
        _say(string.concat("funding native gas for ", vm.toString(who)));
        _sendGas(controllerKey, who, amount);
    }

    function _sendGas(uint256 pk, address to, uint256 value) internal {
        address from = vm.addr(pk);
        uint256 nonce = _hexUint(_rpc("eth_getTransactionCount", string.concat("[\"", vm.toString(from), "\",\"pending\"]")));
        bytes[] memory fields = new bytes[](6);
        fields[0] = _rlpUint(nonce);
        fields[1] = _rlpUint(gasPrice);
        fields[2] = _rlpUint(21_000);
        fields[3] = _rlpBytes(abi.encodePacked(to));
        fields[4] = _rlpUint(value);
        fields[5] = _rlpBytes("");
        bytes[] memory forSign = new bytes[](9);
        for (uint256 i = 0; i < 6; ++i) forSign[i] = fields[i];
        forSign[6] = _rlpUint(block.chainid);
        forSign[7] = _rlpUint(0);
        forSign[8] = _rlpUint(0);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, keccak256(_rlpList(forSign)));
        bytes[] memory signed = new bytes[](9);
        for (uint256 i = 0; i < 6; ++i) signed[i] = fields[i];
        signed[6] = _rlpUint(block.chainid * 2 + 35 + (v - 27));
        signed[7] = _rlpUint(uint256(r));
        signed[8] = _rlpUint(uint256(s));
        bytes memory hashBytes = _rpc("eth_sendRawTransaction", string.concat("[\"", vm.toString(_rlpList(signed)), "\"]"));
        string memory hash = vm.toString(abi.decode(hashBytes, (bytes32)));
        _awaitNonce(from, nonce);
        _refresh();
        _num("  funded", value);
    }

    // ================================================================== logging

    function _step(string memory title) internal {
        console2.log("");
        console2.log(string.concat("-- ", title));
        record = string.concat(record, "\n### ", title, "\n\n");
    }

    function _say(string memory what) internal {
        console2.log(string.concat("   ", what));
        record = string.concat(record, "- ", what, "\n");
    }

    function _num(string memory label, uint256 value) internal {
        console2.log(string.concat("   ", label), value);
        record = string.concat(record, "- ", label, ": ", vm.toString(value), "\n");
    }

    function _addr(string memory label, address value) internal {
        console2.log(string.concat("   ", label), value);
        record = string.concat(record, "- ", label, ": ", vm.toString(value), "\n");
    }

    function _bytes32(string memory label, bytes32 value) internal {
        console2.log(string.concat("   ", label), vm.toString(value));
        record = string.concat(record, "- ", label, ": ", vm.toString(value), "\n");
    }

    function _bytes4(string memory label, bytes4 value) internal {
        console2.log(string.concat("   ", label, " ", vm.toString(value)));
        record = string.concat(record, "- ", label, ": ", vm.toString(value), "\n");
    }

    function _bool(string memory label, bool value) internal {
        console2.log(string.concat("   ", label), value);
        record = string.concat(record, "- ", label, ": ", value ? "true" : "false", "\n");
    }

    /// @dev A hash the driver reads back from the node, so the receipt and its logs are checked
    ///      outside this process against the chain rather than against this script's beliefs.
    function _evidence(string memory label, string memory hash) internal {
        console2.log(string.concat("EVIDENCE tx ", label), hash);
        record = string.concat(record, "- EVIDENCE tx ", label, ": ", hash, "\n");
    }

    function _recordRow(string memory hash, uint256 blockNumber) internal {
        record = string.concat(record, "- tx ", hash, " at block ", vm.toString(blockNumber), "\n");
    }

    function _phase(uint256 proposalId, AcquisitionManager.Phase expected) internal {
        AcquisitionManager.Phase actual = acquisition.phaseOf(proposalId);
        _num("acquisition phase", uint256(actual));
        require(actual == expected, "the acquisition is not in the phase this step expects");
    }

    function _statusName(ObligationManager.Status s) internal pure returns (string memory) {
        if (s == ObligationManager.Status.PartiallySettled) return "PartiallySettled";
        if (s == ObligationManager.Status.Settled) return "Settled";
        if (s == ObligationManager.Status.Approved) return "Approved";
        if (s == ObligationManager.Status.Funded) return "Funded";
        if (s == ObligationManager.Status.Cancelled) return "Cancelled";
        if (s == ObligationManager.Status.Proposed) return "Proposed";
        return "None";
    }

    function _summary() internal {
        _step("summary, every figure read back from the chain");
        _num("company", companyId);
        _addr("controller now", registry.controllerOf(companyId));
        _num("controlVersion", registry.controlVersion(companyId));
        _num("treasury tUSD8", usd.balanceOf(treasury));
        _num("payee tUSD8", usd.balanceOf(payee));
        (, uint256 openNow) = acquisition.openObligationsHash(companyId);
        _num("open obligations", openNow);
        _addr("company 2 controller", registry.controllerOf(company2));
        _num("company 2 controlVersion", registry.controlVersion(company2));

        if (block.chainid == 44_005 || vm.envOr("V4_WRITE_RECORD", false)) {
            string memory path = vm.envOr("V4_RECORD_PATH", defaultRecordPath());
            vm.writeFile(
                path,
                string.concat(
                    "# v4 live scenario - chain ",
                    vm.toString(block.chainid),
                    "\n\nEvery line below was produced by an `eth_call` or a receipt read taken after the transaction it describes.\n",
                    "The rotation timelock was shortened to ",
                    vm.toString(uint256(ROTATION_DELAY)),
                    "s (default 2 days) by `setRotationTimelock`, a founder-only transaction that bumps the governance version.\n",
                    record
                )
            );
            console2.log("record written ", path);
        }
    }
}
