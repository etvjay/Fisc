// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";

import {FounderGovernance} from "../src/FounderGovernance.sol";
import {ThresholdController} from "../src/test/ThresholdController.sol";

/// @notice Phase two of company 6: the 2-of-3 controller shortens its own rotation timelock and
///         proposes a successor founder, so an owner key can take the company back out of the
///         contract. The successor then calls `acceptFounder` once the window matures (done with
///         `cast`, so that transaction is sent by the successor and not by this script).
/// @dev Both calls are controller-only and authorised by two of three owners through the same
///      threshold path the settlement used.
contract ThresholdRotate is Script {
    function run() external {
        uint256 deployerPk = vm.envUint("DEPLOYER_PK");
        uint256[3] memory owners = [vm.envUint("OWNER1_PK"), vm.envUint("OWNER2_PK"), vm.envUint("OWNER3_PK")];
        address controller = vm.envAddress("CONTROLLER");
        uint256 companyId = vm.envUint("COMPANY_ID");
        address successor = vm.envAddress("SUCCESSOR");
        uint256 nonce = vm.envUint("EXEC_NONCE_START");

        FounderGovernance governance = FounderGovernance(vm.envAddress("GOVERNANCE"));

        vm.startBroadcast(deployerPk);

        _exec(
            ThresholdController(controller),
            address(governance),
            abi.encodeWithSignature("setRotationTimelock(uint256,uint64,uint64)", companyId, uint64(60), uint64(3600)),
            owners,
            nonce++
        );
        _exec(
            ThresholdController(controller),
            address(governance),
            abi.encodeWithSignature("proposeFounder(uint256,address)", companyId, successor),
            owners,
            nonce++
        );

        (uint64 readyAt,) = _readyAt(governance, companyId);
        console2.log("READY_AT", readyAt);
        console2.log("PENDING_FOUNDER", governance.pendingFounderOf(companyId));

        vm.stopBroadcast();
    }

    function _readyAt(FounderGovernance governance, uint256 companyId) private view returns (uint64, uint64) {
        FounderGovernance.Proposal memory p = governance.pendingTransferOf(companyId);
        return (p.readyAt, p.expiresAt);
    }

    function _exec(
        ThresholdController controller,
        address target,
        bytes memory data,
        uint256[3] memory owners,
        uint256 nonce
    ) private {
        bytes32 digest = controller.executeDigest(target, 0, data, nonce);
        (uint8 v1, bytes32 r1, bytes32 s1) = vm.sign(owners[0], digest);
        (uint8 v2, bytes32 r2, bytes32 s2) = vm.sign(owners[1], digest);
        controller.execute(target, 0, data, nonce, abi.encodePacked(r1, s1, v1, r2, s2, v2));
    }
}
