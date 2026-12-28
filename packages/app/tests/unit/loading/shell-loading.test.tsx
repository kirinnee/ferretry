import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { implementApp } from '@ferretry/kernel/manifest';
import { storedOverrides } from '../../../src/layout/device-layout.ts';
import { useEffect } from 'react';
import { FerretWorkspace } from '../../../src/shell/ferret-workspace.tsx';
import { PanelSlot } from '../../../src/shell/views.tsx';
import { useViewPlace } from '../../../src/shell/view-place.tsx';
import { sidePaneOpen } from '../../../src/shell/side-pane-open.ts';
import { forgetSideTabs } from '../../../src/shell/side-tab-row.tsx';
import { APP_STORAGE } from '../../../src/storage/names.ts';
import { memoryStore, writeRecord } from '../../../src/storage/records.ts';
import { interact, type Mounted } from '../../support/dom.ts';
import { bootApp, entryOf, manifestOf, pass, route, settle } from '../shell/frame-fixtures.tsx';
import { entry as listEntry, hex, makeDaemon, type TestDaemon, withClient } from './support.ts';

/**
 * THE APP OVER TWO MACHINES, one of which serves a plugin the app does not ship (docs/code-plugins.md): the list is read
 * and verified against the key each machine was PAIRED with, the half is fetched and hash-checked, and its panel appears
 * on THAT machine's ferret page and on no other's; a changed list swaps the half's frame in place.
 *
 * A browser frame cannot run here (happy-dom has no sandboxed documents), so the one thing a frame says — what the half
 * offers — is told to the loader by hand, as the hidden describe frame would. The frame itself, its wall and the real
 * browser are `tests/integration/plugin-frame.security.test.ts`.
 */

/** happy-dom would try to load a sealed shell it cannot run: the frame's `src` is only recorded, as a real frame's is set last. */
const original = Object.getOwnPropertyDescriptor(window.HTMLIFrameElement.prototype, 'src');
beforeAll(() => {
  Object.defineProperty(window.HTMLIFrameElement.prototype, 'src', {
    configurable: true,
    get(this: { __src?: string }) {
      return this.__src ?? '';
    },
    set(this: { __src?: string }, value: string) {
      this.__src = value;
    },
  });
});
afterAll(() => {
  if (original !== undefined) Object.defineProperty(window.HTMLIFrameElement.prototype, 'src', original);
});

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

const pageManifest = manifestOf('ferretpage', {
  ui: {
    screens: [{ id: 'page', path: 'page', nav: { label: 'Page', order: 1 } }],
    panels: [{ id: 'note', slot: 'ferret.side', order: 10 }],
  },
});
/** The ferret page of whichever machine the address names. */
function Page() {
  const daemon = useViewPlace()?.daemon ?? '';
  return (
    <>
      <FerretWorkspace chat={<p data-testid="chat">chat</p>} daemon={daemon} subject="zoe" />
      <PanelSlot daemon={daemon} slot="card.detail" />
      {/* The Vault's code-card slot (`panels.tsx` asks for a machine's panels in it, as every PanelSlot does). */}
      <div data-testid="codes-slot">
        <PanelSlot daemon={daemon} slot="vault.input-card-codes" />
      </div>
    </>
  );
}
const pageEntry = () =>
  entryOf(
    pageManifest,
    implementApp(pageManifest, {
      build: () => ({
        screens: { page: Page },
        panels: { note: () => <p data-testid="note">note</p> },
      }),
    }),
  );
const hostManifest = manifestOf('plugin-host');

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
  sidePaneOpen.set(false);
  forgetSideTabs();
});

/** The layout in force: it NAMES the ferret side slot's panels, so that slot shows exactly them. */
const layout = (named: readonly string[]) => {
  const storage = memoryStore();
  writeRecord(
    storage,
    APP_STORAGE.layout,
    storedOverrides({
      nav: { style: 'list', items: ['page'] },
      side: { holds: 'panels' },
      'composer.tools': [],
      panels: { 'ferret.side': [...named] },
    }),
  );
  return storage;
};

/** A side panel is mounted when it is first on show: open it through the shared + menu, as a person does. */
const showPanel = async (page: HTMLElement, label: string): Promise<void> => {
  await interact(() => page.querySelector<HTMLButtonElement>('[data-phone-new-tab]')?.click());
  const item = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
    node => node.textContent?.trim() === label,
  );
  if (item === undefined) throw new Error(`no "${label}" in the + menu`);
  await interact(() => item.click());
  await settle();
};

const DESCRIBED = { title: 'Hello', panels: [{ id: 'main', slot: 'ferret.side', order: 30 }] };

async function twoMachines(on: 'a' | 'b' = 'a', named: readonly string[] = ['note', 'hello.main']) {
  const a: TestDaemon = await makeDaemon();
  const b: TestDaemon = await makeDaemon();
  sidePaneOpen.set(true);
  // One page per machine: the page plugin is built per daemon, so each draws its own ferret page.
  const surfaces = [entryOf(hostManifest, undefined), pageEntry()];
  const app = await bootApp({
    surfaces,
    machines: [a.daemonId, b.daemonId],
    path: `/d/${(on === 'a' ? a : b).daemonId}/page`,
    storage: layout(named),
  });
  view = app.view;
  return { app, a, b };
}

/** What machine A serves: a plugin `hello` whose client half is `code`. */
async function serve(
  app: Awaited<ReturnType<typeof twoMachines>>['app'],
  daemon: TestDaemon,
  id: string,
  code: string,
  extra: { version?: string } = {},
) {
  const hash = await hex(enc(code));
  const url = `/v1/plugins/${id}/client/${hash}.js`;
  const machine = app.machine(daemon.daemonId);
  machine.answers.set(
    'GET /v1/plugins/list',
    await daemon.list([listEntry(id, { version: extra.version ?? '1.0.0', ...withClient(id, hash) })]),
  );
  machine.answers.set(`GET ${url}`, code);
  return hash;
}

describe('a plugin one machine serves', () => {
  test("is fetched, verified against the paired key and shows its panel on THAT machine's ferret page only", async () => {
    const { app, a, b } = await twoMachines();
    await serve(app, a, 'hello', 'export default {}');
    // Machine B answers a list too — with no plugin in it.
    app.machine(b.daemonId).answers.set('GET /v1/plugins/list', await b.list([]));
    await interact(() => app.runtime.loading.loaderOf(a.daemonId)?.refresh());
    await interact(() => app.runtime.loading.loaderOf(b.daemonId)?.refresh());
    await settle();
    const onA = app.runtime.loading.plugins(a.daemonId);
    expect(onA.map(p => [p.entry.id, p.resolution.kind])).toEqual([['hello', 'fetched']]);
    expect(app.runtime.loading.plugins(b.daemonId)).toEqual([]);

    // The hidden describe frame would say what the half offers.
    const served = onA[0]?.resolution as { hash: string };
    await interact(async () =>
      app.runtime.loading.loaderOf(a.daemonId)?.noteDescribed('hello', served.hash, DESCRIBED),
    );
    await settle();
    const page = app.view.container;
    await showPanel(page, 'Main');
    expect(page.querySelector('[data-panel="hello.main"] iframe[data-plugin-frame="hello"]')).not.toBeNull();
    const frame = page.querySelector<HTMLIFrameElement>('iframe[data-plugin-frame="hello"]');
    if (frame === null) throw new Error('no frame');
    // THE WALL: sealed, opaque origin, nothing else granted.
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(frame.src).toBe('/plugin-frame.html');

    // The same page on machine B has no such panel: a plugin of one machine never shows on another's ferrets.
    expect(app.runtime.loading.loaderOf(b.daemonId)?.snapshot.plugins).toEqual([]);
  });

  test("the same plugin is NOT drawn on another machine's ferret page", async () => {
    const { app, a, b } = await twoMachines('b');
    // Machines connect as they are used: machine A is asked for, so it is up beside the one on screen.
    await interact(async () => void app.runtime.connection(a.daemonId));
    await settle();
    const hash = await serve(app, a, 'hello', 'export default {}');
    app.machine(b.daemonId).answers.set('GET /v1/plugins/list', await b.list([]));
    await interact(() => app.runtime.loading.loaderOf(a.daemonId)?.refresh());
    await interact(() => app.runtime.loading.loaderOf(b.daemonId)?.refresh());
    await interact(async () => app.runtime.loading.loaderOf(a.daemonId)?.noteDescribed('hello', hash, DESCRIBED));
    await settle();
    // Machine A really serves and describes it; the page open is machine B's.
    expect(app.runtime.loading.plugins(a.daemonId)).toHaveLength(1);
    expect(app.view.container.querySelector('[data-testid="chat"]')).not.toBeNull();
    expect(app.view.container.querySelector('[data-panel="hello.main"]')).toBeNull();
    expect(app.view.container.querySelector('iframe[data-plugin-frame]')).toBeNull();
  });

  test('a list signed by another key is refused: nothing from that machine is fetched or shown', async () => {
    const { app, a, b } = await twoMachines();
    // Machine A's address answers with a list that MACHINE B signed (a daemon swapped behind the address).
    const code = 'export default {}';
    const hash = await hex(enc(code));
    app
      .machine(a.daemonId)
      .answers.set(
        'GET /v1/plugins/list',
        await b.list([listEntry('hello', withClient('hello', hash))], { daemonId: a.daemonId }),
      );
    app.machine(a.daemonId).answers.set(`GET /v1/plugins/hello/client/${hash}.js`, code);
    await interact(() => app.runtime.loading.loaderOf(a.daemonId)?.refresh());
    await settle();
    expect(app.runtime.loading.loaderOf(a.daemonId)?.snapshot).toMatchObject({ status: 'refused', plugins: [] });
    expect(
      app
        .machine(a.daemonId)
        .transport.paths()
        .some(p => p.includes('/client/')),
    ).toBe(false);
    expect(app.view.container.querySelector('iframe[data-plugin-frame]')).toBeNull();
  });

  test("LIVE SWAP: the daemon's list-changed event swaps the half's frame in place, with no reload", async () => {
    const { app, a } = await twoMachines();
    const first = await serve(app, a, 'hello', 'export default { v: 1 }');
    await interact(() => app.runtime.loading.loaderOf(a.daemonId)?.refresh());
    await interact(async () => app.runtime.loading.loaderOf(a.daemonId)?.noteDescribed('hello', first, DESCRIBED));
    await settle();
    await showPanel(app.view.container, 'Main');
    const before = app.view.container.querySelector<HTMLIFrameElement>('iframe[data-plugin-frame="hello"]');
    expect(before).not.toBeNull();
    const location = window.location.href;

    // The owner approved a new version; the daemon says so on its feed.
    const second = await serve(app, a, 'hello', 'export default { v: 2 }', { version: '1.1.0' });
    expect(second).not.toBe(first);
    await interact(async () =>
      app.machine(a.daemonId).transport.emit({ name: 'plugin-host.list-changed', payload: { generation: 2 } }),
    );
    // The list is checked and the half is hashed on the crypto threads, which a busy machine keeps waiting: each round gives them
    // real time too, not only turns of the event loop. The assertion says what must be there.
    for (
      let round = 0;
      round < 200 && app.runtime.loading.plugins(a.daemonId)[0]?.entry.version !== '1.1.0';
      round += 1
    ) {
      await settle();
      await interact(() => Bun.sleep(5));
    }
    expect(
      app.runtime.loading.plugins(a.daemonId).map(p => [p.entry.version, (p.resolution as { hash: string }).hash]),
    ).toEqual([['1.1.0', second]]);
    // The new half is described again (its own hash), and the panel is drawn from it in a NEW frame.
    await interact(async () => app.runtime.loading.loaderOf(a.daemonId)?.noteDescribed('hello', second, DESCRIBED));
    await settle();
    const after = app.view.container.querySelector<HTMLIFrameElement>('iframe[data-plugin-frame="hello"]');
    expect(after).not.toBeNull();
    expect(after).not.toBe(before);
    expect(before?.isConnected).toBe(false);
    expect(window.location.href).toBe(location);
  });

  test('a plugin removed from the list takes its panel with it', async () => {
    const { app, a } = await twoMachines();
    const hash = await serve(app, a, 'hello', 'export default {}');
    await interact(() => app.runtime.loading.loaderOf(a.daemonId)?.refresh());
    await interact(async () => app.runtime.loading.loaderOf(a.daemonId)?.noteDescribed('hello', hash, DESCRIBED));
    await settle();
    expect(app.view.container.querySelector('[data-panel="hello.main"]')).not.toBeNull();
    app.machine(a.daemonId).answers.set('GET /v1/plugins/list', await a.list([]));
    await interact(() => app.runtime.loading.loaderOf(a.daemonId)?.refresh());
    await settle();
    expect(app.view.container.querySelector('[data-panel="hello.main"]')).toBeNull();
  });
});

describe('where a fetched half may draw', () => {
  const REACHING = {
    title: 'Hello',
    panels: [
      { id: 'main', slot: 'ferret.side', order: 30 },
      { id: 'codes', slot: 'vault.input-card-codes', order: 1 },
      { id: 'note', slot: 'access.device-note', order: 1 },
      { id: 'sign', slot: 'ferretpage.sign-in', order: 1 },
      { id: 'own', slot: 'hello.extras', order: 1 },
      { id: 'detail', slot: 'card.detail', order: 1 },
    ],
  };

  test('never in a slot a security-path or shipped plugin owns; a slot of its own, and a shell slot, are open', async () => {
    const { app, a } = await twoMachines();
    const hash = await serve(app, a, 'hello', 'export default {}');
    await interact(() => app.runtime.loading.loaderOf(a.daemonId)?.refresh());
    await interact(async () => app.runtime.loading.loaderOf(a.daemonId)?.noteDescribed('hello', hash, REACHING));
    await settle();
    const page = app.view.container;
    await showPanel(page, 'Main');
    expect(page.querySelector('[data-panel="hello.main"]')).not.toBeNull();
    const hub = app.runtime.loading;
    expect(hub.slotOpen('ferret.side')).toBe(true);
    expect(hub.slotOpen('settings')).toBe(true);
    expect(hub.slotOpen('hello.extras')).toBe(true);
    expect(hub.slotOpen('vault.input-card-codes')).toBe(false);
    expect(hub.slotOpen('access.device-note')).toBe(false);
    expect(hub.slotOpen('ferretpage.sign-in')).toBe(false);
    // RENDERED, not only decided: the code card's slot draws no frame of the half's, while a slot that is open draws one.
    const codes = page.querySelector('[data-testid="codes-slot"]');
    expect(codes).not.toBeNull();
    expect(codes?.querySelector('iframe')).toBeNull();
    expect(codes?.querySelector('[data-panel]')).toBeNull();
    expect(page.querySelector('[data-panel="hello.detail"] iframe[data-plugin-frame="hello"]')).not.toBeNull();
    expect(page.querySelectorAll('iframe[data-plugin-frame]').length).toBe(2);
  });

  test('never in a slot the layout names without it: the slot shows exactly what the layout lists', async () => {
    const { app, a } = await twoMachines('a', ['note']);
    const hash = await serve(app, a, 'hello', 'export default {}');
    await interact(() => app.runtime.loading.loaderOf(a.daemonId)?.refresh());
    await interact(async () => app.runtime.loading.loaderOf(a.daemonId)?.noteDescribed('hello', hash, DESCRIBED));
    await settle();
    expect(app.runtime.loading.plugins(a.daemonId)).toHaveLength(1);
    expect(app.view.container.querySelector('[data-panel="ferretpage.note"]')).not.toBeNull();
    expect(app.view.container.querySelector('[data-panel="hello.main"]')).toBeNull();
    expect(app.view.container.querySelector('iframe[data-plugin-frame]')).toBeNull();
  });

  test('an older list than one this machine already showed is refused: a replay cannot roll the plugins back', async () => {
    const { app, a } = await twoMachines();
    const machine = app.machine(a.daemonId);
    const code = 'export default {}';
    const hash = await hex(enc(code));
    machine.answers.set(`GET /v1/plugins/hello/client/${hash}.js`, code);
    const entries = [listEntry('hello', withClient('hello', hash))];
    const refresh = async () => {
      await interact(() => app.runtime.loading.loaderOf(a.daemonId)?.refresh());
      return app.runtime.loading.loaderOf(a.daemonId)?.snapshot;
    };
    machine.answers.set('GET /v1/plugins/list', await a.list(entries, { signedAt: '2026-12-17T20:00:00.000Z' }));
    expect(await refresh()).toMatchObject({ status: 'ready' });
    // The same instant again is the same list read twice.
    expect(await refresh()).toMatchObject({ status: 'ready' });
    // A newer list is accepted and becomes the one to beat.
    machine.answers.set('GET /v1/plugins/list', await a.list(entries, { signedAt: '2026-12-17T21:00:00.000Z' }));
    expect(await refresh()).toMatchObject({ status: 'ready' });
    // The first list again: it verifies (it WAS signed), but it is older than what was shown, so nothing in it runs.
    machine.answers.set('GET /v1/plugins/list', await a.list(entries, { signedAt: '2026-12-17T20:00:00.000Z' }));
    expect(await refresh()).toMatchObject({ status: 'refused', plugins: [] });
  });
});

describe('a slot the layout does not name', () => {
  test('shows the panels a machine serves for it, in order, and only on that machine', async () => {
    const { app, a } = await twoMachines();
    const hash = await serve(app, a, 'hello', 'export default {}');
    await interact(() => app.runtime.loading.loaderOf(a.daemonId)?.refresh());
    await interact(async () =>
      app.runtime.loading.loaderOf(a.daemonId)?.noteDescribed('hello', hash, {
        title: 'Hello',
        panels: [
          { id: 'second', slot: 'card.detail', order: 20 },
          { id: 'first', slot: 'card.detail', order: 10 },
        ],
      }),
    );
    await settle();
    const drawn = [...app.view.container.querySelectorAll('[data-panel^="hello."]')].map(panel =>
      panel.getAttribute('data-panel'),
    );
    expect(drawn).toEqual(['hello.first', 'hello.second']);
  });
});

describe('when the signed list is asked for', () => {
  const LIST = 'GET /v1/plugins/list';
  const ROWS = 'GET /v1/reader/rows';
  const readerManifest = manifestOf('reader', {
    actions: { routes: [route(ROWS)] },
    ui: { screens: [{ id: 'page', path: 'page', nav: { label: 'Page', order: 1 } }] },
  });
  /** A page that reads its rows as it opens. */
  const reader = entryOf(
    readerManifest,
    implementApp(readerManifest, {
      build: ({ client }) => ({
        screens: {
          page: () => {
            useEffect(() => void client.call(ROWS).catch(() => undefined), []);
            return <p>rows</p>;
          },
        },
      }),
    }),
  );
  const boot = async (holdReads: Promise<unknown>) => {
    const { daemonId } = await makeDaemon();
    const app = await bootApp({ surfaces: [reader], machines: [daemonId], path: `/d/${daemonId}/page`, holdReads });
    view = app.view;
    const { transport } = app.machine(daemonId);
    return { transport, lists: () => transport.paths().filter(path => path === LIST).length };
  };

  test('the first one of a page goes after what the page itself reads, and a later one goes at once', async () => {
    let answer!: () => void;
    const { transport, lists } = await boot(
      new Promise<void>(resolve => {
        answer = resolve;
      }),
    );
    expect(transport.paths()).toContain(ROWS);
    expect(lists()).toBe(0);
    answer();
    await settle();
    expect(lists()).toBe(1);
    transport.reconnect();
    await settle();
    expect(lists()).toBe(2);
  });

  test('a read that is never answered does not keep it away', async () => {
    const { lists } = await boot(new Promise(() => undefined));
    expect(lists()).toBe(0);
    await pass(1_000);
    expect(lists()).toBe(1);
  });
});
