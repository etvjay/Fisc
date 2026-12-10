# Fisc — web console

A single self-contained page. No build step, no dependencies, no key.

It reads live state from QDay Aevum testnet (chain 44005) over JSON-RPC in the browser and renders:

- **Treasury** — balance of the company's onchain treasury
- **Mandate** — per-transaction / daily / monthly caps and lifecycle status
- **Agent authority** — whether spending is halted, and the control epoch
- **Obligations** — beneficiaries, amounts, statuses
- **Run CFO** — proposes payments and shows the policy verdict for each, with the reason
- **Onchain evidence** — every step as a real transaction with an explorer link

`?company=1` shows the revoked-state exhibit; the default is company 2, which has a live mandate.

## Run it

Any static server. For example:

```bash
python3 -m http.server 8080 --directory web
# open http://localhost:8080/?company=2
```

Deploy anywhere that serves static files: Netlify, Vercel, GitHub Pages, an S3 bucket.

## What this page does and does not do

It **reads** chain state and runs the policy check **in the browser** against state derived from chain.
That is correct for a demo and honest about what it is: no transaction is signed here.

In the full system the policy engine runs in `cfo-runtime/` and the executor signs with a company-scoped
execution key. The browser never holds that key — that separation is the point.
