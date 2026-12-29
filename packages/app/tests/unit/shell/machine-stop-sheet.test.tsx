import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { implementApp } from '@ferretry/kernel/manifest';
import type { TransportAnswer, TransportRequest } from '../../../src/client/transport.ts';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { DeviceLayoutStore } from '../../../src/layout/device-layout.ts';
import { ScrollMemory } from '../../../src/scroll/scroll-memory.ts';
import { App } from '../../../src/shell/app.tsx';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { memoryStore } from '../../../src/storage/records.ts';
import { ThemePreferenceStore } from '../../../src/theme/preferences.ts';
import { interact, type Mounted, mount, must } from '../../support/dom.ts';
import { CORE, FakeTransport, inventoryOf, json, surface } from '../client/fixtures.ts';
import { entryOf, manifestOf, settle } from './frame-fixtures.tsx';

/**
 * THE CLOSED PAGE OF A COMPUTER THAT IS BEHIND, WHEREVER IT IS DRAWN: under an address of its own, and inside the sheet of an item, where
 * a person with a phone stands. The list of plugins is answered before the computer has said its version, so the page is there first
 * without knowing which side is older. Once it knows, the one press that heals it has to be on THAT page.
 */
const manifest = manifestOf('notes', {
  ui: {
    screens: [
      { id: 'page', path: 'page' },
      { id: 'item', path: 'agenda/:ferret/:ask', layer: 'overlay' },
    ],
  },
});
const half = implementApp(manifest, {
  build: () => ({
    screens: { page: () => <p data-testid="page">page</p>, item: () => <p data-testid="item">item</p> },
  }),
});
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

/** An app one build newer than its computer, which says its version only when `sayVersion` is called. */
async function open(path: string) {
  window.history.replaceState({}, '', path);
  const version = Promise.withResolvers<void>();
  const machine = { away: false, door: DOOR as object };
  const transport = new FakeTransport(async (request: TransportRequest): Promise<TransportAnswer> => {
    if (machine.away) return json({ error: 'starting', code: 'starting' }, 503);
    if (request.path === '/v1/plugins') return json(inventoryOf(surfaces, { gate: { contract: 'older' } }));
    if (request.path === '/v1/health') {
      await version.promise;
      return json({ protocol: 1, version: '5.0.0', build: 1 });
    }
    if (request.path === '/v1/update-door')
      return json(request.method === 'POST' ? { ...machine.door, running: true } : machine.door);
    return json({ error: 'none', code: 'not_found' }, 404);
  });
  const storage = memoryStore();
  const daemons = new DaemonList({ storage, now: () => 1 });
  daemons.add({ daemon: 'd1', machine: 'laptop', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
  const runtime = new ShellRuntime({
    appVersion: '5.0.0',
    appBuild: 2,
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
  const sayVersion = async (): Promise<void> => {
    await interact(() => version.resolve());
    await settle();
  };
  return { machine, transport, sayVersion };
}

const stopIn = (where: string): HTMLElement =>
  must(document.querySelector<HTMLElement>(`${where} [data-machine-stop]`), `the closed page in ${where}`);
const buttonOf = (stop: HTMLElement): HTMLButtonElement | undefined =>
  [...stop.querySelectorAll('button')].find(button => button.textContent === 'Update now');

describe('the closed page of a computer that is behind', () => {
  for (const [name, path, where] of [
    ['on a page', '/d/d1/page', '.fy-main'],
    ['in the sheet of an item opened by its address', '/d/d1/agenda/f1/A3', '[data-overlay-screen]'],
  ] as const) {
    test(`${name}: drawn before the computer said its version, it shows "Update now" once that is known`, async () => {
      const { sayVersion } = await open(path);
      expect(stopIn(where).dataset.machineStop).toBe('needs-reload');
      expect(buttonOf(stopIn(where))).toBeUndefined();
      await sayVersion();
      expect(stopIn(where).dataset.machineStop).toBe('needs-update');
      expect(stopIn(where).querySelector('h1')?.textContent).toBe('Update laptop to keep using it');
      expect(buttonOf(stopIn(where))?.disabled).toBe(false);
      // The command for a terminal is only in the folded "It did not work", never where the button belongs.
      expect(stopIn(where).querySelector('.fy-stop__card > [data-stop-command-row]')).toBeNull();
      expect(document.activeElement).toBe(stopIn(where).querySelector('h1'));
    });

    test(`${name}: a press under way stays the same press while the computer is away`, async () => {
      const { machine, transport, sayVersion } = await open(path);
      await sayVersion();
      await interact(() => must(buttonOf(stopIn(where)), 'the button').click());
      await settle();
      const pressed = stopIn(where);
      expect(pressed.querySelector('[data-update-now]')?.getAttribute('data-update-now')).toBe('updating');
      machine.away = true;
      await interact(() => transport.reconnect());
      await settle();
      expect(stopIn(where)).toBe(pressed);
      expect(pressed.querySelector('[data-update-now]')?.getAttribute('data-update-now')).toBe('updating');
      expect(transport.paths().filter(path => path === 'POST /v1/update-door')).toHaveLength(1);
    });

    test(`${name}: another device updated the computer, and this page loads itself anew once it is in front, with no press`, async () => {
      let loads = 0;
      Object.defineProperty(window.location, 'reload', {
        configurable: true,
        value: () => {
          loads += 1;
        },
      });
      try {
        const { machine, transport, sayVersion } = await open(path);
        await sayVersion();
        expect(buttonOf(stopIn(where))?.disabled).toBe(false);
        machine.door = { ...DOOR, behind: false, last: { ok: true, ended: 'now' } };
        // In front again a minute later: a page that has just asked does not ask twice.
        setSystemTime(new Date(Date.now() + 60_000));
        expect(loads).toBe(0);
        await interact(() => void document.dispatchEvent(new Event('visibilitychange')));
        await settle();
        // In a sheet the page under it stands closed too, and asks for the same fresh load.
        expect(loads).toBeGreaterThan(0);
        expect(transport.paths().filter(path => path === 'POST /v1/update-door')).toEqual([]);
      } finally {
        setSystemTime();
        Reflect.deleteProperty(window.location, 'reload');
      }
    });
  }
});
