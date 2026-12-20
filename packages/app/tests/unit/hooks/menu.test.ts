import { expect, test } from 'bun:test';
import { HookBus } from '../../../src/hooks/bus.ts';
import { MAX_ENTRIES_PER_MENU, menuEntries } from '../../../src/hooks/menu-entries.ts';
import { pluginMenuItems } from '../../../src/hooks/use-plugin-menu.ts';
import type { LoadedPlugin } from '../../../src/loading/daemon-loader.ts';
import { entry, HASH_A, withClient } from '../loading/support.ts';

const plugin = (id: string, hooks: object | undefined, over: Partial<LoadedPlugin> = {}): LoadedPlugin => ({
  entry: entry(id, withClient(id, HASH_A)),
  resolution: { kind: 'fetched', hash: HASH_A, code: 'x', from: 'daemon' },
  described: { title: id, panels: [], ...(hooks === undefined ? {} : { hooks }) } as never,
  ...over,
});
const menu = (id: string, on: string, label: string, order?: number) => ({
  id,
  on,
  label,
  ...(order === undefined ? {} : { order }),
});

test('entries for one menu come from live fetched plugins, in declared order, then plugin, then entry', () => {
  const plugins = [
    plugin('zeta', { contextMenus: [menu('b', 'terminal', 'Zeta B'), menu('x', 'task', 'Not here')] }),
    plugin('alpha', { contextMenus: [menu('late', 'terminal', 'Alpha late', 5), menu('a', 'terminal', 'Alpha A')] }),
    plugin('quiet', { contextMenus: [menu('q', 'terminal', 'Quiet')] }),
    plugin('plain', undefined),
    plugin('broken', undefined, { described: { failed: 'did not build' } }),
    plugin('nodesc', undefined, { described: undefined }),
    plugin(
      'own',
      { contextMenus: [menu('o', 'terminal', 'Built in')] },
      { resolution: { kind: 'bundled', hash: HASH_A } },
    ),
  ];
  const got = menuEntries(plugins, 'terminal', id => id !== 'quiet');
  expect(got.map(item => `${item.plugin}.${item.decl}`)).toEqual(['alpha.a', 'zeta.b', 'alpha.late']);
  expect(got[0]).toEqual({ plugin: 'alpha', decl: 'a', label: 'Alpha A' });
});

test('a menu takes no more than the cap from plugins', () => {
  const many = plugin('many', {
    contextMenus: Array.from({ length: 16 }, (_, index) =>
      menu(`m${String(index).padStart(2, '0')}`, 'ask', `Entry ${index}`),
    ),
  });
  expect(menuEntries([many], 'ask', () => true)).toHaveLength(MAX_ENTRIES_PER_MENU);
});

test('menu rows tell the contributing plugin its own id and the subject, and the first row starts a section', () => {
  const bus = new HookBus();
  const posted: unknown[] = [];
  bus.attach('d', 'alpha', { post: request => posted.push(request) });
  const items = pluginMenuItems(
    [plugin('alpha', { contextMenus: [menu('a', 'terminal', 'Alpha A'), menu('b', 'terminal', 'Alpha B')] })],
    bus,
    'd',
    'terminal',
    'term-1',
  );
  expect(items.map(item => [item.key, item.label, item.separatorBefore, item.heading, item.detail])).toEqual([
    ['plugin:alpha:a', 'Alpha A', true, 'From plugins', 'alpha'],
    ['plugin:alpha:b', 'Alpha B', undefined, undefined, 'alpha'],
  ]);
  items[1]?.onSelect();
  expect(posted).toEqual([{ id: 0, hook: 'menu-select', decl: 'b', subject: 'term-1' }]);
  // A plugin with no live frame adds no row.
  expect(
    pluginMenuItems([plugin('alpha', { contextMenus: [menu('a', 'terminal', 'A')] })], new HookBus(), 'd', 'terminal'),
  ).toEqual([]);
});

test('the bus tells listeners when a plugin frame comes and goes', () => {
  const bus = new HookBus();
  const seen: number[] = [];
  const stop = bus.subscribe(() => seen.push(bus.version()));
  const mine = bus.attach('d', 'alpha', { post: () => undefined });
  mine.detach();
  mine.detach();
  stop();
  bus.attach('d', 'beta', { post: () => undefined });
  expect(seen).toEqual([1, 2]);
});
