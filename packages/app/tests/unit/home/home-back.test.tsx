/**
 * THE COMPUTER COMES BACK, THE PAGE DOES TOO (the whole shell, the real Logins half): after a failed FIRST read of the logins, when
 * the link is up again ("Try again" dials the feed), the first page reads once more and stops saying "Could not …", without the tab
 * being hidden and shown.
 */
import { expect, test } from 'bun:test';
import logins from '../../../../plugins/logins/app/index.ts';
import manifestLogins from '../../../../plugins/logins/manifest.ts';
import { login, loginList } from '../../../../plugins/logins/tests/unit/cli/fakes.ts';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { DeviceLayoutStore } from '../../../src/layout/device-layout.ts';
import { ScrollMemory } from '../../../src/scroll/scroll-memory.ts';
import { App } from '../../../src/shell/app.tsx';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { memoryStore } from '../../../src/storage/records.ts';
import { ThemePreferenceStore } from '../../../src/theme/preferences.ts';
import { interact, mount } from '../../support/dom.ts';
import { CORE, FakeTransport, inventoryOf, json } from '../client/fixtures.ts';

test('a computer that did not answer and comes back: the logins are read again, once', async () => {
  window.history.replaceState({}, '', '/d/d1');
  const surfaces = [
    ...CORE,
    {
      id: 'logins',
      title: 'Logins',
      core: false,
      contract: 'h',
      consumes: [],
      manifest: manifestLogins,
      app: logins,
    } as never,
  ];
  let up = false;
  const transport = new FakeTransport(request => {
    if (request.path === '/v1/plugins') return json(inventoryOf(surfaces, {}));
    if (request.path === '/v1/health') return json({ protocol: 1, version: '5.0.0' });
    if (request.path === '/v1/logins') {
      if (!up) throw new Error('link lost');
      return json(loginList(login({ id: 'a' })));
    }
    return json({ error: 'none', code: 'not_found' }, 404);
  });
  const memory = memoryStore();
  const daemons = new DaemonList({ storage: memory, now: () => 1 });
  daemons.add({ daemon: 'd1', machine: 'laptop', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
  const runtime = new ShellRuntime({ appVersion: '5.1.0', surfaces, daemons, connect: async () => transport });
  const browser = {
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    document: { documentElement: document.documentElement },
  } as never;
  const view = await mount(
    <App
      runtime={runtime}
      themes={new ThemePreferenceStore(memory)}
      layouts={new DeviceLayoutStore(memory)}
      browser={browser}
      scroll={new ScrollMemory(null)}
    />,
  );
  const wait = (ms: number) => interact(() => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const reads = () => transport.requests.filter(request => request.path === '/v1/logins').length;
  const text = () => view.container.querySelector('.fy-home')?.textContent ?? '';
  await wait(300);
  expect(reads()).toBe(1);
  expect(text()).toContain('Could not');
  up = true;
  await interact(async () => {
    runtime.retryReads();
    transport.openFeed();
  });
  await wait(3000);
  expect(text()).not.toContain('Could not');
  // One read for the three panels that share it: the computer coming back is one more request, not one per panel.
  expect(reads()).toBe(2);
  await view.unmount();
});
