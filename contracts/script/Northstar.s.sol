// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {SystemBootstrap} from "../src/libraries/SystemBootstrap.sol";
import {CompanyFactory} from "../src/CompanyFactory.sol";
import {CompanyTreasury} from "../src/CompanyTreasury.sol";
import {ExecutionModule} from "../src/ExecutionModule.sol";
import {PaymentApprovalLib} from "../src/libraries/PaymentApprovalLib.sol";
import {MockERC20} from "../test/mocks/MockERC20.sol";

/// @title Northstar
/// @notice Scripted walkthrough of the demo scenario against a local anvil chain.
/// @dev Mints a local tUSD8 stand-in, funds the treasury with 100, pays 15, blocks 30, revokes,
///      blocks again — printing the balance at each step. The assertions that prove each step live
///      in test/AcceptanceTest.t.sol; this script is the human-readable reproduction.
contract Northstar is Script {
    struct Context {
        CompanyFactory factory;
        ExecutionModule module;
        MockERC20 usd;
        address treasury;
        address controller;
        address agent;
        address contractor;
        uint256 companyId;
        uint256 mandateId;
        uint256 controllerKey;
        uint256 agentKey;
        uint256 nonce;
    }

    function run() external {
        Context memory c;
        c.controllerKey = vm.envUint("ANVIL_PRIVATE_KEY");
        c.controller = vm.addr(c.controllerKey);
        c.agentKey = uint256(keccak256("agent-execution-key"));
        c.agent = vm.addr(c.agentKey);
        c.contractor = vm.addr(uint256(keccak256("contractor")));

        vm.startBroadcast(c.controllerKey);

        c.factory = SystemBootstrap.deploy();
        address moduleAddr;
        (c.companyId,, c.treasury, moduleAddr) = c.factory.createCompany("Northstar Labs", c.controller);
        c.module = ExecutionModule(moduleAddr);

        c.usd = new MockERC20("tUSD8", "tUSD8", 6);
        c.usd.mint(c.treasury, 100e6);

        // The agent pays gas for its own settlements; fund it minimally.
        (bool funded,) = c.agent.call{value: 1 ether}("");
        require(funded, "fund agent");

        uint256 agentId = c.factory.agents().register(c.controller);
        c.factory.appointments().appoint(c.companyId, agentId, c.agent);
        c.mandateId = c.factory
            .mandates()
            .issue(
                c.companyId,
                address(c.usd),
                20e6,
                50e6,
                100e6,
                uint64(block.timestamp),
                uint64(block.timestamp + 30 days)
            );

        console2.log("funded treasury with 100 tUSD8. balance:", c.usd.balanceOf(c.treasury));

        _attempt(c, 15e6, true);
        console2.log(
            "after 15 payment. treasury:", c.usd.balanceOf(c.treasury), "contractor:", c.usd.balanceOf(c.contractor)
        );

        _attempt(c, 30e6, false);
        console2.log("30 payment refused. treasury still:", c.usd.balanceOf(c.treasury));

        c.factory.mandates().revoke(c.companyId);
        _attempt(c, 15e6, false);
        console2.log("payment after revocation refused. treasury still:", c.usd.balanceOf(c.treasury));

        vm.stopBroadcast();

        console2.log("EXPECTED treasury 85 / contractor 15");
        console2.log("ACTUAL   treasury", c.usd.balanceOf(c.treasury), "/ contractor", c.usd.balanceOf(c.contractor));
    }

    function _attempt(Context memory c, uint256 amount, bool shouldSucceed) internal {
        c.nonce += 1;
        bytes32 requestId = keccak256(abi.encodePacked("northstar", c.nonce));
        uint256 companyId = c.companyId;

        uint256 obligationId =
            c.factory.obligations().propose(companyId, requestId, c.contractor, address(c.usd), amount);
        c.factory.obligations().approve(obligationId);

        PaymentApprovalLib.PaymentApproval memory approval = PaymentApprovalLib.PaymentApproval({
            companyId: companyId,
            controlVersion: c.factory.registry().controlVersion(companyId),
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
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(c.controllerKey, c.module.approvalDigest(approval));
        bytes memory sig = abi.encodePacked(r, s, v);

        // A payment that should succeed is broadcast from AGENT's key, which is the whole point:
        // the agent holds the execution key, the controller only holds the signature.
        // A payment that should be refused is executed locally under the same prank instead of
        // broadcast, because a reverting broadcast would abort the script. The refusal is still
        // real enforcement against live chain state, and the assertion for it lives in the tests.
        vm.stopBroadcast();
        if (shouldSucceed) {
            vm.startBroadcast(c.agentKey);
            c.module.executePayment(approval, sig);
            vm.stopBroadcast();
        } else {
            vm.prank(c.agent);
            try c.module.executePayment(approval, sig) {
                console2.log("UNEXPECTED: payment should have been refused");
            } catch (bytes memory reason) {
                console2.log("refused as expected, revert data:", string(reason));
            }
        }
        vm.startBroadcast(c.controllerKey);
    }
}
