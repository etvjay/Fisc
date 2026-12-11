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
pnpm keygen                                          # evidence keyring, 0600, refuses to overwrite
FISC_DB=.data/fisc.sqlite pnpm index                 # backfill from block 5354230, then catch up
pnpm key issue --company 1 --role controller         # one API key; the token is printed once
FISC_DB=.data/fisc.sqlite pnpm serve                 # Company API on http://127.0.0.1:8788
pnpm verify                                          # typecheck + 150 tests, no network
```

`pnpm index` prints the windows it read and the cursor it reached. No chain key is read and none is
needed: every chain call is a read.

The API requires a bearer token on every route. A local console session that does not want to
manage keys starts the server with `FISC_AUTH=development` — it serves anonymously and refuses to
bind to anything but loopback.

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
| `src/api/` | The read model, the HTTP surface, and the field-scoping layer (`scope.ts`) |
| `src/auth/` | API keys (issued, hashed, revoked) and the role/route matrix |
| `src/evidence/` | Context storage keyed by settlement digest, sealed with AES-256-GCM, verified on read |
| `src/participation/` | Integer-only distribution calculation, its terms join, and a hash-verified ledger — `pnpm participation` |
| `fixtures/` | Real logs recorded from Aevum testnet, so the offline suite folds real events |
| `scripts/record-fixture.ts` | How the fixtures were produced |

## What is only proven against fixtures

- **v2.** The contracts are still being written. v2 event handling is tested with constructed events
  from `docs/INTERFACES.md`, not captured ones. When v2 deploys, re-run `scripts/record-fixture.ts`.
- **v2 `PaymentSettled`.** `INTERFACES.md` adds two arguments without publishing the new signature, so
  no v2 `PaymentSettled` is registered. Such logs would be stored raw and counted in
  `unrecognizedEvents` rather than decoded against a guessed layout.
- **v4 schedules and governance versions.** `fixtures/v4-*.json` is the live v4 run recorded from chain
  44005, and `test/schedule.test.ts` indexes it to assert `unrecognizedEvents === 0`. A clean
  `pnpm index` over the same blocks prints the same zero; if a new event type ever appears, that test
  and the index run both move, which is the point of asserting the count rather than the decoders.

## Offchain security

Two controls, both at the layer that owns the data.

**Access control is enforced at the router.** A key is issued by `pnpm key issue` for one role
(`worker`, `auditor`, `investor`, `counterparty`, `controller`, `ops`) and one company scope, and is
stored as the SHA-256 of a 256-bit token. Every route answers `401` without a valid key and `403`
for an out-of-scope company or a role that may not read the route; `src/auth/policy.ts` holds the
matrix and `test/auth.test.ts` holds it to the HTTP status codes. Every `200` carries an `access`
block naming the key, role, scope and the fields that were removed.

**Field scoping lives in the projection layer**, not in SQL and not in the console:
`src/api/scope.ts` whitelists the fields each role receives, so a field added to a view is invisible
to a role that was not given it. Workers and counterparties see only the obligations and approvals
that pay the participant account their key names, and the company record is reduced to identity.
Where `ParticipantRegistry` has a record for that account, `identity` names it; where it does not,
the response says so rather than inferring an identity from an address.

**Evidence is sealed at rest** with AES-256-GCM under a key from `FISC_EVIDENCE_KEY` or the keyring
`pnpm keygen` writes. The plaintext hash is computed before encryption, so the onchain commitment
still verifies; a record that will not decrypt is refused with `evidence_undecryptable` rather than
served as bytes. Each row stores the `key_id` that sealed it, `pnpm rotate` adds a key,
`pnpm reencrypt` seals existing rows under the active one, and records sealed under a retired key
stay readable while the keyring still holds it.

## What this package does not do

- No user accounts. A key is the caller: one role, one company scope, no sessions.
- No writes except `POST /companies/:id/run`, which forwards to the CFO runtime and refuses an answer
  that names a different company.
- No accounting. It reports what the chain emitted; it does not decide whether an invoice was honest.
