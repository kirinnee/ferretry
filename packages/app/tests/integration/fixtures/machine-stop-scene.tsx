/**
 * The browser entry for the full-page "cannot use this machine" screens over FAKE data (no daemon, no pairing code, no real
 * path): the REAL app shell over scripted transports, one per end state.
 *
 *   ?theme=<family>-<mode>   the mode, and the palette of the default look
 *   ?style=<style id>        another look (its own palette comes with it), so the page can be seen in every style
 *   ?state=refused       the machine closed the session with 4403 (a second machine is paired, so "Use another machine" shows)
 *   ?state=replaced      the walk proved another daemon answers at the paired address (4405)
 *   ?state=turned-away   the plugin list answered 403 with the machine's own reason
 *   ?state=no-key        the pairing is here but this browser can open no session for it
 *   ?state=unreadable    the plugin list could not be read through the carrier
 *   ?state=needs-update  the app is newer than the machine
 *   ?state=needs-update-same  the machine reports the same version and no build stamp: it is the older one (the nix line with the copy)
 *   ?state=needs-reload  both report 5.0.0 with no build stamp, so the page cannot say which is newer ("different builds")
 *   ?state=app-not-here-yet  the machine is newer (its build stamp), and this site still serves the app this page runs
 *   ?state=ferretry-4    a Ferretry 4 daemon: no plugin list (404 unknown_route) and a health that says 4.x
 *   ?state=not-paired    the address names a machine this browser holds no pairing for
 *   ?state=no-key-other / not-paired-other   the same stops with a SECOND, healthy machine (kirin-laptop) paired and selected
 */
import { createRoot } from 'react-dom/client';
import { DaemonReplacedError } from '../../../src/session/session-error.ts';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { DeviceLayoutStore } from '../../../src/layout/device-layout.ts';
import { ScrollMemory } from '../../../src/scroll/scroll-memory.ts';
import { RelaySessionError } from '../../../src/session/session-client.ts';
import { RELAY_CLOSE_CODES } from '../../../src/session/wire/index.ts';
import { App } from '../../../src/shell/app.tsx';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { memoryStore } from '../../../src/storage/records.ts';
import type { StyleId } from '../../../src/theme/catalog.ts';
import { ThemePreferenceStore } from '../../../src/theme/preferences.ts';
import { CORE, FakeTransport, inventoryOf, json } from '../../unit/client/fixtures.ts';
import { startOnStudio } from '../../support/browser/studio-start.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const state = params.get('state') ?? 'refused';
const root = document.getElementById('root');

const transport = new FakeTransport(request => {
  const path = request.path.split('?')[0];
  if (state === 'refused') throw new RelaySessionError('unknown device credential', RELAY_CLOSE_CODES.authRejected);
  if (state === 'replaced') throw new DaemonReplacedError('replaced');
  // A Ferretry 4 daemon: its health has a 4.x version and no protocol, and it has no plugin list at all.
  if (state === 'ferretry-4' && path === '/v1/health') return json({ ok: true, version: '4.297.4' });
  if (state === 'ferretry-4' && path === '/v1/plugins')
    return json({ error: 'no route GET /v1/plugins', code: 'unknown_route' }, 404);
  if (path === '/v1/health')
    return json({ protocol: 1, version: '5.0.0', build: state === 'app-not-here-yet' ? 9 : 0 });
  if (path !== '/v1/plugins') return json({ ok: true });
  if (state === 'turned-away')
    return json({ error: 'this device was removed by its owner', code: 'device_revoked' }, 403);
  if (state === 'unreadable')
    throw new RelaySessionError(
      'Relay only — there is no relay for this machine right now.',
      RELAY_CLOSE_CODES.daemonAbsent,
    );
  return json(inventoryOf(CORE, { gate: { contract: 'another' } }));
});

if (state === 'app-not-here-yet') {
  const script = document.querySelector<HTMLScriptElement>('script[type="module"][src]');
  const own = new URL(script?.src ?? '/scene.js', window.location.href).pathname;
  const real = window.fetch.bind(window);
  const answered = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
    String(input) === '/app/'
      ? new Response(`<!doctype html><script type="module" src="${own}"></script>`)
      : await real(input, init);
  window.fetch = answered as typeof window.fetch;
}

// A second machine that works, paired AFTER the stopped one so it is the selected one (the list selects the newest).
const other = state === 'no-key-other' || state === 'not-paired-other';
const healthy = new FakeTransport(request =>
  request.path.split('?')[0] === '/v1/plugins' ? json(inventoryOf(CORE)) : json({ protocol: 1, version: '5.0.0' }),
);
const list = new DaemonList({ storage: memoryStore(), now: () => 1 });
if (state !== 'not-paired' && state !== 'not-paired-other')
  list.add({ daemon: 'ws', machine: 'garden', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
if (state === 'refused' || other)
  list.add({ daemon: 'lap', machine: 'kirin-laptop', deviceId: 'dev2', address: 'http://127.0.0.1:40246' });
const runtime = new ShellRuntime({
  appVersion: state === 'needs-update' ? '5.1.0' : '5.0.0',
  ...(state === 'needs-update-same' ? { appBuild: 5 } : {}),
  surfaces: CORE,
  daemons: list,
  connect: async paired =>
    other && paired.daemon === 'lap' ? healthy : state === 'no-key' || state === 'no-key-other' ? undefined : transport,
});
const missing = state === 'not-paired' || state === 'not-paired-other';
window.history.replaceState({}, '', `${missing ? '/d/nope' : '/d/ws'}${window.location.search}`);
const storage = memoryStore();
startOnStudio(storage);
const themes = new ThemePreferenceStore(storage);
const style = params.get('style');
if (style !== null) themes.setStyle(style as StyleId);
themes.setMode(document.documentElement.dataset.theme?.endsWith('dark') ? 'dark' : 'light');
if (root !== null)
  createRoot(root).render(
    <App
      runtime={runtime}
      themes={themes}
      layouts={new DeviceLayoutStore(storage)}
      browser={window}
      scroll={new ScrollMemory(null)}
    />,
  );
