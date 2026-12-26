import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'bun:test';
import type { EventDef } from '@ferretry/kernel/contract';
import type { ShellPluginClient } from '../../../src/client/daemon-client.ts';
import { DeviceLayoutStore } from '../../../src/layout/device-layout.ts';
import { DEFAULT_LAYOUT, type Layout, type Viewport } from '../../../src/layout/layout.ts';
import { overrideIn, withOverride } from '../../../src/shell/layout-file.ts';
import { layoutBindings, type SharedLayout } from '../../../src/shell/layout-setting-bindings.ts';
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

function rig(
  options: {
    viewport?: Viewport;
    base?: Layout;
    shared?: boolean;
    loadFile?: () => Promise<typeof import('../../../src/shell/layout-file.ts')>;
  } = {},
) {
  const storage = memoryStore();
  const layouts = new DeviceLayoutStore(storage);
  let viewport: Viewport = options.viewport ?? 'wide';
  let base = options.base ?? DEFAULT_LAYOUT;
  // The machine: the one key the card writes, and the text of its `layout.yaml` that goes with it.
  const machine = {
    raw: undefined as string | undefined,
    phoneRaw: undefined as string | undefined,
    patches: [] as unknown[],
    puts: [] as string[],
    reads: 0,
    /** Runs at every read of the file: another device may write between two of this device's steps. */
    onRead: undefined as (() => void) | undefined,
    /** The machine takes a change and its answer is lost on the way. */
    loseAnswer: false,
  };
  const fileText = (): string => {
    const lines = ['overrides:'];
    if (machine.raw !== undefined) lines.push('  nav:', `    side: ${machine.raw}`);
    if (machine.phoneRaw !== undefined) lines.push('  phone:', '    nav:', `      side: ${machine.phoneRaw}`);
    return lines.length === 1 ? 'overrides: {}\n' : `${lines.join('\n')}\n`;
  };
  const served = (): Layout => ({
    ...withSide((machine.raw as 'left' | 'bottom' | undefined) ?? 'left'),
    ...(machine.phoneRaw === undefined ? {} : { phone: { nav: { side: machine.phoneRaw as 'left' | 'bottom' } } }),
  });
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
      for (const change of body.changes) {
        if (change.path === 'nav.side') machine.raw = change.value;
        if (change.path === 'phone.nav.side') machine.phoneRaw = change.value;
      }
      if (machine.loseAnswer) throw new Error('the answer was lost');
      return { current: served() } as A;
    },
  };
  const kernelClient: ShellPluginClient = {
    ...quiet,
    call: async <A>(route: string, init?: { readonly body?: unknown }) => {
      if (route === 'GET /v1/config/file') {
        if (failing.read) throw new Error('This device may not read that file.');
        machine.reads += 1;
        machine.onRead?.();
        return { path: 'layout.yaml', exists: true, text: fileText(), etag: `e${String(machine.reads)}` } as A;
      }
      expect(route).toBe('PUT /v1/config/file');
      const body = init?.body as { path: string; text: string };
      expect(body.path).toBe('layout.yaml');
      machine.puts.push(body.text);
      machine.raw = overrideIn(body.text, 'nav.side');
      machine.phoneRaw = overrideIn(body.text, 'phone.nav.side');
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
    ...(options.loadFile === undefined ? {} : { loadFile: options.loadFile }),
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
    // The phones stay where they are: their key is written beside it, with what a phone shows today.
    expect(layouts.snapshot()).toEqual({ nav: { side: 'bottom' }, phone: { nav: { side: 'left' } } });
    expect(menu?.read()).toBe('bottom');
    menu?.write('side');
    expect(layouts.snapshot()).toEqual({ nav: { side: 'left' }, phone: { nav: { side: 'left' } } });
    expect(menu?.read()).toBe('side');
  });

  test('a wide press leaves a phone where it was: read at the phone width, it is unchanged', () => {
    const { menu, density, at } = rig();
    menu?.write('bottom');
    density?.write('compact');
    at('phone');
    expect([menu?.read(), density?.read()]).toEqual(['side', 'comfortable']);
  });

  test('a phone that already has its own key (this device’s or the layout’s) is left alone', () => {
    const own = rig();
    own.layouts.set(DEFAULT_LAYOUT, 'phone.nav.side', 'bottom');
    own.menu?.write('bottom');
    expect(own.layouts.snapshot()).toEqual({ nav: { side: 'bottom' }, phone: { nav: { side: 'bottom' } } });
    const layoutOwn = rig({ base: withSide('left', { phone: { nav: { side: 'bottom' } } as Layout['phone'] }) });
    layoutOwn.menu?.write('side');
    expect(layoutOwn.layouts.snapshot()).toEqual({ nav: { side: 'left' } });
  });

  test('a phone press never touches the wide key', () => {
    const { menu, layouts, at } = rig({ viewport: 'phone' });
    menu?.write('bottom');
    expect(layouts.snapshot()).toEqual({ phone: { nav: { side: 'bottom' } } });
    at('wide');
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

  test('removes the phone key a wide press wrote beside, and the empty objects, with the wide key', () => {
    const { menu, layouts, storage } = rig();
    const mark = menu?.mark?.() as string;
    menu?.write('bottom');
    expect(layouts.snapshot()).toEqual({ nav: { side: 'bottom' }, phone: { nav: { side: 'left' } } });
    menu?.restore?.(mark);
    expect(layouts.snapshot()).toEqual({});
    expect(storage.entries()).toEqual({});
  });

  test('reads the setting at the width it was pressed at, so a window turned since is still its own change', () => {
    const { menu, at } = rig({ viewport: 'wide' });
    menu?.write('bottom');
    const mark = menu?.mark?.() ?? '';
    at('phone');
    // The phone stays as it was; a press at the phone width is its own.
    expect(menu?.read()).toBe('side');
    menu?.write('bottom');
    expect(menu?.read()).toBe('bottom');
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
    // One step: the wide key, and the phone's beside it at what a phone shows today.
    expect(machine.patches).toEqual([
      {
        changes: [
          { path: 'nav.side', value: 'bottom' },
          { path: 'phone.nav.side', value: 'left' },
        ],
      },
    ]);
    expect(layouts.snapshot()).toEqual({});
    expect(menu?.read()).toBe('bottom');
    expect(JSON.parse(mark as string)).toEqual({
      path: 'nav.side',
      device: 'left',
      shared: null,
      beside: { path: 'phone.nav.side', device: null, value: 'left', shared: null },
    });
  });

  test('Undo leaves a phone value chosen after the press, and still puts the wide key back', async () => {
    const { menu, layouts, machine, at } = rig();
    const mark = (await menu?.everywhere?.write('bottom')) as string;
    // Later, on this phone, the person chose the other bar: the machine now holds that, beside the wide key.
    at('phone');
    machine.phoneRaw = 'bottom';
    at('wide');
    await menu?.everywhere?.undo(mark, 'bottom');
    expect(machine.puts).toHaveLength(1);
    expect(overrideIn(machine.puts[0] as string, 'nav.side')).toBeUndefined();
    expect(machine.phoneRaw).toBe('bottom');
    expect(layouts.snapshot()).toEqual({});
  });

  test('Undo of a press on this device leaves a phone value chosen after the press', () => {
    const { menu, layouts, at } = rig();
    const mark = menu?.mark?.() as string;
    menu?.write('bottom');
    at('phone');
    menu?.write('bottom');
    at('wide');
    menu?.restore?.(mark);
    expect(layouts.snapshot()).toEqual({ phone: { nav: { side: 'bottom' } } });
    at('phone');
    expect(menu?.read()).toBe('bottom');
    at('wide');
    expect(menu?.read()).toBe('side');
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
    expect(overrideIn(machine.puts[0] as string, 'phone.nav.side')).toBeUndefined();
    expect(machine.raw).toBeUndefined();
    expect(machine.phoneRaw).toBeUndefined();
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

  test('Undo takes the read and the write as one step: a change between them is not written over', async () => {
    const { menu, machine } = rig();
    const mark = (await menu?.everywhere?.write('bottom')) as string;
    // Another device writes after the served layout was compared and before the file is read.
    let reads = 0;
    machine.onRead = () => {
      reads += 1;
      if (reads === 1) machine.raw = 'left';
    };
    await expect(menu?.everywhere?.undo(mark, 'bottom')).rejects.toThrow('Another device changed it');
    expect(machine.puts).toEqual([]);
  });

  test('a lost answer to the write is looked up in the file: it was kept, so it goes on', async () => {
    const { menu, machine } = rig();
    machine.loseAnswer = true;
    const mark = await menu?.everywhere?.write('bottom');
    expect(machine.raw).toBe('bottom');
    expect(JSON.parse(mark as string).path).toBe('nav.side');
  });

  test('a lost answer with the file unreadable is said as "may not have been kept", never "nothing was changed"', async () => {
    const { menu, machine, failing } = rig();
    machine.loseAnswer = true;
    machine.onRead = () => {
      if (machine.reads === 1) failing.read = true;
    };
    const failed = menu?.everywhere?.write('bottom');
    await expect(failed).rejects.toThrow('may not have been kept');
  });

  test('a refused write that reached nothing keeps the refusal', async () => {
    const { menu, machine } = rig();
    machine.loseAnswer = true;
    machine.onRead = () => {
      // The machine did not take it: the file still shows the old key.
      machine.raw = undefined;
    };
    await expect(menu?.everywhere?.write('bottom')).rejects.toThrow('the answer was lost');
  });

  test('on a phone it writes no wide key beside', async () => {
    const { menu, machine } = rig({ viewport: 'phone' });
    await menu?.everywhere?.write('bottom');
    expect(machine.patches).toEqual([{ changes: [{ path: 'phone.nav.side', value: 'bottom' }] }]);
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

describe('the part that edits layout.yaml is its own chunk', () => {
  const file = (): Promise<typeof import('../../../src/shell/layout-file.ts')> =>
    import('../../../src/shell/layout-file.ts');

  test('the chat’s first load holds no YAML reader: the bindings import that part only by import()', () => {
    const own = readFileSync(new URL('../../../src/shell/layout-setting-bindings.ts', import.meta.url), 'utf8');
    expect(own).not.toMatch(/^import .*['"]@ferretry\/std\/yaml['"]/mu);
    expect(own).not.toMatch(/^import .*layout-file\.ts['"]/mu);
    expect(own).toContain("import('./layout-file.ts')");
  });

  test('a press for this device needs no YAML part at all: it works while that part cannot be loaded', async () => {
    const { menu, layouts } = rig({
      loadFile: () => Promise.reject(new Error('chunk failed')),
    });
    menu?.write('bottom');
    expect(layouts.valueAt('nav.side')).toBe('bottom');
  });

  test('"On all my devices" waits for a slow part and then works, once', async () => {
    let arrive: (() => void) | undefined;
    const { menu, machine } = rig({
      loadFile: () =>
        new Promise(resolve => {
          arrive = () => resolve(file());
        }),
    });
    const pending = menu?.everywhere?.write('bottom') as Promise<string>;
    await new Promise(resolve => setTimeout(resolve, 20));
    // Nothing was read or written while the part was on its way.
    expect(machine.reads).toBe(0);
    expect(machine.patches).toEqual([]);
    arrive?.();
    await pending;
    expect(machine.patches).toHaveLength(1);
  });

  test('a part that cannot be loaded stops both "On all my devices" and its Undo before anything is read or written, and says so', async () => {
    const good = rig();
    const mark = (await good.menu?.everywhere?.write('bottom')) as string;
    const { menu, machine, layouts } = rig({ loadFile: () => Promise.reject(new Error('chunk failed')) });
    await expect(menu?.everywhere?.write('bottom')).rejects.toThrow('could not be loaded, so nothing was changed');
    await expect(menu?.everywhere?.undo(mark, 'bottom')).rejects.toThrow('could not be loaded, so nothing was changed');
    expect(machine.reads).toBe(0);
    expect(machine.patches).toEqual([]);
    expect(machine.puts).toEqual([]);
    expect(layouts.snapshot()).toEqual({});
  });
});
