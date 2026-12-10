# sdk/

A typed TypeScript client over the deployed Fisc contracts, and the MCP server an external agent is
given. The full specification — the SDK surface, the MCP tools, and why there is no settlement tool —
is [`../docs/SDK.md`](../docs/SDK.md).

```bash
pnpm install
pnpm verify          # typecheck, ABI drift check, 48 tests; no network, no key
pnpm mcp             # the MCP server on stdio
pnpm abi:sync        # regenerate src/abi/*.json from contracts/out after a contract change
```

What this package will not do: sign a payment. It reads chain state, builds `createCompany`,
`proposeObligation` and `approveObligation` transactions for a wallet the caller owns, and has no
method that reaches `executePayment`.

Addresses come from [`../deployments/aevum-testnet-v3.json`](../deployments/aevum-testnet-v3.json) at
load time and are never copied into code.
