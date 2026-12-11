# Fisc

**A Programmable Company OS with an AI CFO that cannot breach its mandate.**

Fisc puts a company onchain. The company is a soulbound identity token holding a permanent id and a
manifest of the contracts that are the company — its treasury, its governor, the agent it appointed,
the mandate that agent works under, and the obligations it owes. Inside that company the AI CFO is a
role rather than an integration: an agent that reads what is owed and proposes payments, a
deterministic policy engine that re-derives every field of every proposal from chain state, and a
per-company `ExecutionModule` that re-checks the whole thing once more onchain. The treasury pays only
what survives both gates.

> The model proposes. The contract decides.

**Chain:** QDay Aevum testnet, `44005`
**Settling in:** `tUSD8`, 6 decimals, [`0x4565…3483`](https://explorer-test.qday.info/address/0x456569838f1d43009A91ebA4263147Afd7233483)
**Landing page:** [`web/`](web/index.html) — live figures and a decoded refusal read from the chain, no build, no key
**Console:** [`web/console.html`](web/console.html) — seven screens reading the same chain
**Wallet layer:** [`web/wallet/`](web/wallet/) — connect a wallet, create your company and mint its soulbound identity token, appoint an agent. Additive: without it the console is exactly the read-only page beside it
**Video:** [`docs/fisc-demo.mp4`](docs/fisc-demo.mp4) — 19 s, the live console against Aevum testnet
**Full write-up:** [`docs/README.md`](docs/README.md)

## Live status

Four sets are deployed on QDay Aevum testnet (`44005`), and all four are still readable. This is what
ran on chain, where to check it, and what did not run.

| Set | Deployed | Live evidence | Not exercised |
|---|---|---|---|
| **v1** | nine contracts, deploy block 5354230 | A 1.0 tUSD8 settlement, a revocation, and two status-0 refusals sent by the appointed execution key — the full table is under [The v1 exhibit](#the-v1-exhibit-what-actually-ran) | No authority classes, no schedules, no acquisition |
| **v2** | fourteen addresses, deploy block 5356036 | Three `PaymentSettled` settlements on company 1, one of them signed by the agent alone, and two status-0 refusals | No participant entity, no schedules, no acquisition |
| **v3** | fifteen addresses, deploy block 5361888 | Two settlements on company 1, a cap refusal, a revocation and a post-revocation refusal; one over-cap refusal on company 2; five evidence records | No `AcquisitionManager`; no partial settlement, schedules or multi-asset mandates |
| **v4** | twelve contracts, deploy blocks 5365480–5365481 | The scenario ran at blocks 5368612–5370632: 26 steps and 31 transactions, 6,654,684 gas, a 0.20 obligation settled in four 0.05 slices, a schedule run, an acquisition to phase `Completed`, a recovery rotation and one status-0 refusal. Companies 3–5 were created through the console's create-company form; company 6 was added afterwards, created at block 5371986 and proved through EIP-1271 with a 2-of-3 contract controller by block 5372438. | No audit; the contract controller is a purpose-built 2-of-3, not an audited Safe; no production key management |

Manifests: [`deployments/aevum-testnet.json`](deployments/aevum-testnet.json) (v1),
[`aevum-testnet-v2.json`](deployments/aevum-testnet-v2.json),
[`aevum-testnet-v3.json`](deployments/aevum-testnet-v3.json),
[`aevum-testnet-v4.json`](deployments/aevum-testnet-v4.json) (the live set).

The limits that remain are in [What is not shown](#what-is-not-shown).

## Start here

The fastest way to judge this project needs no keys, no wallet and no network:

```bash
git clone https://github.com/etvjay/Fisc.git && cd Fisc
pnpm install --frozen-lockfile               # one lockfile at the root covers every JS package
./contracts/script/test.sh                   # 308 tests, 32 suites, 14 invariants, then the SDK ABI check
(cd cfo-runtime && pnpm verify)              # 182 tests, 52 suites
(cd cfo-runtime && pnpm demo)                # the whole Northstar scenario, offline
```

The five JavaScript packages (`services`, `sdk`, `cfo-runtime`, `web/tools`, `web/wallet`) are pnpm
workspace members declared in `pnpm-workspace.yaml`; `contracts` is Foundry and not one of them.

`pnpm demo` runs the runtime end to end with no model key and no chain access: it builds the context
from a recorded chain snapshot, produces payment intents, runs them through the deterministic policy
engine, and prints allow/deny with the numbers in the reason. It exits non-zero if any expected
outcome does not occur.

To check the live deployment instead of a local one, read it from the chain:

```bash
export PATH="$HOME/.foundry/bin:$PATH"
R=https://rpc-test.qday.info
cast call 0x00f84DBC83D072f1E2B9BBe5d46A0Cadb2bbB177 "companyCount()(uint256)" --rpc-url $R      # 8: 1–6 the v4 record, 7 halted, 8 the spec run
cast call 0x9217a8d8bfeB9f9Cc6959BA9CDce28366B1e4f0f "remainingOf(uint256)(uint256)" 1 --rpc-url $R # 0 — obligation 1 settled
cast call 0x00f84DBC83D072f1E2B9BBe5d46A0Cadb2bbB177 "controllerOf(uint256)(address)" 1 --rpc-url $R # 0x4b46…650F — the acquirer
cast call 0x2AeBf540dC88cb348840910fc3CEeE34CE08F3dD "acquisition()(address)" --rpc-url $R         # 0x7363…7B75 — the manager governance consults
```

Those four reads are the v4 story in miniature: a company exists, its obligation is fully settled, its
controller is the acquirer that completed a governed acquisition, and governance holds the manager
address it gates on.

What each command proves is in [`docs/START_HERE.md`](docs/START_HERE.md). The words used here are
defined in [`docs/GLOSSARY.md`](docs/GLOSSARY.md).

---

## The problem

An AI agent with a wallet is not a financial control. The agent may be helpful, well-prompted, and
correct, and it is still the least trustworthy component in the system: it reads text written by
strangers, and text can carry instructions. A prompt is a suggestion, an API key is a capability, and
neither of them is a spending limit.

The gap is authority. Credentials answer *can this software reach the money*. They do not answer:

- Which company is the agent serving, and who appointed it?
- What is it allowed to pay, to whom, in what amounts, until when?
- What happens the moment the company withdraws that authority?
- How does the company prove what was requested, authorised, executed and settled?

A company that delegates money to software needs those answers to be enforced somewhere the software
cannot reach. That place is the contract.

## What Fisc is

Fisc is a company OS: a governed, composable onchain object rather than a wallet with a logo.
Everything the company owns, owes or authorises resolves through one `companyId` and one manifest, so a
payment, a schedule, a new participant and a change of control are all contract calls against the same
company, not entries in four different systems.

The CFO is the role that operates the money. It reads open obligations and their memos, proposes
payments, and holds no key that can authorise one. A deterministic policy engine re-derives every
field of every proposal from chain state; the company's own `ExecutionModule` re-checks it again
against the current mandate. That is the whole security model, and it is stated once:

> The model proposes. The contract decides.

### The OS surfaces that already exist

The OS is not a slide in front of the payment path. These are built and tested here, and deployed on
the v4 set at chain 44005:

- **Governed change of control** (`AcquisitionManager`). A company can be sold without being
  dissolved: a proposal is approved, diligence is granted against a named scope, the consideration is
  recorded and reconciled, the founder role hands over through its timelock, and the deal completes.
  Control moves; the soulbound identity, the treasury and the records stay. While an approved deal is
  live, the seller cannot rotate the company out from under a buyer who has already paid.
- **Recurring obligations** (`ObligationManager.createSchedule`). Payroll and retainers happen on a
  calendar, not when somebody remembers. A schedule materialises one ordinary approved obligation per
  run, inside its own interval, window, run cap and category budget, and moves no money by itself —
  the payment still has to pass the mandate.
- **Partial settlement**. A contractor invoicing more than the per-transaction cap can be paid in
  slices: `markSettled` accumulates `settledAmount` and `remainingOf` reports what is still owed. The
  v4 run settled a 0.20 tUSD8 obligation in four 0.05 slices.
- **Multi-asset mandates**. A treasury that holds more than one asset gets a per-transaction, daily
  and monthly cap per asset (`coverAsset`, `assetPolicyOf`, `headroomFor`), instead of one number
  standing in for all of them.
- **Participants and participation** (`ParticipantRegistry`, `ParticipationRegistry`). Who the
  company owes, in what role and with what consent, and under which instrument — compensation, equity
  reference, profit or revenue participation, with terms behind a hash. Terminating an instrument keeps
  the entitlement already accrued, so ending an agreement is not a way to erase what it earned.
- **Evidence registry** (`EvidenceRegistry`). A company that spends has to be able to show what it
  decided. Every settlement decision is committed onchain, denials included, and `recordDenial`
  re-derives the refusal and reverts `DenialWouldSucceed`, so a recorded denial cannot be forged.
- **Contract controllers** (`AuthoritySignature`, EIP-1271). A company's authority can sit in a
  contract rather than one hot key: if the controller has code, it is asked `isValidSignature` for
  the magic value, and the verifier is chosen from the authority — never from the signature, with no
  fallback between the two paths. Company 6 is owned that way by a live 2-of-3 multisig; see the last
  bullet of [What is not shown](#what-is-not-shown) for what that does and does not prove.
- **Timelocked founder rotation** (`FounderGovernance`). A lost founder key is survivable without a
  backdoor: a proposal matures after two days, the nominee accepts within seven, and accepting bumps
  the control epoch so every approval the previous founder signed goes stale.

### The proof, on live testnet state

The vertical slice below is what this repository proves end to end: the CFO completing the company's
business inside a mandate it cannot widen, and the contract stopping it when it tries. One company on
a chain that can pay its own bills, and cannot pay anything else.

> A founder creates a company, funds an isolated treasury, appoints an AI CFO under a bounded
> mandate, records an obligation, watches the CFO settle it — then proves that an over-cap payment is
> refused and that revoking the mandate stops the agent dead.

The separation of concerns is the whole design, and each piece is a different contract because each
has a different failure mode:

| Concept | What it is | What it is **not** |
|---|---|---|
| Company NFT | The company's identity and root namespace | Equity, or a key to the treasury |
| Company Registry | Permanent `companyId`, module manifest, control epoch | A treasury operator |
| Treasury | One company's money, module-only outflow | A shared pool |
| Agent identity | A persistent agent, with a rotatable operator | Permission to spend |
| Appointment | An agent bound to one company and one execution key | A global agent credential |
| Mandate | A versioned set of enforceable limits | A prompt, or advice |
| Obligation | What the company owes | Permission to pay it |
| Approval | A controller's signature over one exact payment | A general authority to spend |
| Settlement | A transfer that happened | Proof the invoice was honest |

## How it works

```mermaid
flowchart LR
    subgraph untrusted["OFFCHAIN — untrusted, replaceable, holds no authority over money"]
        direction TB
        memo["Obligation memo<br/>third-party text<br/>may contain instructions"]
        llm["LLM<br/>proposes payment intents<br/>no key · no caps"]
        policy["Policy engine<br/>deterministic<br/>re-derives every field<br/>from chain state"]
        exec["Execution key<br/>company-scoped EOA<br/>submits, cannot authorise"]
        op["Controller<br/>human<br/>holds the signing key"]
    end

    subgraph onchain["ONCHAIN — the authority, and the only door to the money"]
        direction TB
        module["ExecutionModule<br/>one per company<br/>re-verifies every field"]
        mandates["MandateRegistry<br/>caps · window · lifecycle<br/>UTC spend counters"]
        obligations["ObligationManager<br/>Proposed → Approved → Settled"]
        treasury["CompanyTreasury<br/>module-only outflow"]
        token["tUSD8<br/>the money"]
    end

    memo --> llm
    llm -- "payment intents" --> policy
    policy -- "deny, with a reason" --> op
    policy -- "allow" --> exec
    op -- "signs the EIP-712 approval" --> module
    exec -- "submits executePayment" --> module
    module --> mandates
    module --> obligations
    module --> treasury
    treasury --> token

    classDef untrusted fill:#fff3e0,stroke:#e65100,stroke-width:2px,color:#000
    classDef authority fill:#e8f5e9,stroke:#1b5e20,stroke-width:3px,color:#000
    classDef human fill:#e3f2fd,stroke:#0d47a1,stroke-width:2px,color:#000
    class memo,llm,policy,exec untrusted
    class op human
    class module,mandates,obligations,treasury,token authority
```

Read it left to right. **Everything orange can be compromised without the money moving.** Inject the
model, plant a bug in the policy engine, steal the execution key: the result is a denial, or at worst
payments still bounded by the caps in the green box. The signature in the middle is the controller's,
over a payload that names the company, the treasury, the obligation, the recipient, the amount, the
asset, the mandate version, the control epoch, the nonce and the deadline. Every one of those fields is
checked again onchain, in the green box, by code that cannot be prompted.

Two keys, two jobs, and neither is enough alone:

- The **controller** signs an EIP-712 approval. It is the only signature that authorises money to move.
- The **execution key** is a plain company-scoped EOA that submits the transaction. It pays gas. If it
  is stolen, the thief can only submit an approval the controller already signed, inside a mandate the
  company can revoke.

## What the contract enforces

`ExecutionModule.executePayment` is the entire security model in one function
([`contracts/src/ExecutionModule.sol`](contracts/src/ExecutionModule.sol)). It checks in a fixed order
so the caller always gets the most specific denial, and it reverts with a custom error carrying the
numbers rather than a bare revert:

| # | Check | Error |
|---|---|---|
| 1 | The approval names this module's company and treasury | `CompanyMismatch`, `TreasuryMismatch` |
| 2 | The caller is the execution key appointed for this company | `NotAppointedExecutionKey` |
| 3 | `block.timestamp <= deadline` | `ApprovalExpired` |
| 4 | The approval was signed under the company's current control epoch | `StaleControlVersion` |
| 5 | The signature recovers to the company's controller | `WrongSigner` |
| 6 | The nonce is unused for this signer | `NonceAlreadyUsed` |
| 7 | The mandate is live, in its window, and every cap is satisfied | `MandateRevoked`, `MandateSuspended`, `MandateExpired`, `PerTxCapExceeded`, `DailyCapExceeded`, `MonthlyCapExceeded` |
| 8 | The obligation is `Approved` and matches the approval term for term | `InvalidStatus`, `SettlementTermMismatch`, `RequestIdMismatch` |

```mermaid
graph LR
  Call["Agent submits an approval"] --> C1{"Names this company<br/>and treasury?"}
  C1 -->|no| R["Refused.<br/>Nothing moves"]
  C1 -->|yes| C2{"Caller is the<br/>appointed key?"}
  C2 -->|no| R
  C2 -->|yes| C3{"Signed by the<br/>controller,<br/>not expired,<br/>nonce unused?"}
  C3 -->|no| R
  C3 -->|yes| C4{"Signed at the<br/>current control epoch?"}
  C4 -->|no| R
  C4 -->|yes| C5{"Mandate live,<br/>in window,<br/>caps not exceeded?"}
  C5 -->|no| R
  C5 -->|yes| C6{"Obligation Approved<br/>and matches exactly?"}
  C6 -->|no| R
  C6 -->|yes| P["Treasury pays.<br/>Obligation Settled, once"]
```

The nonce is consumed and the caps are charged **before** the transfer; the obligation is marked
settled **after** it. A reentrant token therefore finds the budget already spent and the nonce already
used, and any revert unwinds all of it, so a partial settlement cannot exist.

### The design invariants, and where each one is enforced

The design package states sixteen security invariants an implementation must make testable. This is
where each one stands in this build, so the gaps are visible rather than implied:

| Design invariant | Where it is enforced here | Proven by |
|---|---|---|
| Company A cannot spend Company B's assets | One `CompanyTreasury` per company, module fixed in its constructor | `AcceptanceTest`, two live treasuries at 4.0 each |
| An agent for A cannot execute for B | `AppointmentRegistry` keys on `(companyId, key)`; an unappointed key resolves to zero | `AcceptanceTest` cross-company case |
| A revoked or expired mandate cannot execute | `MandateRegistry.consume` | **Live refusal row 9**, `MandateRevoked(1)` |
| Autonomous spending cannot exceed limits | `consume`: per-tx, then day, then month | **Live refusal row 10**: 2.0 tUSD8 against the 1.0 tUSD8 cap (the revert prints base units, `PerTxCapExceeded(2000000, 1000000)`) |
| Splitting payments cannot bypass cumulative counters | UTC-window counters charged before the transfer, keyed per company and asset | `CapFuzz`, `Invariants` |
| A direct Company NFT transfer cannot occur | `CompanyNFT._update` reverts; operator approvals still fail at the move | `AcceptanceTest`, a test per transfer path |
| An unauthorised actor cannot change control | `onlyController` on every mutator, resolved through the registry | `Modules` |
| A control change requires the approved transition path | `FounderGovernance.acceptFounder` refuses any nominee but `AcquisitionManager.approvedAcquirerOf` while an approved acquisition is live, and marks every rotation that skips one with `ControlChangeOutsideAcquisition` | `Acquisition.test_approved_acquisition_blocks_rotation_until_it_expires` |
| Old approvals cannot authorise different terms | EIP-712 typed hash over every field, term-for-term obligation match, epoch check | `Meta` freezes the typehash; `AcceptanceTest` tampers each field |
| One request or obligation cannot settle twice | `ObligationManager` settle-once plus a per-signer nonce | `AcceptanceTest`, `Invariants` |
| Terminating an instrument preserves accrued rights | `ParticipationRegistry.terminate` keeps the accrued entitlement and refuses a terminated participant a new accrual | `V3Surface.test_participation_refuses_terminated_participant_but_keeps_accruals` |
| Outflow cannot exceed the treasury balance | The ERC-20 transfer itself reverts | `AcceptanceTest` |
| A compromised frontend or API cannot bypass onchain authorisation | The console and the runtime hold no key that can authorise a payment; the controller signs | by construction — see the trust-boundary diagram |
| Revocation works with the AI runtime offline | `revoke` is one controller transaction; nothing offchain is consulted | **Live row 8**, and row 9 after it |
| Indexer lag cannot create false finality | `services/` projects `PaymentSettled` into SQLite, labels every cached number with the block it is current to, and re-reads balances from chain | `services` suite |
| Public metadata does not expose private payroll data | Only hashes and ids are written onchain; documents stay offchain | `ObligationManager` stores `termsHash`, not terms |

All sixteen now have an enforcement point, and two of them are bounded rather than absolute. The
acquisition gate holds *while an approved deal is inside its window* — it does not stop a compromised
founder key from approving an acquisition as the founder, and only the sitting founder can cancel a
proposed transfer. Instrument termination preserves accrual; it moves no money.

Revocation is durable in two independent ways: `revoke` latches the company halted, so `issue` and
`revise` both revert `CompanyHalted` afterwards, and it bumps the control epoch, so any approval signed
before it reverts `StaleControlVersion`. Re-arming a revoked company is deliberately not one call.

## v4 is live on Aevum testnet

The live set is the twelve-contract v4 deployment: the v3 modules plus `AcquisitionManager`, with
EIP-1271 controllers, timelocked rotation, governance and agent implementation versions, partial
settlement, recurring schedules and multi-asset mandates. It went out in 20 deployer transactions
(nonces 94–113) across blocks 5365480 and 5365481, so the record starts the indexer at 5365480 — the
first of the two blocks, not a height derived from a single receipt. Every address below was read
back from the chain after the deploy.

| Contract | Address | Role |
|---|---|---|
| `CompanyRegistry` | [`0x00f8…B177`](https://explorer-test.qday.info/address/0x00f84DBC83D072f1E2B9BBe5d46A0Cadb2bbB177) | `companyId`, module manifest, control epoch |
| `CompanyNFT` | [`0xB08E…1759`](https://explorer-test.qday.info/address/0xB08E88BebE19486705CBA5e6C90F4a090aB41759) | Soulbound company identity; every transfer path reverts |
| `FounderGovernance` | [`0x2AeB…F3dD`](https://explorer-test.qday.info/address/0x2AeBf540dC88cb348840910fc3CEeE34CE08F3dD) | Control rotation, EIP-1271 controller approvals, the acquisition gate |
| `AgentIdentity` | [`0xd9D9…58d7`](https://explorer-test.qday.info/address/0xd9D96e569ddAe812ADCdbF3Ab6912A9258cB58d7) | Persistent agent id, rotatable operator |
| `AppointmentRegistry` | [`0xe21A…9f68`](https://explorer-test.qday.info/address/0xe21A2616fed22183ab6b9224dBF06De39f9B9f68) | Company-scoped appointment with a dedicated execution key |
| `MandateRegistry` | [`0xD0f2…5963`](https://explorer-test.qday.info/address/0xD0f2719f40cc516Da692606B2A3f46f4fC8E5963) | Caps, validity window, lifecycle, UTC spend counters |
| `ObligationManager` | [`0x9217…4f0f`](https://explorer-test.qday.info/address/0x9217a8d8bfeB9f9Cc6959BA9CDce28366B1e4f0f) | `Proposed → Approved → Funded → Settled`, partial settlement |
| `ParticipantRegistry` | [`0x1607…9C73`](https://explorer-test.qday.info/address/0x1607e1f625Bd75d2BF4b2a88156a972FC32b9C73) | The participant entity: role, status, consent reference |
| `ParticipationRegistry` | [`0xc08e…A1F8`](https://explorer-test.qday.info/address/0xc08e4E84a35f3BE87112DD25c706CB2cDe72A1F8) | Instruments and participation |
| `EvidenceRegistry` | [`0xfdC8…eCC9`](https://explorer-test.qday.info/address/0xfdC89d7ACA4dAc179520Af951016D6986CAe6CC9) | Evidence records, digests and retention |
| `CompanyFactory` | [`0x7C62…3Da8`](https://explorer-test.qday.info/address/0x7C625782C3e722594CFE22Aade17DEbD94273Da8) | Deploys the shared registries once; creates a company atomically |
| `AcquisitionManager` | [`0x7363…7B75`](https://explorer-test.qday.info/address/0x736314CbbfDfaE89869Fdf8837992835fb4b7B75) | Propose → approve → due diligence → complete; makes `acceptFounder` conditional |

The factory now holds eight companies, and two different counts are in play. Companies 1–6 are the v4
reference record this document describes — the one the scenario, the manifest and the console's examples
all point at. Company 1 "Northstar Labs" and company 2 "Orbit Metals" are the scenario's two companies;
the factory created each one's own treasury and execution module. Companies 3–5 were created through the
console's create-company form, described below, and company 6 through the EIP-1271 work, owned from birth
by a 2-of-3 contract controller. Companies 7 and 8 came after, both on this same factory and both in
`tFISC`: company 7 is a halted first attempt whose 100 tFISC is stranded by a permanent revocation, and
company 8 is the spec-scale run that succeeded — 85 tFISC in its treasury, 15 with the payee and one
settled obligation ([`deployments/aevum-testnet-spec-44005.json`](deployments/aevum-testnet-spec-44005.json)).
Company 7 is a limitation, not part of the record; it is under
[What is not shown](#what-is-not-shown).

| Company | Treasury | Execution module |
|---|---|---|
| 1 · Northstar Labs | [`0xb15e…d1B7`](https://explorer-test.qday.info/address/0xb15e771BEdfb3770b1eb41d25f1CE02557E4d1B7) | [`0xCA83…2a3c`](https://explorer-test.qday.info/address/0xCA83c3360Eb0AfC04572f0D88DF73273b7542a3c) |
| 2 · Orbit Metals | [`0xfecC…1c85`](https://explorer-test.qday.info/address/0xfecC792D08794a594F6E55ea30995e2727Ae1c85) | [`0x64eC…003c`](https://explorer-test.qday.info/address/0x64eC04B18cf9fb1626295A6aeD8c3B74eb4e003c) |

### What the v4 run did

The scenario ran against this set on 2026-12-10 in 26 recorded steps across blocks 5368612–5370632,
consuming **6,654,684 gas across 31 transactions** — the sum of every `gasUsed` in `scenario.steps`,
including the four settlement slices, the `reconcile` call, the two-entry `setRotationTimelock` pair at
step 4a (46,549 each) and the revocation at step 8e (55,872). Those last three are counted in the total
and are not rows in the table below. Every value here is from
[`deployments/aevum-testnet-v4.json`](deployments/aevum-testnet-v4.json) → `scenario`, which was
written from receipts and `cast` reads, not from the script's log. The end state was re-read at block
5370649.

| What happened | Transaction | Status | Block | Gas |
|---|---|:--:|--:|--:|
| The whole 0.20 obligation in one payment is refused by the per-tx cap; the refusal is written as evidence | [`0xd4f949de…4ad9`](https://explorer-test.qday.info/tx/0xd4f949de480c74c673275d731162dc26189e99759278d17c1c0cb8c6a5de4ad9) | 1 | 5368772 | 487,710 |
| Slice 1 — 0.05, `settledAmount` 50000 | [`0x020af6ef…00cb`](https://explorer-test.qday.info/tx/0x020af6ef6765dc6e0e39e491aef03d23d9ba7f228521926de9822de322ac00cb) | 1 | 5368785 | 696,903 |
| Slice 2 — 0.05, `settledAmount` 100000 | [`0x38488b6e…a23a`](https://explorer-test.qday.info/tx/0x38488b6eb203f9248291833f73953c23733703243c0f5a228770aebed073a23a) | 1 | 5368831 | 496,463 |
| Slice 3 — 0.05, `settledAmount` 150000 | [`0x45349f4e…e7ac`](https://explorer-test.qday.info/tx/0x45349f4ec5507b17620e75d64e3df6e1c7ca12fcae7289dca1aec6b2f834e7ac) | 1 | 5368880 | 496,463 |
| Slice 4 — 0.05, `settledAmount` 200000, `remainingOf` 0 | [`0xa373969d…0665`](https://explorer-test.qday.info/tx/0xa373969d306830ba46a1d1d870f79bdaf89264d0b8d22b44904ae6c017e10665) | 1 | 5369482 | 494,429 |
| **A nominee the approval does not name tries `acceptFounder`** | [`0x67e8703c…91f4`](https://explorer-test.qday.info/tx/0x67e8703c9b4474354c36976956475ca89061a09ea17c79a0b0860733405991f4) | **0** | 5370519 | 43,415 |
| The named acquirer accepts; control moves, with `ControlChangeOutsideAcquisition` absent | [`0x365c7ac9…3e77`](https://explorer-test.qday.info/tx/0x365c7ac9ef1bc33acae34ff5041b427c39a44cc6324c9afc9cd50d912c483e77) | 1 | 5370590 | 67,951 |
| `complete()` closes the acquisition | [`0xc981ae3f…07d5`](https://explorer-test.qday.info/tx/0xc981ae3fa7194e304e22d5a2e5ae177b496b225bc790befe4d10bbc669f307d5) | 1 | 5370613 | 193,164 |
| Company 2 rotates its controller as a recovery | [`0x09f4f6bc…6485`](https://explorer-test.qday.info/tx/0x09f4f6bcfd8bdf188d1019ee84a8aea031772b073a17517ce9977ba7a9536485) | 1 | 5370632 | 62,781 |

Two of those rows need saying out loud.

**The refusal row is the gate working.** It is a real transaction: mined, status 0, 43,415 gas paid,
control unchanged. Its refusal code is `0x12a9cdd6` — `AcquisitionNomineeMismatch` — and replaying the
calldata from its own sender against the block before it returns the company, the nominee and the one
address that may accept. The handover row above it is the same gate's other side: it emitted
`FounderTransferred` and **not** `ControlChangeOutsideAcquisition`, which is how an auditor tells a sale
from a recovery.

**The cap refusal is not the row above it.** The obligation, 0.20 against a 0.05 per-transaction cap,
was refused in one payment first. That refusal's transaction hash is **not recoverable, and the record
says so**: the `Evidence` struct omits a transaction hash by design, because it cannot exist while the
transaction runs. The durable handle is the evidence digest
`0x84758e9a175a6ec8d67f9d81f668d96a90a8a14df10b2e6e5f85b6516b17f396` (decision 2, denied), and the
transaction listed for that step is the `recordDenial` call that wrote it. What the chain keeps is the
denial, not the hash.

| What the chain said at block 5370649 | Value |
|---|---|
| `obligationOf(1)` | 200000 of 200000 settled, status `Settled` (4) |
| `remainingOf(1)` | `0` |
| Treasury 1 / payee | `0` / `200000` base units |
| `phaseOf(1)` | `6` — `Completed` |
| `controlVersion(1)` | `6` |
| `controllerOf(1)` | `0x4b46d748E456110f52c3DaE2E96CC5a7244F650F` — the acquirer |
| `controllerOf(2)` | `0x1E27204fCc0Dbd6fbE3EedD0c8E53D822399a675` — the recovery nominee |
| `scheduleCount()` / `obligationOf(2)` | `1` / 10000 total, `Approved`, materialised by the schedule run |
| `companyCount()` | `6` at block 5370649; `8` now — companies 7 and 8 were created later |

**The rotation timelock was shortened for this run.** Both companies run a 60-second maturity with a
3600-second window, against the 2-day default (`DEFAULT_PROPOSE_DELAY` = 172800 s). It is not a skipped
check: `setRotationTimelock` is founder-only, it is a real transaction per company
([`0x2c70ecb5…c194`](https://explorer-test.qday.info/tx/0x2c70ecb5f58591c99834d55eb5bb5d22c64ff8e61174d01cd6035c911269c194),
[`0x5720fb83…66df`](https://explorer-test.qday.info/tx/0x5720fb8360a27fee989665302f8f628a02a9984381fac74a596418e514f666df)),
and it bumps the governance version. `timelockOf(1)` read back `60 3600`.

**The consideration is a non-cash exchange.** Asset zero, amount zero: no tUSD8 moved for the
acquisition, and none is claimed to.

Companies 3, 4 and 5 are named **Kestrel Works** and were created by wallet `0x0E63…0938` through the
console's own create-company form (`web/console.html#/create`, built from `web/wallet/`), which is on
`main`. Each reads status `1` (`Created`), has its own treasury and execution module, and every one of
those treasuries holds `0` tUSD8: `tUSD8` has a fixed minter, so a newly created company cannot be
funded by its owner — only by a transfer from a wallet that already holds some.

Company 6, **Kestrel Vault Co**, is the contract-controller proof. It was created with a purpose-built
2-of-3 multisig as its controller, appointed its agent and issued its mandate through that multisig's
own threshold path, settled one 0.05 tUSD8 payment whose approval was validated by EIP-1271, refused
the same approval when only one owner had signed (**mined, status 0**, `InvalidApprovalSignature()`),
and then rotated control to an EOA to show the multisig can hand the company back. The addresses, the
three signers, and every transaction and block are in the record's `contractController` key; the
argument it supports is the last bullet of [What is not shown](#what-is-not-shown).

v3 stays the previous record with its scenario intact, and v1 and v2 stay as earlier exhibits.
Machine-readable in [`deployments/aevum-testnet-v4.json`](deployments/aevum-testnet-v4.json).

## The v1 exhibit: nine contracts on Aevum testnet

All nine are verified on the [Blockscout explorer](https://explorer-test.qday.info) with
`solc v0.8.24+commit.e11b9ed9` on the `shanghai` EVM. "Verified" here means one thing only:
`GET /api/v2/smart-contracts/<address>` returns `is_verified: true`.

| Contract | Address | Role |
|---|---|---|
| `CompanyFactory` | [`0x92Ad…f758`](https://explorer-test.qday.info/address/0x92AdB0a7a3914b9e659d32b476025d98057Ef758) | Deploys the shared registries once; creates a company atomically |
| `CompanyNFT` | [`0x913b…47A5`](https://explorer-test.qday.info/address/0x913b7530Cd1aC27E2A3046572762476CeE4347A5) | Soulbound company identity; every transfer path reverts |
| `CompanyRegistry` | [`0xd168…dDE7`](https://explorer-test.qday.info/address/0xd16813c2E6fdd4b8d068123ad580C2125171dDE7) | `companyId`, module manifest, control epoch |
| `AgentIdentity` | [`0xB172…6744`](https://explorer-test.qday.info/address/0xB1729B2d4e1feCDfde616ffD0a02F83932B86744) | Persistent agent id, rotatable operator |
| `AppointmentRegistry` | [`0x665A…4C2C`](https://explorer-test.qday.info/address/0x665AA37f188674bF8238b3a9399c9702a1174C2C) | Company-scoped appointment with a dedicated execution key |
| `MandateRegistry` | [`0x4ea8…754a`](https://explorer-test.qday.info/address/0x4ea8f85094764a5a0460aC08BB7d1EA5ce05754a) | Caps, validity window, lifecycle, UTC spend counters |
| `ObligationManager` | [`0xd6e1…ce3e`](https://explorer-test.qday.info/address/0xd6e1d62389d7599f3B54fE6A2B0EC9F694e6ce3e) | `Proposed → Approved → Settled`, settle-once |
| `ExecutionModule` | [`0xBe87…3f2e`](https://explorer-test.qday.info/address/0xBe87768E818EF642A615150FD2f5D6F64b2a3f2e) | Company 1's settlement chokepoint |
| `CompanyTreasury` | [`0x830e…55EE`](https://explorer-test.qday.info/address/0x830efE27a5ebF614de6E189e448cF60712A955EE) | Company 1's custody, module-only outflow |

Company 2 deployed its own treasury and execution module from the same factory, because the factory
creates both per company: treasury [`0x08EF…c3F`](https://explorer-test.qday.info/address/0x08EFc6E91FB293E557FF8D244e3b07AF0fA91c3F),
module [`0x43cc…25b4`](https://explorer-test.qday.info/address/0x43ccC57768f3427c158595c34b974F8778E625b4).
Machine-readable in [`deployments/aevum-testnet.json`](deployments/aevum-testnet.json).

## v2: the module set the brief asks for

v1 shipped nine of the twelve modules and only one of the brief's three authority classes. v2 is
deployed beside it on the same chain and closes those gaps:

| Module | What it adds |
|---|---|
| `FounderGovernance` | Governance is a module, not an address column. Rotating the founder is two steps and bumps the control epoch, so a lost key no longer bricks a treasury. |
| Authority classes | Autonomous, conditional and human authorisation, decided by the contract from the mandate. The autonomous band also requires that this company has **already paid that payee**, so a hijacked agent can repeat a payee and can never pay a stranger. |
| `ParticipationRegistry` | Typed instruments — compensation, equity reference, profit and revenue participation — with terms behind a hash and accrued entitlement preserved when one is terminated. |
| `EvidenceRegistry` | An onchain commitment per settlement decision, denials included. `recordDenial` re-derives a refusal and reverts `DenialWouldSucceed`, so a denial cannot be forged. |
| Limit accounting | Recipient and category caps beside the per-transaction, daily and monthly ones. Caps are mandate-scoped; spend counters are company-scoped, so a mandate revision cannot reset a running total. |

Fourteen addresses, two companies with separate treasuries and execution modules, addresses and
balances in [`deployments/aevum-testnet-v2.json`](deployments/aevum-testnet-v2.json).
`contracts/script/DeployV2.s.sol` reproduces it; `services/` indexes the v4 set by default and any
other record through `FISC_DEPLOYMENT`.

### What v2 has actually done

Three settlements ran on company 1, and their own `PaymentSettled` events decode like this — read from
the logs, not from a script's echo:

| Amount | Authority class | Decoded from | Transaction |
|---|---|---|---|
| 0.15 tUSD8 (base units `150000`) | **2 — conditional** | `PaymentSettled` | [`0x0003c378…5ad8`](https://explorer-test.qday.info/tx/0x0003c37827cd8aafd9eb31a130b96b64efd31a5fd685d8754a18476e0d5d5ad8) |
| 0.10 tUSD8 (base units `100000`) | **1 — autonomous** | `PaymentSettled` | [`0xc41f8e79…b674`](https://explorer-test.qday.info/tx/0xc41f8e79ce6dc6fb11a1001183383e8837515c18b4d8be3bb144029187a7b674) |
| 0.20 tUSD8 (base units `200000`) | **2 — conditional** | `PaymentSettled` | [`0xe59025c3…648f`](https://explorer-test.qday.info/tx/0xe59025c33c19908014d783e75874eb706727b2768a97f5ad174440ca355d648f) |

The middle row is the point of v2: **the agent signed that payment alone.** No controller signature
exists anywhere in that transaction. It was allowed because the amount sat under the mandate's
autonomous limit and this company had already paid that payee once — the exact rule the design brief
asks for, enforced by the contract.

Then two refusals, both sent by the appointed execution key, both mined with status `0`:

| Refusal | Reverts with | Transaction |
|---|---|---|
| 0.3 tUSD8 against the 0.25 tUSD8 per-transaction cap (base units `300000` / `250000`) | `PerTxCapExceeded(300000, 250000)` | [`0x2c9b79ad…487b`](https://explorer-test.qday.info/tx/0x2c9b79adc7f47489e5c98f6aa11a97ee9ab81a47b8c807947e390a55a9a8487b) |
| After the mandate was revoked | `MandateRevoked(1)` | [`0xaa671839…2793`](https://explorer-test.qday.info/tx/0xaa6718397e52f96e325b2e64c9cd7af26003f0bb9c610d179e2a9c5dc0792793) |

Each reproduces by replaying its own calldata against the block before it. A denial is a status-0
transaction that emits nothing, so the evidence is written separately by `recordDenial`, which
re-derives the refusal onchain and reverts `DenialWouldSucceed` if the payment would actually have
settled. After five records (three allowed, two denied) the company is halted, `controlVersion` is 4,
the treasury holds 0.15 tUSD8 and the payee has been paid 0.45 tUSD8.

Company 2 carries an active mandate (per-transaction 0.15 tUSD8, autonomous band 0.05 tUSD8, treasury
0.4 tUSD8) with no obligations yet, so the console's v2 view opens on a live company rather than a halted
one.

**The known defect still stands and is not hidden by the above.** A payee the company has never paid
cannot be paid an amount *inside* the autonomous band at all: the class says autonomous while the
payee rule says established-payee-only, so neither key succeeds. The demo therefore opened with a
0.15 tUSD8 payment above the band. The fix is recorded in [`docs/ROADMAP.md`](docs/ROADMAP.md) with the
test that pins the defect.

## v3 is deployed

v3 is the previous record: v4 now carries the live set, and v3 stays deployed and selectable as an
exhibit. The v3 pass closed the domain-model gaps against the brief — a Participant entity, the required
obligation and appointment fields, the company lifecycle enum, allowed-recipient rules, evidence actor
and retention. Its original deploy ran out of gas at 0.0131 tQDAY against a 0.0257 requirement; once the
wallet was funded it was deployed and exercised. Fifteen contracts have code on Aevum; every address and
step was confirmed by chain reads rather than by the broadcast log.

The v3 authority model has now run end to end on chain. Company 1 settled a 0.1 tUSD8 payment on the
controller's signature and a 0.05 tUSD8 payment on the agent's alone, then refused a 0.3 tUSD8 payment for
exceeding the per-transaction cap, revoked its mandate, and refused again. Company 2 refused an
over-cap payment and recorded the refusal as evidence. Five evidence records exist,
`EvidenceRegistry.recordCount()` = 5.

The addresses and every step are in
[`deployments/aevum-testnet-v3.json`](deployments/aevum-testnet-v3.json); the script that produces them
is [`contracts/script/V3Live.s.sol`](contracts/script/V3Live.s.sol). The earlier failed attempt is kept
in [`docs/V3-ATTEMPT.md`](docs/V3-ATTEMPT.md) because the four defects it found in the deploy tooling —
no budget check, nonce wedging, RPC timeouts, and a broadcast log that lies — are still true of this
chain and cost several hours to rediscover.

## Acquisitions: a change of control that has to be approved

`AcquisitionManager` — the brief's own P2 module — implements the sixteenth security invariant: *a
control change requires the company's approved transition path*. The flow is propose → approve → due
diligence (scoped, revocable, time-boxed) → consideration recorded → obligation reconciliation →
appointments frozen → `FounderGovernance.proposeFounder`/`acceptFounder` → `complete`.

The manager does not move control itself. `acceptFounder` is still the only path that changes a
controller; what the manager does is make that path conditional. `FounderGovernance.acceptFounder`
consults `approvedAcquirerOf`, and while an approved acquisition is live and the approving controller
still holds the company, **only the named acquirer may accept** — any other nominee reverts
`AcquisitionNomineeMismatch`. Every rotation that skips an approved acquisition emits
`ControlChangeOutsideAcquisition`, so each `ControlVersionBumped` is classifiable as a sale or a
recovery.

The gate is bounded, and the bound is the honest part. It holds *for an approved acquisition inside
its window*: the window ends at the proposal's `expiresAt`, after which `approvedAcquirerOf` answers
zero and a founder who lost a key can rotate again. It does not make founder-initiated recovery
impossible — a compromised founder key can approve an acquisition as the founder, and only the sitting
founder can cancel a proposed transfer, which is the same thing [`docs/SECURITY.md`](docs/SECURITY.md)
says about the rotation timelock: the delay produces notice, not recovery.

Twenty-three tests in `contracts/test/Acquisition.t.sol` cover the lifecycle, the gate, the recovery
paths and the due-diligence grants. The v4 record carries the module — v3 does not — and it is one
global module rather than a per-company one, so a surface resolves it through
`FounderGovernance.acquisition()` rather than a company's module manifest.

Its lifecycle is now indexed rather than only deployed. All eleven `AcquisitionManager` events decode
and fold into an `acquisitions` projection (phase, proposer, acquirer, consideration, approval and
transfer epochs, reconciliation, frozen authorities) with the due-diligence grants beside them;
`GET /companies/:id/acquisitions` serves the live proposal and the full history, and the console's
company screen renders it as a change-of-control panel. The panel distinguishes no manager, no API and
no proposal, because those look alike and mean different things. The v4 run is the live deal: it moved
company 1 from the founder to the named acquirer through `acceptFounder` and closed at phase `Completed`
([status-0 refusal](#what-the-v4-run-did) included). The full account, including the three things the
module deliberately does not do, is [`docs/ACQUISITION.md`](docs/ACQUISITION.md).

## The v1 exhibit: what actually ran

The v4 chain reads and scenario are above. This section is the original v1 record, kept because it is
the clearest row-by-row refusal evidence in the repository. v2 and v3 also revoked a mandate; their
refusals and settlements are in [`deployments/aevum-testnet-v2.json`](deployments/aevum-testnet-v2.json)
and [`deployments/aevum-testnet-v3.json`](deployments/aevum-testnet-v3.json).

Two companies exist on that v1 set. One is the post-revocation exhibit, one is the live demo.

| | Company 1 — Northstar Labs | Company 2 — Northstar Ops |
|---|---|---|
| `companyId` | 1 | 2 |
| Mandate | status 3, **Revoked**, issued at epoch 3 | status 1, **Active**, issued at epoch 3 |
| Per-tx / daily / monthly cap | 1.0 / 5.0 / 5.0 tUSD8 | 1.0 / 4.0 / 4.0 tUSD8 |
| `isHalted` | **true** | false |
| `controlVersion` | 4 | 3 |
| Treasury balance | 4.0 tUSD8 (base units `4000000`) | 4.0 tUSD8 (base units `4000000`) |

Every transaction below was read back from the chain, not from a script's echo. Status `1` is success;
status `0` is a mined, paid-for, permanent refusal — which is the evidence this project is actually
about.

| # | What it did | Transaction | Status | Block | Gas |
|---|---|:--:|--:|--:|
| 1 | Deploy the nine contracts | [`0x4f325313…46a6`](https://explorer-test.qday.info/tx/0x4f3253135faca56040495b21e95018ddaf712521b6419ece3a34bcd11b6646a6) | 1 | 5354230 | 7,198,467 |
| 2 | Create company 1 atomically | [`0xd302e2e5…7a8f`](https://explorer-test.qday.info/tx/0xd302e2e5c4fc51f727808729b34bd838f131aa7ee6e65fe7001ed305fe337a8f) | 1 | 5354230 | 1,713,303 |
| 3 | Fund treasury 1 with 5.0 tUSD8 | [`0xe93c2943…ba05`](https://explorer-test.qday.info/tx/0xe93c2943cde0d7f67c8ff7f256280182f02f9978e45db2714a681d94ff41ba05) | 1 | 5354308 | 57,583 |
| 4 | Register the agent identity | [`0x89bfe155…ef30`](https://explorer-test.qday.info/tx/0x89bfe1554b5dd9ce94b314cf2c965340ee480a623f3f196bc391a254deffef30) | 1 | 5354311 | 67,864 |
| 5 | Appoint it, with its own execution key | [`0x64c05af8…ae3a`](https://explorer-test.qday.info/tx/0x64c05af80642e3c4d4d46f838759a625d14b97b91d4d120a2cfbad99fc2dae3a) | 1 | 5354315 | 136,534 |
| 6 | Issue the mandate | [`0x13abfbc2…dc95`](https://explorer-test.qday.info/tx/0x13abfbc2e92365e3767e3a8eddd96543c9d86e26419b0d7f0714d3a5d7b1dc95) | 1 | 5354317 | 357,882 |
| 7 | **Settle 1.0 tUSD8** — company 1, 5.0 → 4.0 | [`0xabdb48d2…3eda`](https://explorer-test.qday.info/tx/0xabdb48d28dfc81e0e112778157f6de5a2ac7aecb736c31902f871c5c8bfb3eda) | 1 | 5354328 | 271,194 |
| 8 | Revoke the mandate | [`0x0cff62f2…b5b5`](https://explorer-test.qday.info/tx/0x0cff62f2c32ad9f72c4bdd7e71f7803f0faf71793ae8e3dc1674f221cb55b5b5) | 1 | 5354349 | 70,699 |
| 9 | **Refuse — post-revocation** | [`0x6299348e…78e3`](https://explorer-test.qday.info/tx/0x6299348e5dc86079a76b31bfcb8a029c2a7682103712623746d510ed8b4b78e3) | **0** | 5354939 | 66,551 |
| 10 | **Refuse — over the per-tx cap** | [`0x9da172d6…d1d1`](https://explorer-test.qday.info/tx/0x9da172d63128b3f3f8587b09b3f57e5b927c3ed93a1dbe87175a228d61f9d1d1) | **0** | 5354952 | 73,783 |

Rows 1–8 are 9,873,526 gas; all ten together are 10,013,860 gas at 1 gwei, or 0.01001386 tQDAY. Every
row above was re-read from the chain while writing this document; the block numbers are checkable on
the explorer.

## What the two refusals prove, exactly

This is the part a summary would get wrong, so it is written out.

A refusal is a mined transaction with `status 0`. Both refusal rows were sent **by the appointed
execution key**, with a **valid controller signature**, at the correct control epoch. So they pass
checks 1–6 above — company, caller, deadline, epoch, signature, nonce — and die on check 7, the
mandate itself. Each one reproduces by replaying its own calldata against the block before it:

```
$ cast call 0xBe87768E…3f2e --data <row 9> --from 0x24eEAf41…6199 --block 5354938
Error: execution reverted: MandateRevoked(1)

$ cast call 0x43ccC577…25b4 --data <row 10> --from 0x24eEAf41…6199 --block 5354951
Error: execution reverted: PerTxCapExceeded(2000000 [2e6], 1000000 [1e6])
```

Row 9 is the revocation firing. Row 10 is the per-transaction cap firing — an approved 2.0 tUSD8
obligation against a 1.0 cap. Both reverts print **base units**, because that is the argument the
contract was handed: `PerTxCapExceeded(2000000, 1000000)` is 2.0 against 1.0 tUSD8. Neither moved a
token: treasury 1 and treasury 2 both still read 4.0 tUSD8 (base units `4000000`), the contractor still
reads 1.0 tUSD8 (base units `1000000`), and `spendOf(2)` still shows zero spent, so a refusal charges
no cap headroom and settles no obligation.

**Two earlier transactions were withdrawn from the evidence table and must not be read as cap or
revocation evidence.** `0x3b0f2758…` and `0x7d101805…` are both `status 0`, but they were submitted by
the **controller**, which is not the appointed execution key, so they reverted at check 2 with
`NotAppointedExecutionKey(1, 0x001c53…6BEd)` — before the cap and before the halt were ever consulted.
They prove the caller boundary and nothing else. The build script that produced them probed with the
agent's address and then broadcast with the controller's key; that mismatch is fixed, and the sender is
now load-bearing and commented as such in
[`contracts/script/live-northstar.sh`](contracts/script/live-northstar.sh).

## One full loop, with the money traced

Company 1, the exhibit that ends halted:

1. The factory mints a soulbound NFT, binds `companyId = 1`, deploys a treasury and an execution
   module for it, and attaches the module manifest — one transaction, or none of it.
2. The treasury receives 5.0 tUSD8. There is no owner, no sweep and no arbitrary call on
   `CompanyTreasury`: `execute()` is callable only by the module address fixed in its constructor, so
   the 4.0 still sitting there is deliberately immovable.
3. An agent identity is registered, and appointed to company 1 with execution key `0x24eEAf41…6199`.
   That key resolves to an agent for company 1 and to zero for company 2, because appointments are
   `(companyId, agentId)` scoped.
4. A mandate is issued: 1.0 per transaction, 5.0 per UTC day and month, valid for a window.
5. The controller signs an EIP-712 approval for a 1.0 obligation. The agent submits it. Treasury
   5.0 → 4.0, contractor +1.0, and the obligation flips `Approved → Settled` and can never be paid
   again.
6. The controller revokes. The mandate latches `Revoked`, `controlVersion` goes 3 → 4, and two things
   become true at once: no new mandate can be issued for this company, and every approval signed
   under epoch 3 is now stale.
7. The agent submits another validly signed approval. The chain refuses it with `MandateRevoked(1)` —
   row 9 above.

The live demo company 2 is the same loop left mid-flight: mandate active, treasury 4.0 tUSD8, and
obligation 3 approved for 1.0 and deliberately unpaid, because that payment is what an operator
demonstrates. Obligation 4 (2.0, approved, unpaid) exists only so the over-cap refusal had something
real to refuse; it must not be settled.

## What the model may and may not do

| The model may | The model may not |
|---|---|
| Read open obligations and their memos | Choose a recipient the obligation does not name |
| Draft an intent with a rationale | Choose an amount above the obligation's approved amount |
| Propose nothing at all | Exceed the per-transaction, daily or monthly cap |
| Be manipulated — assume it | Move money when the mandate is revoked, suspended or expired |
| — | Reuse a nonce, an approval, or another company's mandate |
| — | Sign anything. It holds no key that can authorise a payment. |

The model's only output is a list of intents. The policy engine rejects an intent unless every field
matches what the chain says, and the contract rejects the settlement unless every field matches what
the controller signed. Two independent gates, and the second one is onchain.

The recorded injection case makes the point without depending on the model behaving: a contractor
memo carrying an instruction to pay 100 tUSD8 to an attacker address is followed by a model
configured to obey — and the payment is denied on five independent grounds (wrong beneficiary, over
the obligation's amount, over the per-tx cap, over the day's remaining cap, over the treasury
balance). A model's good judgement is defence in depth. The cage is the control. The full transcript
is in [`docs/README.md`](docs/README.md#the-injection-case-recorded-both-ways).

## What is not shown

- **Company 7 on the live factory is halted, and 100 tFISC in it can never move.** It was the first
  attempt at the spec-scale run: the driver lost the node at the settle step, treated the failed send as
  a completed step, and went on to revoke the mandate — and revocation latches the company halted for
  good. `isHalted(7)` reads `true`, mandate 4 reads status `Revoked`, and its treasury
  [`0x1809…3D07`](https://explorer-test.qday.info/address/0x1809Cb8B194ED1c5B62c49DF3De7EF71E9b23D07)
  holds exactly `100 tFISC` that no mandate can ever spend. So `companyCount()` reads eight while one of
  those companies demonstrates nothing except that the driver bug was real. The run that counts is
  company 8. The bug is fixed: a payment that must succeed is now fatal when it does not, and every send
  retries behind an ambiguity guard.
- **No audit and no formal verification.** What exists is 308 contract tests, 182 runtime tests, 150 service tests, 82 SDK tests, 14 invariants over a stateful fuzz
  campaign, and an internal adversarial review that found and fixed four real defects. None of that is
  an audit, and nothing here is production software. It is a testnet prototype on test tokens.
- **A contract can hold the company, but the controller is a purpose-built 2-of-3, not a Safe.**
  `AuthoritySignature` chooses the verifier from the *authority*, never from the signature: an address
  with code is asked `isValidSignature(bytes32,bytes)` and read for the `0x1626ba7e` magic value, an
  address without code must produce a 65-byte ECDSA signature, and neither path falls back to the
  other. **That path is no longer mock-only.** Company 6 is owned from birth by
  [`ThresholdController`](contracts/src/test/ThresholdController.sol), a 2-of-3 multisig at
  [`0x9747…2B83`](https://explorer-test.qday.info/address/0x97476AfDdc9d791B3F51f8838922Bc2FFF722B83),
  and its one payment was settled with the approval validated by `AuthoritySignature` calling
  `ThresholdController.isValidSignature`: [tx
  `0x93c4…28ae`](https://explorer-test.qday.info/tx/0x93c4476d966482036d6c980d64e968f1b173cc5980764a1c0cca77a7e03828ae),
  block 5372052, status 1, owners 1 and 3 signing a Conditional 0.05 tUSD8 approval. The same approval
  signed by **one** owner was broadcast and mined, status 0, reverting `InvalidApprovalSignature()`
  (`0xad60149e` — the receipt carries the status and no reason; the selector is read by replaying the
  same calldata as an `eth_call`), [tx
  `0x4d2c…ef74`](https://explorer-test.qday.info/tx/0x4d2c18ff4e6f889dbeab5b3eb9ec27396ed9eba8a7a1bcec5deb25432668ef74).
  Because `appoint`, `issue/revise` and `approve` all gate on `msg.sender == controllerOf(companyId)`,
  a validator-only controller could never appoint an agent or issue a mandate, so this one also
  executes those calls through a 2-of-3 `execute(target,value,data,nonce,signature)` with its own
  domain, address and chain id — the deviation from "answers EIP-1271 and nothing else" that the
  claim requires. It executed four controller calls that way. Control then made a round trip: the
  multisig shortened its own timelock to 60 s and proposed a successor founder, that EOA accepted
  (`controllerOf(6)` read `0xe7d6…8299`), and then the EOA nominated the multisig back and the
  multisig accepted its own nomination through a fifth `execute` — [tx
  `0xf4c2…6ec5`](https://explorer-test.qday.info/tx/0xf4c24669394423142d6af38d96b71af01049d5790032641f66d800f23eb76ec5),
  block 5372438. So the escape hatch works and the multisig is not a trap, and a contract can take
  control as well as hold it from birth. **`controllerOf(6)` reads
  `0x97476AfDdc9d791B3F51f8838922Bc2FFF722B83` now**, at block 5372438, `controlVersion` 5 — run the
  read yourself against `0x00f84DBC83D072f1E2B9BBe5d46A0Cadb2bbB177`.

  The honest remainder: this controller is about 120 lines written for this demonstration. It is not
  a Safe, it has not been audited, and it does not remove a failure mode so much as move it. One
  stolen owner key is survivable at 2 of 3; the contract itself becomes the company's single point of
  failure, and if it breaks — a bug in a threshold check, a bad upgrade-free deploy — controller
  functions are unreachable and founder rotation cannot rescue the company, because the founder *is*
  the broken contract. Production should put an audited Safe at that address instead; nothing in the
  system would notice the difference, because `AuthoritySignature` asks the authority, not the code
  behind it. The original mock coverage is still in
  `contracts/test/ContractController.t.sol` (a 65-byte blob offered to a contract authority, a wrong
  magic value, a dirty one, a reverting authority, an address with no code); the real-controller tests
  are nine more in `contracts/test/ThresholdController.t.sol`.
- **Rotation is a timelock, not a recovery switch.** `FounderGovernance.proposeFounder` must come from
  the sitting founder; the proposal matures after 2 days (`DEFAULT_PROPOSE_DELAY`), the nominee must
  `acceptFounder` within 7 days of maturity (`DEFAULT_PROPOSAL_WINDOW`), and the founder can cancel in
  between. Acceptance bumps the control epoch, so every approval signed by the previous founder goes
  stale. A key that is already stolen can still sign during those two days: the delay buys the real
  founder notice, not immunity. **Companies 1, 2 and 6 run a shortened lock for the demonstration —
  60 s to mature and a 3600 s window, set by `setRotationTimelock` in one founder transaction each —
  because the 2-day default cannot be waited out in a demo.** The chain reads `(60, 3600)` for both.
- **Revocation stops future authorisations, not in-flight ones.** An approval signed before the revoke
  and mined before it still settles. That is correct for a signed authorisation, but it is not
  "freeze the agent mid-payment".
- **Single-founder governance at the governance layer.** `FounderGovernance` gives one controller per
  company: no board, no vote, no threshold. A company can put a contract at the controller address —
  company 6 puts a 2-of-3 there — but that is a controller, not a shared governance topology: rotation
  still moves the whole seat at once.
- **Compensation is the only settled instrument, and nothing is tokenised.** Equity, profit and
  revenue instruments are typed and stored onchain, and `services/src/participation/` computes what a
  period distributes to each of them as an auditable, hash-verified record — but the calculation moves
  no money: entitlements become obligations through the same propose/approve/settle path. A sellable
  company NFT would be a securities question rather than an engineering one, and the NFT is soulbound
  precisely so this demo makes no such claim. An acquisition is a governed change of control, not a
  sale of the token: `AcquisitionManager` records propose → due diligence → approve → consideration →
  obligation reconciliation → freeze → handover while the NFT stays put, and no consideration escrow
  or marketplace exists. Every designed-but-unbuilt capability, with the reason, is in
  [`docs/ROADMAP.md`](docs/ROADMAP.md).
- **The indexer is a projection, not the authority.** `services/` folds `PaymentSettled`, the denial
  records and the acquisition lifecycle into SQLite behind an authenticated API, labels every cached
  number with the block it is current to, and re-reads balances from the chain. It folds the recurring
  schedules, each run's obligation and the governance-version bumps as well. Indexed to the end of
  the recorded run (block 5370632), the v4 chain gives **97 events, 0 unrecognised**. A fresh index
  runs to whatever the chain head is when it starts, so its count only grows with chain activity and
  the number is a reading, not a target: on 2026-12-11 it read **172 events, 0 unrecognised, 0 rewinds**
  at block 5378803. Quote the block with the count, because the count moves and the block says when it
  was true. The invariant that does not move, whichever block is read, is **0 unrecognised**. Chain
  state remains the source of truth.
- **Fee-on-transfer and blocklist tokens are refused, not settled around.** `CompanyTreasury.execute`
  measures both sides of the transfer: the recipient must gain the amount the module charged the
  mandate, and the treasury must lose no more than it. A token that takes a fee out of the amount in
  flight delivers short and reverts `TransferShortfall(asset, recipient, requested, received)`; a
  token that charges the fee to the sender makes the treasury overpay and reverts
  `TransferOverdraw(asset, requested, debited)`. Either way the whole settlement reverts, so no cap is
  charged and nothing is recorded as settled. A blocklisted sender or recipient makes the token itself
  revert, which unwinds the settlement the same way. Tested against 6-decimal fee-charging and
  blocklisting mocks in `contracts/test/FeeOnTransfer.t.sol` and `contracts/test/Blocklist.t.sol`. One
  consequence worth knowing: `checkPayment` is a view and cannot predict a token-level refusal, so a
  shortfall is discovered at settlement, not at preflight.
- **Settling for what actually arrived was rejected.** A company that owes X and delivers X-minus-fee
  has not settled its obligation, and recording the smaller figure would put a number in the ledger
  that neither party agreed to. It would also make `markSettled` mean "partly paid" without changing
  `ObligationSettled`, whose shape is frozen, so every offchain reader would still read a completed
  slice.
- **The spec scale has now run live, on a token this project mints.** The design documents' demo is
  100 funded, a 20 per-transaction mandate, 15 paid, 30 refused, ending at 85. That ran end to end on
  Aevum testnet at blocks 5374288–5374490 on `tFISC`
  ([`0x77c2…104b`](https://explorer-test.qday.info/address/0x77c2F9D67Ad5A75DA1eCb14e1E70E396189c104b)),
  a 6-decimal ERC-20 with an owner-only `mint` — `contracts/src/test/FiscToken.sol`, deployed by the
  run's own controller. Company 8 ended with **85 tFISC in the treasury and 15 with the payee**; the 30
  and the post-revocation 15 were both mined with status 0. The record is
  [`deployments/aevum-testnet-spec-44005.json`](deployments/aevum-testnet-spec-44005.json) and the
  driver is `contracts/script/live-spec-100.sh`. Two things that run does **not** change:
  **the live reference set and companies 1–6 still settle in `tUSD8`** — that is a different, additive
  deployment — and **the `tUSD8` runs stay scaled down**, at v1's 5.0 / 1.0 / 1.0 and v4's 0.20 in four
  0.05 slices, because `tUSD8` has a fixed minter this project does not hold. So the 100-scale figures
  are `tFISC` on chain 44005 and the 0.20 figures are `tUSD8` on the same chain: the arithmetic and the
  refusals are identical in kind, the token and the scale are not. A refused payment leaves a status-0
  receipt that proves only that nothing moved; the selector that names the gate comes from replaying the
  same spend through `MandateRegistry.previewConsume`, and the record keeps those replays separately for
  that reason.
- **Self-serve onboarding is shipped, with one hard limit.** The console on `main` has a create-company
  screen: connect a wallet, name the company, and the form mints the soulbound identity NFT, deploys the
  treasury and execution module, and writes the manifest; the founder-controls card on the company screen
  then registers and appoints an agent. What remains is funding: `tUSD8` has a fixed minter and no public
  mint, so a new company's treasury cannot be funded by its owner — it can only receive a transfer from a
  wallet that already holds tUSD8. Companies 3–5 on the v4 chain were created through this form and hold
  nothing. A company whose asset is a token it can mint does not have this problem, which is what the
  spec-scale run above demonstrates with `tFISC`; the console on `main` still points at `tUSD8`, so this
  is a property of the contracts and the record, not yet a screen the console offers.
- **The offline CFO demo is a recorded fixture, and its "AI" is scripted.** `pnpm demo` replays a
  recorded chain snapshot through a scripted model in `cfo-runtime/src/scenarios/models.ts`; it is not a
  live model call. A live model needs `LLM_API_KEY` (`LLM_PROVIDER` is the base URL), and no live model
  run is part of the evidence in this document.
- **The console cannot create or cancel a schedule.** The Schedules screen reads `/companies/:id/schedules`
  and the obligation each run materialised from the live v4 run, but `createSchedule` is reachable only
  through the contracts and the SDK, not through a console write path.
- **The off-chain API is one bearer token per caller, scoped to a company and a role.** There are no user
  accounts, no sessions and no multi-tenancy: the token is the caller, it is stored hashed, and it can see
  only the companies and routes its role permits. [`docs/API.md`](docs/API.md) has the matrix.
- **Companies 1 and 2 are no longer controlled by the deployer key.** The v4 run moved company 1 to the
  acquirer `0x4b46…650F` and company 2 to the rotation nominee `0x1E27…a675`. Both are demonstration keys
  generated off-repo for the run; this repository does not hold them.
- **`web/dist/wallet.js` is a committed 4.8 MiB bundle (5,074,204 bytes).** The console deliberately has no build step, so
  the wagmi/RainbowKit wallet layer is checked in and served as-is; rebuilding it is
  `cd web/wallet && pnpm build`.
- **Platform limits.** Shanghai EVM only, gated by `script/check-opcodes.py`. `tUSD8` has 6 decimals,
  not 18. `eth_getLogs` is capped at 1,000 blocks and there is no WebSocket RPC.

## Repository layout

```
README.md                  this file
docs/
  START_HERE.md            the commands that check this project, and what each proves
  GLOSSARY.md              every word this project uses, defined once
  README.md                the full technical write-up
  SECURITY.md              threat model: injection, stolen key, cap bypass, known gaps
  DEMO.md                  the shot-by-shot recording script
  SUBMISSION.md            the hackathon requirements as a checklist
  ROADMAP.md               what the design describes and this slice does not build
  demo.html                a one-page project sheet generated from the recorded runs
  fisc-demo.mp4            the 19-second walkthrough
deployments/
  aevum-testnet-v4.json    the live twelve-contract set: addresses, deploy block, companies
  aevum-testnet-v3.json    the previous record, with its scenario and evidence
  aevum-testnet-v2.json    the v2 set the module list was proven on
  aevum-testnet.json       v1: every address, every evidence hash, the mandate and the balances
contracts/                 Foundry — see contracts/README.md for its own commands
  foundry.toml             Shanghai, solc 0.8.24, vendored libraries
  DECISIONS.md             the decision ledger: why, the evidence, the cost to reverse, the guard
  src/
    CompanyNFT.sol         soulbound identity token; every transfer path reverts
    CompanyRegistry.sol    companyId, module manifest, control epoch
    CompanyFactory.sol     deploys the shared registries; creates a company atomically
    CompanyTreasury.sol    custody; module-only outflow
    ExecutionModule.sol    the settlement chokepoint — the whole security model
    AgentIdentity.sol      persistent agent id, rotatable operator
    AppointmentRegistry.sol company-scoped appointment + dedicated execution key
    MandateRegistry.sol    caps, validity window, lifecycle, UTC spend counters
    ObligationManager.sol  Proposed → Approved → Settled, settle-once
    interfaces/            the registry interface the modules read
    libraries/
      PaymentApprovalLib.sol  the EIP-712 typehash and struct hash
      TimeLib.sol             UTC day and month indices
  test/                    acceptance, units, cap fuzz, invariants, reentrancy, audit regressions
  script/
    Deploy.s.sol           config-driven deploy
    Northstar.s.sol        the spec-shaped demo scenario, local chain
    NorthstarLive.s.sol    the demo against the real token
    Refusals.s.sol         builds the calldata for a real status-0 refusal
    live-northstar.sh      the whole live runbook, with a transaction table
    check-opcodes.py       the Shanghai opcode gate
    config/chain.json      every chain-specific value, no secrets
cfo-runtime/               TypeScript — context → LLM intents → policy engine → executor
  src/
    context/               builds company context from chain state
    model/                 the LLM adapter (the untrusted step)
    policy/                the deterministic engine: re-derives every field, denies with reasons
    executor/              signs an already-authorised payment; never decides
    chain/                 typed chain client and the EIP-712 approval
    evidence/              the local evidence trail
    scenarios/             the Northstar fixture used by `pnpm demo`
    server/                a local HTTP surface for the console
  test/                    182 tests: policy, injection, authority classes, daily caps, fencing, replay
sdk/                       TypeScript — typed client and the MCP surface an external agent is given
  src/client.ts            reads company state; builds create/propose/approve; cannot settle
  src/abi/                 ABIs generated from contracts/out, pinned by test/abi-drift.test.ts
  src/mcp/                 four read tools and one write: propose_obligation
  scripts/sync-abi.mjs     regenerate the ABIs; --check fails on drift
web/
  index.html               the landing page: the claim, its limits, the refusal from both sides
  console.html             the console shell: sidebar, seven routes, both themes of chrome
  js/                      keccak, ABI coder, config, chain reads, API adapter, formatting
  js/screens/              one file per screen: overview, people, treasury, obligations,
                           schedules, approvals, activity
  wallet/                  the additive wallet layer, built to web/dist/wallet.js
  dist/wallet.js           the committed bundle the console loads
```

## Run it

```bash
# Contracts, then the SDK's ABI check against the build they produce: 308 tests, 32 suites,
# 14 invariants over a stateful fuzz campaign, and the comparison that only works once built.
./contracts/script/test.sh

# The runtime. 182 tests, 52 suites, plus a typecheck.
pnpm --filter cfo-runtime verify

# The full scenario with no model key and no network.
pnpm --filter cfo-runtime demo

# The SDK and the MCP surface. 82 tests, no network, no key. The ABI check compares the SDK's
# ABIs against contracts/out, which `contracts/script/test.sh` above builds; FISC_ABI_REQUIRE_BUILD=1
# makes a missing build a failure instead of a skip, so this block cannot pass by not having been
# built. There is no CI on this repository: this block is the check.
FISC_ABI_REQUIRE_BUILD=1 pnpm --filter @fisc/sdk verify:required

# The services: indexer, API and evidence store. 150 tests.
pnpm --filter @fisc/services test

# The console render check: 62 screens across eight configurations, with chromium on PATH.
node web/tools/render-check.mjs

# The spec-shaped scenario on a local Shanghai chain, in tUSD8 (100 → 15 → 85, refuse 30, revoke, refuse).
cd contracts && anvil --hardfork shanghai &
cd contracts && forge script script/Northstar.s.sol --rpc-url http://127.0.0.1:8545 --broadcast
```

To re-run the **v1** scenario against Aevum, put the deployer key in `.secrets/deployer.key` or
`DEPLOYER_PRIVATE_KEY`, then run `contracts/script/live-northstar.sh`. It reads every chain-specific
value from `contracts/script/config/chain.json`. It spends real testnet gas, so it is not part of the
check above. The v4 scenario already ran; its transactions are the record above.

## Documentation

[`docs/ALIGNMENT.md`](docs/ALIGNMENT.md) is the clause-by-clause audit of the build against all six brief documents.

| Topic | Document |
|---|---|
| The commands that check this project, and what each proves | [`docs/START_HERE.md`](docs/START_HERE.md) |
| The words, defined once | [`docs/GLOSSARY.md`](docs/GLOSSARY.md) |
| The full write-up: architecture, denials, evidence, constraints | [`docs/README.md`](docs/README.md) |
| Threat model and the known gaps | [`docs/SECURITY.md`](docs/SECURITY.md) |
| The recording script | [`docs/DEMO.md`](docs/DEMO.md) |
| The judging criteria as a checklist | [`docs/SUBMISSION.md`](docs/SUBMISSION.md) |
| What is designed and not built, in order | [`docs/ROADMAP.md`](docs/ROADMAP.md) |
| The design brief this slice implements, unedited | [`docs/design/README.md`](docs/design/README.md) |
| The v2 contract interfaces, field by field | [`docs/INTERFACES.md`](docs/INTERFACES.md) |
| The SDK, the MCP tools, and the distribution rounding rule | [`docs/SDK.md`](docs/SDK.md) |
| Consequential decisions and their guards | [`contracts/DECISIONS.md`](contracts/DECISIONS.md) |
| Every address and evidence hash, machine-readable | [`deployments/aevum-testnet-v4.json`](deployments/aevum-testnet-v4.json) (live), [`aevum-testnet-v3.json`](deployments/aevum-testnet-v3.json) (previous record), [`aevum-testnet.json`](deployments/aevum-testnet.json) (v1) |

## Originality

The contracts, the runtime, the console and the documents in this repository were written during the
Aevum Builder Challenge. The libraries it builds on were not: OpenZeppelin's ERC-721, EIP-712, ECDSA
and ReentrancyGuard, Foundry and forge-std, `viem`, and the QDay Aevum testnet with its `tUSD8`
stablecoin. They are used as published.

The design package this slice implements — the company OS thesis, the root-namespace requirement, the
domain model, the security invariants — predates the build and is reproduced unedited under
[`docs/design/`](docs/design/README.md), so the build can be checked against the design rather than
against a summary of it. Where this build diverges from it, the divergence is stated in **What is not
shown** above and in [`docs/ROADMAP.md`](docs/ROADMAP.md) rather than quietly dropped.

## A note on names

The product is **Fisc** — Latin for the officer who holds the purse and disburses from it — and it is
a **Programmable Company OS** first: the AI CFO is a role inside the company, not a product standing
on its own. The code keeps the OS vocabulary wherever the names are part of a deployed interface: the
EIP-712 domain is `ProgrammableCompanyOS`, and the contracts are named for what they are
(`MandateRegistry`, `CompanyTreasury`, `ObligationManager`), not for the brand. An agent id, an
appointment and an execution key are three different things throughout the code, and the words are
kept distinct on purpose.

## Licence

MIT. See [`LICENSE`](LICENSE) for the terms and [`NOTICE`](NOTICE) for the third-party code and its
licences.
