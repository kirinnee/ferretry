import { PREVIEW_INSTALLER, UPDATE_LINE } from '@ferretry/std';
import { afterEach, expect, test } from 'bun:test';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { DeviceLayoutStore } from '../../../src/layout/device-layout.ts';
import { ScrollMemory } from '../../../src/scroll/scroll-memory.ts';
import { App } from '../../../src/shell/app.tsx';
import type { ShellWindow } from '../../../src/shell/context.tsx';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { memoryStore } from '../../../src/storage/records.ts';
import { ThemePreferenceStore } from '../../../src/theme/preferences.ts';
import { interact, mount } from '../../support/dom.ts';
import { CORE, FakeTransport, inventoryOf, json } from '../client/fixtures.ts';

/** THE REAL PAGE of a machine older than the app on the same version: ONE line, whose button copies ALL of it; the rest is folded away. */

const browser: ShellWindow = {
  matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  document: { documentElement: document.documentElement },
};
const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
};

const lists: DaemonList[] = [];
const clipboard = Object.getOwnPropertyDescriptor(globalThis.navigator, 'clipboard');
afterEach(() => {
  for (const daemons of lists.splice(0)) daemons.remove('d1');
  if (clipboard === undefined) Reflect.deleteProperty(globalThis.navigator, 'clipboard');
  else Object.defineProperty(globalThis.navigator, 'clipboard', clipboard);
  window.history.replaceState({}, '', '/');
});

test('the older machine on the same version shows one line, and one button copies all of it exactly', async () => {
  const written: string[] = [];
  Object.defineProperty(globalThis.navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: async (text: string): Promise<void> => {
        written.push(text);
      },
    },
  });
  const storage = memoryStore();
  const daemons = new DaemonList({ storage, now: () => 1 });
  lists.push(daemons);
  daemons.add({ daemon: 'd1', machine: 'laptop', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
  // The machine reports the same version and NO build stamp: it is the older one.
  const transport = new FakeTransport(request =>
    request.path === '/v1/plugins'
      ? json(inventoryOf(CORE, { gate: { contract: 'another' } }))
      : json({ protocol: 1, version: '5.0.0', build: 0 }),
  );
  const runtime = new ShellRuntime({
    appVersion: '5.0.0',
    appBuild: 5,
    surfaces: CORE,
    daemons,
    connect: async () => transport,
  });
  window.history.replaceState({}, '', '/d/d1');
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
  expect(view.container.querySelector('h1')?.textContent).toBe('Update laptop to keep using it');
  const fold = view.container.querySelector('[data-stop-trouble]') as HTMLDetailsElement;
  expect(fold.open).toBe(false);
  expect(fold.querySelector('summary')?.textContent).toBe('It did not work');
  // Outside the fold: one line, one Copy, and no word about how it was installed.
  const seen = (selector: string): Element[] =>
    [...view.container.querySelectorAll(selector)].filter(element => !fold.contains(element));
  expect(seen('[data-stop-command]').map(element => element.textContent)).toEqual([UPDATE_LINE]);
  expect(seen('p').some(element => /nix|install/iu.test(element.textContent ?? ''))).toBe(false);
  const copies = (inside: boolean): HTMLButtonElement[] =>
    [...view.container.querySelectorAll('button')].filter(
      button => (button.getAttribute('aria-label') ?? '').startsWith('Copy') && fold.contains(button) === inside,
    );
  expect(copies(false)).toHaveLength(1);
  await interact(async () => copies(false)[0]?.click());
  await settle();
  expect(written).toEqual([UPDATE_LINE]);
  // Inside it: a Mac's two ways, and the reference line.
  expect([...fold.querySelectorAll('[data-stop-way]')].map(row => row.getAttribute('data-stop-way'))).toEqual([
    'installer',
    'nix',
  ]);
  expect(fold.querySelector('.fy-stop__reference')?.textContent).toStartWith('Reference:');
  await interact(async () => copies(true)[0]?.click());
  await settle();
  expect(written).toEqual([UPDATE_LINE, PREVIEW_INSTALLER]);
  await view.unmount();
});
