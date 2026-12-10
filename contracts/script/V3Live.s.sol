// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {CompanyRegistry} from "../src/CompanyRegistry.sol";
import {AgentIdentity} from "../src/AgentIdentity.sol";
import {AppointmentRegistry} from "../src/AppointmentRegistry.sol";
import {MandateRegistry} from "../src/MandateRegistry.sol";
import {ObligationManager} from "../src/ObligationManager.sol";
import {ExecutionModule} from "../src/ExecutionModule.sol";
import {PaymentApprovalLib} from "../src/libraries/PaymentApprovalLib.sol";

/// @title V3Live
/// @notice The authority-class scenario against the live v3 set on Aevum. Funds one treasury,
///         appoints one agent, issues a banded mandate, then settles twice and refuses twice.
/// @dev Every step reads its state from the chain rather than assuming the previous step landed:
///      this node has accepted a transaction, reported a failure, and mined it minutes later, so a
///      script that assumes success writes fiction into the record.
///
///      Frugal by construction. The whole tUSD8 supply we can reach is 1.0, so the treasury is
///      funded with 0.5 and the two settlements together move 0.15. A refusal moves nothing.
///
///      Env: CHAIN_PROFILE, DEPLOYER_PRIVATE_KEY (or the profile's key var), V3_COMPANY_ID,
///           V3_FUNDING, and optionally V3_DRY_RUN=1 to simulate without broadcasting.
contract V3Live is Script {
    // Bands chosen to fit inside a 0.5 tUSD8 treasury several times over.
    uint256 internal constant PER_TX_CAP = 200_000; // 0.2
    uint256 internal constant DAILY_CAP = 500_000; // 0.5
    uint256 internal constant MONTHLY_CAP = 500_000; // 0.5
    uint256 internal constant AUTONOMOUS_LIMIT = 50_000; // 0.05
    uint256 internal constant CONDITIONAL_LIMIT = 200_000; // 0.2

    uint256 internal constant ESTABLISH_AMOUNT = 100_000; // 0.1, conditional
    uint256 internal constant AUTONOMOUS_AMOUNT = 50_000; // 0.05, agent alone
    uint256 internal constant OVER_CAP_AMOUNT = 300_000; // 0.3, refused

    bytes32 internal constant CATEGORY_COMP = keccak256("compensation");

    struct Ctx {
        CompanyRegistry registry;
        AgentIdentity agents;
        AppointmentRegistry appointments;
        MandateRegistry mandates;
        ObligationManager obligations;
        ExecutionModule module;
        IERC20 usd;
        address treasury;
        address controller;
        address execKey;
        address payee;
        uint256 companyId;
        uint256 mandateId;
        uint256 nonce;
    }

    function run() external {
        Ctx memory c = _load();
        uint256 controllerKey = _deployerKey(c);

        console2.log("company", c.companyId);
        console2.log("treasury", c.treasury);
        console2.log("module", address(c.module));
        console2.log("controller", c.controller);
        console2.log("execution key", c.execKey);
        console2.log("payee", c.payee);
        console2.log("treasury tUSD8 before", c.usd.balanceOf(c.treasury));
        console2.log("controller tUSD8 before", c.usd.balanceOf(c.controller));

        // 1. Fund the treasury. Skipped when it already holds enough, so the script is safe twice.
        // A refusal-only run needs no money at all: the cap check fires before the transfer, so
        // funding a treasury for it would move funds to prove something they are not needed for.
        bool refusalOnly = vm.envOr("V3_ONLY_CAP", false);
        uint256 funding = vm.envOr("V3_FUNDING", ESTABLISH_AMOUNT + AUTONOMOUS_AMOUNT + 100_000);
        uint256 held = c.usd.balanceOf(c.treasury);
        if (!refusalOnly && held < funding) {
            uint256 want = funding - held;
            uint256 have = c.usd.balanceOf(c.controller);
            require(have >= want, "controller holds too little tUSD8 to fund the treasury");
            vm.broadcast(controllerKey);
            bool ok = c.usd.transfer(c.treasury, want);
            console2.log("funded treasury with", want);
            console2.log("transfer returned", ok);
            console2.log("treasury tUSD8 after funding", c.usd.balanceOf(c.treasury));
        } else {
            console2.log("treasury already funded, skipping", held);
        }

        // 2. Register and appoint the agent. Re-appointing bumps the control version and would
        //    strand any mandate already issued, so this runs only when no key is appointed yet.
        uint256 execKeyPk = uint256(keccak256("aevm-demo-execution-key"));
        uint256 existing = c.appointments.agentOfKey(c.companyId, c.execKey);
        if (existing == 0) {
            vm.startBroadcast(controllerKey);
            uint256 agentId = c.agents.register(c.controller);
            c.appointments.appoint(c.companyId, agentId, c.execKey);
            vm.stopBroadcast();
            console2.log("appointed agent", agentId);
        } else {
            console2.log("agent already appointed, skipping", existing);
        }

        // 3. Issue the banded mandate if the company has none.
        c.mandateId = c.mandates.currentMandateId(c.companyId);
        if (c.mandateId == 0) {
            vm.broadcast(controllerKey);
            c.mandateId = c.mandates.issue(
                c.companyId,
                address(c.usd),
                PER_TX_CAP,
                DAILY_CAP,
                MONTHLY_CAP,
                AUTONOMOUS_LIMIT,
                CONDITIONAL_LIMIT,
                uint64(block.timestamp),
                uint64(block.timestamp + 30 days)
            );
            console2.log("issued mandate", c.mandateId);
        } else {
            console2.log("mandate already issued, using", c.mandateId);
        }

        // A refusal-only run: reach the mandate's own cap gate without moving any tUSD8. Used to
        // show the cap refusal on a company that holds nothing, so the demonstration costs gas and
        // not funds.
        if (refusalOnly) {
            _deny(c, controllerKey, execKeyPk, "v3-cap-only", OVER_CAP_AMOUNT, true, "per-tx cap");
            console2.log("--- refusal-only run ---");
            console2.log("evidence records for company", c.module.evidence().evidenceOfCompany(c.companyId).length);
            return;
        }

        // 4. First payment, Conditional: the controller signs, and this makes the payee established
        //    so the autonomous class becomes available for the next one.
        _settle(c, controllerKey, execKeyPk, "v3-establish", ESTABLISH_AMOUNT, true, "conditional");

        // 5. Second payment, Autonomous: the agent signs for itself, no controller signature.
        _settle(c, controllerKey, execKeyPk, "v3-autonomous", AUTONOMOUS_AMOUNT, false, "autonomous");

        // 6. A payment over the per-tx cap. Refused onchain; the refusal is recorded as evidence.
        _deny(c, controllerKey, execKeyPk, "v3-over-cap", OVER_CAP_AMOUNT, true, "per-tx cap");

        // 7. Revoke, then show the same shape refused for a dead mandate.
        vm.broadcast(controllerKey);
        c.mandates.revoke(c.companyId);
        console2.log("mandate revoked");

        _deny(c, controllerKey, execKeyPk, "v3-after-revoke", AUTONOMOUS_AMOUNT, false, "revoked mandate");

        console2.log("--- final ---");
        console2.log("treasury tUSD8", c.usd.balanceOf(c.treasury));
        console2.log("payee tUSD8", c.usd.balanceOf(c.payee));
        console2.log("paidCount(payee)", c.module.paidCount(c.payee));
        console2.log("evidence records for company", c.module.evidence().evidenceOfCompany(c.companyId).length);
    }

    // ------------------------------------------------------------------ internals

    function _load() private view returns (Ctx memory c) {
        string memory profile = vm.envOr("CHAIN_PROFILE", string("v3-aevm"));
        string memory json = vm.readFile("./script/config/chain.json");
        string memory base = string.concat(".chains.", profile, ".");

        require(block.chainid == vm.parseJsonUint(json, string.concat(base, "chainId")), "wrong chain for profile");

        c.registry = CompanyRegistry(vm.envAddress("V3_REGISTRY"));
        c.agents = AgentIdentity(vm.envAddress("V3_AGENTS"));
        c.appointments = AppointmentRegistry(vm.envAddress("V3_APPOINTMENTS"));
        c.mandates = MandateRegistry(vm.envAddress("V3_MANDATES"));
        c.obligations = ObligationManager(vm.envAddress("V3_OBLIGATIONS"));
        c.usd = IERC20(vm.envOr("V3_TUSD8", vm.parseJsonAddress(json, string.concat(base, "tusd8"))));

        c.companyId = vm.envUint("V3_COMPANY_ID");
        c.treasury = c.registry.treasuryOf(c.companyId);
        c.module = ExecutionModule(c.registry.executionModuleOf(c.companyId));
        c.controller = c.registry.controllerOf(c.companyId);

        c.execKey = vm.addr(uint256(keccak256("aevm-demo-execution-key")));
        c.payee = vm.addr(uint256(keccak256("aevm-demo-contractor")));
    }

    function _deployerKey(Ctx memory c) private view returns (uint256) {
        string memory profile = vm.envOr("CHAIN_PROFILE", string("v3-aevm"));
        string memory json = vm.readFile("./script/config/chain.json");
        uint256 key = vm.envUint(vm.parseJsonString(json, string.concat(".chains.", profile, ".deployerKeyEnv")));
        require(vm.addr(key) == c.controller, "the key we hold is not this company's controller");
        return key;
    }

    /// @dev One settlement. `controllerSigns` picks the class: Conditional is controller-signed,
    ///      Autonomous is agent-signed. Both are submitted by the agent key, which is what the
    ///      module requires of `msg.sender` in either case.
    function _settle(
        Ctx memory c,
        uint256 controllerKey,
        uint256 execKeyPk,
        string memory tag,
        uint256 amount,
        bool controllerSigns,
        string memory label
    ) private {
        bytes32 requestId = keccak256(bytes(tag));
        if (c.obligations.obligationIdOfRequest(c.companyId, requestId) != 0) {
            console2.log(string.concat(label, ": already settled, skipping"));
            return;
        }

        vm.startBroadcast(controllerKey);
        uint256 id =
            c.obligations.propose(c.companyId, requestId, c.payee, address(c.usd), amount, CATEGORY_COMP);
        c.obligations.approve(id);
        vm.stopBroadcast();

        PaymentApprovalLib.PaymentApproval memory approval = _approval(c, id, requestId, amount);
        bytes32 digest = c.module.approvalDigest(approval);
        uint256 signerKey = controllerSigns ? controllerKey : execKeyPk;
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerKey, digest);

        vm.broadcast(execKeyPk);
        c.module.executePayment(approval, abi.encodePacked(r, s, v));
        console2.log(string.concat(label, " settled"), amount);
        c.nonce += 1;
    }

    /// @dev A payment that must be refused. `recordDenial` re-derives the refusal onchain and stores
    ///      it, which is the only way a refusal survives as evidence rather than as a claim.
    /// @dev `signerKey` decides which gate fires first. The module classifies by amount before it
    ///      checks the signer, so an over-cap amount signed by the agent fails as `WrongSigner`
    ///      (Human class) and never reaches the cap check. To reach `PerTxCapExceeded` the approval
    ///      has to carry the signature its class demands: the controller's.
    function _deny(
        Ctx memory c,
        uint256 controllerKey,
        uint256 execKeyPk,
        string memory tag,
        uint256 amount,
        bool controllerSigns,
        string memory label
    ) private {
        bytes32 requestId = keccak256(bytes(tag));
        uint256 id = c.obligations.obligationIdOfRequest(c.companyId, requestId);
        if (id == 0) {
            // A refusal is recorded against a real obligation, so the obligation has to exist first.
            // Proposing and approving it is the controller's act and is deliberately unremarkable:
            // the payment is refused by the mandate, not by the absence of a proposal.
            vm.startBroadcast(controllerKey);
            id = c.obligations.propose(c.companyId, requestId, c.payee, address(c.usd), amount, CATEGORY_COMP);
            c.obligations.approve(id);
            vm.stopBroadcast();
        }

        PaymentApprovalLib.PaymentApproval memory approval = _approval(c, id, requestId, amount);
        (uint8 v, bytes32 r, bytes32 s) =
            vm.sign(controllerSigns ? controllerKey : execKeyPk, c.module.approvalDigest(approval));

        vm.broadcast(execKeyPk);
        bytes4 reason = c.module.recordDenial(approval, abi.encodePacked(r, s, v));
        console2.log(string.concat(label, " refused with reason"));
        console2.logBytes4(reason);
        c.nonce += 1;
    }

    function _approval(Ctx memory c, uint256 obligationId, bytes32 requestId, uint256 amount)
        private
        view
        returns (PaymentApprovalLib.PaymentApproval memory)
    {
        return PaymentApprovalLib.PaymentApproval({
            companyId: c.companyId,
            treasury: c.treasury,
            obligationId: obligationId,
            requestId: requestId,
            recipient: c.payee,
            asset: address(c.usd),
            amount: amount,
            category: CATEGORY_COMP,
            mandateId: c.mandateId,
            mandateVersion: c.mandates.mandateOf(c.mandateId).version,
            controlVersion: c.registry.controlVersion(c.companyId),
            nonce: c.nonce,
            deadline: block.timestamp + 1 hours
        });
    }
}
