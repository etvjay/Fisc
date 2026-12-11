import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debuggingUrl, evaluate, launchBrowser, openTarget, screenshot, serve, Session, waitFor, WEB_ROOT } from './wallet-harness.mjs';

const dirs = await mkdtemp(join(tmpdir(), 'fisc-charter-'));
await symlink(WEB_ROOT, join(dirs, 'Fisc'), 'dir');
const server = await serve(dirs);
const base = `http://127.0.0.1:${server.address().port}/Fisc/`;
const port = 9800 + Math.floor(Math.random() * 400);
const browser = launchBrowser(port);
const shots = process.argv.find((arg) => arg.startsWith('--shots='))?.slice(8);
let ws;
let passed = 0;
let failed = 0;
const hardened = `(() => {
  window.charterProbe = { get: 0, calls: [], announcements: 0, fetches: [] };
  window.charterHandoff = [];
  window.addEventListener('pagereveal', (event) => {
    if (!event.viewTransition) return;
    event.viewTransition.ready.then(() => {
      window.charterHandoff.push([...document.querySelectorAll('[data-charter-handoff]')].filter(
        element => getComputedStyle(element).viewTransitionName === 'charter-handoff').length);
    }, () => window.charterHandoff.push('skipped'));
  });
  const provider = { isMetaMask: true, on() { return provider; }, removeListener() { return provider; }, async request({ method }) {
    window.charterProbe.calls.push(method);
    return method === 'eth_chainId' ? '0xabe5' :
      method === 'eth_accounts' ? ['0x0000000000000000000000000000000000000001'] : null;
  } };
  localStorage.setItem('wagmi.recentConnectorId', '"metaMask"');
  localStorage.setItem('wagmi.store', JSON.stringify({ state: {
    connections: { __type: 'Map', value: [['test-connector', { accounts: ['0x0000000000000000000000000000000000000001'],
      chainId: 44005, connector: { id: 'metaMask', name: 'MetaMask', type: 'metaMask', uid: 'test-connector' } }]] },
    current: 'test-connector', chainId: 44005 }, version: 2 }));
  Object.defineProperty(window, 'ethereum', { get() { window.charterProbe.get++; return provider; }, configurable: true });
  window.addEventListener('eip6963:requestProvider', () => {
    window.charterProbe.announcements++;
    window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: { provider, info: {
      uuid: '00000000-0000-4000-8000-000000000001', name: 'Test wallet', rdns: 'io.metamask', icon: 'data:image/svg+xml,'
    } } }));
  });
  const nativeFetch = window.fetch;
  window.fetch = (url, init) => {
    if (!String(url).startsWith(location.origin + '/Fisc/') || (init?.method && init.method !== 'GET')) {
      window.charterProbe.fetches.push(String(url));
      return Promise.reject(new Error('network disabled by Charter check'));
    }
    return nativeFetch(url, init);
  };
})();`;
const cases = [
  ['creation', /100 tFISC/], ['authority', /20 tFISC/], ['pay', /15 tFISC/],
  ['refusal', /PerTxCapExceeded/], ['revoke', /MandateRevoked/], ['receipts', /85 tFISC/],
];

async function run(name, check) {
  try { await check(); passed++; console.log(`ok ${name}`); }
  catch (error) { failed++; console.error(`not ok ${name}: ${error.stack}`); }
}

async function ready(call, sel) {
  await waitFor(call, `document.querySelector(${JSON.stringify(sel)})?.getBoundingClientRect().width > 0`, 3300, sel);
}

async function open(call, path, sel) {
  const nav = await call('Page.navigate', { url: base + (path || 'index.html') });
  assert.ok(!nav.errorText, nav.errorText);
  await ready(call, sel);
}

async function layout(call) {
  assert.equal(await evaluate(call, 'document.documentElement.scrollWidth <= document.documentElement.clientWidth'), true, 'document exceeds viewport');
  assert.equal(await evaluate(call, `(() => {
    const a = document.querySelector('[aria-current="step"]');
    const rect = a?.getBoundingClientRect();
    return !a || rect.height >= 44 && rect.width >= 44;
  })()`), true, 'current step target is too small');
}

async function demoContrast(call) {
  const failures = await evaluate(call, `(() => {
    const rgb = v => v.match(/[\\d.]+/g)?.map(Number) ?? [];
    const over = (front, back) => back.map((v, i) => front[i] * (front[3] ?? 1) + v * (1 - (front[3] ?? 1)));
    const lum = colors => colors.map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
      .reduce((sum, value, i) => sum + value * [.2126, .7152, .0722][i], 0);
    const walker = document.createTreeWalker(document.querySelector('#demo-shell'), NodeFilter.SHOW_TEXT);
    const fail = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement;
      if (!n.textContent.trim() || !el.getClientRects().length) continue;
      const css = getComputedStyle(el);
      const chain = [];
      for (let p = el; p; p = p.parentElement) {
        const bg = rgb(getComputedStyle(p).backgroundColor);
        if (bg.length) chain.push(bg);
      }
      const bg = chain.reduceRight((back, front) => over(front, back), [255, 255, 255]);
      const [a, b] = [lum(over(rgb(css.color), bg)), lum(bg)];
      const ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
      const size = parseFloat(css.fontSize);
      if (ratio < (size >= 24 || (size >= 19 && Number(css.fontWeight) >= 700) ? 3 : 4.5)) fail.push([n.textContent, ratio]);
    }
    return fail;
  })()`);
  assert.deepEqual(failures, [], 'demo text meets its measured WCAG contrast floor');
}

async function reload(call) {
  await evaluate(call, 'window.beforeHardRefresh = true');
  await call('Page.reload');
  await waitFor(call, '!window.beforeHardRefresh && !!document.querySelector("#demo-title")', 3300, 'fresh demo document');
}

async function key(call, name, code) {
  const char = name === 'Enter' ? '\r' : '';
  await call('Input.dispatchKeyEvent', { type: char ? 'keyDown' : 'rawKeyDown', key: name, code: name, windowsVirtualKeyCode: code, text: char });
  await call('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: name, windowsVirtualKeyCode: code });
}

try {
  ws = new WebSocket(await debuggingUrl(port));
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
  const session = new Session(ws);
  const { call } = await openTarget(session, { shimSource: hardened });
  const resources = [];
  await call('Network.enable');
  await call('Network.setBlockedURLs', { urls: ['https://*'] });
  session.on((event) => {
    if (event.method === 'Network.requestWillBeSent') resources.push(event.params.request.url);
  });

  await run('bundled company 8 receipts match the pinned source manifest', async () => {
    const { source, transactions, mandate, balances } = await import('../js/charter-record.js');
    const manifest = JSON.parse(await readFile(new URL('../../deployments/aevum-testnet-spec-44005.json', import.meta.url)));
    assert.match(source, /\/blob\/0c53f93820ba8eadea7a18f9bf33851954341d98\//);
    assert.equal(manifest.company.id, 8);
    for (const tx of Object.values(transactions)) {
      const match = manifest.scenario.steps.find(step => step.tx === tx.hash);
      assert.ok(match, `missing transaction ${tx.title}`);
      assert.equal(tx.block, Number(match.block));
      assert.equal(tx.status, Number(match.status));
      if (tx.selector) {
        assert.ok(match.gateReplay.result.endsWith(tx.selector.slice(2)));
        assert.ok(match.gateReplay.decoded.includes(tx.gate));
      }
    }
    assert.equal(mandate.id, Number(manifest.mandate.id));
    assert.equal(balances.treasury, manifest.scenario.endState.treasuryTFisc / 1e6);
    assert.equal(balances.payee, manifest.scenario.endState.payeeTFisc / 1e6);
    assert.equal(balances.block, Number(manifest.scenario.endState.readAtBlock));
  });

  await run('all six demo step URLs reload directly under /Fisc/ with no network, signer or wallet import', async () => {
    for (const [id, evidence] of cases) {
      await open(call, `console.html#/demo/${id}`, '#demo-title');
      const text = await evaluate(call, 'document.querySelector("#demo-shell").innerText');
      assert.match(text, /Demo · recorded testnet run · no transactions/i);
      assert.match(text, evidence);
      assert.equal(await evaluate(call, 'document.querySelector(\'[aria-current="step"]\').hash'), `#/demo/${id}`);
      await reload(call);
      assert.equal(await evaluate(call, 'location.hash'), `#/demo/${id}`);
      assert.deepEqual(await evaluate(call, 'window.charterProbe'), { get: 0, calls: [], announcements: 0, fetches: [] });
    }
    assert.deepEqual(resources.filter(url => url.startsWith('https:') || /\/dist\/wallet\./.test(url)), []);
    await layout(call);
    await demoContrast(call);
  });

  await run('demo also starts and navigates in a browser with no injected wallet', async () => {
    const clean = await openTarget(session);
    try {
      await clean.call('Network.enable');
      await clean.call('Network.setBlockedURLs', { urls: ['https://*'] });
      await open(clean.call, 'console.html#/demo', '#demo-title');
      assert.equal(await evaluate(clean.call, 'typeof window.ethereum'), 'undefined');
      await evaluate(clean.call, 'document.querySelector("[data-demo-next]").click()');
      await waitFor(clean.call, 'location.hash === "#/demo/authority"', 2500, 'authority without a wallet');
      assert.match(await evaluate(clean.call, 'document.querySelector("#demo-shell").innerText'), /20 tFISC/);
    } finally {
      await clean.close();
    }
  });

  await run('sidebar, Back and Next use real links, move focus, and preserve history and receipt return', async () => {
    await open(call, 'console.html#/demo', '#demo-title');
    assert.match(await evaluate(call, 'document.querySelector("#demo-title").textContent'), /company/i);
    await evaluate(call, 'document.querySelector(\'[data-demo-next]\').focus()');
    await key(call, 'Enter', 13);
    await waitFor(call, 'location.hash === "#/demo/authority" && document.activeElement.id === "demo-title"', 2500, 'Next focus');
    assert.equal(await evaluate(call, 'document.getElementById(document.activeElement.getAttribute("aria-describedby"))?.textContent'), 'Step 2 of 6');
    await evaluate(call, 'document.querySelector(\'[data-demo-nav] a[href="#/demo/refusal"]\').focus()');
    await key(call, 'Enter', 13);
    await waitFor(call, 'location.hash === "#/demo/refusal" && document.activeElement.id === "demo-title"', 2500, 'sidebar focus');
    await evaluate(call, 'document.querySelector(\'a[href="#/demo/evidence/cap"]\').click()');
    await waitFor(call, 'location.hash === "#/demo/evidence/cap" && document.activeElement.id === "demo-title"', 2500, 'receipt focus');
    assert.match(await evaluate(call, 'document.querySelector("#demo-shell").innerText'), /status\s+0|status\s*·\s*0/i);
    assert.match(await evaluate(call, 'document.querySelector("#demo-shell").innerText'), /no recorded selector/i);
    await evaluate(call, 'document.querySelector(\'[data-demo-return]\').click()');
    await waitFor(call, 'location.hash === "#/demo/refusal"', 2500, 'return to origin');
    await evaluate(call, 'document.querySelector(\'[data-demo-back]\').click()');
    await waitFor(call, 'location.hash === "#/demo/pay"', 2500, 'Back step');
    await evaluate(call, 'history.back()');
    await waitFor(call, 'location.hash === "#/demo/refusal"', 2500, 'browser Back');
    await evaluate(call, 'history.forward()');
    await waitFor(call, 'location.hash === "#/demo/pay"', 2500, 'browser Forward');
  });

  await run('unknown demo steps recover without starting live and mobile reduced motion keeps content available', async () => {
    await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await open(call, 'console.html#/demo/not-a-step', '#demo-title');
    assert.match(await evaluate(call, 'document.querySelector("#demo-title").textContent'), /company/i);
    assert.deepEqual(await evaluate(call, 'window.charterProbe'), { get: 0, calls: [], announcements: 0, fetches: [] });
    await layout(call);
    if (shots) await screenshot(call, join(shots, 'demo-mobile.png'));
  });

  await run('390px landing navigation keeps each public link visible without sideways scrolling', async () => {
    await open(call, '', '#hero-heading');
    assert.equal(await evaluate(call, 'document.querySelector(".site-nav").scrollWidth <= document.querySelector(".site-nav").clientWidth'), true);
    await layout(call);
  });

  await run('narrow mobile still fits the landing and directly opened receipt', async () => {
    await call('Emulation.setDeviceMetricsOverride', { width: 320, height: 730, deviceScaleFactor: 1, mobile: true });
    await open(call, '', '#hero-heading');
    await layout(call);
    await open(call, 'console.html#/demo/evidence/cap', '#demo-title');
    await layout(call);
    await demoContrast(call);
    await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  });

  await run('reduced-motion landing navigates by normal links, expands a lifecycle card by keyboard and restores scroll on Back', async () => {
    await open(call, '', '#hero-heading');
    assert.match(await evaluate(call, 'document.querySelector("h1").textContent'), /with rules of its own/);
    assert.equal(await evaluate(call, 'document.getAnimations().some(a => a.effect?.target?.closest(".hero") && a.playState === "running")'), false);
    const closed = await evaluate(call, `(() => {
      const card = document.querySelector('#how details');
      if (!card) return null;
      card.querySelector('summary').focus();
      return card.open;
    })()`);
    assert.equal(closed, false, 'lifecycle card starts collapsed');
    assert.equal(await evaluate(call, 'document.activeElement === document.querySelector("#how summary")'), true, 'focus reached the disclosure');
    await key(call, 'Enter', 13);
    await waitFor(call, 'document.querySelector("#how details").open', 2500, 'keyboard toggle on lifecycle disclosure');
    await layout(call);
    if (shots) await screenshot(call, join(shots, 'landing-mobile.png'));
    const y = await evaluate(call, `(() => {
      const link = document.querySelector('#closing a[href="console.html#/demo"]');
      link.scrollIntoView({ block: 'center' });
      return scrollY;
    })()`);
    assert.ok(y > 900, 'test must leave landing well below the fold');
    await evaluate(call, 'document.querySelector(\'#closing a[href="console.html#/demo"]\').click()');
    await ready(call, '#demo-title');
    await evaluate(call, 'history.back()');
    await waitFor(call, `document.querySelector('#hero-heading') && Math.abs(scrollY - ${y}) < 80`, 3300, 'restored landing scroll');
  });

  await run('app entry offers distinct Explore and Create links, deferring wallet initialization until clicked', async () => {
    await open(call, 'console.html#/start', '#demo-title');
    assert.match(await evaluate(call, 'document.querySelector("#demo-title").textContent'), /open the console/i);
    assert.equal(await evaluate(call, 'document.querySelector(\'a[href="#/overview"]\').textContent.trim()'), 'Explore a company');
    assert.equal(await evaluate(call, 'document.querySelector(\'a[href="#/create"]\').textContent.trim()'), 'Create your own');
    assert.deepEqual(await evaluate(call, 'window.charterProbe'), { get: 0, calls: [], announcements: 0, fetches: [] });
    for (const hash of ['#/overview', '#/create']) {
      await open(call, 'console.html#/start', '#demo-title');
      await evaluate(call, `document.querySelector('a[href="${hash}"]').click()`);
      await ready(call, '#wallet-slot');
      assert.equal(await evaluate(call, 'location.hash'), hash);
      assert.equal(await evaluate(call, 'Boolean(window.FiscApp)'), true);
      assert.deepEqual((await evaluate(call, 'window.charterProbe.calls')).filter(m => /send|sign|requestAccounts/i.test(m)), []);
      await evaluate(call, 'history.back()');
      await ready(call, '#demo-title');
      assert.equal(await evaluate(call, 'location.hash'), '#/start');
      assert.deepEqual(await evaluate(call, 'window.charterProbe'), { get: 0, calls: [], announcements: 0, fetches: [] });
    }
  });

  await run('desktop landing and demo preserve evidence links and have no horizontal overflow', async () => {
    await call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 950, deviceScaleFactor: 1, mobile: false });
    await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    await open(call, '', '#hero-heading');
    assert.ok(await evaluate(call, 'document.querySelector(\'a[href="?deployment=v3&company=1"]\')'));
    assert.deepEqual(await evaluate(call, '["limits","refusal","how","records"].filter(id => !document.getElementById(id))'), []);
    assert.equal(await evaluate(call, 'document.querySelectorAll("#how details").length'), 5);
    await layout(call);
    if (shots) {
      await waitFor(call, 'document.getAnimations().filter(a => a.effect?.target?.closest(".hero")).every(a => a.playState === "finished")', 2500, 'hero animation');
      await screenshot(call, join(shots, 'landing-desktop.png'));
      await evaluate(call, `document.querySelector('#how details').open = true; document.querySelector('#how').scrollIntoView()`);
      await screenshot(call, join(shots, 'inline-card.png'));
    }
    await open(call, 'index.html?deployment=v3&company=1', '#hero-heading');
    await evaluate(call, `[...document.querySelectorAll('#evidence a')].find(a => a.textContent.includes('Inspect denial')).click()`);
    await waitFor(call, `location.hash === "#refusal" && new URLSearchParams(location.search).get("deployment") === "v4"
      && new URLSearchParams(location.search).get("company") === "1" && document.querySelector("#technical-record").open`,
    2500, 'Verify follows the named v4 company even from an earlier exhibit');
    await open(call, 'console.html#/demo/refusal', '#demo-title');
    await layout(call);
    await demoContrast(call);
    if (shots) await screenshot(call, join(shots, 'demo-desktop.png'));
  });

  await run('supported desktop navigation crossfades with exactly one carrying charter element', async () => {
    for (const selector of ['.hero a[href="console.html#/demo"]', '#closing a[href$="#/start"]']) {
      await open(call, '', '#hero-heading');
      const supports = await evaluate(call, `'onpagereveal' in window && CSS.supports('view-transition-name', 'charter-handoff')`);
      assert.ok(supports, 'Chromium must support cross-document view transitions for this check');
      await evaluate(call, `(() => {
        const link = document.querySelector(${JSON.stringify(selector)});
        link.scrollIntoView({ block: 'center' });
        link.click();
      })()`);
      await ready(call, '#demo-title');
      const result = await waitFor(call, 'window.charterHandoff.length && window.charterHandoff', 3300, 'view-transition readiness');
      assert.deepEqual(result, [1]);
    }
  });
} finally {
  ws?.close();
  browser.kill();
  await new Promise(resolve => server.close(resolve));
  await rm(dirs, { recursive: true, force: true });
}
console.log(`${passed} passed, ${failed} failed`);
process.exitCode = Number(failed > 0);
