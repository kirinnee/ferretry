/**
 * THE BROWSER ENTRY POINT — wiring only (≤150 lines, §10.3). Every decision is in `src/` behind a port; every browser
 * object is bound here, once: storage, IndexedDB, WebCrypto, the WebSocket, the timer, the clock, the document.
 *
 * Load order: index.html → public/pre-paint.js (theme before first paint) → this file → <App />.
 *
 * NO GLOBAL NETWORK FUNCTION reaches the app: the only way to a daemon is the sealed session over the WebSocket bound
 * below, behind the generated client's hash guard (§9.6). Access supplies the device claims and Connections the
 * carriers (`src/connect/provides.ts`); with neither built, every daemon reads "cannot reach yet", nothing is sent.
 */
import './security/zod-jitless.ts'; // FIRST: zod's JIT is off before any schema below is built (it would probe `new Function`)
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { connect, daemons, now, registered, sessionPorts, storage } from './early.ts';
import { setMemberCarriers } from './connect/member.ts';
import { registeredDaemonless, registeredPasskey, withHostedRelay } from './connect/provides.ts';
import { generated } from './generated/surfaces.ts';
import { DeviceLayoutStore } from './layout/device-layout.ts';
import { browserOpens } from './shell/browser-opens.ts';
import { ScrollMemory } from './scroll/scroll-memory.ts';
import { trustedWorkerUrl } from './security/trusted-types.ts';
import { App } from './shell/app.tsx';
import { createBrowserInstallPrompt } from './shell/install-prompt.ts';
import { ShellRuntime } from './shell/runtime.ts';
import { browserDeviceStores } from './shell/device-sync.ts';
import { keepStorageAtStart } from './storage/keep-storage.ts';
import type { KeyValueStore } from './storage/records.ts';
import { preloadThemeFonts } from './theme/fonts.ts';
import { ThemePreferenceStore } from './theme/preferences.ts';
import { installPortraitLock } from './ui/lib/orientation-lock.ts';
import { whenBackOnScreen } from './ui/hooks/use-document-visible.ts';
import './styles/index.css';
import './ui/design-system.css';

const host = document.getElementById('root');
if (!host) throw new Error('missing #root — the host document is not this app’s index.html'); // never a silent fallback
/** This tab's sessionStorage (the router trail and scroll memory), or `null` where refused. */
function tabStore(): KeyValueStore | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

setMemberCarriers(registered.member); // only this composition may install them: the barrel has no setter
const daemonless = registeredDaemonless(generated.surfaces, withHostedRelay(sessionPorts, registered)); // no daemon client
for (const failure of [...registered.failures, ...daemonless.failures])
  console.warn(`${failure.plugin} could not set up its connect part: ${failure.reason}`);
// The one passkey prompt (Access's): its ceremony rides Access's own guarded client, read from the runtime per call.
const passkey = registeredPasskey(generated.surfaces, {
  clientOf: (daemon, plugin) => runtime.passkeyClient(daemon, plugin),
  daemons,
  origin: window.location.origin,
  testMachines: { skips: daemon => runtime.testInstanceOf(daemon) !== undefined, subscribe: l => runtime.subscribe(l) },
  credentials: {
    create: options => navigator.credentials.create(options),
    get: options => navigator.credentials.get(options),
  },
});
for (const failure of passkey.failures)
  console.warn(`${failure.plugin} could not set up its passkey prompt: ${failure.reason}`);
const runtime = new ShellRuntime({
  homeStorage: storage,
  appVersion: generated.appVersion,
  surfaces: generated.surfaces,
  daemons,
  connect,
  passkey: () => passkey.passkey,
  daemonless: { views: daemonless.views, location: () => window.location.href },
  ...browserDeviceStores(window, now), // sealed held reads, Device Sync's copy and unsaved file drafts, one store per daemon (none where IndexedDB is refused)
  onVisible: whenBackOnScreen(document),
  address: window, // the declared fragments leave the address bar here, before the first render (S3)
  ...browserOpens(window, navigator), // held before React mounts: a notification tap or a tapped link is never lost (S6, S3)
});
const themes = new ThemePreferenceStore(storage);
const install = createBrowserInstallPrompt(window); // before React: Chromium fires beforeinstallprompt once, early (S13)
const layouts = new DeviceLayoutStore(storage);
// Another tab changed the theme, this device's layout or its pairings (`fy pair --open`): take it on without writing it back.
window.addEventListener('storage', () => [themes, layouts, daemons, runtime.home].forEach(store => void store.adopt()));
keepStorageAtStart(daemons, navigator); // ask the browser to keep the pairings (a request, never a gate)
preloadThemeFonts(themes.snapshot().style);
installPortraitLock(window, document); // a phone held sideways gets today's portrait gate
themes.subscribe(() => preloadThemeFonts(themes.snapshot().style));
// The signed-release service worker (docs/pwa-release-signing.md; absent in `vite dev`), URL via the `fy-worker` policy.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  void navigator.serviceWorker.register(trustedWorkerUrl('/sw.verified.js'), { scope: '/' }).catch(() => {});
}
createRoot(host).render(
  <StrictMode>
    <App {...{ runtime, themes, layouts, install }} browser={window} scroll={new ScrollMemory(tabStore())} />
  </StrictMode>,
);
