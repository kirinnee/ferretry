import { expect, test } from 'bun:test';
import type { MissingPlace } from '../../../src/client/transport.ts';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { DeviceLayoutStore } from '../../../src/layout/device-layout.ts';
import { ScrollMemory } from '../../../src/scroll/scroll-memory.ts';
import { App } from '../../../src/shell/app.tsx';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { memoryStore } from '../../../src/storage/records.ts';
import { ThemePreferenceStore } from '../../../src/theme/preferences.ts';
import { interact, mount } from '../../support/dom.ts';
import { CORE, FakeTransport, inventoryOf, json } from '../client/fixtures.ts';

class FullRelay extends FakeTransport {
  full = false;
  lacks: MissingPlace | undefined;
  readonly #told = new Set<() => void>();
  crowded(): boolean {
    return this.full;
  }
  missing(): MissingPlace | undefined {
    return this.lacks;
  }
  onCrowded(listener: () => void): () => void {
    this.#told.add(listener);
    return () => this.#told.delete(listener);
  }
  turn(full: boolean): void {
    this.full = full;
    for (const listener of this.#told) listener();
  }
}

test('a page the relay has no place for says what to do, is not called offline, and goes quiet by itself', async () => {
  window.history.replaceState({}, '', '/d/d1');
  const transport = new FullRelay(request =>
    request.path === '/v1/plugins'
      ? json(inventoryOf([...CORE]))
      : request.path === '/v1/health'
        ? json({ protocol: 1, version: '5.0.0' })
        : json({ error: 'none', code: 'not_found' }, 404),
  );
  const storage = memoryStore();
  const daemons = new DaemonList({ storage, now: () => 1 });
  daemons.add({ daemon: 'd1', machine: 'laptop', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
  const runtime = new ShellRuntime({
    appVersion: '5.0.0',
    surfaces: [...CORE],
    daemons,
    connect: async () => transport,
  });
  const view = await mount(
    <App
      runtime={runtime}
      themes={new ThemePreferenceStore(storage)}
      layouts={new DeviceLayoutStore(storage)}
      browser={{
        matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
        document: { documentElement: document.documentElement },
      }}
      scroll={new ScrollMemory(null)}
    />,
  );
  for (let i = 0; i < 12; i += 1) await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
  const bar = () => document.body.querySelector('[data-crowded-bar]');
  expect(bar()).toBeNull();
  expect(runtime.online('d1')).toBe(false);
  await interact(() => transport.turn(true));
  expect(bar()?.textContent).toContain('Close another page');
  expect(bar()?.getAttribute('role')).toBe('status');
  // It names what is really missing: with the rows there, new messages do arrive.
  expect(bar()?.textContent).toContain('new messages do not arrive');
  transport.lacks = 'requests';
  await interact(() => transport.turn(true));
  expect(bar()?.textContent).toContain('cannot send or load');
  transport.lacks = 'news';
  await interact(() => transport.turn(true));
  expect(bar()?.textContent).toContain('no notifications');
  expect(bar()?.textContent).not.toContain('messages');
  expect(bar()?.textContent).toContain('Close another page');
  expect(runtime.online('d1')).toBe(true);
  await interact(() => transport.turn(false));
  expect(bar()).toBeNull();
  await view.unmount();
});
