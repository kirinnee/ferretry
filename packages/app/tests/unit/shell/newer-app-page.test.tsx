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

/** THE REAL PAGE of a machine newer than the app: a person who has just installed and paired must never press Reload in vain. */

const browser: ShellWindow = {
  matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  document: { documentElement: document.documentElement },
};
const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
};

const HASH = 'A'.repeat(43);
const realFetch = globalThis.fetch;
const lists: DaemonList[] = [];
afterEach(() => {
  for (const daemons of lists.splice(0)) daemons.remove('d1');
  globalThis.fetch = realFetch;
  document.head.querySelector('script[data-test-app]')?.remove();
  window.history.replaceState({}, '', '/');
});

async function page(options: { readonly daemonBuild: number; readonly siteHas: string }) {
  let looks = 0;
  globalThis.fetch = (async (input: unknown) => {
    if (String(input) !== '/release-manifest.json') return new Response('', { status: 404 });
    looks += 1;
    return Response.json({
      version: '5.0.0',
      commit: 'a'.repeat(40),
      sequence: 7,
      createdAt: '2026-12-23T00:00:00Z',
      worker: 'sw.verified.js',
      files: { 'sw.verified.js': HASH, [options.siteHas]: HASH },
    });
  }) as unknown as typeof fetch;
  // Typed first, so the test page only names the script and never loads it.
  const script = document.createElement('script');
  script.type = 'module';
  script.dataset.testApp = '';
  Object.defineProperty(script, 'src', { value: 'http://localhost/assets/app-old.js' });
  script.setAttribute('src', '/assets/app-old.js');
  document.head.append(script);
  const storage = memoryStore();
  const daemons = new DaemonList({ storage, now: () => 1 });
  lists.push(daemons);
  daemons.add({ daemon: 'd1', machine: 'laptop', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
  const transport = new FakeTransport(request =>
    request.path === '/v1/plugins'
      ? json(inventoryOf(CORE, { gate: { contract: 'another' } }))
      : json({ protocol: 1, version: '5.0.0', build: options.daemonBuild }),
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
  return { view, looks: () => looks };
}

test('the site still has this app: the page says so, and its button looks instead of reloading', async () => {
  const { view, looks } = await page({ daemonBuild: 9, siteHas: 'assets/app-old.js' });
  expect(view.container.querySelector('h1')?.textContent).toBe('The new app is not here yet');
  expect(view.container.textContent).toContain('keeps looking and opens the new app');
  expect(view.container.textContent).not.toContain('A reload gets');
  expect(view.container.querySelector('.fy-stop__main')?.textContent).toBe('Look now');
  expect(document.activeElement?.tagName).toBe('H1');
  expect(looks()).toBe(1);
  await interact(async () => (view.container.querySelector('.fy-stop__main') as HTMLButtonElement).click());
  await settle();
  expect(looks()).toBe(2);
  expect(view.container.textContent).toContain('Looked just now: still not here.');
  await view.unmount();
});

test('a machine that is OLDER than the app is not waited for: no look at the site', async () => {
  const { view, looks } = await page({ daemonBuild: 1, siteHas: 'assets/app-old.js' });
  expect(view.container.querySelector('h1')?.textContent).toBe('Update laptop to keep using it');
  expect(looks()).toBe(0);
  await view.unmount();
});
