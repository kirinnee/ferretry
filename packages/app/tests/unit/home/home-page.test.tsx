import { afterEach, describe, expect, test } from 'bun:test';
import { implementApp, type Manifest } from '@ferretry/kernel/manifest';
import { lazy, useState } from 'react';
import type { TransportRequest } from '../../../src/client/transport.ts';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { HomeCard, NeedLine } from '../../../src/home/home-parts.tsx';
import { type NeedsAnswer, totalOf, useNeeds } from '../../../src/home/needs-board.tsx';
import { SILENT_MS } from '../../../src/home/home-page.tsx';
import { DeviceLayoutStore } from '../../../src/layout/device-layout.ts';
import { ScrollMemory } from '../../../src/scroll/scroll-memory.ts';
import { App } from '../../../src/shell/app.tsx';
import type { ShellWindow } from '../../../src/shell/context.tsx';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { memoryStore } from '../../../src/storage/records.ts';
import type { SurfaceEntry } from '../../../src/surfaces/registry.ts';
import { ThemePreferenceStore } from '../../../src/theme/preferences.ts';
import { interact, mount } from '../../support/dom.ts';
import { CORE, FakeTransport, inventoryOf, json } from '../client/fixtures.ts';

/** A plugin that needs the person, one that rests, and one that answers late: the page's three kinds of guest. */
let later: ((answer: NeedsAnswer) => void) | undefined;
/** How the late plugin arrives: drawn at once, its code still loading, or broken. */
let arrives: 'at once' | 'loading' | 'broken' = 'at once';
let loaded: (() => void) | undefined;
/** How often the panel under "What is left" was drawn. */
let leftDrawn = 0;
function Late() {
  const [answer, setAnswer] = useState<NeedsAnswer>(undefined);
  later = setAnswer;
  useNeeds('guest.late', answer);
  return null;
}
const manifest = {
  id: 'guest',
  title: 'Guest',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['view'],
  ui: {
    panels: [
      { id: 'line', slot: 'home.needs', order: 1 },
      { id: 'late', slot: 'home.needs', order: 2 },
      { id: 'left', slot: 'home.left', order: 1 },
      { id: 'other', slot: 'daemon.status', order: 1 },
    ],
  },
} as unknown as Manifest;
const Slow = lazy(
  () =>
    new Promise<{ default: typeof Late }>(resolve => {
      loaded = () => resolve({ default: Late });
    }),
);
const app = implementApp(manifest, {
  build: () => ({
    screens: {},
    panels: {
      line: function Line() {
        const [open, setOpen] = useState(true);
        useNeeds('guest.line', open ? 1 : 0);
        return open ? (
          <NeedLine icon={null} title="Claude is signed out" tone="err" why="No ferret can start on it.">
            <button onClick={() => setOpen(false)} type="button">
              Sign in
            </button>
          </NeedLine>
        ) : null;
      },
      late: function LateOnItsWay() {
        if (arrives === 'broken') throw new Error('broken');
        return arrives === 'loading' ? <Slow /> : <Late />;
      },
      left: function Left() {
        leftDrawn += 1;
        return <HomeCard title="What is left">bars</HomeCard>;
      },
      other: () => <p data-testid="other">another plugin</p>,
    },
  }),
});
const guest: SurfaceEntry = {
  id: 'guest',
  title: 'Guest',
  core: false,
  contract: 'h-guest',
  consumes: [],
  manifest,
  app,
};
const surfaces: SurfaceEntry[] = [...CORE, guest];

/** A neighbour with a line in Needs you, held by the computer in another build than this app: closed there. */
const neighbourManifest = {
  ...manifest,
  id: 'neighbour',
  title: 'Neighbour',
  ui: { panels: [{ id: 'line', slot: 'home.needs', order: 3 }] },
} as unknown as Manifest;
const neighbour: SurfaceEntry = {
  ...guest,
  id: 'neighbour',
  title: 'Neighbour',
  contract: 'h-neighbour',
  manifest: neighbourManifest,
  app: implementApp(neighbourManifest, { build: () => ({ screens: {}, panels: { line: () => null } }) }),
};
const browser: ShellWindow = {
  matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  document: { documentElement: document.documentElement },
};

const opened = async (connect: 'answers' | 'silent' = 'answers', closed = false) => {
  window.history.replaceState({}, '', '/d/d1');
  const shown = closed ? [...surfaces, neighbour] : surfaces;
  const transport = new FakeTransport((request: TransportRequest) => {
    if (request.path === '/v1/plugins')
      return json(inventoryOf(shown, closed ? { neighbour: { contract: 'another-build' } } : {}));
    if (request.path === '/v1/health') return json({ protocol: 1, version: '5.0.0' });
    return json({ error: 'none', code: 'not_found' }, 404);
  });
  const memory = memoryStore();
  const daemons = new DaemonList({ storage: memory, now: () => 1 });
  daemons.add({ daemon: 'd1', machine: 'laptop', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
  const runtime = new ShellRuntime({
    appVersion: '5.1.0',
    surfaces: shown,
    daemons,
    connect: () => (connect === 'answers' ? Promise.resolve(transport) : new Promise<never>(() => {})),
  });
  const view = await mount(
    <App
      runtime={runtime}
      themes={new ThemePreferenceStore(memory)}
      layouts={new DeviceLayoutStore(memory)}
      browser={browser}
      scroll={new ScrollMemory(null)}
    />,
  );
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 10; i += 1) await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
  };
  await settle();
  const page = () => view.container.querySelector('.fy-home') as HTMLElement;
  return { view, settle, page };
};
afterEach(() => {
  window.history.replaceState({}, '', '/');
  arrives = 'at once';
});

describe('a computer’s first page', () => {
  test('names what needs the person with its own button, and closes over it once it is settled', async () => {
    const { view, settle, page } = await opened();
    const card = page().querySelector('[data-needs]') as HTMLElement;
    expect(card.hidden).toBe(false);
    expect(card.querySelector('.fy-hm__count')?.textContent).toBe('1');
    expect(card.textContent).toContain('Claude is signed out');
    await interact(() => (card.querySelector('button') as HTMLElement).click());
    await settle();
    expect(card.hidden, 'nothing waits: no empty box').toBe(true);
    // One plugin has not answered: the page does not say "nothing" yet.
    expect(page().textContent).toContain('Checking what needs you…');
    await interact(() => later?.(0));
    expect(page().textContent).toContain('Nothing needs you right now.');
    await view.unmount();
  });

  test('says what it could not check instead of an all-clear', async () => {
    const { view, settle, page } = await opened();
    await interact(() => (page().querySelector('[data-needs] button') as HTMLElement).click());
    await interact(() => later?.({ failed: 'sign-ins' }));
    await settle();
    expect(page().textContent).toContain('Could not check sign-ins just now.');
    expect(page().textContent).not.toContain('Nothing needs you');
    await view.unmount();
  });

  test('a computer that has not answered yet is "checking", never "nothing"', async () => {
    const { view, page } = await opened('silent');
    expect(page().textContent).toContain('Checking what needs you…');
    expect(page().textContent).not.toContain('Nothing needs you');
    await view.unmount();
  });

  test('a ferret that just asked something is said, never "nothing" and never "checking"', async () => {
    const { view, settle, page } = await opened();
    await interact(() => (page().querySelector('[data-needs] button') as HTMLElement).click());
    await settle();
    await interact(() => later?.({ reading: true, held: true, drawn: 0 }));
    expect(page().textContent).toContain('A ferret just asked something');
    expect(page().textContent).not.toContain('Nothing needs you');
    expect(page().textContent).not.toContain('Checking what needs you');
    await interact(() => later?.(0));
    expect(page().textContent).toContain('Nothing needs you right now.');
    await view.unmount();
  });

  test('a ferret that just asked something is said beside other notices too, not only when the box is empty', async () => {
    const { view, settle, page } = await opened();
    await settle();
    const card = page().querySelector('[data-needs]') as HTMLElement;
    expect(card.hidden, 'another notice stands in the box').toBe(false);
    expect(page().textContent).not.toContain('A ferret just asked something');
    await interact(() => later?.({ reading: true, held: true, drawn: 0 }));
    expect(card.textContent).toContain('Claude is signed out');
    expect(page().textContent).toContain('A ferret just asked something');
    expect(page().textContent).not.toContain('Nothing needs you');
    await interact(() => later?.(0));
    expect(page().textContent).not.toContain('A ferret just asked something');
    await view.unmount();
  });

  test('a panel whose code still loads holds the all-clear back', async () => {
    arrives = 'loading';
    const { view, settle, page } = await opened();
    expect(page().textContent).toContain('Checking what needs you…');
    expect(page().textContent).not.toContain('Nothing needs you');
    loaded?.();
    await settle();
    await interact(() => (page().querySelector('[data-needs] button') as HTMLElement).click());
    await interact(() => later?.(0));
    expect(page().textContent).toContain('Nothing needs you right now.');
    await view.unmount();
  });

  test('a panel that breaks is "could not check", for good, and never an all-clear', async () => {
    arrives = 'broken';
    const { view, settle, page } = await opened();
    await interact(() => (page().querySelector('[data-needs] button') as HTMLElement).click());
    await settle();
    expect((page().querySelector('[data-needs]') as HTMLElement).hidden).toBe(false);
    expect(page().textContent).toContain('Could not check Guest just now.');
    expect(page().textContent).not.toContain('Nothing needs you');
    await view.unmount();
  });

  test('a neighbour that is closed (another build) is "could not check", and the page comes to rest with every other panel standing', async () => {
    const { view, settle, page } = await opened('answers', true);
    await settle();
    expect(page().textContent).toContain('Could not check Neighbour');
    expect(page().textContent).toContain('What is left');
    expect(page().textContent).not.toContain('stopped working on this screen');
    // Each drawing told the page of the closed panel again, and each telling drew it again: it never came to rest.
    const drawn = leftDrawn;
    await settle();
    expect(leftDrawn).toBe(drawn);
    await view.unmount();
  });

  test('a computer that does not answer is said ONCE, with a way to try again, and never as "nothing needs you"', async () => {
    const real = globalThis.setTimeout;
    let ring: (() => void) | undefined;
    globalThis.setTimeout = ((run: () => void, ms?: number, ...rest: unknown[]) => {
      if (ms !== SILENT_MS) return real(run, ms, ...rest);
      ring = run;
      return 0;
    }) as typeof setTimeout;
    try {
      const { view, page } = await opened('silent');
      expect(page().textContent, 'a short wait is not said yet').not.toContain('does not answer');
      await interact(() => ring?.());
      expect(page().textContent).toContain('No answer');
      expect(page().textContent, 'nothing can be started there').not.toContain('New ferret');
      expect(page().textContent).toContain('Try again');
      expect(page().textContent).not.toContain('Nothing needs you');
      await view.unmount();
    } finally {
      globalThis.setTimeout = real;
    }
  });

  test('keeps a place for what any plugin still puts in `daemon.status`, and draws each home place once', async () => {
    const { view, page } = await opened();
    expect(page().querySelectorAll('[data-testid="other"]').length).toBe(1);
    // It stands over the columns, in the head (the first-run steps' line), never among them.
    expect(page().querySelector('.fy-home__head [data-area="more"] [data-testid="other"]')).not.toBeNull();
    expect(page().querySelector('.fy-home__columns [data-testid="other"]')).toBeNull();
    expect(page().querySelector('[data-area="left"]')?.textContent).toContain('What is left');
    await view.unmount();
  });
});

describe('the count of what needs the person', () => {
  test('adds the lines, and keeps "still reading" and "could not read" apart from none', () => {
    expect(totalOf(new Map())).toEqual({ count: 0, reading: false, held: false, failed: [] });
    expect(
      totalOf(
        new Map<string, NeedsAnswer>([
          ['a', 2],
          ['b', undefined],
          ['c', { failed: 'sign-ins' }],
          ['d', 1],
        ]),
      ),
    ).toEqual({ count: 3, reading: true, held: false, failed: ['sign-ins'] });
  });

  test('says a ferret just asked something when one panel does, whatever else it says', () => {
    expect(
      totalOf(
        new Map<string, NeedsAnswer>([
          ['a', 0],
          ['b', { reading: true, held: true, drawn: 0 }],
        ]),
      ),
    ).toEqual({ count: 0, reading: true, held: true, failed: [] });
  });

  test('counts the lines that stand although something could not be checked', () => {
    expect(
      totalOf(
        new Map<string, NeedsAnswer>([
          ['a', 1],
          ['b', { failed: 'requests', drawn: 2 }],
        ]),
      ),
    ).toEqual({ count: 3, reading: false, held: false, failed: ['requests'] });
  });

  test('lines that stand while more is read, or from an old answer, are counted and hold the all-clear back', () => {
    expect(
      totalOf(
        new Map<string, NeedsAnswer>([
          ['a', { drawn: 1, reading: true }],
          ['b', { drawn: 0, failed: 'sign-ins' }],
          ['c', { drawn: 2, asks: 2 }],
        ]),
      ),
    ).toEqual({ count: 3, reading: true, held: false, failed: ['sign-ins'] });
  });

  test('one that should speak and has not is never "none", and its own word wins', () => {
    const expected = new Map<string, NeedsAnswer>([
      ['a', undefined],
      ['b', { failed: 'Logins' }],
    ]);
    expect(totalOf(new Map(), expected)).toEqual({ count: 0, reading: true, held: false, failed: ['Logins'] });
    expect(
      totalOf(
        new Map<string, NeedsAnswer>([
          ['a', 0],
          ['b', 2],
        ]),
        expected,
      ),
    ).toEqual({ count: 2, reading: false, held: false, failed: [] });
  });
});
