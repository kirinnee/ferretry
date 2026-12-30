import { afterEach, describe, expect, test } from 'bun:test';
import { implementApp, type Manifest } from '@ferretry/kernel/manifest';
import type { TransportRequest } from '../../../src/client/transport.ts';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { DeviceLayoutStore } from '../../../src/layout/device-layout.ts';
import { App } from '../../../src/shell/app.tsx';
import type { ShellWindow } from '../../../src/shell/context.tsx';
import { inAppTarget, type LinkAnchor, type LinkClick } from '../../../src/shell/in-app-links.tsx';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { memoryStore } from '../../../src/storage/records.ts';
import type { SurfaceEntry } from '../../../src/surfaces/registry.ts';
import { ScrollMemory } from '../../../src/scroll/scroll-memory.ts';
import { ThemePreferenceStore } from '../../../src/theme/preferences.ts';
import { arriveAtList } from '../../support/arrive-at-list.ts';
import { RouteLink } from '../../../src/ui/route-link.tsx';
import { useReportUnsaved } from '../../../src/compose/unsaved-guard.tsx';
import { interact, mount } from '../../support/dom.ts';
import { CORE, FakeTransport, inventoryOf, json } from '../client/fixtures.ts';

/**
 * A PLAIN CLICK ON A LINK OF THE APP IS A ROUTER STEP, NEVER A PAGE LOAD (owner 2026-12-22: "open a new ferret or switch to
 * another convo without a reload, so the voice convo continues"). A reload tears the shell down, and the voice call host with
 * it. Before this rule, a plain `<a href>` (the list's "+ New ferret" with one machine, a reference in chat, a markdown link)
 * loaded the page afresh.
 */

const ORIGIN = 'https://app.example';
const HERE = { origin: ORIGIN, href: `${ORIGIN}/d/d1/ferrets/a/chat` };
const parse = (pathname: string) =>
  pathname.startsWith('/d/')
    ? ({ kind: 'daemon-home', daemon: pathname.split('/')[2] ?? '' } as const)
    : ({ kind: 'not-found', path: pathname } as const);
const plain: LinkClick = {
  defaultPrevented: false,
  button: 0,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
};
const link = (href: string, extra: Partial<LinkAnchor> = {}): LinkAnchor => ({
  href,
  target: '',
  download: false,
  rel: '',
  ...extra,
});

describe('which clicks the shell takes in its router', () => {
  test('a plain primary click on an address of the app is taken, query and fragment kept', () => {
    expect(inAppTarget(plain, link(`${ORIGIN}/d/d1/ferrets/b/chat?ask=A3#x`), HERE, parse)).toBe(
      '/d/d1/ferrets/b/chat?ask=A3#x',
    );
  });

  test('an address under a machine this browser never paired is the browser’s', () => {
    const href = `${ORIGIN}/d/stranger/ferrets/b/chat`;
    expect(inAppTarget(plain, link(href), HERE, parse, daemon => daemon === 'd1')).toBeNull();
    expect(inAppTarget(plain, link(`${ORIGIN}/d/d1/ferrets/b/chat`), HERE, parse, daemon => daemon === 'd1')).toBe(
      '/d/d1/ferrets/b/chat',
    );
  });

  test('an own page in somebody’s words goes in whole, its query and its hash with it: the page reads them for a tab, nothing is done by them', () => {
    expect(inAppTarget(plain, link(`${ORIGIN}/d/d1/ferrets/a/chat?task=F12&tab=spec#top`), HERE, parse)).toBe(
      '/d/d1/ferrets/a/chat?task=F12&tab=spec#top',
    );
  });

  test('the same page again is taken too (the browser would reload it)', () => {
    expect(inAppTarget(plain, link(HERE.href), HERE, parse)).toBe('/d/d1/ferrets/a/chat');
  });

  test.each([
    ['a click another handler took', { ...plain, defaultPrevented: true }],
    ['a middle click', { ...plain, button: 1 }],
    ['ctrl (a new tab)', { ...plain, ctrlKey: true }],
    ['cmd (a new tab)', { ...plain, metaKey: true }],
    ['shift (a new window)', { ...plain, shiftKey: true }],
    ['alt (a download)', { ...plain, altKey: true }],
  ])('%s is the browser’s', (_name, click) => {
    expect(inAppTarget(click, link(`${ORIGIN}/d/d1/x`), HERE, parse)).toBeNull();
  });

  test.each([
    ['a new tab', link(`${ORIGIN}/d/d1/x`, { target: '_blank' })],
    ['a download', link(`${ORIGIN}/d/d1/x`, { download: true })],
    ['another origin', link('https://elsewhere.example/d/d1/x')],
    ['an address the route table does not know', link(`${ORIGIN}/manifest.webmanifest`)],
    ['a fragment on the page already on screen', link(`${HERE.href}#section`)],
    ['an external relation', link(`${ORIGIN}/d/d1/x`, { rel: 'noopener external' })],
  ])('%s is the browser’s', (_name, anchor) => {
    expect(inAppTarget(plain, anchor, HERE, parse)).toBeNull();
  });
});

const boardManifest = {
  id: 'board',
  title: 'Board',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['view'],
  ui: { screens: [{ id: 'board', path: 'board', nav: { label: 'Board', order: 1 } }] },
} as unknown as Manifest;

/** Whether the board screen holds an unsaved draft (what a form on a Save button reports to the leave guard). */
const draft = { dirty: false };
function Draft() {
  useReportUnsaved(draft.dirty);
  return null;
}

const boardApp = implementApp(boardManifest, {
  build: () => ({
    screens: {
      board: () => (
        <div>
          <Draft />
          <p data-testid="board">The board screen</p>
          <a data-testid="plain" href="/d/d1/board">
            plain
          </a>
          <a data-testid="new-tab" href="/d/d1/board" target="_blank" rel="noreferrer">
            new tab
          </a>
          <RouteLink data-testid="route-no-effect" to="/d/d1/board">
            route link without an effect
          </RouteLink>
          <a data-testid="own" href="/d/d1/board" onClick={event => event.preventDefault()}>
            own
          </a>
        </div>
      ),
    },
  }),
});

const surfaces: SurfaceEntry[] = [
  ...CORE,
  {
    id: 'board',
    title: 'Board',
    core: false,
    contract: 'h-board',
    consumes: [],
    manifest: boardManifest,
    app: boardApp as never,
  },
];

const browser: ShellWindow = {
  matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  document: { documentElement: document.documentElement },
};

const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
};

afterEach(() => {
  draft.dirty = false;
  window.history.replaceState({}, '', '/');
});

async function boot() {
  const transport = new FakeTransport((request: TransportRequest) => {
    if (request.path === '/v1/plugins') return json(inventoryOf(surfaces));
    if (request.path === '/v1/health') return json({ protocol: 1, version: '5.0.0' });
    return json({ error: 'none', code: 'not_found' }, 404);
  });
  const storage = memoryStore();
  const daemons = new DaemonList({ storage, now: () => 1 });
  daemons.add({ daemon: 'd1', machine: 'laptop', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
  const runtime = new ShellRuntime({ appVersion: '5.0.0', surfaces, daemons, connect: async () => transport });
  arriveAtList('/d/d1/board');
  runtime.connection('d1');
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
  const click = (id: string, init: MouseEventInit = {}): MouseEvent => {
    const found = view.container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    if (found === null) throw new Error(`no ${id}`);
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
    found.dispatchEvent(event);
    return event;
  };
  return { view, click };
}

describe('the shell takes a plain link click in its router', () => {
  test('a plain click moves the router and the document is not left; a new-tab link and a link that took its own click are untouched', async () => {
    const { view, click } = await boot();
    const before = window.history.length;
    await interact(async () => {
      expect(click('plain').defaultPrevented).toBe(true);
    });
    await settle();
    expect(window.history.length).toBe(before + 1);
    expect(window.location.pathname).toBe('/d/d1/board');
    await interact(async () => {
      expect(click('plain', { ctrlKey: true }).defaultPrevented).toBe(false);
      expect(click('new-tab').defaultPrevented).toBe(false);
    });
    const own = window.history.length;
    await interact(async () => void click('own'));
    expect(window.history.length).toBe(own);
    await view.unmount();
  });

  test('a RouteLink with no navigation effect is stepped by the shell, not swallowed', async () => {
    const { view, click } = await boot();
    const before = window.history.length;
    await interact(async () => {
      expect(click('route-no-effect').defaultPrevented).toBe(true);
    });
    await settle();
    expect(window.history.length).toBe(before + 1);
    await view.unmount();
  });

  test('a page with an unsaved draft is asked about first: Stay keeps it, Leave moves the router', async () => {
    draft.dirty = true;
    const { view, click } = await boot();
    const before = window.history.length;
    await interact(async () => {
      expect(click('plain').defaultPrevented).toBe(true);
    });
    await settle();
    const keep = document.querySelector<HTMLElement>('[data-unsaved-keep]');
    expect(keep).not.toBeNull();
    expect(window.history.length).toBe(before);
    await interact(async () => keep?.click());
    await settle();
    expect(window.history.length).toBe(before);
    await interact(async () => void click('plain'));
    await settle();
    await interact(async () => document.querySelector<HTMLElement>('[data-unsaved-discard]')?.click());
    await settle();
    expect(window.history.length).toBe(before + 1);
    await view.unmount();
  });
});
