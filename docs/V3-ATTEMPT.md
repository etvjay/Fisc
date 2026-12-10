# The v3 attempt: what failed, and what was learned

**Superseded as history, not as status.** The attempt described here failed on 2026-12-10 at 17:35 for
want of gas. It was retried the same evening once the wallet was funded, and **v3 is now deployed and
exercised** — see [`deployments/aevum-testnet-v3.json`](../deployments/aevum-testnet-v3.json) and
[`contracts/script/V3Live.s.sol`](../contracts/script/V3Live.s.sol). The addresses below are the failed
attempt's remnants and are **not** the live set; do not read them as a deployment.

This page is kept because the four defects it found are properties of the deploy tooling and this
chain, and a reader about to retry a deploy will hit every one of them.

The first attempt ran out of gas. A v3 pass was commissioned to close the domain-model gaps against
SPEC — participants, required obligation and appointment fields, lifecycle enums, an
allowed-recipient list. The contracts were written and green, but the set cost 0.0257 tQDAY against a
0.0131 balance.

## What was built and is on main

The contracts and their tests are real and green: 160 tests over 16 suites, the Shanghai opcode gate,
and the doc/build topic guard. `Contracts/src` gained `ParticipantRegistry.sol`; `ObligationManager`
gained `dueDate`, `termsHash`, and the `totalAmount`/`beneficiary`/`settledAmount` naming;
`AppointmentRegistry` gained `appointmentId`, `expiresAt`, the mandate link and a status enum;
`CompanyRegistry` gained `CompanyStatus`; `MandateRegistry` gained `setRecipientAllowed`; and
`EvidenceRegistry` gained `actor`, `controlVersion` and `storageRef`.

Two engineering calls were made deliberately and are documented in `docs/INTERFACES.md` §9. `Funded` is
an attestation of solvency, not a gate — gating settlement on it would force a human to act before a
payment the agent is permitted to make alone, which would defeat the autonomous class. And `companyId`
stays `uint256` rather than `bytes32`: it is an opaque permanent identifier either way, and the change
lands in every event topic, mapping key, indexer column and API path across four codebases for no
behavioural gain. Both are recorded as deviations rather than presented as conformance.

## What is on chain, and what is wrong with it

Nine contracts have code at these addresses on Aevum testnet 44005:

| Contract | Address |
|---|---|
| CompanyRegistry | `0xd7a00a0f297753f14e106d649008c8572b25b8f8` |
| CompanyNFT | `0x05746c68184d1ab8cedaa5bd13a4e9004a014004` |
| FounderGovernance | `0x7c6b320ac7188396599cf6c6920a6320457a099e` |
| AgentIdentity | `0x348eae0be6b8a5c3fd7fdf7900e1e38467903521` |
| AppointmentRegistry | `0x94159e6233475749d5e3d90d06d17fc5a70ed785` |
| MandateRegistry | `0x5004d6ac1b4219ed786b6ff6d475c98841c25425` |
| ObligationManager | `0x28c03b6e25abe6c41eba0983a008059a4a57b7f3` |
| ParticipantRegistry | `0xd154d1dd6c2b8ce52fc61e3c58277ffe5509393b` |
| CompanyFactory | `0x00cab4a2cce5c031fd67e5fe85d14aebfd26c619` |

`ParticipationRegistry` and `EvidenceRegistry` have no code. The factory is bound to the NFT, the
registry and the governance, but reading `evidence()` and `participation()` on it reverts, so the
factory on chain is not the coherent set its wiring suggests. No company was created: `controllerOf(1)`
reverts `UnknownCompany(1)`.

## Why it stopped, in order of discovery

**1. The deploy script asks for more than the wallet holds.** A full v3 set costs about **25.75M gas**,
or 0.0257 tQDAY at the 1 gwei floor. The controller held 0.0131. The first broadcast deployed seven
modules and stopped. This is a defect in `DeployV3.s.sol`: it does not check the deployer balance
against its own estimate before broadcasting, and it spends the whole set in one transaction stream
with no resumable checkpoint.

**2. Failed transactions wedged the nonce.** The transactions signed when the account was underfunded
stayed in the node's pool occupying nonce 43 onwards. Every later attempt — including `forge script
--resume` — failed with `could not replace existing tx`, and nothing mined for roughly twenty minutes.
It was cleared by replacing nonce 43 with a 21,000-gas self-send at 2 gwei, after which 1 gwei worked
again.

**3. The RPC endpoint is unreliable under this load.** Reads and writes time out. Several transactions
reported as failed by `cast send` had in fact mined minutes later, and `forge` warns
`has not been mined after 120s` while the transaction is still pending rather than dead. Every state
claim in this document was taken from a chain read, never from a broadcast log, because of exactly this.

**4. Gas ran out before coherence.** About 0.015 tQDAY was spent. Across the three keys this project
holds, roughly 0.009 remains, against an estimated 0.008 to finish the modules, create a company and run
the scenario — with no slack for a dropped transaction, and every retry spending real gas. tQDAY is not
mintable by this project and the faucet is exhausted.

Continuing would have risked leaving the submission pointing at an incoherent system. Stopping and
shipping the verified v1 and v2 deployments is the better trade, and it is the fallback that was agreed
before the attempt began.

## What a v3 would need to finish

1. ~~**A deploy script that budgets before it broadcasts.**~~ **Done.** `DeployV3.s.sol` measures the
   remaining work by deploying it into a discarded local frame, converts that to native token at the
   configured gas price with a 20% margin, and reverts `InsufficientDeployBudget(deployer, balance,
   required, shortfall)` before the first transaction. A `DEPLOY_DRY_RUN=1` run stops after the check.
2. ~~**A resumable deploy keyed on what is already on chain.**~~ **Done.** `SystemBootstrap.complete`
   takes the set that already has code, deploys only what is missing, wires only what is unwired, and
   refuses a set that disagrees with itself. `DeployV3` recovers the anchor from the deployer's nonce
   stream and identifies slot 0 by probing for `companyCount()`, so a resume works with no checkpoint
   file at all. The factory is part of that reuse rather than assumed fresh. `FinishV3.s.sol` is kept
   only as the record of the first attempt; `DeployV3` supersedes it.
3. **Fresh gas**, roughly 0.02 tQDAY, which this project cannot obtain on this chain. Unchanged.
4. Then the migration and the scenario, both already scripted. Unchanged.

The rehearsal that proves 1 and 2 is `contracts/script/rehearse-deploy-v3.sh`: a throwaway anvil, a
drained deployer that must be refused without spending a nonce, a funded deployer that lands the whole
set, a second run that must write nothing, a deleted checkpoint that must still anchor the set, and a
seven-of-eleven partial deploy that must be finished rather than repeated.

## The SPEC gaps that remain open

Because v3 did not ship, these are still true of the deployed system and of v2:

| Clause | Gap |
|---|---|
| SPEC 4.4 | No participant entity in the deployed system |
| SPEC 4.9 | Obligation lacks `dueDate`, `termsHash`, `settledAmount`; uses `amount`/`recipient` |
| SPEC 4.7 | Appointment lacks `appointmentId`, `expiresAt`, the mandate link, a status enum |
| SPEC 5.1 | Company lifecycle is a pause flag and a halt latch, not an enum |
| SPEC 5.6 | No `Funded` state |
| SPEC 4.8 | Recipient caps, not allowed-recipient rules |
| SPEC 4.12 | Evidence lacks `actor` and a retention reference |
| SPEC 4.1 | `companyId` is `uint256`, documented deviation |

The code that closes every one of these is on `main` and tested. It is not deployed.
