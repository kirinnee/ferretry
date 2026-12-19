/**
 * The browser entry for the calmer machine page (C58): the REAL `App` over the REAL generated surfaces (every shipped
 * plugin's app half and stylesheet), ONE paired fake machine, opened on its home. No daemon, no network, no real code.
 *
 *   ?state=fresh   a machine nobody set up: no passkey, no name of the owner's, no login, notifications off
 *   ?state=ready   a set-up machine that has a name, a project and a passkey but no device signed up for notifications
 *   ?theme=<family>-<mode>
 *
 * The same scene is used for BEFORE and AFTER pictures: it reads only what the shell and plugins expose, so it builds
 * on both sides of the change.
 */
import { createRoot } from 'react-dom/client';
import '../../../src/styles/index.css';
import '../../../src/ui/design-system.css';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { generated } from '../../../src/generated/surfaces.ts';
import { DeviceLayoutStore } from '../../../src/layout/device-layout.ts';
import { ScrollMemory } from '../../../src/scroll/scroll-memory.ts';
import { App } from '../../../src/shell/app.tsx';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { ThemePreferenceStore } from '../../../src/theme/preferences.ts';
import { FakeTransport, inventoryOf, json } from '../../unit/client/fixtures.ts';
import { FakeDaemon, MACHINE_A } from './onboarding-e2e-daemon.ts';
import { extraRoutes } from './onboarding-e2e-routes.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const ready = params.get('state') === 'ready';

const machine = ready ? { ...MACHINE_A, alreadySetUp: true } : MACHINE_A;
const fake = new FakeDaemon(machine);
// A set-up machine has answered every step.
if (ready) for (const step of machine.steps) fake.states.set(`${step.plugin}.${step.id}`, 'done');

const surfaces = generated.surfaces;
const extra = extraRoutes(fake);
const transport = new FakeTransport(request => {
  if (request.path === '/v1/plugins') return json(inventoryOf(surfaces, {}));
  if (request.method === 'GET' && request.path === '/v1/passkeys' && !ready)
    return json({ passkeys: [], registration: 'first-window' });
  if (
    request.method === 'GET' &&
    request.path === '/v1/config/file' &&
    ready &&
    String(request.query?.path).includes('host')
  )
    return json({ path: 'host.yaml', text: 'name: "studio-mac"\n', etag: 'e1', exists: true });
  if (request.method === 'GET' && request.path === '/v1/projects' && ready)
    return json([
      {
        id: 'p',
        name: 'atlas',
        path: '/home/sam/atlas',
        source: 'existing-folder',
        createdAt: '2026-11-20T10:00:00.000Z',
      },
    ]);
  return fake.answer(request, extra);
});
transport.autoOpenFeed = true;

// Paired an hour ago: a machine paired in the last ten minutes opens its setup flow by itself, and this scene is the machine page.
const list = new DaemonList({ storage: window.localStorage, now: () => Date.now() - 3_600_000 });
// A fresh pairing asks for the machine's name (the "Name this machine" card), as a real pairing does.
list.add({
  daemon: machine.id,
  machine: machine.name,
  deviceId: `fy_device_id_${machine.id.slice(-22)}`,
  address: machine.address,
  ...(ready ? {} : { askName: true as const }),
});
const runtime = new ShellRuntime({
  appVersion: generated.appVersion,
  surfaces,
  daemons: list,
  connect: async () => transport,
  address: window,
});

(window as unknown as { __machine: string }).__machine = machine.id;

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <App
      runtime={runtime}
      themes={new ThemePreferenceStore(window.localStorage)}
      layouts={new DeviceLayoutStore(window.localStorage)}
      browser={window}
      scroll={new ScrollMemory(null)}
    />,
  );
