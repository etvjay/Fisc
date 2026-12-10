# sdk/

A typed TypeScript client over the deployed Fisc contracts, and the MCP server an external agent is
given. The full specification — the SDK surface, the MCP tools, and why there is no settlement tool —
is [`../docs/SDK.md`](../docs/SDK.md).

```bash
pnpm install
pnpm verify          # typecheck, ABI drift check, 80 tests; no network, no key
pnpm mcp             # the MCP server on stdio
pnpm abi:sync        # regenerate src/abi/*.json from contracts/out after a contract change
```

What this package will not do: sign a payment. It reads chain state, builds `createCompany`,
`proposeObligation`, `approveObligation` and the three schedule transactions for a wallet the caller
owns, and has no method that reaches `executePayment` or `markSettled` — the latter is callable only by
a company's `ExecutionModule`, so a client wrapper around it could only revert.

Settlement depth is part of the read surface: `remainingOf(id)` returns what is still owed as a
`Money` (base units and an exact decimal string, never one mistaken for the other),
`obligationSettlements(id)` reconstructs the per-slice history from the cumulative `ObligationSettled`
event, and `mandateAssets(mandateId)` lists each covered asset with its own caps and headroom rather
than the primary asset's.

Addresses come from [`../deployments/aevum-testnet-v4.json`](../deployments/aevum-testnet-v4.json) at
load time and are never copied into code. The previous record,
[`../deployments/aevum-testnet-v3.json`](../deployments/aevum-testnet-v3.json), still loads by passing
`path` (or `FISC_DEPLOYMENT`).
