import { nixUpdateWithCopy, PREVIEW_INSTALLER } from '@ferretry/std';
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

/** THE REAL PAGE of a machine older than the app on the same version: the Nix update has ONE copy button, which copies ALL of the line. */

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

test('the older machine on the same version shows the line with the copy, and one button copies all of it exactly', async () => {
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
  const nixLine = nixUpdateWithCopy('v5');
  // BOTH lines are on the page, each in its own row, each with its OWN copy button that copies exactly that line.
  const rows = [...view.container.querySelectorAll('[data-stop-way]')];
  expect(rows.map(row => row.getAttribute('data-stop-way'))).toEqual(['installer', 'nix']);
  const [installerRow, nixRow] = rows as [Element, Element];
  expect(installerRow.querySelector('[data-stop-command]')?.textContent).toBe(PREVIEW_INSTALLER);
  expect(nixRow.querySelector('[data-stop-command]')?.textContent).toBe(nixLine);
  expect(view.container.querySelector('[data-stop-check]')?.textContent).toContain('command -v fy');
  // "keeps a copy" stands only with the Nix line; the installer row says it makes no copy.
  expect(nixRow.textContent).toContain('This keeps a copy of your data first.');
  expect(installerRow.textContent).not.toContain('keeps a copy');
  expect(installerRow.textContent).toContain('It restarts the daemon and makes no copy of your data first.');
  const buttonIn = (row: Element): HTMLButtonElement => {
    const found = [...row.querySelectorAll('button')].filter(button =>
      (button.getAttribute('aria-label') ?? '').startsWith('Copy'),
    );
    expect(found).toHaveLength(1);
    return found[0] as HTMLButtonElement;
  };
  await interact(async () => buttonIn(installerRow).click());
  await settle();
  expect(written).toEqual([PREVIEW_INSTALLER]);
  await interact(async () => buttonIn(nixRow).click());
  await settle();
  expect(written).toEqual([PREVIEW_INSTALLER, nixLine]);
  await view.unmount();
});
