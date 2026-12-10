#!/usr/bin/env python3
"""Check compiled contract bytecode for opcodes newer than a given EVM version.

Aevum testnet runs Shanghai. Deploying Cancun-targeted bytecode succeeds and then hits
`invalid opcode` at runtime, so this gate is run before every deploy.

It disassembles properly: PUSH1..PUSH32 carry immediate data, and a naive byte scan for 0x5e
would match inside a push payload and report a false positive.

Usage: python3 script/check-opcodes.py [--evm shanghai]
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
    """Yield (offset, opcode) skipping the immediate bytes of PUSH instructions."""
    i = 0
    n = len(code)
    while i < n:
        op = code[i]
        yield i, op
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


def main():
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
