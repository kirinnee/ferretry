import { describe, expect, test } from 'bun:test';
import type { EventDef } from '@ferretry/kernel/contract';
import type { ShellPluginClient } from '../../../src/client/daemon-client.ts';
import { DeviceLayoutStore } from '../../../src/layout/device-layout.ts';
import { DEFAULT_LAYOUT, type Layout, type Viewport } from '../../../src/layout/layout.ts';
import {
  layoutBindings,
  overrideIn,
  type SharedLayout,
  withOverride,
} from '../../../src/shell/layout-setting-bindings.ts';
import { memoryStore } from '../../../src/storage/records.ts';

/**
 * THE MENU AND THE ROOM BETWEEN ROWS, as the chat's setting card writes them: the key this screen's width really follows,
 * an Undo that removes a key that was not there, and "On all my devices" with its own way back.
 */

const withSide = (side: 'left' | 'bottom', extra: Partial<Layout> = {}): Layout => ({
  ...DEFAULT_LAYOUT,
  ...extra,
  nav: { ...DEFAULT_LAYOUT.nav, side },
});

function rig(options: { viewport?: Viewport; base?: Layout; shared?: boolean } = {}) {
  const storage = memoryStore();
  const layouts = new DeviceLayoutStore(storage);
  let viewport: Viewport = options.viewport ?? 'wide';
  let base = options.base ?? DEFAULT_LAYOUT;
  // The machine: the one key the card writes, and the text of its `layout.yaml` that goes with it.
  const machine = { raw: undefined as string | undefined, patches: [] as unknown[], puts: [] as string[], reads: 0 };
  const fileText = (): string =>
    machine.raw === undefined ? 'overrides: {}\n' : `overrides:\n  nav:\n    side: ${machine.raw}\n`;
  const served = (): Layout => withSide((machine.raw as 'left' | 'bottom' | undefined) ?? 'left');
  const failing = { read: false };
  const quiet = {
    subscribe:
      <N extends string, P>(_event: EventDef<N, P>, _listener: (payload: P) => void) =>
      () =>
        undefined,
    socket: () => {
      throw new Error('no sockets here');
    },
  };
  const layoutsClient: ShellPluginClient = {
    ...quiet,
    call: async <A>(route: string, init?: { readonly body?: unknown }) => {
      expect(route).toBe('PATCH /v1/layouts/current');
      const body = init?.body as { changes: { path: string; value: string }[] };
      machine.patches.push(body);
      const change = body.changes[0];
      if (change?.path === 'nav.side') machine.raw = change.value;
      return { current: served() } as A;
    },
  };
  const kernelClient: ShellPluginClient = {
    ...quiet,
    call: async <A>(route: string, init?: { readonly body?: unknown }) => {
      if (route === 'GET /v1/config/file') {
        if (failing.read) throw new Error('This device may not read that file.');
        machine.reads += 1;
        return { path: 'layout.yaml', exists: true, text: fileText(), etag: `e${String(machine.reads)}` } as A;
      }
      expect(route).toBe('PUT /v1/config/file');
      const body = init?.body as { path: string; text: string };
      expect(body.path).toBe('layout.yaml');
      machine.puts.push(body.text);
      machine.raw = overrideIn(body.text, 'nav.side');
      return { path: 'layout.yaml', etag: 'e-new', outcome: 'applied' } as A;
    },
  };
  const shared: SharedLayout = {
    layouts: layoutsClient,
    kernel: kernelClient,
    refresh: async () => {
      base = served();
      return base;
    },
  };
  const bindings = layoutBindings({
    layouts,
    base: () => base,
    viewport: () => viewport,
    ...(options.shared === false ? {} : { shared: () => shared }),
  });
  return {
    storage,
    layouts,
    machine,
    failing,
    menu: bindings['layout.menu'],
    density: bindings['layout.density'],
    at: (next: Viewport) => {
      viewport = next;
    },
    setBase: (layout: Layout) => {
      base = layout;
    },
  };
}

describe('the key in force at this width', () => {
  test('a wide screen writes nav.side, and reads what it draws', () => {
    const { menu, layouts } = rig();
    expect(menu?.read()).toBe('side');
    menu?.write('bottom');
    expect(layouts.snapshot()).toEqual({ nav: { side: 'bottom' } });
    expect(menu?.read()).toBe('bottom');
    menu?.write('side');
    expect(layouts.snapshot()).toEqual({ nav: { side: 'left' } });
    expect(menu?.read()).toBe('side');
  });

  test('a phone writes phone.nav.side: a key the wide one would never change there', () => {
    const { menu, density, layouts } = rig({ viewport: 'phone' });
    menu?.write('bottom');
    density?.write('compact');
    expect(layouts.snapshot()).toEqual({ phone: { nav: { side: 'bottom' }, density: 'compact' } });
    expect([menu?.read(), density?.read()]).toEqual(['bottom', 'compact']);
  });

  test('phone.nav.side beats nav.side: this device’s wide key does not decide what a phone reads', () => {
    const { menu, layouts, at } = rig({ viewport: 'phone' });
    layouts.set(DEFAULT_LAYOUT, 'nav.side', 'bottom');
    layouts.set(DEFAULT_LAYOUT, 'phone.nav.side', 'left');
    expect(menu?.read()).toBe('side');
    at('wide');
    expect(menu?.read()).toBe('bottom');
  });

  test('the machine’s own layout is what a device with no key follows', () => {
    const { menu, density, setBase } = rig();
    setBase(withSide('bottom', { density: 'compact' }));
    expect([menu?.read(), density?.read()]).toEqual(['bottom', 'compact']);
  });

  test('says why a refused value is refused', () => {
    const { menu } = rig();
    expect(() => menu?.write('diagonal')).toThrow();
  });
});

describe('a browser that does not keep it', () => {
  test('says so through kept, after a write it refused', () => {
    const refusing = {
      getItem: () => null,
      removeItem: () => undefined,
      setItem: () => {
        throw new Error('denied');
      },
    };
    const layouts = new DeviceLayoutStore(refusing);
    const bindings = layoutBindings({ layouts, base: () => DEFAULT_LAYOUT, viewport: () => 'wide' });
    expect([bindings['layout.menu']?.kept?.(), bindings['layout.density']?.kept?.()]).toEqual([true, true]);
    bindings['layout.menu']?.write('bottom');
    expect([bindings['layout.menu']?.kept?.(), bindings['layout.density']?.kept?.()]).toEqual([false, false]);
    expect(bindings['layout.menu']?.read()).toBe('bottom');
  });
});

describe('Undo', () => {
  test('removes a key that was not there, so a device that followed the machine follows it again', () => {
    const { menu, layouts, storage } = rig({ viewport: 'phone' });
    const mark = menu?.mark?.() as string;
    menu?.write('bottom');
    expect(storage.entries()).not.toEqual({});
    menu?.restore?.(mark);
    expect(layouts.snapshot()).toEqual({});
    expect(storage.entries()).toEqual({});
  });

  test('gives back a key it had, and never touches another', () => {
    const { menu, layouts } = rig();
    layouts.set(DEFAULT_LAYOUT, 'nav.side', 'left');
    layouts.set(DEFAULT_LAYOUT, 'density', 'compact');
    const mark = menu?.mark?.() as string;
    menu?.write('bottom');
    menu?.restore?.(mark);
    expect(layouts.snapshot()).toEqual({ nav: { side: 'left' }, density: 'compact' });
  });

  test('reads the setting at the width it was pressed at, so a window turned since is still its own change', () => {
    const { menu, at } = rig({ viewport: 'wide' });
    menu?.write('bottom');
    const mark = menu?.mark?.() ?? '';
    at('phone');
    expect(menu?.read()).toBe('bottom');
    menu?.write('side');
    expect(menu?.read()).toBe('side');
    expect(menu?.readAt?.(mark)).toBe('bottom');
    at('wide');
    expect(menu?.readAt?.(mark)).toBe('bottom');
  });

  test('puts back the key that was pressed, also when the width changed since', () => {
    const { menu, layouts, at } = rig({ viewport: 'phone' });
    const mark = menu?.mark?.() as string;
    menu?.write('bottom');
    at('wide');
    menu?.restore?.(mark);
    expect(layouts.snapshot()).toEqual({});
  });

  test('refuses a note that is not one of its own', () => {
    const { menu } = rig();
    expect(() => menu?.restore?.('{"path":"nav.items","device":null}')).toThrow('cannot tell');
    expect(() => menu?.restore?.('nonsense')).toThrow();
  });
});

describe('the text of layout.yaml', () => {
  const text =
    '# my layout\nlayout: default\noverrides:\n  nav:\n    side: bottom # for the sofa\n  density: compact\n';

  test('reads one override key, and none from a file without it', () => {
    expect(overrideIn(text, 'nav.side')).toBe('bottom');
    expect(overrideIn(text, 'phone.nav.side')).toBeUndefined();
    expect(overrideIn('', 'nav.side')).toBeUndefined();
  });

  test('removes exactly that key and the object it leaves empty, with every other key and comment as it was', () => {
    const removed = withOverride(text, 'nav.side', undefined);
    expect(removed).toContain('# my layout');
    expect(removed).toContain('density: compact');
    expect(removed).not.toContain('side');
    expect(removed).not.toContain('nav');
  });

  test('sets a key and leaves the rest', () => {
    const set = withOverride(text, 'phone.nav.side', 'bottom');
    expect(overrideIn(set, 'phone.nav.side')).toBe('bottom');
    expect(overrideIn(set, 'nav.side')).toBe('bottom');
    expect(set).toContain('# my layout');
  });

  test('refuses a file that does not parse, and changes nothing', () => {
    expect(() => overrideIn('overrides: [', 'nav.side')).toThrow('does not parse');
  });
});

describe('On all my devices', () => {
  test('is offered only while the machine can be reached', () => {
    expect(rig().menu?.everywhere?.available()).toBe(true);
    expect(rig({ shared: false }).menu?.everywhere?.available()).toBe(false);
  });

  test('keeps the key for every device through today’s route, and takes this device’s own away so it hides nothing', async () => {
    const { menu, layouts, machine } = rig();
    layouts.set(DEFAULT_LAYOUT, 'nav.side', 'left');
    const mark = await menu?.everywhere?.write('bottom');
    expect(machine.patches).toEqual([{ changes: [{ path: 'nav.side', value: 'bottom' }] }]);
    expect(layouts.snapshot()).toEqual({});
    expect(menu?.read()).toBe('bottom');
    expect(JSON.parse(mark as string)).toEqual({ path: 'nav.side', device: 'left', shared: null });
  });

  test('on a phone it is the phone’s key', async () => {
    const { menu, machine } = rig({ viewport: 'phone' });
    await menu?.everywhere?.write('bottom');
    expect(machine.patches).toEqual([{ changes: [{ path: 'phone.nav.side', value: 'bottom' }] }]);
  });

  test('Undo puts back both: the machine’s key as it was, and this device’s own', async () => {
    const { menu, layouts, machine } = rig();
    layouts.set(DEFAULT_LAYOUT, 'nav.side', 'left');
    const mark = (await menu?.everywhere?.write('bottom')) as string;
    await menu?.everywhere?.undo(mark, 'bottom');
    // The machine's file has no side again, as it had none, and this device has the key it had.
    expect(machine.puts).toHaveLength(1);
    expect(overrideIn(machine.puts[0] as string, 'nav.side')).toBeUndefined();
    expect(machine.raw).toBeUndefined();
    expect(layouts.snapshot()).toEqual({ nav: { side: 'left' } });
    expect(menu?.read()).toBe('side');
  });

  test('Undo of a device that had no key leaves it with none', async () => {
    const { menu, layouts } = rig();
    const mark = (await menu?.everywhere?.write('bottom')) as string;
    await menu?.everywhere?.undo(mark, 'bottom');
    expect(layouts.snapshot()).toEqual({});
  });

  test('Undo gives back a machine key that was there, not removes it', async () => {
    const { menu, machine } = rig();
    machine.raw = 'left';
    const mark = (await menu?.everywhere?.write('bottom')) as string;
    await menu?.everywhere?.undo(mark, 'bottom');
    expect(overrideIn(machine.puts[0] as string, 'nav.side')).toBe('left');
  });

  test('Undo refuses, and puts nothing back, when another device changed the layout since', async () => {
    const { menu, machine } = rig();
    const mark = (await menu?.everywhere?.write('bottom')) as string;
    machine.raw = 'left';
    await expect(menu?.everywhere?.undo(mark, 'bottom')).rejects.toThrow('Another device changed it');
    expect(machine.puts).toEqual([]);
  });

  test('Undo refuses when this device chose its own since', async () => {
    const { menu, layouts, machine } = rig();
    const mark = (await menu?.everywhere?.write('bottom')) as string;
    layouts.set(DEFAULT_LAYOUT, 'nav.side', 'left');
    await expect(menu?.everywhere?.undo(mark, 'bottom')).rejects.toThrow('chose its own');
    expect(machine.puts).toEqual([]);
    expect(layouts.snapshot()).toEqual({ nav: { side: 'left' } });
  });

  test('a file that cannot be read stops it before anything is written', async () => {
    const { menu, failing, machine, layouts } = rig();
    layouts.set(DEFAULT_LAYOUT, 'nav.side', 'left');
    failing.read = true;
    await expect(menu?.everywhere?.write('bottom')).rejects.toThrow('may not read');
    expect(machine.patches).toEqual([]);
    expect(layouts.snapshot()).toEqual({ nav: { side: 'left' } });
  });

  test('without the machine it says so and changes nothing', async () => {
    const { menu, layouts } = rig({ shared: false });
    await expect(menu?.everywhere?.write('bottom')).rejects.toThrow('cannot be reached');
    expect(layouts.snapshot()).toEqual({});
  });
});
