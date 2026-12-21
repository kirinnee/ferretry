import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { implementApp } from '@ferretry/kernel/manifest';
import { PluginsSettings, sourceLine } from '../../../src/loading/plugins-settings.tsx';
import type { LoadedPlugin } from '../../../src/loading/daemon-loader.ts';
import { interact, type Mounted } from '../../support/dom.ts';
import { bootApp, entryOf, manifestOf, route, settle } from '../shell/frame-fixtures.tsx';
import { entry as listEntry, hex, makeDaemon, withClient } from './support.ts';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

const manifest = manifestOf('plugin-host', {
  actions: { routes: [route('GET /v1/plugins/added'), route('GET /v1/plugins/list')] },
  ui: { settings: [{ id: 'plugins', label: 'Plugins', order: 1, icon: 'package', group: 'machine' }] },
});
const hostEntry = entryOf(
  manifest,
  implementApp(manifest, {
    build: ({ client }) => ({
      settings: {
        plugins: () => (
          <PluginsSettings
            client={client}
            daemon={currentDaemon}
            rowSlot={id => (
              <button type="button" data-plugin-action={id}>
                Add to registry
              </button>
            )}
          />
        ),
      },
    }),
  }),
);
let currentDaemon = '';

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

describe('Settings › Plugins', () => {
  test('lists every plugin with its id, version, origin, state, reason and where its half runs from, and links the ask a pending one waits on', async () => {
    const daemon = await makeDaemon();
    currentDaemon = daemon.daemonId;
    const code = 'export default {}';
    const hash = await hex(enc(code));
    const app = await bootApp({
      surfaces: [hostEntry],
      machines: [daemon.daemonId],
      path: `/d/${daemon.daemonId}/settings/plugin-host/plugins`,
    });
    view = app.view;
    const machine = app.machine(daemon.daemonId);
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
    machine.answers.set('GET /v1/plugins/added', { plugins: [{ id: 'draft', pending: { ask: 'A12' } }] });
    await interact(() => app.runtime.loading.loaderOf(daemon.daemonId)?.refresh());
    await settle();
    const page = app.view.container;
    const row = (id: string): HTMLElement => {
      const found = page.querySelector<HTMLElement>(`[data-plugin-row="${id}"]`);
      if (found === null) throw new Error(`no row for ${id}`);
      return found;
    };
    expect(row('hello').textContent).toContain('1.2.0');
    expect(row('hello').querySelector('[data-plugin-action="hello"]')).not.toBeNull();
    expect(row('board').querySelector('[data-plugin-action]')).toBeNull();
    expect(row('hello').textContent).toContain('Added');
    expect(row('hello').querySelector('[data-plugin-state]')?.getAttribute('data-plugin-state')).toBe('running');
    expect(row('hello').querySelector('[data-plugin-source]')?.textContent).toBe('From the daemon');
    expect(row('hello').textContent).toContain('sealed frame');
    expect(row('draft').querySelector('[data-plugin-state]')?.textContent).toBe('Pending your approval');
    expect(row('draft').textContent).toContain('a new version waits for you');
    expect(row('draft').querySelector('[data-plugin-pending]')?.textContent).toContain('A12');
    expect(row('crashy').textContent).toContain('crashed 3 times in 10 minutes');
    expect(row('board').textContent).toContain('Built in');
    expect(row('board').textContent).toContain('Update the app');
    expect(row('board').querySelector('[data-plugin-source]')).toBeNull();
  });

  test('a refused list says nothing it served runs, and why', async () => {
    const daemon = await makeDaemon();
    const stranger = await makeDaemon();
    currentDaemon = daemon.daemonId;
    const app = await bootApp({
      surfaces: [hostEntry],
      machines: [daemon.daemonId],
      path: `/d/${daemon.daemonId}/settings/plugin-host/plugins`,
    });
    view = app.view;
    app
      .machine(daemon.daemonId)
      .answers.set('GET /v1/plugins/list', await stranger.list([listEntry('hello')], { daemonId: daemon.daemonId }));
    await interact(() => app.runtime.loading.loaderOf(daemon.daemonId)?.refresh());
    await settle();
    const refused = app.view.container.querySelector('[data-plugins-refused]');
    expect(refused?.textContent).toContain('nothing it serves runs here');
    expect(app.view.container.querySelector('[data-plugin-row]')).toBeNull();
  });
});

describe('sourceLine', () => {
  const base = { entry: listEntry('x') } as const;
  test('says where each kind of half runs from, and what to do when it cannot', () => {
    const line = (resolution: LoadedPlugin['resolution'], described?: LoadedPlugin['described']): string =>
      sourceLine({ ...base, resolution, ...(described === undefined ? {} : { described }) });
    expect(line({ kind: 'bundled', hash: 'a' })).toContain('this app');
    expect(line({ kind: 'fetched', hash: 'a', code: '', from: 'cache' })).toContain('kept on this device');
    expect(line({ kind: 'no-client' })).toContain('no screens');
    expect(line({ kind: 'inactive' })).toContain('Nothing of it runs');
    expect(line({ kind: 'failed', why: 'It broke.' })).toBe('It broke.');
    expect(line({ kind: 'fetched', hash: 'a', code: '', from: 'daemon' }, { failed: 'boom' })).toBe(
      'Its screen could not start: boom',
    );
  });
});
