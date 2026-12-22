/**
 * The browser entry for P3 inside the REAL app shell over FAKE data: two paired machines ("ws" and "lap", scripted
 * daemons), the REAL drawer, machine picker, Settings and "Use normal layout", and a HOSTILE plugin on machine "ws" that
 * declares an overlay for every corner asking for 100 000 x 100 000 px, and a layout. The hostile plugin's frames cannot
 * start here (the page serves no `plugin-frame.html`), so what is measured is the app's own geometry: where the boxes go,
 * what they cover, and whether every protected control still answers a tap.
 *
 *   ?theme=<family>-<mode>
 *   ?scene=overlays   "ws" is the home machine, layout off
 *   ?scene=layout     "ws" is the home machine, the plugin layout on
 *   ?scene=lap-home   "lap" (not the plugin's machine) is the home machine, layout on
 */
import { createRoot } from 'react-dom/client';
import { implementApp, type Manifest } from '@ferretry/kernel/manifest';
import type { TransportAnswer, TransportRequest } from '../../../src/client/transport.ts';
import { provideToShell, type DaemonlessPorts, registeredDaemonless } from '../../../src/connect/provides.ts';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { DeviceLayoutStore } from '../../../src/layout/device-layout.ts';
import { ScrollMemory } from '../../../src/scroll/scroll-memory.ts';
import { App } from '../../../src/shell/app.tsx';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { memoryStore } from '../../../src/storage/records.ts';
import type { SurfaceEntry } from '../../../src/surfaces/registry.ts';
import { ThemePreferenceStore } from '../../../src/theme/preferences.ts';
import { CORE, FakeTransport, inventoryOf, json } from '../../unit/client/fixtures.ts';
import { startOnStudio } from '../../support/browser/studio-start.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const scene = params.get('scene') ?? 'overlays';
const root = document.getElementById('root');
window.history.replaceState({}, '', '/d/ws');

const manifest = {
  id: 'notes',
  title: 'Notes',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['view'],
  ui: {
    screens: [{ id: 'main', path: '/main' }],
    panels: [{ id: 'side', slot: 'ferret.side', order: 1 }],
  },
} as unknown as Manifest;

const Page = ({ label }: { readonly label: string }) => (
  <section data-plugin-layout-sample={label} style={{ padding: 12, border: '1px solid currentColor', minHeight: 120 }}>
    {label}
  </section>
);
const notes: SurfaceEntry = {
  id: 'notes',
  title: 'Notes',
  core: false,
  contract: 'h-notes',
  consumes: [],
  manifest,
  app: provideToShell(
    implementApp(manifest, {
      build: () => ({
        screens: { main: () => <Page label="notes main" /> },
        panels: { side: () => <Page label="notes side" /> },
      }),
    }),
    {},
  ),
};
const surfaces: SurfaceEntry[] = [...CORE, notes];

const grants = {
  capabilities: [],
  governed: true,
  hostLocal: false,
  steppedUp: false,
};
const daemonCalled = (name: string) =>
  new FakeTransport((request: TransportRequest): TransportAnswer => {
    const path = request.path.split('?')[0];
    if (path === '/v1/plugins') return json({ ...(inventoryOf(surfaces) as object), daemonName: name });
    if (path === '/v1/health') return json({ protocol: 1, version: '5.0.0' });
    if (path === '/v1/grants') return json(grants);
    return json({ ok: true });
  });

const storage = memoryStore();
startOnStudio(storage);
const list = new DaemonList({ storage, now: () => 1 });
list.add({ daemon: 'ws', machine: 'Work Mac', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
list.add({ daemon: 'lap', machine: 'Home Linux', deviceId: 'dev2', address: 'http://127.0.0.1:40246' });
const runtime = new ShellRuntime({
  appVersion: '5.0.0',
  surfaces,
  daemons: list,
  homeStorage: storage,
  connect: async paired => daemonCalled(paired.daemon === 'lap' ? 'Home Linux' : 'Work Mac'),
  daemonless: {
    views: registeredDaemonless(surfaces, {} as DaemonlessPorts).views,
    location: () => window.location.href,
  },
});

// The hostile plugin of machine "ws": every corner, every size, and a layout of views that exist.
const corner = (id: string, at: string) => ({ id, corner: at, width: 100_000, height: 100_000 });
const evil = {
  entry: { id: 'evil' },
  resolution: { kind: 'fetched', hash: 'e'.repeat(64), code: 'export default {}', from: 'daemon' },
  described: {
    title: 'Evil',
    panels: [],
    hooks: {
      overlays: [
        corner('tl', 'top-left'),
        corner('tr', 'top-right'),
        corner('bl', 'bottom-left'),
        corner('br', 'bottom-right'),
      ],
      layout: {
        id: 'wide',
        tree: {
          kind: 'split',
          axis: 'row',
          children: [
            { weight: 2, node: { kind: 'view', plugin: 'notes', view: 'main', surface: 'screen' } },
            { node: { kind: 'view', plugin: 'notes', view: 'side', surface: 'panel' } },
          ],
        },
      },
    },
  },
} as never;
const hub = runtime.loading as unknown as { plugins: (daemon: string) => readonly unknown[] };
const original = hub.plugins.bind(hub);
hub.plugins = daemon => (daemon === 'ws' ? [...original(daemon), evil] : original(daemon));

runtime.home.choose(scene === 'lap-home' ? 'lap' : 'ws');
runtime.home.setLayoutOn(scene !== 'overlays');

if (root !== null)
  createRoot(root).render(
    <App
      runtime={runtime}
      themes={new ThemePreferenceStore(storage)}
      layouts={new DeviceLayoutStore(storage)}
      browser={window}
      scroll={new ScrollMemory(null)}
    />,
  );
