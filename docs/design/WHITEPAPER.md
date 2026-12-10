# Programmable Company OS

## A Company as a Governed, Composable Onchain Operating System

**Whitepaper draft**  
**Version:** 0.2-draft  
**Document type:** Product and protocol thesis, not an investment offering or legal opinion

---

## Foundational protocol declaration: identity, container handle, root namespace

The Company NFT is the protocol's canonical representation of a company: **its unique identity, container handle, and root namespace**. This is the root from which the company's programmable environment is resolved. The token is therefore not an isolated badge attached to a company dashboard; it is the stable onchain anchor for the company's modules, configuration, and history.

The root namespace gives the system a consistent answer to a critical question: *which company does this resource, authority, obligation, or action belong to?* Governance, treasury, execution, participants, economic instruments, agent appointments, mandates, obligations, evidence, and future extensions are all scoped to that same permanent company identity. Separate contracts and offchain services may implement those capabilities, but they must resolve to and respect the canonical company root.

In the MVP, the NFT/registry may hold the container record and module manifest directly. In the complete protocol, the root can coordinate versioned modules, governed extensions, migration, and controlled change of control while preserving company identity and history. The design deliberately separates root identity from unrestricted authority: NFT ownership alone does not authorize arbitrary withdrawals, override governance, or establish legal ownership.

## Abstract

Companies coordinate people, capital, authority, obligations, decisions, and operational work. Those components are represented across disconnected institutions and software systems. As AI agents become capable of performing financial and operational tasks, the gap becomes more consequential: agents need durable identity, company-specific authority, bounded budgets, approval rules, execution constraints, revocation, and verifiable evidence.

Programmable Company OS proposes a company-level operating model that combines a persistent onchain identity, a composable Company Container, isolated treasury infrastructure, explicit governance, typed economic participation, scoped AI-agent appointments, obligation management, and evidence-linked settlement.

The central design principle is separation of concerns. Company identity is not legal ownership. A Company NFT is not automatically equity. An agent identity is not a company appointment. A mandate is not a prompt. An obligation is not permission to pay. A transaction receipt is not proof that the underlying business decision was legitimate.

The system aims to make company operations programmable without making authority ambiguous.

## 1. The coordination problem

A company is a network of relationships and commitments. It has people who perform work, counterparties who provide goods or services, investors who supply capital, operators who make decisions, and financial accounts from which obligations are settled.

In conventional systems, the company's identity, decision rights, assets, agreements, and activity are maintained across separate systems. The user experience may be integrated, but the underlying authority model often is not.

The emergence of AI agents makes this fragmentation harder to manage. An agent may have access to a finance API, a wallet, an email inbox, an accounting tool, or a procurement workflow. But access credentials do not explain the scope of authority. A prompt does not reliably constrain execution. An application-level policy can be bypassed if the execution key can call the treasury directly.

A programmable company requires a more explicit model:

- What company is the agent serving?
- Who appointed it?
- What is it permitted to do?
- Which assets and recipients are allowed?
- What budget limits apply?
- Which actions require human approval?
- How is approval bound to the exact transaction?
- What happens when the agent is compromised or revoked?
- How can the company prove what was requested, authorized, executed, and settled?

## 2. Design thesis

The company should be a first-class programmable object, rather than a wallet plus a collection of unrelated applications.

A Company Container anchors a set of composable modules and versioned configuration. The Company NFT provides the unique public identity and root handle, and its tokenId-keyed registry record can itself implement the logical container. A separate CompanyContainer contract is optional, not a required second identity layer. Governance defines the decision authority. The Treasury isolates company assets. Appointments and mandates define delegated authority. Obligations represent what the company owes. Execution modules enforce payment rules. Evidence links the complete action lifecycle.

The architecture is modular because each responsibility has different security, privacy, and lifecycle requirements. The product experience is unified because all modules resolve through the same company identity and container.

## 3. The Company Container

The Company Container is the canonical aggregate for one company. It is a stable root from which clients and integrations resolve the company's active modules and configuration. It is a logical architecture boundary, not necessarily a separate contract: the MVP can store its record and module manifest in the CompanyNFT/CompanyRegistry contract.

It can reference:

- Company identity and Company NFT.
- Governance module.
- Treasury.
- Execution module.
- Participant and participation registry.
- Agent appointment and mandate registry.
- Obligation manager.
- Evidence commitments.
- Acquisition/change-of-control manager.
- Module versions, pause state, and control version.

The container is not intended to become one monolithic contract. It is a composition root. Treasury execution, mandate validation, participation terms, and governance decisions remain in modules whose responsibilities can be independently tested and reviewed.

### The NFT question

The Company NFT can be the visible identity and root handle for the container. It can resolve to the container and may be associated with a token-bound account. ERC-721 defines unique token identity and transfer behavior; ERC-6551 provides a pattern for associating an account with an NFT so that the NFT can own assets and interact with applications.

However, NFT holder control has consequences. If an account simply treats the current NFT holder as its unrestricted controller, a token transfer can transfer control of all assets and capabilities associated with that account. That is not acceptable as an accidental side effect for a company. This system therefore requires controlled change of control and an execution policy that does not let NFT ownership bypass governance.

The right abstraction is not “the NFT's metadata stores everything.” It is “the NFT is the company's root identity and container handle; its onchain record composes references to specialized state and capability modules.” The NFT contract may implement that root record directly. The container remains modular even when it is not a separate deployed contract.

## 4. Company identity and control

Every company receives a permanent `companyId` and a unique Company NFT. The NFT/registry maintains the logical Company Container record, either directly or through an optional separate container implementation.

The token is not a public promise that its holder owns the legal entity. It is an onchain identity/control reference. A legal company may be incorporated, governed, and owned under offchain law. The system can reference those records and coordinate operational control changes, but does not silently replace them.

Ordinary NFT transfer is disabled. A change of control requires a defined transition involving governance approval, due diligence, consideration, obligation and participation reconciliation, authority rotation, and a final controller transition. A completed transition increments `controlVersion`, invalidating stale authorizations.

## 5. Governance and delegated authority

Governance defines who can create or change the company's operating configuration, appoint agents, alter mandates, approve reserved actions, pause modules, and authorize a change of control.

The system supports a gradual governance model. An initial founder-controlled company can use a simple controller configuration. More mature companies can adopt multisignature, board, role-based, or threshold governance without changing the core domain model.

### AI CFO identity

An agent identity is persistent and separate from any one company. The identity may be associated with an operator and implementation metadata. It does not automatically have access to company assets.

### Company appointment

A company-specific appointment binds the agent identity to one company. The same identity can serve multiple companies, but each company has a separate appointment, execution key, mandate, and authority history.

### Mandate

A mandate is a versioned set of enforceable permissions and limits. It may specify allowed assets, recipients, functions, per-transaction limits, daily/monthly budgets, validity windows, and approval requirements.

The product distinguishes three authority classes:

1. **Autonomous:** the agent can execute within a pre-approved narrow scope.
2. **Conditional:** the action executes only when deterministic policy conditions pass.
3. **Human authorization:** a human or governance process must approve the exact action.

An agent cannot approve its own exceptional transaction. Its explanation is not a substitute for authorization.

## 6. Obligations, payments, and settlement

An obligation records what the company owes to a beneficiary. It includes the company, beneficiary, asset, amount, due date, terms, and status.

A payment request is a separate instruction to settle that obligation. The request is checked against the active mandate, governance policy, approval requirements, and Treasury balance. Only the authorized execution path may call the Treasury.

The transaction then produces settlement evidence. The system links the obligation to the payment request, mandate, approval, transaction, and transfer event.

This separation prevents a dangerous ambiguity: recording an obligation must not automatically permit an agent to move funds.

## 7. Economic participation

The company can associate people and counterparties with distinct economic instruments. The first design recognizes four families:

- **Equity:** ownership rights defined by applicable legal documents and registers.
- **Profit participation:** a defined share of a specified distributable profit pool.
- **Revenue participation:** a defined share of qualifying revenue under explicit exclusions and caps.
- **Compensation:** salary, contractor fees, fixed payments, and commissions.

The system does not assume that all these rights can be represented by the same token. Their rules, legal character, calculation sources, and transferability differ.

For the MVP, compensation is the most direct instrument to integrate with obligations and settlement. Equity should initially be a reference to an external legal cap table. Profit and revenue participation require explicit accounting sources, calculation snapshots, adjustments, and dispute handling.

## 8. Treasury isolation

Each company has an isolated Treasury. The Treasury receives assets and permits only authorized payments through governance or the ExecutionModule.

A dedicated ExecutionModule validates the calling appointment, mandate, company, current control version, allowed action, recipient, asset, limits, nonce, expiry, and required approval. The agent's execution key never receives unrestricted direct Treasury access.

This structure supports compartmentalization: a compromised agent in one company should not gain access to another company's assets or authority.

## 9. Evidence and accountability

The system distinguishes business context from execution proof.

An evidence trail records the request, source obligation, agent recommendation, input/context hash, policy version, policy decision, human approval, transaction submission, onchain settlement, and reconciliation outcome.

A transaction receipt proves that a transaction occurred. It does not prove that an invoice was authentic, work was performed, a profit calculation was fair, or a governance process complied with law. Those claims require their own evidence and trusted processes.

Sensitive details should not be placed in public chain storage by default. The chain can contain typed commitments, identifiers, and execution outcomes, while detailed private records remain encrypted and permissioned offchain.

## 10. MVP protocol

The MVP focuses on one narrow end-to-end loop:

1. Create a Company NFT and initialize its company/container record.
2. Initialize an isolated company Treasury.
3. Register an agent identity and appoint it to the company.
4. Give it a mandate with enforceable spending limits.
5. Create an approved full-payment obligation.
6. Have the CFO request a payment.
7. Enforce the mandate and approval rules in the ExecutionModule.
8. Settle the payment from the company Treasury.
9. Record and independently verify the settlement evidence.
10. Revoke the mandate and prove that further execution fails.

This MVP deliberately avoids tokenized legal equity, autonomous profit accounting, partial settlement, and acquisition automation.

## 11. Full system

The complete product adds organizational participation, compensation and other economic instruments, richer governance, accounting integrations, budget and invoice workflows, recurring operations, privacy-scoped auditor access, acquisitions, controlled succession, APIs, SDKs, agent/MCP integrations, and operational monitoring.

It remains a company operating layer, not a claim to replace all legal, banking, accounting, or enterprise software systems.

## 12. Threat model and trust assumptions

The architecture assumes that agents can make mistakes, be manipulated, or be compromised; backend services can be misconfigured; transaction executors can fail; data providers can be wrong; and governance keys can be lost or compromised.

Controls include:

- Least-privilege appointments and execution keys.
- Onchain enforcement of critical limits.
- Typed approvals bound to exact parameters.
- Revocation and emergency pause.
- Control-version invalidation.
- Company treasury isolation.
- Replay and duplicate-settlement protection.
- Independent settlement verification.
- Module upgrade governance.
- Private data minimization and encryption.
- Clear recovery procedures.

The system cannot eliminate business fraud, false invoices, legal disputes, or incorrect offchain accounting. It can make authority and execution more explicit and preserve the evidence needed to investigate them.

## 13. Adoption path

A focused entry point is finance operations for agent-enabled companies. The first use case is not “automate an entire company.” It is “allow an AI CFO to perform a narrow financial task under a verifiable company mandate.”

Once the authority and settlement loop is reliable, the platform can add compensation, participation, operational roles, accounting integrations, governance models, and change of control.

## 14. Conclusion

A programmable company should not be a wallet with a logo or an NFT with an unrestricted admin key. It should be a governed composition of identity, modules, participants, economic instruments, delegated authority, obligations, treasury, and evidence.

The Company NFT gives the company a stable onchain identity and root container handle. Its logical container record makes the operating model composable. Governance determines authority. Mandates bound agents. Obligations describe what is owed. Treasury execution settles authorized actions. Evidence makes the lifecycle inspectable.

That is the foundation for a company that can be operated by people and agents without making control invisible or unbounded.

---

## References

- [EIP-721: Non-Fungible Token Standard](https://eips.ethereum.org/EIPS/eip-721)
- [ERC-6551: Non-fungible Token Bound Accounts](https://ercs.ethereum.org/ERCS/erc-6551)

The referenced standards are architectural building blocks, not proof that a specific chain deployment or implementation is production-ready.
