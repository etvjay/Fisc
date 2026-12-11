# Company API

The read surface over the Fisc financial indexer, plus one command that proposes a payment.

Fourteen endpoints and `/health`, per `docs/INTERFACES.md` section 8. Read-only except
`POST /companies/:id/run`, which does not decide anything: it forwards to the CFO runtime, which
proposes; the policy engine and the contract decide.

This HTTP API is for the console and for operators. An external agent should not be given it: its
typed counterpart is the **[SDK and MCP surface](SDK.md)**, which reads chain state directly, exposes
exactly one write (propose an obligation), and has no settlement tool at all. That document also
specifies the participation distribution calculation and its rounding rule.

**Chain state is authoritative. Every cached number says so.** A response that comes from the
indexer is labelled `"source": "projection"` and carries the block it is current to, so a caller can
tell a cache from a fact. A caller must never treat this API as the thing that permits a payment: the
`ExecutionModule` re-checks the appointment, mandate, caps, nonce and signature at settlement time.

Every example below was captured from the live server against QDay Aevum testnet (chain `44005`) at
block 5355684. Amounts are integer base units of `tUSD8`, **6 decimals**, so `1 000 000` base units is
`1.0 tUSD8`; every amount this API returns is base units and is never rounded. Timestamps are RFC 3339
UTC.

## Run it

```bash
cd services && pnpm install
pnpm keygen                                             # evidence keyring, mode 0600, refuses to overwrite
FISC_DB=.data/fisc.sqlite pnpm index                    # backfill from block 5354230 and catch up
pnpm key issue --company 1 --role controller            # issues one API key, prints the token once
FISC_DB=.data/fisc.sqlite pnpm serve                    # http://127.0.0.1:8788, authentication required
```

| Variable | Meaning |
|---|---|
| `FISC_DEPLOYMENT` | Deployment manifest. Default `deployments/aevum-testnet.json`. |
| `FISC_DB` | SQLite file. Default `.data/fisc.sqlite`. |
| `FISC_RPC` | Override the manifest's RPC URL. |
| `FISC_PORT` | API port. Default `8788`. |
| `FISC_HOST` | API bind address. Default `127.0.0.1`. |
| `FISC_RUNTIME_URL` | CFO runtime base URL, for `POST /companies/:id/run`. Absent disables it. |
| `FISC_NO_CHAIN` | `1` serves strictly from the projection. |
| `FISC_AUTH` | `required` (default) or `development`. |
| `FISC_EVIDENCE_KEY_FILE` | Evidence keyring path. Default `.data/evidence.key`. |
| `FISC_EVIDENCE_KEY` | A single evidence key inline, base64 or hex. Overrides the file. |

No chain key is read and none is needed: every chain call here is a read.

---

## Authentication and access

Every route below is authenticated. A caller presents a bearer token issued by
`pnpm key issue`:

```bash
pnpm key issue --company 1 --company 2 --role auditor --label "Acme audit"
#   issued k_262372ab  role=auditor  companies=1,2  label="Acme audit"
#   token: <48 characters, shown once>

curl -H "authorization: Bearer <token>" http://127.0.0.1:8788/companies/1
```

The token is 256 bits from `randomBytes` and only its SHA-256 is stored, so a copy of the database
does not hand anyone a working key. Revoking is `pnpm key revoke --id k_262372ab`, and takes effect
on the next request. There is no account system and no user database: a key *is* the caller, and it
carries one role and one company scope.

**Status codes.** Every route answers these before anything else:

| Status | When | Body |
|---|---|---|
| `401` | No token, a malformed token, an unknown token, or a revoked one. | `{ "error": "unauthorized", "message": "..." }` with `WWW-Authenticate: Bearer realm="fisc-company-api"` |
| `403` | The token is valid but not scoped to the company (`company_out_of_scope`), or the role may not read the route (`role_not_permitted`). | `{ "error": "forbidden", "reason": "...", "message": "...", ... }` |

An out-of-scope company answers `403` whether or not it exists, so a key cannot enumerate company
ids by watching 404s turn into 403s. `permittedRoles` on a `role_not_permitted` body names the roles
that may read the route.

**What each role may read.**

| Route | controller | auditor | ops | investor | counterparty | worker |
|---|---|---|---|---|---|---|
| `/health`, `/companies`, `/companies/:id` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `/companies/:id/agents` | ✓ | ✓ | ✓ | 403 | 403 | 403 |
| `/companies/:id/treasury` | ✓ | ✓ | ✓ | ✓ | 403 | 403 |
| `/companies/:id/obligations` | ✓ | ✓ | ✓ | ✓ (no beneficiary) | own rows | own rows |
| `/companies/:id/approvals` | ✓ | ✓ | ✓ | 403 | own rows | own rows |
| `/companies/:id/participants` | ✓ | ✓ | ✓ | 403 | own record | own record |
| `/companies/:id/denials` | ✓ | ✓ | ✓ | 403 | 403 | 403 |
| `/companies/:id/activity` | ✓ | ✓ | ✓ | 403 | 403 | 403 |
| `/settlements/:digest/evidence` | ✓ | ✓ | 403 | 403 | 403 | 403 |
| `POST /companies/:id/run` | ✓ | 403 | ✓ | 403 | 403 | 403 |

"Own rows" means matched against the participant account the key was issued with
(`--address 0x...`), which worker and counterparty keys must carry. Redaction is by whitelist: a
role receives the fields listed for it and nothing else, so a field added to a view tomorrow is
invisible to a role that was not given it today.

**The `access` block.** Every `200` carries one, so a reader can tell a redacted answer from a
complete one:

```json
"access": {
  "authenticated": true,
  "keyId": "k_1a2b3c4d",
  "keyLabel": "Acme audit",
  "role": "auditor",
  "companyScope": ["1", "2"],
  "redacted": ["controller"]
}
```

`redacted` names the fields this role did not receive. It is empty when nothing was removed.

**Worker identity.** An obligation names a beneficiary address; a participant record names an
account. Where the two match, `GET /companies/:id` returns
`identity: { address, participant, note }` resolving one to the other. Where they do not — an
address never registered, or a deployment with no `ParticipantRegistry` — `participant` is `null`
and `note` says exactly why. No identity is ever inferred from an address alone.

**Development mode.** `FISC_AUTH=development` serves every company anonymously as a controller,
which is what the console needs locally. It refuses to bind to anything but `127.0.0.1`/`::1`, and
refuses `listen()` with no host at all (which binds every interface); that refusal throws rather
than warning, because a warning in a log is not a control. The default for `pnpm serve` is
`required`.

---

## `GET /health`

Liveness plus the indexer's position. `lagBlocks` is stated rather than hidden, because a caller
deciding something needs to know how stale the projection is.

```json
{
  "ok": true,
  "chainId": 44005,
  "network": "QDay Aevum Testnet",
  "uptimeSeconds": 9,
  "indexer": {
    "cursorBlock": 5355684,
    "cursorHash": "0x6c91bc5782fb23a5bceab48065ea65be030bb33783949454cd69ba671c7d2dcd",
    "headBlock": 5355685,
    "lagBlocks": 1,
    "events": 35,
    "unrecognizedEvents": 0,
    "rpcReachable": true
  },
  "authority": {
    "statement": "chain state is authoritative; projections and headroom are advisory"
  },
  "runtime": { "configured": true },
  "access": {
    "authenticated": true,
    "keyId": "k_1a2b3c4d",
    "keyLabel": "Acme audit",
    "role": "auditor",
    "companyScope": ["1", "2"],
    "redacted": []
  }
}
```

`unrecognizedEvents` counts logs whose `topic0` matches no signature in the ABI table. They are kept
raw in `chain_events` rather than dropped, so an event the indexer does not understand is visible.

---

## `GET /companies`

Both live companies, newest id last. The full identity of a company is `GET /companies/:id`.

```json
{
  "companies": [
    { "companyId": "1", "tokenId": "1", "name": "Northstar Labs", "controller": "0x001c53d03b30014d40bEB873E391307993c16BEd",
      "treasury": "0x830efE27a5ebF614de6E189e448cF60712A955EE", "executionModule": "0xBe87768E818EF642A615150FD2f5D6F64b2a3f2e",
      "manifestVersion": 2, "createdAt": "2026-12-10T14:38:14Z", "createdBlock": 5354230,
      "createdTx": "0xd302e2e5c4fc51f727808729b34bd838f131aa7ee6e65fe7001ed305fe337a8f" },
    { "companyId": "2", "tokenId": "2", "name": "Northstar Ops", "...": "..." }
  ],
  "provenance": { "source": "projection", "indexedThroughBlock": 5355684, "lagBlocks": 0 }
}
```

---

## `GET /companies/:id`

Identity, governance, control epoch, treasury and manifest version. Real response for company 1, the
revoked exhibit:

```json
{
  "companyId": "1",
  "tokenId": "1",
  "name": "Northstar Labs",
  "controller": "0x001c53d03b30014d40bEB873E391307993c16BEd",
  "governance": null,
  "treasury": "0x830efE27a5ebF614de6E189e448cF60712A955EE",
  "executionModule": "0xBe87768E818EF642A615150FD2f5D6F64b2a3f2e",
  "manifestVersion": 2,
  "controlVersion": "4",
  "governanceVersion": null,
  "createdAt": "2026-12-10T14:38:14Z",
  "createdBlock": 5354230,
  "createdTx": "0xd302e2e5c4fc51f727808729b34bd838f131aa7ee6e65fe7001ed305fe337a8f",
  "provenance": { "source": "projection", "indexedThroughBlock": 5355684, "indexedThroughHash": "0x6c91bc57…", "lagBlocks": 0 },
  "access": {
    "authenticated": true,
    "keyId": "k_1a2b3c4d",
    "keyLabel": "Acme audit",
    "role": "auditor",
    "companyScope": ["1", "2"],
    "redacted": []
  }
}
```

`controlVersion` is an **epoch, not a constant**. It moves on every appointment, mandate issue,
revocation or founder rotation, and every signed approval names the epoch it was signed under.
Do not cache it and quote it later. It is `"4"` for company 1 because the revocation bumped it.
`governance` is `null` on v1, which has no governance module — v2 adds one.

`governanceVersion` is the other epoch, and the difference matters: `controlVersion` is **who may
spend**, `governanceVersion` is **what the rules are**. A rotation-timelock or controller-topology
change bumps the second and leaves the first alone, so approvals signed under the old rules are not
staled for a reason that does not affect them. `null` means the deployment has not emitted a
`GovernanceVersionBumped` — v1 to v3 never do. The history, with the mutator that caused each bump,
is at `GET /companies/:id/governance`.

---

## `GET /companies/:id/agents`

Appointments and the mandate summary, including the v2 authority-class fields. Company 2, live:

```json
{
  "companyId": "2",
  "agents": [
    {
      "agentId": "1",
      "operator": "0x001c53d03b30014d40bEB873E391307993c16BEd",
      "executionKey": "0x24eEAf419f14Ec8EBb30C9e7110111D862246199",
      "status": "active",
      "appointedAtControlVersion": "2",
      "revokedBlock": null,
      "mandate": {
        "mandateId": "2", "version": "1",
        "asset": "0x456569838f1d43009A91ebA4263147Afd7233483",
        "perTxCap": "1000000", "dailyCap": "4000000", "monthlyCap": "4000000",
        "validFrom": "2026-12-10T14:54:09Z", "validUntil": "2027-01-09T14:54:09Z",
        "status": "active", "authorityClass": "none",
        "autonomousLimit": null, "conditionalLimit": null
      }
    }
  ],
  "provenance": { "source": "projection" }
}
```

`authorityClass: "none"` and null limits mean v1 semantics: no autonomous spending, the controller
signs every payment. On v2 these carry the mandate's actual limits.

The execution key is a plain EOA that submits settlements and pays gas. A stolen key cannot
authorise anything — it can only submit a signature the controller already made.

---

## `GET /companies/:id/treasury`

Balance, asset, decimals, settled total, spend counters and cap headroom for the current UTC window.

```json
{
  "companyId": "2",
  "treasury": "0x08EFc6E91FB293E557FF8D244e3b07AF0fA91c3F",
  "balances": [
    {
      "asset": "0x456569838f1d43009A91ebA4263147Afd7233483",
      "symbol": "tUSD8",
      "decimals": 6,
      "balance": "4000000",
      "balanceSource": "chain",
      "settledTotal": "0"
    }
  ],
  "spend": { "daySpent": "0", "monthSpent": "0", "source": "projection" },
  "headroom": {
    "perTxCap": "1000000", "dailyCap": "4000000", "monthlyCap": "4000000",
    "dailyRemaining": "4000000", "monthlyRemaining": "4000000",
    "mandateStatus": "active", "source": "projection"
  },
  "provenance": { "source": "projection", "indexedThroughBlock": 5355684, "lagBlocks": 1 },
  "access": {
    "authenticated": true,
    "keyId": "k_1a2b3c4d",
    "keyLabel": "Acme audit",
    "role": "auditor",
    "companyScope": ["1", "2"],
    "redacted": []
  }
}
```

`balance` is re-read from the chain with `balanceOf` at the latest block and labelled
`"balanceSource": "chain"`. Verified independently: a direct `eth_call` of
`balanceOf(0x08EFc6E9…)` on the tUSD8 contract returns `0x3d0900` = 4 000 000 base units, or 4.0 tUSD8,
matching the response.
When no RPC is configured the field reads `"unavailable"` and `balanceSource` is `"projection"` — it
does not print zero, because zero is a number someone would act on.

`headroom` is computed from projected spend counters and the mandate's caps. **It is advice, not
permission.** The contract re-checks the caps at settlement, and that check is the one that counts.

---

## `GET /companies/:id/obligations`

```json
{
  "companyId": "2",
  "obligations": [
    {
      "obligationId": "3",
      "companyId": "2",
      "beneficiary": "0x825B1cb213D9e42710Ad56323af68284aBe6fedd",
      "asset": "0x456569838f1d43009A91ebA4263147Afd7233483",
      "amount": "1000000",
      "requestId": "0x96704d00277e6d9dab4921129ea942dfb56d641218e1e00e1f119c4b1955109c",
      "status": "approved",
      "createdBy": null,
      "category": null,
      "dueDate": null,
      "termsHash": null,
      "totalAmount": "1000000",
      "settledAmount": null,
      "createdAt": "2026-12-10T14:57:38Z",
      "createdBlock": 5354681,
      "settledAt": null,
      "settledBlock": null,
      "settledTx": null
    }
  ],
  "provenance": { "source": "projection" }
}
```

`status` is one of `proposed`, `approved`, `funded`, `settled`, `cancelled`. Obligation 3 is
deliberately `approved` and unpaid on the live chain: the console's Run CFO needs work to do.
`createdBy` and `category` are `null` on v1, which records neither; v2 adds both
(`docs/INTERFACES.md` 3a).

`dueDate`, `termsHash`, `totalAmount` and `settledAmount` are v3 fields (`docs/INTERFACES.md` 9.2) and
are `null` on v2, which does not record them. `totalAmount` falls back to `amount` so a v2 client keeps
working — they are the same number on a v3 deployment, where the field is renamed. `settledAmount` is
`null` until settlement and then equals `totalAmount`; it is retained rather than cleared so partial
settlement can arrive without a schema change. `funded` is an **attestation, not a gate**: it records
that a controller verified the treasury held the money, and both `approved` and `funded` are settleable.

---

## `GET /companies/:id/approvals`

Settlements with the exact bound tuple the approval committed to. This is the endpoint an auditor
needs: an approval that does not name every one of these fields is not verifiable after the fact.

```json
{
  "companyId": "1",
  "approvals": [
    {
      "settlementDigest": "0xf37b4cb1f919818e4f411cc12076ed4c3932b0d38baa6a27b4c900e813a15857",
      "companyId": "1",
      "obligationId": "1",
      "requestId": "0x4320f39051b235f81269511ac0526082a1ad65e86227b4950c62790e1326157d",
      "bound": {
        "companyId": "1",
        "obligationId": "1",
        "requestId": "0x4320f39051b235f81269511ac0526082a1ad65e86227b4950c62790e1326157d",
        "recipient": "0x825B1cb213D9e42710Ad56323af68284aBe6fedd",
        "asset": "0x456569838f1d43009A91ebA4263147Afd7233483",
        "amount": "1000000",
        "mandateId": "1",
        "mandateVersion": "1",
        "controlVersion": "3",
        "nonce": "1",
        "category": null
      },
      "authorityClass": "human",
      "state": "settled",
      "settledAt": "2026-12-10T14:41:33Z",
      "transactionHash": "0xabdb48d28dfc81e0e112778157f6de5a2ac7aecb736c31902f871c5c8bfb3eda",
      "blockNumber": 5354328,
      "beneficiary": "0x825B1cb213D9e42710Ad56323af68284aBe6fedd",
      "termsMatch": true
    }
  ],
  "provenance": { "source": "projection" }
}
```

`state` is `settled` only for approvals that produced a `PaymentSettled` event. An approval that
exists only offchain has no row here — this endpoint never reports a pending payment as settled.
`termsMatch` is `true` when the settled recipient and amount equal the obligation's; it is `null` when
the obligation is not indexed.

**`allowlist` is the mandate's recipient rule as the contract answered it** (`docs/INTERFACES.md` 9.6):

```json
"allowlist": { "allowed": true, "reason": null }
```

`allowed: null` means the question could not be put to the contract — a v2 deployment has no
`isRecipientAllowed` — and `reason` says why. It is never defaulted to `true`: "allowed" is a claim
about a rule, and a rule nothing checked has not allowed anything. Note that a **false** here is not by
itself a refusal: if the mandate has no allowlist at all the caps govern alone, which is why the
allowlist outcome is reported beside the bound tuple rather than as a verdict.

---

## `GET /companies/:id/activity?limit=100`

The merged event timeline, newest first. `limit` is clamped to 1–1000.

```json
{
  "companyId": "1",
  "activity": [
    {
      "blockNumber": 5354349,
      "logIndex": 1,
      "transactionHash": "0x0cff62f2c32ad9f72c4bdd7e71f7803f0faf71793ae8e3dc1674f221cb55b5b5",
      "event": "MandateRevokedEvent",
      "contract": "MandateRegistry",
      "at": "2026-12-10T14:42:41Z",
      "args": { "mandateId": "1", "companyId": "1", "controlVersion": "4" }
    },
    {
      "blockNumber": 5354349,
      "logIndex": 0,
      "transactionHash": "0x0cff62f2c32ad9f72c4bdd7e71f7803f0faf71793ae8e3dc1674f221cb55b5b5",
      "event": "ControlVersionBumped",
      "contract": "CompanyRegistry",
      "at": "2026-12-10T14:42:41Z",
      "args": { "companyId": "1", "by": "0x4ea8f85094764a5a0460aC08BB7d1EA5ce05754a", "newVersion": "4" }
    }
  ],
  "provenance": { "source": "projection" }
}
```

`at` is the indexed block's timestamp, not the time the indexer ran. A block the indexer has not
recorded reports `"at": "block:5354349"` rather than an invented time.

---

## `GET /companies/:id/participants`

v3's relationship register: the people and entities the company deals with. Empty on a v2 deployment,
which has no `ParticipantRegistry`.

```json
{
  "companyId": "1",
  "participants": [
    {
      "participantId": "1",
      "companyId": "1",
      "account": "0x825B1cb213D9e42710Ad56323af68284aBe6fedd",
      "role": "0x9d8f3b0e…",
      "consentRef": "0x0000…",
      "status": "active",
      "createdAt": "2026-12-10T16:04:12Z",
      "terminatedAt": null,
      "createdBlock": 5356340
    }
  ],
  "provenance": { "source": "projection" }
}
```

`role` and `consentRef` are `bytes32` commitments, returned as hex. They are **not** decoded to words:
decoding would be a guess about what the company hashed, and the design keeps private identity offchain
so the chain holds only the commitment. `status` is one of `proposed`, `active`, `suspended`,
`terminated`; terminated is terminal, and terminating a participant never touches financial history.

## `GET /companies/:id/acquisitions`

v4's change-of-control record, folded from `AcquisitionManager`. `live` is the proposal the manager
can still act on (anything not completed, rejected, cancelled or expired); `acquisitions` is every
proposal for the company, oldest first. Empty on a deployment that has no manager.

```json
{
  "companyId": "1",
  "live": null,
  "acquisitions": [
    {
      "proposalId": "1",
      "companyId": "1",
      "phase": "approved",
      "terminal": false,
      "proposer": "0xA7e2a4303BcA63eb1eD4098Ee2B1F0953b252051",
      "acquirer": "0x1111111111111111111111111111111111111111",
      "considerationAsset": "0x456569838f1d43009A91ebA4263147Afd7233483",
      "considerationAmount": "200000",
      "considerationEscrowed": true,
      "termsHash": "0xterms…",
      "expiresAt": "2026-12-12T09:00:00Z",
      "approver": "0xA7e2a4303BcA63eb1eD4098Ee2B1F0953b252051",
      "approvalEpoch": "3",
      "previousController": null,
      "transferEpoch": null,
      "reconciliationHash": null,
      "openObligations": null,
      "inheritedMandateId": null,
      "inheritedAgentCount": null,
      "agentCount": null,
      "rotationHash": null,
      "diligenceGrants": [
        {
          "grantee": "0x2222222222222222222222222222222222222222",
          "scope": "0xscope…",
          "expiresAt": "2026-12-11T09:00:00Z",
          "status": "granted"
        }
      ],
      "updatedBlock": 5365500,
      "transactionHash": "0xtx…"
    }
  ],
  "provenance": { "source": "projection" }
}
```

`phase` is the manager's own order — `proposed`, `approved`, `consideration`, `reconciled`, `frozen`,
`completed`, with `rejected`, `cancelled` and `expired` terminal before completion. `terminal` is
stored, not derived, so a caller that does not know that list can still ask whether a deal is open.
`considerationAmount` is base units of `considerationAsset`, whose decimals are not in this record;
`termsHash`, `scope`, `rotationHash` and the rest are `bytes32` commitments returned as hex, never
decoded to words. Nothing here decides anything: the manager is the authority on a phase, and this
endpoint is the projection that says what it recorded.

## `GET /companies/:id/schedules`

v4 standing payment instructions, folded from `ObligationManager`'s `ScheduleCreated` and
`ScheduleRan`. Real response for company 1 on the live v4 run: one daily schedule, one of its two
runs materialised so far.

```json
{
  "companyId": "1",
  "schedules": [
    {
      "scheduleId": "1",
      "companyId": "1",
      "beneficiary": "0x8f9c6d9a5761fB8B637283b69f64B02C66604F15",
      "asset": "0x456569838f1d43009A91ebA4263147Afd7233483",
      "amount": "10000",
      "category": "0x210dd8c74582aa49bb3c7a07e9fecbc2ea55ca32f206d82cd467c5fbccf15ce8",
      "intervalSeconds": 86400,
      "startAt": "2026-12-10T23:42:26Z",
      "endAt": "2027-01-09T23:42:26Z",
      "maxRuns": 2,
      "runCount": 1,
      "lastRanAt": "2026-12-10T23:43:05Z",
      "status": "active",
      "createdBy": "0xA7e2a4303BcA63eb1eD4098Ee2B1F0953b252051",
      "createdAt": "2026-12-10T23:42:56Z",
      "createdBlock": 5370103,
      "transactionHash": "0xbe2c3f077acbbe5eef81d9a36719e3c376da01bd23abc50bb18e06af1431c8b5",
      "updatedBlock": 5370110,
      "runs": [
        {
          "runIndex": 1,
          "obligationId": "2",
          "ranAt": "2026-12-10T23:43:05Z",
          "blockNumber": 5370110,
          "transactionHash": "0xb240bb8b5dc21e0f313d7d2f20bc1c110f040c0460afa088d5026c31983cde96"
        }
      ]
    }
  ],
  "provenance": { "source": "projection" },
  "access": {
    "authenticated": true,
    "keyId": "k_1a2b3c4d",
    "keyLabel": "Acme audit",
    "role": "auditor",
    "companyScope": ["1", "2"],
    "redacted": []
  }
}
```

`startAt` and `endAt` are the window a run may be materialised in, both times on the contract's own
clock; neither is a due date. `maxRuns` is the cap the controller authorised and `runCount` is how
many runs the projection has seen, so `runCount == maxRuns` is the same condition the contract calls
Completed. `lastRanAt` is the newest run's block time, `null` on a schedule that has never run, which
is not the same fact as `endAt`.

`runs[].obligationId` is the obligation the run created, readable at `GET /companies/:id/obligations`
like any other; a run creates an approved obligation and moves no money on its own. A run is
permissionless, so a keeper can materialise it, and the payment still has to pass the same mandate and
cap gates as a one-off. `status` is `active`, `cancelled` or `completed`.

`createdBy` is **derived, not read**: `ScheduleCreated` carries no sender, and `createSchedule` is
controller-only, so the creator is the company's controller at `createdBlock` — the value the
projection holds. It is `null` when that company's creation is outside the index window, rather than
guessed from a transaction sender that an EIP-1271 controller reached through a relayer would not
match. `runCount` is counted from the run rows, not stored, so a reorg rewind cannot leave a count
claiming runs that no longer exist; an index that starts after a run undercounts, which is why
`createdBlock` travels with the row.

## `GET /companies/:id/governance`

The governance rule-set versions a company has been through, oldest first, with the control mutator
that advanced each one. `version` is the latest, `null` when none has been recorded. Company 1 on the
live v4 run, where the rotation timelock was shortened and the version moved twice:

```json
{
  "companyId": "1",
  "version": "3",
  "versions": [
    {
      "version": "2",
      "by": "0x2AeBf540dC88cb348840910fc3CEeE34CE08F3dD",
      "blockNumber": 5368756,
      "at": "2026-12-10T23:18:08Z",
      "transactionHash": "0x2c70ecb5f58591c99834d55eb5bb5d22c64ff8e61174d01cd6035c911269c194"
    },
    {
      "version": "3",
      "by": "0x2AeBf540dC88cb348840910fc3CEeE34CE08F3dD",
      "blockNumber": 5370590,
      "at": "2026-12-10T23:51:35Z",
      "transactionHash": "0x365c7ac9ef1bc33acae34ff5041b427c39a44cc6324c9afc9cd50d912c483e77"
    }
  ],
  "provenance": { "source": "projection" },
  "access": {
    "authenticated": true,
    "keyId": "k_1a2b3c4d",
    "keyLabel": "Acme audit",
    "role": "auditor",
    "companyScope": ["1", "2"],
    "redacted": []
  }
}
```

`by` is the **control mutator** that called `bumpGovernanceVersion`, which on this deployment is the
governance module — not the EOA that relayed the transaction. `transactionHash` is the way to the
sender when that distinction matters. A version is an epoch: it says which rule set was in force, so
it belongs beside the `RotationTimelockSet` that caused it, and it is deliberately not the same number
as `controlVersion`.

## `GET /companies/:id/denials`

Refusals the module recorded through `recordDenial`. A status-0 refusal emits nothing by itself, so a
denial is a **separate successful transaction** that re-derives the refusal onchain; this endpoint
reads what that transaction committed.

Empty when nothing has been denied:

```json
{
  "companyId": "1",
  "denials": [],
  "provenance": { "source": "projection", "indexedThroughBlock": 5356371, "lagBlocks": 0 }
}
```

A recorded denial, with an inner gate resolved:

```json
{
  "companyId": "2",
  "obligationId": "3",
  "requestId": "0xabab…",
  "authorityClass": "1",
  "recordedReason": "0x93df0372",
  "recordedReasonName": "mandate-refused",
  "approvalDigest": "0xcdcd…",
  "transactionHash": "0xefef…",
  "blockNumber": 5356360,
  "at": "2026-12-10T16:01:49Z",
  "innerReason": { "gate": "per-tx-cap-exceeded", "selector": "0xc154b3a8" },
  "innerReasonNote": "replayed with previewConsume at block 5356446, the mandate state that refused it"
}
```

That example is a real denial on the live v2 chain: obligation 4 for 0.3 tUSD8 against mandate 1's
0.25 tUSD8 per-tx cap (the recorded amounts are base units, `300000` and `250000`). The recorded
reason is the `MandateRefused` wrapper; the inner gate is `per-tx-cap-exceeded`, recovered by
replaying the mandate check **at the denial's own block**.

**Why there are two reasons.** `recordDenial` stores the *outermost* selector from the reverted
check. When the mandate is what refused, that is the `MandateRefused(bytes4)` wrapper — the real code
is its argument and it is not in the event. So:

| Field | Means |
|---|---|
| `recordedReason` | The selector exactly as `PaymentDenied` emitted it. May be the wrapper. |
| `recordedReasonName` | Its name. `mandate-refused` means **the envelope, not the letter**. |
| `innerReason` | The gate `previewConsume` returns: `per-tx-cap-exceeded`, `daily-cap-exceeded`, `recipient-cap-exceeded`, `mandate-expired`, … |
| `innerReasonNote` | Names the block the replay was made at, or says why there was none. |

The replay is made **at the denial's own block**, with that block's timestamp, because a replay against
the head describes the mandate as it is now. The live case makes the difference concrete: replayed at
the head, this denial reads `mandate-revoked` (mandate 1 was revoked 25 blocks later); replayed at
5356446 it reads `per-tx-cap-exceeded`, which is what actually refused the payment.

`innerReason` is `null` in three cases, each stated in the note: the recorded reason already names the
gate (nothing to replay); no mandate covered the company at that block; or the obligation or block
header is not indexed. A selector outside the known table is reported as `gate: "unknown-gate"` with
the raw selector — never rounded to a nearest match.

One limit, stated rather than hidden: the mandate's *caps* are taken from the projection's current row
for that mandate, not a reconstruction of its values at that block, so a mandate revised between the
denial and now could replay against newer caps. The mandate lifecycle (revocation, suspension, issue) is
honoured per block; cap revisions are not.

### The payee-history rule, stated as it is

A payment is `autonomous` only when it is at or below the mandate's autonomous limit **and** the
recipient has at least one prior `PaymentSettled` from this company. A payee the company has never
paid cannot be paid inside the autonomous band at all — neither the agent's signature nor the
controller's works there, because the class says Autonomous while the payee rule says
established-payee-only. That refusal is `gate: "recipient-not-established"`, and it is pinned by
`test_a_new_payee_cannot_be_paid_inside_the_autonomous_band` in the contracts suite.

Showing that band with its limits, and the payee rule beside it, is the honest rendering. A screen
that implies an agent can pay a stranger is wrong. `docs/ROADMAP.md` records this under **Known
defects**: the class says the agent signs alone, the payee rule says established-payee-only, so a
never-paid payee cannot be paid inside the band at all and the transaction reverts whichever signature
it carries. The API does not paper over it — `GET /companies/:id/agents` returns the band's limits as
the chain holds them, and a refusal of this kind reads `gate: "recipient-not-established"`.

## `GET /settlements/:digest/evidence`

The onchain Evidence record beside the offchain context it commits to. `:digest` is the settlement
digest, the EIP-712 digest the execution module verified and emitted as `approvalDigest`.

```json
{
  "settlementDigest": "0xf37b4cb1f919818e4f411cc12076ed4c3932b0d38baa6a27b4c900e813a15857",
  "onchain": {
    "transactionHash": "0xabdb48d28dfc81e0e112778157f6de5a2ac7aecb736c31902f871c5c8bfb3eda",
    "blockNumber": 5354328,
    "blockHash": "0xd8fd613309f7e94b866546d1cbf57c4938f7696255019da5961561985d1fc848",
    "amount": "1000000",
    "recipient": "0x825B1cb213D9e42710Ad56323af68284aBe6fedd",
    "asset": "0x456569838f1d43009A91ebA4263147Afd7233483",
    "authorityClass": "human",
    "settledAt": "2026-12-10T14:41:33Z"
  },
  "offchain": {
    "contextHash": "0x9bf5a3fde3109b1bc58c7a74ee60aaceff5c1d9747d3077888dcd1730be3175c",
    "policyVersion": "policy-v1",
    "source": "runtime-trail",
    "storedAt": "2026-12-10T15:34:12.979Z",
    "keyId": "k3f9c2a1b7d4e850",
    "context": {
      "companyId": "1",
      "decision": "allow",
      "obligationId": "1",
      "rationale": "Contractor invoice approved under mandate 1; per-tx cap 1.0 allows 1.0.",
      "requestId": "0x4320f39051b235f81269511ac0526082a1ad65e86227b4950c62790e1326157d"
    }
  },
  "verified": true,
  "access": {
    "authenticated": true,
    "keyId": "k_1a2b3c4d",
    "keyLabel": "Acme audit",
    "role": "auditor",
    "companyScope": ["1", "2"],
    "redacted": []
  }
}
```

**The hash is verified on every read.** `contextHash` is `sha256` over the canonical JSON of
`context` (keys sorted). If the stored document no longer reproduces its recorded hash, the service
refuses to serve it:

```json
{
  "error": "evidence_mismatch",
  "settlement": { "settlementDigest": "0xf37b4cb1…", "...": "..." },
  "reason": "stored context no longer hashes to its recorded digest (recorded 0x9bf5a3fd…, recomputed 0x…)"
}
```

| Status | When |
|---|---|
| `200` | Evidence stored and the hash reproduces the commitment. |
| `404` | No settlement with that digest has been indexed. |
| `409` | The settlement exists; the evidence does not match it. The body says which half failed. |
| `500` | The stored record will not decrypt (`evidence_undecryptable`): the key is missing or wrong. This is never a `409` — the chain half is fine, this service cannot read its own store. |

**The document is sealed at rest.** `context` is stored as AES-256-GCM ciphertext in
`evidence_contexts.ciphertext` with its `iv`, `tag` and the `key_id` that sealed it; the plaintext
column is empty. `contextHash` is `sha256` over the plaintext *before* encryption, which is why
verification still works: the read path decrypts, then recomputes the hash, then compares it with
the commitment. `keyId` in the response is the key that sealed the copy on disk. Rotation is
`pnpm rotate` to add a key and `pnpm reencrypt` to seal existing records under it; records sealed
under a retired key stay readable for as long as the keyring holds that key.

Storing a *different* context for a digest that already has one is refused, because that is either a
bug or an attempt to rewrite history.

`source` records where the context came from — `runtime-trail` when the CFO runtime recorded it,
`api` when posted directly. It is provenance, not proof: the chain half of the response is the proof.

---

## `POST /companies/:id/run`

Runs the CFO cycle: the runtime builds context, proposes intents, the policy engine decides, and the
settled ones execute. Body is forwarded to the runtime (`{ "mandateId": "2" }`, optional).

```bash
curl -X POST localhost:8788/companies/2/run -H 'content-type: application/json' -d '{}'
```

The response is the runtime's, unmodified: intents with rationale, the policy verdict with its
reason, and the transaction hash for anything that settled. The policy decision is authoritative for
*proposing*; the contract's re-check is authoritative for *paying*.

**The API owns the identity translation.** A numeric `companyId` is resolved from indexed state into
the address-keyed identity the runtime expects — controller, treasury, execution module, the active
appointment's execution key, the current mandate, and the open obligations it should consider:

```json
{
  "companyId": "0x08EFc6E91FB293E557FF8D244e3b07AF0fA91c3F",
  "mandateId": "2",
  "company": {
    "companyId": "2",
    "company": "0x08EFc6E91FB293E557FF8D244e3b07AF0fA91c3F",
    "tokenId": "2",
    "controller": "0x001c53d03b30014d40bEB873E391307993c16BEd",
    "governance": null,
    "treasury": "0x08EFc6E91FB293E557FF8D244e3b07AF0fA91c3F",
    "executionModule": "0x43ccC57768f3427c158595c34b974F8778E625b4",
    "controlVersion": "3",
    "agent": { "agentId": "1", "executionKey": "0x24eEAf419f14Ec8EBb30C9e7110111D862246199" },
    "mandate": {
      "mandateId": "2", "version": "1",
      "asset": "0x456569838f1d43009A91ebA4263147Afd7233483",
      "perTxCap": "1000000", "dailyCap": "4000000", "monthlyCap": "4000000",
      "status": "active"
    },
    "openObligations": [
      { "obligationId": "3", "beneficiary": "0x825B1cb…", "amount": "1000000", "status": "approved" }
    ]
  }
}
```

The mapping lives here, not in the runtime, because the API is the only layer holding both the chain's
numeric id and the runtime's address-keyed model. The runtime stays address-keyed and gains no second
identity source to keep in sync.

The API then **checks the echo**. A runtime that does not recognise the company answers for its own
fixture instead; passing that through would attribute another company's run to this one, so it is
refused:

```json
{
  "error": "runtime_company_mismatch",
  "message": "the CFO runtime answered for a different company than the one requested; its output is not this company's run",
  "requested": "2",
  "answered": "0x1100a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2",
  "runtimeStatus": 200
}
```

This is the exact failure this project already paid for once — a plausible payload attributed to the
wrong subject. Status is `502`, not `200`, so no caller can mistake it for a result.

| Status | When |
|---|---|
| `200` | The runtime answered for this company. |
| `404` | The company is not indexed. |
| `502` | The runtime answered for a different company. |
| `503` | No runtime is configured; nothing here can propose a payment on its own. |

---

## Error shape

```json
{ "error": "not_found", "message": "company 9 is not indexed" }
```

An unknown path returns `404` with the endpoint list in `paths`. Authentication failures are `401`
and authorisation failures are `403`, both described under **Authentication and access** above.

---

## What is not here

- **No writes except `run`.** Every other endpoint reads. There is no `POST /obligations`, because an
  obligation is created by a transaction the controller signs, not by an API call.
- **No user accounts.** Authentication is a bearer token per API key, issued by an operator with
  `pnpm key issue` and stored hashed. There is no sign-up, no session, no password reset, and no
  per-user history — deliberately, because the brief asks for access control over a testnet
  deployment, not an identity provider. Keys are scoped to companies and roles, not to people.
- **No field-level encryption of the onchain records.** Public chain data stays public; what is
  sealed at rest is the offchain evidence context, in `evidence_contexts`.
- **No denial or instrument endpoints yet.** v2's `PaymentDenied` and the participation instrument
  events are indexed into `denials` and `instruments`, but `docs/INTERFACES.md` section 8 asks for
  eight endpoints and none of them is a denial list. Adding routes without an agreed shape would put
  a fourth surface in front of three other threads, so the tables are populated and unexposed.
- **`evidenceRecord` appears only on a v2 deployment.** When `EvidenceRegistry` is in the deployment
  manifest, the endpoint reads `evidenceOf(digest)` and returns the contract's own record as
  `evidenceRecord`, then requires the offchain context to reproduce its `contextHash` — a mismatch is
  a `409`. On v1 there is no registry, so the field is absent and `verified` rests on the stored
  digest alone. The response never claims a chain check it did not perform.
