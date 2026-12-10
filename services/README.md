# services/

The offchain half of Fisc: a financial indexer that folds chain events into projections, a Company
API that reads them, and an evidence service that pairs a settlement's onchain commitment with the
offchain context it hashes.

`ARCHITECTURE.md` section 6 and `SYSTEM_DESIGN.md` section 9 describe these services. `ROADMAP.md`
lists "indexer and reconciliation" and "evidence registry" as designed-not-built; this package builds
them. The API surface is `docs/INTERFACES.md` section 8, documented in [`../docs/API.md`](../docs/API.md).

## Run it

```bash
pnpm install
FISC_DB=.data/fisc.sqlite pnpm index     # backfill from block 5354230, then catch up
FISC_DB=.data/fisc.sqlite pnpm serve     # Company API on http://127.0.0.1:8788
pnpm verify                              # typecheck + 39 tests, no network
```

`pnpm index` prints the windows it read and the cursor it reached. Neither command needs a key: every
chain call is a read.

## The three properties worth checking

**Log ranges never exceed 1,000 blocks.** The platform's `eth_getLogs` cap. `readLogsRange` splits by
it and `getLogs` throws rather than asking for more; `test/indexer.test.ts` asserts the widest range
ever requested. A backfill of the live v1 deployment is two windows.

**A reorg cannot create false finality.** The cursor records a block *hash*, and every resume verifies
it against the chain. On a mismatch the indexer walks back to the last block whose hash still matches,
deletes every projection above it, and re-reads forward. Proven two ways: against a synthetic reorg in
the test suite, and against the live chain by corrupting a stored hash and watching the rewind happen.

**Chain state stays authoritative.** Every response that comes from the indexer is labelled
`"source": "projection"` with the block it is current to. Treasury balances are re-read from the chain
and labelled `"chain"`. Cap headroom is computed from projected counters and labelled advice, because
the contract re-checks it at settlement. The API is never the only thing deciding whether a payment
may happen.

## Layout

| Path | What it is |
|---|---|
| `src/chain/` | JSON-RPC with the log-range cap, plus a `FakeChain` that enforces the same cap so tests cannot pass on behaviour the platform rejects |
| `src/indexer/` | Event decoding, the projection fold, and the cursor/reorg logic |
| `src/abi/` | The event table. v1 signatures are checked against real topic0s from the live chain; v2 only where `INTERFACES.md` states them exactly |
| `src/db/` | SQLite schema via `node:sqlite` — no native build |
| `src/api/` | The read model and the HTTP surface |
| `src/evidence/` | Context storage keyed by settlement digest, verified on read |
| `fixtures/` | Real logs recorded from Aevum testnet, so the offline suite folds real events |
| `scripts/record-fixture.ts` | How the fixtures were produced |

## What is only proven against fixtures

- **v2.** The contracts are still being written. v2 event handling is tested with constructed events
  from `docs/INTERFACES.md`, not captured ones. When v2 deploys, re-run `scripts/record-fixture.ts`.
- **v2 `PaymentSettled`.** `INTERFACES.md` adds two arguments without publishing the new signature, so
  no v2 `PaymentSettled` is registered. Such logs would be stored raw and counted in
  `unrecognizedEvents` rather than decoded against a guessed layout.

## What this package does not do

- No authentication or company-scoped authorisation. It binds to loopback and is a demo surface.
- No writes except `POST /companies/:id/run`, which forwards to the CFO runtime and refuses an answer
  that names a different company.
- No accounting. It reports what the chain emitted; it does not decide whether an invoice was honest.
