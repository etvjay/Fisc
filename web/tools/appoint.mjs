#!/usr/bin/env node
/**
 * Appoint an agent through the console's founder-controls card.
 *
 * Same shape as `onboard.mjs`: the console's own form, driven in headless Chromium, with a provider
 * bridge signing in Node. The execution key is an address with no key behind it — the appointment
 * only needs the address — so this proves the form, not a script.
 *
 *   node web/tools/appoint.mjs --key=~/.capy/work/onboarding.key --company=3 --execution-key=0x…
 *   node web/tools/appoint.mjs --key=... --company=3            # generates a fresh address
 */
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  serve, startBridge, shim, launchBrowser, debuggingUrl, Session, openTarget,
  evaluate, waitFor, screenshot,
} from './wallet-harness.mjs';

const args = new Map(process.argv.slice(2).map((a) => {
  const i = a.indexOf('=');
  return i === -1 ? [a.replace(/^--/, ''), 'true'] : [a.slice(2, i), a.slice(i + 1)];
}));

const keyPath = (args.get('key') || '~/.capy/work/onboarding.key').replace(/^~/, homedir());
const companyId = args.get('company') || '3';
const shotDir = args.get('shots');
const budget = Number(args.get('timeout') ?? 180_000);
const executionKey = args.get('execution-key') || privateKeyToAccount(generatePrivateKey()).address;

async function main() {
  const raw = (await readFile(keyPath, 'utf8')).trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(raw)) throw new Error(`no private key at ${keyPath}`);

  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}/`;
  const bridge = await startBridge({ privateKey: raw, rpcUrl: 'https://rpc-test.qday.info', chainId: 44005 });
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
    await page.call('Page.navigate', { url: `${base}console.html?deployment=v4&company=${companyId}` });
    await waitFor(page.call, `!!document.getElementById('fw-controller')`, budget, 'the founder controls card');
    await waitFor(page.call,
      `/Founder controls[\\s\\S]*Execution key/i.test(document.getElementById('fw-controller').innerText)`,
      budget, 'the appoint form');

    if (shotDir) await screenshot(page.call, join(shotDir, 'appoint-before.png'));

    await evaluate(page.call, `(() => {
      const el = document.getElementById('fw-key');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(el, ${JSON.stringify(executionKey)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await evaluate(page.call, `[...document.querySelectorAll('#fw-controller button')].find((b) => /^check$/i.test(b.innerText)).click()`);
    await waitFor(page.call,
      `/Agent identity[\\s\\S]*(none|#\\d+)/.test(document.getElementById('fw-controller').innerText) &&
       !/Reading…/.test(document.getElementById('fw-controller').innerText)`,
      budget, 'the identity lookup');

    let card = await evaluate(page.call, `document.getElementById('fw-controller').innerText`);
    const registered = /Register agent identity/.test(card);
    if (registered) {
      await evaluate(page.call, `[...document.querySelectorAll('#fw-controller button')].find((b) => /Register agent identity/i.test(b.innerText)).click()`);
      await waitFor(page.call, `/Appoint agent #\\d+/.test(document.getElementById('fw-controller').innerText)`, budget, 'the appointment button');
    }

    await evaluate(page.call, `[...document.querySelectorAll('#fw-controller button')].find((b) => /Appoint agent #\\d+/i.test(b.innerText)).click()`);
    await waitFor(page.call, `/Read back from the chain/.test(document.getElementById('fw-controller').innerText)`, budget, 'the appointment read-back');
    card = await evaluate(page.call, `document.getElementById('fw-controller').innerText`);
    if (shotDir) await screenshot(page.call, join(shotDir, 'appoint-after.png'));

    const lines = card.split('\n').map((l) => l.trim()).filter(Boolean);
    const field = (label) => {
      const i = lines.findIndex((l) => l.toLowerCase() === label);
      return i === -1 ? null : lines[i + 1];
    };
    const result = {
      companyId,
      executionKey,
      identityRegisteredDuringRun: registered,
      isAppointed: field('isappointed'),
      appointmentId: field('appointmentid'),
      agentId: field('agentid'),
      status: field('status'),
      tx: (await evaluate(page.call, `(() => {
        const a = [...document.querySelectorAll('#fw-controller a')].find((x) => /\\/tx\\/0x/.test(x.href));
        return a ? (a.href.match(/0x[0-9a-f]{64}/i) || [null])[0] : null;
      })()`)),
    };
    console.log(JSON.stringify({ ...result, consoleErrors: errors }, null, 2));
    if (result.isAppointed !== 'true') throw new Error('the appointment did not read back as appointed');
    if (errors.length) throw new Error('console errors: ' + errors.join(' | '));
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
