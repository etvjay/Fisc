#!/usr/bin/env node
/**
 * A headless browser with a wallet in it, for checking the write side of the console.
 *
 * The console cannot be exercised through its form without a signer, and a signer in a headless page
 * has to be something the page can talk to. This module gives the page a real EIP-1193 provider
 * (`window.ethereum`) whose requests are answered by a small HTTP bridge in this process. Reads are
 * forwarded to the RPC; `eth_sendTransaction` is signed here, with a key this process holds in memory
 * and never writes anywhere. That makes the path under test the real one — wagmi connector, contract
 * write, receipt, event decode — with the browser wallet replaced by an equivalent provider.
 *
 * The bridge binds 127.0.0.1 on a random port with a random path token, and is closed with the browser.
 */
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { createWalletClient, http, numberToHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

export const WEB_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

export function serve(root = WEB_ROOT) {
  const server = createServer(async (req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
    const file = join(root, path === '/' ? 'index.html' : path);
    if (!file.startsWith(root)) { res.writeHead(403).end(); return; }
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(body);
    } catch {
      res.writeHead(404).end('not found');
    }
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(server)));
}

/* The bridge. A method not listed here is forwarded to the node, so the shim answers anything the
 * wallet would.
 */
export async function startBridge({ privateKey, rpcUrl, chainId }) {
  const account = privateKey ? privateKeyToAccount(privateKey) : null;
  const token = randomBytes(9).toString('hex');
  const wallet = account
    ? createWalletClient({ account, transport: http(rpcUrl) })
    : null;
  const calls = [];

  const server = createServer((req, res) => {
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'content-type',
      'access-control-allow-methods': 'POST, OPTIONS',
    };
    if (req.method === 'OPTIONS') { res.writeHead(204, cors).end(); return; }
    if (!req.url.includes(token)) { res.writeHead(404, cors).end('{"error":{"message":"no"}}'); return; }
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', async () => {
      let msg;
      try { msg = JSON.parse(body); } catch { res.writeHead(400, cors).end(); return; }
      try {
        const result = await handle(msg.method, msg.params ?? []);
        calls.push({ method: msg.method });
        res.writeHead(200, { ...cors, 'content-type': 'application/json' }).end(JSON.stringify({ result }));
      } catch (err) {
        const code = typeof err?.code === 'number' ? err.code : -32603;
        res.writeHead(200, { ...cors, 'content-type': 'application/json' }).end(JSON.stringify({
          error: { code, message: err?.shortMessage || err?.message || String(err), data: err?.data },
        }));
      }
    });
  });

  async function rpc(method, params) {
    const r = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const j = await r.json();
    if (j.error) throw Object.assign(new Error(j.error.message), { code: j.error.code, data: j.error.data });
    return j.result;
  }

  async function handle(method, params) {
    switch (method) {
      case 'eth_chainId': return numberToHex(chainId);
      case 'net_version': return String(chainId);
      case 'eth_accounts':
      case 'eth_requestAccounts':
      case 'eth_coinbase':
        if (!account) return [];
        return [account.address];
      case 'wallet_requestPermissions': return [{ parentCapability: 'eth_accounts' }];
      case 'wallet_getPermissions': return account ? [{ parentCapability: 'eth_accounts' }] : [];
      case 'wallet_switchEthereumChain': {
        const want = parseInt(params[0]?.chainId, 16);
        if (want !== chainId) {
          throw Object.assign(new Error('Unrecognized chain ID "' + params[0]?.chainId + '". Try adding the chain first.'), { code: 4902 });
        }
        return null;
      }
      case 'wallet_addEthereumChain': return null;
      case 'eth_sendTransaction': {
        if (!wallet) throw Object.assign(new Error('This wallet holds no key.'), { code: 4100 });
        const [tx] = params;
        const hash = await wallet.sendTransaction({
          to: tx.to,
          data: tx.data,
          value: tx.value ? BigInt(tx.value) : undefined,
          gas: tx.gas ? BigInt(tx.gas) : undefined,
          account: account,
        });
        return hash;
      }
      case 'personal_sign':
      case 'eth_signTypedData_v4':
        throw Object.assign(new Error('The harness does not sign messages.'), { code: 4200 });
      default:
        return rpc(method, params);
    }
  }

  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${server.address().port}/${token}`;
  return {
    url,
    address: account?.address ?? null,
    calls,
    close: () => server.close(),
  };
}

export const shim = (bridgeUrl) => `(() => {
  const BRIDGE = ${JSON.stringify(bridgeUrl)};
  const listeners = {};
  const provider = {
    isMetaMask: true,
    isFiscProvider: true,
    request: async ({ method, params }) => {
      const r = await fetch(BRIDGE, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ method, params: params || [] }),
      });
      const j = await r.json();
      if (j.error) {
        const e = new Error(j.error.message || 'provider error');
        e.code = j.error.code;
        e.data = j.error.data;
        throw e;
      }
      return j.result;
    },
    on: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); return provider; },
    removeListener: (ev, fn) => { listeners[ev] = (listeners[ev] || []).filter((f) => f !== fn); return provider; },
    enable: () => provider.request({ method: 'eth_requestAccounts' }),
  };
  window.ethereum = provider;
  window.addEventListener('ethereum#initialized', () => window.dispatchEvent(new Event('ethereum#initialized')));
})();`;

export function launchBrowser(port, { width = 1440, height = 1200 } = {}) {
  const profile = '/tmp/fisc-wallet-profile-' + port;
  const child = spawn('chromium', [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--hide-scrollbars',
    `--window-size=${width},${height}`,
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  return child;
}

export async function debuggingUrl(port) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (r.ok) return (await r.json()).webSocketDebuggerUrl;
    } catch { /* not listening yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('chromium did not open a debugging port');
}

export class Session {
  constructor(ws) {
    this.ws = ws;
    this.next = 1;
    this.pending = new Map();
    this.listeners = [];
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`${msg.error.message}`));
        else p.resolve(msg.result);
        return;
      }
      for (const fn of this.listeners) fn(msg);
    });
  }

  send(method, params = {}, sessionId) {
    const id = this.next++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    this.ws.send(JSON.stringify(payload));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  on(fn) { this.listeners.push(fn); }
}

export async function openTarget(session, { shimSource } = {}) {
  const { targetId } = await session.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await session.send('Target.attachToTarget', { targetId, flatten: true });
  const call = (method, params) => session.send(method, params, sessionId);
  for (const domain of ['Page', 'Runtime', 'Log']) await call(`${domain}.enable`, {});
  if (shimSource) {
    await call('Page.addScriptToEvaluateOnNewDocument', { source: shimSource });
  }
  return { targetId, call, close: () => call('Target.closeTarget', { targetId }) };
}

export async function evaluate(call, expression, awaitPromise = true) {
  const r = await call('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? 'evaluate failed');
  return r.result.value;
}

export async function waitFor(call, expression, ms, what) {
  const deadline = Date.now() + ms;
  let last;
  while (Date.now() < deadline) {
    try {
      const v = await evaluate(call, expression);
      if (v) return v;
      last = v;
    } catch (e) { last = e.message; }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`timed out waiting for ${what} (last: ${JSON.stringify(last)})`);
}

export async function clickText(call, selector, pattern) {
  const clicked = await evaluate(call, `(() => {
    const re = new RegExp(${JSON.stringify(pattern)}, 'i');
    const els = [...document.querySelectorAll(${JSON.stringify(selector)})];
    const el = els.find((e) => re.test(e.innerText || e.textContent || ''));
    if (!el) return false;
    el.click();
    return true;
  })()`);
  return clicked;
}

export async function screenshot(call, file) {
  const { data } = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  const { writeFile, mkdir } = await import('node:fs/promises');
  const { dirname } = await import('node:path');
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, Buffer.from(data, 'base64'));
}
