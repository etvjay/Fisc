# Submission checklist — Programmable Company OS with an AI CFO

Fisc is a Programmable Company OS: a company that exists onchain as a soulbound identity carrying a
permanent id and a manifest of the contracts that are the company, run by an AI CFO that pays what the
company owes inside a mandate it cannot widen. The challenge asks for one complete stablecoin payment
flow on Aevum Testnet, and that flow is the proof this submission rests on — the agent settles a real
obligation, an over-cap payment is refused by the contract, and revoking the mandate stops the agent
for good.

The OS is deployed around that flow on Aevum 44005, not only described: governance and governed
acquisition, recurring schedules, partial settlement, multi-asset mandates, participant and
participation registries, an evidence registry, EIP-1271 controllers and timelocked founder rotation.
This file maps each requirement and each judging criterion to the artefact that satisfies it, and
states plainly which ones are not satisfied yet.

Every row marked **done** has a command, a test name, or a transaction you can run yourself. Rows
marked **pending** say what fills them and who must act.

---

## The four required deliverables

| # | Requirement (challenge wording) | Status | Evidence |
|---|---|---|---|
| 1 | **Open-source codebase** — a public GitHub repository with clean, readable code | **Done** | Public at [`github.com/etvjay/Fisc`](https://github.com/etvjay/Fisc); the tree builds from a clean clone and every command in [START_HERE.md](START_HERE.md) runs without keys or network. Merged pull requests, each with its diff and review on the PR. MIT licensed — [LICENSE](../LICENSE) — with third-party attribution in [NOTICE](../NOTICE). |
| 2 | **Aevum blockchain integration** — evidence the app uses QDay infrastructure | **Done** | Twelve contracts deployed on Aevum testnet 44005 as the v4 set, plus three earlier sets still live as exhibits. Chain facts are read live: `eth_chainId` → `44005`, gas ~1 gwei, `cdk-erigon/2.0-qday-v2.61.19-validium`, `tUSD8.decimals()` → `6`, `registry.companyCount()` → `8` (companies 1–6 the v4 record, 7 halted, 8 the `tFISC` spec-scale run), `governance.acquisition()` → the manager the gate consults. Addresses in [README § v4 is live](../README.md#v4-is-live-on-aevum-testnet). |
| 3 | **Live deployment** — a working demo, prototype interface, or packaged Docker image | **Done** | The v4 scenario ran on chain on 2026-12-10: a 0.20 tUSD8 obligation settled in four 0.05 slices (`remainingOf(1)` → `0`, treasury empty), an acquisition completed (controller moved to the acquirer), a recovery rotation moved company 2's controller, and a nominee the approval did not name was **mined with status 0**, reverting `AcquisitionNomineeMismatch`. Hashes and blocks in [`deployments/aevum-testnet-v4.json`](../deployments/aevum-testnet-v4.json) and the [README](../README.md#what-the-v4-run-did). The v1 refusal table is kept too, because a revocation needs a halted company. |
| 4 | **Project documentation** — problem, architecture, core workflows, technologies | **Done** | [README.md](../README.md) — problem, mermaid trust-boundary diagram, environment table, copy-paste repro, per-technology integration, known constraints, roadmap. [SECURITY.md](../SECURITY.md) — threat model. [docs/DEMO.md](DEMO.md) — the recording script. This file. |

## Eligibility

| Rule | State |
|---|---|
| Code written during the build window (Nov 16 – Dec 11) | Yes. Built 2026-12-10. |
| Smart contracts run on Aevum Testnet with test tokens only | Yes. Twelve v4 modules on Aevum 44005 plus the earlier sets; every tUSD8 in them came from the faucet and none of it is money. |
| Permissive licence (MIT or Apache 2.0) | MIT — [LICENSE](../LICENSE). |
| Open-source work credited, dependencies listed with licences | [NOTICE](../NOTICE), and [contracts/VERSIONS.md](../contracts/VERSIONS.md) pins every dependency at a commit. |
| Submissions close **2026-12-11 08:00 UTC** | Deadline confirmed against the submission page. |
| A team member attends the live demo on **Dec 15, 06:00 UTC** | A pre-recorded video cannot substitute. Someone must be on the call. |

---

## Judging criteria

Scored out of 100 across seven criteria. Each row below says what the criterion rewards, where the
evidence is, and where the submission is honestly weak.

### 1. User experience and presentation — 15 points

**Where.** The operator console (separate `web/` package) renders a denial as a sentence with the
numbers in it, not an error code: *"30 tUSD8 exceeds the 20 tUSD8 per-transaction cap"*. The
[README's denial section](../README.md#what-a-denial-looks-like) shows the same text the console
shows, because both come from the policy engine.

**Honest weakness.** The seven console screens read chain state and compute the same verdicts the
runtime applies; the wallet layer can sign a create-company or appoint-an-agent transaction, but no
screen signs a payment. The strongest version of this criterion would be a console that submits
settlements — that needs a controller key in the browser, which this design refuses to do.

### 2. A clear, well-structured demo — 10 points

**Where.** [docs/DEMO.md](DEMO.md) is a shot-by-shot 4:30 script with spoken narration and the exact
on-screen output for each beat: funded → paid → cap refused → revoked → refused again, then the
injection scene, then a status-0 refusal on the explorer.

**Honest weakness.** The recorded clip is 19 s and covers the console, both companies and both
verdicts. The full 4:30 script is a narration plan, not yet a recording; the beats that need a
terminal walkthrough have not been shot.

### 3. Documentation — 10 points

**Where.** README (64 KB): the problem in one paragraph, the seven-step payment flow, a mermaid
diagram with the onchain box drawn as the authority and the LLM drawn outside it, the eight checks
`ExecutionModule` performs in order, env table, address table, copy-paste repro, the Aevum-specific
constraints and why each one changed the design, the test inventory, and a roadmap that names what
is out of scope. Plus SECURITY.md, DEMO.md, DECISIONS.md, VERSIONS.md, NOTICE.

**Honest weakness.** The README is long because every checked number is quoted with its artefact; a
shorter version would read better but would hide the reads.

### 4. Innovation and originality — 20 points

**Where.** The mechanism, not the framing. Onchain spending mandates with per-transaction, daily and
monthly caps charged against company-scoped UTC counters; a durable revocation latch that a
`revise()` call cannot undo; a control epoch that invalidates approvals already in the agent's hand;
EIP-712 approvals domain-separated per company so one company's signature cannot be replayed against
another. QDay ships no session-key primitive and its own guidance says budgets, limits, expiry and
revocation belong in your contract — this is that, built out.

**Honest weakness.** "AI agent with a spend limit" is a crowded pitch. What is less common is the
refusal side being the demo: a recorded run where the model is *made to comply* with an injection
and still cannot pay the attacker.

### 5. Technical quality and platform integration — 15 points

**Where.** 308 tests across 32 suites on merged `main` (`c46e646`), including a stateful invariant campaign: 256 runs × 64 depth,
16,384 calls, 14 invariants across four invariant suites — settled spend never exceeds the caps,
settled amount never exceeds the approved amount, a request id settles at most once, funds are
conserved, per-asset counters equal their own charges, a schedule respects its cap and window, and the
rest — with zero violations. A reentrancy test with a hostile ERC-20. An opcode gate proving no
post-Shanghai bytecode. And the capability scenario ran on the live chain, not only on
`anvil --hardfork shanghai`: partial settlement, a recurring schedule, an acquisition from propose to
complete, and a recovery rotation.

**Honest weakness.** No fuzz target for signature malleability; no gas report; no coverage number in
the README because none has been measured.

### 6. Real-world utility — 15 points

**Where.** The unit of work is a contractor obligation, not a token transfer: propose → approve →
settle, once, with the beneficiary and amount fixed at approval time. The Northstar scenario is an
ordinary month for a small studio — a retainer, a fabrication deposit, a notary fee — and the answer
to "can I pay this today" is a cap check, which is what a finance function actually does.

**Honest weakness.** No payroll runs, no multi-currency, no accounting export. A real CFO tool needs
those, and they are listed as out of scope rather than implied.

### 7. Safety, trust and controls — 15 points

**Where.** [SECURITY.md](../SECURITY.md): four threats, each naming the mechanism that stops it and
the test that proves the mechanism — prompt injection (five-ground denial, treasury unchanged),
stolen execution key (blast radius bounded to controller-signed approvals that are unspent and
unexpired), twelve named cap-bypass attempts, and an explicit known-gaps table that includes the
four defects the internal review found and fixed. Revocation is one transaction and invalidates
approvals already issued.

**Honest weakness.** The EIP-1271 path that lets a Safe be the controller is proven against mock
contracts, not a real Safe. No timelock on cap revision: a founder can revise a mandate and it takes
effect at once, while founder rotation itself is timelocked (2 days to mature, 7 days to accept). No
independent audit. All three are stated in the README and in the security doc rather than left for a
judge to discover.

---

## The flow, as commands

What a reviewer runs, in order. Nothing here needs a network except the last block.

```bash
# 1. Everything compiles and passes.
cd contracts && forge test

# 2. The invariants, with the campaign summary.
forge test --match-contract InvariantsTest -vv

# 3. No post-Shanghai opcode survived compilation.
python3 script/check-opcodes.py

# 4. The full scenario on a chain that is actually Shanghai.
anvil --hardfork shanghai &
export ANVIL_PRIVATE_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
forge script script/Northstar.s.sol --rpc-url http://127.0.0.1:8545 --broadcast
```

Captured from a run on merged `main` (2026-12-11, `c46e646`):

```
Ran 32 test suites in 16.68s (42.10s CPU time): 308 tests passed, 0 failed, 0 skipped (308 total tests)
InvariantsTest invariants (runs: 256, calls: 16384, reverts: 0)
OK: 14 artifacts contain no post-Shanghai opcodes
```

and from step 4:

```
funded treasury with 100 tUSD8. balance: 100000000
after 15 payment. treasury: 85000000 contractor: 15000000
30 payment refused. treasury still: 85000000
payment after revocation refused. treasury still: 85000000
EXPECTED treasury 85 / contractor 15
ACTUAL   treasury 85000000 / contractor 15000000
```

Balances in that log are base units, six decimals: 100/85/15 tUSD8 print as
100000000/85000000/15000000.

On Aevum, once the deployer is funded:

```bash
cd contracts
CHAIN_PROFILE=aevm-testnet ./script/live-northstar.sh
```

It deploys, funds, appoints, issues the mandate, settles the 15 tUSD8 payment, submits the two
refusals as real status-0 transactions, and writes a markdown table of every transaction with
explorer links to `out/live-northstar.md`.

---

## What is blocked, and on whom

| Blocker | Effect | Who | Unblocks |
|---|---|---|---|
| ~~Live deployment~~ **cleared** | — | — | Nine contracts deployed and verified; scenario run with two status-0 refusals on chain |
| ~~No public remote~~ **cleared** | — | — | Public repository at `https://github.com/etvjay/Fisc`, default branch `main` |
| ~~`web/` not merged~~ **cleared** | — | — | `web/index.html` (landing) and `web/console.html` are committed: both read the live chain, `?company=1` for the revoked exhibit |
| The DoraHacks form itself | Nothing is submitted until it is filed | Victory | Deliverables 1, 2 and 4 |
| ~~No video recorded~~ | **Recorded**: [docs/fisc-demo.mp4](fisc-demo.mp4) — 19s walkthrough of the live console, both companies, both verdicts | — | Criterion 2 |
| Live demo attendance, Dec 15 06:00 UTC | A recorded video cannot substitute | Victory | Eligibility |

---

## Pre-submission, in this order

1. ~~Fund the deployer; deploy and verify~~ **done.** Nine contracts live and verified on 44005.
2. ~~Run the live scenario and paste the transaction table~~ **done.** Ten hashes in the README and in
   `deployments/aevum-testnet.json`, each re-verified by receipt.
3. ~~Merge `web/`~~ **done.** `web/index.html` is committed and recorded.
4. Record [docs/DEMO.md](DEMO.md) end to end. Re-read every number on screen against the README.
5. Publish the repository. Confirm the LICENSE and NOTICE are at the root of what a stranger clones.
6. Submit the DoraHacks form with the repo link, the video, and this project's one-line description.
7. Confirm who attends Demo Day on Dec 15 at 06:00 UTC.
