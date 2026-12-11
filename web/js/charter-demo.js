import { source, explorer, company, asset, balances, mandate, transactions } from './charter-record.js';

const host = document.getElementById('demo-shell');
const root = '#/demo';
const amount = (value) => `${value} ${asset}`;
const recordLabel = 'Demo · recorded testnet run · no transactions';
const recordLink = `<a class="demo-source" href="${source}" target="_blank" rel="noopener">Read the pinned deployment record <span aria-hidden="true">↗</span></a>`;
const mark = '<img src="assets/charter/mark-ink.svg" alt="" width="22" height="22" />';
const logo = `<a class="brand console-brand" href="index.html">${mark}<span>Fisc<small>company console · chain 44005</small></span></a>`;

function facts(...rows) {
  return `<dl class="demo-facts">${rows.map(([name, value]) => `<div><dt>${name}</dt><dd>${value}</dd></div>`).join('')}</dl>`;
}

function receiptLink(key, origin) {
  const { title, status } = transactions[key];
  const via = origin ? `?from=${origin}` : '';
  return `<a class="demo-record" href="${root}/evidence/${key}${via}"><span>${title}</span><span class="demo-status ${status ? 'ok' : 'bad'}">Status ${status}</span></a>`;
}

function gate(key) {
  const { gate: name, selector } = transactions[key];
  return `<code>${name}</code> · <code>${selector}</code>`;
}

const steps = [
  {
    id: 'creation', nav: 'Creation', title: 'Charter the company.',
    intro: 'The founder creates a company with its own identity and isolated treasury. The identity is not a spending key and cannot be transferred.',
    body: facts(['Company', `${company} · #8`], ['Identity', 'Soulbound'], ['Treasury funded', amount(balances.funded)], ['Funding', 'Separate transfer of owner-minted test tokens']),
    receipts: ['create', 'fund']
  },
  {
    id: 'authority', nav: 'Authority', title: 'Give the CFO a mandate, not the treasury.',
    intro: 'The controller appoints the agent and issues its mandate. The execution key can submit a payment, but it cannot widen that authority.',
    body: facts(['Appointment', 'Agent 5 · execution key'], ['Mandate', `#${mandate.id} · recorded version 1`], ['Per payment', amount(mandate.perTransaction)], ['Daily / monthly', `${amount(mandate.daily)} / ${amount(mandate.monthly)}`]),
    receipts: ['appoint', 'mandate']
  },
  {
    id: 'pay', nav: 'Pay', title: 'Pay what the company owes.',
    intro: 'The controller approved an exact payment for obligation #7. The execution key submitted it, and the contract allowed settlement within the cap.',
    body: facts(['Payment', amount(balances.payee)], ['Per-payment cap', amount(mandate.perTransaction)], ['Treasury after settlement', amount(balances.treasury)], ['Payee received', amount(balances.payee)]),
    receipts: ['paid']
  },
  {
    id: 'refusal', nav: 'Refusal', title: 'The contract refuses the over-cap request.',
    intro: 'The agent submitted a larger payment for obligation #8. The contract refused the payment. The debt stayed owed and no funds moved.',
    body: facts(['Controller’s limit', amount(mandate.perTransaction)], ['CFO requested', amount(30)], ['Receipt status', '0 · reverted · no recorded selector'], ['Historical replay', gate('cap')]),
    receipts: ['cap']
  },
  {
    id: 'revoke', nav: 'Revoke', title: 'Take away the agent’s authority.',
    intro: 'The controller revoked the mandate and permanently halted the company. The next payment was within the old cap, but that authority no longer existed.',
    body: facts(['Company after revocation', 'Permanently halted'], ['Second request', `${amount(15)} · obligation #9`], ['Receipt status', '0 · reverted · no recorded selector'], ['Historical replay', gate('halted')]),
    receipts: ['revoke', 'halted']
  },
  {
    id: 'receipts', nav: 'Receipts', title: 'The record outlives the payment authority.',
    intro: 'The receipt tells you what made it into a block. The balance and gate each come from their own read. This walkthrough does not execute any of them.',
    body: facts(['Treasury', amount(balances.treasury)], ['Payee', amount(balances.payee)], ['Still owed', `${amount(30)} + ${amount(15)}`], ['State read', `Block ${balances.block} · Aevum testnet`]),
    receipts: Object.keys(transactions)
  }
];

function renderReceipt(key, origin) {
  const tx = transactions[key];
  const back = origin === 'receipts' ? origin : tx.from;
  return {
    id: back, title: tx.title,
    intro: 'This is a recorded Aevum testnet receipt, not a transaction from this browser.',
    body: `${facts(['Receipt status', tx.status ? '1 · succeeded' : '0 · reverted'],
      ['Receipt block', tx.block], ['Transaction hash', `<code>${tx.hash}</code>`],
      ...(tx.gate ? [
        ['Recorded selector', 'No recorded selector · no receipt logs'],
        ['Historical replay', `${gate(key)} · previewConsume at block ${tx.block}`]
      ] : []))}
      <div class="demo-evidence-actions"><a class="demo-button" href="${explorer}${tx.hash}" target="_blank" rel="noopener">Open testnet explorer <span aria-hidden="true">↗</span></a>
      <a class="demo-button secondary" data-demo-return href="${root}/${back}">Return to ${steps.find((step) => step.id === back).nav}</a></div>`
  };
}

function chooser() {
  return `<article class="demo-panel demo-chooser">
    <p class="demo-kicker">Company OS · Aevum testnet</p>
    <div class="demo-company" data-charter-handoff>${mark}<span><b>Company charter</b><small>Live console entry</small></span></div>
    <h1 id="demo-title" tabindex="-1">Open the console.</h1>
    <p class="demo-intro">Read an existing company, or start a company of your own. Opening either screen does not ask you to sign.</p>
    <div class="demo-choices">
      <div class="card"><h2>Read an existing company</h2><p>Inspect its live treasury, people, obligations and evidence. Reading needs no wallet.</p><a class="demo-button" href="#/overview">Explore a company</a></div>
      <div class="card"><h2>Set up a company</h2><p>Open the creation form. Creating on testnet requires a controller wallet; tUSD8 has no public mint.</p><a class="demo-button secondary" href="#/create">Create your own</a></div>
    </div>
    <p><a href="${root}">Return to the recorded walkthrough</a></p>
  </article>`;
}

function render({ focus = false } = {}) {
  const [path, query = ''] = location.hash.split('?');
  const entry = path === '#/start';
  let stage = steps.find(({ id }) => path === `${root}/${id}`);
  if (!stage) {
    const key = path.startsWith(`${root}/evidence/`) ? path.slice(`${root}/evidence/`.length) : '';
    if (Object.hasOwn(transactions, key)) stage = renderReceipt(key, new URLSearchParams(query).get('from'));
  }
  stage ??= steps[0];
  const index = steps.findIndex(({ id }) => id === stage.id);
  const nav = steps.map(({ id, nav }, n) =>
    `<a href="${root}/${id}"${!entry && stage.id === id ? ' class="active" aria-current="step"' : ''}><span>${nav}</span><span class="n">0${n + 1}</span></a>`).join('');
  const stageReceipts = stage.receipts?.map((key) => receiptLink(key, stage.id === 'receipts' ? 'receipts' : '')).join('') ?? '';
  const prev = steps[index - 1];
  const next = steps[index + 1];
  host.innerHTML = `<div class="app demo-app">
    <aside>${logo}
      <div><p class="demo-kicker demo-nav-title">Recorded walkthrough</p><nav aria-label="Walkthrough steps" data-demo-nav>${nav}</nav></div>
      <div class="side-foot"><p>Separate from the live company console.</p><a href="#/start">Open the live console</a><br /><a href="index.html">Back to Fisc</a></div>
    </aside>
    <main>${entry ? chooser() : `<article class="demo-panel">
      <div class="demo-top"><p class="demo-kicker">${recordLabel}</p><span class="demo-counter" id="demo-position">Step ${index + 1} of ${steps.length}</span></div>
      <div class="demo-company" data-charter-handoff>${mark}<span><b>${company}</b><small>Company 8 · Aevum testnet · ${asset}</small></span></div>
      <h1 id="demo-title" tabindex="-1" aria-describedby="demo-position">${stage.title}</h1>
      <p class="demo-intro">${stage.intro}</p>${stage.body}
      ${stageReceipts ? `<h2 class="demo-subhead">Recorded transactions</h2><div class="demo-records">${stageReceipts}</div>` : ''}
      <div class="demo-provenance"><p><b>Recorded testnet evidence.</b> This case used owner-minted ${asset}. The live console’s v4 company 1 exhibit uses tUSD8; it is a different case.</p>${recordLink}</div>
      ${stage.receipts ? `<nav class="demo-step-controls" aria-label="Back and next">
        ${prev ? `<a class="demo-button secondary" data-demo-back href="${root}/${prev.id}">← Back</a>` : '<span></span>'}
        ${next ? `<a class="demo-button" data-demo-next href="${root}/${next.id}">Next: ${next.nav} →</a>` : '<a class="demo-button" href="#/start">Open the live console →</a>'}
      </nav>` : ''}
    </article>`}</main></div>`;
  document.title = entry ? 'Open the console — Fisc' : `${stage.title.replace(/\.$/, '')} — Fisc walkthrough`;
  if (focus) document.getElementById('demo-title').focus();
}

window.addEventListener('hashchange', () => render({ focus: true }));
render();
