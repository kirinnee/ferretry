/**
 * THE COMPUTER COMES BACK, THE PAGE DOES TOO (the whole shell): after a failed FIRST read of a place, when the link is up again
 * ("Try again" dials the feed), the place reads once more and stops saying "Could not …", without the tab being hidden and shown.
 * The place is a stand-in: each plugin's own suite proves its panels (`home-back.test.tsx` there).
 */
import { implementApp, type Manifest } from '@ferretry/kernel/manifest';
import { expect, test } from 'bun:test';
import { useEffect, useState } from 'react';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { staleAfterGap, useComputerBack } from '../../../src/home/computer-back.ts';
import { HomeCard } from '../../../src/home/home-parts.tsx';
import { DeviceLayoutStore } from '../../../src/layout/device-layout.ts';
import { ScrollMemory } from '../../../src/scroll/scroll-memory.ts';
import { App } from '../../../src/shell/app.tsx';
import type { ShellWindow } from '../../../src/shell/context.tsx';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { memoryStore } from '../../../src/storage/records.ts';
import type { SurfaceEntry } from '../../../src/surfaces/registry.ts';
import { settleUntil } from '../../../src/testing/settle.ts';
import { ThemePreferenceStore } from '../../../src/theme/preferences.ts';
import { interact, mount } from '../../support/dom.ts';
import { holdPageTime } from '../../support/page-time.ts';
import { CORE, FakeTransport, inventoryOf, json } from '../client/fixtures.ts';

/** On a slow machine the page's loader is seen and then held for a moment: that wait is the page clock's, never a real one. */
const { wait } = holdPageTime();
/** One turn of the page: what is asked for, and 10 ms of the page clock. */
const turn = (work: () => unknown = () => {}): Promise<void> =>
  interact(async () => {
    await work();
    await wait(10);
  });

let up = false;
let reads = 0;
function Reader() {
  const [answer, setAnswer] = useState<string | undefined>(undefined);
  const read = (): void => {
    reads += 1;
    setAnswer(up ? '85% left' : undefined);
  };
  useEffect(read, []);
  useComputerBack(before => {
    if (staleAfterGap(answer === undefined ? undefined : 0, before)) read();
  });
  return <HomeCard title="What is left">{answer ?? 'Could not check'}</HomeCard>;
}
const manifest = {
  id: 'guest',
  title: 'Guest',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['view'],
  ui: { panels: [{ id: 'left', slot: 'home.left', order: 1 }] },
} as unknown as Manifest;
const guest: SurfaceEntry = {
  id: 'guest',
  title: 'Guest',
  core: false,
  contract: 'h-guest',
  consumes: [],
  manifest,
  app: implementApp(manifest, { build: () => ({ screens: {}, panels: { left: Reader } }) }),
};
const surfaces: SurfaceEntry[] = [...CORE, guest];
const browser: ShellWindow = {
  matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  document: { documentElement: document.documentElement },
};

test('a computer that did not answer and comes back: a place that failed reads again, once', async () => {
  window.history.replaceState({}, '', '/d/d1');
  const transport = new FakeTransport(request => {
    if (request.path === '/v1/plugins') return json(inventoryOf(surfaces, {}));
    if (request.path === '/v1/health') return json({ protocol: 1, version: '5.0.0' });
    return json({ error: 'none', code: 'not_found' }, 404);
  });
  const memory = memoryStore();
  const daemons = new DaemonList({ storage: memory, now: () => 1 });
  daemons.add({ daemon: 'd1', machine: 'laptop', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
  const runtime = new ShellRuntime({ appVersion: '5.1.0', surfaces, daemons, connect: async () => transport });
  const view = await mount(
    <App
      runtime={runtime}
      themes={new ThemePreferenceStore(memory)}
      layouts={new DeviceLayoutStore(memory)}
      browser={browser}
      scroll={new ScrollMemory(null)}
    />,
  );
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 10; i += 1) await turn();
  };
  const text = () => view.container.querySelector('.fy-home')?.textContent ?? '';
  // The place itself is waited for (a busy machine needs more than a fixed count of turns); the turns after it would show one read too many.
  await settleUntil(() => text().includes('Could not check'), 'the place that could not be read', turn);
  await settle();
  expect(reads).toBe(1);
  expect(text()).toContain('Could not check');
  up = true;
  await interact(async () => {
    runtime.retryReads();
    transport.openFeed();
  });
  await settleUntil(() => text().includes('85% left'), 'the place read again', turn);
  await settle();
  expect(text()).toContain('85% left');
  expect(text()).not.toContain('Could not check');
  // The computer coming back is one more read, not one per signal.
  expect(reads).toBe(2);
  await view.unmount();
  window.history.replaceState({}, '', '/');
});
