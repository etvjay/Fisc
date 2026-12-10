// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";

/// @notice The published interface and the built contracts must agree, or the suite fails.
/// @dev `docs/INTERFACES.md` is the contract between four threads, and it is written by hand while
///      the ABI is generated. Three times in one day the hand-written section disagreed with the
///      build — a reordered `PaymentSettled`, and a governance event named for the implementation
///      that had already been renamed. Nothing failed, because a doc cannot fail a test.
///
///      This test makes it able to. It reads section 3a-ii of the document, parses every published
///      `event` declaration and the topic0 printed beneath it, then asserts two things for each:
///       1. keccak of the signature **as written in the doc** equals the topic0 printed beside it;
///       2. keccak of the signature **as compiled into `out/`** equals that same topic0.
///      Together those pin the document to the build rather than to itself.
///
///      A parser that silently finds nothing would pass vacuously, so the test also asserts it found
///      every event the document is expected to publish. A doc restructure that breaks the parse
///      fails loudly instead of quietly protecting nothing.
contract InterfacesDocTest is Test {
    string internal constant DOC = "../docs/INTERFACES.md";
    string internal constant SECTION_HEADING = "### 3a-ii.";

    /// @dev The compiled artifacts that can declare a published event. Kept as paths, not names,
    ///      because that is what `vm.readFile` needs.
    string[] internal artifacts;

    struct Published {
        string name;
        string signature;
        bytes32 topic0;
    }

    function setUp() public {
        artifacts.push("./out/ExecutionModule.sol/ExecutionModule.json");
        artifacts.push("./out/EvidenceRegistry.sol/EvidenceRegistry.json");
        artifacts.push("./out/FounderGovernance.sol/FounderGovernance.json");
    }

    /// @notice Every event published in docs/INTERFACES.md 3a-ii hashes to what the build emits.
    function test_published_events_match_the_compiled_abi() public {
        Published[] memory published = _publishedEvents();
        assertEq(published.length, 6, "expected six published events; the parser found another count");

        for (uint256 i = 0; i < published.length; ++i) {
            Published memory p = published[i];

            assertEq(
                keccak256(bytes(p.signature)),
                p.topic0,
                string.concat(p.name, ": the doc's own signature does not hash to the doc's topic0")
            );

            (string memory abiSignature, bool found) = _compiledSignature(p.name);
            assertTrue(found, string.concat(p.name, ": published in the doc but not declared in out/"));
            assertEq(
                keccak256(bytes(abiSignature)),
                p.topic0,
                string.concat(p.name, ": doc topic0 disagrees with the compiled ABI")
            );
        }
    }

    /// @notice The guard must not pass because it parsed nothing.
    function test_parser_actually_reads_the_document() public view {
        Published[] memory published = _publishedEvents();
        assertGt(published.length, 0, "parser found no events");

        bool sawSettlement;
        for (uint256 i = 0; i < published.length; ++i) {
            if (keccak256(bytes(published[i].name)) == keccak256("PaymentSettled")) sawSettlement = true;
        }
        assertTrue(sawSettlement, "PaymentSettled not parsed: the section format changed");
    }

    // --------------------------------------------------------------------- parsing

    function _publishedEvents() internal view returns (Published[] memory published) {
        string memory doc = vm.readFile(DOC);

        uint256 sectionStart = vm.indexOf(doc, SECTION_HEADING);
        require(sectionStart != type(uint256).max, "section 3a-ii missing from INTERFACES.md");

        string memory tail = _sliceFrom(doc, sectionStart);
        uint256 fenceEnd = vm.indexOf(tail, "```\n\n`EvidenceRecorded`");
        if (fenceEnd == type(uint256).max) fenceEnd = bytes(tail).length;
        string memory section = _slice(tail, 0, fenceEnd);

        string[] memory parts = vm.split(section, "event ");
        // parts[0] is the prose before the first declaration.
        Published[] memory found = new Published[](parts.length);
        uint256 n;

        for (uint256 i = 1; i < parts.length; ++i) {
            uint256 semi = vm.indexOf(parts[i], ";");
            if (semi == type(uint256).max) continue;

            string memory declaration = _slice(parts[i], 0, semi);
            string memory name = _slice(declaration, 0, vm.indexOf(declaration, "("));
            string memory params = _slice(declaration, vm.indexOf(declaration, "(") + 1, bytes(declaration).length);

            uint256 rest = vm.indexOf(parts[i], "topic0 0x");
            if (rest == type(uint256).max) continue;
            bytes32 topic0 = vm.parseBytes32(_slice(parts[i], rest + 7, rest + 7 + 66));

            found[n] = Published({name: vm.trim(name), signature: _canonical(name, params), topic0: topic0});
            ++n;
        }

        published = new Published[](n);
        for (uint256 i = 0; i < n; ++i) {
            published[i] = found[i];
        }
    }

    /// @dev "PaymentSettled" + " uint256 indexed companyId, address indexed from" -> "PaymentSettled(uint256,address)".
    function _canonical(string memory name, string memory params) internal pure returns (string memory) {
        string memory flat = vm.replace(vm.replace(vm.replace(params, "indexed ", ""), "\n", " "), "\t", " ");
        string[] memory pieces = vm.split(flat, ",");
        string memory types;
        for (uint256 i = 0; i < pieces.length; ++i) {
            string memory piece = vm.trim(pieces[i]);
            if (bytes(piece).length == 0) continue;
            string memory typeName = _slice(piece, 0, _firstSpace(piece));
            types = bytes(types).length == 0 ? typeName : string.concat(types, ",", typeName);
        }
        return string.concat(vm.trim(name), "(", types, ")");
    }

    function _firstSpace(string memory s) internal pure returns (uint256) {
        bytes memory b = bytes(s);
        for (uint256 i = 0; i < b.length; ++i) {
            if (b[i] == " " || b[i] == "\t" || b[i] == "\n" || b[i] == "\r") return i;
        }
        return b.length;
    }

    /// @dev Find `eventName(...)` in the compiled ABI and rebuild its canonical signature.
    function _compiledSignature(string memory eventName) internal view returns (string memory signature, bool found) {
        for (uint256 a = 0; a < artifacts.length; ++a) {
            string memory json = vm.readFile(artifacts[a]);
            for (uint256 i = 0; i < 128; ++i) {
                string memory base = string.concat(".abi[", vm.toString(i), "]");
                string memory kind;
                try vm.parseJsonString(json, string.concat(base, ".type")) returns (string memory t) {
                    kind = t;
                } catch {
                    break;
                }
                if (keccak256(bytes(kind)) != keccak256("event")) continue;

                string memory name;
                try vm.parseJsonString(json, string.concat(base, ".name")) returns (string memory nm) {
                    name = nm;
                } catch {
                    continue;
                }
                if (keccak256(bytes(name)) != keccak256(bytes(eventName))) continue;

                string memory types;
                for (uint256 j = 0; j < 32; ++j) {
                    string memory inputType;
                    try vm.parseJsonString(json, string.concat(base, ".inputs[", vm.toString(j), "].type")) returns (
                        string memory it
                    ) {
                        inputType = it;
                    } catch {
                        break;
                    }
                    types = bytes(types).length == 0 ? inputType : string.concat(types, ",", inputType);
                }
                return (string.concat(eventName, "(", types, ")"), true);
            }
        }
        return ("", false);
    }

    // ---------------------------------------------------------------------- strings

    function _sliceFrom(string memory s, uint256 from) internal pure returns (string memory) {
        return _slice(s, from, bytes(s).length);
    }

    function _slice(string memory s, uint256 from, uint256 to) internal pure returns (string memory) {
        bytes memory b = bytes(s);
        if (from >= b.length) return "";
        if (to > b.length) to = b.length;
        bytes memory out = new bytes(to - from);
        for (uint256 i = 0; i < out.length; ++i) {
            out[i] = b[from + i];
        }
        return string(out);
    }
}
