// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BaseTest} from "./base/BaseTest.sol";
import {PaymentApprovalLib} from "../src/libraries/PaymentApprovalLib.sol";

/// @notice Guards the frozen identifiers. A change here is a breaking change for every client that
///         signs an approval or reads a settlement event, so it must be a deliberate act.
contract MetaTest is BaseTest {
    /// @dev The canonical type string, written literally. If someone edits the struct in
    ///      PaymentApprovalLib without meaning to break clients, this test fails first.
    string internal constant CANONICAL = "PaymentApproval(uint256 companyId,address treasury,uint256 obligationId,"
        "bytes32 requestId,address recipient,address asset,uint256 amount,bytes32 category,uint256 mandateId,"
        "uint256 mandateVersion,uint256 controlVersion,uint256 nonce,uint256 deadline)";

    function test_payment_approval_typehash_is_frozen() public pure {
        assertEq(PaymentApprovalLib.PAYMENT_APPROVAL_TYPEHASH, keccak256(bytes(CANONICAL)));
    }

    function test_eip712_domain_name_and_version_are_frozen() public {
        // Recover the domain by round-tripping a signature.
        uint256 id = _obligationA(_requestId("meta"), contractor, 1e6);
        PaymentApprovalLib.PaymentApproval memory approval = _approvalA(id, _requestId("meta"), contractor, 1e6);

        bytes32 expectedSeparator = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("ProgrammableCompanyOS"),
                keccak256("1"),
                block.chainid,
                address(moduleA)
            )
        );
        assertEq(moduleA.domainSeparator(), expectedSeparator);
    }

    function test_northstar_constants_match_the_demo_script() public view {
        // The demo brief: 20 per-tx cap, 100 funded, 15 paid, 30 blocked.
        assertEq(PER_TX_CAP, 20e6);
        assertEq(usd.balanceOf(address(treasuryA)), 100e6);
    }
}
