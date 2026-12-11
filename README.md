# Fisc — landing page and company console

Two static pages over the same read layer. **No build step, no dependencies, no key in the browser.**
Both read and compute; neither signs.

| Page | What it is |
|---|---|
| `index.html` | The Company Charter landing: charter assembly, testnet proof and limits, featured authority example, lifecycle disclosures and public evidence. Detailed live refusal, build counts and chain reads retain their anchors under Verify. |
| `console.html` | The Programmable Company OS: dedicated recorded walkthrough, live console entry choice, and seven live reading screens with separate wallet-backed onboarding. |

Both pages share `css/tokens.css`; the console adds `css/console.css` and the landing page
`css/landing.css`. The design is light: page `#F1F1EF`, white cards, one dark closing card, and a
measured contrast floor enforced by the render check.

It reads QDay Aevum testnet (chain `44005`) over JSON-RPC from one of four live deployments:

| Query | Deployment | Manifest |
|---|---|---|
| (none) | v4, `deployments/aevum-testnet-v4.json` | company 1 "Northstar Labs" is live; company 2 "Orbit Metals" is the second company. No revocation exhibit on this set. |
| `?deployment=v3` | v3, `deployments/aevum-testnet-v3.json` | `?company=1` is the revocation exhibit (mandate revoked, company halted), else company 2, whose mandate is active |
| `?deployment=v2` | v2, `deployments/aevum-testnet-v2.json` | `?company=1` is company 1 on v2, else company 2 |
| `?deployment=v1` | v1, `deployments/aevum-testnet.json` | `?company=1` is v1's revoked exhibit, else company 2 |

v4 is the live twelve-contract set: the v3 modules plus `AcquisitionManager`, with EIP-1271 controllers,
timelocked rotation, governance and agent implementation versions, partial settlement, recurring
schedules and multi-asset mandates. Its scenario ran on 2026-12-10 — partial settlement in four slices,
an acquisition to completion and a recovery rotation — so the console opens on a company whose
obligation is settled and whose controller is the acquirer.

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
# http://localhost:8080/                      → the landing page (v4, company 1: the live refusal)
# http://localhost:8080/console.html#/demo    → the six-step recorded company 8 walkthrough (no RPC/wallet)
# http://localhost:8080/console.html#/start   → choose to explore a live company or open the creation form
# http://localhost:8080/console.html          → the console, v4, company 1 "Northstar Labs"
# http://localhost:8080/console.html?company=2         → v4, company 2 "Orbit Metals"
# http://localhost:8080/console.html?deployment=v3     → v3, company 2 (active mandate)
# http://localhost:8080/console.html?deployment=v3&company=1 → v3, company 1 (the revocation exhibit)
# http://localhost:8080/console.html?deployment=v2     → v2, company 2
# http://localhost:8080/console.html?deployment=v1     → v1, company 2
# http://localhost:8080/?deployment=v1               → the v1 landing page, company 1 (its refusal)
```

The landing page opens on the deployment `js/config.js` names — v4 — and on company 1, because that is
where the module refused a payment and left the record this page is built to show. On a deployment that
names an `exhibitCompany` (v1, v2, v3 all do) the page opens on that company instead, which is where
their refusals live. `?deployment=` and `?company=` override both, and every figure on the page and
every console link follows the company the page actually read.

## The landing page's spine

The charter introduces identity, controller, treasury, mandate and CFO. Keep the testnet
limits next to the first claims: the 60 s / 3600 s rotation timelock is a demonstration shortening,
there is no audit or formal verification, and tUSD8 has no public mint. Three v4 proof cards lead into
company 8’s **recorded re-enactment**, then five inline lifecycle disclosures and the Verify shelf.
Scroll is native. Decorative motion is optional and navigation works as ordinary links.

The refusal section degrades honestly: where a deployment has no refusal for the company being read,
the panels say so and the page renders nothing in their place rather than describing one.

`#refusal`, `#records`, and `#numbers` open the detailed live reads and historical build checks.
The refusal keeps the receipt’s status, the wrapper recorded by `recordDenial` where relevant,
and the separately replayed gate distinct. Neither a successful `recordDenial` nor a status-0
receipt is proof that a payment settled.

## The recorded walkthrough and console entry

`console.html#/demo` starts the company 8 story. The `#/demo/creation`, `/authority`, `/pay`,
`/refusal`, `/revoke`, and `/receipts` suffixes are shareable steps; each receipt opens an in-app
detail with a link back to the originating step. Browser Back and Forward retain the step.
The replay uses `js/charter-record.js`, a small, block-pinned rendering record from
[`aevum-testnet-spec-44005.json`](../deployments/aevum-testnet-spec-44005.json). Its token is
owner-minted **tFISC**; the v4 landing and live console examples are **tUSD8**. Live explorer links
are optional and never needed to complete the replay.

`js/console-entry.js` selects the runtime before loading scripts. The walkthrough and `#/start`
chooser load neither the wallet nor the live read modules. Going to `#/overview` or `#/create`
starts the existing live shell in a fresh document; going back into the walkthrough unloads it.
Reading a company needs no signature; creating one still requires the controller to connect and
submit. This change does not alter the create-company transaction or funding limitations.

To run the disconnected, blocked-network and instrumented-wallet checks, with Chromium on `PATH`:

```bash
pnpm install --frozen-lockfile --filter @fisc/web-tools...
node web/tools/charter-check.mjs
```

Committed to another origin: GitHub Pages, Netlify, an S3 bucket — anything that serves files.

## The seven screens

| # | Screen | What it answers |
|---|---|---|
| 01 | Company overview | Identity, container status, treasury balance, outstanding obligations, active agents, recent activity |
| 02 | People and agents | Participants and their instruments (v3: the registered participant entity, its role, status and consent reference), the CFO appointment, mandate status and limits, the revoke control and what it would do |
| 03 | Treasury | Balance, asset, settled totals, cap headroom for the current UTC window as the contract computes it |
| 04 | Obligations | Beneficiary, asset, amount, created, due date where the deployment models one, approval status, settlement status, on v2+ the contract's own authority class and payee history, and why an unpaid one has not settled |
| 05 | Recurring schedules | The standing instructions the company has issued — beneficiary, asset, amount, interval, next run from `nextRunAt`, runs left from `runsRemaining`, status, and the obligation each run materialised |
| 06 | Approvals | The exact bound tuple — recipient, asset, amount, obligation, mandate version, control version, nonce, expiry — the recipient-allowlist outcome where the mandate has one, and the policy outcome |
| 07 | Activity and evidence | The merged event timeline with tx hashes, and per settlement the onchain record beside the context it commits to |

## What each screen reads from chain

Every figure is a read. Nothing on any screen is a constant in the code.

| Screen | Reads (JSON-RPC `eth_call` / `eth_getLogs`) |
|---|---|
| 01 | `CompanyRegistry.{controllerOf,treasuryOf,executionModuleOf,controlVersion,tokenIdOf,manifestOf}`, `CompanyNFT.{companyName,ownerOf}`, `ERC20.{symbol,decimals,balanceOf}`, `MandateRegistry.{currentMandateId,mandateOf,isHalted,spendOf,headroom}`, `AppointmentRegistry.appointmentOf`, event sweep |
| 02 | `AgentIdentity.{agentCount,operatorOf}`, `AppointmentRegistry.appointmentOf` (v3: `currentAppointmentId` then `appointmentOf(id)`), `ParticipantRegistry.{participantsOf,participantOf}` where the manifest names it, mandate and obligation reads |
| 03 | `ERC20.balanceOf`, `MandateRegistry.{mandateOf,spendOf,headroom}`, `PaymentSettled` events |
| 04 | `ObligationManager.{obligationCount,obligationOf}`, mandate plus `headroom` for the derived reason; on v2 `MandateRegistry.authorityClass`, `ExecutionModule.paidCount` and `MandateRegistry.previewConsume` |
| 05 | `ObligationManager.{scheduleCount,scheduleOf,runsRemaining,nextRunAt}` per schedule, plus the `ScheduleRan` event that names the obligation each run materialised. On v1–v3 `scheduleCount()` reverts, and the screen says the deployment predates schedules rather than that the company has none |
| 06 | `eth_getTransactionByHash` + `eth_getTransactionReceipt` per recorded attempt, calldata decoded to the approval tuple, `eth_call` replay at `block − 1` for a refusal's reason, `approvalDigest` for the digest |
| 07 | the whole event log over the deployment window, in 900-block chunks, plus the obligation each settlement names and, on v2, `EvidenceRegistry.evidenceOf(digest)` for each settlement and each denial |

**Provenance is printed on every screen** — block number, chain time, and whether the Company API or
the chain answered. A number without its provenance is a claim, so it is not printed without it.

## The wallet layer (self-serve onboarding)

`web/wallet/` is a second, bundled app: wagmi + RainbowKit, built to one IIFE file the console loads
with a script tag. It is **additive**. Remove `dist/wallet.js` and the console is exactly the read-only
page above; the sidebar says there is no signer and every screen still reads.

| Slot | What it does |
|---|---|
| Sidebar panel | Connect / disconnect, the connected address and tQDAY balance, the chain, and a wrong-network state that names both chains and offers `wallet_addEthereumChain` when the wallet does not know QDay Aevum yet |
| `#/create` | Name → `CompanyFactory.createCompany(name, controller)` from the connected signer → the `CompanyCreated` event is decoded out of the receipt, `companyName(tokenId)` and `ownerOf(tokenId)` are read back from the NFT, and the page hands off to the new company's screen |
| Company overview | A founder-controls card after the identity block: treasury address with copy, the exact funding state, and appoint-an-agent — execution key → if the address has no `AgentIdentity`, register it first → `appoint` → appointment status read back from `AppointmentRegistry` |

```bash
cd web/wallet && pnpm install --frozen-lockfile && pnpm build      # writes web/dist/wallet.js + web/dist/wallet.css
python3 -m http.server 8080 --directory web   # then open http://localhost:8080/
```

QDay Aevum is chain `44005`, name **QDay Aevum**, native currency **tQDAY**, explorer from
`contracts/script/config/chain.json` (`https://explorer-test.qday.info`). WalletConnect needs a project
id, and a project id is a credential: set `window.FISC_WALLETCONNECT_PROJECT_ID` before the bundle loads
to enable mobile wallets. Without it the modal offers the wallets the browser already has, and the
bundle contains no credential of any kind.

The identity token is soulbound on purpose. `CompanyNFT` reverts every transfer with
`CompanyNFTTransferDisabled`, so no screen in this console offers to send it; the identity card says so
in words.

**tUSD8 has no public mint.** Supply is fixed at 3,227,400 and `mint` reverts for anyone but a minter
(`FiatToken: caller is not a minter`), and there is no faucet. A new company's treasury is therefore
empty and the console says so, with the address to receive a transfer — it never implies a visitor can
fund themselves.

Checks (Chromium on `PATH`, as for the render check; `pnpm install` at the repository root first, because
`wallet-check.mjs` imports `viem` from `web/tools`):

```bash
node web/tools/wallet-check.mjs --shots=/tmp/wallet-shots   # four wallet states + contrast, 19 assertions
node web/tools/onboard.mjs --key=~/.capy/work/onboarding.key --name="Kestrel Works" --json
```

`wallet-check.mjs` drives the built bundle with a provider the harness controls, and measures WCAG 2.1
contrast from computed styles of every text run in the wallet layer. `onboard.mjs` creates a real
company through the form with a key the browser never sees: `window.ethereum` is answered by a loopback
bridge that signs in Node.

## The render check

```bash
node web/tools/render-check.mjs                     # all three deployments
node web/tools/render-check.mjs --only=v3 --dump=/tmp/dump --shots=/tmp/shots
```

It serves this directory, drives headless Chromium over the DevTools protocol (no dependency: Node's
own WebSocket and a Chromium already on the machine), opens every deployment for both the live and the
exhibit company, visits all seven screens, then loads the landing page for v4, v1 and v3 through the
same checks, and fails on: a console error or uncaught exception; the text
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
  index.html            the landing page
  console.html          the console shell: sidebar, seven routes
  css/tokens.css        colour, type, space and motion tokens, shared by both pages
  css/landing.css       the landing page's sections
  css/console.css       the console's components (cards, tables, pills, notes, skeletons)
  js/landing.js         the landing page's live figures and artifact cards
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

- **The read-only console does not sign, and it holds no key.** With no wallet connected — and with no
  wallet installed — nothing above changes: there is no `window.ethereum` call on any read path, no seed
  phrase, and every screen renders. The revoke control on screen 02 is disabled and says so on screen: a
  control that looked live but could not act would be the dishonesty the rest of the page is built
  against. Signing lives in the additive wallet layer below and is never required to read.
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
- no clipped table cell, no text below 11 px; CLS 0.0000 on the console (the skeleton's card boxes and
  the rendered card boxes are the same rectangles), down from 0.0002 / 1 shift;
- **contrast measured from the rendered DOM, not the palette.** `node web/tools/render-check.mjs
  --pairs` walks every text node in both pages, composites its colour onto the opaque background
  behind it (a `data-contrast-bg` declaration covers the two gradient surfaces), and fails below
  4.5:1 for body text or 3:1 at 24px+ / 19px bold. The check runs on every deployment and company,
  and on both landing visits. Worst pairs shipped: display grey `#8A8A8A` 3.05:1 on `#F1F1EF` at
  34px (floor 3:1), hero body `#F2F7F7` 4.75:1 on the gradient's lightest stop, `#666666` 5.08:1 on
  `#F1F1EF` and 5.74:1 on white, body grey `#5A5A5A` 6.10:1. The dark console this replaced failed
  it in 8 pairs, the worst 3.00:1 (`--dim` on `--panel-2`) at 11px;
- the console's figures cross-checked against independent `viem` reads of the same contracts: 44
  values over both deployments and both companies, all matching (name, balance, halted flag, control
  epoch, mandate status, per-transaction cap, daily headroom, obligation amounts and statuses);
- the Company API adapter exercised against the real `services/` server (both companies agreed with the
  chain on `controlVersion`, treasury and every event timestamp) and against a lying stub, whose
  `controlVersion 99` was discarded with the reason printed in the provenance line while the treasury
  figure stayed the chain's.

The screenshots of that run are in the completion report.
