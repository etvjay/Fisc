# Start here (for agents and judges)

Fisc is the finance officer of a company that exists onchain: an AI agent proposes payments, a
deterministic policy engine and an onchain execution module decide which may happen, and the company
can withdraw the agent's authority in one transaction. The words are defined in
[`GLOSSARY.md`](GLOSSARY.md).

## Run this, in this order

1. `cd contracts && forge test` — about 15 seconds, needs Foundry, no keys, no network. Runs the
   acceptance, unit, cap-fuzz, invariant, reentrancy and audit-regression suites.
2. `cd cfo-runtime && pnpm install && pnpm verify` — about 5 seconds after install, needs Node 22.18 or
   newer. Typechecks, then runs the runtime suites: policy, injection, daily caps, fencing, replay,
   adapter, server.
3. `cd cfo-runtime && pnpm demo` — under a second, no model key and no network. Runs the whole
   Northstar scenario against a recorded chain fixture and exits non-zero if any expected outcome does
   not occur.
4. These three commands are enough to judge the build. Nothing above spends funds or needs a wallet.

If you want to read the live chain rather than a local run, the commands are in the README under
**Start here**, and they are read-only `cast call`s against `https://rpc-test.qday.info`. The live set
is v4: twelve modules and companies 1–6, one completed acquisition and one recovery rotation. The
factory's `companyCount()` reads eight, because companies 7 and 8 were created later in `tFISC`: 7 is a
halted first attempt and 8 is the spec-scale run. Company 7 is a limitation, not part of the record.

## What each command proves, and what it does not

| Command | Proves | Does not prove |
|---|---|---|
| `forge test` | Every enforcement rule holds under unit, fuzz and invariant testing; a broken rule fails a named test | That the deployed bytecode is the tested bytecode — see the note below |
| `pnpm verify` | The policy engine denies every intent that disagrees with chain state; a hijacked or injected model cannot reach a payment | That the model is trustworthy. The design does not depend on it |
| `pnpm demo` | The whole loop runs offline and deterministically: context → intents → policy → allow/deny with reasons | Anything about the live chain |
| `cast call` reads in the README | The deployment is real and in the state described: eight companies on the factory — 1–6 the v4 record, 7 a halted attempt, 8 the spec-scale run — obligation 1 fully settled in four slices, company 1's controller the acquirer that completed the acquisition | That a payment would succeed. A successful `eth_call` of a settlement is a prediction, not a settlement |
| The evidence table in the README | Specific transactions happened, with those senders, at those blocks, with those gas costs | That the business reason behind them was sound. A settlement is not proof an invoice was honest |

## What is skipped, and why

- **The live scenario run.** `contracts/script/live-northstar.sh` deploys and spends testnet gas. It is
  the script that produced the evidence table, and it is deliberately not part of the check above.
- **The LLM adapter's live mode.** `pnpm demo` uses a recorded model transcript, because a live model
  call needs a key and is non-deterministic. The injection case is recorded with a model configured to
  obey, which is the outcome that matters: the payment is still denied.
- **An audit.** There has not been one. Tests and an internal review are not an audit.

## Where the truth is kept

- Every address and evidence hash, machine-readable: [`../deployments/aevum-testnet-v4.json`](../deployments/aevum-testnet-v4.json) for the live set, and the v1, v2 and v3 records beside it for the earlier exhibits.
- The decision ledger — why each consequential call was made, the evidence it rested on, the cost to
  reverse it, and the guard left behind: [`../contracts/DECISIONS.md`](../contracts/DECISIONS.md).
- The threat model and the known gaps: [`SECURITY.md`](SECURITY.md).
- What is real and what is not, stated plainly: the README section **What is not shown**.
- Two earlier refusal hashes were withdrawn from the evidence table because they reverted at the caller
  check, not at the cap. The README says which ones and why. Do not read `0x3b0f2758…` or
  `0x7d101805…` as cap or revocation evidence.

## The one thing to check if you check nothing else

That a refusal on this chain is a real transaction. Open
`0x9da172d6…d1d1` on the explorer: `status 0`, sent by `0x24eEAf41…6199`, gas paid. Replay its
calldata from that same sender against the block before it and it reverts
`PerTxCapExceeded(2000000, 1000000)`. That is the product in one line: a 2.0 payment against a 1.0
mandate, refused by the contract, on a public chain, with a receipt.
