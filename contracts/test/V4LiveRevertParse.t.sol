// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {V4Live} from "../script/V4Live.s.sol";

/// @title V4LiveRevertParseTest
/// @notice Pins `_selectorOf` against the shapes a real node sends.
/// @dev A live refusal was misread as `0x00000000` because the node's message was truncated after
///      the selector. That made a correct gate look broken, so the exact text is a test fixture now.
contract V4LiveRevertParseTest is Test {
    V4LiveRevertHarness harness;

    /// @dev The selector of AcquisitionNomineeMismatch(uint256,address,address), read with
    ///      `cast sig`. The gate that refused the rogue nominee emits exactly this.
    bytes4 internal constant NOMINEE_MISMATCH = 0x12a9cdd6;

    function setUp() public {
        harness = new V4LiveRevertHarness();
    }

    function test_parsesTruncatedCustomError_withoutClosingQuote() public view {
        // Verbatim shape of what the node returned on the live run: no closing quote, cut mid-hex.
        string memory text = 'execution reverted: custom error 0x12a9cdd6...8f3090';
        assertEq(harness.selectorOf(text), NOMINEE_MISMATCH);
    }

    function test_parsesTruncatedCustomError_cutImmediatelyAfterSelector() public view {
        string memory text = "custom error 0x12a9cdd6";
        assertEq(harness.selectorOf(text), NOMINEE_MISMATCH);
    }

    function test_parsesFullCustomErrorWithData() public view {
        string memory text =
            'execution reverted: custom error 0x12a9cdd6, data: "0x12a9cdd60000000000000000000000000000000000000000000000000000000000000020"';
        assertEq(harness.selectorOf(text), NOMINEE_MISMATCH);
    }

    function test_parsesDataFieldWhenPhraseIsAbsent() public view {
        string memory text = 'execution reverted, data: "0x12a9cdd600000000"';
        assertEq(harness.selectorOf(text), NOMINEE_MISMATCH);
    }

    function test_parsesTheNodesJsonErrorBody() public view {
        // Verbatim shape of Aevum's answer, read with curl during this run: the payload is a JSON
        // object whose `data` field leads with the selector. Note `"data":"0x` has no space.
        string memory text =
            '{"jsonrpc":"2.0","id":1,"error":{"code":3,"message":"execution reverted","data":"0x12a9cdd600000000000000000000000000000000000000000000000000000000000000010000000000000000000000008f30901f64249d3d754451da1d3a0627a318844e"}}';
        assertEq(harness.selectorOf(text), NOMINEE_MISMATCH);
    }

    function test_parsesTheNodesJsonErrorBody_truncatedAfterTheSelector() public view {
        // The same body cut short, which is what the failing run captured.
        string memory text = '{"jsonrpc":"2.0","id":1,"error":{"code":3,"message":"execution reverted","data":"0x12a9cdd60000000000000000000000000000';
        assertEq(harness.selectorOf(text), NOMINEE_MISMATCH);
    }

    function test_prefersCustomErrorWhenPhrasePresent() public view {
        // A hex token appears before the phrase; the phrase must win.
        string memory text = "revert 0xdeadbeef then custom error 0x12a9cdd6";
        assertEq(harness.selectorOf(text), NOMINEE_MISMATCH);
    }

    function test_returnsZeroOnlyWhenNoHexPayload() public view {
        assertEq(harness.selectorOf("execution reverted"), bytes4(0));
        assertEq(harness.selectorOf("custom error 0x12a9"), bytes4(0)); // fewer than 8 digits
        assertEq(harness.selectorOf(""), bytes4(0));
    }

    function test_doesNotTreatShortHexAsSelector() public view {
        // "0x1" and odd-length fragments must not be read as eight digits.
        assertEq(harness.selectorOf("value 0x1 and 0xab"), bytes4(0));
    }
}

/// @dev Exposes the script's pure parser without running the scenario.
contract V4LiveRevertHarness is V4Live {
    function selectorOf(string memory reason) external pure returns (bytes4) {
        return _selectorOf(reason);
    }
}
