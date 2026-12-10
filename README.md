# Fisc

**The model proposes, the contract decides.**

An AI CFO that pays a company's contractors from an onchain treasury — and cannot exceed the spending
caps the company set, or spend at all once its mandate is revoked.

**Live console:** [web/index.html](web/index.html) — reads the chain in your browser, no build, no key.

Full documentation: [docs/README.md](docs/README.md) · Threat model: [docs/SECURITY.md](docs/SECURITY.md) ·
Demo script: [docs/DEMO.md](docs/DEMO.md) · Submission checklist: [docs/SUBMISSION.md](docs/SUBMISSION.md) ·
Demo video: [docs/fisc-demo.mp4](docs/fisc-demo.mp4)

## Live on QDay Aevum testnet (chain 44005)

| contract | address |
|---|---|
| CompanyFactory | `0x92AdB0a7a3914b9e659d32b476025d98057Ef758` |
| CompanyNFT | `0x913b7530Cd1aC27E2A3046572762476CeE4347A5` |
| CompanyRegistry | `0xd16813c2E6fdd4b8d068123ad580C2125171dDE7` |
| AgentIdentity | `0xB1729B2d4e1feCDfde616ffD0a02F83932B86744` |
| AppointmentRegistry | `0x665AA37f188674bF8238b3a9399c9702a1174C2C` |
| MandateRegistry | `0x4ea8f85094764a5a0460aC08BB7d1EA5ce05754a` |
| ObligationManager | `0xd6e1d62389d7599f3B54fE6A2B0EC9F694e6ce3e` |
| ExecutionModule | `0xBe87768E818EF642A615150FD2f5D6F64b2a3f2e` |
| CompanyTreasury | `0x830efE27a5ebF614de6E189e448cF60712A955EE` |

All nine verified (`solc 0.8.24+commit.e11b9ed9`) on
[explorer-test.qday.info](https://explorer-test.qday.info). Machine-readable in
[deployments/aevum-testnet.json](deployments/aevum-testnet.json).

**Onchain evidence — real transactions, not simulations:**

| step | tx | status |
|---|---|---|
| settle 1.0 tUSD8 | [`0xabdb48d2…`](https://explorer-test.qday.info/tx/0xabdb48d28dfc81e0e112778157f6de5a2ac7aecb736c31902f871c5c8bfb3eda) | **1** |
| refuse — signed by the controller, not the agent | [`0x3b0f2758…`](https://explorer-test.qday.info/tx/0x3b0f27588e26c3f7aaf8fe935020e27284162c4410b1241c261623d24736cea4) | **0** |
| revoke mandate | [`0x0cff62f2…`](https://explorer-test.qday.info/tx/0x0cff62f2c32ad9f72c4bdd7e71f7803f0faf71793ae8e3dc1674f221cb55b5b5) | 1 |
| refuse — same cause, after revoke | [`0x7d101805…`](https://explorer-test.qday.info/tx/0x7d101805402746163a006ff1e556b0a452408f5146972cc0efb91f1120b926e8) | **0** |

A refusal is a mined transaction with `status 0`. Anyone can look it up.

**What these two refusals actually prove, precisely.** Both revert with
`NotAppointedExecutionKey(1, 0x001c53…6BEd)` — they were submitted by the **controller**, and the controller
is not the appointed execution key, so the contract rejected them at the caller check, before reaching the
cap or the revocation. That is a real refusal and a real authorisation boundary, but it is **not** the cap
firing and **not** the revocation firing. The cap refusal and the post-revocation refusal are proven by the
test suite (`AcceptanceTest`, `CapFuzz`) and by the offline demo; they have not been reproduced as live
transactions. Do not read these hashes as cap evidence.

## Repository layout

```
contracts/     Foundry contracts — 89 tests, 8 suites, 5 invariants
cfo-runtime/   Context → LLM intents → deterministic policy engine → executor — 136 tests
web/           Single-screen operator console
docs/          README, SECURITY, DEMO, SUBMISSION
deployments/   Aevum testnet addresses and evidence hashes
```

## Run it

```bash
cd contracts && forge test                      # 89 tests
cd cfo-runtime && pnpm install && pnpm verify   # 136 tests
cd cfo-runtime && pnpm demo                     # the full Northstar scenario, offline
```

MIT licensed. Built for the Aevum Builder Challenge #1.
