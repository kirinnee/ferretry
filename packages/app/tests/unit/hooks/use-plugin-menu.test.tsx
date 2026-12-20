import { afterEach, beforeAll, expect, test } from 'bun:test';
import { HookBus } from '../../../src/hooks/bus.ts';
import { usePluginMenuItems } from '../../../src/hooks/use-plugin-menu.ts';
import type { LoadedPlugin } from '../../../src/loading/daemon-loader.ts';
import { ShellContext, type ShellModel } from '../../../src/shell/context.tsx';
import { interact, mount, type Mounted, registerDom } from '../../support/dom.ts';
import { entry, HASH_A, withClient } from '../loading/support.ts';

beforeAll(registerDom);
let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const plugin: LoadedPlugin = {
  entry: entry('notes', withClient('notes', HASH_A)),
  resolution: { kind: 'fetched', hash: HASH_A, code: 'x', from: 'daemon' },
  described: {
    title: 'notes',
    panels: [],
    hooks: { contextMenus: [{ id: 'open', on: 'terminal', label: 'Open in Notes' }] },
  } as never,
};

function Rows({ daemon }: { readonly daemon: string | undefined }) {
  const items = usePluginMenuItems(daemon, 'terminal', 'term-1');
  return (
    <ul>
      {items.map(item => (
        <li key={item.key}>
          <button onClick={item.onSelect} type="button">
            {item.label}
          </button>
        </li>
      ))}
    </ul>
  );
}

const shellWith = (bus: HookBus): ShellModel =>
  ({
    runtime: { hooks: bus, loading: { subscribe: () => () => undefined, version: () => 0, plugins: () => [plugin] } },
  }) as never;

test('a row appears when the plugin frame comes alive, and choosing it tells the plugin its subject', async () => {
  const bus = new HookBus();
  const posted: unknown[] = [];
  view = await mount(
    <ShellContext.Provider value={shellWith(bus)}>
      <Rows daemon="d" />
    </ShellContext.Provider>,
  );
  expect(view.container.querySelectorAll('button')).toHaveLength(0);
  await interact(() => bus.attach('d', 'notes', { post: request => posted.push(request) }));
  const button = view.container.querySelector('button');
  expect(button?.textContent).toBe('Open in Notes');
  await interact(() => button?.click());
  expect(posted).toEqual([{ id: 0, hook: 'menu-select', decl: 'open', subject: 'term-1' }]);
});

test('with no shell or no daemon the menu gains nothing', async () => {
  view = await mount(<Rows daemon="d" />);
  expect(view.container.querySelectorAll('button')).toHaveLength(0);
  await view.unmount();
  view = await mount(
    <ShellContext.Provider value={shellWith(new HookBus())}>
      <Rows daemon={undefined} />
    </ShellContext.Provider>,
  );
  expect(view.container.querySelectorAll('button')).toHaveLength(0);
});
