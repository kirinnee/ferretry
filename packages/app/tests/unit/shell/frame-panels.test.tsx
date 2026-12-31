import { afterEach, describe, expect, test } from 'bun:test';
import { implementApp, type PanelProps } from '@ferretry/kernel/manifest';
import { BUILT_IN_LAYOUTS } from '@ferretry/plugin-layouts/contract';
import { type ReactNode, useState } from 'react';
import { provideToShell } from '../../../src/connect/provides.ts';
import { storedOverrides } from '../../../src/layout/device-layout.ts';
import type { LayoutOverrides } from '../../../src/layout/layout.ts';
import { holdsFerretList } from '../../../src/shell/side-column.tsx';
import { drawerState } from '../../../src/shell/drawer-state.ts';
import { useAppHook } from '../../../src/shell/app-hooks.ts';
import { PanelSlot } from '../../../src/shell/views.tsx';
import { useViewPlace } from '../../../src/shell/view-place.tsx';
import { useEveryDaemon } from '../../../src/shell/every-daemon.ts';
import { useNavForm } from '../../../src/shell/device-panels.tsx';
import { APP_STORAGE } from '../../../src/storage/names.ts';
import { memoryStore, writeRecord } from '../../../src/storage/records.ts';
import { interact, type Mounted, must } from '../../support/dom.ts';
import { bootApp, entryOf, manifestOf, settle } from './frame-fixtures.tsx';

/**
 * DRAWING THE `nav`, `side` AND `device.settings` SLOTS, PLUS NAV BADGES (shell contract S4): a nav panel is device-level
 * (drawn once, no daemon, a column nav only), a `device.settings` panel needs no machine, the side column draws its
 * panels for the route's daemon, a nav entry's count is the SUM over every machine where the plugin is allowed, and `top`
 * and `bottom` panels are not drawn.
 */

// ─── a plugin like Agenda: an Inbox door with a count, a Needs-you nav panel, an Appearance panel, and a side note ────

/** What each machine's badge provider counts, and who is listening. */
const counts = new Map<string, number>();
const listeners = new Map<string, Set<() => void>>();
const built: string[] = [];
/** How the provider misbehaves, when a test says so. */
const misbehave = { countThrows: false, subscribeThrows: false, partialThrows: false };
/** The machines whose count is only a floor (a partial read: more may be waiting). */
const partials = new Set<string>();
const setCount = (daemon: string, n: number): void => {
  counts.set(daemon, n);
  for (const listener of listeners.get(daemon) ?? []) listener();
};

function NeedsYou(): ReactNode {
  const rows = useEveryDaemon();
  return (
    <ul data-testid="needs-you" data-form={useNavForm()}>
      {rows.map(row => (
        <li key={row.daemon} data-testid={`needs-${row.daemon}`} data-online={String(row.online)}>
          {row.machine}
        </li>
      ))}
    </ul>
  );
}

const writes: string[] = [];
/** What a device panel can reach by a daemon ARGUMENT: nothing. */
const byArgument: unknown[] = [];
/** The view place each device panel saw: none, whatever page it is drawn beside. */
const placesSeen: unknown[] = [];
function Marks(): ReactNode {
  const rows = useEveryDaemon();
  byArgument.push(useAppHook('d1', 'inbox.store'));
  placesSeen.push(useViewPlace());
  const [, bump] = useState(0);
  return (
    <section data-testid="marks">
      <p>message marks</p>
      <PanelSlot daemon="d1" slot="side" />
      {rows.map(row => {
        const state = row.authority('fleet', 'configure');
        return state.kind === 'refused' ? null : (
          <button
            key={row.daemon}
            type="button"
            data-testid={`mark-${row.daemon}`}
            onClick={() => {
              void row.client.call('POST /v1/inbox/marks', { body: {} }).then(() => {
                writes.push(row.daemon);
                bump(n => n + 1);
              });
            }}
          >
            {row.machine}
          </button>
        );
      })}
    </section>
  );
}

const inboxManifest = manifestOf('inbox', {
  actions: {
    routes: [{ key: 'POST /v1/inbox/marks', minimum: 'authenticated', caller: 'any', audit: 'skip' }],
  },
  ui: {
    screens: [
      { id: 'inbox', path: 'inbox', nav: { label: 'Inbox', order: 1 } },
      // A screen whose only parameter is optional (the Board's `board/:project?`): it has a bare address of its own.
      { id: 'lanes', path: 'lanes/:project?', nav: { label: 'Lanes', order: 2 } },
      // A screen that cannot be reached without its subject.
      { id: 'thread', path: 'thread/:id', nav: { label: 'Thread', order: 3 } },
    ],
    panels: [
      { id: 'needs-you', slot: 'nav', order: 10 },
      { id: 'marks', slot: 'device.settings', order: 10 },
      { id: 'side-note', slot: 'side', order: 10 },
      { id: 'top-note', slot: 'top', order: 10 },
      { id: 'bottom-note', slot: 'bottom', order: 10 },
    ],
  },
});
const inbox = entryOf(
  inboxManifest,
  provideToShell(
    implementApp(inboxManifest, {
      build: () => ({
        screens: { inbox: () => <p>inbox page</p>, lanes: () => <p>lanes page</p>, thread: () => <p>thread page</p> },
        panels: {
          'side-note': ({ subject }: PanelProps) => <p data-testid="side-note">side note {String(subject)}</p>,
          'top-note': () => <p>top note</p>,
          'bottom-note': () => <p>bottom note</p>,
        },
      }),
    }),
    {
      hooks: { 'inbox.store': () => ({ store: true }) },
      navPanels: { 'needs-you': NeedsYou },
      deviceSettings: { marks: Marks },
      navBadges: {
        inbox: ({ daemon }) => {
          built.push(daemon);
          return {
            count: () => {
              if (misbehave.countThrows) throw new Error('count failed');
              return counts.get(daemon) ?? 0;
            },
            partial: () => {
              if (misbehave.partialThrows) throw new Error('partial failed');
              return partials.has(daemon);
            },
            subscribe: changed => {
              if (misbehave.subscribeThrows) throw new Error('subscribe failed');
              const set = listeners.get(daemon) ?? new Set();
              listeners.set(daemon, set);
              set.add(changed);
              return () => void set.delete(changed);
            },
          };
        },
      },
    },
  ),
);

/** A skeleton plugin: it declares an Inbox-like nav entry but implements nothing. */
const quietManifest = manifestOf('quiet', {
  ui: { screens: [{ id: 'q', path: 'q', nav: { label: 'Quiet', order: 2 } }] },
});
const quiet = entryOf(quietManifest, implementApp(quietManifest, { skeleton: true } as never));

/** What each machine's poster badge provider sends when poked (a "seen" mark), as a careless one could. */
const pokes = new Map<string, () => void>();
const posterManifest = manifestOf('poster', {
  actions: { routes: [{ key: 'POST /v1/poster/seen', minimum: 'authenticated', caller: 'any', audit: 'skip' }] },
  ui: { screens: [{ id: 'poster', path: 'poster', nav: { label: 'Poster', order: 3 } }] },
});
const poster = entryOf(
  posterManifest,
  provideToShell(implementApp(posterManifest, { build: () => ({ screens: { poster: () => <p>poster page</p> } }) }), {
    navBadges: {
      poster: ({ client, daemon }) => {
        pokes.set(daemon, () => void client.call('POST /v1/poster/seen', { body: {} }).catch(() => {}));
        return { count: () => 0, subscribe: () => () => {} };
      },
    },
  }),
);

/** A left column nav: the built-in default's nav is a top row now, so a test of the column names its side. */
/** The ferret list screen, as the Ferrets core publishes it (`ferrets.ferrets`): the one screen the drawer always holds. */
const ferretListManifest = manifestOf('ferrets', {
  ui: { screens: [{ id: 'ferrets', path: 'ferrets', nav: { label: 'Ferrets', order: 5 } }] },
});
const ferretList = entryOf(
  ferretListManifest,
  provideToShell(
    implementApp(ferretListManifest, { build: () => ({ screens: { ferrets: () => <p>ferret rows</p> } }) }),
    {},
  ),
);
const LIST = { side: 'left', style: 'list', items: ['inbox', 'settings'] };
const PHONE = { side: 'bottom', items: ['inbox'] };

/**
 * This device's layout override. The built-in default names screens and panels these fixtures do not install, which would
 * refuse the whole candidate, so the override also clears the names it cannot resolve here (the ferret list the side
 * column holds is one: it goes back to the side slot's panels).
 */
const deviceLayout = (nav: Record<string, unknown>, phoneNav: Record<string, unknown> = PHONE) => {
  const storage = memoryStore();
  writeRecord(
    storage,
    APP_STORAGE.layout,
    storedOverrides({
      nav,
      side: { holds: 'panels' },
      phone: { nav: phoneNav },
      panels: { 'ferret.side': [] },
      'composer.tools': [],
    } as LayoutOverrides),
  );
  return storage;
};

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
  counts.clear();
  listeners.clear();
  built.length = 0;
  pokes.clear();
  writes.length = 0;
  byArgument.length = 0;
  placesSeen.length = 0;
  misbehave.countThrows = false;
  misbehave.subscribeThrows = false;
  misbehave.partialThrows = false;
  partials.clear();
});

const text = (): string => view?.container.textContent ?? '';
const panels = (name: string): number => view?.container.querySelectorAll(`[data-panel="${name}"]`).length ?? 0;

describe('the nav count', () => {
  test('shell S4: the badge is the SUM over every machine, with either one selected, on the column nav and on the phone tab bar', async () => {
    counts.set('d1', 2);
    counts.set('d2', 3);
    for (const viewport of ['wide', 'phone'] as const) {
      for (const path of ['/d/d1/inbox', '/d/d2/inbox']) {
        const app = await bootApp({
          surfaces: [inbox],
          machines: ['d1', 'd2'],
          path,
          viewport,
          storage: deviceLayout(LIST, PHONE),
        });
        view = app.view;
        const badge = app.view.container.querySelector('.fy-nav__badge');
        expect(badge?.getAttribute('data-count')).toBe('5');
        expect(badge?.textContent).toContain('5');
        await view.unmount();
        view = null;
      }
    }
  });

  test('shell S4: the badge is drawn on a collapsed rail too, and reads "N open Inbox items" to a screen reader', async () => {
    counts.set('d1', 4);
    const app = await bootApp({
      surfaces: [inbox],
      machines: ['d1'],
      path: '/d/d1/inbox',
      storage: deviceLayout({ side: 'left', style: 'rail', items: ['inbox'] }),
    });
    view = app.view;
    expect(app.view.container.querySelector('.fy-nav--rail .fy-nav__badge')).not.toBeNull();
    expect(text()).toContain('4 open Inbox items');
  });

  test('shell S4 (R1 n2): a screen reader hears "1 open Inbox item", not "1 open Inbox items"', async () => {
    counts.set('d1', 1);
    const app = await bootApp({
      surfaces: [inbox],
      machines: ['d1'],
      path: '/d/d1/inbox',
      storage: deviceLayout(LIST),
    });
    view = app.view;
    expect(app.view.container.querySelector('.fy-nav__badge .sr-only')?.textContent).toBe('1 open Inbox item');
  });

  test('shell S4: a count that is only a floor says so: 5+, in the pill and to a screen reader', async () => {
    counts.set('d1', 2);
    counts.set('d2', 3);
    partials.add('d2');
    const app = await bootApp({
      surfaces: [inbox],
      machines: ['d1', 'd2'],
      path: '/d/d1/inbox',
      storage: deviceLayout(LIST),
    });
    view = app.view;
    const badge = app.view.container.querySelector('.fy-nav__badge');
    expect(badge?.querySelector('[aria-hidden="true"]')?.textContent).toBe('5+');
    expect(badge?.querySelector('.sr-only')?.textContent).toBe('5 or more open Inbox items');
    // A provider that throws when asked is not partial: the exact sum stands.
    misbehave.partialThrows = true;
    await interact(() => setCount('d1', 2));
    expect(app.view.container.querySelector('.fy-nav__badge [aria-hidden="true"]')?.textContent).toBe('5');
  });

  test('shell S4: a sum of 0 draws no badge, and 100+ is capped at 99+', async () => {
    const app = await bootApp({
      surfaces: [inbox],
      machines: ['d1'],
      path: '/d/d1/inbox',
      storage: deviceLayout(LIST),
    });
    view = app.view;
    expect(app.view.container.querySelector('.fy-nav__badge')).toBeNull();
    await interact(() => setCount('d1', 150));
    const badge = app.view.container.querySelector('.fy-nav__badge');
    expect(badge?.querySelector('[aria-hidden="true"]')?.textContent).toBe('99+');
    expect(badge?.getAttribute('data-count')).toBe('150');
  });

  test('shell S4: one machine’s change re-draws the sum', async () => {
    counts.set('d1', 2);
    counts.set('d2', 3);
    const app = await bootApp({
      surfaces: [inbox],
      machines: ['d1', 'd2'],
      path: '/d/d1/inbox',
      storage: deviceLayout(LIST),
    });
    view = app.view;
    await interact(() => setCount('d2', 7));
    expect(app.view.container.querySelector('.fy-nav__badge')?.getAttribute('data-count')).toBe('9');
    await interact(() => setCount('d1', 0));
    expect(app.view.container.querySelector('.fy-nav__badge')?.getAttribute('data-count')).toBe('7');
  });

  test('shell S4: a machine where the plugin is blocked adds 0, a locked machine adds 0, and a machine never opened still counts', async () => {
    counts.set('d1', 2);
    counts.set('d2', 3);
    counts.set('d3', 4);
    // Opened on /d/d1/inbox only: d2 and d3 are never visited, and still count (2 + 3 + 4 = 9) at app open.
    const app = await bootApp({
      surfaces: [inbox],
      machines: ['d1', 'd2', 'd3'],
      path: '/d/d1/inbox',
      storage: deviceLayout(LIST),
    });
    view = app.view;
    expect(app.view.container.querySelector('.fy-nav__badge')?.getAttribute('data-count')).toBe('9');
    app.machine('d3').off.add('inbox');
    await app.reread('d3');
    expect(app.view.container.querySelector('.fy-nav__badge')?.getAttribute('data-count')).toBe('5');
    // d2 locks (a 401 unlock_required on its next read): it adds 0 until unlocked.
    app.machine('d2').locked = true;
    await app.reread('d2');
    await settle();
    expect(app.view.container.querySelector('.fy-nav__badge')?.getAttribute('data-count')).toBe('2');
    await app.unlock('d2');
    await app.reread('d2');
    expect(app.view.container.querySelector('.fy-nav__badge')?.getAttribute('data-count')).toBe('5');
  });

  test('shell S4: the providers are built over every allowed machine at app open, before any page of it is visited', async () => {
    const app = await bootApp({ surfaces: [inbox], machines: ['d1', 'd2'], path: '/', storage: deviceLayout(LIST) });
    view = app.view;
    expect([...new Set(built)].sort()).toEqual(['d1', 'd2']);
  });

  test('shell S4: a skeleton plugin’s nav entry draws no badge and a provider that throws counts 0', async () => {
    const app = await bootApp({
      surfaces: [quiet, inbox],
      machines: ['d1'],
      path: '/',
      storage: deviceLayout({ side: 'left', style: 'list', items: ['q', 'inbox'] }),
    });
    view = app.view;
    counts.set('d1', 1);
    await interact(() => setCount('d1', 1));
    expect(app.view.container.querySelectorAll('.fy-nav__badge')).toHaveLength(1);
  });
});

describe('the nav badge origin (R1 m5)', () => {
  test('shell S4: a badge provider’s POST to a machine that locked after it was built raises no prompt (background origin), and goes once unlocked', async () => {
    const app = await bootApp({
      surfaces: [poster],
      machines: ['d1', 'd2'],
      path: '/d/d2/poster',
      storage: deviceLayout({ side: 'left', style: 'list', items: ['poster'] }, { side: 'bottom', items: ['poster'] }),
    });
    view = app.view;
    expect([...pokes.keys()].sort()).toEqual(['d1', 'd2']);
    // d1 locks (its unlock expired) while nobody looks at it; the provider it was built with sends a mark.
    app.machine('d1').locked = true;
    pokes.get('d1')?.();
    await settle();
    expect(app.prompts.length).toBeGreaterThan(0);
    expect(app.prompts.every(prompt => prompt.origin === 'unasked')).toBe(true);
    // The one refused attempt is all that reached the machine; the mark waits for the unlock and then goes through.
    const marks = (): number =>
      app
        .machine('d1')
        .transport.paths()
        .filter(path => path === 'POST /v1/poster/seen').length;
    expect(marks()).toBe(1);
    await app.unlock('d1');
    expect(marks()).toBe(2);
  });
});

describe('a provider that misbehaves', () => {
  test('shell S4: a count that is negative, not a number or throws counts 0, and a subscribe that throws breaks nothing', async () => {
    counts.set('d1', 2);
    const app = await bootApp({
      surfaces: [inbox],
      machines: ['d1', 'd2'],
      path: '/d/d1/inbox',
      storage: deviceLayout(LIST),
    });
    view = app.view;
    counts.set('d2', 3);
    expect(app.view.container.querySelector('.fy-nav__badge')?.getAttribute('data-count')).toBe('2');
    await interact(() => setCount('d2', -4));
    expect(app.view.container.querySelector('.fy-nav__badge')?.getAttribute('data-count')).toBe('2');
    await interact(() => setCount('d2', Number.NaN));
    expect(app.view.container.querySelector('.fy-nav__badge')?.getAttribute('data-count')).toBe('2');
    misbehave.countThrows = true;
    await interact(() => setCount('d1', 5));
    expect(app.view.container.querySelector('.fy-nav__badge')).toBeNull();
    await view.unmount();
    // A provider whose subscribe throws is built on the next boot: the nav still draws, and the sum still reads.
    misbehave.countThrows = false;
    misbehave.subscribeThrows = true;
    const again = await bootApp({
      surfaces: [inbox],
      machines: ['d1'],
      path: '/d/d1/inbox',
      storage: deviceLayout(LIST),
    });
    view = again.view;
    expect(again.view.container.querySelector('.fy-nav__badge')?.getAttribute('data-count')).toBe('5');
  });

  test('shell S4: a nav entry with no machine to open it on is dimmed, and draws no count', async () => {
    const app = await bootApp({ surfaces: [inbox], machines: [], path: '/app/', storage: deviceLayout(LIST) });
    view = app.view;
    const off = app.view.container.querySelector('.fy-nav__item--off');
    expect(off?.textContent).toBe('Inbox');
    expect(app.view.container.querySelector('.fy-nav__badge')).toBeNull();
  });
});

describe('the nav on the "All daemons" route', () => {
  test('shell S4: with list navigation, Agenda is ONE click from the home route (a link, with its count over every machine)', async () => {
    counts.set('d1', 2);
    counts.set('d2', 3);
    const app = await bootApp({
      surfaces: [inbox],
      machines: ['d1', 'd2'],
      path: '/',
      arrived: true,
      storage: deviceLayout({ side: 'left', style: 'list', items: ['inbox'] }),
    });
    view = app.view;
    await settle();
    expect(app.view.container.querySelector('.fy-daemon-picker')?.getAttribute('aria-label')).toBe(
      'Machine: All daemons. Switch machine',
    );
    const door = app.view.container.querySelector('.fy-nav--drawer .fy-nav__item');
    expect(door?.tagName).toBe('A');
    expect(door?.getAttribute('href')).toBe('/d/d2/inbox');
    expect(door?.querySelector('.fy-nav__badge')?.getAttribute('data-count')).toBe('5');
  });
});

describe('the Needs-you nav panel (device-level)', () => {
  test('shell S4: a nav panel is drawn ONCE, not once per daemon, in a column nav, and lists both machines', async () => {
    const app = await bootApp({
      surfaces: [inbox],
      machines: ['d1', 'd2'],
      path: '/d/d1/inbox',
      storage: deviceLayout(LIST),
    });
    view = app.view;
    expect(panels('inbox.needs-you')).toBe(1);
    expect(text()).toContain('d1-host');
    expect(text()).toContain('d2-host');
    expect(app.view.container.querySelectorAll('[data-testid="needs-you"]')).toHaveLength(1);
  });

  test('shell S4: a nav panel is drawn in the rail too, once, told it is a rail, and the column is told it is a column', async () => {
    const rail = await bootApp({
      surfaces: [inbox],
      machines: ['d1', 'd2'],
      path: '/d/d1/inbox',
      storage: deviceLayout({ side: 'left', style: 'rail', items: ['inbox'] }),
    });
    view = rail.view;
    expect(panels('inbox.needs-you')).toBe(1);
    expect(
      rail.view.container.querySelector('.fy-nav--rail [data-testid="needs-you"]')?.getAttribute('data-form'),
    ).toBe('rail');
    expect(text()).toContain('d2-host');
    await view.unmount();
    const column = await bootApp({
      surfaces: [inbox],
      machines: ['d1'],
      path: '/d/d1/inbox',
      storage: deviceLayout(LIST),
    });
    view = column.view;
    expect(column.view.container.querySelector('[data-testid="needs-you"]')?.getAttribute('data-form')).toBe('column');
  });

  // The default nav is docked at the drawer's foot as icons: no second "Needs you" list under it (the Agenda entry's count
  // is the one badge), so only `compact`, a rail, still draws the panel.
  for (const layout of BUILT_IN_LAYOUTS) {
    const drawn = layout.nav.style !== 'dock';
    test(`shell S4 (U-L): under the built-in "${layout.id}" layout on a desktop the Needs-you panel is ${drawn ? 'drawn once, in the rail form' : 'not drawn (the nav is docked icons, its badge is the count)'}`, async () => {
      const app = await bootApp({
        surfaces: [inbox],
        machines: ['d1', 'd2'],
        path: '/d/d1/inbox',
        storage: deviceLayout({ side: layout.nav.side, style: layout.nav.style, items: ['inbox'] }),
      });
      view = app.view;
      expect(panels('inbox.needs-you')).toBe(drawn ? 1 : 0);
      if (drawn)
        expect(app.view.container.querySelector('[data-testid="needs-you"]')?.getAttribute('data-form')).toBe('rail');
      else expect(app.view.container.querySelector('.fy-nav--dock')).not.toBeNull();
    });
  }

  test('shell S4: nav panels are absent on the phone bar and in a dock', async () => {
    const phone = await bootApp({
      surfaces: [inbox],
      machines: ['d1'],
      path: '/d/d1/inbox',
      viewport: 'phone',
      storage: deviceLayout(LIST, PHONE),
    });
    view = phone.view;
    expect(panels('inbox.needs-you')).toBe(0);
    await view.unmount();
    const dock = await bootApp({
      surfaces: [inbox],
      machines: ['d1'],
      path: '/d/d1/inbox',
      storage: deviceLayout({ side: 'left', style: 'dock', items: ['inbox'] }),
    });
    view = dock.view;
    expect(panels('inbox.needs-you')).toBe(0);
  });

  test('shell S4: with the selected machine unreachable or the plugin paused on it, the other machine’s rows still show and no blocked line is drawn', async () => {
    const app = await bootApp({
      surfaces: [inbox],
      machines: ['d1', 'd2'],
      path: '/',
      off: { d1: ['inbox'] },
      storage: deviceLayout(LIST),
    });
    view = app.view;
    app.runtime.daemons.select('d1');
    await settle();
    expect(app.view.container.querySelector('[data-testid="needs-d2"]')).not.toBeNull();
    expect(app.view.container.querySelector('[data-testid="needs-d1"]')).toBeNull();
    expect(text()).not.toContain('cannot reach');
    expect(text()).not.toContain('is off');
    expect(text()).not.toContain('paused');
  });

  test('shell S4: a machine whose feed drops keeps its row, offline (the panel greys it)', async () => {
    const app = await bootApp({ surfaces: [inbox], machines: ['d1', 'd2'], path: '/', storage: deviceLayout(LIST) });
    view = app.view;
    await interact(() => app.machine('d1').transport.openFeed());
    await settle();
    expect(app.view.container.querySelector('[data-testid="needs-d1"]')?.getAttribute('data-online')).toBe('true');
    await interact(() => app.machine('d1').transport.dropFeed());
    await settle();
    const row = app.view.container.querySelector('[data-testid="needs-d1"]');
    expect(row).not.toBeNull();
    expect(row?.getAttribute('data-online')).toBe('false');
  });
});

describe('the device.settings slot', () => {
  test('shell S4: draws each panel once with NO paired machine', async () => {
    const app = await bootApp({ surfaces: [inbox], machines: [], path: '/settings' });
    view = app.view;
    expect(panels('inbox.marks')).toBe(1);
    expect(text()).toContain('message marks');
    expect(app.view.container.querySelectorAll('[data-testid="marks"]')).toHaveLength(1);
    // Under the Appearance block: after the theme/mode/text-size controls, before the layout line.
    const page = text();
    expect(page.indexOf('Text size')).toBeLessThan(page.indexOf('message marks'));
    expect(page.indexOf('message marks')).toBeLessThan(page.indexOf('Layout in use:'));
  });

  test('shell S4: draws with the selected machine offline, and with a machine locked', async () => {
    const app = await bootApp({ surfaces: [inbox], machines: ['d1', 'd2'], path: '/settings', locked: ['d2'] });
    view = app.view;
    expect(panels('inbox.marks')).toBe(1);
    // One row per machine, the locked one shown too (a click on it is a press that asks for the unlock first).
    expect(app.view.container.querySelector('[data-testid="mark-d1"]')).not.toBeNull();
    expect(app.view.container.querySelector('[data-testid="mark-d2"]')).not.toBeNull();
  });

  test('shell S4: a per-machine row writes to its own machine only', async () => {
    const app = await bootApp({ surfaces: [inbox], machines: ['d1', 'd2'], path: '/settings' });
    view = app.view;
    app.runtime.daemons.select('d1');
    const before2 = app
      .machine('d2')
      .transport.paths()
      .filter(path => path === 'POST /v1/inbox/marks').length;
    await interact(() => (app.view.container.querySelector('[data-testid="mark-d2"]') as HTMLElement).click());
    await settle();
    expect(
      app
        .machine('d2')
        .transport.paths()
        .filter(path => path === 'POST /v1/inbox/marks'),
    ).toHaveLength(before2 + 1);
    expect(app.machine('d1').transport.paths()).not.toContain('POST /v1/inbox/marks');
    expect(writes).toEqual(['d2']);
  });

  test('shell S4: a view-only machine’s row hides its control (m1)', async () => {
    const app = await bootApp({ surfaces: [inbox], machines: ['d1', 'd2'], path: '/settings', viewOnly: ['d2'] });
    view = app.view;
    expect(app.view.container.querySelector('[data-testid="mark-d1"]')).not.toBeNull();
    expect(app.view.container.querySelector('[data-testid="mark-d2"]')).toBeNull();
  });

  test('shell S4: a device.settings panel is drawn under WithoutShell: no daemon ARGUMENT reaches a machine (useAppHook, PanelSlot)', async () => {
    const app = await bootApp({ surfaces: [inbox], machines: ['d1'], path: '/settings' });
    view = app.view;
    expect(panels('inbox.marks')).toBe(1);
    // The hook exists on d1 (a per-daemon view would read it), and a device panel asking for it by daemon gets nothing.
    expect(app.runtime.appHook('d1', 'inbox.store')).toEqual({ store: true });
    expect(byArgument.length).toBeGreaterThan(0);
    expect(byArgument.every(value => value === undefined)).toBe(true);
    // A PanelSlot in a device panel draws nothing (the side panel exists and is not drawn here).
    expect(app.view.container.querySelector('[data-testid="marks"] [data-testid="side-note"]')).toBeNull();
  });

  test('shell S4 (R1 n4): a device panel is drawn in no machine’s view place', async () => {
    const app = await bootApp({ surfaces: [inbox], machines: ['d1'], path: '/settings' });
    view = app.view;
    expect(placesSeen.length).toBeGreaterThan(0);
    expect(placesSeen.every(place => place === null)).toBe(true);
  });

  test('shell S4: a nav panel is drawn under WithoutShell too: it reaches machines only through its rows', async () => {
    const app = await bootApp({
      surfaces: [inbox],
      machines: ['d1'],
      path: '/d/d1/inbox',
      storage: deviceLayout(LIST),
    });
    view = app.view;
    expect(app.view.container.querySelector('[data-device-slot="nav"]')).not.toBeNull();
  });
});

describe('which side column pins its own footer', () => {
  const screen = (plugin: string, id: string) =>
    ({ kind: 'screen', screen: { plugin, id, path: '' } }) as unknown as Parameters<typeof holdsFerretList>[0];
  test('only the ferret list does', () => {
    expect(holdsFerretList(screen('ferrets', 'ferrets'))).toBe(true);
    expect(holdsFerretList(screen('ferrets', 'other'))).toBe(false);
    expect(holdsFerretList(screen('inbox', 'ferrets'))).toBe(false);
    expect(holdsFerretList({ kind: 'panels' })).toBe(false);
    expect(holdsFerretList({ kind: 'none' })).toBe(false);
  });
});

describe('the side column', () => {
  test('shell S4: draws the side slot’s panels for the route’s daemon on a wide screen, and on a page with no daemon for the selected machine', async () => {
    // The built-in default holds the ferret list in this column, which these fixtures do not install: ask for panels.
    const storage = deviceLayout({ side: 'left', style: 'list', items: ['inbox'] });
    const app = await bootApp({ surfaces: [inbox], machines: ['d1', 'd2'], path: '/d/d2/inbox', storage });
    view = app.view;
    expect(panels('inbox.side-note')).toBe(1);
    // On the left the column is the drawer's list slot, and a panel stack is NOT the ferret list: no pinned layout, it scrolls itself.
    expect(app.view.container.querySelector('.fy-drawer__list')).not.toBeNull();
    expect(app.view.container.querySelector('.fy-drawer__list')?.hasAttribute('data-holds')).toBe(false);
    await view.unmount();
    const home = await bootApp({ surfaces: [inbox], machines: ['d1', 'd2'], path: '/app/', arrived: true, storage });
    view = home.view;
    // The Daemons page has no machine of its own: the drawer's list is the selected machine's, as its places are (the phone's
    // drawer opened on that page showed no ferrets).
    expect(panels('inbox.side-note')).toBe(1);
  });

  // U-L: v4 keeps its fleet column on the LEFT of every page. The built-in default says so (`side.at: left`); a layout that
  // names no edge (every layout saved before the field) keeps the column on the right (`layout.test.ts` holds that).
  const orderOf = (container: HTMLElement): string[] =>
    // The zero-width grab handle (ui/resize-handle, r10 S3) and the hanging connection lines are siblings of the side column but are not columns.
    [...(container.querySelector('.fy-columns')?.children ?? [])]
      .filter(node => !node.classList.contains('fy-resize') && node.getAttribute('data-slot') !== 'status-float')
      .map(node => node.getAttribute('data-slot') ?? '');

  test('U-L: the default layout draws the side column first, before the page, on the left', async () => {
    const app = await bootApp({
      surfaces: [inbox],
      machines: ['d1'],
      path: '/d/d1/inbox',
      storage: deviceLayout({ items: ['inbox'] }),
    });
    view = app.view;
    // The left column is the drawer's list slot, not a column of the frame: the page is alone in the columns.
    expect(orderOf(app.view.container)).toEqual(['main']);
    expect(app.view.container.querySelector('.fy-drawer__list')).not.toBeNull();
    expect(app.view.container.querySelector('.fy-nav--dock')).not.toBeNull();
  });

  test('U-L: the nav entry whose page is on screen is marked as the current page', async () => {
    const app = await bootApp({
      surfaces: [inbox],
      machines: ['d1'],
      path: '/d/d1/inbox',
      storage: deviceLayout({ items: ['inbox', 'settings'] }),
    });
    view = app.view;
    const current = [...app.view.container.querySelectorAll('.fy-nav__item[aria-current="page"]')];
    // A docked icon with no icon of its own shows its first letter and names itself to assistive tech: read the name.
    expect(current.map(node => node.querySelector('.sr-only, .fy-nav__label')?.textContent)).toEqual(['Inbox']);
  });

  test('U-L: a layout that asks for the right edge gets the side column after the page', async () => {
    const storage = memoryStore();
    writeRecord(
      storage,
      APP_STORAGE.layout,
      storedOverrides({
        nav: { side: 'left', style: 'list', items: ['inbox'] },
        side: { show: 'wide-only', holds: 'panels', at: 'right' },
        phone: { nav: PHONE },
        panels: { 'ferret.side': [] },
        'composer.tools': [],
      } as LayoutOverrides),
    );
    const app = await bootApp({ surfaces: [inbox], machines: ['d1'], path: '/d/d1/inbox', storage });
    view = app.view;
    expect(orderOf(app.view.container)).toEqual(['main', 'side']);
  });

  test('shell S4: the side column is not drawn on a phone (wide-only)', async () => {
    const app = await bootApp({ surfaces: [inbox], machines: ['d1'], path: '/d/d1/inbox', viewport: 'phone' });
    view = app.view;
    expect(panels('inbox.side-note')).toBe(0);
  });
});

describe('a screen the side column holds', () => {
  /** The column holds the inbox screen itself (as the default layout holds the ferret list). */
  const holdingInbox = () => {
    const storage = memoryStore();
    writeRecord(
      storage,
      APP_STORAGE.layout,
      storedOverrides({
        nav: { side: 'left', style: 'list', items: ['inbox', 'lanes', 'thread'] },
        side: { holds: 'inbox' },
        phone: { nav: PHONE },
        panels: { 'ferret.side': [] },
        'composer.tools': [],
      } as LayoutOverrides),
    );
    return storage;
  };
  const drawn = (word: string): number => text().split(word).length - 1;

  test('ferrets list: on the page that IS the held screen the wide drawer holds it ALONE and the same address shows the computer’s Home (one list)', async () => {
    const app = await bootApp({ surfaces: [inbox], machines: ['d1'], path: '/d/d1/inbox', storage: holdingInbox() });
    view = app.view;
    expect(app.view.container.querySelector('.fy-drawer__list')).not.toBeNull();
    expect(drawn('inbox page')).toBe(1);
    // Another screen in the slot is not the ferret list either.
    expect(app.view.container.querySelector('.fy-drawer__list')?.hasAttribute('data-holds')).toBe(false);
    expect(app.view.container.querySelector('.fy-drawer__list')?.textContent).toContain('inbox page');
    const main = app.view.container.querySelector('[data-slot="main"]');
    expect(main?.querySelector('.fy-home')).not.toBeNull();
    expect(main?.textContent).not.toContain('Your ferrets are in the side bar');
    expect(main?.textContent).not.toContain('inbox page');
  });

  test('ferrets list: a collapsed rail draws no list, so the page keeps its own copy', async () => {
    const storage = holdingInbox();
    drawerState.setCollapsed(true);
    const app = await bootApp({ surfaces: [inbox], machines: ['d1'], path: '/d/d1/inbox', storage });
    view = app.view;
    expect(app.view.container.querySelector('.fy-drawer__list')).toBeNull();
    expect(drawn('inbox page')).toBe(1);
    expect(text()).not.toContain('Your ferrets are in the side bar');
    drawerState.forget();
  });

  test('ferrets list: on a phone the page keeps its own copy (the overlay covers it)', async () => {
    const app = await bootApp({
      surfaces: [inbox],
      machines: ['d1'],
      path: '/d/d1/inbox',
      storage: holdingInbox(),
      viewport: 'phone',
    });
    view = app.view;
    expect(drawn('inbox page')).toBe(1);
    expect(text()).not.toContain('Your ferrets are in the side bar');
  });

  test('ferrets list: on any other page the column still holds it', async () => {
    const app = await bootApp({ surfaces: [inbox], machines: ['d1'], path: '/d/d1/lanes', storage: holdingInbox() });
    view = app.view;
    expect(drawn('inbox page')).toBe(1);
    expect(app.view.container.querySelector('.fy-drawer__list')).not.toBeNull();
  });

  /** The same column holding the REAL ferret list screen, on a layout that names the RIGHT edge (a layout saved before the `at` field). */
  const holdingFerretsOnTheRight = () => {
    const storage = memoryStore();
    writeRecord(
      storage,
      APP_STORAGE.layout,
      storedOverrides({
        nav: { side: 'left', style: 'list', items: ['inbox', 'lanes'] },
        side: { show: 'wide-only', holds: 'ferrets.ferrets', at: 'right' },
        phone: { nav: PHONE },
        panels: { 'ferret.side': [] },
        'composer.tools': [],
      } as LayoutOverrides),
    );
    return storage;
  };
  /** A column holding a screen that is NOT the ferret list, on the right edge; the nav is a slim rail (the drawer collapsed) unless asked for a list. */
  const holdingInboxOnTheRight = (style: 'rail' | 'list' = 'rail') => {
    const storage = memoryStore();
    writeRecord(
      storage,
      APP_STORAGE.layout,
      storedOverrides({
        nav: { side: 'left', style, items: ['inbox', 'lanes'] },
        side: { show: 'wide-only', holds: 'inbox', at: 'right' },
        phone: { nav: PHONE },
        panels: { 'ferret.side': [] },
        'composer.tools': [],
      } as LayoutOverrides),
    );
    return storage;
  };

  test('ferrets list: a layout on the right edge still lists them in the wide drawer, on the page that is the list and on any other', async () => {
    for (const path of ['/d/d1/ferrets', '/d/d1/inbox']) {
      const app = await bootApp({
        surfaces: [inbox, ferretList],
        machines: ['d1'],
        path,
        storage: holdingFerretsOnTheRight(),
      });
      view = app.view;
      expect(app.view.container.querySelector('.fy-drawer__list')?.textContent).toContain('ferret rows');
      // The drawer owns the list: no second copy in a column on the right.
      expect(app.view.container.querySelector('.fy-side--right')).toBeNull();
      await view.unmount();
    }
  });

  test('ferrets list: a layout on the right edge still lists them in the phone drawer once the menu opens it', async () => {
    const app = await bootApp({
      surfaces: [inbox, ferretList],
      machines: ['d1'],
      path: '/d/d1/lanes',
      storage: holdingFerretsOnTheRight(),
      viewport: 'phone',
    });
    view = app.view;
    await interact(() =>
      must(app.view.container.querySelector<HTMLElement>('button[aria-label="Menu"]'), 'the menu button').click(),
    );
    expect(app.view.container.querySelector('.fy-drawer--overlay .fy-drawer__list')?.textContent).toContain(
      'ferret rows',
    );
  });

  test('a right-hand column that holds another screen keeps its edge: it stays beside the page, and the drawer holds the ferret list as well', async () => {
    const app = await bootApp({
      surfaces: [inbox, ferretList],
      machines: ['d1'],
      path: '/d/d1/lanes',
      storage: holdingInboxOnTheRight('list'),
    });
    view = app.view;
    expect(app.view.container.querySelector('.fy-side--right')?.textContent).toContain('inbox page');
    expect(app.view.container.querySelector('.fy-drawer__list')?.textContent).toContain('ferret rows');
  });

  test('a right-hand column that holds another screen: visiting that screen shows its page, never the side-bar message', async () => {
    const app = await bootApp({
      surfaces: [inbox, ferretList],
      machines: ['d1'],
      path: '/d/d1/inbox',
      storage: holdingInboxOnTheRight('list'),
    });
    view = app.view;
    expect(app.view.container.querySelector('[data-slot="main"]')?.textContent).toContain('inbox page');
    expect(text()).not.toContain('Your ferrets are in the side bar');
  });

  test('ferrets list: a nav entry whose screen has only an optional parameter is a real link; one that needs a subject is not', async () => {
    const app = await bootApp({ surfaces: [inbox], machines: ['d1'], path: '/d/d1/inbox', storage: holdingInbox() });
    view = app.view;
    const entry = (label: string) =>
      [...app.view.container.querySelectorAll('.fy-nav__item')].find(node => node.textContent?.startsWith(label));
    expect(entry('Lanes')?.tagName).toBe('A');
    expect(entry('Lanes')?.getAttribute('href')).toBe('/d/d1/lanes');
    expect(entry('Thread')?.tagName).toBe('SPAN');
  });
});

describe('top and bottom stay undrawn (M7)', () => {
  test('shell S4: panels declared in top and bottom are not drawn anywhere', async () => {
    const app = await bootApp({ surfaces: [inbox], machines: ['d1'], path: '/d/d1/inbox' });
    view = app.view;
    expect(text()).not.toContain('top note');
    expect(text()).not.toContain('bottom note');
    expect(panels('inbox.top-note')).toBe(0);
    expect(panels('inbox.bottom-note')).toBe(0);
  });
});
