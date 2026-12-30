import { afterEach, describe, expect, test } from 'bun:test';
import type { TransportRequest } from '../../../src/client/transport.ts';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { DeviceLayoutStore } from '../../../src/layout/device-layout.ts';
import { ScrollMemory } from '../../../src/scroll/scroll-memory.ts';
import { App } from '../../../src/shell/app.tsx';
import { newerProgramReady } from '../../../src/shell/update-door.ts';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { memoryStore } from '../../../src/storage/records.ts';
import { ThemePreferenceStore } from '../../../src/theme/preferences.ts';
import { type Mounted, mount } from '../../support/dom.ts';
import { CORE, FakeTransport, inventoryOf, json, surface } from '../client/fixtures.ts';
import { entryOf, manifestOf, settle } from './frame-fixtures.tsx';
import { implementApp } from '@ferretry/kernel/manifest';

/**
 * A ROUND THAT CLOSES NOTHING still leaves the computer behind: the line at the top of the pages never comes (nothing is closed), so a page loaded
 * anew said nothing of the newer program. It is told quietly now: a dot at Settings and one line in Settings, once per load, never a window.
 */
const manifest = manifestOf('notes', { ui: { screens: [{ id: 'page', path: 'page' }] } });
const half = implementApp(manifest, { build: () => ({ screens: { page: () => <p>a page</p> } }) });
const surfaces = [
  ...CORE,
  surface('updates', { routes: ['GET /v1/update-door', 'POST /v1/update-door'] }),
  entryOf(manifest, half),
];
const DOOR = { door: 1, can: 'press', way: 'nix', behind: true, running: false, last: null };

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
  window.history.replaceState({}, '', '/');
});

async function open(door: object | Error, at = '/d/d1/page', builds = { app: 1, daemon: 1 }) {
  window.history.replaceState({}, '', at);
  const transport = new FakeTransport((request: TransportRequest) => {
    if (request.path === '/v1/plugins') return json(inventoryOf(surfaces, {}));
    if (request.path === '/v1/health') return json({ protocol: 1, version: '5.0.0', build: builds.daemon });
    if (request.path === '/v1/update-door')
      return door instanceof Error ? json({ error: 'none', code: 'not_found' }, 404) : json(door);
    return json({ error: 'none', code: 'not_found' }, 404);
  });
  const storage = memoryStore();
  const daemons = new DaemonList({ storage, now: () => 1 });
  daemons.add({ daemon: 'd1', machine: 'laptop', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
  const runtime = new ShellRuntime({
    appVersion: '5.0.0',
    appBuild: builds.app,
    surfaces,
    daemons,
    connect: async () => transport,
  });
  view = await mount(
    <App
      runtime={runtime}
      themes={new ThemePreferenceStore(storage)}
      layouts={new DeviceLayoutStore(storage)}
      browser={{
        matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
        document: { documentElement: document.documentElement },
      }}
      scroll={new ScrollMemory(null)}
    />,
  );
  await settle();
  return transport;
}

const dots = (): number => document.querySelectorAll('[data-newer-program]').length;
const line = (): string | undefined => document.querySelector('[data-newer-program-line]')?.textContent ?? undefined;
const asked = (transport: { paths(): string[] }): number =>
  transport.paths().filter(path => path === 'GET /v1/update-door').length;

describe('a newer program is ready and no part is closed', () => {
  test('a page loaded anew shows one dot at Settings, no bar and no dialog, and asks the door once', async () => {
    const transport = await open(DOOR);
    expect(dots()).toBe(1);
    expect(document.querySelector('[data-newer-program]')?.textContent).toBe(
      'A newer version is ready for this computer',
    );
    expect(document.querySelector('[data-behind-bar]')).toBeNull();
    expect(document.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull();
    expect(asked(transport)).toBe(1);
  });

  test('nothing is said while the door says it is not behind, cannot tell, or an update runs, or it has no door', async () => {
    for (const door of [
      { ...DOOR, behind: false },
      { ...DOOR, behind: null },
      { ...DOOR, running: true },
      new Error('no door'),
    ]) {
      await open(door);
      expect(dots()).toBe(0);
      expect(line()).toBeUndefined();
      await view?.unmount();
      view = undefined;
    }
  });

  test('in Settings the words say it, once, and the dot is not drawn there; on the Updates page its own words stand alone', async () => {
    await open(DOOR, '/d/d1/settings');
    expect(dots()).toBe(0);
    expect(line()).toBe('A newer version is ready for this computer. Update it in Updates.');
    await view?.unmount();
    view = undefined;
    await open(DOOR, '/d/d1/settings/updates');
    expect(line()).toBeUndefined();
  });
});

describe('the app is the older side', () => {
  test('the computer is the newer one: nothing is behind, the door is not asked and nothing is said', async () => {
    const transport = await open(DOOR, '/d/d1/page', { app: 1, daemon: 2 });
    expect(asked(transport)).toBe(0);
    expect(dots()).toBe(0);
  });
});

describe('the answer of the update door that counts', () => {
  test('only behind with nothing running is a newer program; anything else, or an answer that cannot be read, is not', () => {
    expect(newerProgramReady(DOOR)).toBe(true);
    expect(newerProgramReady({ ...DOOR, behind: false })).toBe(false);
    expect(newerProgramReady({ ...DOOR, behind: null })).toBe(false);
    expect(newerProgramReady({ ...DOOR, running: true })).toBe(false);
    expect(newerProgramReady({ nothing: 'readable' })).toBe(false);
    expect(newerProgramReady(undefined)).toBe(false);
  });
});
