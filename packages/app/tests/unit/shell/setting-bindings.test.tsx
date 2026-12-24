import { afterEach, describe, expect, test } from 'bun:test';
import { implementApp, type Manifest, type PluginClient, settable, type SettableDecl } from '@ferretry/kernel/manifest';
import type { TransportRequest } from '../../../src/client/transport.ts';
import { DaemonControlsStore, emptyControlsRecord } from '../../../src/compose/controls.ts';
import { provideToShell, registeredSettingBindings } from '../../../src/connect/provides.ts';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { generated } from '../../../src/generated/surfaces.ts';
import { DeviceLayoutStore } from '../../../src/layout/device-layout.ts';
import { DEFAULT_LAYOUT } from '../../../src/layout/layout.ts';
import { layoutBindings } from '../../../src/shell/layout-setting-bindings.ts';
import { ScrollMemory } from '../../../src/scroll/scroll-memory.ts';
import { App } from '../../../src/shell/app.tsx';
import type { ShellWindow } from '../../../src/shell/context.tsx';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { lookBindings, type SettingBinding, useSettingsHere } from '../../../src/shell/setting-bindings.ts';
import { memoryStore } from '../../../src/storage/records.ts';
import type { SurfaceEntry } from '../../../src/surfaces/registry.ts';
import { ThemePreferenceStore } from '../../../src/theme/preferences.ts';
import { interact, mount } from '../../support/dom.ts';
import { CORE, FakeTransport, inventoryOf, json } from '../client/fixtures.ts';

/**
 * THE APP'S SIDE OF `fy setting`: every setting a manifest declares can really be read and written on this device, over the
 * real generated surfaces, and a view is told which of them work on the machine it stands on.
 */

/** Every value a person could be offered, or two of a name only the device can check. */
const valuesOf = ({ value }: SettableDecl): readonly string[] => {
  if (value.kind === 'switch') return ['on', 'off'];
  if (value.kind === 'choice') return value.options.map(option => option.id);
  if (value.kind === 'named') return [];
  if (value.kind === 'times') return ['22:00-07:00', 'off'];
  const digits = (String(value.step).split('.')[1] ?? '').length;
  const count = Math.round((value.max - value.min) / value.step);
  return Array.from({ length: count + 1 }, (_, index) => (value.min + index * value.step).toFixed(digits));
};

const controlsOf = () => {
  const record = emptyControlsRecord();
  let { device } = record;
  const listeners = new Set<() => void>();
  return {
    persisted: true,
    snapshot: () => ({ ...record, device }),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    setDeviceControls: (patch: Partial<typeof device>) => {
      device = { ...device, ...patch };
      for (const listener of listeners) listener();
      return device;
    },
  };
};

const client = { call: async () => ({}), subscribe: () => () => undefined } as unknown as PluginClient;

/** The bindings of one compiled package, as the shell would build them. */
const bindingsOf = (entry: SurfaceEntry): Readonly<Record<string, SettingBinding>> =>
  entry.id === 'kernel'
    ? {
        ...lookBindings(new ThemePreferenceStore(memoryStore()), controlsOf()),
        ...layoutBindings({
          layouts: new DeviceLayoutStore(memoryStore()),
          base: () => DEFAULT_LAYOUT,
          viewport: () => 'wide',
        }),
      }
    : (registeredSettingBindings(generated.surfaces, entry.id)?.({ client, daemon: 'd1' }) ?? {});

describe('the settings the compiled packages declare', () => {
  const declaring = generated.surfaces.filter(entry => (entry.manifest.ui?.settables ?? []).length > 0);

  test('are there: the look and the layout, the notices and the voice', () => {
    expect(declaring.map(entry => entry.id).sort()).toEqual(['agenda', 'kernel', 'voice']);
  });

  test.each(declaring.map(entry => [entry.id, entry] as const))(
    '%s binds exactly what it declares, and each takes every value it is said to take',
    (_id, entry) => {
      const decls = entry.manifest.ui?.settables ?? [];
      const bindings = bindingsOf(entry);
      expect(Object.keys(bindings).sort()).toEqual(decls.map(decl => decl.name).sort());
      for (const decl of decls) {
        const binding = bindings[decl.name] as SettingBinding;
        const before = binding.read();
        let told = 0;
        const stop = binding.subscribe(() => {
          told += 1;
        });
        for (const value of valuesOf(decl)) {
          binding.write(value);
          expect([decl.name, binding.read()]).toEqual([decl.name, value]);
        }
        if (decl.value.kind !== 'named') expect(told).toBeGreaterThan(0);
        binding.write(before);
        expect(binding.read()).toBe(before);
        stop();
      }
    },
  );

  test('a device setting’s page is a page that exists', () => {
    for (const entry of declaring) {
      const tabs = (entry.manifest.ui?.settings ?? []).map(tab => tab.id);
      for (const decl of entry.manifest.ui?.settables ?? [])
        if (decl.page !== undefined) expect(tabs).toContain(decl.page.tab);
    }
  });
});

describe('lookBindings', () => {
  test('say when the browser did not keep the look, as every binding must', () => {
    const refusing = {
      ...memoryStore(),
      setItem: () => {
        throw new Error('denied');
      },
    };
    const bindings = lookBindings(new ThemePreferenceStore(refusing), new DaemonControlsStore(refusing));
    const kept = () => Object.values(bindings).map(binding => binding.kept?.());
    expect(kept()).toEqual([true, true, true]);
    bindings['look.mode']?.write('dark');
    expect(bindings['look.mode']?.read()).toBe('dark');
    bindings['look.motion']?.write('reduced');
    expect(kept()).toEqual([false, false, false]);
  });
});

const manifestOf = (id: string, ui: unknown): Manifest =>
  ({ id, title: 'Lamp', version: '5.0.0', api: 5, core: false, kinds: ['view'], ui }) as unknown as Manifest;

const BRIGHT = settable('lamp.bright', { where: 'device', title: 'Bright', says: [], value: { kind: 'switch' } });
const viewer = manifestOf('viewer', { screens: [{ id: 'home', path: 'home' }] });
const lamp = manifestOf('lamp', { settables: [BRIGHT] });

function Home() {
  return (
    <ul>
      {useSettingsHere('d1').map(({ decl, owner, binding }) => (
        <li key={decl.name}>{`${decl.name} of ${owner}: ${binding === undefined ? 'off' : binding.read()}`}</li>
      ))}
    </ul>
  );
}

const entry = (manifest: Manifest, app: SurfaceEntry['app']): SurfaceEntry => ({
  id: manifest.id,
  title: manifest.title,
  core: false,
  contract: `h-${manifest.id}`,
  consumes: [],
  manifest,
  ...(app === undefined ? {} : { app }),
});

const browser: ShellWindow = {
  matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  document: { documentElement: document.documentElement },
};

const draw = async (settings: () => Readonly<Record<string, SettingBinding>>, lampOn: boolean) => {
  const surfaces = [
    ...CORE,
    entry(viewer, implementApp(viewer, { build: () => ({ screens: { home: Home } }) })),
    entry(lamp, provideToShell(implementApp(lamp, { build: () => ({}) }), { settings })),
  ];
  const transport = new FakeTransport((request: TransportRequest) => {
    if (request.path === '/v1/plugins') return json(inventoryOf(surfaces, { lamp: { on: lampOn } }));
    if (request.path === '/v1/health') return json({ protocol: 1, version: '5.0.0' });
    return json({ error: 'none', code: 'not_found' }, 404);
  });
  const storage = memoryStore();
  const daemons = new DaemonList({ storage, now: () => 1 });
  daemons.add({ daemon: 'd1', machine: 'laptop', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
  window.history.replaceState({}, '', '/d/d1/home');
  const view = await mount(
    <App
      runtime={new ShellRuntime({ appVersion: '5.1.0', surfaces, daemons, connect: async () => transport })}
      themes={new ThemePreferenceStore(storage)}
      layouts={new DeviceLayoutStore(storage)}
      browser={browser}
      scroll={new ScrollMemory(null)}
    />,
  );
  for (let turn = 0; turn < 3; turn += 1)
    await interact(async () => {
      for (let index = 0; index < 10; index += 1) await new Promise(resolve => setTimeout(resolve, 0));
    });
  return view;
};

afterEach(() => window.history.replaceState({}, '', '/'));

describe('useSettingsHere', () => {
  const bright: SettingBinding = { read: () => 'on', write: () => undefined, subscribe: () => () => undefined };

  test('gives a running plugin’s setting with its binding, built once', async () => {
    let built = 0;
    const view = await draw(() => {
      built += 1;
      return { 'lamp.bright': bright };
    }, true);
    expect(view.container.textContent).toContain('lamp.bright of Lamp: on');
    expect(built).toBe(1);
    await view.unmount();
  });

  test('a plugin that is off on the machine keeps its setting, unbound, and its factory never runs', async () => {
    let built = 0;
    const view = await draw(() => {
      built += 1;
      return { 'lamp.bright': bright };
    }, false);
    expect(view.container.textContent).toContain('lamp.bright of Lamp: off');
    expect(built).toBe(0);
    await view.unmount();
  });

  test('a factory that throws leaves its settings unbound and the page alive', async () => {
    const view = await draw(() => {
      throw new Error('broken');
    }, true);
    expect(view.container.textContent).toContain('lamp.bright of Lamp: off');
    await view.unmount();
  });
});
