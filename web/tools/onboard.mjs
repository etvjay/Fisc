#!/usr/bin/env node
/**
 * Create a company through the console's own form, with a key the console never sees.
 *
 * This is the demonstration, not a scripted transaction: it opens the built console in headless
 * Chromium, types the name into the create form, clicks the button the founder clicks, and reads the
 * result out of the rendered page. The only thing replaced is the browser wallet: `window.ethereum`
 * is a provider whose requests are answered by `wallet-harness.mjs`, which signs with the key at
 * `--key` and nothing else. That key is read here, kept in memory, and never printed.
 *
 *   node web/tools/onboard.mjs --key=~/.capy/work/onboarding.key --name="Kestrel Works"
 *   node web/tools/onboard.mjs --key=... --name=... --shots=<dir> --json
 *
 * Exit 0 only when the page renders the created company with its ids and the explorer hash.
 */
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  serve, startBridge, shim, launchBrowser, debuggingUrl, Session, openTarget,
  evaluate, waitFor, screenshot, WEB_ROOT,
} from './wallet-harness.mjs';

const args = new Map(process.argv.slice(2).map((a) => {
  const i = a.indexOf('=');
  return i === -1 ? [a.replace(/^--/, ''), 'true'] : [a.slice(2, i), a.slice(i + 1)];
}));

const keyPath = (args.get('key') || '~/.capy/work/onboarding.key').replace(/^~/, homedir());
const name = args.get('name') || 'Kestrel Works';
const shotDir = args.get('shots');
const asJson = args.get('json') === 'true';
const budget = Number(args.get('timeout') ?? 180_000);
const RPC = 'https://rpc-test.qday.info';

async function main() {
  const raw = (await readFile(keyPath, 'utf8')).trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(raw)) throw new Error(`no private key at ${keyPath}`);

  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}/`;
  const bridge = await startBridge({ privateKey: raw, rpcUrl: RPC, chainId: 44005 });
  const port = 9333 + Math.floor(Math.random() * 500);
  const browser = launchBrowser(port);
  const errors = [];
  let session;

  try {
    const ws = new WebSocket(await debuggingUrl(port));
    await new Promise((ok, no) => {
      ws.addEventListener('open', ok, { once: true });
      ws.addEventListener('error', () => no(new Error('debugging websocket failed')), { once: true });
    });
    session = new Session(ws);
    session.on((msg) => {
      if (msg.method === 'Runtime.exceptionThrown') {
        errors.push('uncaught: ' + (msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text));
      }
    });

    const page = await openTarget(session, { shimSource: shim(bridge.url) });
    await page.call('Page.navigate', { url: base + 'console.html?deployment=v4' });
    await waitFor(page.call,
      `/QDay Aevum 44005|Disconnect/.test(document.getElementById('wallet-slot').innerText)`,
      budget, 'the wallet to connect');
    const signer = await evaluate(page.call, `document.getElementById('wallet-slot').innerText`);

    await evaluate(page.call, `document.querySelector('#nav a[data-screen="create"]').click()`);
    await waitFor(page.call, `!!document.getElementById('fw-name')`, budget, 'the create form');

    await evaluate(page.call, `(() => {
      const el = document.getElementById('fw-name');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(el, ${JSON.stringify(name)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitFor(page.call, `document.getElementById('fw-name').value.length > 0`, 5000, 'the name');
    await waitFor(page.call,
      `[...document.querySelectorAll('#screen button')].some((b) => /create company/i.test(b.innerText) && !b.disabled)`,
      10_000, 'the submit button to enable');
    if (shotDir) await screenshot(page.call, join(shotDir, 'create-filled.png'));

    await evaluate(page.call, `[...document.querySelectorAll('#screen button')].find((b) => /create company/i.test(b.innerText)).click()`);
    try {
      await waitFor(page.call,
        `/created|Not created|not created/i.test(document.getElementById('screen').innerText)`,
        budget, 'the create transaction to finish');
    } catch (e) {
      const stuck = await evaluate(page.call, `document.getElementById('screen').innerText`);
      throw new Error(`${e.message}\n\nwhat the screen said when it gave up:\n${stuck}`);
    }
    const text = await evaluate(page.call, `document.getElementById('screen').innerText`);
    const txHref = await evaluate(page.call, `(() => {
      const a = [...document.querySelectorAll('#screen a')].find((x) => /\/tx\/0x/.test(x.href));
      return a ? (a.href.match(/0x[0-9a-f]{64}/i) || [null])[0] : null;
    })()`);
    if (shotDir) await screenshot(page.call, join(shotDir, 'create-result.png'));

    if (!/Company \d+ created/.test(text)) {
      throw new Error('the form did not report a created company:\n' + text.split('\n').filter(Boolean).slice(-6).join('\n'));
    }
    const id = /Company (\d+) created/.exec(text)[1];
    const field = (label) => {
      const lines = text.split('\n').map((l) => l.trim());
      const i = lines.findIndex((l) => l.toLowerCase() === label);
      return i === -1 ? null : lines[i + 1];
    };
    const result = {
      companyId: id,
      tokenId: field('tokenid'),
      name: field('name onchain'),
      treasury: field('treasury'),
      executionModule: field('execution module'),
      owner: field('nft owner'),
      transaction: txHref,
      signer: signer.split('\n').filter(Boolean)[1] || null,
      name,
    };

    // Then the hand-off the brief asks for: open the company and prove its identity card reads the
    // token this transaction minted.
    await evaluate(page.call, `[...document.querySelectorAll('#screen button')].find((b) => /open company/i.test(b.innerText)).click()`);
    await waitFor(page.call, `/tokenId ${result.tokenId}/.test(document.body.innerText)`, budget, 'the company identity card');
    const companyText = await evaluate(page.call, `document.getElementById('screen').innerText`);
    if (shotDir) await screenshot(page.call, join(shotDir, 'company-identity.png'));
    result.identityCard = /Non-transferable/.test(companyText);
    result.landed = new URL(await evaluate(page.call, 'location.href')).search;

    if (asJson) console.log(JSON.stringify({ ...result, consoleErrors: errors }, null, 2));
    else {
      console.log('created through the console form:');
      for (const [k, v] of Object.entries(result)) console.log(`  ${k.padEnd(16)} ${v}`);
    }
    if (errors.length) throw new Error('console errors: ' + errors.join(' | '));
    if (!result.identityCard) throw new Error('the company screen did not render the soulbound statement');
  } finally {
    try { session?.ws.close(); } catch { /* closed */ }
    browser.kill('SIGKILL');
    bridge.close();
    server.close();
  }
}

main().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
