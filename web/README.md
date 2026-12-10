# Fisc — company console

The six MVP screens of the Programmable Company OS, as one static app. **No build step, no
dependencies, no key in the browser.** The console reads and computes; it never signs.

It reads QDay Aevum testnet (chain `44005`) over JSON-RPC from one of four live deployments:

| Query | Deployment | Manifest |
|---|---|---|
| (none) | v4, `deployments/aevum-testnet-v4.json` | company 1 "Northstar Labs" is live; company 2 "Orbit Metals" is the second company. No revocation exhibit on this set. |
| `?deployment=v3` | v3, `deployments/aevum-testnet-v3.json` | `?company=1` is the revocation exhibit (mandate revoked, company halted), else company 2, whose mandate is active |
| `?deployment=v2` | v2, `deployments/aevum-testnet-v2.json` | `?company=1` is company 1 on v2, else company 2 |
| `?deployment=v1` | v1, `deployments/aevum-testnet.json` | `?company=1` is v1's revoked exhibit, else company 2 |

v4 is the live twelve-contract set: the v3 modules plus `AcquisitionManager`, with EIP-1271 controllers,
timelocked rotation, governance and agent implementation versions, partial settlement, recurring
schedules and multi-asset mandates. Its scenario has not run yet, so the console reports what the chain
holds today rather than a recorded demo.

v3 is the previous record and stays selectable as an exhibit. v1 is left exactly as it was recorded and
stays the exhibit the first build was verified against. v2
adds governance, authority classes, a participation registry and the evidence registry. v3 closes the
SPEC's domain model — a participant entity, obligations carrying `totalAmount`/`settledAmount`/
`termsHash`/`dueDate` and a `Funded` state, appointments carrying their own id, mandate link and expiry,
a company lifecycle, a mandate recipient allowlist, and evidence gaining `actor` and `storageRef`.

All four sets are deployed and all four are read here. On v3 the company the console opens on is the
live one (company 2, active mandate, 0.25 tUSD8); company 1 is the exhibit the v3 scenario produced — a
conditional settlement, an autonomous settlement, a refusal over the per-transaction cap, then a
revocation and a payment refused after it. The console shows those refusals as recorded facts, not as
render failures: they are what the mandate is for.

The screens read whichever layout the manifest names and say on screen when a module does not exist on
that deployment.

Every token figure is rendered from the base-unit integer with the asset's decimals, so the page says
`0.1 tUSD8`, never `100000`. The one place a raw integer is shown is an onchain revert argument, where
the contract's own numbers are quoted and labelled base units.

## Run it

Any static file server:

```bash
python3 -m http.server 8080 --directory web
# http://localhost:8080/                      → v4, company 1 "Northstar Labs"
# http://localhost:8080/?company=2            → v4, company 2 "Orbit Metals"
# http://localhost:8080/?deployment=v3        → v3, company 2 (active mandate)
# http://localhost:8080/?deployment=v3&company=1 → v3, company 1 (the revocation exhibit)
# http://localhost:8080/?deployment=v2        → v2, company 2
# http://localhost:8080/?deployment=v1        → v1, company 2
```

Committed to another origin: GitHub Pages, Netlify, an S3 bucket — anything that serves files.

## The six screens

| # | Screen | What it answers |
|---|---|---|
| 01 | Company overview | Identity, container status, treasury balance, outstanding obligations, active agents, recent activity |
| 02 | People and agents | Participants and their instruments (v3: the registered participant entity, its role, status and consent reference), the CFO appointment, mandate status and limits, the revoke control and what it would do |
| 03 | Treasury | Balance, asset, settled totals, cap headroom for the current UTC window as the contract computes it |
| 04 | Obligations | Beneficiary, asset, amount, created, due date where the deployment models one, approval status, settlement status, on v2+ the contract's own authority class and payee history, and why an unpaid one has not settled |
| 05 | Approvals | The exact bound tuple — recipient, asset, amount, obligation, mandate version, control version, nonce, expiry — the recipient-allowlist outcome where the mandate has one, and the policy outcome |
| 06 | Activity and evidence | The merged event timeline with tx hashes, and per settlement the onchain record beside the context it commits to |

## What each screen reads from chain

Every figure is a read. Nothing on any screen is a constant in the code.

| Screen | Reads (JSON-RPC `eth_call` / `eth_getLogs`) |
|---|---|
| 01 | `CompanyRegistry.{controllerOf,treasuryOf,executionModuleOf,controlVersion,tokenIdOf,manifestOf}`, `CompanyNFT.{companyName,ownerOf}`, `ERC20.{symbol,decimals,balanceOf}`, `MandateRegistry.{currentMandateId,mandateOf,isHalted,spendOf,headroom}`, `AppointmentRegistry.appointmentOf`, event sweep |
| 02 | `AgentIdentity.{agentCount,operatorOf}`, `AppointmentRegistry.appointmentOf` (v3: `currentAppointmentId` then `appointmentOf(id)`), `ParticipantRegistry.{participantsOf,participantOf}` where the manifest names it, mandate and obligation reads |
| 03 | `ERC20.balanceOf`, `MandateRegistry.{mandateOf,spendOf,headroom}`, `PaymentSettled` events |
| 04 | `ObligationManager.{obligationCount,obligationOf}`, mandate plus `headroom` for the derived reason; on v2 `MandateRegistry.authorityClass`, `ExecutionModule.paidCount` and `MandateRegistry.previewConsume` |
| 05 | `eth_getTransactionByHash` + `eth_getTransactionReceipt` per recorded attempt, calldata decoded to the approval tuple, `eth_call` replay at `block − 1` for a refusal's reason, `approvalDigest` for the digest |
| 06 | the whole event log over the deployment window, in 900-block chunks, plus the obligation each settlement names and, on v2, `EvidenceRegistry.evidenceOf(digest)` for each settlement and each denial |

**Provenance is printed on every screen** — block number, chain time, and whether the Company API or
the chain answered. A number without its provenance is a claim, so it is not printed without it.

## The render check

```bash
node web/tools/render-check.mjs                     # all three deployments
node web/tools/render-check.mjs --only=v3 --dump=/tmp/dump --shots=/tmp/shots
```

It serves this directory, drives headless Chromium over the DevTools protocol (no dependency: Node's
own WebSocket and a Chromium already on the machine), opens every deployment for both the live and the
exhibit company, visits all six screens, and fails on: a console error or uncaught exception; the text
`NaN` or `undefined`; or a bare six-or-more-digit integer beside `tUSD8` — the units bug, where a
base-unit figure would be read as if it were whole tokens. Revert arguments are exempt only when the
same line labels them base units.

## Reading a deployment on another chain

`?deployment=v3&rpc=http://127.0.0.1:8545` points the same screens at any chain with that contract set.
`?rpc=` changes where the reads go, never what they are.

## The Company API

`services/` is a separate slice. When it is running, append `?api=http://localhost:8788` (or set
`apiBase` in `js/config.js`) and the console asks it for company identity and cross-checks the answer
against the chain: if `controlVersion`, the treasury address, the indexed event count or any event
timestamp disagrees, the API answer is discarded and the provenance line says why. Without an API the
console reads the chain and says so. The API is a cache, never the authority.

## How it is built

```
web/
  index.html            shell: sidebar, six routes, all styles (no CSS file, no framework)
  js/keccak.js          keccak256 — so selectors and event topics are derived, never pasted
  js/abi.js             the small ABI coder the shapes here need
  js/config.js          both deployments' addresses and candidate hashes; no balances, counts or statuses
  js/chain.js           every read: company, mandate, headroom, obligations, agents, events, attempts
  js/api.js             optional Company API adapter with a chain cross-check
  js/ui.js              formatting: exact bigint → decimal string, addresses, times, provenance
  js/screens/*.js       one file per screen
  js/app.js             company selection, single load, hash routing
```

Two decisions worth knowing:

**Selectors are derived, not pasted.** `web/js/keccak.js` computes them from the signature string at
runtime. A pasted selector that is wrong fails silently and reads the wrong slot; a derived one fails
at the first call.

**A refusal is replayed, not asserted.** For a status-0 transaction the console re-runs the same call
at `block − 1` and decodes the custom error the contract returns, so the reason shown carries the
contract's own numbers — `PerTxCapExceeded(2000000, 1000000)`, not "the cap was exceeded".

## What it does not do

- **It does not sign, and it holds no key.** There is no `window.ethereum`, no wallet connect, no seed
  phrase. The revoke control on screen 02 is disabled and says so on screen: a control that looked live
  but could not act would be the dishonesty the rest of the page is built against.
- **It does not show an approval queue.** In this build an approval is an EIP-712 payload signed
  offchain; the only onchain trace is the transaction that carried it. Screen 05 decodes the recorded
  attempts and says plainly that approvals never submitted are not knowable from the chain.
- **It does not invent a due date.** The Obligation struct on this deployment has no `dueDate` field,
  and screen 04 says that rather than showing a derived or empty one.
- **It never renders a `MandateRefused(bytes4)` wrapper as the reason.** The wrapper names the envelope,
  not the gate. Screen 05 resolves the inner gate by calling `MandateRegistry.previewConsume` with the
  same mandate, amount and payee, and screen 06 says the same beside each denial record.
- **It does not imply an agent can pay a stranger.** On v2 the autonomous class needs
  `ExecutionModule.paidCount(recipient) > 0` as well as the agent's signature, so screen 04 prints each
  payee's history next to the class and names the known defect — a never-paid payee cannot be paid an
  amount inside the autonomous band at all — rather than hiding it.
- **It does not carry the EvidenceRegistry on v1.** That chain predates the module, so screen 06 places
  the `PaymentSettled` event and the digest it carries beside the obligation the digest covers and says
  the registry is what v2 adds. On v2 it reads `evidenceOf` for every settlement and every denial and
  shows decision and class beside the commitment.

## Verification

Rendered headlessly with Chromium at 1440 px and 390 px, on both companies, with:

- zero page errors, zero console errors, no failed requests beyond the favicon;
- no horizontal page overflow and no overlapping cards at either width;
- no clipped table cell, no text below 10.5 px, body-text contrast 6.7:1;
- the console's figures cross-checked against independent `viem` reads of the same contracts: 44
  values over both deployments and both companies, all matching (name, balance, halted flag, control
  epoch, mandate status, per-transaction cap, daily headroom, obligation amounts and statuses);
- the Company API adapter exercised against the real `services/` server (both companies agreed with the
  chain on `controlVersion`, treasury and every event timestamp) and against a lying stub, whose
  `controlVersion 99` was discarded with the reason printed in the provenance line while the treasury
  figure stayed the chain's.

The screenshots of that run are in the completion report.
