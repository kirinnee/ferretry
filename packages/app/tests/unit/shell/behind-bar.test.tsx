import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { implementApp } from '@ferretry/kernel/manifest';
import type { TransportRequest } from '../../../src/client/transport.ts';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { DeviceLayoutStore } from '../../../src/layout/device-layout.ts';
import { ScrollMemory } from '../../../src/scroll/scroll-memory.ts';
import { App } from '../../../src/shell/app.tsx';
import { browserAppSite, LOOK_EVERY_MS, type SiteApp } from '../../../src/shell/newer-app.ts';
import { useHoldsPage } from '../../../src/shell/page-in-use.ts';
import { useRequestKinds } from '../../../src/shell/request-kinds.ts';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { memoryStore } from '../../../src/storage/records.ts';
import { ThemePreferenceStore } from '../../../src/theme/preferences.ts';
import { installManualClock } from '../../../src/testing/manual-clock.ts';
import { interact, type Mounted, mount, must } from '../../support/dom.ts';
import { CORE, FakeTransport, inventoryOf, json, surface } from '../client/fixtures.ts';
import { entryOf, manifestOf, settle } from './frame-fixtures.tsx';

/**
 * ONE PART OF A COMPUTER IS CLOSED, the rest works. The page the person is on is a page of a part that is open, so it is the line at the top that
 * says it, with the press that ends it, and the lists of requests that must not say "nothing waits".
 */
const Kinds = () => {
  const kinds = useRequestKinds('d1');
  return (
    <button
      data-testid="read"
      onClick={event => {
        const button = event.currentTarget;
        void Promise.allSettled(kinds.map(async kind => await kind.list())).then(all => {
          button.dataset.said = all
            .map((one, at) => (kinds[at]?.closed ? `closed, ${one.status}` : one.status))
            .join(' ');
        });
      }}
      type="button"
    >
      read
    </button>
  );
};
const manifest = manifestOf('notes', { ui: { screens: [{ id: 'page', path: 'page' }] } });
const half = implementApp(manifest, { build: () => ({ screens: { page: Kinds } }) });
/** An item that stands over a page, like the agenda's. */
const over = manifestOf('sheets', { ui: { screens: [{ id: 'sheet', path: 'sheet', layer: 'overlay' }] } });
const surfaces = [
  ...CORE,
  surface('updates', { routes: ['GET /v1/update-door', 'POST /v1/update-door'] }),
  surface('accounts'),
  entryOf(manifest, half),
  entryOf(over, implementApp(over, { build: () => ({ screens: { sheet: () => <p>an item</p> } }) })),
];
const DOOR = { door: 1, can: 'press', way: 'nix', behind: true, running: false, last: null };

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
  window.history.replaceState({}, '', '/');
});

async function open(
  contracts: Record<string, { contract?: string; on?: boolean }>,
  builds = { app: 2, daemon: 1 },
  door: object = DOOR,
  at = '/d/d1/page',
) {
  window.history.replaceState({}, '', at);
  const transport = new FakeTransport((request: TransportRequest) => {
    if (request.path === '/v1/plugins') return json(inventoryOf(surfaces, contracts));
    if (request.path === '/v1/health') return json({ protocol: 1, version: '5.0.0', build: builds.daemon });
    if (request.path === '/v1/update-door') return json(request.method === 'POST' ? { ...door, running: true } : door);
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
  return Object.assign(transport, {
    /** The computer is silent past the grace, as the page sees it. */
    silent: async () => {
      Object.assign(runtime, { quiet: () => ({ since: 0, long: true }) });
      await interact(() => daemons.select('d1'));
      await settle();
    },
  });
}

const bar = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-behind-bar]');
const saidByKinds = async (): Promise<string | undefined> => {
  const button = must(document.querySelector<HTMLElement>('[data-testid="read"]'), 'the open page');
  await interact(() => button.click());
  await settle();
  return button.dataset.said;
};

describe('one part of a computer is closed', () => {
  test('the computer is older: every page says so at the top, and one press there updates it', async () => {
    const transport = await open({ accounts: { contract: 'older' } });
    expect(bar()?.textContent).toContain('Some parts are closed. Updating takes a minute.');
    // Which parts, and why, is behind the words: the line stands on every page and stays one row.
    const words = must(bar()?.querySelector<HTMLElement>('[aria-expanded]'), 'the words');
    const more = must(document.getElementById(words.getAttribute('aria-controls') ?? ''), 'the rest');
    expect(more.hidden).toBe(true);
    await interact(() => words.click());
    expect(more.hidden).toBe(false);
    expect(more.textContent).toContain('laptop is older than this app. Closed: ');
    expect(more.textContent).toContain('A request may wait there unseen.');
    await interact(() => words.click());
    expect(more.hidden).toBe(true);
    const press = [...must(bar(), 'the line').querySelectorAll('button')].find(b => b.textContent === 'Update now');
    await interact(() => must(press, 'the button').click());
    await settle();
    expect(transport.paths().filter(path => path === 'POST /v1/update-door')).toHaveLength(1);
    // What the press does now stands there by itself.
    expect(more.hidden).toBe(false);
    expect(more.textContent).toMatch(/Starting|Downloading|An update is running/u);
  });

  test('while nothing is known of a newer version it says only that; the names of the closed parts wait for a press on the words', async () => {
    await open({ accounts: { contract: 'older' } }, undefined, { ...DOOR, behind: null });
    const words = must(bar()?.querySelector<HTMLElement>('[aria-expanded]'), 'the words');
    const more = must(document.getElementById(words.getAttribute('aria-controls') ?? ''), 'the rest');
    expect(more.hidden).toBe(false);
    expect(more.textContent).toContain('Could not see yet whether a newer version is there.');
    expect(more.textContent).not.toContain('Closed:');
    await interact(() => words.click());
    expect(more.textContent).toContain('laptop is older than this app. Closed: ');
  });

  test('while it updates the line stands alone; a computer that is silent for no such reason has its bar with the ways on', async () => {
    const dead = (): Element | null => document.querySelector('[data-dead-bar]');
    const updated = await open({ accounts: { contract: 'older' } });
    const press = [...must(bar(), 'the line').querySelectorAll('button')].find(b => b.textContent === 'Update now');
    await interact(() => must(press, 'the button').click());
    await settle();
    await updated.silent();
    expect(bar()).not.toBeNull();
    expect(dead()).toBeNull();
    await view?.unmount();
    const plain = await open({ accounts: { contract: 'older' } });
    expect(dead()).toBeNull();
    await plain.silent();
    expect(dead()).not.toBeNull();
  });

  describe('another device updated the computer while this page stayed open', () => {
    /** The computer is older than this page at the first look; then somebody else's press makes it newer (or only says it was updated). */
    const updatedElsewhere = async (builds: { app: number; daemon: number }, daemonAfter: number) => {
      const clock = installManualClock();
      const door = { ...DOOR };
      await open({ accounts: { contract: 'older' } }, builds, door);
      expect(bar()?.dataset.behindBar).toBe('update');
      builds.daemon = daemonAfter;
      Object.assign(door, { behind: false, last: { ok: true, ended: '2026-12-30T15:00:00.000Z' } });
      // The next look of the door, and the answers that follow it.
      await interact(() => clock.advance(31_000));
      await settle();
      return clock;
    };

    test('the line learns that the computer is newer now: one Reload, and never "takes a minute" beside "Updated"', async () => {
      const clock = await updatedElsewhere({ app: 2, daemon: 1 }, 3);
      try {
        expect(bar()?.dataset.behindBar).toBe('reload');
        expect(bar()?.textContent).toContain('Some parts are closed until you reload.');
        expect(bar()?.textContent).not.toContain('Updating takes a minute');
        expect(bar()?.textContent).not.toContain('Updated.');
        const reloads = [...must(bar(), 'the line').querySelectorAll('button')].filter(b => b.textContent === 'Reload');
        expect(reloads).toHaveLength(1);
      } finally {
        clock.restore();
      }
    });

    test('a computer that says it was updated and still looks older says only that: no "takes a minute", and no Reload that would change nothing', async () => {
      const clock = await updatedElsewhere({ app: 2, daemon: 1 }, 1);
      try {
        expect(bar()?.dataset.behindBar).toBe('update');
        expect(bar()?.textContent).not.toContain('Updating takes a minute');
        expect(bar()?.textContent).toContain('Some parts are closed. This computer was updated.');
        expect([...must(bar(), 'the line').querySelectorAll('button')].map(b => b.textContent)).not.toContain('Reload');
      } finally {
        clock.restore();
      }
    });

    test('the page asks only which build the computer is: the list of its parts is not read again, so a lost answer cannot take the page away', async () => {
      const builds = { app: 2, daemon: 1 };
      const clock = installManualClock();
      try {
        const door = { ...DOOR };
        const transport = await open({ accounts: { contract: 'older' } }, builds, door);
        const lists = (): number => transport.paths().filter(path => path.endsWith('/v1/plugins')).length;
        const before = lists();
        builds.daemon = 3;
        Object.assign(door, { behind: false, last: { ok: true, ended: '2026-12-30T15:00:00.000Z' } });
        await interact(() => clock.advance(31_000));
        await settle();
        expect(bar()?.dataset.behindBar).toBe('reload');
        expect(lists()).toBe(before);
        expect(document.querySelector('[data-testid="read"]')).not.toBeNull();
      } finally {
        clock.restore();
      }
    });

    test('the answer to the first askings is lost or still the old build: the page asks again, and the line says so meanwhile', async () => {
      const builds = { app: 2, daemon: 1 };
      const clock = installManualClock();
      try {
        const door = { ...DOOR };
        await open({ accounts: { contract: 'older' } }, builds, door);
        // The computer is newer from now on, yet its first two answers to "which build are you" still say the old one.
        let reads = 0;
        Object.defineProperty(builds, 'daemon', {
          configurable: true,
          get: () => {
            reads += 1;
            return reads <= 2 ? 1 : 3;
          },
        });
        Object.assign(door, { behind: false, last: { ok: true, ended: '2026-12-30T15:00:00.000Z' } });
        await interact(() => clock.advance(31_000));
        await settle();
        expect(bar()?.dataset.behindBar).toBe('update');
        expect(bar()?.textContent).toContain('Some parts are closed. This computer was updated.');
        // The page asks again, with an end, and the line turns into the one that says to reload as soon as one answer says it.
        await interact(() => clock.advance(10_000));
        await settle();
        expect(bar()?.dataset.behindBar).toBe('reload');
        expect(bar()?.textContent).toContain('Some parts are closed until you reload.');
        expect(reads).toBeLessThan(8);
      } finally {
        clock.restore();
      }
    });
  });

  test('a computer without the press: the button shows the command', async () => {
    await open({ accounts: { contract: 'older' } }, undefined, { ...DOOR, can: 'line' });
    const how = [...must(bar(), 'the line').querySelectorAll('button')].find(b => b.textContent === 'How to update');
    await interact(() => must(how, 'the button').click());
    expect(bar()?.querySelector('.fy-behind__more:not([hidden]) code')?.textContent).toBe('fy update');
  });

  // Not a read that failed: an item waits for a list with no failed read before it says that its request was answered elsewhere.
  test('a list of requests is told that some are closed, so it never says that nothing waits', async () => {
    await open({ accounts: { contract: 'older' } });
    expect(await saidByKinds()).toBe('closed, fulfilled');
  });

  test('the app is the older side: the line says to reload, and asks no door', async () => {
    const transport = await open({ accounts: { contract: 'newer' } }, { app: 1, daemon: 2 });
    expect(bar()?.dataset.behindBar).toBe('reload');
    expect(bar()?.textContent).toContain('Some parts are closed until you reload.');
    expect(transport.paths().filter(path => path.endsWith('/v1/update-door'))).toEqual([]);
  });

  test('Reload has the worker fetch the new app first: busy meanwhile, a second press asks nothing more, then one load', async () => {
    const asked: { readonly type: unknown; readonly port: MessagePort }[] = [];
    const before = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        controller: {},
        ready: new Promise(() => undefined),
        getRegistration: async () => ({
          active: {
            postMessage: (message: { type: unknown }, [port]: [MessagePort]) =>
              void asked.push({ type: message.type, port }),
          },
        }),
      },
    });
    const loads = spyOn(window.location, 'reload').mockImplementation(() => undefined);
    try {
      await open({ accounts: { contract: 'newer' } }, { app: 1, daemon: 2 });
      const found = [...must(bar(), 'the line').querySelectorAll('button')].find(b => b.textContent === 'Reload');
      const button = must(found, 'the button');
      // On a slow line it takes a while, so the button says what it waits for.
      expect(button.querySelector<HTMLElement>('[data-ghost]')?.dataset.ghost).toBe('Getting it…');
      await interact(() => button.click());
      await settle();
      await interact(() => button.click());
      await settle();
      expect(asked.map(one => one.type)).toEqual(['fy-release-check']);
      expect(button.getAttribute('aria-busy')).toBe('true');
      expect(loads).not.toHaveBeenCalled();
      const heard = Promise.withResolvers<void>();
      loads.mockImplementation(() => heard.resolve());
      asked[0]?.port.postMessage({ type: 'fy-release-outcome', outcome: { status: 'updated' } });
      await interact(() => heard.promise);
      expect(loads).toHaveBeenCalledTimes(1);
      asked[0]?.port.close();
    } finally {
      loads.mockRestore();
      if (before === undefined) Reflect.deleteProperty(navigator, 'serviceWorker');
      else Object.defineProperty(navigator, 'serviceWorker', before);
    }
  });

  describe('the page in front is a closed part', () => {
    const NEW = '/assets/app-new.js';
    /** The site as the page would find it, and every load the page asked for by itself. */
    const siteSays = (found: SiteApp) => {
      const look = spyOn(browserAppSite, 'look').mockImplementation(async () => found);
      const load = spyOn(browserAppSite, 'reloadFor').mockImplementation(() => true);
      const clock = installManualClock();
      return {
        /** Past the time of the next look. */
        later: async () => {
          await interact(() => clock.advance(LOOK_EVERY_MS + 1_000));
          await settle();
        },
        looks: () => look.mock.calls.length,
        loads: () => load.mock.calls.map(([script]) => script),
        left: () => look.mock.calls[0]?.[0].aborted,
        [Symbol.dispose]: () => {
          look.mockRestore();
          load.mockRestore();
          clock.restore();
        },
      };
    };

    test('the computer is newer: the page looks for the new app and loads it by itself, once; the line stays meanwhile', async () => {
      using site = siteSays({ kind: 'other', script: NEW });
      await open({ notes: { contract: 'newer' } }, { app: 1, daemon: 2 });
      expect([site.looks(), site.loads()]).toEqual([1, [NEW]]);
      expect(bar()?.dataset.behindBar).toBe('reload');
      await site.later();
      expect(site.loads()).toEqual([NEW]);
    });

    test('the site has no other app yet: no load, and it looks again; not any more once the page is left', async () => {
      using site = siteSays({ kind: 'same' });
      await open({ notes: { contract: 'newer' } }, { app: 1, daemon: 2 });
      await site.later();
      expect([site.looks(), site.loads()]).toEqual([2, []]);
      await view?.unmount();
      view = undefined;
      expect(site.left()).toBe(true);
      await site.later();
      expect(site.looks()).toBe(2);
    });

    test('something runs that a load would end: it waits, and loads at the next look after that has ended', async () => {
      using site = siteSays({ kind: 'other', script: NEW });
      const Call = () => {
        useHoldsPage(true);
        return null;
      };
      const call = await mount(<Call />);
      await open({ notes: { contract: 'newer' } }, { app: 1, daemon: 2 });
      await site.later();
      expect([site.looks(), site.loads()]).toEqual([2, []]);
      await call.unmount();
      await site.later();
      expect(site.loads()).toEqual([NEW]);
    });

    test('an item over the page: the same, for it is what stands in front', async () => {
      using site = siteSays({ kind: 'other', script: NEW });
      await open({ sheets: { contract: 'newer' } }, { app: 1, daemon: 2 }, DOOR, '/d/d1/sheet');
      expect(site.loads()).toEqual([NEW]);
    });

    test('its settings: the same', async () => {
      using site = siteSays({ kind: 'other', script: NEW });
      await open({ accounts: { contract: 'newer' } }, { app: 1, daemon: 2 }, DOOR, '/d/d1/settings/accounts');
      expect(site.loads()).toEqual([NEW]);
    });

    test('never when the closed part is out of sight, the computer is the older side, or nothing says which is older', async () => {
      using site = siteSays({ kind: 'other', script: NEW });
      await open({ accounts: { contract: 'newer' } }, { app: 1, daemon: 2 });
      expect(bar()?.dataset.behindBar).toBe('reload');
      await view?.unmount();
      await open({ notes: { contract: 'older' } });
      expect(bar()?.dataset.behindBar).toBe('update');
      await view?.unmount();
      await open({ notes: { contract: 'other' } }, { app: 0, daemon: 0 });
      expect(bar()).not.toBeNull();
      await view?.unmount();
      await open({ notes: { contract: 'other' } }, { app: 2, daemon: 2 });
      expect(bar()).not.toBeNull();
      expect([site.looks(), site.loads()]).toEqual([0, []]);
    });
  });

  test('nothing is closed, a part is only switched off, or everything is closed (that is a page of its own): no line', async () => {
    await open({});
    expect(bar()).toBeNull();
    expect(await saidByKinds()).toBe('');
    await view?.unmount();
    await open({ accounts: { on: false } });
    expect(bar()).toBeNull();
    await view?.unmount();
    await open({ gate: { contract: 'older' } });
    expect(bar()).toBeNull();
    expect(document.querySelector('[data-machine-stop]')).not.toBeNull();
  });
});
