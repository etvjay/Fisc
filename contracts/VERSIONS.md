# Pinned toolchain and dependencies

Everything below is vendored into `lib/`, so a clean clone builds with no network access.

| Component | Version | Provenance |
|---|---|---|
| Foundry (`forge`, `cast`, `anvil`) | 1.10.1 | commit `7c15a1dd0ca75f2b4d6d7961ac55aacbe5cf6378` |
| solc | 0.8.24 | pinned in `foundry.toml` |
| forge-std | pinned source copy | vendored from forge-std at project init |
| OpenZeppelin Contracts | v5.1.0 | commit `69c8def5f222ff96f2b5beff05dfba996368aa79` |
| EVM version | shanghai | `foundry.toml` (`evm_version`), gated by `script/check-opcodes.py` |

Install Foundry: `curl -L https://foundry.paradigm.xyz | bash && foundryup`
