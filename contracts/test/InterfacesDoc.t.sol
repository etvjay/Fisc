// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";

/// @notice The published interface and the built contracts must agree, or the suite fails.
/// @dev `docs/INTERFACES.md` is the contract between four threads, and it is written by hand while
///      the ABI is generated. Three times in one day the hand-written section disagreed with the
///      build — a reordered `PaymentSettled`, and a governance event named for the implementation
///      that had already been renamed. Nothing failed, because a doc cannot fail a test.
///
///      This test makes it able to. It reads sections 3a-ii and 3a-iii of the document, parses every published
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
    string internal constant V3_SECTION_HEADING = "### 3a-iii.";
    string internal constant V3_SECTION_END = "## 9.0 What does not change";
    string internal constant V4_SECTION_HEADING = "### 3a-iv.";
    string internal constant V4_SECTION_END = "<!-- end of v4 events -->";
    /// @dev The acquisition section is the last one in the document, so its end marker is a heading
    ///      that does not exist and the parser falls back to end-of-file.
    string internal constant ACQ_SECTION_HEADING = "## 9.12 `AcquisitionManager`";
    string internal constant ACQ_SECTION_END = "## 10.";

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
        artifacts.push("./out/ObligationManager.sol/ObligationManager.json");
        artifacts.push("./out/ParticipantRegistry.sol/ParticipantRegistry.json");
        artifacts.push("./out/AppointmentRegistry.sol/AppointmentRegistry.json");
        artifacts.push("./out/CompanyRegistry.sol/CompanyRegistry.json");
        artifacts.push("./out/MandateRegistry.sol/MandateRegistry.json");
        artifacts.push("./out/AcquisitionManager.sol/AcquisitionManager.json");
    }

    struct Compiled {
        bytes32 nameHash;
        string signature;
    }

    /// @notice Every event published in docs/INTERFACES.md 3a-ii hashes to what the build emits.
    function test_published_events_match_the_compiled_abi() public {
        Published[] memory published = _publishedEvents();
        // Parsed once for the whole test. Re-reading eight artifacts for each of nineteen events
        // exhausted the block gas limit, which is a failure of this guard rather than a verdict on it.
        Compiled[] memory compiled = _allCompiled();
        // Six v2 signatures, ten v3 ones, three from the authority layer (governance version, agent
        // implementation version, rotation timelock), five from the settlement layer, and thirteen
        // from the acquisition section plus its two governance-side markers. A silent drop in any
        // section fails here.
        assertEq(published.length, 37, "expected thirty-seven published events; the parser found another count");

        for (uint256 i = 0; i < published.length; ++i) {
            Published memory p = published[i];

            assertEq(
                keccak256(bytes(p.signature)),
                p.topic0,
                string.concat(p.name, ": the doc's own signature does not hash to the doc's topic0")
            );

            (string memory abiSignature, bool found) = _compiledSignature(compiled, p.name);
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

        string memory v2Section = _section(doc, SECTION_HEADING, "```\n\n`EvidenceRecorded`");
        string memory v3Section = _section(doc, V3_SECTION_HEADING, V3_SECTION_END);
        string memory v4Section = _section(doc, V4_SECTION_HEADING, V4_SECTION_END);
        string memory acqSection = _section(doc, ACQ_SECTION_HEADING, ACQ_SECTION_END);
        string memory section =
            string.concat(v2Section, "event ", v3Section, "event ", v4Section, "event ", acqSection);

        string[] memory parts = vm.split(section, "event ");
        // parts[0] is the prose before the first declaration.
        Published[] memory found = new Published[](parts.length);
        uint256 n;

        for (uint256 i = 1; i < parts.length; ++i) {
            uint256 semi = vm.indexOf(parts[i], ";");
            if (semi == type(uint256).max) continue;

            string memory declaration = _slice(parts[i], 0, semi);
            // Prose that follows a fragment of the word "event" has no parameter list and no topic0;
            // skipping it keeps a paragraph from turning into a parse failure.
            uint256 open = vm.indexOf(declaration, "(");
            if (open == type(uint256).max) continue;
            string memory name = _slice(declaration, 0, open);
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

    /// @dev Slice one fenced section, from its heading to `end` (or the end of the document).
    function _section(string memory doc, string memory heading, string memory end)
        internal
        view
        returns (string memory)
    {
        uint256 start = vm.indexOf(doc, heading);
        require(start != type(uint256).max, "a published section is missing from INTERFACES.md");
        string memory tail = _sliceFrom(doc, start);
        uint256 stop = vm.indexOf(tail, end);
        if (stop == type(uint256).max) stop = bytes(tail).length;
        return _slice(tail, 0, stop);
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

    /// @dev Every event declared by any artifact, with its canonical signature, in artifact order.
    function _allCompiled() internal view returns (Compiled[] memory compiled) {
        Compiled[] memory found = new Compiled[](artifacts.length * 128);
        uint256 n;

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

                found[n] = Compiled({nameHash: keccak256(bytes(name)), signature: _typesOf(json, base, name)});
                ++n;
            }
        }

        compiled = new Compiled[](n);
        for (uint256 i = 0; i < n; ++i) {
            compiled[i] = found[i];
        }
    }

    /// @dev Rebuild `eventName(type,type,...)` from the argument types of one ABI entry.
    function _typesOf(string memory json, string memory base, string memory eventName)
        internal
        view
        returns (string memory)
    {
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
        return string.concat(eventName, "(", types, ")");
    }

    /// @dev Find `eventName(...)` in the compiled set.
    function _compiledSignature(Compiled[] memory compiled, string memory eventName)
        internal
        pure
        returns (string memory signature, bool found)
    {
        bytes32 nameHash = keccak256(bytes(eventName));
        for (uint256 i = 0; i < compiled.length; ++i) {
            if (compiled[i].nameHash == nameHash) return (compiled[i].signature, true);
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
