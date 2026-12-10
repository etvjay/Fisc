# SDK, MCP surface and participation calculation

Three surfaces that let something other than a browser read a Fisc company: a typed TypeScript
client (`sdk/`), an MCP server for external agents (`sdk/src/mcp/`), and a distribution calculator
(`services/src/participation/`). None of the three can move money. The SDK builds transactions for a
wallet the caller owns; the MCP server offers exactly one write, a proposal; the calculator produces a
record of who is owed what and stops there. Settlement stays where it already was — an approved
obligation submitted to `ExecutionModule.executePayment` by an appointed execution key.

That separation is the product's claim, so it is pinned by tests rather than stated here:
`test/abi-drift.test.ts` and `test/client.test.ts` for the SDK, `test/mcp.test.ts` for the tool list,
`test/participation.test.ts` for the arithmetic.

---

## SDK

```bash
cd sdk && pnpm install && pnpm verify     # typecheck + ABIs + 80 tests, no network, no key
```

```ts
import { createFisc, parseAmount, formatAmount } from '@fisc/sdk';

const fisc = createFisc();                       // Aevum testnet, v3 deployment
const company = await fisc.company(2n);          // name, controller, status, manifest, control epoch
const owed = await fisc.obligations(2n, { status: 'Approved' });
const treasury = await fisc.treasury(2n);        // balance, mandate caps, UTC counters, headroom

const prepared = fisc.prepareProposeObligation({
  companyId: 2n,
  beneficiary: '0x08EFc6E91FB293E557FF8D244e3b07AF0fA91c3F',
  amount: parseAmount('0.5', 6),                 // 500000 base units; never a float
  reference: 'invoice-204',                      // becomes the obligation requestId
});
// `prepared` is { to, data, value, chainId }. The caller's wallet signs it; the SDK holds no key.
```

Amounts are `bigint` base units everywhere; where the SDK returns an amount as its own value
(`remainingOf`, headroom), it returns a `Money` carrying both the base units and the decimal string,
and leaves the decimal string `null` for an asset whose decimals the deployment file does not record.
A guessed decimal string is a payment wrong by a factor of a million that looks correct. `parseAmount` rejects anything that is not a plain
non-negative decimal and rejects more precision than the asset allows; `formatAmount` renders base
units back with no float in the path.

### Reads

| Method | Returns | Reads |
|---|---|---|
| `company(companyId)` | name, tokenId, controller, status, paused, controlVersion, manifest, asset | `CompanyRegistry`, `CompanyNFT` |
| `manifest(companyId)` | the nine module addresses and `manifestVersion` | `manifestOf` |
| `treasury(companyId)` | balance, current mandate, UTC spend counters, daily/monthly headroom, halted | `CompanyTreasury`, `MandateRegistry` |
| `obligation(obligationId)` | one obligation, field for field | `obligationOf` |
| `obligations(companyId, {status?})` | obligations proposed for the company | `ObligationProposed` logs, then `obligationOf` |
| `evidence(companyId)` / `evidenceOf(digest)` | decision, actor, class, context and policy hashes, plus the governance version and agent implementation version the decision was made under | `EvidenceRegistry` |
| `instruments(companyId)` / `instrument(id)` | typed participation instruments | `ParticipationRegistry` |
| `participants(companyId)` / `participant(id)` | the company-scoped people and entities | `ParticipantRegistry` |
| `settlements(companyId, toBlock?)` | decoded `PaymentSettled` | the company's `ExecutionModule` |
| `subscribeToSettlements(companyId, fn)` | an unwatch function | `watchContractEvent` on `PaymentSettled` |
| `authorityClass(mandateId, amount, at?)` | `Autonomous` / `Conditional` / `Human` | `MandateRegistry.authorityClass` |
| `remainingOf(obligationId)` | what is still owed, as a `Money` (base units + exact decimal) | `ObligationManager.remainingOf` |
| `obligationSettlements(obligationId)` | every settlement of one obligation, oldest first, with the per-slice amount reconstructed from the cumulative event | `ObligationSettled` logs |
| `schedule(scheduleId)` / `schedules(companyId)` | a standing instruction, field for field | `scheduleOf`, `ScheduleCreated` logs |
| `nextRunAt(scheduleId)` / `runsRemaining(scheduleId)` | the next instant a run may materialise, and how many runs the cap and window leave | `ObligationManager` |
| `mandateAssets(mandateId, at?)` | each covered asset with its OWN caps, counters and headroom | `coveredAssets`, `assetPolicyOf`, `spendOf`, `headroomFor` |
| `isAssetCovered(mandateId, asset)` | whether the mandate can pay in that asset at all | `MandateRegistry.isAssetCovered` |
| `money(asset, amount)` | a `Money`: base units and, when the SDK knows the decimals, the exact decimal string | — |

`obligations()` and `settlements()` read events because the contracts expose no per-company list.
Pass `fromBlock` (the block the company was created in) or `FISC_FROM_BLOCK`; the default is `0`,
correct but expensive on a busy chain. `subscribeToSettlements` requires a polling transport; the
default HTTP transport polls.

### Writes

| Method | Effect |
|---|---|
| `prepareCreateCompany({name, controller})` | factory call; create a company |
| `prepareProposeObligation({companyId, beneficiary, amount, reference, category?, termsHash?, dueDate?})` | record what the company owes |
| `prepareApproveObligation(obligationId)` | the controller's approval of one obligation |

Each returns a `PreparedTransaction`, and `createCompany` / `proposeObligation` /
`approveObligation` sign and send one through a `WalletClient` the caller supplies. There is no
method that calls `executePayment`, `recordDenial`, `revoke` or `consume`, and a test asserts the
client prototype has none.

`requestIdFor(companyId, reference)` = `keccak256("fisc:obligation:<companyId>:<reference>")`, so a
retried proposal is refused onchain by `RequestIdTaken` rather than creating a second obligation.

### Addresses are the deployment file's

`deployments/aevum-testnet-v3.json` is the only place the v3 addresses exist. `loadDeployment()` reads
it from the repository; `parseDeployment()` refuses a missing or malformed address rather than
defaulting. Two tests hold that line: `test/deployment.test.ts` compares every address to the file and
fails if a 40-hex literal appears anywhere in `sdk/src`, and `pnpm abi:check` fails when
`sdk/src/abi/*.json` no longer matches `contracts/out`.

### The drift test

`sdk/src/abi/*.json` is generated from `contracts/out` by `scripts/sync-abi.mjs`. `sdk/src/surface.ts`
is the declared surface the types were written against — every function's canonical signature and
every struct's field order. `test/abi-drift.test.ts` rebuilds each signature from the ABI and compares:
a parameter added, removed, retyped or reordered on either side fails, as does a function appearing in
one and not the other. `test/client.test.ts` completes the loop by decoding each struct through a mock
JSON-RPC that encodes with the real ABI, and asserting the decoded object has exactly the fields the
TypeScript type declares.

---

## MCP server

```bash
cd sdk
FISC_RPC_URL=https://rpc-test.qday.info node --experimental-strip-types bin/fisc-mcp.mjs
```

```json
{ "mcpServers": { "fisc": {
  "command": "node",
  "args": ["--experimental-strip-types", "sdk/bin/fisc-mcp.mjs"]
} } }
```

| Variable | Meaning |
|---|---|
| `FISC_RPC_URL` | JSON-RPC endpoint. Default `https://rpc-test.qday.info`. |
| `FISC_DEPLOYMENT` | Deployment file. Default `deployments/aevum-testnet-v3.json`. |
| `FISC_FROM_BLOCK` | First block to scan for obligation and settlement events. |
| `FISC_EXECUTION_KEY` | Optional. A company-scoped key allowed to propose obligations. |

No key is needed for the read tools. Without `FISC_EXECUTION_KEY`, `propose_obligation` returns the
unsigned transaction and stops; with one, it submits. The key is never logged, and the server takes it
as configuration rather than reading a wallet from disk.

### Tools

| Tool | Kind | Arguments | Returns |
|---|---|---|---|
| `company_overview` | read | `companyId` | name, tokenId, controller, status, paused, controlVersion, manifest, asset |
| `treasury` | read | `companyId` | balance, mandate limits, UTC counters, daily/monthly headroom, halted |
| `obligations` | read | `companyId`, `status?` | obligations with amounts in base units and decimal |
| `evidence_lookup` | read | `companyId` or `settlementDigest` | evidence records: actor, decision, class, context and policy hashes, governance version, agent implementation version |
| `propose_obligation` | **write** | `companyId`, `beneficiary`, `amount`, `reference`, `category?`, `dueDate?` | prepared transaction and request id; a transaction hash when a key is configured |

`companyId` and amounts are strings: ids stay exact above 2^53 and amounts stay integers.

`test/mcp.test.ts` drives the server over a linked MCP transport and asserts the tool set is exactly
these five, that exactly one is a write, that no tool name or schema contains `executePayment`,
`recordDenial`, `approve_obligation`, `revoke`, `settle_payment` or `sign`, and that no tool accepts a
`signature`, `approval`, `nonce` or `privateKey` argument. An MCP client cannot reach settlement
through this surface because the surface has no such door.

---

## Participation calculation

```bash
cd services
pnpm participation --company 2 --from 1764547200 --to 1767225599 \
  --amount 100.000000 --revenue 250.000001 --profit 40.000001 \
  --instruments fixtures/participation/instruments.json \
  --terms fixtures/participation/terms.json \
  --ledger .data/participation.jsonl
```

Online, replace `--instruments <file>` with `--rpc <url>` and the company's instruments are read from
`ParticipationRegistry` in the v3 deployment file. The command computes entitlements and appends one
record; it does not pay anyone and holds no key.

### Inputs

The chain stores each instrument's kind, status, effective window and `termsHash` — never the numbers.
The numbers come from an offchain terms document whose hash is that commitment:

```json
{ "instrumentId": "2", "termsHash": "0x…02", "basis": "revenue", "bps": "1250" }
```

`joinTerms` refuses an instrument with no terms, and refuses terms whose `termsHash` is not the
onchain commitment. A distribution computed from terms the company never committed to would be
unfalsifiable, so it is an error, not a warning.

| Instrument kind | Basis the terms must carry | Gross entitlement |
|---|---|---|
| `Compensation` | `fixed` | `amount` base units |
| `RevenueParticipation` | `revenue` | `floor(revenue × bps / 10000)` |
| `ProfitParticipation` | `profit` | `floor(max(profit, 0) × bps / 10000)` |
| `EquityReference` | `pro-rata` | `floor(distributable × bps / 10000)` |

`pro-rata` is a share of the distributable amount itself, not a weight among a residual pool, so the
formula has no circular dependency and a reader can compute any line without computing the others.

### Rules, in the order they apply

1. **Window.** An instrument participates when its `[effectiveFrom, effectiveUntil]` overlaps the
   period. Otherwise the line is recorded with `exclusion: "outside-period"` and pays nothing.
2. **Status.** `active` participates; `terminated` participates too, because terminating an instrument
   must not delete what it accrued, and the line carries a note saying the chain does not timestamp
   termination. `suspended` is excluded (`"suspended"`); `proposed`, `accepted` and `expired` are
   excluded (`"not-in-force"`). Excluded lines stay in the record with a zero, so a reader sees who
   was left out rather than having to notice an absence.
3. **Order.** Entitlements are admitted in ascending `instrumentId`. That is the only order that does
   not depend on how a caller sorted the input; reversing the input produces a byte-identical record.
4. **Arithmetic.** Every division is `base × bps / 10000` in integer base units, which truncates
   toward zero and is therefore floor for the non-negative amounts accepted here. No float exists in
   the module.
5. **Saturation.** Each entitlement is capped at what remains of the distributable amount. A gross
   claim that cannot be covered is recorded as `clamped`, and the uncovered part is summed into
   `totals.unfunded`.
6. **Remainder.** `totals.residual = distributable − Σ entitlements`, and it stays with the company.
   It is not redistributed: awarding a rounding unit to one of two equal claims would be an arbitrary
   preference between them, and the company is the only party with a defined claim on what was not
   allocated.

The invariant that follows: `Σ entitlements ≤ distributable` always, and
`Σ entitlements + residual = distributable` exactly. Both are asserted on every record, including 200
generated term sets in `test/participation.test.ts`, some of which deliberately overclaim the pool.

### Worked example

Company 2, period `2025-12-01T00:00:00Z`–`2025-12-31T23:59:59Z` (`1764547200`–`1767225599`).
Distributable **100.000000 tUSD8**, period revenue **250.000001**, period profit **40.000001**.

| # | Participant | Basis | Formula | Gross | Entitlement |
|---|---|---|---|---|---|
| 1 | `0x08EF…1c3F` | fixed | 30.000000 | 30,000,000 | 30,000,000 |
| 2 | `0xA7e2…2051` | revenue 1250 bp | `250000001 × 1250 / 10000` = 31,250,000.125 | 31,250,000 | 31,250,000 |
| 3 | `0x1165…3Aa2` | profit 2000 bp | `40000001 × 2000 / 10000` = 8,000,000.2 | 8,000,000 | 8,000,000 |
| 4 | `0x54FB…87ef` | pro-rata 1000 bp | `100000000 × 1000 / 10000` | 10,000,000 | 10,000,000 |
| 5 | `0x68F3…49DC` | pro-rata 1000 bp | `100000000 × 1000 / 10000` | 10,000,000 | 10,000,000 |
| 6 | `0x75FB…8330` | pro-rata 1000 bp | `100000000 × 1000 / 10000` | 10,000,000 | 10,000,000 |

Totals: gross 99,250,000 · entitled **99,250,000** · unfunded 0 · residual **750,000**
(0.750000 tUSD8). The two truncated fractions — 0.125 and 0.200 base units — are inside that
residual, which is why it is 0.75 rather than 0.425 of unallocated pool plus dust: the record never
separates the two, because both belong to the company and neither may be paid to a participant.

Record hash: `0x07d0094843da2a0a7a44feab84251344f22eb414caabdef17bc2f5c5b71d0bc9`. Change any field
of that record and the hash no longer verifies; the ledger refuses to read it.

### The record

```json
{
  "version": 1,
  "companyId": "2",
  "asset": { "symbol": "tUSD8", "address": "0x4565…3483", "decimals": 6 },
  "period": { "from": "1764547200", "to": "1767225599" },
  "distributable": "100000000",
  "bases": { "revenue": "250000001", "profit": "40000001" },
  "rounding": { "direction": "down", "basisPoints": "10000", "dustRecipient": "company", "rule": "…" },
  "lines": [ { "instrumentId": "1", "participant": "0x…", "kind": "compensation", "basis": "fixed",
               "termsHash": "0x…", "formula": "fixed 30000000", "gross": "30000000",
               "entitlement": "30000000", "clamped": false, "exclusion": null, "note": null } ],
  "totals": { "gross": "99250000", "entitled": "99250000", "unfunded": "0",
              "residual": "750000", "participants": 6 },
  "hash": "0x07d0094843da2a0a7a44feab84251344f22eb414caabdef17bc2f5c5b71d0bc9"
}
```

`hash` is `keccak256` of the canonical JSON of the record without `hash`: object keys sorted, no
whitespace, arrays in order. The ledger (`services/src/participation/store.ts`) is append-only JSONL,
appends only what verifies, and re-verifies on every read, so an edited line reports itself instead of
returning a plausible number.

### What the calculation does not do

- **It does not pay.** Entitlements become obligations through the existing path: propose, approve,
  then settle through the mandate. A distribution record is evidence, not authority.
- **It is per period, not cumulative.** Two periods with the same terms produce two records; nothing
  prevents a caller from distributing the same revenue twice. The hash makes the second one visible,
  not impossible.
- **Revenue and profit are offchain inputs.** The chain holds participation terms as a hash; it holds
  no revenue statement. The record commits to the figures used, so a later auditor can re-derive the
  numbers and dispute them — but the record is only as honest as the accounting that produced it.
- **It does not split a fluctuation.** An instrument suspended mid-period is treated as suspended for
  the whole period, because the contract stores a status, not a status history.
