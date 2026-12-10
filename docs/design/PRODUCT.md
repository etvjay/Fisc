# Programmable Company OS

## Product Definition and Product Strategy

**Status:** Working product brief  
**Version:** 0.2-draft

---

## Foundational product declaration: the Company NFT is the company root

The Company NFT MUST be understood as three things at once: **the company's unique identity, its container handle, and its root namespace**. It is the canonical entry point to the company's programmable operating environment. The user should experience one company identity with a coherent set of capabilities, not a loose collection of unrelated contracts and dashboards.

The NFT resolves to the company's permanent `companyId`, container record, and module manifest. Every company capability—governance, treasury, people, participation, agents, mandates, obligations, evidence, and future modules—belongs to that namespace. Modules may be separately deployed and independently upgraded under policy, but they remain resources of that company and are resolved through its root.

**MVP:** create the NFT and canonical root record together; register the initial modules; make the company workspace resolve all resources from that root. **Complete product:** support governed module extension, versioning, migration, scoped discovery, and continuity of the namespace through controlled changes of control. The NFT is not a free-transfer admin key, legal ownership certificate, or equity instrument.

## 1. Product thesis

A company is more than a legal record, a bank account, a set of chat channels, and a collection of people. It is a coordinated system of identity, authority, obligations, economic relationships, assets, decisions, and operational work.

Today, those elements are spread across legal documents, payroll and accounting tools, bank accounts, SaaS permissions, spreadsheets, multisigs, and human memory. Delegating work to AI agents adds another layer: the company needs to define what an agent is allowed to do, on whose behalf, with which funds, under what limits, with what evidence, and how that authority is revoked.

Programmable Company OS makes those relationships explicit and composable. It gives each company a persistent onchain identity and container, isolated financial execution, governed participation records, and scoped agent authority.

**Product promise:** A company can establish its operating structure, delegate bounded work, manage obligations, and settle authorized payments with inspectable evidence.

## 2. The problem

The problem is not simply that businesses lack a dashboard. The deeper problem is fragmented authority.

- Company identity and legal ownership live in one place.
- Treasury access lives in bank permissions or smart-contract roles.
- Worker agreements and compensation live in documents or payroll systems.
- AI agent permissions often live in prompts, API keys, environment variables, or brittle application logic.
- Payment obligations live in invoices, spreadsheets, and accounting records.
- Approvals are scattered across chat, email, multisig interfaces, and internal tools.
- Evidence of what happened is fragmented between transaction explorers and offchain systems.

This fragmentation makes it difficult to answer basic operating questions reliably: Who is authorized to act? What exactly can this agent spend? What does the company owe? Which approval covers this payment? Can the authority be revoked? Can the resulting settlement be independently verified?

## 3. Target users

### Initial user

A founder or operator building a digitally native, globally distributed, or agent-enabled company who needs programmable financial operations without giving agents unrestricted control of company funds.

### Adjacent users

- Founders and company controllers.
- Finance and operations leads.
- Workers and contractors receiving compensation or other participation.
- Advisors and investors who need scoped visibility.
- Agent developers and operators.
- Acquirers or successors who need a governed control-transition process.

The initial product should not attempt to serve every company type. Its first user is a founder who already accepts digital assets or programmable payment infrastructure and has a concrete need to delegate bounded financial tasks.

## 4. Product objects

The product's nouns must stay stable:

| Object | Meaning | Not the same as |
|---|---|---|
| Company | Operating entity represented in the system | Company NFT or wallet |
| Company Container | Canonical aggregate and module composition root | One giant contract holding all state |
| Company NFT | Unique identity/handle associated with the container | Legal equity or unrestricted authority |
| Governance | Rules and actors for company decisions | NFT ownership alone |
| Participant | Person or organization connected to the company | Economic instrument |
| Participation instrument | Specific economic or voting terms | Participant identity |
| Agent identity | Persistent agent identity | Company appointment |
| Appointment | Agent's relationship with a specific company | Global agent permission |
| Mandate | Versioned scope of authority | Natural-language prompt |
| Treasury | Company-isolated asset and execution boundary | Shared product wallet |
| Obligation | What the company owes | Permission to transfer funds |
| Approval | Scoped authorization for an action | General approval to spend |
| Evidence | Record of decision and execution chain | AI explanation alone |

## 5. Core product loop

1. **Establish:** Founder creates a company container and its isolated treasury.
2. **Organize:** Founder adds people, roles, governance rules, and economic instruments.
3. **Delegate:** Founder appoints an AI CFO identity to the company under a versioned mandate.
4. **Operate:** The CFO monitors obligations and business context, then proposes or executes permitted work.
5. **Authorize:** The policy engine and governance process determine whether an action is autonomous, conditional, or requires human approval.
6. **Settle:** The execution module calls the company's treasury and records the result.
7. **Verify:** The system links the obligation, mandate, approval, transaction, and settlement evidence.
8. **Revise:** The company changes limits, suspends authority, terminates instruments, or changes control through explicit versioned transitions.

The loop matters more than a long feature list. The product wins when the chain from delegated decision to verified settlement is coherent.

## 6. MVP product

### MVP user story

A founder creates a company, funds its isolated treasury, appoints an AI CFO, gives it a bounded spending mandate, records a worker payment obligation, and observes the CFO settle the payment. The founder then demonstrates that an over-limit payment is blocked and that revocation immediately removes the agent's authority.

### MVP capabilities

- Create a company and Company Container.
- Mint/associate a unique Company NFT.
- Resolve the NFT to the canonical container and module manifest.
- Initialize an isolated treasury.
- Configure initial founder governance.
- Register an agent identity.
- Create a company-specific appointment.
- Issue a versioned mandate with transaction and cumulative limits.
- Create and approve a full-payment obligation.
- Execute via a dedicated ExecutionModule.
- Verify settlement from chain state/events.
- Suspend or revoke the appointment/mandate.
- Show company, treasury, agent, obligations, approvals, and activity in a minimal interface.

### MVP experience

**Company overview:** company identity, container status, treasury balances, outstanding obligations, active agents, and recent activity.

**People and agents:** participants, CFO appointment, mandate status, limits, and revoke control.

**Obligations:** beneficiary, asset, amount, due date, approval status, and settlement status.

**Approvals:** exact action details, including recipient, asset, amount, obligation, expiry, and policy outcome.

**Evidence/activity:** request, policy result, approval, transaction hash, and verified settlement.

### MVP success criteria

The product must prove more than a transaction button:

- A company has a stable identity and container.
- Two companies have separate treasuries.
- A company-specific agent appointment cannot act for another company.
- Limits are enforced at the smart-contract execution boundary.
- Revoked mandates fail onchain.
- A payment obligation settles exactly once.
- The transaction can be independently verified.

### Deliberately not in MVP

- Legally recognized tokenized equity.
- Automated profit determination.
- Fully automated revenue participation.
- An acquisition marketplace.
- Arbitrary agent execution.
- Shared treasury pools.
- General-purpose ERP replacement.
- Complex multi-jurisdiction payroll compliance.

## 7. Full product concept

The full product is an operating system for the lifecycle of a programmable company.

### 7.1 Company establishment

A guided company setup creates the canonical container, identity, governance, treasury, module manifest, and company profile. The company can attach legal registration references, jurisdiction, tax/accounting integrations, and policy configuration without pretending those references are verified unless they are.

### 7.2 Organizational structure

Companies manage founders, directors, employees, contractors, advisors, investors, suppliers, and other counterparties. Each relationship has a role, permissions, visibility scope, and history.

### 7.3 Economic participation

The platform supports separate instruments for:

- Equity references tied to legally maintained ownership records.
- Profit participation with explicit accounting rules.
- Revenue participation over defined qualifying revenue.
- Compensation for employment, contracting, commission, and recurring services.

Every instrument has terms, acceptance, effective period, accrual, amendment, suspension, expiry, termination, and accrued-entitlement handling.

### 7.4 AI CFO and delegated company operations

An AI CFO can monitor cash flow, analyze budgets, identify anomalies, reconcile invoices, forecast obligations, prepare payment runs, manage approved recurring payments, and recommend financial decisions.

Each action is scoped by company appointment, mandate, policy, and current control version. The CFO may operate autonomously inside narrow bounds, conditionally when deterministic rules pass, or only after human authorization.

### 7.5 Financial operations

The platform coordinates budgets, obligations, invoices, approvals, payments, treasury balances, recurring operations, reconciliation, and evidence. It may integrate external banking or accounting systems, but the authority model must stay explicit across those systems.

### 7.6 Governance

The system supports different governance topologies over time: founder-controlled, multi-signature, board approval, member voting, role-based approval, and threshold policies. These models should share common interfaces rather than be hardcoded into one universal governance scheme.

### 7.7 Change of control and acquisitions

A buyer can initiate a controlled company acquisition process. The workflow coordinates due diligence, approved disclosure, consideration, conditions precedent, obligations, participant rights, authority revocation, governance replacement, and final controller transition.

Onchain control transfer does not independently complete legal incorporation, share sale, merger, or regulatory obligations. The system should integrate evidence of offchain completion.

### 7.8 Interoperability and developer platform

Expose stable contract interfaces, event schemas, SDKs, APIs, policy hooks, and agent/MCP interfaces. External agents and business tools can read company-scoped information and submit typed requests without receiving blanket control of the company container or treasury.

## 8. The Company NFT as container identity

The product should lean into the Company NFT as the visible identity and root handle for the company container. The NFT contract can itself store the per-token container record and module manifest. A separate CompanyContainer contract should be introduced only if independent per-company execution logic or a distinct isolation boundary makes it worthwhile. The container may also reference a token-bound account where that adds value.

But three things must remain distinct:

1. The **NFT** identifies the company and participates in controlled change of control.
2. The **Company Container** composes and resolves the company's operating modules and configuration.
3. The **Treasury/Execution boundary** controls assets and verifies each permitted operation.

This is not a limitation. It is what allows the NFT to represent a rich company without making NFT ownership an unrestricted key to the company's assets.

## 9. Product boundaries and differentiation

The product is not trying to replace every ERP, payroll provider, bank, legal registry, or accounting platform. Its differentiating layer is the explicit relationship between company identity, delegated authority, obligations, financial execution, and evidence.

A dashboard that merely displays treasury balances is not enough. A chatbot that proposes payments is not enough. A multisig alone is not enough. The product must offer a common authority model that applies across agents, people, obligations, and company modules.

## 10. Product risks

- **Legal overclaim:** onchain company identity may be mistaken for legal incorporation or equity.
- **Authority ambiguity:** NFT ownership, governance control, module administration, and treasury authorization can be conflated.
- **Agent prompt injection:** an agent may be manipulated into proposing malicious actions; deterministic execution limits reduce but do not eliminate the risk.
- **Offchain truth:** invoices, profit calculations, worker status, and acquisition conditions originate in real-world systems.
- **Operational complexity:** a full company OS can become an overbuilt ERP before the core delegation problem is solved.
- **Chain dependency:** target chain support, stablecoin behavior, finality, fees, and tooling must be verified before deployment claims.
- **Privacy:** worker pay, contracts, and business records should not be public simply because a company has an NFT.

## 11. Roadmap

**MVP:** Company container, NFT identity, isolated treasury, appointment, mandate, obligation, execution gate, evidence.

**V1:** Compensation instruments, people/roles, approvals UI, indexer and reliable reconciliation, SDK/API.

**V2:** Profit/revenue participation, richer policy, accounting-source integrations, multiple governance modes.

**V3:** Acquisitions and controlled change of control, due diligence permissions, succession and key rotation.

**Longer term:** Intercompany relationships, broader financial and operational integrations, interoperable company modules, and a marketplace of compliant agent capabilities.

## 12. Product principle

The company is the primary product object. The NFT is its identity handle. The container is its composition root. Governance establishes authority. Mandates scope delegation. Obligations describe what is owed. Treasury execution settles it. Evidence makes the process inspectable.
