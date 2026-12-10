#!/usr/bin/env python3
"""Check compiled contract bytecode for opcodes newer than a given EVM version.

Aevum testnet runs Shanghai. Deploying Cancun-targeted bytecode succeeds and then hits
`invalid opcode` at runtime, so this gate is run before every deploy.

It disassembles properly: PUSH1..PUSH32 carry immediate data, and a naive byte scan for 0x5e
would match inside a push payload and report a false positive.

Usage: python3 script/check-opcodes.py [--selftest]
Exit code 0 = clean, 1 = found a forbidden opcode.
"""
import json
import pathlib
import sys

# Opcodes introduced after Shanghai, by the fork that introduced them.
POST_SHANGHAI = {
    0x5C: ("TLOAD", "cancun"),
    0x5D: ("TSTORE", "cancun"),
    0x5E: ("MCOPY", "cancun"),
    0x49: ("BLOBHASH", "cancun"),
    0x4A: ("BLOBBASEFEE", "cancun"),
}


def disassemble(code: bytes):
    """Yield (offset, opcode) skipping PUSH immediates and unreachable data regions.

    Solidity appends constant data after the last function and terminates the code before it with
    INVALID (0xfe). A linear sweep then reads that data as instructions and reports opcodes that
    never execute.

    The rule here is the control-flow one rather than a heuristic: execution can only enter an
    instruction by falling through from the previous one, or by a jump, and a jump may only target a
    JUMPDEST (0x5b). After an INVALID nothing falls through, so the region becomes reachable again
    only at the next JUMPDEST. Everything between an INVALID and the next JUMPDEST is therefore data,
    and skipping it cannot hide a real opcode, because every real entry point is a JUMPDEST.
    """
    i = 0
    n = len(code)
    reachable = True
    while i < n:
        op = code[i]
        if reachable:
            yield i, op
        if op == 0x5B:  # JUMPDEST: a jump may land here, so code is reachable again
            reachable = True
        elif op == 0xFE:  # INVALID: nothing falls through
            reachable = False
        if 0x60 <= op <= 0x7F:  # PUSH1..PUSH32
            i += op - 0x5F + 1
        else:
            i += 1


def strip_metadata(code: bytes) -> bytes:
    """Remove the trailing CBOR metadata blob.

    Solidity appends a CBOR blob whose length is encoded in the final two bytes. Scanning it for
    opcodes produces false positives, because it is data (a hash, a compiler version) not code.
    """
    if len(code) < 4:
        return code
    meta_len = int.from_bytes(code[-2:], "big")
    end = len(code) - 2 - meta_len
    if 0 <= end <= len(code):
        return code[:end]
    return code


def check(path: pathlib.Path):
    artifact = json.loads(path.read_text())
    findings = []
    # Only runtime bytecode ('deployedBytecode') executes on chain. Creation bytecode embeds
    # child-contract creation code as data, so scanning it yields false positives.
    for key in ("deployedBytecode",):
        obj = artifact.get(key, {}).get("object", "")
        if not obj or obj == "0x":
            continue
        code = strip_metadata(bytes.fromhex(obj.removeprefix("0x")))
        for offset, op in disassemble(code):
            if op in POST_SHANGHAI:
                name, fork = POST_SHANGHAI[op]
                findings.append(f"{path.stem}.{key} +{offset:#06x}: {name} ({fork}+)")
    return findings


def selftest() -> int:
    """Prove the disassembler both ways: it must catch real opcodes and ignore data.

    Without this, a change to `disassemble` that silences a warning would also silence the gate.
    """
    cases = [
        ("MCOPY in reachable code", bytes([0x5B, 0x60, 0x01, 0x5E, 0x00]), True),
        ("TSTORE after a JUMPDEST", bytes([0x5B, 0x5D, 0x00]), True),
        ("MCOPY inside a PUSH immediate", bytes([0x5B, 0x62, 0x5E, 0x5C, 0x5D, 0x00]), False),
        ("TLOAD in a data tail after INVALID", bytes([0x5B, 0x56, 0xFE, 0x5C, 0x5E]), False),
        ("TLOAD after INVALID, after a new JUMPDEST", bytes([0x5B, 0x56, 0xFE, 0x12, 0x5B, 0x5C]), True),
    ]
    failures = 0
    for name, code, expect_hit in cases:
        found = [op for _, op in disassemble(code) if op in POST_SHANGHAI]
        good = bool(found) == expect_hit
        print(f"  [{'ok' if good else 'WRONG'}] {name}: {len(found)} hit(s)")
        failures += 0 if good else 1
    print("selftest PASS" if failures == 0 else "selftest FAIL")
    return 0 if failures == 0 else 1


def main():
    if "--selftest" in sys.argv:
        return selftest()

    root = pathlib.Path(__file__).resolve().parent.parent
    out = root / "out"
    if not out.exists():
        print("out/ missing — run `forge build` first", file=sys.stderr)
        return 1

    # Only artifacts that can be deployed to the chain. Test and script contracts (and forge-std's
    # own harness inside them) never reach the network, and their runtime bytecode embeds data that
    # is not executed.
    deployable = [
        "CompanyFactory", "CompanyNFT", "CompanyRegistry", "CompanyTreasury", "ExecutionModule",
        "AgentIdentity", "AppointmentRegistry", "MandateRegistry", "ObligationManager",
        "FounderGovernance", "ParticipationRegistry", "EvidenceRegistry", "ParticipantRegistry",
        "AcquisitionManager",
    ]
    total, bad = 0, []
    for artifact in sorted(out.rglob("*.json")):
        if artifact.parent.name == "build-info" or artifact.stem not in deployable:
            continue
        try:
            findings = check(artifact)
        except (json.JSONDecodeError, ValueError):
            continue
        total += 1
        bad.extend(findings)

    if bad:
        print(f"FAIL: {len(bad)} post-Shanghai opcode(s) across {total} artifacts:")
        for b in bad:
            print("  " + b)
        return 1

    print(f"OK: {total} artifacts contain no post-Shanghai opcodes")
    return 0


if __name__ == "__main__":
    sys.exit(main())
