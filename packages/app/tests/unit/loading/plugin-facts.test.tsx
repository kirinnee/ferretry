import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { implementApp } from '@ferretry/kernel/manifest';
import { usePluginFacts } from '../../../src/loading/plugin-facts.ts';
import { interact, type Mounted } from '../../support/dom.ts';
import { bootApp, entryOf, manifestOf, route, settle } from '../shell/frame-fixtures.tsx';
import { entry as listEntry, hex, makeDaemon, withClient } from './support.ts';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

/** A tab that prints what the app knows of each plugin the machine lists, as JSON: the page's own reading, with no page around it. */
function Probe({ daemon }: { readonly daemon: string }) {
  const facts = usePluginFacts(daemon);
  return <pre data-facts="">{JSON.stringify(facts)}</pre>;
}
let currentDaemon = '';
const manifest = manifestOf('probe', {
  actions: { routes: [route('GET /v1/plugins/added'), route('GET /v1/plugins/list')] },
  ui: { settings: [{ id: 'facts', label: 'Facts', order: 1, icon: 'package', group: 'machine' }] },
});
const probeEntry = entryOf(
  manifest,
  implementApp(manifest, { build: () => ({ settings: { facts: () => <Probe daemon={currentDaemon} /> } }) }),
);

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});
// The Settings page draws no frame; a frame's `src` is only recorded all the same, as in the shell test.
const original = Object.getOwnPropertyDescriptor(window.HTMLIFrameElement.prototype, 'src');
beforeAll(() => {
  Object.defineProperty(window.HTMLIFrameElement.prototype, 'src', {
    configurable: true,
    get: () => '',
    set: () => undefined,
  });
});
afterAll(() => {
  if (original !== undefined) Object.defineProperty(window.HTMLIFrameElement.prototype, 'src', original);
});

const read = (app: Awaited<ReturnType<typeof bootApp>>) =>
  JSON.parse(app.view.container.querySelector('[data-facts]')?.textContent ?? 'null') as {
    status: string;
    why?: string;
    plugins: {
      id: string;
      version: string;
      added: boolean;
      state: string;
      reason?: string;
      screenProblem?: string;
      sourceWords: string;
      source?: string;
    }[];
  };

describe('what the app knows of each plugin the machine lists (the facts under Settings › Plugins)', () => {
  test('says, per plugin, whether it was added, its state and reason, where its screens run from, and a screen that cannot show', async () => {
    const daemon = await makeDaemon();
    currentDaemon = daemon.daemonId;
    const code = 'export default {}';
    const hash = await hex(enc(code));
    const app = await bootApp({
      surfaces: [probeEntry],
      machines: [daemon.daemonId],
      path: `/d/${daemon.daemonId}/settings/probe/facts`,
    });
    view = app.view;
    const machine = app.machine(daemon.daemonId);
    // Before the machine's list is read there is nothing to show: not "ready".
    expect(read(app).status).not.toBe('ready');
    machine.answers.set(
      'GET /v1/plugins/list',
      await daemon.list([
        listEntry('hello', { version: '1.2.0', ...withClient('hello', hash) }),
        listEntry('draft', { version: '0.1.0', state: 'pending-approval', reason: 'a new version waits for you' }),
        listEntry('crashy', { version: '2.0.0', state: 'parked', reason: 'crashed 3 times in 10 minutes' }),
        listEntry('board', { version: '5.0.0', origin: 'in-tree', ...withClient('board', 'c'.repeat(64)) }),
      ]),
    );
    machine.answers.set(`GET /v1/plugins/hello/client/${hash}.js`, code);
    await interact(() => app.runtime.loading.loaderOf(daemon.daemonId)?.refresh());
    await settle();
    const facts = read(app);
    const of = (id: string) => facts.plugins.find(plugin => plugin.id === id);
    expect(facts.status).toBe('ready');
    expect(of('hello')).toMatchObject({ added: true, state: 'running', version: '1.2.0', source: 'daemon' });
    expect(of('hello')?.sourceWords).toContain('sealed frame');
    expect(of('hello')?.screenProblem).toBeUndefined();
    expect(of('draft')).toMatchObject({
      added: true,
      state: 'pending-approval',
      reason: 'a new version waits for you',
    });
    expect(of('crashy')).toMatchObject({ state: 'parked', reason: 'crashed 3 times in 10 minutes' });
    // A BUILT-IN plugin the machine runs whose screen this app cannot show: the machine calls it running, only the app can say it.
    expect(of('board')).toMatchObject({ added: false, state: 'running' });
    expect(of('board')?.screenProblem).toContain('Update the app');
  });

  test('a refused list is said as refused with its reason and lists nothing', async () => {
    const daemon = await makeDaemon();
    const stranger = await makeDaemon();
    currentDaemon = daemon.daemonId;
    const app = await bootApp({
      surfaces: [probeEntry],
      machines: [daemon.daemonId],
      path: `/d/${daemon.daemonId}/settings/probe/facts`,
    });
    view = app.view;
    app
      .machine(daemon.daemonId)
      .answers.set('GET /v1/plugins/list', await stranger.list([listEntry('hello')], { daemonId: daemon.daemonId }));
    await interact(() => app.runtime.loading.loaderOf(daemon.daemonId)?.refresh());
    await settle();
    const facts = read(app);
    expect(facts.status).toBe('refused');
    expect(facts.why).toBeDefined();
    expect(facts.plugins).toEqual([]);
  });
});
