import { afterEach, describe, expect, test } from 'bun:test';
import type { ReactNode } from 'react';
import { implementApp, type Manifest, skeletonApp } from '@ferretry/kernel/manifest';
import type { TransportRequest } from '../../../src/client/transport.ts';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { DeviceLayoutStore } from '../../../src/layout/device-layout.ts';
import { App } from '../../../src/shell/app.tsx';
import { PanelReplace, PanelSlot } from '../../../src/shell/views.tsx';
import type { ShellWindow } from '../../../src/shell/context.tsx';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { memoryStore } from '../../../src/storage/records.ts';
import type { SurfaceEntry } from '../../../src/surfaces/registry.ts';
import { ScrollMemory } from '../../../src/scroll/scroll-memory.ts';
import { ThemePreferenceStore } from '../../../src/theme/preferences.ts';
import { arriveAtList } from '../../support/arrive-at-list.ts';
import { interact, mount } from '../../support/dom.ts';
import { CORE, FakeTransport, inventoryOf, json } from '../client/fixtures.ts';

/**
 * The shell drawn end to end against a scripted daemon: the frame, the router, the hash guard and the halves.
 * A plugin whose hash matches draws its screen; one whose hash differs shows the one line; a skeleton shows the
 * skeleton sentence; and no plugin code runs before the bootstrap read.
 */

const boardManifest = {
  id: 'board',
  title: 'Board',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['view'],
  actions: { routes: [{ key: 'GET /v1/board', minimum: 'authenticated', caller: 'any', audit: 'skip' }] },
  ui: { screens: [{ id: 'board', path: 'board', nav: { label: 'Board', order: 1 } }] },
} as unknown as Manifest;

let built = 0;
const boardApp = implementApp(boardManifest, {
  build: ({ client }) => {
    built += 1;
    return {
      screens: {
        board: () => {
          void client;
          return <p data-testid="board">The board screen</p>;
        },
      },
    };
  },
});

// Settings › Updates: its own page, and the one that must still offer an update when only its contract differs.
const updatesManifest = {
  id: 'updates',
  title: 'Updates',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['view'],
  actions: {
    routes: ['GET /v1/update-door', 'POST /v1/update-door'].map(key => ({
      key,
      minimum: 'authenticated',
      caller: 'any',
      audit: 'skip',
    })),
  },
  ui: { settings: [{ id: 'updates', label: 'Updates', order: 60 }] },
} as unknown as Manifest;
const updatesApp = implementApp(updatesManifest, {
  build: () => ({ screens: {}, settings: { updates: () => <p data-testid="updates-page">The updates page</p> } }),
});

const agendaManifest = {
  id: 'agenda',
  title: 'Agenda',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['view'],
  ui: { screens: [{ id: 'agenda', path: 'agenda', nav: { label: 'Inbox', order: 1 } }] },
} as unknown as Manifest;

const usageManifest = {
  id: 'usage',
  title: 'Usage',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['view'],
  ui: { screens: [{ id: 'insights', path: 'insights' }] },
} as unknown as Manifest;

const multiManifest = {
  id: 'multi',
  title: 'Multi',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['view'],
  ui: {
    settings: [
      { id: 'first', label: 'First tab', order: 30 },
      { id: 'second', label: 'Second tab', order: 31 },
      { id: 'third', label: 'Third tab', order: 32 },
    ],
  },
} as unknown as Manifest;

const multiApp = implementApp(multiManifest, {
  build: () => ({
    screens: {},
    settings: {
      first: () => <p data-testid="tab">The first tab</p>,
      second: () => <p data-testid="tab">The second tab</p>,
      third: () => <p data-testid="tab">The third tab</p>,
    },
  }),
});

// A plugin screen that OFFERS a slot (`form.field`), and another plugin that contributes a panel to it.
const picked: string[] = [];
const formManifest = {
  id: 'form',
  title: 'Form',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['view'],
  ui: { screens: [{ id: 'form', path: 'form' }] },
} as unknown as Manifest;
const formApp = implementApp(formManifest, {
  build: () => ({
    screens: {
      form: () => (
        <PanelSlot
          daemon="d1"
          props={{ value: 'draft', onValueChange: (next: string) => picked.push(next) }}
          slot="form.field"
        />
      ),
    },
  }),
});
const fillerManifest = {
  id: 'filler',
  title: 'Filler',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['view'],
  ui: { panels: [{ id: 'field-filler', slot: 'form.field', order: 1 }] },
} as unknown as Manifest;
const fillerApp = implementApp(fillerManifest, {
  build: () => ({
    panels: {
      'field-filler': (props: { readonly value?: string; readonly onValueChange?: (next: string) => void }) => (
        <button data-testid="filler" onClick={() => props.onValueChange?.(`${props.value ?? ''}!`)} type="button">
          {props.value}
        </button>
      ),
    },
  }),
});

// A plugin screen whose body other plugins' panels may REPLACE (`PanelReplace`): four slots, each with its own story.
const bodyManifest = {
  id: 'body',
  title: 'Body',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['view'],
  ui: { screens: [{ id: 'body', path: 'body' }] },
} as unknown as Manifest;
const bodyApp = implementApp(bodyManifest, {
  build: () => ({
    screens: {
      body: () => (
        <>
          {['host.empty', 'host.nested', 'host.throws', 'host.skeleton', 'host.blocked', 'host.broken'].map(slot => (
            <section data-testid={slot} key={slot}>
              <PanelReplace
                daemon="d1"
                fallback={<p data-testid="plain">plain words</p>}
                props={{ entry: slot }}
                slot={slot}
                subject="ferret-1"
              />
            </section>
          ))}
        </>
      ),
    },
  }),
});
const panelsOf = (id: string, ...panels: Array<[string, string, number]>): Manifest =>
  ({
    id,
    title: id,
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: ['view'],
    ui: { panels: panels.map(([panel, slot, order]) => ({ id: panel, slot, order })) },
  }) as unknown as Manifest;
type Replacer = { readonly subject?: string; readonly entry?: string; readonly fallback?: ReactNode };
const nestManifest = panelsOf('nest', ['outer', 'host.nested', 1], ['inner', 'host.nested', 2]);
const nestApp = implementApp(nestManifest, {
  build: () => ({
    panels: {
      outer: ({ subject, entry, fallback }: Replacer) => <i data-outer={`${subject}/${entry}`}>{fallback}</i>,
      inner: ({ fallback }: Replacer) => <u data-inner="">{fallback}</u>,
    },
  }),
});
const throwsManifest = panelsOf('throws', ['bad', 'host.throws', 1]);
const throwsApp = implementApp(throwsManifest, {
  build: () => ({
    panels: {
      bad: () => {
        throw new Error('this panel cannot draw');
      },
    },
  }),
});
const skeletonManifest = panelsOf('skel', ['quiet', 'host.skeleton', 1]);
const blockedManifest = panelsOf('blocked', ['gone', 'host.blocked', 1]);
const blockedApp = implementApp(blockedManifest, {
  build: () => ({ panels: { gone: () => <p data-testid="never">never drawn</p> } }),
});
const brokenManifest = panelsOf('broken', ['wrecked', 'host.broken', 1]);
const brokenApp = implementApp(brokenManifest, {
  build: () => {
    throw new Error('could not start');
  },
});

const entry = (manifest: Manifest, app: SurfaceEntry['app'], contract: string): SurfaceEntry => ({
  id: manifest.id,
  title: manifest.title,
  core: false,
  contract,
  consumes: [],
  manifest,
  ...(app === undefined ? {} : { app }),
});

const surfaces: SurfaceEntry[] = [
  ...CORE,
  entry(boardManifest, boardApp, 'h-board'),
  entry(agendaManifest, skeletonApp(agendaManifest), 'h-agenda'),
  entry(usageManifest, skeletonApp(usageManifest), 'h-usage'),
  entry(multiManifest, multiApp, 'h-multi'),
  entry(updatesManifest, updatesApp, 'h-updates'),
  entry(formManifest, formApp, 'h-form'),
  entry(fillerManifest, fillerApp, 'h-filler'),
  entry(bodyManifest, bodyApp, 'h-body'),
  entry(nestManifest, nestApp, 'h-nest'),
  entry(throwsManifest, throwsApp, 'h-throws'),
  entry(skeletonManifest, skeletonApp(skeletonManifest), 'h-skel'),
  entry(blockedManifest, blockedApp, 'h-blocked'),
  entry(brokenManifest, brokenApp, 'h-broken'),
];

const browser: ShellWindow = {
  matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  document: { documentElement: document.documentElement },
};

const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
};

/** What a computer's update door answers: a press, behind a newer version. */
const DOOR = { door: 1, can: 'press', way: 'nix', behind: true, running: false, last: null };

function setup(
  daemonContracts: Record<string, string>,
  over: {
    readonly appVersion?: string;
    readonly door?: 'press' | 'current' | 'none';
    /** This device is paired and has not unlocked: the grants read answers "unlock first". */
    readonly locked?: boolean;
  } = {},
) {
  const transport = new FakeTransport((request: TransportRequest) => {
    if (request.path === '/v1/plugins') {
      return json(
        inventoryOf(
          surfaces,
          Object.fromEntries(Object.entries(daemonContracts).map(([id, contract]) => [id, { contract }])),
        ),
      );
    }
    if (request.path === '/v1/health') return json({ protocol: 1, version: '5.0.0' });
    if (request.path === '/v1/update-door' && (over.door === 'press' || over.door === 'current'))
      return json(
        request.method === 'POST'
          ? { ...DOOR, running: true }
          : over.door === 'current'
            ? { ...DOOR, behind: false }
            : DOOR,
      );
    if (over.locked === true && request.path === '/v1/grants')
      return json({ error: 'unlock first', code: 'unlock_required' }, 401);
    return json({ error: 'none', code: 'not_found' }, 404);
  });
  const storage = memoryStore();
  const daemons = new DaemonList({ storage, now: () => 1 });
  daemons.add({ daemon: 'd1', machine: 'laptop', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
  const runtime = new ShellRuntime({
    appVersion: over.appVersion ?? '5.1.0',
    surfaces,
    daemons,
    connect: async () => transport,
  });
  return { transport, runtime, storage };
}

const go = (path: string): void => window.history.replaceState({}, '', path);
afterEach(() => go('/'));

describe('the app shell', () => {
  test('the home lists daemons grouped by machine', async () => {
    arriveAtList('/app/');
    const { runtime, storage } = setup({});
    const view = await mount(
      <App
        runtime={runtime}
        themes={new ThemePreferenceStore(storage)}
        layouts={new DeviceLayoutStore(storage)}
        browser={browser}
        scroll={new ScrollMemory(null)}
      />,
    );
    expect(view.container.querySelector('h2')?.textContent).toBe('laptop');
    expect(view.container.textContent).toContain('laptop');
    await view.unmount();
  });

  test('a matching plugin draws its screen, built only after the bootstrap read', async () => {
    go('/d/d1/board');
    built = 0;
    const { runtime, storage, transport } = setup({});
    const view = await mount(
      <App
        runtime={runtime}
        themes={new ThemePreferenceStore(storage)}
        layouts={new DeviceLayoutStore(storage)}
        browser={browser}
        scroll={new ScrollMemory(null)}
      />,
    );
    await settle();
    expect(transport.paths().slice(0, 2)).toEqual(['GET /v1/plugins', 'GET /v1/health']);
    expect(view.container.querySelector('[data-testid="board"]')?.textContent).toBe('The board screen');
    expect(built).toBeGreaterThan(0);
    await view.unmount();
  });

  test('a plugin whose hash differs shows the one line and its code never starts', async () => {
    go('/d/d1/board');
    built = 0;
    const { runtime, storage } = setup({ board: 'h-board-next' });
    const view = await mount(
      <App
        runtime={runtime}
        themes={new ThemePreferenceStore(storage)}
        layouts={new DeviceLayoutStore(storage)}
        browser={browser}
        scroll={new ScrollMemory(null)}
      />,
    );
    await settle();
    expect(view.container.textContent).toContain('Update this daemon to use Board: run fy update on that computer.');
    expect(view.container.textContent).not.toContain('`');
    expect(built).toBe(0);
    await view.unmount();
  });

  describe('Settings › Updates on a computer older than this app, when only the contract of Updates differs', () => {
    const open = async (daemonContracts: Record<string, string>, over: Parameters<typeof setup>[1] = {}) => {
      const { runtime, storage, transport } = setup(daemonContracts, over);
      const view = await mount(
        <App
          runtime={runtime}
          themes={new ThemePreferenceStore(storage)}
          layouts={new DeviceLayoutStore(storage)}
          browser={browser}
          scroll={new ScrollMemory(null)}
        />,
      );
      await settle();
      return { view, transport };
    };
    const button = (root: HTMLElement) =>
      [...root.querySelectorAll('button')].find(candidate => candidate.textContent === 'Update now');

    test('the computer is behind: the sentence and the button are there, and one press calls the door once', async () => {
      go('/d/d1/settings/updates');
      const { view, transport } = await open({ updates: 'h-updates-next' }, { door: 'press' });
      expect(view.container.textContent).toContain('This computer runs an older version than this app.');
      expect(view.container.querySelector('[data-testid="updates-page"]')).toBeNull();
      const press = button(view.container);
      expect(press).toBeDefined();
      await interact(() => press?.click());
      await settle();
      expect(transport.paths().filter(path => path === 'POST /v1/update-door')).toHaveLength(1);
      await view.unmount();
    });

    test('the app is the older side: it says to reload, and shows no button and asks no door', async () => {
      go('/d/d1/settings/updates');
      const { view, transport } = await open({ updates: 'h-updates-next' }, { appVersion: '4.9.0', door: 'press' });
      expect(view.container.textContent).toContain('Reload the app to use Updates.');
      expect(button(view.container)).toBeUndefined();
      expect(view.container.querySelector('[data-updates-behind]')).toBeNull();
      expect(transport.paths().filter(path => path.endsWith('/v1/update-door'))).toEqual([]);
      await view.unmount();
    });

    test('another plugin is blocked: its own line, and no button', async () => {
      go('/d/d1/board');
      const { view } = await open({ board: 'h-board-next' }, { door: 'press' });
      expect(view.container.textContent).toContain('Update this daemon to use Board');
      expect(view.container.querySelector('[data-updates-behind]')).toBeNull();
      expect(button(view.container)).toBeUndefined();
      await view.unmount();
    });

    describe('on a locked browser, the page keeps its lock and only the door is given', () => {
      test('locked and behind: the button is under the lock, and one press is one POST of the door and no other route of Updates', async () => {
        go('/d/d1/settings/updates');
        const { view, transport } = await open({}, { door: 'press', locked: true });
        const press = button(view.container);
        expect(press).toBeDefined();
        await interact(() => press?.click());
        await settle();
        const updates = transport.paths().filter(path => path.includes('update'));
        expect(updates.filter(path => path === 'POST /v1/update-door')).toHaveLength(1);
        expect(updates.filter(path => path !== 'POST /v1/update-door' && path !== 'GET /v1/update-door')).toEqual([]);
        await view.unmount();
      });

      test('locked and up to date: nothing is added, no button and no command', async () => {
        go('/d/d1/settings/updates');
        const { view } = await open({}, { door: 'current', locked: true });
        expect(button(view.container)).toBeUndefined();
        expect(view.container.querySelector('[data-updates-locked]')).toBeNull();
        expect(view.container.querySelector('[data-updates-behind-command]')).toBeNull();
        await view.unmount();
      });

      test('another plugin’s locked page is unchanged: no button, and the door is not asked', async () => {
        go('/d/d1/board');
        const { view, transport } = await open({}, { door: 'press', locked: true });
        expect(button(view.container)).toBeUndefined();
        expect(transport.paths().filter(path => path.endsWith('/v1/update-door'))).toEqual([]);
        await view.unmount();
      });
    });

    test('the computer has no door (a 404): the command, to copy, and no button', async () => {
      go('/d/d1/settings/updates');
      const { view } = await open({ updates: 'h-updates-next' }, { door: 'none' });
      expect(view.container.textContent).toContain('This computer runs an older version than this app.');
      expect(view.container.querySelector('[data-updates-behind-command] code')?.textContent).toBe('fy update');
      expect(button(view.container)).toBeUndefined();
      await view.unmount();
    });
  });

  test('a skeleton plugin shows the skeleton sentence', async () => {
    go('/d/d1/agenda');
    const { runtime, storage } = setup({});
    const view = await mount(
      <App
        runtime={runtime}
        themes={new ThemePreferenceStore(storage)}
        layouts={new DeviceLayoutStore(storage)}
        browser={browser}
        scroll={new ScrollMemory(null)}
      />,
    );
    await settle();
    expect(view.container.textContent).toContain('Agenda is not built yet in this version of Ferretry.');
    await view.unmount();
  });

  test('a core hash mismatch is the one full-screen sentence', async () => {
    go('/d/d1/board');
    const { runtime, storage } = setup({ gate: 'h-gate-next' });
    const view = await mount(
      <App
        runtime={runtime}
        themes={new ThemePreferenceStore(storage)}
        layouts={new DeviceLayoutStore(storage)}
        browser={browser}
        scroll={new ScrollMemory(null)}
      />,
    );
    await settle();
    expect(view.container.querySelector('h1')?.textContent).toBe('Update laptop to keep using it');
    await view.unmount();
  });

  test('a plugin that declares several settings tabs draws each one at its own address', async () => {
    const drawn: Record<string, string> = {};
    for (const [path, want] of [
      ['/d/d1/settings/multi', 'The first tab'],
      ['/d/d1/settings/multi/first', 'The first tab'],
      ['/d/d1/settings/multi/second', 'The second tab'],
      ['/d/d1/settings/multi/third', 'The third tab'],
      // Row 60: a bare tab id names that tab (v4's settings/<tab> addresses), whichever plugin owns it.
      ['/d/d1/settings/second', 'The second tab'],
      ['/d/d1/settings/third', 'The third tab'],
    ] as const) {
      go(path);
      const { runtime, storage } = setup({});
      const view = await mount(
        <App
          runtime={runtime}
          themes={new ThemePreferenceStore(storage)}
          layouts={new DeviceLayoutStore(storage)}
          browser={browser}
          scroll={new ScrollMemory(null)}
        />,
      );
      await settle();
      drawn[path] = view.container.querySelector('[data-testid="tab"]')?.textContent ?? '(nothing)';
      expect(drawn[path]).toBe(want);
      // (The shell's own pages, Look and feel and This device, sit first in the list; only the plugin tabs are meant here.)
      const links = [...view.container.querySelectorAll('nav[aria-label="Plugin settings"] .fy-tab-group a')];
      // (Updates has a tab of its own in this scene, for the rows of a computer older than the app; it is not this test's subject.)
      const hrefs = links.map(link => link.getAttribute('href')).filter(href => href !== '/d/d1/settings/updates');
      expect(hrefs).toEqual([
        '/d/d1/settings/appearance',
        '/d/d1/settings/device',
        '/d/d1/settings/multi/first',
        '/d/d1/settings/multi/second',
        '/d/d1/settings/multi/third',
      ]);
      await view.unmount();
    }
  });

  test('a settings address nothing answers to says so, and never opens the first tab in its place', async () => {
    go('/d/d1/settings/nonesuch');
    const { runtime, storage } = setup({});
    const view = await mount(
      <App
        runtime={runtime}
        themes={new ThemePreferenceStore(storage)}
        layouts={new DeviceLayoutStore(storage)}
        browser={browser}
        scroll={new ScrollMemory(null)}
      />,
    );
    await settle();
    expect(view.container.querySelector('[data-testid="tab"]')).toBeNull();
    expect(view.container.querySelector('main')?.textContent).toContain('There is no settings tab called "nonesuch"');
    await view.unmount();
  });

  test('a slot a plugin screen offers draws the panels others contribute, with the props the screen hands it', async () => {
    go('/d/d1/form');
    picked.length = 0;
    const { runtime, storage } = setup({});
    const view = await mount(
      <App
        runtime={runtime}
        themes={new ThemePreferenceStore(storage)}
        layouts={new DeviceLayoutStore(storage)}
        browser={browser}
        scroll={new ScrollMemory(null)}
      />,
    );
    await settle();
    const slot = view.container.querySelector('[data-slot="form.field"]');
    expect(slot?.querySelector('[data-panel="filler.field-filler"]')).not.toBeNull();
    const button = view.container.querySelector('[data-testid="filler"]') as HTMLButtonElement | null;
    expect(button?.textContent).toBe('draft');
    await interact(() => button?.click());
    expect(picked).toEqual(['draft!']);
    await view.unmount();
  });

  test('a body the panels of a slot replace: nested in order with no wrapper, and the plain body wherever a panel cannot draw', async () => {
    go('/d/d1/body');
    // The blocked plugin's contract is not the daemon's: its panel is held back by the shell's one line.
    const { runtime, storage } = setup({ blocked: 'h-other' });
    const view = await mount(
      <App
        runtime={runtime}
        themes={new ThemePreferenceStore(storage)}
        layouts={new DeviceLayoutStore(storage)}
        browser={browser}
        scroll={new ScrollMemory(null)}
      />,
    );
    await settle();
    const section = (slot: string): Element | null => view.container.querySelector(`[data-testid="${slot}"]`);
    // No panel contributed: the host's own body, as it is.
    expect(section('host.empty')?.innerHTML).toBe('<p data-testid="plain">plain words</p>');
    // Two panels: the first outside, handed the second as its fallback, the host's body innermost; no slot or panel box.
    expect(section('host.nested')?.innerHTML).toBe(
      '<i data-outer="ferret-1/host.nested"><u data-inner=""><p data-testid="plain">plain words</p></u></i>',
    );
    // A panel that throws, one that is only a skeleton, a blocked one and one that never started: the plain body each time.
    for (const slot of ['host.throws', 'host.skeleton', 'host.blocked', 'host.broken']) {
      expect(section(slot)?.innerHTML).toBe('<p data-testid="plain">plain words</p>');
    }
    expect(view.container.querySelector('.fy-shell-line')).toBeNull();
    expect(view.container.querySelector('[data-testid="never"]')).toBeNull();
    await view.unmount();
  });

  test('the layout places the nav and publishes the theme on the root', async () => {
    go('/d/d1/board');
    const { runtime, storage } = setup({});
    const themes = new ThemePreferenceStore(storage);
    themes.setStyle('mission');
    const view = await mount(
      <App
        runtime={runtime}
        themes={themes}
        layouts={new DeviceLayoutStore(storage)}
        browser={browser}
        scroll={new ScrollMemory(null)}
      />,
    );
    await settle();
    const nav = view.container.querySelector('nav[data-slot="nav"]');
    expect(nav?.className).toContain('fy-nav--dock');
    expect([...(nav?.querySelectorAll('a') ?? [])].map(a => a.getAttribute('href'))).toContain('/d/d1/agenda');
    expect(document.documentElement.dataset.theme).toBe('mission-light');
    await view.unmount();
  });
});
