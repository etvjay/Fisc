// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {CompanyFactory} from "../src/CompanyFactory.sol";
import {ExecutionModule} from "../src/ExecutionModule.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {PaymentApprovalLib} from "../src/libraries/PaymentApprovalLib.sol";

/// @title Refusals
/// @notice Sends a payment that MUST fail as a real transaction, leaving a refused-tx hash onchain.
/// @dev Broadcast from the agent's execution key. It reverts onchain by design, so `forge script`
///      reports failure at the end — the transaction is already mined with status 0, which is the
///      artefact we want. `--skip-simulation` is required: without it forge refuses to broadcast a
///      call it knows will revert.
///
///      STEP=1  a 30-unit payment against a 20-unit per-tx cap
///      STEP=2  a payment after the mandate has been revoked
contract Refusals is Script {
    struct Ctx {
        CompanyFactory factory;
        ExecutionModule module;
        address treasury;
        address contractor;
        address agent;
        address token;
        uint256 companyId;
        uint256 deployerKey;
        uint256 amount;
        uint256 nonce;
    }

    function run() external {
        Ctx memory c = _load();
        // Offset from the success path's nonce range so a refusal never collides with it.
        c.nonce = 1000 + vm.envUint("STEP");

        uint256 step = vm.envUint("STEP");
        bytes32 requestId = keccak256(abi.encodePacked("refused-step", step));
        uint256 obligationId = _propose(c, requestId);

        PaymentApprovalLib.PaymentApproval memory approval = _approval(c, requestId, obligationId);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(c.deployerKey, c.module.approvalDigest(approval));

        console2.log("amount       ", c.amount);
        console2.log("obligationId ", obligationId);

        // forge refuses to broadcast a call it knows will revert, so emit the calldata instead and
        // let `cast send --gas-limit` submit it. That produces a real status-0 transaction.
        bytes memory callData = abi.encodeWithSelector(
            ExecutionModule.executePayment.selector, approval, abi.encodePacked(r, s, v)
        );
        string memory out = string(
            abi.encodePacked(
                '{"to":"',
                vm.toString(address(c.module)),
                '","from":"',
                vm.toString(c.agent),
                '","data":"',
                vm.toString(callData),
                '"}'
            )
        );
        vm.writeFile(string.concat("./out/refusal-", vm.toString(step), ".json"), out);
        console2.log("wrote calldata for step", step);
    }

    function _load() internal returns (Ctx memory c) {
        string memory profile = vm.envOr("CHAIN_PROFILE", string("local-anvil"));
        string memory json = vm.readFile("./script/config/chain.json");

        c.deployerKey = vm.envUint(vm.parseJsonString(json, string.concat(".chains.", profile, ".deployerKeyEnv")));
        c.token = vm.parseJsonAddress(json, string.concat(".chains.", profile, ".tusd8"));

        c.factory = CompanyFactory(vm.envAddress("DEPLOY_FACTORY"));
        c.companyId = vm.envUint("DEPLOY_COMPANY");
        c.module = ExecutionModule(c.factory.registry().executionModuleOf(c.companyId));
        c.treasury = c.factory.registry().treasuryOf(c.companyId);
        c.agent = vm.addr(uint256(keccak256("aevm-demo-execution-key")));
        c.contractor = vm.addr(uint256(keccak256("aevm-demo-contractor")));

        uint8 decimals = IERC20Metadata(c.token).decimals();
        uint256 step = vm.envUint("STEP");
        c.amount = step == 1 ? 30 * 10 ** decimals : 15 * 10 ** decimals;
    }

    function _propose(Ctx memory c, bytes32 requestId) internal returns (uint256 obligationId) {
        vm.startBroadcast(c.deployerKey);
        obligationId = c.factory.obligations().propose(c.companyId, requestId, c.contractor, c.token, c.amount);
        c.factory.obligations().approve(obligationId);
        vm.stopBroadcast();
    }

    function _approval(Ctx memory c, bytes32 requestId, uint256 obligationId)
        internal
        view
        returns (PaymentApprovalLib.PaymentApproval memory)
    {
        uint256 mandateId = c.factory.mandates().currentMandateId(c.companyId);
        return PaymentApprovalLib.PaymentApproval({
            companyId: c.companyId,
            controlVersion: c.factory.registry().controlVersion(c.companyId),
            treasury: c.treasury,
            requestId: requestId,
            obligationId: obligationId,
            recipient: c.contractor,
            asset: c.token,
            amount: c.amount,
            category: bytes32(0),
            mandateId: mandateId,
            mandateVersion: c.factory.mandates().mandateOf(mandateId).version,
            nonce: c.nonce,
            deadline: block.timestamp + 1 hours
        });
    }
}
