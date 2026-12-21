import { afterEach, beforeAll, expect, test } from 'bun:test';
import { useEffect } from 'react';
import { HomeMachine } from '../../../src/hooks/home-machine.ts';
import { type DrawView, PluginLayoutHost } from '../../../src/hooks/layout-host.tsx';
import { fitOverlays, MAX_OVERLAYS, OverlayLayer, overlaysOf } from '../../../src/hooks/overlay-layer.tsx';
import type { LoadedPlugin } from '../../../src/loading/daemon-loader.ts';
import type { Route } from '../../../src/router/routes.ts';
import { ShellContext, type ShellModel } from '../../../src/shell/context.tsx';
import { interact, mount, type Mounted, registerDom } from '../../support/dom.ts';
import { entry, HASH_A, withClient } from '../loading/support.ts';

beforeAll(registerDom);
let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const overlay = (id: string, corner: string, width = 120, height = 80, order?: number) => ({
  id,
  corner,
  width,
  height,
  ...(order === undefined ? {} : { order }),
});
const plugin = (id: string, hooks: object, over: Partial<LoadedPlugin> = {}): LoadedPlugin => ({
  entry: entry(id, withClient(id, HASH_A)),
  resolution: { kind: 'fetched', hash: HASH_A, code: 'x', from: 'daemon' },
  described: { title: `${id} title`, panels: [], hooks } as never,
  ...over,
});

const LAYOUT = {
  id: 'wide',
  tree: {
    kind: 'split',
    axis: 'row',
    children: [
      { node: { kind: 'view', plugin: 'board', view: 'main', surface: 'screen' } },
      { node: { kind: 'view', plugin: 'notes', view: 'side', surface: 'panel' } },
    ],
  },
  theme: { accent: '#336699' },
};

interface Rig {
  readonly model: ShellModel;
  readonly home: HomeMachine;
  readonly set: (daemon: string, plugins: readonly LoadedPlugin[]) => void;
  /** Says why a plugin is blocked on one machine (`undefined` clears it). */
  readonly block: (daemon: string, plugin: string, line: string | undefined) => void;
  /** The machine has not answered yet: its plugin is blocked only because the list is unread. */
  readonly wait: (daemon: string, plugin: string, on: boolean) => void;
  /** The machine's connection is lost (`true`) or back (`false`). */
  readonly drop: (daemon: string, down: boolean) => void;
}

function rig(paired: readonly string[], byDaemon: Record<string, readonly LoadedPlugin[]> = {}): Rig {
  const home = new HomeMachine(null, () => paired);
  const plugins = { ...byDaemon };
  let changes = 0;
  const loading = {
    subscribe: () => () => undefined,
    version: () => changes,
    plugins: (daemon: string) => plugins[daemon] ?? [],
    wallOf: () => undefined,
  };
  const surfaces = [
    { id: 'board', manifest: { ui: { screens: [{ id: 'main' }], panels: [] } } },
    { id: 'notes', manifest: { ui: { screens: [], panels: [{ id: 'side' }] } } },
  ];
  const blocks = new Map<string, string>();
  const waits = new Set<string>();
  const down = new Set<string>();
  const runtime = {
    home,
    loading,
    surfaces,
    uiHidden: () => false,
    blockedLine: (daemon: string, plugin: string) => blocks.get(`${daemon}.${plugin}`),
    waiting: (daemon: string, plugin: string) => waits.has(`${daemon}.${plugin}`),
    connection: (daemon: string) => ({ kind: down.has(daemon) ? 'unreachable' : 'connected' }),
    subscribe: () => () => undefined,
    version: () => 0,
  };
  return {
    home,
    set: (daemon, list) => {
      plugins[daemon] = list;
      changes += 1;
    },
    wait: (daemon, plugin, on) => {
      if (on) {
        waits.add(`${daemon}.${plugin}`);
        blocks.set(`${daemon}.${plugin}`, 'Checking what this daemon offers…');
      } else {
        waits.delete(`${daemon}.${plugin}`);
        blocks.delete(`${daemon}.${plugin}`);
      }
      changes += 1;
    },
    drop: (daemon, isDown) => {
      if (isDown) {
        down.add(daemon);
        for (const plugin of ['board', 'notes']) blocks.set(`${daemon}.${plugin}`, 'This machine cannot be reached.');
      } else {
        down.delete(daemon);
        for (const plugin of ['board', 'notes']) blocks.delete(`${daemon}.${plugin}`);
      }
      changes += 1;
    },
    block: (daemon, plugin, line) => {
      if (line === undefined) blocks.delete(`${daemon}.${plugin}`);
      else blocks.set(`${daemon}.${plugin}`, line);
      changes += 1;
    },
    model: { runtime } as never,
  };
}

const text = (container: HTMLElement): string => container.textContent ?? '';

test('overlays: sized inside the app bounds, in declared order, at most three, none from a hidden or failed plugin', () => {
  const plugins = [
    plugin('b', { overlays: [overlay('big', 'top-left', 9_000, 9_000, 2)] }),
    plugin('a', { overlays: [overlay('one', 'bottom-right', 100, 60, 1), overlay('two', 'top-right')] }),
    plugin('c', { overlays: [overlay('three', 'bottom-left'), overlay('four', 'bottom-left')] }),
    plugin('hidden', { overlays: [overlay('h', 'top-left')] }),
    plugin('broken', {}, { described: { failed: 'x' } }),
    plugin('own', { overlays: [overlay('o', 'top-left')] }, { resolution: { kind: 'bundled', hash: HASH_A } }),
  ];
  const got = overlaysOf(plugins, id => id === 'hidden');
  expect(got.map(item => `${item.plugin}.${item.decl.id}`)).toEqual(['a.two', 'c.four', 'c.three']);
  expect(got).toHaveLength(MAX_OVERLAYS);
  expect(overlaysOf([plugins[0] as LoadedPlugin], () => false)[0]).toMatchObject({ width: 480, height: 360 });
});

test('a machine that is not home cannot show an overlay; the home machine does, and switching machines changes nothing', async () => {
  const s = rig(['a', 'b'], {
    a: [plugin('notes', { overlays: [overlay('cat', 'bottom-right')] })],
    b: [plugin('board', { overlays: [overlay('dog', 'top-left')] })],
  });
  view = await mount(
    <ShellContext.Provider value={s.model}>
      <OverlayLayer />
    </ShellContext.Provider>,
  );
  // Two machines and none picked: nothing is drawn from either.
  expect(view.container.querySelector('[data-plugin-overlays]')).toBeNull();
  await interact(() => s.home.choose('a'));
  expect(view.container.querySelector('[data-plugin-overlay="notes.cat"]')).not.toBeNull();
  expect(view.container.querySelector('[data-plugin-overlay="board.dog"]')).toBeNull();
  const box = view.container.querySelector('[data-plugin-overlay="notes.cat"]') as HTMLElement;
  expect(box.getAttribute('data-corner')).toBe('bottom-right');
  // Bottom boxes stand above the strip kept free for a ferret's message box.
  expect(box.style.bottom).toBe('192px');
  expect(box.style.right).toContain('safe-area-inset-right');
  // The home machine stays home however the person moves between machines; a different pick moves it.
  await interact(() => s.home.choose('b'));
  expect(view.container.querySelector('[data-plugin-overlay="notes.cat"]')).toBeNull();
  expect(view.container.querySelector('[data-plugin-overlay="board.dog"]')).not.toBeNull();
  await interact(() => s.home.choose(undefined));
  expect(view.container.querySelector('[data-plugin-overlays]')).toBeNull();
});

const screen = (daemon: string): Route => ({ kind: 'screen', daemon, screen: 'main', params: {} }) as never;
const settings: Route = { kind: 'device-settings' } as never;
const draw = (node: { plugin: string; view: string }, daemon: string) => (
  <span data-leaf="">{`${node.plugin}.${node.view}@${daemon}`}</span>
);
/** A leaf that fails to draw on the machine on screen: it tells its host why, as the app's own view does. */
function Failing({ why, onUnavailable }: { readonly why: string; readonly onUnavailable: (reason: string) => void }) {
  useEffect(() => onUnavailable(why), [why, onUnavailable]);
  return <span data-leaf-broken="">broken</span>;
}

function host(s: Rig, route: Route, daemon: string | undefined, drawLeaf: DrawView = draw) {
  return (
    <ShellContext.Provider value={s.model}>
      <PluginLayoutHost daemon={daemon} draw={drawLeaf} route={route}>
        <p data-normal="">normal page</p>
      </PluginLayoutHost>
    </ShellContext.Provider>
  );
}

test('the plugin layout is off by default, and Settings and other pages are never replaced', async () => {
  const s = rig(['a'], { a: [plugin('notes', { layout: LAYOUT })] });
  view = await mount(host(s, screen('a'), 'a'));
  expect(text(view.container)).toBe('normal page');
  await interact(() => s.home.setLayoutOn(true));
  expect(view.container.querySelector('[data-plugin-layout]')).not.toBeNull();
  await view.render(host(s, settings, 'a'));
  expect(text(view.container)).toBe('normal page');
  await view.render(host(s, screen('a'), undefined));
  expect(text(view.container)).toBe('normal page');
});

test('on, the layout draws the views of the machine on screen, the plugin can be on another home, and colours stay in its area', async () => {
  const s = rig(['a', 'b'], { a: [plugin('notes', { layout: LAYOUT })], b: [] });
  s.home.choose('a');
  s.home.setLayoutOn(true);
  view = await mount(host(s, screen('b'), 'b'));
  const leaves = [...view.container.querySelectorAll('[data-leaf]')].map(node => node.textContent);
  expect(leaves).toEqual(['board.main@b', 'notes.side@b']);
  const area = view.container.querySelector('[data-plugin-layout]') as HTMLElement;
  expect(area.style.getPropertyValue('--accent')).toBe('#336699');
  expect(text(view.container)).toContain('Layout from notes title');
  expect(view.container.querySelector('[data-normal]')).toBeNull();
  // Moving to the other machine on screen changes nothing about who may offer the layout.
  await view.render(host(s, screen('a'), 'a'));
  expect([...view.container.querySelectorAll('[data-leaf]')].map(node => node.textContent)).toEqual([
    'board.main@a',
    'notes.side@a',
  ]);
});

test('a machine that is not home cannot offer a layout', async () => {
  const s = rig(['a', 'b'], { a: [], b: [plugin('notes', { layout: LAYOUT })] });
  s.home.choose('a');
  s.home.setLayoutOn(true);
  view = await mount(host(s, screen('b'), 'b'));
  expect(view.container.querySelector('[data-plugin-layout]')).toBeNull();
  expect(text(view.container)).toContain('offers no layout right now');
  expect(view.container.querySelector('[data-normal]')).not.toBeNull();
});

test('no home machine, a layout naming a missing view, or a broken plugin falls back to the normal page with the reason', async () => {
  const s = rig(['a', 'b'], { a: [plugin('notes', { layout: LAYOUT })] });
  s.home.setLayoutOn(true);
  view = await mount(host(s, screen('a'), 'a'));
  expect(text(view.container)).toContain('Choose a home machine');
  // A notice that already shows the normal page does not offer "Use normal layout": it offers to stop trying the layout.
  expect(view.container.querySelector('[data-use-normal-layout]')?.textContent).toBe('Turn off plugin layout');
  expect(view.container.querySelector('[data-normal]')).not.toBeNull();
  await interact(() => s.home.choose('a'));
  expect(view.container.querySelector('[data-plugin-layout]')).not.toBeNull();
  const bad = { ...LAYOUT, tree: { kind: 'view', plugin: 'ghost', view: 'x', surface: 'screen' } };
  s.set('a', [plugin('notes', { layout: bad })]);
  await view.render(host(s, screen('a'), 'a'));
  expect(text(view.container)).toContain('names a view this app lacks');
  s.set('a', [plugin('notes', {}, { described: { failed: 'did not build' } })]);
  await view.render(host(s, screen('a'), 'a'));
  expect(text(view.container)).toContain('offers no layout right now');
  expect(view.container.querySelector('[data-normal]')).not.toBeNull();
});

test('"Use normal layout" turns the switch off at once, from the bar and from every fallback line', async () => {
  const s = rig(['a'], { a: [plugin('notes', { layout: LAYOUT })] });
  s.home.setLayoutOn(true);
  view = await mount(host(s, screen('a'), 'a'));
  const mounted = view;
  await interact(() => (mounted.container.querySelector('[data-use-normal-layout]') as HTMLButtonElement).click());
  expect(s.home.layoutOn()).toBe(false);
  expect(text(view.container)).toBe('normal page');
  s.set('a', []);
  s.home.setLayoutOn(true);
  await view.render(host(s, screen('a'), 'a'));
  await interact(() => (mounted.container.querySelector('[data-use-normal-layout]') as HTMLButtonElement).click());
  expect(s.home.layoutOn()).toBe(false);
});

test('a layout is used only if every view is available on the machine on screen; another machine gets a fresh chance', async () => {
  const s = rig(['a', 'b'], { a: [plugin('notes', { layout: LAYOUT })], b: [] });
  s.home.choose('a');
  s.home.setLayoutOn(true);
  s.block('b', 'notes', 'Notes is not installed on this machine.');
  view = await mount(host(s, screen('b'), 'b'));
  expect(view.container.querySelector('[data-plugin-layout]')).toBeNull();
  expect(text(view.container)).toContain(
    'cannot be shown on this machine: notes: Notes is not installed on this machine.',
  );
  expect(view.container.querySelector('[data-normal]')).not.toBeNull();
  // The same layout on a machine where its views are all available is drawn.
  await view.render(host(s, screen('a'), 'a'));
  expect(view.container.querySelector('[data-plugin-layout]')).not.toBeNull();
});

test('a view that fails to draw sends the layout back to the normal page and says why; the next machine tries again', async () => {
  const s = rig(['a', 'b'], { a: [plugin('notes', { layout: LAYOUT })], b: [] });
  s.home.choose('a');
  s.home.setLayoutOn(true);
  const breaks =
    (broken: string) =>
    (node: { plugin: string; view: string }, daemon: string, onUnavailable: (why: string) => void) =>
      daemon === broken && node.plugin === 'notes' ? (
        <Failing onUnavailable={onUnavailable} why="notes stopped working" />
      ) : (
        draw(node, daemon)
      );
  view = await mount(host(s, screen('b'), 'b', breaks('b')));
  expect(view.container.querySelector('[data-plugin-layout]')).toBeNull();
  expect(text(view.container)).toContain('cannot be shown on this machine: notes stopped working.');
  expect(view.container.querySelector('[data-normal]')).not.toBeNull();
  await view.render(host(s, screen('a'), 'a', breaks('b')));
  expect(view.container.querySelector('[data-plugin-layout]')).not.toBeNull();
  // "Use normal layout" also forgets the failure, so turning the layout on again tries it again.
  await view.render(host(s, screen('b'), 'b', breaks('b')));
  const current = view;
  await interact(() => (current.container.querySelector('[data-use-normal-layout]') as HTMLButtonElement).click());
  expect(s.home.layoutOn()).toBe(false);
});

const overlayRig = () =>
  rig(['a'], {
    a: [plugin('notes', { overlays: [overlay('one', 'bottom-right', 9_000, 9_000), overlay('two', 'top-left')] })],
  });

test("every overlay box carries the app's own line naming the plugin, and Hide removes just that one", async () => {
  const s = overlayRig();
  view = await mount(
    <ShellContext.Provider value={s.model}>
      <OverlayLayer draw={() => <i data-plugin-content="" />} />
    </ShellContext.Provider>,
  );
  const lines = [...view.container.querySelectorAll('[data-overlay-attribution]')].map(node => node.textContent);
  expect(lines).toEqual(['notes· from pluginHide', 'notes· from pluginHide']);
  // The name comes first, in its own element, and the words around it are the part that gives way when there is no room.
  const names = [...view.container.querySelectorAll('[data-overlay-plugin]')].map(node => node.textContent);
  expect(names).toEqual(['notes', 'notes']);
  // The plugin's content sits below the app's line, never beside or above it.
  const box = view.container.querySelector('[data-plugin-overlay="notes.one"]') as HTMLElement;
  expect(box.firstElementChild?.getAttribute('data-overlay-attribution')).toBe('');
  expect(box.style.width).toBe('480px');
  const current = view;
  await interact(() => (current.container.querySelector('[data-overlay-hide]') as HTMLButtonElement).click());
  expect(view.container.querySelectorAll('[data-plugin-overlay]')).toHaveLength(1);
});

test('overlays are not drawn where the app says so, and wait for their region to be measured', async () => {
  const s = overlayRig();
  const element = document.createElement('div');
  view = await mount(
    <ShellContext.Provider value={s.model}>
      <OverlayLayer hidden region={element} />
    </ShellContext.Provider>,
  );
  expect(view.container.querySelector('[data-plugin-overlays]')).toBeNull();
  await view.render(
    <ShellContext.Provider value={s.model}>
      <OverlayLayer region={element} />
    </ShellContext.Provider>,
  );
  const layer = view.container.querySelector('[data-plugin-overlays]') as HTMLElement;
  expect(layer.className).toContain('pointer-events-none');
  // Confined to the region's rectangle, not the window.
  expect(layer.style.left).toBe('0px');
  expect(layer.style.inset).toBe('');
});

test('overlay sizes are fitted so no two boxes can touch, one per corner, whatever is asked', () => {
  const placed = overlaysOf(
    [
      plugin('p', {
        overlays: [
          overlay('a', 'top-left', 9_000, 9_000, 1),
          overlay('b', 'top-left', 100, 50, 2),
          overlay('c', 'bottom-left', 9_000, 9_000, 3),
        ],
      }),
    ],
    () => false,
  );
  for (const area of [
    { width: 390, height: 700 },
    { width: 1_000, height: 800 },
    { width: 120, height: 600 },
  ]) {
    const fitted = fitOverlays(placed, area, 56, 192);
    expect(fitted.map(item => item.decl.id)).toEqual(['a', 'c']);
    const [top, bottom] = fitted;
    if (top === undefined || bottom === undefined) throw new Error('two boxes');
    expect(top.width).toBeLessThanOrEqual(Math.max(48, Math.floor((area.width - 24) / 2)));
    // Stacked in one column, the top box ends above where the bottom box begins (44 px app line + 2 px border each).
    const topEnd = 56 + 44 + 2 + top.height;
    const bottomStart = area.height - 192 - (44 + 2 + bottom.height);
    expect(topEnd).toBeLessThanOrEqual(bottomStart);
  }
});

/** A leaf that counts how many times it was mounted, so a swap to the normal page and back shows as a remount. */
const counting = (counter: { mounts: number }): DrawView =>
  function Counted(node, daemon) {
    return <CountedLeaf counter={counter} label={`${node.plugin}.${node.view}@${daemon}`} />;
  };
function CountedLeaf({ counter, label }: { readonly counter: { mounts: number }; readonly label: string }) {
  useEffect(() => {
    counter.mounts += 1;
  }, [counter]);
  return <span data-leaf="">{label}</span>;
}

test('a cold start on a slow machine, then it answers: the layout stays, no notice, no remount', async () => {
  const s = rig(['a'], { a: [plugin('notes', { layout: LAYOUT })] });
  s.home.setLayoutOn(true);
  s.wait('a', 'board', true);
  s.wait('a', 'notes', true);
  const counter = { mounts: 0 };
  view = await mount(host(s, screen('a'), 'a', counting(counter)));
  expect(view.container.querySelector('[data-plugin-layout]')).not.toBeNull();
  expect(view.container.querySelector('[data-plugin-layout-notice]')).toBeNull();
  expect(counter.mounts).toBe(2);
  s.wait('a', 'board', false);
  s.wait('a', 'notes', false);
  await view.render(host(s, screen('a'), 'a', counting(counter)));
  expect(view.container.querySelector('[data-plugin-layout]')).not.toBeNull();
  expect(view.container.querySelector('[data-plugin-layout-notice]')).toBeNull();
  expect(counter.mounts, 'the same two views, never mounted again').toBe(2);
});

test('a drop and a reconnect after the layout was drawn keeps the layout and its views; a cold unreachable machine does not show it', async () => {
  const s = rig(['a', 'b'], { a: [plugin('notes', { layout: LAYOUT })], b: [] });
  s.home.choose('a');
  s.home.setLayoutOn(true);
  const counter = { mounts: 0 };
  view = await mount(host(s, screen('a'), 'a', counting(counter)));
  expect(counter.mounts).toBe(2);
  s.drop('a', true);
  await view.render(host(s, screen('a'), 'a', counting(counter)));
  expect(view.container.querySelector('[data-plugin-layout]'), 'kept while the machine is out of reach').not.toBeNull();
  expect(view.container.querySelector('[data-plugin-layout-notice]')).toBeNull();
  s.drop('a', false);
  await view.render(host(s, screen('a'), 'a', counting(counter)));
  expect(view.container.querySelector('[data-plugin-layout]')).not.toBeNull();
  expect(counter.mounts, 'no remount across the drop').toBe(2);
  // A machine that was never reached has drawn nothing to keep: it is shown the normal page, with the reason.
  s.drop('b', true);
  await view.render(host(s, screen('b'), 'b', counting(counter)));
  expect(view.container.querySelector('[data-plugin-layout]')).toBeNull();
  expect(text(view.container)).toContain('This machine cannot be reached.');
});
