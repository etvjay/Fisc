// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {V4Live} from "../script/V4Live.s.sol";

/// @title V4LiveRpcParamsTest
/// @notice Pins the shape of the JSON-RPC parameter strings V4Live builds.
/// @dev A decimal quantity here is invisible on anvil and fatal on Aevum's node, which answers
///      `cannot unmarshal hex string without 0x prefix into ... *hexutil.Big`. That mistake cost a
///      live broadcast, so the shape is asserted rather than eyeballed.
contract V4LiveRpcParamsTest is Test {
    V4LiveHarness harness;

    function setUp() public {
        harness = new V4LiveHarness();
    }

    function test_estimateGasParams_emitsGasPriceAsHexQuantity() public view {
        uint256 gasPrice = 1_000_000_000; // 1 gwei, the value the live run used
        string memory params =
            harness.estimateGasParams(address(0x1111111111111111111111111111111111111111), address(0x2222222222222222222222222222222222222222), hex"deadbeef", gasPrice);

        bytes memory b = bytes(params);
        assertTrue(_contains(b, bytes('"gasPrice":"0x3b9aca00"')), "gasPrice must be a hex quantity");
        assertFalse(_contains(b, bytes('"gasPrice":"1000000000"')), "gasPrice must not be decimal");
        assertTrue(_contains(b, bytes('"from":"0x1111111111111111111111111111111111111111"')), "from address");
        assertTrue(_contains(b, bytes('"to":"0x2222222222222222222222222222222222222222"')), "to address");
    }

    function test_estimateGasParams_isValidJson() public view {
        string memory params = harness.estimateGasParams(address(0x1), address(0x2), hex"", 1 gwei);
        string memory gasPriceField = _extractGasPrice(params);
        // vm.parseJson reverts on malformed JSON, so reaching the assertion proves the shape parses.
        string memory parsed =
            vm.parseJsonString(string.concat("{\"gasPrice\":\"", gasPriceField, "\"}"), ".gasPrice");
        assertEq(parsed, "0x3b9aca00");
        assertEq(keccak256(bytes(parsed)), keccak256(bytes("0x3b9aca00")));
    }

    function test_hexQuantity_hasNoLeadingZeros() public view {
        assertEq(harness.hexQuantity(0), "0x0");
        assertEq(harness.hexQuantity(1), "0x1");
        assertEq(harness.hexQuantity(15), "0xf");
        assertEq(harness.hexQuantity(16), "0x10");
        assertEq(harness.hexQuantity(1_000_000_000), "0x3b9aca00");
        assertEq(harness.hexQuantity(type(uint256).max), "0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff");
    }

    function test_hexQuantity_isLowercaseHex() public view {
        string memory q = harness.hexQuantity(0xabcdef);
        assertEq(q, "0xabcdef");
        assertEq(keccak256(bytes(q)), keccak256(bytes(vm.toLowercase(q))));
    }

    function _extractGasPrice(string memory params) internal pure returns (string memory) {
        bytes memory b = bytes(params);
        bytes memory needle = bytes('"gasPrice":"');
        uint256 start;
        for (uint256 i = 0; i + needle.length <= b.length; ++i) {
            if (_matches(b, needle, i)) {
                start = i + needle.length;
                break;
            }
        }
        require(start != 0, "gasPrice field absent");
        uint256 end = start;
        while (b[end] != '"') ++end;
        bytes memory out = new bytes(end - start);
        for (uint256 i = 0; i < out.length; ++i) out[i] = b[start + i];
        return string(out);
    }

    function _quote(string memory s) internal pure returns (string memory) {
        return string.concat('"', s, '"');
    }

    function _contains(bytes memory haystack, bytes memory needle) internal pure returns (bool) {
        if (needle.length > haystack.length) return false;
        for (uint256 i = 0; i + needle.length <= haystack.length; ++i) {
            if (_matches(haystack, needle, i)) return true;
        }
        return false;
    }

    function _matches(bytes memory haystack, bytes memory needle, uint256 at) internal pure returns (bool) {
        for (uint256 j = 0; j < needle.length; ++j) {
            if (haystack[at + j] != needle[j]) return false;
        }
        return true;
    }
}

/// @dev Exposes the script's internal, pure helpers without running the scenario.
contract V4LiveHarness is V4Live {
    function estimateGasParams(address from, address to, bytes memory data, uint256 gasPriceWei)
        external
        pure
        returns (string memory)
    {
        return _estimateGasParams(from, to, data, gasPriceWei);
    }

    function hexQuantity(uint256 value) external pure returns (string memory) {
        return _hexQuantity(value);
    }
}
