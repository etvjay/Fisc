// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {CompanyFactory} from "../src/CompanyFactory.sol";
import {ExecutionModule} from "../src/ExecutionModule.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {PaymentApprovalLib} from "../src/libraries/PaymentApprovalLib.sol";

/// @title NorthstarLive
/// @notice The Northstar scenario against the real tUSD8 token on a live chain.
/// @dev Runs the parts that succeed as real transactions. The parts that are *supposed* to be
///      refused are executed here under a prank so the script does not abort, and are then sent
///      again by the operator with `cast send` to produce real failed-tx hashes on the explorer.
///
///      Requires: DEPLOY_FACTORY and DEPLOY_COMPANY env vars (written by Deploy.s.sol), plus
///      CHAIN_PROFILE and the deployer key. All amounts are in the token's own decimals, read
///      from chain.json so nothing hardcodes 6 or 8.
contract NorthstarLive is Script {
    struct Ctx {
        CompanyFactory factory;
        ExecutionModule module;
        IERC20Metadata usd;
        address treasury;
        address controller;
        address agent;
        address contractor;
        uint256 companyId;
        uint256 mandateId;
        uint256 nonce;
        uint256 perTxCap;
        uint256 fundAmount;
        uint256 payAmount;
        uint256 blockAmount;
    }

    function run() external {
        Ctx memory c;
        string memory profile = vm.envOr("CHAIN_PROFILE", string("local-anvil"));
        string memory json = vm.readFile("./script/config/chain.json");
        uint256 chainId = vm.parseJsonUint(json, string.concat(".chains.", profile, ".chainId"));
        require(block.chainid == chainId, "wrong chain for profile");

        address token = vm.parseJsonAddress(json, string.concat(".chains.", profile, ".tusd8"));
        c.usd = IERC20Metadata(token);

        uint256 decimals = c.usd.decimals();
        c.fundAmount = 100 * 10 ** decimals;
        c.perTxCap = 20 * 10 ** decimals;
        c.payAmount = 15 * 10 ** decimals;
        c.blockAmount = 30 * 10 ** decimals;

        c.factory = CompanyFactory(vm.envAddress("DEPLOY_FACTORY"));
        c.companyId = vm.envUint("DEPLOY_COMPANY");

        uint256 deployerKey = vm.envUint(
            vm.parseJsonString(json, string.concat(".chains.", profile, ".deployerKeyEnv"))
        );
        c.controller = vm.addr(deployerKey);

        // Throwaway demo execution key. Publicly derivable ON PURPOSE so the walkthrough is
        // reproducible; it holds only testnet gas and authorises nothing beyond this demo company.
        uint256 agentKey = uint256(keccak256("aevm-demo-execution-key"));
        c.agent = vm.addr(agentKey);
        c.contractor = vm.addr(uint256(keccak256("aevm-demo-contractor")));

        c.treasury = address(c.factory.registry().treasuryOf(c.companyId));
        c.module = ExecutionModule(c.factory.registry().executionModuleOf(c.companyId));

        console2.log("token decimals", decimals);
        console2.log("companyId", c.companyId);
        console2.log("treasury", c.treasury);
        console2.log("executionModule", address(c.module));

        vm.startBroadcast(deployerKey);

        // 1. Fund the treasury from the deployer's own tUSD8 balance.
        uint256 balance = c.usd.balanceOf(c.controller);
        uint256 fund = balance < c.fundAmount ? balance : c.fundAmount;
        require(fund > 0, "deployer holds no tUSD8 to fund the treasury");
        c.usd.transfer(c.treasury, fund);
        c.fundAmount = fund;
        console2.log("funded treasury with", fund);

        // 2. Appoint the agent with its dedicated execution key.
        uint256 agentId = c.factory.agents().register(c.controller);
        c.factory.appointments().appoint(c.companyId, agentId, c.agent);

        // 3. Mandate: per-tx cap, plus daily/monthly headroom above the fund size.
        c.mandateId = _issueMandate(c);

        vm.stopBroadcast();

        // 4. The payment that must succeed. Broadcast from the AGENT's key.
        uint256 before = c.usd.balanceOf(c.treasury);
        _settle(c, agentKey, deployerKey, c.payAmount, true);
        _report(c, before);

        // 5. The over-cap payment, refused here in simulation. The shell replays it as a real
        //    transaction before revocation, then revokes and replays the second refusal.
        _settle(c, agentKey, deployerKey, c.blockAmount, false);

        console2.log("final treasury   ", c.usd.balanceOf(c.treasury));
        console2.log("final contractor ", c.usd.balanceOf(c.contractor));
    }

    function _issueMandate(Ctx memory c) internal returns (uint256 mandateId) {
        mandateId = c.factory.mandates().issue(
            c.companyId,
            address(c.usd),
            c.perTxCap,
            c.fundAmount,
            c.fundAmount,
            uint64(block.timestamp),
            uint64(block.timestamp + 30 days)
        );
    }

    function _report(Ctx memory c, uint256 before) internal view {
        console2.log("treasury before", before);
        console2.log("treasury after ", c.usd.balanceOf(c.treasury));
        console2.log("contractor     ", c.usd.balanceOf(c.contractor));
    }

    function _settle(Ctx memory c, uint256 agentKey, uint256 deployerKey, uint256 amount, bool shouldSucceed)
        internal
    {
        c.nonce += 1;
        bytes32 requestId = keccak256(abi.encodePacked("northstar", c.nonce));

        vm.startBroadcast(deployerKey);
        uint256 obligationId = c.factory.obligations().propose(c.companyId, requestId, c.contractor, address(c.usd), amount);
        c.factory.obligations().approve(obligationId);
        vm.stopBroadcast();

        PaymentApprovalLib.PaymentApproval memory approval = PaymentApprovalLib.PaymentApproval({
            companyId: c.companyId,
            controlVersion: c.factory.registry().controlVersion(c.companyId),
            treasury: c.treasury,
            requestId: requestId,
            obligationId: obligationId,
            recipient: c.contractor,
            asset: address(c.usd),
            amount: amount,
            category: bytes32(0),
            mandateId: c.mandateId,
            mandateVersion: c.factory.mandates().mandateOf(c.mandateId).version,
            nonce: c.nonce,
            deadline: block.timestamp + 1 hours
        });
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(deployerKey, c.module.approvalDigest(approval));
        bytes memory sig = abi.encodePacked(r, s, v);

        if (shouldSucceed) {
            // `vm.broadcast` covers exactly the next call, so it is never paired with stopBroadcast.
            vm.broadcast(agentKey);
            c.module.executePayment(approval, sig);
            console2.log("settled amount", amount);
        } else {
            vm.prank(c.agent);
            try c.module.executePayment(approval, sig) {
                console2.log("UNEXPECTED: refused payment settled", amount);
            } catch (bytes memory reason) {
                console2.log("refused as expected, selector:");
                console2.logBytes4(bytes4(reason));
            }
        }
    }
}
