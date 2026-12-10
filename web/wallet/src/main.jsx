import React from 'react';
import { createRoot } from 'react-dom/client';
import { WagmiProvider } from 'wagmi';
import { RainbowKitProvider, lightTheme } from '@rainbow-me/rainbowkit';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@rainbow-me/rainbowkit/styles.css';
import './wallet.css';
import { wagmiConfig } from './config.js';
import { ConnectPanel } from './connect.jsx';
import { CreateCompany } from './create.jsx';
import { ControllerCard } from './actions.jsx';

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
});

function Providers({ children }) {
  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <RainbowKitProvider theme={lightTheme({ accentColor: '#111111', accentColorForeground: '#ffffff', borderRadius: 'small' })} modalSize="compact">
          {children}
        </RainbowKitProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}

function mount(node, element) {
  const root = createRoot(node);
  root.render(<Providers>{element}</Providers>);
  return root;
}

/* The console is the app; this bundle fills three slots in it and adds no route of its own beyond
 * `#/create`, which every read-only screen keeps working without.
 */
function sidebar() {
  const aside = document.querySelector('aside');
  if (!aside) return;
  let slot = document.getElementById('wallet-slot');
  if (!slot) {
    slot = document.createElement('div');
    slot.id = 'wallet-slot';
    const foot = aside.querySelector('.side-foot');
    foot ? aside.insertBefore(slot, foot) : aside.appendChild(slot);
  }
  mount(slot, <ConnectPanel />);
}

function navEntry() {
  const nav = document.getElementById('nav');
  if (!nav || nav.querySelector('[data-screen="create"]')) return;
  const a = document.createElement('a');
  a.href = '#/create';
  a.dataset.screen = 'create';
  a.innerHTML = 'Create a company <span class="n">00</span>';
  nav.insertBefore(a, nav.firstChild);
}

let createRootRef = null;
function registerCreateScreen() {
  window.FiscScreens = window.FiscScreens || {};
  window.FiscScreens.create = {
    render() {
      return '<div id="fw-create"></div>';
    },
    mount() {
      const el = document.getElementById('fw-create');
      if (!el) return;
      if (createRootRef) createRootRef.unmount();
      createRootRef = mount(el, <CreateCompany />);
    },
  };
}

let controllerRoot = null;
let controllerCompany = null;
function mountControllerCard() {
  if (!window.FiscApp || !window.FiscApp.companyId) return;
  const id = window.FiscApp.companyId;
  const screen = document.getElementById('screen');
  if (!screen || !screen.querySelector('.card')) return;
  if (controllerCompany === id && document.getElementById('fw-controller')) return;

  if (controllerRoot) { controllerRoot.unmount(); controllerRoot = null; }
  const host = document.createElement('div');
  host.id = 'fw-controller';
  const first = screen.querySelector('.card');
  first.parentElement.insertBefore(host, first.nextSibling);
  controllerRoot = mount(host, <ControllerCard companyId={id} />);
  controllerCompany = id;
}

function installCardHook() {
  const handler = (e) => {
    if (e && e.detail && e.detail.screen && e.detail.screen !== 'overview') return;
    mountControllerCard();
  };
  document.addEventListener('fisc:rendered', handler);
  // The console dispatches that event after every screen render. If it is ever not dispatched, the
  // card still appears on the overview once the page settles — but only there.
  setTimeout(() => {
    if (/^#\/(?!overview$)[a-z]+$/.test(location.hash)) return;
    handler({ detail: { screen: 'overview' } });
  }, 1500);
}

function boot() {
  sidebar();
  navEntry();
  registerCreateScreen();
  installCardHook();
  document.documentElement.dataset.wallet = 'ready';
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
