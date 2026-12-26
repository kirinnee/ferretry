/**
 * The browser entry for the tools line on a computer's first page: the REAL `App` and the REAL Home over the REAL Onboarding app
 * half, one fake machine ("Work Mac") that answers `GET /v1/onboarding/tools` as the scene says. No daemon, no network.
 *
 *   ?theme=<family>-<mode>
 *   ?scene=tmux   tmux is missing
 *   ?scene=all    tmux, git and Google Chrome are missing
 *   ?scene=here   nothing is missing
 */
import { createRoot } from 'react-dom/client';
import '../../../src/styles/index.css';
import '../../../src/ui/design-system.css';
import type { TransportAnswer, TransportRequest } from '../../../src/client/transport.ts';
import { type DaemonlessPorts, registeredDaemonless } from '../../../src/connect/provides.ts';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { generated } from '../../../src/generated/surfaces.ts';
import { DeviceLayoutStore } from '../../../src/layout/device-layout.ts';
import { ScrollMemory } from '../../../src/scroll/scroll-memory.ts';
import { App } from '../../../src/shell/app.tsx';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { memoryStore } from '../../../src/storage/records.ts';
import { ThemePreferenceStore } from '../../../src/theme/preferences.ts';
import { CORE, FakeTransport, inventoryOf, json } from '../../unit/client/fixtures.ts';
import { startOnStudio } from '../../support/browser/studio-start.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const scene = params.get('scene') ?? 'tmux';
window.history.replaceState({}, '', '/d/ws');

const surfaces = [...CORE, ...generated.surfaces.filter(entry => entry.id === 'onboarding')];
const row = (id: string, state: string, hand?: string) => ({
  id,
  label: id,
  use: 'x',
  need: id === 'tmux' ? 'required' : 'recommended',
  state,
  ...(hand === undefined ? {} : { hand }),
});
const tools = {
  platform: 'linux',
  manager: 'apt',
  prelude: [],
  end: [],
  tools: [
    row('tmux', scene === 'here' ? 'present' : 'missing', 'sudo apt-get install -y tmux'),
    row('git', scene === 'all' ? 'missing' : 'present', 'sudo apt-get install -y git'),
    row('chrome', scene === 'all' ? 'missing' : 'present', 'sudo apt-get install -y google-chrome-stable'),
  ],
};
const grants = { capabilities: [], governed: true, hostLocal: false, steppedUp: false };
const transport = new FakeTransport((request: TransportRequest): TransportAnswer => {
  const path = request.path.split('?')[0];
  if (path === '/v1/plugins') return json({ ...(inventoryOf(surfaces) as object), daemonName: 'Work Mac' });
  if (path === '/v1/health') return json({ protocol: 1, version: '5.0.0' });
  if (path === '/v1/grants') return json(grants);
  if (path === '/v1/onboarding/tools') return json(tools);
  return json({ ok: true });
});
transport.autoOpenFeed = true;

const storage = memoryStore();
startOnStudio(storage);
const list = new DaemonList({ storage, now: () => 1 });
list.add({ daemon: 'ws', machine: 'Work Mac', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
const runtime = new ShellRuntime({
  appVersion: '5.0.0',
  surfaces,
  daemons: list,
  homeStorage: storage,
  connect: async () => transport,
  daemonless: {
    views: registeredDaemonless(surfaces, {} as DaemonlessPorts).views,
    location: () => window.location.href,
  },
});
runtime.home.choose('ws');

const root = document.getElementById('root');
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
