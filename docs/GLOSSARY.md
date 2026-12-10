# Words used for Fisc

One vocabulary on every page: this README, the console, the video and the submission all use the words
in the first column. The code keeps the names in the third column where they are part of a deployed
interface, because a deployed contract's function names cannot be renamed after the fact.

## The idea in one sentence

Fisc is the finance officer of a company that exists onchain: an AI agent proposes payments, a
deterministic policy engine and an onchain execution module decide which of them may happen, and the
company can withdraw the agent's authority with one transaction.

## The words

| Say this | It means | Code and older names |
|---|---|---|
| **Fisc** | The product surface: the AI finance officer and this repository. Latin for the officer who holds the purse and pays out from it. | — |
| **Programmable Company OS** | The thesis Fisc is one vertical slice of: a company as a governed, composable onchain object rather than a wallet with a logo. | `ProgrammableCompanyOS` is the EIP-712 domain name |
| **Company** | The operating entity. In this build, one company is one identity token plus one treasury plus one execution module plus an agent. | `CompanyFactory.createCompany` |
| **`companyId`** | A company's permanent numeric id, assigned once at creation and never reused. | `CompanyRegistry.companyIdOfToken` |
| **Company NFT** | The company's identity and root namespace. Soulbound: every transfer path, direct or operator-approved, reverts. It is not equity and not a key to the treasury. | `CompanyNFT` |
| **Module manifest** | The per-company record of which contracts serve it: treasury, execution module, and the rest. Resolved from the company root, not from a config file. | `CompanyRegistry.manifestOf` / `setManifest` |
| **Control epoch** | A counter that increments every time anything changes who may spend for a company — an appointment, a mandate issue, a reward, a revocation. Every signed approval names the epoch it was signed under, so any change invalidates approvals signed before it. | `CompanyRegistry.controlVersion` / `bumpControlVersion` |
| **Controller** | The address that governs one company: issues and revokes mandates, appoints agents, and signs every payment approval. In this build, a single EOA. | `CompanyRegistry.controllerOf` |
| **Governance** | The rules for who may change a company's configuration. This slice implements single-founder governance; the module boundary exists so multisig or threshold governance can replace it. | — |
| **Treasury** | One company's ERC-20 balance. Its only outflow is `execute()`, callable solely by that company's execution module, whose address is fixed in the constructor. There is no owner, no sweep and no arbitrary call. | `CompanyTreasury` |
| **Agent identity** | A persistent id for an autonomous agent, with an operator address that can be rotated without the agent losing its history. Holding an identity grants nothing. | `AgentIdentity`, `agentId` |
| **Operator** | The human or system that maintains an agent identity. Operator status is not company authority. | `AgentIdentity.operatorOf` |
| **Appointment** | The binding of one agent identity to one company with one dedicated **execution key**. Company-scoped: the same key resolves to zero on any other company. | `AppointmentRegistry.appoint`, `isAppointed` |
| **Execution key** | A plain EOA that submits settlements for one company and pays gas. It can only submit an approval the controller already signed; a stolen key cannot authorise anything. Distinct from the agent identity and from the controller. | `AppointmentRegistry.agentOfKey` |
| **Authority class** | Which signature a payment needs. **Autonomous**: the execution key alone, but only at or below the mandate's autonomous limit and only to a payee this company has already paid. **Conditional**: the controller signs. **Human**: the controller signs and the obligation must have been proposed by the controller, so the agent cannot originate a large payment at all. | `MandateRegistry.AuthorityClass`, `ExecutionModule` |
| **Autonomous limit** | The amount at or below which the execution key may authorise alone. Zero means no autonomous spending, which is the v1 behaviour. | `mandate.autonomousLimit` |
| **Conditional limit** | The amount at or below which a controller signature is enough. Above it the payment is human authorisation and additionally requires an obligation the controller proposed. | `mandate.conditionalLimit` |
| **Founder governance** | The governance module: it owns `controllerOf`, and rotating the founder is a two-step transfer that bumps the control epoch. Replaces v1's controller address frozen at creation. | `FounderGovernance` |
| **Participation instrument** | A typed economic relationship with a participant: compensation, equity reference, profit participation, revenue participation. Terms stay offchain behind a hash; terminating it preserves what has already accrued. | `ParticipationRegistry` |
| **Evidence record** | The onchain commitment for one settlement decision: the digest that was verified, the obligation, the context hash, the policy version, the decision and the authority class. Denials get one too. | `EvidenceRegistry`, `EvidenceRecorded` |
| **Denial record** | `recordDenial`: a separate, successful transaction that re-derives a refusal onchain and writes the evidence for it. It reverts `DenialWouldSucceed`, so a denial cannot be forged. A status-0 refusal emits nothing by itself. | `ExecutionModule.recordDenial` |
| **Mandate** | A versioned set of enforceable limits on what an agent may pay: per-transaction, daily and monthly caps in one asset, a validity window, and a lifecycle. Enforced onchain. | `MandateRegistry`, `mandateId`, `mandateVersion` |
| **Version** (of a mandate) | A mandate's revision counter. Changing a mandate's terms creates a new version; approvals name the version they were signed under and cannot authorise a later one. | `MandateRegistry.revise` |
| **Cap** | A spending ceiling: per-transaction, per UTC day, or per calendar month. Refusals are `PerTxCapExceeded`, `DailyCapExceeded`, `MonthlyCapExceeded`. | `MandateRegistry.consume` |
| **UTC window** | The clock convention for daily and monthly caps. Days and months are UTC calendar periods, not rolling 24-hour windows. | `TimeLib.dayIndex` / `monthIndex` |
| **Obligation** | What the company owes a beneficiary: asset, amount, due date, terms hash, status. Recording one is **not** permission to pay it. | `ObligationManager`, `obligationId` |
| **`requestId`** | The identifier that makes a settlement one-shot. An obligation settles at most once per `requestId`. | `ObligationManager.obligationIdOfRequest` |
| **Approval** | The controller's EIP-712 signature over one exact payment: company, treasury, obligation, recipient, asset, amount, mandate id and version, control epoch, nonce, deadline. It authorises that payment and nothing else. | `PaymentApproval`, `PaymentApprovalLib` |
| **EIP-712** | The typed-data signing standard used for approvals, so the payload a human signs is readable and domain-separated. The domain is `ProgrammableCompanyOS` / `1`. | `ExecutionModule.domainSeparator` |
| **Nonce** | A per-signer counter that makes an approval usable once. A replay reverts `NonceAlreadyUsed`. | `ExecutionModule.nonceUsed` |
| **Execution module** | The single chokepoint through which a company's treasury can pay out. One per company. Re-checks every field of every settlement against the mandate, the obligation and the signature. | `ExecutionModule.executePayment` |
| **Settlement** | A payment that happened: the treasury transferred the asset and the obligation flipped to `Settled`. | `PaymentSettled` event |
| **Settlement digest** | The EIP-712 digest that was verified, emitted with the settlement so an auditor can correlate the onchain event to the signed payload. | `approvalDigest` |
| **Refusal** | A mined transaction with `status 0`. The chain charged gas and permanently rejected the payment. A refusal is evidence, not an error in a log. | revert status `0x0` |
| **Halt** | The durable per-company latch set by `revoke`. While halted, no mandate can be issued or revised for that company. Re-arming is deliberately not one call. | `MandateRegistry.isHalted`, `CompanyHalted` |
| **Revoke** | The kill switch: halts the company, marks the mandate `Revoked`, and bumps the control epoch so approvals in flight go stale. | `MandateRegistry.revoke` |
| **Suspend** | The reversible pause. Suspending marks a mandate `Suspended` and stops settlement, but leaves the company able to resume. | `MandateRegistry.suspend` / `resume` |
| **Policy engine** | The deterministic offchain gate. Re-derives every field of every model intent from chain state and denies with a readable reason. Never calls a model. | `cfo-runtime/src/policy` |
| **Intent** | The model's only output: a proposed payment, with a rationale. Not an authorisation. | `cfo-runtime/src/domain` |
| **Executor** | The offchain component that signs an already-authorised payment and waits for a receipt. It never decides anything, and it never retries an unknown outcome. | `cfo-runtime/src/executor` |
| **Evidence** | The chain from request to settlement: obligation, intent, policy decision, approval, transaction hash, settlement event. Onchain state and events are authoritative; the runtime's local trail is a convenience. | `cfo-runtime/src/evidence` |
| **`tUSD8`** | The test stablecoin settlement asset on Aevum testnet. **6 decimals**, not 18. | `0x456569838f1d43009A91ebA4263147Afd7233483` |
| **`tQDAY`** | The native gas token on Aevum testnet, 18 decimals. | — |
| **Aevum** | QDay's EVM testnet, chain id `44005`. | `rpc-test.qday.info` |
| **Shanghai** | The EVM hardfork Aevum runs. No Cancun opcodes (`PUSH0` aside), no transient storage, no `MCOPY`. Gated by `script/check-opcodes.py`. | `evmVersion: shanghai` |
| **Verified** | Exactly one thing: `GET /api/v2/smart-contracts/<address>` on the Blockscout explorer returns `is_verified: true`. Nothing else counts as verified. | explorer API |
| **Northstar Labs** | Company 1 on the live chain. The revoked exhibit: mandate revoked, company halted, 4.0 tUSD8 permanently immovable. | `companyId = 1` |
| **Northstar Ops** | Company 2 on the live chain. The live demo: mandate active, treasury 4.0 tUSD8, obligation 3 approved and deliberately unpaid. | `companyId = 2` |

## Amounts and decimals

**`tUSD8` has 6 decimals**, so **1 tUSD8 = 1,000,000 base units** and 1 base unit = 0.000001 tUSD8.
Every figure in these documents is quoted in whole tUSD8 with the symbol — `0.15 tUSD8`, `100 tUSD8`,
a 0.25 tUSD8 cap — unless the sentence says **base units**, in which case it is the raw integer the
contract and the token's `transfer` work in.

| From | To | Rule | Example |
|---|---|---|---|
| tUSD8 | base units | multiply by 1,000,000 | `0.15 tUSD8` → `150000` |
| base units | tUSD8 | divide by 1,000,000 | `4000000` → `4.0 tUSD8` |

Base units appear in exactly three places, and each one labels them: JSON returned by the API and
written by the indexer, `deployments/*.json`, and the arguments inside a custom error — because a
revert prints the integer it was handed. `PerTxCapExceeded(300000, 250000)` is therefore 0.3 tUSD8
against a 0.25 tUSD8 cap, and the raw pair is quoted beside the decimal wherever it is evidence.

## Words this project does not use

- "Trustless". The controller is trusted, the signer is trusted, the chain is trusted. What the design
  removes is *unbounded* authority, not trust.
- "Autonomous agent" without qualification. An agent may authorise a payment alone only in the narrow
  autonomous band of a mandate, and only to a payee the company has already paid. Everything above
  that band needs the controller's signature, and an agent never approves its own exceptional payment.
- "Equity", "tokenised ownership", "share". The company NFT is an identity and a namespace, and it is
  soulbound precisely so that it cannot be read as a security.
- "Audited". Nothing here has been audited. Tests and an internal review are not an audit.
