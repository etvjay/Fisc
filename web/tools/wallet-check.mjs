#!/usr/bin/env node
/**
 * The wallet layer's check.
 *
 * `render-check.mjs` proves the read-only console still works with no wallet. This one proves the
 * write side renders its four states — no provider, provider but no signer, connected on the wrong
 * chain, connected on QDay Aevum — and that the create form, the identity card and the founder
 * controls card are on the page with text a reader can act on. It also measures WCAG contrast from
 * the computed styles of every text run in the wallet layer, because the light palette is the one
 * place where a nice-looking grey can be unreadable.
 *
 *   node web/tools/wallet-check.mjs                 # all scenarios, no screenshots
 *   node web/tools/wallet-check.mjs --shots=<dir>   # plus one PNG per scenario
 *
 * Requires the bundle: `cd web/wallet && pnpm install --frozen-lockfile && pnpm build`. The check says so if it is absent.
 * Chromium must be on PATH, as for render-check.
 */
import { access, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { generatePrivateKey } from 'viem/accounts';
import { companyUrl } from '../wallet/src/link.js';
import {
  serve, startBridge, shim, launchBrowser, debuggingUrl, Session, openTarget,
  evaluate, waitFor, screenshot, WEB_ROOT,
} from './wallet-harness.mjs';

const args = new Map(process.argv.slice(2).map((a) => {
  const [k, v] = a.replace(/^--/, '').split('=');
  return [k, v ?? 'true'];
}));
const shotDir = args.get('shots');
const budget = Number(args.get('timeout') ?? 90_000);

/* A throwaway key so the provider has an account to report. It exists only for this process, is
 * discarded when it exits, and is never funded, so nothing in this check can move a token even if a
 * click went wrong.
 */
const DEMO_KEY = generatePrivateKey();
const RPC = 'https://rpc-test.qday.info';
const CHAIN_ID = 44005;

const results = [];
const failures = [];
const record = (name, ok, detail) => {
  results.push({ name, ok, detail });
  if (!ok) failures.push(`${name}: ${detail}`);
};

async function newPage(session, bridgeUrl, consoleErrors) {
  const target = await openTarget(session, bridgeUrl ? { shimSource: shim(bridgeUrl) } : {});
  target.call.sessionErrors = consoleErrors;
  return target;
}

function collectErrors(session) {
  const errors = [];
  session.on((msg) => {
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      const text = msg.params.args.map((a) => a.value ?? a.description ?? a.type).join(' ');
      // RainbowKit logs a missing WalletConnect project id as a console error; the build deliberately
      // ships without one, so that one line is expected and named rather than hidden.
      if (/projectId|WalletConnect/i.test(text)) return;
      errors.push(text);
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      errors.push('uncaught: ' + (msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text));
    }
  });
  return errors;
}

/* WCAG 2.1 contrast, computed from what the browser actually painted.
 *
 * Text run -> its colour, and the nearest ancestor with a non-transparent background. The threshold
 * is 4.5:1 for body text and 3:1 for text at 24px, or 19px when bold.
 */
const CONTRAST_PROBE = `(() => {
  const parse = (c) => {
    const m = c.match(/rgba?\\(([^)]+)\\)/);
    if (!m) return null;
    const p = m[1].split(',').map((x) => parseFloat(x));
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const lum = ({ r, g, b }) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const ratio = (a, b) => { const l1 = lum(a), l2 = lum(b); const hi = Math.max(l1, l2), lo = Math.min(l1, l2); return (hi + 0.05) / (lo + 0.05); };
  const bgOf = (el) => {
    let n = el;
    while (n && n !== document.documentElement) {
      const c = parse(getComputedStyle(n).backgroundColor);
      if (c && c.a > 0.95) return c;
      n = n.parentElement;
    }
    return parse(getComputedStyle(document.body).backgroundColor) || { r: 255, g: 255, b: 255, a: 1 };
  };
  const roots = [...document.querySelectorAll('.fw-panel, .fw-screen, .fw-card')];
  const out = [];
  for (const root of roots) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const text = (node.textContent || '').trim();
      if (!text) continue;
      const el = node.parentElement;
      if (!el) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none') continue;
      const fg = parse(cs.color);
      if (!fg || fg.a < 0.05) continue;
      const bg = bgOf(el);
      const size = parseFloat(cs.fontSize);
      const bold = Number(cs.fontWeight) >= 700;
      const floor = size >= 24 || (bold && size >= 18.66) ? 3 : 4.5;
      const r = ratio(fg, bg);
      out.push({ text: text.slice(0, 42), size, ratio: Math.round(r * 100) / 100, floor, ok: r >= floor });
    }
  }
  return out;
})()`;

async function measureContrast(call, label) {
  const rows = await evaluate(call, CONTRAST_PROBE);
  const bad = rows.filter((r) => !r.ok);
  record(`${label} · contrast`, bad.length === 0,
    bad.length ? `${bad.length} text runs below floor: ` + bad.slice(0, 4).map((b) => `"${b.text}" ${b.ratio}:1 < ${b.floor}`).join('; ')
      : `${rows.length} text runs measured, lowest ${Math.min(...rows.map((r) => r.ratio))}:1`);
  return rows;
}

/* The create screen hands off to the company it just made. The console and the landing page are
 * separate files, so this asserts the hand-off keeps the console path: a query-only redirect would
 * put a reader on the landing page with `?company=3` in the address bar. No gas, no browser.
 */
function checkHandoff() {
  const cases = [
    ['http://x/console.html?deployment=v4', 'http://x/console.html?deployment=v4&company=3#/overview'],
    ['http://x/console.html?deployment=v1&company=1#/create', 'http://x/console.html?deployment=v1&company=3#/overview'],
    ['http://x/console.html', 'http://x/console.html?company=3#/overview'],
  ];
  for (const [from, expected] of cases) {
    const got = companyUrl(from, 3);
    record('handoff · keeps the console path', got === expected, `${from} -> ${got} (expected ${expected})`);
  }
}

async function main() {
  checkHandoff();
  try {
    await access(join(WEB_ROOT, 'dist', 'wallet.js'));
  } catch {
    console.error('web/dist/wallet.js is missing. Build it first:\n  cd web/wallet && pnpm install --frozen-lockfile && pnpm build');
    process.exit(2);
  }

  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}/`;
  const port = 9333 + Math.floor(Math.random() * 500);
  const browser = launchBrowser(port);
  const bridges = [];
  let session;

  try {
    const ws = new WebSocket(await debuggingUrl(port));
    await new Promise((ok, no) => {
      ws.addEventListener('open', ok, { once: true });
      ws.addEventListener('error', () => no(new Error('debugging websocket failed')), { once: true });
    });
    session = new Session(ws);
    const consoleErrors = collectErrors(session);

    /* 1. No provider at all: the console must read exactly as it did, and the panel must say why
     *    there is no signer rather than looking broken.
     */
    {
      const page = await newPage(session, null, consoleErrors);
      await page.call('Page.navigate', { url: base + 'console.html?deployment=v4' });
      await waitFor(page.call, `!!document.getElementById('wallet-slot')`, budget, 'the wallet slot');
      const panel = await evaluate(page.call, `document.getElementById('wallet-slot').innerText`);
      record('disconnected · no provider', /Connect wallet/.test(panel) && /No browser wallet is installed/.test(panel),
        JSON.stringify(panel));
      const overview = await waitFor(page.call,
        `document.getElementById('screen').getAttribute('aria-busy') === 'false' ? document.getElementById('screen').innerText : ''`,
        budget, 'the overview to render without a wallet');
      record('disconnected · console still reads', /Northstar Labs/.test(overview) && /Non-transferable/.test(overview),
        overview.split('\n').filter(Boolean).slice(0, 3).join(' | '));
      await measureContrast(page.call, 'disconnected');
      if (shotDir) await screenshot(page.call, join(shotDir, 'wallet-disconnected.png'));
      record('disconnected · no console errors', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
      await page.close();
    }

    /* 2. A provider with no account: the wallet exists, nobody has connected it. Clicking connect
     *    opens the modal; the injected wallet is among the choices.
     */
    {
      const bridge = await startBridge({ privateKey: null, rpcUrl: RPC, chainId: CHAIN_ID });
      bridges.push(bridge);
      const page = await newPage(session, bridge.url, consoleErrors);
      await page.call('Page.navigate', { url: base + 'console.html?deployment=v4' });
      await waitFor(page.call, `!!document.getElementById('wallet-slot')`, budget, 'the wallet slot');
      const panel = await evaluate(page.call, `document.getElementById('wallet-slot').innerText`);
      record('not connected · provider present', /Connect wallet/.test(panel) && /No signer is connected/.test(panel), JSON.stringify(panel));
      await evaluate(page.call, `[...document.querySelectorAll('#wallet-slot button')].find((b) => /connect wallet/i.test(b.innerText)).click()`);
      await waitFor(page.call, `/Connect a Wallet/i.test(document.body.innerText)`, budget, 'the connect modal');
      const modal = await evaluate(page.call, `[...document.querySelectorAll('[role="dialog"]')].map((d) => d.innerText).join(String.fromCharCode(10))`);
      record('not connected · modal offers the browser wallet', /Browser Wallet|MetaMask|Coinbase/i.test(modal),
        modal.split('\n').filter(Boolean).slice(0, 6).join(' | '));
      if (shotDir) await screenshot(page.call, join(shotDir, 'wallet-connect-modal.png'));
      await page.close();
    }

    /* 3. Connected on the wrong chain. The wrong chain is stated, not hidden: the page names the
     *    wallet's chain, the required chain, and offers the switch.
     */
    {
      const bridge = await startBridge({ privateKey: DEMO_KEY, rpcUrl: RPC, chainId: 1 });
      bridges.push(bridge);
      const page = await newPage(session, bridge.url, consoleErrors);
      await page.call('Page.navigate', { url: base + 'console.html?deployment=v4' });
      await waitFor(page.call,
        `/Wrong network/.test(document.getElementById('wallet-slot').innerText)`,
        budget, 'the wrong-network state');
      const panel = await evaluate(page.call, `document.getElementById('wallet-slot').innerText`);
      record('wrong network · stated with both chains', /chain 1/.test(panel) && /44005/.test(panel), JSON.stringify(panel));
      await evaluate(page.call, `location.hash = '#/create'`);
      const screen = await waitFor(page.call,
        `document.getElementById('fw-create') ? document.getElementById('screen').innerText : ''`,
        budget, 'the create screen');
      record('wrong network · create refuses', /Wrong network/.test(screen) && /Connect a wallet|Wrong network/.test(screen),
        screen.split('\n').filter(Boolean).slice(0, 4).join(' | '));
      await measureContrast(page.call, 'wrong-network');
      if (shotDir) await screenshot(page.call, join(shotDir, 'wallet-wrong-network.png'));
      record('wrong network · no console errors', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
      await page.close();
    }

    /* 4. Connected on QDay Aevum, a company name typed into the create form. Nothing is submitted:
     *    the screenshot is the form a founder sees before signing.
     */
    {
      const bridge = await startBridge({ privateKey: DEMO_KEY, rpcUrl: RPC, chainId: CHAIN_ID });
      bridges.push(bridge);
      const page = await newPage(session, bridge.url, consoleErrors);
      await page.call('Page.navigate', { url: base + 'console.html?deployment=v4' });
      await waitFor(page.call,
        `/QDay Aevum/.test(document.getElementById('wallet-slot').innerText) && /Connect wallet|Disconnect/.test(document.getElementById('wallet-slot').innerText)`,
        budget, 'the connected state');
      await evaluate(page.call, `location.hash = '#/create'`);
      await waitFor(page.call, `!!document.getElementById('fw-name')`, budget, 'the create form');
      await evaluate(page.call, `(() => {
        const el = document.getElementById('fw-name');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, 'Kestrel Works');
        el.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await waitFor(page.call, `document.getElementById('fw-name').value === 'Kestrel Works'`, 5000, 'the typed name');
      const screen = await evaluate(page.call, `document.getElementById('screen').innerText`);
      const typed = await evaluate(page.call, `document.getElementById('fw-name').value`);
      record('create · form filled', typed === 'Kestrel Works' && /controller/i.test(screen), `value="${typed}" · ` + screen.split('\n').filter(Boolean).slice(0, 4).join(' | '));
      const disabled = await evaluate(page.call, `[...document.querySelectorAll('#screen button')].find((b) => /create company/i.test(b.innerText)).disabled`);
      record('create · submit enabled for a connected controller', disabled === false, `disabled=${disabled}`);
      await measureContrast(page.call, 'create-filled');
      if (shotDir) await screenshot(page.call, join(shotDir, 'wallet-create-filled.png'));
      record('create · no console errors', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
      await page.close();
    }

    /* 5. The company screen: the soulbound identity card and the founder controls card, on live chain
     *    data, with no signer. This is the state a judge sees when they open the console.
     */
    {
      const page = await newPage(session, null, consoleErrors);
      await page.call('Page.navigate', { url: base + 'console.html?deployment=v4&company=1' });
      const overview = await waitFor(page.call,
        `document.getElementById('screen').getAttribute('aria-busy') === 'false' &&
         document.getElementById('fw-controller') ? document.getElementById('screen').innerText : ''`,
        budget, 'the controller card');
      record('identity · tokenId and soulbound statement',
        /tokenId 1/.test(overview) && /Non-transferable/.test(overview) && /CompanyNFTTransferDisabled/.test(overview),
        overview.split('\n').filter(Boolean).slice(0, 6).join(' | '));
      const card = await waitFor(page.call,
        `document.getElementById('fw-controller').innerText.indexOf('Reading the controller') === -1 && document.getElementById('fw-controller').innerText`,
        budget, 'the founder controls card to finish reading');
      record('identity · treasury address and funding state',
        /0xb15e771BEdfb3770b1eb41d25f1CE02557E4d1B7/i.test(card) && /No funds yet/.test(card) && /no public mint/.test(card),
        card.split('\n').filter(Boolean).slice(0, 6).join(' | '));
      record('identity · no send control anywhere', await evaluate(page.call, `!/\\bsend\\b/i.test(document.getElementById('screen').innerText)`), 'the word "send" is absent');
      await measureContrast(page.call, 'company');
      if (shotDir) await screenshot(page.call, join(shotDir, 'wallet-company-identity.png'));
      record('company · no console errors', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
      await page.close();
    }
  } finally {
    try { session?.ws.close(); } catch { /* closed */ }
    browser.kill('SIGKILL');
    bridges.forEach((b) => b.close());
    server.close();
  }

  const pass = failures.length === 0;
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : ' — ' + r.detail}`);
  console.log(`\n${pass ? 'PASS' : 'FAIL'} — ${results.filter((r) => r.ok).length}/${results.length} assertions`);
  process.exit(pass ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
