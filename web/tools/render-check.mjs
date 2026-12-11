#!/usr/bin/env node
/**
 * The console's render check.
 *
 * Loads every deployment the console serves (`?deployment=v1|v2|v3|v4`) in headless Chromium,
 * visits all seven screens for the live company and for the exhibit company, and fails on any of:
 *
 *   1. a console error or an uncaught exception;
 *   2. the literal text "NaN" or "undefined" anywhere in a rendered screen;
 *   3. a bare six-or-more-digit integer next to a token symbol — tUSD8 is a 6-decimal asset, so
 *      `100000 tUSD8` is 0.1 tUSD8 printed 1,000,000 times too large. The one exception is an
 *      onchain revert argument, which is base units by definition and must say so on the same line.
 *
 * No dependency: it speaks the DevTools protocol over the WebSocket Node already ships, and drives
 * a Chromium already on the machine. The static server is in this file too, so the check is one
 * command. `node web/tools/render-check.mjs` from the repository root.
 *
 *   4. text whose measured contrast against its composited background is below 4.5:1, or below
 *      3:1 for text at 24px and up / 19px bold. The ratio is computed from the computed style of
 *      the element that actually paints the text, composited down to an opaque background — not
 *      from the palette, so a colour that is only ever used at a passing size is not failed.
 *
 * And the landing page (`web/index.html`) is loaded through the same checks: no console error, no
 * bare base-unit figure, no glued `0.1tUSD8`, and the same measured contrast floor.
 *
 *   --only=v4        restrict to one deployment
 *   --timeout=240000 per-page budget, milliseconds (this RPC takes ~60s for a full state load)
 *   --shots=<dir>    write a full-page screenshot per screen
 *   --dump=<dir>     write each screen's rendered text, for reading what it actually said
 *   --pairs          print every distinct text/background pair measured, worst first
 */
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { readFile, mkdir, writeFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SCREENS = ['overview', 'people', 'treasury', 'obligations', 'schedules', 'approvals', 'activity'];
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const args = new Map(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? 'true'];
  }),
);
const only = args.get('only');
const budget = Number(args.get('timeout') ?? 240_000);
const shotDir = args.get('shots');
const dumpDir = args.get('dump');

function serve() {
  const server = createServer(async (req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
    const file = join(WEB_ROOT, path === '/' ? 'index.html' : path);
    if (!file.startsWith(WEB_ROOT)) { res.writeHead(403).end(); return; }
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404).end('not found');
    }
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(server)));
}

/**
 * A stub Company API for the acquisition panel.
 *
 * The panel reads `GET /companies/:id/acquisitions`, and the three states it must distinguish —
 * a live deal, a recorded completed deal, and no proposal at all — do not exist on Aevum yet
 * because the live scenario has not run. The fixtures below are constructed from the event shape
 * in `services/src/abi/events.ts`; they are labelled constructed in the PR, not captured.
 * Everything else answers 404, which the console already reports as "no Company API used".
 */
const ACQUISITION_FIXTURES = {
  live: {
    live: {
      proposalId: '1', companyId: '1', phase: 'approved', terminal: false,
      proposer: '0xA7e2a4303BcA63eb1eD4098Ee2B1F0953b252051',
      acquirer: '0x1111111111111111111111111111111111111111',
      considerationAsset: '0x456569838f1d43009A91ebA4263147Afd7233483',
      considerationAmount: '200000', considerationEscrowed: true,
      termsHash: '0x' + 'ab'.repeat(32), expiresAt: '2026-12-12T09:00:00Z',
      approver: '0xA7e2a4303BcA63eb1eD4098Ee2B1F0953b252051', approvalEpoch: '7',
      previousController: null, transferEpoch: null, reconciliationHash: null,
      openObligations: null, inheritedMandateId: null, inheritedAgentCount: null,
      agentCount: null, rotationHash: null,
      diligenceGrants: [{
        grantee: '0x2222222222222222222222222222222222222222',
        scope: '0x' + 'cd'.repeat(32), expiresAt: '2026-12-11T09:00:00Z', status: 'granted',
      }],
      updatedBlock: 5365500, transactionHash: '0x' + '11'.repeat(32),
    },
    acquisitions: [],
    provenance: { source: 'projection', indexedThroughBlock: 5365500 },
  },
  completed: {
    live: null,
    acquisitions: [{
      proposalId: '2', companyId: '1', phase: 'completed', terminal: true,
      proposer: '0xA7e2a4303BcA63eb1eD4098Ee2B1F0953b252051',
      acquirer: '0x1111111111111111111111111111111111111111',
      considerationAsset: '0x456569838f1d43009A91ebA4263147Afd7233483',
      considerationAmount: '200000', considerationEscrowed: true,
      termsHash: '0x' + 'ab'.repeat(32), expiresAt: '2026-12-12T09:00:00Z',
      approver: '0xA7e2a4303BcA63eb1eD4098Ee2B1F0953b252051', approvalEpoch: '7',
      previousController: '0xA7e2a4303BcA63eb1eD4098Ee2B1F0953b252051',
      transferEpoch: '8', reconciliationHash: '0x' + 'ef'.repeat(32),
      openObligations: '0', inheritedMandateId: '3', inheritedAgentCount: '2',
      agentCount: '2', rotationHash: '0x' + '12'.repeat(32),
      diligenceGrants: [],
      updatedBlock: 5365512, transactionHash: '0x' + '22'.repeat(32),
    }],
    provenance: { source: 'projection', indexedThroughBlock: 5365512 },
  },
  none: {
    live: null,
    acquisitions: [],
    provenance: { source: 'projection', indexedThroughBlock: 5365500 },
  },
};

function startStubApi() {
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    const match = /^\/(live|completed|none)\/companies\/(\d+)\/acquisitions$/.exec(path);
    if (!match) {
      res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"not_found"}');
      return;
    }
    const body = { ...ACQUISITION_FIXTURES[match[1]], companyId: match[2] };
    res.writeHead(200, {
      'content-type': 'application/json',
      'access-control-allow-origin': '*',
    }).end(JSON.stringify(body));
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(server)));
}

function launchBrowser(port) {
  const profile = join(tmpdir(), 'fisc-render-check-profile');
  const child = spawn('chromium', [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--hide-scrollbars',
    '--window-size=1440,1200',
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  return child;
}

async function debuggingUrl(port) {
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

class Session {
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
        if (msg.error) p.reject(new Error(`${msg.error.message} (${JSON.stringify(msg.error.data ?? '')})`));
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

/**
 * A token figure is `0.1 tUSD8`, with the space. A number glued to the symbol (`0.1tUSD8`) is a
 * formatter that concatenated a number element and a symbol element; the check fails on the shape
 * because a reader should never have to re-parse a figure.
 */
function gluedFigures(text) {
  const out = [];
  for (const match of text.matchAll(/[\d.,]tUSD8/g)) {
    const start = Math.max(0, match.index - 12);
    out.push(text.slice(start, match.index + 5).replace(/\n/g, ' '));
  }
  return out;
}

/** WCAG relative luminance of an [r,g,b] triple, 0–255. */
function luminance([r, g, b]) {
  const f = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function parseRgb(value) {
  const m = /rgba?\(([^)]+)\)/.exec(value || '');
  if (!m) return null;
  const parts = m[1].split(/[,\s/]+/).filter(Boolean).map(Number);
  if (parts.length < 3) return null;
  return [parts[0], parts[1], parts[2], parts[3] === undefined ? 1 : parts[3]];
}

const over = (fg, bg) => [
  fg[0] * fg[3] + bg[0] * (1 - fg[3]),
  fg[1] * fg[3] + bg[1] * (1 - fg[3]),
  fg[2] * fg[3] + bg[2] * (1 - fg[3]),
  1,
];

const contrast = (a, b) => {
  const la = luminance(a), lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};

/**
 * Every text-bearing leaf in the rendered page, with the colour that paints it and the opaque
 * background it composites to. A declared `data-contrast-bg` on an ancestor short-circuits the walk
 * for surfaces whose real background is a gradient: the declaration is the lightest stop, which is
 * the worst case for white text and is measured like any other colour.
 */
async function measureContrast(call) {
  const rows = await evaluate(call, `(() => {
    const parse = (v) => {
      if (!v || v.indexOf('rgb') === -1) return null;
      const nums = (v.slice(v.indexOf('(') + 1, v.lastIndexOf(')'))).split(',').map((x) => Number(x.trim()));
      if (nums.length < 3 || nums.some((x) => !isFinite(x))) return null;
      return [nums[0], nums[1], nums[2], nums[3] === undefined ? 1 : nums[3]];
    };
    const opaqueBg = (el) => {
      const stack = [];
      let node = el;
      while (node && node.nodeType === 1) {
        const declared = node.getAttribute && node.getAttribute('data-contrast-bg');
        if (declared) { const d = parse('rgb(' + declared.replace('#','').match(/../g).map(x=>parseInt(x,16)).join(',') + ')'); if (d) stack.push([d[0],d[1],d[2],1]); break; }
        const bg = parse(getComputedStyle(node).backgroundColor);
        if (bg && bg[3] > 0) { stack.push(bg); if (bg[3] >= 0.999) break; }
        node = node.parentElement;
      }
      if (!stack.length) return [255, 255, 255, 1];
      let out = stack[stack.length - 1];
      for (let i = stack.length - 2; i >= 0; i--) {
        const f = stack[i], b = out;
        out = [f[0]*f[3]+b[0]*(1-f[3]), f[1]*f[3]+b[1]*(1-f[3]), f[2]*f[3]+b[2]*(1-f[3]), 1];
      }
      return out;
    };
    const rows = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walker.nextNode())) {
      const text = n.nodeValue.trim();
      if (!text) continue;
      const el = n.parentElement;
      if (!el) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none') continue;
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      if (el.closest('[aria-hidden="true"]')) continue;
      const fg = parse(cs.color);
      if (!fg) continue;
      const bg = opaqueBg(el);
      const composed = fg[3] >= 0.999 ? fg : [fg[0]*fg[3]+bg[0]*(1-fg[3]), fg[1]*fg[3]+bg[1]*(1-fg[3]), fg[2]*fg[3]+bg[2]*(1-fg[3]), 1];
      rows.push({
        text: text.slice(0, 40),
        fg: composed.slice(0, 3),
        bg: bg.slice(0, 3),
        size: parseFloat(cs.fontSize),
        weight: Number(cs.fontWeight) || 400,
        cls: (el.className && String(el.className).slice(0, 48)) || el.tagName.toLowerCase(),
      });
    }
    return rows;
  })()`);
  const measured = rows.map((r) => ({ ...r, ratio: contrast(r.fg, r.bg) }));
  const failures = measured.filter((r) => {
    const large = r.size >= 24 || (r.size >= 19 && r.weight >= 700);
    return r.ratio + 0.005 < (large ? 3 : 4.5);
  });
  pairs.push(...measured);
  return failures;
}

/** The distinct (colour, background, size, weight) pairs seen, with the worst ratio for each. */
function summarisePairs() {
  const seen = new Map();
  for (const r of pairs) {
    const key = `${rgb(r.fg)} on ${rgb(r.bg)} at ${r.size}px/${r.weight}`;
    const prev = seen.get(key);
    if (!prev || prev.ratio > r.ratio) seen.set(key, { ...r, key });
  }
  return [...seen.values()].sort((a, b) => a.ratio - b.ratio);
}

const rgb = (c) => 'rgb(' + c.map((x) => Math.round(x)).join(', ') + ')';
const pairs = [];

async function openTarget(session, url) {
  const { targetId } = await session.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await session.send('Target.attachToTarget', { targetId, flatten: true });
  const call = (method, params) => session.send(method, params, sessionId);
  for (const domain of ['Page', 'Runtime', 'Log']) await call(`${domain}.enable`, {});
  return { targetId, call, close: () => call('Target.closeTarget', { targetId }) };
}

const evaluate = async (call, expression, awaitPromise = true) => {
  const r = await call('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'evaluate failed');
  return r.result.value;
};

async function waitFor(call, expression, ms, what) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      if (await evaluate(call, expression)) return;
    } catch { /* page still navigating */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** A rendered screen plus where it came from. */
async function readScreen(call) {
  return evaluate(call, `(() => ({
    screen: document.getElementById('screen').innerText,
    banners: document.getElementById('banners').innerText,
    chain: document.getElementById('chainstate').textContent,
    headline: document.getElementById('headline').textContent,
    nav: document.querySelector('#nav a.active') && document.querySelector('#nav a.active').dataset.screen
  }))()`);
}

async function main() {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}/`;
  const port = 9333 + Math.floor(Math.random() * 400);
  const browser = launchBrowser(port);

  const failures = [];
  const seen = [];
  let session;
  try {
    const url = await debuggingUrl(port);
    const ws = new WebSocket(url);
    await new Promise((ok, no) => {
      ws.addEventListener('open', ok, { once: true });
      ws.addEventListener('error', () => no(new Error('debugging websocket failed')), { once: true });
    });
    session = new Session(ws);

    const deployments = ['v4', 'v1', 'v2', 'v3'].filter((d) => !only || d === only);
    for (const deployment of deployments) {
      const visited = new Set();
      for (const query of ['', '&company=1', '&company=2']) {
        const target = await openTarget(session, base);
        const consoleErrors = [];
        session.on((msg) => {
          if (msg.sessionId !== target.call.sessionId && msg.method !== undefined) return;
          if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
            consoleErrors.push(msg.params.args.map((a) => a.value ?? a.description ?? a.type).join(' '));
          }
          if (msg.method === 'Runtime.exceptionThrown') {
            const d = msg.params.exceptionDetails;
            consoleErrors.push(`uncaught: ${d.exception?.description ?? d.text}`);
          }
          if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
            consoleErrors.push(`${msg.params.entry.source}: ${msg.params.entry.text}`);
          }
        });

        await target.call('Page.navigate', { url: `${base}console.html?deployment=${deployment}${query}` });
        await waitFor(target.call,
          `/chain read at block|chain read failed|bad company parameter|no-addresses/.test(document.getElementById('chainstate').textContent)`,
          budget, `${deployment}${query} to read chain state`);
        await waitFor(target.call,
          `document.getElementById('screen').getAttribute('aria-busy') === 'false' &&
           !/Reading chain state/.test(document.getElementById('screen').innerText)`,
          budget, `${deployment}${query} to finish rendering`);

        const companyId = await evaluate(target.call, `window.FiscApp && window.FiscApp.companyId`);
        const banners = await evaluate(target.call, `document.getElementById('banners').innerText`);
        // The exhibit is a state the console must announce: a revoked company that renders like a live
        // one would be a worse error than one that renders nothing. v4 records no exhibit, so the
        // expectation comes from the deployment's own config rather than from assuming company 1 is one.
        const exhibitCompany = await evaluate(target.call, `window.FISC && window.FISC.exhibitCompany`);
        const exhibit = /Revoked exhibit — company (\d+)/.exec(banners);
        if (exhibitCompany !== undefined && query === `&company=${exhibitCompany}` && !exhibit) {
          failures.push(`${deployment} c${companyId}: company ${exhibitCompany} opened without the revocation exhibit banner`);
        }
        if (!query && exhibit) {
          failures.push(`${deployment} c${companyId}: the default company rendered as the revoked exhibit`);
        }
        if (visited.has(String(companyId))) { await target.close(); continue; }
        visited.add(String(companyId));

        for (const screen of SCREENS) {
          await evaluate(target.call, `location.hash = '#/${screen}'`);
          await waitFor(target.call, `document.getElementById('screen').getAttribute('aria-busy') === 'false' &&
            document.querySelector('#nav a.active') && document.querySelector('#nav a.active').dataset.screen === '${screen}'`,
          15_000, `${deployment} ${screen}`);
          // The approvals screen reads each recorded attempt from chain after the first paint, so its
          // skeleton is not a finished screen: wait for it to be replaced before judging the text.
          await waitFor(target.call, `!/Reading recorded attempts|resolving the inner gate/.test(document.getElementById('screen').innerText)`,
            budget, `${deployment} c${companyId} approvals attempts`);
          await new Promise((r) => setTimeout(r, 150));
          const text = await readScreen(target.call);

          if (shotDir) {
            await mkdir(shotDir, { recursive: true });
            const shot = await target.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
            await writeFile(join(shotDir, `${deployment}-c${companyId}-${screen}.png`), Buffer.from(shot.data, 'base64'));
          }

          const body = `${text.banners}\n${text.screen}`;
          seen.push({ deployment, companyId, screen, text: body });
          if (dumpDir) {
            await mkdir(dumpDir, { recursive: true });
            await writeFile(join(dumpDir, `${deployment}-c${companyId}-${screen}.txt`), body);
          }

          for (const bad of await measureContrast(target.call)) {
            failures.push(`${deployment} c${companyId}/${screen}: contrast ${bad.ratio.toFixed(2)}:1 < ${bad.floor}:1 — ` +
              `"${bad.text}" in <${bad.cls}> at ${bad.size}px/${bad.weight} (${rgb(bad.fg)} on ${rgb(bad.bg)})`);
          }
          if (/NaN/.test(body)) failures.push(`${deployment} c${companyId}/${screen}: renders "NaN"`);
          if (/undefined/.test(body)) failures.push(`${deployment} c${companyId}/${screen}: renders "undefined"`);
          for (const line of body.split('\n')) {
            if (!/tUSD8/.test(line)) continue;
            if (/base units/.test(line)) continue;
            const bare = [];
            for (const m of line.matchAll(/(?<![\w.…])\d{6,}(?![\w.…])/g)) {
              const before = line.slice(0, m.index);
              // A block height, an id, or the tail of a truncated hash is not a token amount.
              if (/block\s*$/.test(before)) continue;
              if (/[…]\s*$/.test(before)) continue;
              bare.push(m[0]);
            }
            if (bare.length) {
              failures.push(`${deployment} c${companyId}/${screen}: bare integer ${bare.join(', ')} beside tUSD8 — "${line.trim()}"`);
            }
          }
          for (const glued of gluedFigures(body)) {
            failures.push(`${deployment} c${companyId}/${screen}: token symbol glued to its number — "${glued}"`);
          }
        }
        if (consoleErrors.length) {
          failures.push(`${deployment} c${companyId}: console errors — ${consoleErrors.join(' | ')}`);
        }
        await target.close();
      }
    }
    // The acquisition panel, exercised in each of its three real states against a stub API.
    // Its four "nothing to show" cases are distinct on purpose; none is allowed to render blank.
    const stub = await startStubApi();
    const stubBase = `http://127.0.0.1:${stub.address().port}`;
    let scenarioErrors = [];
    session.on((msg) => {
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        scenarioErrors.push(msg.params.args.map((a) => a.value ?? a.description ?? a.type).join(' '));
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        scenarioErrors.push(`uncaught: ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`);
      }
    });
    const scenarios = [
      { name: 'acquisition-live', path: 'live', expect: [/live · proposal #1/, /approved/, /0\.2 tUSD8/, /granted/] },
      { name: 'acquisition-completed', path: 'completed', expect: [/recorded proposals/i, /completed/, /#2/] },
      { name: 'acquisition-none', path: 'none', expect: [/No change of control has ever been proposed/] },
    ];
    for (const scenario of scenarios) {
      const target = await openTarget(session, base);
      scenarioErrors = [];
      const api = encodeURIComponent(`${stubBase}/${scenario.path}`);
      await target.call('Page.navigate', { url: `${base}console.html?deployment=v4&company=1&api=${api}` });
      await waitFor(target.call,
        `/chain read at block|chain read failed/.test(document.getElementById('chainstate').textContent)`,
        budget, `${scenario.name} to read chain state`);
      await waitFor(target.call,
        `document.getElementById('screen').getAttribute('aria-busy') === 'false' &&
         !/Reading the acquisition record/.test((document.getElementById('acquisition') || {}).innerText || '')`,
        budget, `${scenario.name} to finish the acquisition panel`);
      const panel = await evaluate(target.call, `document.getElementById('acquisition').innerText`);
      seen.push({ deployment: 'v4+stub', companyId: 1, screen: scenario.name, text: panel });
      for (const pattern of scenario.expect) {
        if (!pattern.test(panel)) failures.push(`${scenario.name}: the panel does not say ${pattern} — "${panel.split('\n').filter(Boolean).slice(0, 3).join(' | ')}"`);
      }
      if (/NaN/.test(panel)) failures.push(`${scenario.name}: the panel renders "NaN"`);
      if (/undefined/.test(panel)) failures.push(`${scenario.name}: the panel renders "undefined"`);
      for (const line of panel.split('\n')) {
        if (!/tUSD8/.test(line)) continue;
        if (/base units/.test(line)) continue;
        const bare = [...line.matchAll(/(?<![\w.…])\d{6,}(?![\w.…])/g)].map((m) => m[0]);
        if (bare.length) failures.push(`${scenario.name}: bare integer ${bare.join(', ')} beside tUSD8 — "${line.trim()}"`);
      }
      for (const glued of gluedFigures(panel)) {
        failures.push(`${scenario.name}: token symbol glued to its number — "${glued}"`);
      }
      if (scenarioErrors.length) failures.push(`${scenario.name}: console errors — ${scenarioErrors.join(' | ')}`);
      await target.close();
    }
    stub.close();

    /* The landing page. It reads the same chain through the same module, so it gets the same
     * checks: no console error, no bare base-unit figure, no glued symbol, and the contrast floor
     * measured on what it actually painted. One visit per deployment keeps the cost bounded. v4 is
     * the page's default and the one with the live refusal; v1 and v3 must keep rendering their own
     * recorded exhibits. */
    for (const deployment of ['v4', 'v1', 'v3'].filter((d) => !only || d === only)) {
      const target = await openTarget(session, base);
      const pageErrors = [];
      const listener = (msg) => {
        if (msg.sessionId !== target.call.sessionId && msg.method !== undefined) return;
        if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
          pageErrors.push(msg.params.args.map((a) => a.value ?? a.description ?? a.type).join(' '));
        }
        if (msg.method === 'Runtime.exceptionThrown') {
          const d = msg.params.exceptionDetails;
          pageErrors.push(`uncaught: ${d.exception?.description ?? d.text}`);
        }
        if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
          pageErrors.push(`${msg.params.entry.source}: ${msg.params.entry.text}`);
        }
      };
      session.on(listener);
      await target.call('Page.navigate', { url: `${base}?deployment=${deployment}` });
      await waitFor(target.call,
        `document.getElementById('stats').getAttribute('aria-busy') === 'false' &&
         document.getElementById('artifacts').getAttribute('aria-busy') === 'false'`,
        budget, `landing ${deployment} to read chain state`);
      await waitFor(target.call, `document.getElementById('artifacts').querySelectorAll('.artifact .read').length === 6`,
        30_000, `landing ${deployment} artifact cards`);
      await new Promise((r) => setTimeout(r, 200));

      if (shotDir) {
        await mkdir(shotDir, { recursive: true });
        const shot = await target.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
        await writeFile(join(shotDir, `landing-${deployment}.png`), Buffer.from(shot.data, 'base64'));
      }

      const page = await evaluate(target.call, `(() => ({
        main: document.querySelector('main').innerText,
        foot: document.getElementById('foot-head').textContent,
        stats: document.getElementById('stats').innerText,
        artifacts: document.getElementById('artifacts').innerText
      }))()`);
      const text = `${page.main}\n${page.foot}`;
      seen.push({ deployment: `landing-${deployment}`, companyId: '-', screen: 'page', text });

      if (!/Read at block \d+/.test(page.foot)) failures.push(`landing ${deployment}: the footer does not say which block it read`);
      if (/Reading chain state/.test(text)) failures.push(`landing ${deployment}: a figure is still a skeleton after the read settled`);
      if (/NaN/.test(text)) failures.push(`landing ${deployment}: renders "NaN"`);
      if (/undefined/.test(text)) failures.push(`landing ${deployment}: renders "undefined"`);
      if (!page.artifacts.includes('base units') &&
          /(PerTxCapExceeded|DailyCapExceeded|MonthlyCapExceeded|MandateRevoked|StaleControlVersion|NonceAlreadyUsed|NotAppointedExecutionKey)[(]\d/.test(page.artifacts)) {
        failures.push(`landing ${deployment}: a revert argument is shown without saying it is in base units`);
      }
      for (const line of text.split('\n')) {
        if (!/tUSD8/.test(line)) continue;
        if (/base units/.test(line)) continue;
        const bare = [];
        for (const m of line.matchAll(/(?<![\w.…])\d{6,}(?![\w.…])/g)) {
          const before = line.slice(0, m.index);
          if (/block\s*$/.test(before)) continue;
          if (/[…]\s*$/.test(before)) continue;
          bare.push(m[0]);
        }
        if (bare.length) failures.push(`landing ${deployment}: bare integer ${bare.join(', ')} beside tUSD8 — "${line.trim()}"`);
      }
      for (const glued of gluedFigures(text)) failures.push(`landing ${deployment}: token symbol glued to its number — "${glued}"`);
      for (const bad of await measureContrast(target.call)) {
        failures.push(`landing ${deployment}: contrast ${bad.ratio.toFixed(2)}:1 < ${bad.floor}:1 — ` +
          `"${bad.text}" in <${bad.cls}> at ${bad.size}px/${bad.weight} (${rgb(bad.fg)} on ${rgb(bad.bg)})`);
      }
      if (pageErrors.length) failures.push(`landing ${deployment}: console errors — ${pageErrors.join(' | ')}`);
      await target.close();
    }

    /* The write side, with no wallet in the browser at all. The bundle must load, add its route and
     * still say truthfully that there is no signer; the console must keep every read-only screen.
     * The wallet bundle's own four states are exercised in `wallet-check.mjs`, which owns a provider.
     */
    try {
      await readFile(join(WEB_ROOT, 'dist', 'wallet.js'));
    } catch {
      failures.push('wallet: web/dist/wallet.js is missing — build it with `cd web/wallet && pnpm install --frozen-lockfile && pnpm build`');
    }
    if (!failures.some((f) => f.startsWith('wallet: web/dist'))) {
      const target = await openTarget(session, base);
      scenarioErrors = [];
      await target.call('Page.navigate', { url: `${base}console.html?deployment=v4` });
      await waitFor(target.call,
        `/chain read at block/.test(document.getElementById('chainstate').textContent)`,
        budget, 'the wallet scenario to read chain state');
      await waitFor(target.call, `!!document.getElementById('wallet-slot')`, budget, 'the wallet panel');
      const panel = await evaluate(target.call, `document.getElementById('wallet-slot').innerText`);
      if (!/Connect wallet/.test(panel)) failures.push(`wallet: the sidebar has no connect control — "${panel}"`);
      await evaluate(target.call, `document.querySelector('#nav a[data-screen="create"]').click()`);
      await waitFor(target.call, `!!document.getElementById('fw-name')`, budget, 'the create-company screen');
      const create = await evaluate(target.call, `document.getElementById('screen').innerText`);
      seen.push({ deployment: 'v4+wallet', companyId: 1, screen: 'create', text: create });
      if (!/No signer/.test(create)) failures.push(`wallet: the create screen does not say there is no signer — "${create.split('\n')[0]}"`);
      if (!/non-transferable/i.test(create)) failures.push('wallet: the create screen does not state that the identity token is non-transferable');
      const overview = await evaluate(target.call, `
        (async () => {
          location.hash = '#/overview';
          await new Promise((r) => setTimeout(r, 400));
          return document.getElementById('screen').innerText;
        })()`);
      if (!/Non-transferable/.test(overview)) failures.push('wallet: the identity card on the overview does not state that the token is non-transferable');
      if (scenarioErrors.length) failures.push(`wallet: console errors — ${scenarioErrors.join(' | ')}`);
      await target.close();
    }
  } finally {
    try { session?.ws.close(); } catch { /* already closed */ }
    browser.kill('SIGKILL');
    server.close();
  }

  for (const s of seen) {
    const amounts = [...new Set((s.text.match(/-?[\d,]+(\.\d+)?\s*tUSD8/g) ?? []).map((m) => m.replace(/\s+/g, ' ')))];
    const headline = s.text.split('\n').find((l) => l.trim()) ?? '';
    console.log(`${s.deployment} c${s.companyId} ${s.screen.padEnd(11)} ${headline.slice(0, 44).padEnd(46)} ${amounts.join(' · ')}`);
  }
  if (args.get('pairs')) {
    console.log('\nmeasured text contrast, worst pair first:');
    for (const p of summarisePairs()) {
      const floor = p.size >= 24 || (p.size >= 19 && p.weight >= 700) ? 3 : 4.5;
      console.log(`  ${p.ratio.toFixed(2).padStart(6)}:1  (floor ${floor}:1)  ${p.key.padEnd(48)} ${String(p.cls).slice(0, 26)}`);
    }
  }
  if (shotDir) console.log(`screenshots in ${shotDir}`);
  if (failures.length) {
    console.error(`\nFAIL — ${failures.length} render problem(s)`);
    for (const f of failures) console.error(`  ✗ ${f}`);
    process.exitCode = 1;
  } else {
    console.log(`\nPASS — ${seen.length} screens rendered across ${[...new Set(seen.map((s) => s.deployment))].join(', ')} with no console error and no bare base-unit figure`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
