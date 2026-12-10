# Fisc — company console

The six MVP screens of the Programmable Company OS, as one static app. **No build step, no
dependencies, no key in the browser.** The console reads and computes; it never signs.

It reads QDay Aevum testnet (chain `44005`) over JSON-RPC, from the deployment recorded in
`deployments/aevum-testnet.json`. `?company=1` shows the revoked exhibit; the default is company 2,
which has a live mandate.

## Run it

Any static file server:

```bash
python3 -m http.server 8080 --directory web
# http://localhost:8080/            → company 2, the live company
# http://localhost:8080/?company=1  → company 1, the revoked exhibit
```

Committed to another origin: GitHub Pages, Netlify, an S3 bucket — anything that serves files.

## The six screens

| # | Screen | What it answers |
|---|---|---|
| 01 | Company overview | Identity, container status, treasury balance, outstanding obligations, active agents, recent activity |
| 02 | People and agents | Participants and their instruments, the CFO appointment, mandate status and limits, the revoke control and what it would do |
| 03 | Treasury | Balance, asset, settled totals, cap headroom for the current UTC window as the contract computes it |
| 04 | Obligations | Beneficiary, asset, amount, due date, approval status, settlement status, and why an unpaid one has not settled |
| 05 | Approvals | The exact bound tuple — recipient, asset, amount, obligation, mandate version, control version, nonce, expiry — and the policy outcome |
| 06 | Activity and evidence | The merged event timeline with tx hashes, and per settlement the onchain record beside the context it commits to |

## What each screen reads from chain

Every figure is a read. Nothing on any screen is a constant in the code.

| Screen | Reads (JSON-RPC `eth_call` / `eth_getLogs`) |
|---|---|
| 01 | `CompanyRegistry.{controllerOf,treasuryOf,executionModuleOf,controlVersion,tokenIdOf,manifestOf}`, `CompanyNFT.{companyName,ownerOf}`, `ERC20.{symbol,decimals,balanceOf}`, `MandateRegistry.{currentMandateId,mandateOf,isHalted,spendOf,headroom}`, `AppointmentRegistry.appointmentOf`, event sweep |
| 02 | `AgentIdentity.{agentCount,operatorOf}`, `AppointmentRegistry.appointmentOf`, mandate and obligation reads, `ObligationManager.obligationOf` |
| 03 | `ERC20.balanceOf`, `MandateRegistry.{mandateOf,spendOf,headroom}`, `PaymentSettled` events |
| 04 | `ObligationManager.{obligationCount,obligationOf}`, mandate plus `headroom` for the derived reason |
| 05 | `eth_getTransactionByHash` + `eth_getTransactionReceipt` per recorded attempt, calldata decoded to the approval tuple, `eth_call` replay at `block − 1` for a refusal's reason, `approvalDigest` for the digest |
| 06 | the whole event log over the deployment window, in 900-block chunks, plus the obligation each settlement names |

**Provenance is printed on every screen** — block number, chain time, and whether the Company API or
the chain answered. A number without its provenance is a claim, so it is not printed without it.

## The Company API

`services/` is not part of this slice. When it lands, append `?api=http://localhost:8787` (or set
`apiBase` in `js/config.js`) and the console asks it for company identity and cross-checks the answer
against the chain: if `controlVersion` or the treasury address disagrees, the API answer is discarded
and the provenance line says why. Without an API the console reads the chain and says so. The API is a
cache, never the authority.

## How it is built

```
web/
  index.html            shell: sidebar, six routes, all styles (no CSS file, no framework)
  js/keccak.js          keccak256 — so selectors and event topics are derived, never pasted
  js/abi.js             the small ABI coder the shapes here need
  js/config.js          addresses and candidate hashes; no balances, counts or statuses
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
- **It does not carry the EvidenceRegistry.** The live chain predates that module; screen 06 places the
  `PaymentSettled` event and the digest it carries beside the obligation the digest covers, and says the
  registry is what a v2 deployment adds.

## Verification

Rendered headlessly with Chromium at 1440 px and 390 px, on both companies, with:

- zero page errors, zero console errors, no failed requests beyond the favicon;
- no horizontal page overflow and no overlapping cards at either width;
- no clipped table cell, no text below 10.5 px, body-text contrast 6.7:1;
- the console's figures cross-checked against independent `viem` reads of the same contracts: 30
  values over both companies, all matching (balance, control epoch, halted flag, mandate status, caps,
  headroom, obligation amounts and statuses, company names and controllers).

The screenshots of that run are in the completion report.
