import { afterEach, describe, expect, test } from 'bun:test';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { DeviceLayoutStore } from '../../../src/layout/device-layout.ts';
import { DEVICE_SETTINGS_HREF, HOME_HREF } from '../../../src/router/routes.ts';
import { DaemonReplacedError } from '../../../src/session/session-error.ts';
import { RelaySessionError } from '../../../src/session/session-client.ts';
import { RELAY_CLOSE_CODES } from '../../../src/session/wire/index.ts';
import { App } from '../../../src/shell/app.tsx';
import type { ShellWindow } from '../../../src/shell/context.tsx';
import type { WayShut, WayShutSource } from '../../../src/connect/way-shut.ts';
import { removeConsequence, silentLine } from '../../../src/shell/dead-computer.tsx';
import { QuietBook } from '../../../src/shell/quiet.ts';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { memoryStore } from '../../../src/storage/records.ts';
import { ScrollMemory } from '../../../src/scroll/scroll-memory.ts';
import { ThemePreferenceStore } from '../../../src/theme/preferences.ts';
import { interact, mount } from '../../support/dom.ts';
import type { SurfaceEntry } from '../../../src/surfaces/registry.ts';
import { provideToShell } from '../../../src/connect/provides.ts';
import { implementApp } from '@ferretry/kernel/manifest';
import { CORE, FakeTransport, inventoryOf, json } from '../client/fixtures.ts';
import { entryOf, manifestOf } from './frame-fixtures.tsx';

/**
 * THE APP IS NEVER STUCK BEHIND A COMPUTER THAT DOES NOT ANSWER (card F14225; the owner, Dec 25: "the app should not be blocked when
 * the only daemon doesn't work. it should give us route to remove it (go to settings and remove it). it should allow us to see
 * other daemon, or pair other daemons"). One group per way a computer dies, each proved on the page a person sees:
 *   a. stopped, b. no way to it, c. it turned this device away / is another machine now, d. it answers nothing for ever, e. its
 *   version does not fit the app. Every one carries the three ways on (try again, another or a new computer, remove), and
 *   Remove asks once, says it is this device only, and needs nothing from the dead computer.
 */

const browser: ShellWindow = {
  matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  document: { documentElement: document.documentElement },
};

const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
};

const go = (path: string): void => window.history.replaceState({}, '', path);
afterEach(() => go('/'));

// A failed or refused read is asked again on a timer, so every pairing is removed after its test.
const openedLists: DaemonList[] = [];
afterEach(() => {
  for (const daemons of openedLists.splice(0))
    for (const paired of daemons.snapshot().daemons) daemons.remove(paired.daemon);
});

type Answer = ConstructorParameters<typeof FakeTransport>[0];

/** How one computer behaves: an answer for every request, or `none` (no way to open a session at all). */
type Behaviour =
  | {
      readonly answer: Answer /** False: it answered once but its live feed never comes up, so it is silent after what it drew. */;
      readonly feed?: boolean;
    }
  | 'none';

const ALIVE: Behaviour = {
  answer: request =>
    request.path === '/v1/plugins' ? json(inventoryOf(CORE)) : json({ protocol: 1, version: '5.0.0' }),
};
const STOPPED: Behaviour = {
  answer: () => {
    throw new RelaySessionError('there is no daemon behind this address', RELAY_CLOSE_CODES.daemonAbsent);
  },
};
const TURNED_AWAY: Behaviour = {
  answer: () => {
    throw new RelaySessionError('unknown device credential', RELAY_CLOSE_CODES.authRejected);
  },
};
const REPLACED: Behaviour = {
  answer: () => {
    throw new DaemonReplacedError('replaced');
  },
};
/** Accepts every request and never answers one: the request stays open for ever. */
const HANGS: Behaviour = { answer: () => new Promise(() => {}) };
/** An older daemon than the app: it answers, but its version does not fit. */
const OLDER: Behaviour = {
  answer: request =>
    request.path === '/v1/plugins'
      ? json(inventoryOf(CORE, { gate: { contract: 'another' } }))
      : json({ protocol: 1, version: '4.0.0', build: 1 }),
};

const NOW = 1_800_000_000_000;

async function render(options: {
  /** The computers, in the order they were paired (the last one is the one the app opens on). */
  readonly computers: readonly { readonly id: string; readonly name: string; readonly behaviour: Behaviour }[];
  readonly path: string;
  /** Plugin surfaces on top of the core, drawn by every computer (one with an overlay screen, for the overlay case). */
  readonly extra?: readonly SurfaceEntry[];
  /** Connections' word on whether only the way this device chose gets no answer; absent, Connections is off. */
  readonly wayShut?: WayShutSource;
}) {
  const storage = memoryStore();
  const daemons = new DaemonList({ storage, now: () => NOW });
  openedLists.push(daemons);
  const transports = new Map<string, FakeTransport | undefined>();
  for (const computer of options.computers) {
    daemons.add({
      daemon: computer.id,
      machine: computer.name,
      deviceId: `dev-${computer.id}`,
      address: 'http://127.0.0.1:40245',
    });
    const transport = computer.behaviour === 'none' ? undefined : new FakeTransport(computer.behaviour.answer);
    // A machine that is simply up has its live feed open: that is what "answering" means.
    if (transport !== undefined && computer.behaviour !== 'none')
      transport.autoOpenFeed = computer.behaviour.feed !== false;
    transports.set(computer.id, transport);
  }
  const runtime = new ShellRuntime({
    appVersion: '5.0.0',
    appBuild: 9,
    surfaces: [...CORE, ...(options.extra ?? [])],
    daemons,
    connect: async paired => transports.get(paired.daemon),
    ...(options.wayShut === undefined ? {} : { wayShut: options.wayShut }),
    openingGraceMs: 0,
    // The grace is the test's own: a computer silent for any time at all is "long".
    quietGraceMs: 0,
    now: () => NOW,
  });
  go(options.path);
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
  return { view, runtime, daemons };
}

const ways = (view: { container: HTMLElement }) => ({
  root: view.container.querySelector('[data-dead-ways]'),
  remove: view.container.querySelector<HTMLButtonElement>('[data-dead-remove]'),
  pair: [...view.container.querySelectorAll('a')].find(link => link.textContent === 'Pair another computer'),
  choose: view.container.querySelector<HTMLButtonElement>('[data-dead-choose]'),
});

/** Every stop carries the three ways on, drawn as a stop page (`data-machine-stop`). */
function expectThreeWays(view: { container: HTMLElement }, kind: string): void {
  expect(view.container.querySelector('[data-machine-stop]')?.getAttribute('data-machine-stop')).toBe(kind);
  const found = ways(view);
  expect(found.root).not.toBeNull();
  expect(found.remove?.textContent).toBe('Remove this computer');
  expect(found.pair?.getAttribute('href')).toBeTruthy();
}

describe('every way a computer can be dead leaves the three ways on, on the page', () => {
  test('a. the daemon is stopped', async () => {
    const { view } = await render({ computers: [{ id: 'd1', name: 'Maple', behaviour: STOPPED }], path: '/d/d1' });
    expect(view.container.querySelector('[data-machine-stop]')).not.toBeNull();
    expect(ways(view).remove?.textContent).toBe('Remove this computer');
    expect(ways(view).pair).toBeDefined();
    await view.unmount();
  });

  test('b. no way to it at all (no network, no carrier)', async () => {
    const { view } = await render({ computers: [{ id: 'd1', name: 'Maple', behaviour: 'none' }], path: '/d/d1' });
    expectThreeWays(view, 'no-key');
    await view.unmount();
  });

  test('c. it turned this device away, and another machine at the address', async () => {
    const turned = await render({ computers: [{ id: 'd1', name: 'Maple', behaviour: TURNED_AWAY }], path: '/d/d1' });
    expectThreeWays(turned.view, 'refused');
    await turned.view.unmount();
    const replaced = await render({ computers: [{ id: 'd1', name: 'Maple', behaviour: REPLACED }], path: '/d/d1' });
    expectThreeWays(replaced.view, 'replaced');
    await replaced.view.unmount();
  });

  test('d. it answers nothing for ever: after the grace the page stops waiting, says which and since when', async () => {
    const { view } = await render({ computers: [{ id: 'd1', name: 'Maple', behaviour: HANGS }], path: '/d/d1' });
    expectThreeWays(view, 'silent');
    expect(view.container.querySelector('[data-stop-since]')?.textContent).toBe(silentLine('Maple', NOW, Date.now()));
    expect(view.container.querySelector('h1')?.textContent).toBe("Maple isn't answering");
    // A page that only waits is gone: no loader stands on it.
    expect(view.container.querySelector('[data-loading]')).toBeNull();
    await view.unmount();
  });

  test('e. its version does not fit the app', async () => {
    const { view } = await render({ computers: [{ id: 'd1', name: 'Maple', behaviour: OLDER }], path: '/d/d1' });
    expectThreeWays(view, 'needs-update');
    await view.unmount();
  });
});

/** A source with one fixed fact, counting the lines that stand on it. */
function fixedWay(way: WayShut | undefined) {
  const claims = { open: 0 };
  const held: WayShutSource = {
    of: () => way,
    subscribe: () => () => undefined,
    claim: () => {
      claims.open += 1;
      return () => {
        claims.open -= 1;
      };
    },
  };
  return { held, claims };
}

describe('only the way this device chose gets no answer: the machine is not called gone', () => {
  const pressed: string[] = [];
  const shut = (): WayShut => ({
    choice: 'Tunnel only',
    act: { label: 'Back to Relay', run: () => void pressed.push('relay') },
  });
  const row = (view: { container: HTMLElement }) => [
    ...(view.container.querySelector('[data-dead-ways] .fy-dead__row')?.children ?? []),
  ];

  test('the stop page says what this device can say, with the press first and Remove last', async () => {
    pressed.length = 0;
    const way = fixedWay(shut());
    const { view } = await render({
      computers: [{ id: 'd1', name: 'Maple', behaviour: HANGS }],
      path: '/d/d1',
      wayShut: way.held,
    });
    const since = view.container.querySelector('[data-stop-since]')?.textContent;
    expect(since).toBe('This device can’t reach Maple over “Tunnel only”. Maple may be on: try another way.');
    expect(since).not.toContain('has not answered');
    const acts = row(view);
    expect(acts[0]?.textContent).toBe('Back to Relay');
    expect(acts.at(-1)?.textContent).toBe('Remove this computer');
    expect(way.claims.open).toBeGreaterThan(0);
    await interact(async () => (acts[0] as HTMLButtonElement).click());
    expect(pressed).toEqual(['relay']);
    await view.unmount();
    expect(way.claims.open).toBe(0);
  });

  test('a machine that is really off (the source knows nothing of it) is said as before', async () => {
    const { view } = await render({
      computers: [{ id: 'd1', name: 'Maple', behaviour: HANGS }],
      path: '/d/d1',
      wayShut: fixedWay(undefined).held,
    });
    expect(view.container.querySelector('[data-stop-since]')?.textContent).toBe(silentLine('Maple', NOW, Date.now()));
    expect(row(view).map(node => node.getAttribute('data-way-shut-act'))).not.toContain('');
    await view.unmount();
  });

  test('over a page that kept what it drew, the bar says the same and stands the press before Remove', async () => {
    const way = fixedWay(shut());
    const { view } = await render({
      computers: [{ id: 'd1', name: 'Maple', behaviour: { answer: ALIVE.answer, feed: false } }],
      path: '/d/d1',
      wayShut: way.held,
    });
    const bar = view.container.querySelector('[data-dead-bar]');
    expect(bar?.querySelector('.fy-dead__line')?.textContent).toBe(
      'This device can’t reach Maple over “Tunnel only”. Maple may be on: try another way.',
    );
    const acts = row(view);
    expect(acts[0]?.textContent).toBe('Back to Relay');
    expect(acts.at(-1)?.textContent).toBe('Remove this computer');
    await view.unmount();
  });

  test('Settings’ list of computers says it too, beside one that is really off', async () => {
    const way = fixedWay(shut());
    const held = shut(); // one value: a store snapshot is the same object while the fact is the same
    const { view } = await render({
      computers: [
        { id: 'd1', name: 'Maple', behaviour: HANGS },
        { id: 'd2', name: 'Birch', behaviour: HANGS },
      ],
      path: DEVICE_SETTINGS_HREF,
      // Only Maple's way is in doubt: Birch, really off, is said as before.
      wayShut: { ...way.held, of: id => (id === 'd1' ? held : undefined) },
    });
    const maple = view.container.querySelector('[data-computer="d1"]');
    expect(maple?.querySelector('.fy-dead__state')?.textContent).toBe('No answer over “Tunnel only”. It may be on.');
    expect(maple?.querySelector('[data-way-shut-act]')?.textContent).toBe('Back to Relay');
    const birch = view.container.querySelector('[data-computer="d2"]');
    expect(birch?.querySelector('.fy-dead__state')?.textContent).toContain('Not answering since');
    expect(birch?.querySelector('[data-way-shut-act]')).toBeNull();
    await view.unmount();
  });

  test('while the new way is tried the bar says Trying and offers no second press', async () => {
    const way = fixedWay({ choice: 'Tunnel only', trying: 'Relay' });
    const { view } = await render({
      computers: [{ id: 'd1', name: 'Maple', behaviour: { answer: ALIVE.answer, feed: false } }],
      path: '/d/d1',
      wayShut: way.held,
    });
    expect(view.container.querySelector('[data-dead-bar] .fy-dead__line')?.textContent).toBe('Trying Relay…');
    expect(view.container.querySelector('[data-way-shut-act]')).toBeNull();
    await view.unmount();
  });
});

describe('Remove: this device only, asked once, and it needs nothing from the dead computer', () => {
  test('asks once with the plain sentence, forgets the pairing, and the last one leads to the start page', async () => {
    const { view, daemons } = await render({
      computers: [{ id: 'd1', name: 'Maple', behaviour: HANGS }],
      path: '/d/d1',
    });
    await interact(async () => ways(view).remove?.click());
    const ask = view.container.querySelector('[data-remove-ask]');
    expect(ask?.textContent).toContain(removeConsequence('Maple'));
    // Asking changed nothing yet.
    expect(daemons.get('d1')).toBeDefined();
    await interact(async () => view.container.querySelector<HTMLButtonElement>('[data-remove-cancel]')?.click());
    expect(view.container.querySelector('[data-remove-ask]')).toBeNull();
    expect(daemons.get('d1')).toBeDefined();
    await interact(async () => ways(view).remove?.click());
    await interact(async () => view.container.querySelector<HTMLButtonElement>('[data-remove-confirm]')?.click());
    await settle();
    expect(daemons.get('d1')).toBeUndefined();
    expect(window.location.pathname).toBe(HOME_HREF);
    await view.unmount();
  });
});

describe('two computers, one dead', () => {
  const two = [
    { id: 'live', name: 'Birch', behaviour: ALIVE },
    // Paired last, so it is the one the app opens on.
    { id: 'dead', name: 'Maple', behaviour: HANGS },
  ];

  test('the dead start computer offers the living one, which then works', async () => {
    const { view, daemons } = await render({ computers: two, path: '/d/dead' });
    expect(view.container.querySelector('[data-machine-stop]')?.getAttribute('data-machine-stop')).toBe('silent');
    const choose = ways(view).choose;
    expect(choose?.textContent).toBe('Open Birch');
    await interact(async () => choose?.click());
    await settle();
    expect(window.location.pathname).toBe('/d/live');
    expect(view.container.querySelector('[data-machine-stop]')).toBeNull();
    expect(daemons.snapshot().selected).toBe('live');
    await view.unmount();
  });

  test('removing the dead one leaves the living one, and opens it', async () => {
    const { view, daemons } = await render({ computers: two, path: '/d/dead' });
    await interact(async () => ways(view).remove?.click());
    await interact(async () => view.container.querySelector<HTMLButtonElement>('[data-remove-confirm]')?.click());
    await settle();
    expect(daemons.get('dead')).toBeUndefined();
    expect(daemons.get('live')).toBeDefined();
    expect(window.location.pathname).toBe('/d/live');
    await view.unmount();
  });
});

describe('Settings opens with no computer answering, lists every computer with its state, and removes one', () => {
  test('the bare Settings page stays (it does not send a person into the dead computer) and lists both', async () => {
    const { view, daemons } = await render({
      computers: [
        { id: 'live', name: 'Birch', behaviour: ALIVE },
        { id: 'dead', name: 'Maple', behaviour: HANGS },
      ],
      path: DEVICE_SETTINGS_HREF,
    });
    expect(window.location.pathname).toBe(DEVICE_SETTINGS_HREF);
    const rows = [...view.container.querySelectorAll('[data-computer]')];
    expect(rows.map(row => row.getAttribute('data-computer')).sort()).toEqual(['dead', 'live']);
    const dead = view.container.querySelector('[data-computer="dead"]');
    expect(dead?.getAttribute('data-state')).toBe('silent');
    expect(dead?.textContent).toContain('Not answering since');
    await interact(async () => dead?.querySelector<HTMLButtonElement>('[data-computer-remove]')?.click());
    await interact(async () => view.container.querySelector<HTMLButtonElement>('[data-remove-confirm]')?.click());
    await settle();
    expect(daemons.get('dead')).toBeUndefined();
    expect(daemons.get('live')).toBeDefined();
    await view.unmount();
  });
});

describe('the ledger of silence', () => {
  test('a silence has a start, an answer ends it, and it is long only past the grace', () => {
    let now = 1000;
    const book = new QuietBook(() => now, 5000);
    expect(book.of('d')).toBeUndefined();
    expect(book.note('d', false)).toBe(true);
    expect(book.note('d', false)).toBe(false);
    expect(book.of('d')).toEqual({ since: 1000, long: false });
    expect(book.graceLeft('d')).toBe(5000);
    now = 6000;
    expect(book.of('d')).toEqual({ since: 1000, long: true });
    expect(book.note('d', true)).toBe(false);
    expect(book.of('d')).toBeUndefined();
  });

  test('a loss shorter than the grace is never long, so the bar never flickers on a short drop of the line', () => {
    let now = 0;
    const book = new QuietBook(() => now, 5000);
    book.note('d', false);
    now = 4999;
    expect(book.of('d')?.long).toBe(false);
    book.note('d', true);
    expect(book.of('d')).toBeUndefined();
    // The next loss starts its own clock from nothing.
    now = 9000;
    book.note('d', false);
    now = 12000;
    expect(book.of('d')).toEqual({ since: 9000, long: false });
  });
});

describe('an overlay of a computer that does not answer', () => {
  // An agenda item of ANOTHER computer lies over this computer's page (what Settings' machine picker and a link in a chat do).
  const manifest = manifestOf('notes', {
    ui: {
      screens: [
        { id: 'page', path: 'page' },
        { id: 'item', path: 'agenda/:ferret/:ask', layer: 'overlay' },
      ],
    },
  });
  const half = provideToShell(
    implementApp(manifest, {
      build: () => ({
        screens: {
          page: () => (
            <>
              <a data-testid="open-other" href="/d/d2/agenda/f9/A7">
                other
              </a>
              <a data-testid="open-same" href="/d/d1/agenda/f9/A7">
                same
              </a>
            </>
          ),
          item: () => <p data-testid="item">item</p>,
        },
      }),
    }),
    {},
  );
  const extra = [entryOf(manifest, half)];
  const alive: Behaviour = {
    answer: request =>
      request.path === '/v1/plugins' ? json(inventoryOf([...CORE, ...extra])) : json({ protocol: 1, version: '5.0.0' }),
  };

  test('the overlay speaks of THAT computer, with its three ways on, and its X stays pressable', async () => {
    const { view } = await render({
      computers: [
        { id: 'd2', name: 'Birch', behaviour: STOPPED },
        { id: 'd1', name: 'Maple', behaviour: alive },
      ],
      path: '/d/d1/page',
      extra,
    });
    expect(view.container.querySelector('[data-testid="open-other"]')).not.toBeNull();
    await interact(async () => view.container.querySelector<HTMLElement>('[data-testid="open-other"]')?.click());
    await settle();
    expect(window.location.pathname).toBe('/d/d2/agenda/f9/A7');
    const over = document.querySelector('[data-overlay-screen]');
    expect(over).not.toBeNull();
    // The item itself is not drawn for a computer that cannot be read; the stop page of THAT computer stands in the overlay.
    expect(over?.querySelector('[data-testid="item"]')).toBeNull();
    expect(over?.querySelector('[data-machine-stop]')).not.toBeNull();
    expect(over?.textContent).toContain('Birch');
    expect(over?.querySelector('[data-dead-remove]')?.textContent).toBe('Remove this computer');
    // The X closes it back to the page of the living computer.
    await interact(async () => document.querySelector<HTMLElement>('[data-overlay-close]')?.click());
    await settle();
    expect(window.location.pathname).toBe('/d/d1/page');
    expect(document.querySelector('[data-overlay-screen]')).toBeNull();
    await view.unmount();
  });

  const open = async (id: string): Promise<void> => {
    await interact(async () => document.querySelector<HTMLElement>(`[data-testid="open-${id}"]`)?.click());
    await settle();
  };

  test('another computer that falls silent after its item was drawn: ONE bar, a row of the panel before the body, never in it', async () => {
    const { view } = await render({
      computers: [
        { id: 'd2', name: 'Birch', behaviour: { answer: alive.answer as Answer, feed: false } },
        { id: 'd1', name: 'Maple', behaviour: alive },
      ],
      path: '/d/d1/page',
      extra,
    });
    await open('other');
    const bars = document.querySelectorAll('[data-dead-bar]');
    expect(bars.length).toBe(1);
    const bar = bars[0] as HTMLElement;
    expect(bar.textContent).toContain('Birch');
    expect(bar.closest('.fy-overlay__body'), 'not in the item body, which is the item height').toBeNull();
    expect(bar.closest('.fy-overlay__panel')).not.toBeNull();
    expect(bar.nextElementSibling?.classList.contains('fy-overlay__body')).toBe(true);
    expect(document.querySelector('[data-overlay-screen] [data-testid="item"]')).not.toBeNull();
    await view.unmount();
  });

  test('the SAME computer silent with its item open: ONE bar, in the status strip', async () => {
    const { view } = await render({
      computers: [{ id: 'd1', name: 'Maple', behaviour: { answer: alive.answer as Answer, feed: false } }],
      path: '/d/d1/page',
      extra,
    });
    await open('same');
    expect(document.querySelector('[data-overlay-screen]')).not.toBeNull();
    const bars = document.querySelectorAll('[data-dead-bar]');
    expect(bars.length).toBe(1);
    expect(bars[0]?.closest('[data-slot="status"]')).not.toBeNull();
    expect(document.querySelector('.fy-overlay__body [data-dead-bar]')).toBeNull();
    await view.unmount();
  });
});
