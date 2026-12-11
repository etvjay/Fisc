# Programmable Company OS — contracts

Onchain core for an AI CFO that can settle a company's payment obligations from its treasury, but
**cannot** breach the spending caps the company set, and stops the instant its mandate is revoked.

Aevum Builder Challenge (QDay, EVM-compatible testnet, `tUSD8` stablecoin). Solidity `^0.8.24`,
Foundry, OpenZeppelin v5.1.0.

## The one-paragraph model

A company is an identity NFT bound to a permanent `companyId`. Each company gets its own treasury and
its own `ExecutionModule`. The controller appoints an agent and hands it a company-scoped execution
key. The controller signs an EIP-712 `PaymentApproval` offchain; the agent submits it. The module
checks the caller, the signature, the nonce, the deadline, the control epoch, the mandate caps and the
obligation terms — and only then moves funds. The treasury has no other door.

## Layout

```
src/
  CompanyNFT.sol           soulbound identity token; every transfer reverts
  CompanyRegistry.sol      tokenId -> permanent companyId, module manifest, control epoch
  CompanyFactory.sol       deploys shared registries; creates a company in one transaction
  CompanyTreasury.sol      custody; only ExecutionModule can move funds
  ExecutionModule.sol      the single settlement chokepoint (one per company)
  AgentIdentity.sol        persistent agent id, rotatable operator
  AppointmentRegistry.sol  company-scoped appointment + dedicated execution key
  MandateRegistry.sol      per-asset per-tx / daily / monthly caps, validity window, lifecycle, UTC counters
  ObligationManager.sol    obligations (partial settlement) and recurring schedules
  libraries/
    PaymentApprovalLib.sol the EIP-712 typehash and struct hash
    TimeLib.sol            UTC day and calendar-month indices
test/
  AcceptanceTest.t.sol     the nine-point bar, one test per requirement
  Modules.t.sol            unit coverage for registry / lifecycle guards
  CapFuzz.t.sol            property tests that no payment sequence beats the caps
  PartialSettlement.t.sol  a settlement against the remainder, never past it
  RecurringObligations.t.sol  schedules materialise obligations; payment still goes through the gate
  MultiAssetMandate.t.sol  one mandate, several assets, caps per asset
  TimeLib.t.sol            window arithmetic against a real calendar
  invariants/              stateful fuzz handlers + 14 invariants across four suites
script/
  DeployV3.s.sol           config-driven deploy: budget gate, resumable from chain state
  Northstar.s.sol          the demo walkthrough, broadcast to a local chain
  config/chain.json        every chain-specific value
```

## Enforcement model

| Control | Where it is enforced |
|---|---|
| Only the appointed key can settle | `appointments.agentOfKey(companyId, msg.sender)`, module's own `companyId` |
| Only the controller can authorise | EIP-712 signature recovered and compared to `registry.controllerOf` |
| No replay | `nonceUsed[signer][nonce]`, consumed before the transfer |
| No stale approvals | approval embeds `controlVersion`; any control change bumps it |
| Per-tx cap | `amount > perTxCap` reverts |
| Daily / monthly caps | counters keyed by `(companyId, asset, UTC window)`, charged atomically |
| No cap bypass by splitting | counters are company-scoped, not per-call or per-mandate |
| No cap reset by revision | spend counters survive `revise`; only the mandate record is replaced |
| Settle once | obligation `Approved -> Settled` is terminal; `requestId` is one-shot per company |
| Treasury cannot be drained | `CompanyTreasury.execute` is module-only; module address is immutable |
| Cross-company isolation | appointment lookup, treasury, module and counters are all company-scoped |

**Control epoch.** `CompanyRegistry.controlVersion` advances on every appointment change and every
mandate lifecycle change. A `PaymentApproval` carries the epoch it was signed under, so revoking a
mandate, rotating an agent key or revising a mandate instantly invalidates anything already signed.

**Revocation is a durable halt.** `MandateRegistry.revoke` sets a per-company latch. A revoked company
cannot be re-armed by `issue` or `revise` — both revert `CompanyHalted`. Re-granting spending authority
to a halted company is deliberately not a single call; it needs a new company or an explicit contract
upgrade decision. `suspend` is the reversible pause.


**Why splitting can't bypass a cap.** Caps are checked against counters keyed by the company, not the
call. Ten payments of 5 hit the same daily counter as one payment of 50. Running the same trick across
two mandates does not help either: the counters are company-scoped, so a revision inherits them.

## Reproduce

Prerequisites: Foundry. Both steps below are the whole story.

```bash
# 1. Build and run every test (acceptance, unit, fuzz, invariants).
forge test

# 2. The invariant suite alone, with the run summary.
forge test --match-contract InvariantsTest -vv
```

Expected: `13 tests passed, 0 failed` across the 4 invariant suites (14 invariant properties).

### Demo against a local chain

```bash
anvil --silent &
# anvil's publicly documented default account #0 key (test-only, not a secret)
export ANVIL_PRIVATE_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
forge script script/Northstar.s.sol --rpc-url http://127.0.0.1:8545 --broadcast
```

Prints: funded 100 → after a 15 payment treasury 85 / contractor 15 → a 30 payment refused → after
revocation a payment refused → final 85 / 15.

**A refusal here is a real transaction, not a test assertion.** Each refused payment is signed by the
agent's execution key, submitted onchain, and mined with **status 0** — it has a transaction hash
anyone can look up on the explorer, and the revert reason is the contract's own custom error
(`PerTxCapExceeded` for the over-cap payment, `MandateRevoked` for the payment after revocation).
The runbook writes both hashes into `out/live-northstar.md` alongside the successful ones. This is the
claim the project rests on: the caps are not policed by the agent or by a backend, they are enforced by
the contract, and a breach attempt is visible onchain as a failed transaction.

### Deploy

```bash
cp .env.example .env      # sets CHAIN_PROFILE and the deployer key
forge script script/DeployV3.s.sol --rpc-url $RPC_URL --broadcast --legacy
```

Every chain-specific value — chain id, RPC, explorer, `tUSD8` address and decimals, and the gas price
the budget is checked against — lives in `script/config/chain.json`. The deployer key is read from the
env var that file names. Nothing in the contracts or the script assumes a particular network.

`DeployV3` does two things a deploy script has to do before it is trusted with a wallet:

- **It checks the budget before it spends anything.** The remaining work is measured by deploying it
  into a discarded local frame, converted to native token at the configured gas price with a 20%
  margin, and compared with what the deployer holds. A shortfall reverts
  `InsufficientDeployBudget(deployer, balance, required, shortfall)` and no transaction is sent.
  `DEPLOY_DRY_RUN=1` runs the check and stops.
- **It resumes from chain state.** Modules are created at consecutive nonces in a fixed order, so each
  has a computable address and presence is decided by reading code there. Re-running a finished
  deployment is a no-op; re-running a partial one deploys only what is missing and finishes the wiring.
  A set that disagrees with itself is refused rather than built on top of.

`script/rehearse-deploy-v3.sh` proves both on a throwaway anvil: a drained deployer refused without
spending a nonce, a funded one landing the whole set, a second run writing nothing, a deleted
checkpoint still anchoring the set, and a seven-of-eleven partial deploy finished rather than repeated.

## Deliberately out of scope

- No indexer, database, API service or backend. Chain state is the source of truth; the settlement
  event carries every correlated id (`companyId`, `obligationId`, `requestId`, `mandateId`,
  `mandateVersion`, `agentId`, `nonce`, `controlVersion`, `approvalDigest`) so an indexer can be added
  later without contract changes.
- No UI.
- No deployment to a live network. The mock `tUSD8` (8 decimals) stands in.
- No participation instruments, acquisition module, or governance voting. Single-founder control
  behind the NFT.

## What is not verified

- **No live-network deployment.** Everything here was built and tested against a local EVM. There is
  no transaction hash on Aevum, and the real `tUSD8` address has not been used.
- **The reference design docs** (`SYSTEM_DESIGN.md`, `SPEC.md`) were not present on the build machine.
  This implements the interfaces in the task brief; if the docs name different events or error codes,
  they will need reconciling.
- The `tUSD8` mock is a plain ERC-20. Fee-on-transfer and blocklist behaviour is covered against
  dedicated mocks instead: `CompanyTreasury.execute` measures the recipient's balance delta and its
  own, reverting `TransferShortfall` when the payee would receive less than the amount the mandate was
  charged and `TransferOverdraw` when the treasury would lose more, and a blocklisting token makes the
  transfer itself revert. All three unwind the settlement. Not covered: rebasing tokens, whose
  balances change without a transfer.
- **Controllers must be EOAs.** Signature checks use `ECDSA.recover` with no EIP-1271 support, so a
  smart-contract controller (a Safe, say) cannot authorise payments. This is a deliberate scope
  decision, not an accident, but it means a contract-controlled company is not supported.
- **No controller rotation.** `controllerOf` is fixed at creation. A lost controller key bricks that
  company's treasury with no recovery path. Out of scope for the single-founder model.
- **Revocation stops future authorisations, not in-flight ones.** An approval signed before the revoke
  transaction and executed ahead of it still settles; the epoch check stops everything signed *after*
  the control change. That is the correct semantics for a signed authorisation, but it is not a
  "freeze the agent mid-payment" guarantee.
- **Invariant fuzzing covers settlement and lifecycle, not every view.** The stateful handler drives
  settle, tamper, replay, drain attempts, suspend/resume, revision and revocation; view functions are
  covered by unit tests only.
