// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {CompanyFactory} from "../src/CompanyFactory.sol";
import {CompanyRegistry} from "../src/CompanyRegistry.sol";
import {AgentIdentity} from "../src/AgentIdentity.sol";
import {MandateRegistry} from "../src/MandateRegistry.sol";
import {ObligationManager} from "../src/ObligationManager.sol";
import {ThresholdController} from "../src/test/ThresholdController.sol";

/// @notice Phase one of company 6 on Aevum testnet (44005): a company created with a 2-of-3 contract
///         controller from birth, its execution agent appointed and its mandate issued through the
///         controller's own threshold path, its treasury funded, and one obligation proposed and
///         approved — every controller-only call authorised by two of three owners.
/// @dev The settlement itself is signed with `cast` so the 1-of-3 refusal and the 2-of-3 success are
///      separate, individually inspectable transactions. Keys come from the environment and are
///      never logged. Every address this prints is re-read from chain afterwards: on this node the
///      broadcast log is not evidence.
contract ThresholdLive is Script {
    address internal constant FACTORY = 0x7C625782C3e722594CFE22Aade17DEbD94273Da8;
    address internal constant REGISTRY = 0x00f84DBC83D072f1E2B9BBe5d46A0Cadb2bbB177;
    address internal constant AGENTS = 0xd9D96e569ddAe812ADCdbF3Ab6912A9258cB58d7;
    address internal constant APPOINTMENTS = 0xe21A2616fed22183ab6b9224dBF06De39f9B9f68;
    address internal constant MANDATES = 0xD0f2719f40cc516Da692606B2A3f46f4fC8E5963;
    address internal constant OBLIGATIONS = 0x9217a8d8bfeB9f9Cc6959BA9CDce28366B1e4f0f;
    address internal constant TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;

    string internal constant COMPANY_NAME = "Kestrel Vault Co";
    uint256 internal constant PAYMENT = 50_000; // 0.05 tUSD8
    uint256 internal constant TREASURY_FUNDING = 100_000; // 0.10 tUSD8

    uint256 internal execNonce = 1;

    function run() external {
        uint256 deployerPk = vm.envUint("DEPLOYER_PK");
        uint256 agentPk = vm.envUint("AGENT_PK");
        uint256[3] memory owners = [vm.envUint("OWNER1_PK"), vm.envUint("OWNER2_PK"), vm.envUint("OWNER3_PK")];
        address recipient = vm.envAddress("RECIPIENT");

        vm.startBroadcast(deployerPk);

        ThresholdController controller =
            new ThresholdController([vm.addr(owners[0]), vm.addr(owners[1]), vm.addr(owners[2])], 2);
        console2.log("CONTROLLER", address(controller));

        (uint256 companyId, uint256 tokenId, address treasury, address module) =
            CompanyFactory(FACTORY).createCompany(COMPANY_NAME, address(controller));
        console2.log("COMPANY_ID", companyId);
        console2.log("TOKEN_ID", tokenId);
        console2.log("TREASURY", treasury);
        console2.log("MODULE", module);

        uint256 agentId = AgentIdentity(AGENTS).register(vm.addr(deployerPk));
        console2.log("AGENT_ID", agentId);

        _exec(
            controller,
            APPOINTMENTS,
            abi.encodeWithSignature("appoint(uint256,uint256,address)", companyId, agentId, vm.addr(agentPk)),
            owners
        );
        _exec(
            controller,
            MANDATES,
            abi.encodeWithSignature(
                "issue(uint256,address,uint256,uint256,uint256,uint256,uint256,uint64,uint64)",
                companyId,
                TUSD8,
                500_000,
                2_000_000,
                5_000_000,
                0,
                500_000,
                uint64(block.timestamp),
                uint64(block.timestamp + 30 days)
            ),
            owners
        );
        uint256 mandateId = MandateRegistry(MANDATES).currentMandateId(companyId);
        console2.log("MANDATE_ID", mandateId);

        require(IERC20(TUSD8).transfer(treasury, TREASURY_FUNDING), "funding transfer failed");

        bytes32 requestId = keccak256("kestrel-vault-co/po-0001");
        uint256 obligationId = abi.decode(
            _exec(
                controller,
                OBLIGATIONS,
                abi.encodeWithSignature(
                    "propose(uint256,bytes32,address,address,uint256,bytes32)",
                    companyId,
                    requestId,
                    recipient,
                    TUSD8,
                    PAYMENT,
                    keccak256("compensation")
                ),
                owners
            ),
            (uint256)
        );
        _exec(controller, OBLIGATIONS, abi.encodeWithSignature("approve(uint256)", obligationId), owners);
        console2.log("OBLIGATION_ID", obligationId);
        console2.logBytes32(requestId);
        console2.log("CONTROL_VERSION", CompanyRegistry(REGISTRY).controlVersion(companyId));
        console2.log("MANDATE_VERSION", MandateRegistry(MANDATES).mandateOf(mandateId).version);
        console2.log("RECIPIENT", recipient);
        console2.log("PAYMENT", PAYMENT);

        vm.stopBroadcast();
    }

    function _exec(ThresholdController controller, address target, bytes memory data, uint256[3] memory owners)
        private
        returns (bytes memory)
    {
        uint256 nonce = execNonce++;
        bytes32 digest = controller.executeDigest(target, 0, data, nonce);
        (uint8 v1, bytes32 r1, bytes32 s1) = vm.sign(owners[0], digest);
        (uint8 v2, bytes32 r2, bytes32 s2) = vm.sign(owners[1], digest);
        return controller.execute(target, 0, data, nonce, abi.encodePacked(r1, s1, v1, r2, s2, v2));
    }
}
