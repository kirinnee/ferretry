/**
 * A device the machine has removed, on the REAL shell and the REAL Board: the page opens on the tasks this device kept, the machine
 * then answers "this device is not accepted" (`4403`), and the tasks leave the page at once, not only the store.
 */
import { afterAll, describe, expect, it } from 'bun:test';
import { ensureDom, interact, mount, settleUntil } from '@ferretry/app/testing';
import { RELAY_CLOSE_CODES, RelaySessionError } from '@ferretry/app';
import type { TransportAnswer, TransportRequest } from '../../../../../app/src/client/transport.ts';
import { DaemonList } from '../../../../../app/src/daemons/daemon-list.ts';
import { generated } from '../../../../../app/src/generated/surfaces.ts';
import { DeviceLayoutStore } from '../../../../../app/src/layout/device-layout.ts';
import { ScrollMemory } from '../../../../../app/src/scroll/scroll-memory.ts';
import { App } from '../../../../../app/src/shell/app.tsx';
import { ShellRuntime } from '../../../../../app/src/shell/runtime.ts';
import { ShapeMemory } from '../../../../../app/src/shell/shape-memory.ts';
import { HeldStores } from '../../../../../app/src/storage/held-store.ts';
import { memoryStore } from '../../../../../app/src/storage/records.ts';
import type { SurfaceEntry } from '../../../../../app/src/surfaces/registry.ts';
import { ThemePreferenceStore } from '../../../../../app/src/theme/preferences.ts';
import { CORE, FakeTransport, inventoryOf, json } from '../../../../../app/tests/unit/client/fixtures.ts';
import { MemoryHeldBacking } from '../../../../../app/tests/support/memory-held-backing.ts';
import { boardTask, COUNTS, deferred, PROJECT } from './board-support.ts';

const board = generated.surfaces.find(entry => entry.id === 'board');
if (board === undefined) throw new Error('no Board in the registry');
const surfaces: readonly SurfaceEntry[] = [...CORE, board as SurfaceEntry];
const TITLE = 'Paint the shed';

const tagged = (body: unknown): TransportAnswer => ({ ...json(body), headers: { etag: '"kept"' } });

/** A machine that is up and has one task in Doing. */
const up = (request: TransportRequest): TransportAnswer => {
  switch (request.path) {
    case '/v1/plugins':
      return json(inventoryOf(surfaces));
    case '/v1/health':
      return json({ protocol: 1, version: '5.0.0' });
    case '/v1/board/projects':
      return json({ projects: [{ id: PROJECT, name: 'atlas', path: '/srv/atlas' }], current: null });
    case '/v1/board/counts':
      return tagged({ counts: COUNTS, lanes: { [PROJECT]: { doing: 1 } }, version: 1, quarantined: [] });
    case '/v1/board/find':
      return tagged({
        v: 1,
        tasks: request.query?.lane === 'doing' ? [boardTask('F1', { title: TITLE })] : [],
        next: null,
        version: 1,
        category: null,
      });
    default:
      return json({ error: 'no route', code: 'not_found' }, 404);
  }
};

const held = new HeldStores(new MemoryHeldBacking(), () => Date.now());
const shape = new ShapeMemory(memoryStore());

/** The app of this browser opened at the Board page: the same kept store and the same remembered machine each time. */
const openBoard = async (answer: (request: TransportRequest) => Promise<TransportAnswer> | TransportAnswer) => {
  ensureDom();
  const storage = memoryStore();
  const daemons = new DaemonList({ storage: memoryStore(), now: () => 1 });
  daemons.add({ daemon: 'ws', machine: 'Laptop', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
  const transport = new FakeTransport(answer);
  const runtime = new ShellRuntime({
    appVersion: '5.0.0',
    surfaces,
    daemons,
    shape,
    held,
    connect: async () => transport,
  });
  window.history.replaceState(null, '', '/d/ws/board');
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
  const shows = (text: string): boolean => view.container.textContent?.includes(text) === true;
  return { runtime, view, shows };
};

afterAll(() => window.history.replaceState(null, '', '/'));

describe('the board of a machine that removed this device', () => {
  it('draws what was kept, and takes it off the page the moment the machine says so', async () => {
    const first = await openBoard(up);
    await settleUntil(() => first.shows(TITLE), 'the task of a machine that is up', interact);
    await first.view.unmount();

    const verdict = deferred<never>();
    const page = await openBoard(async () => await verdict.promise);
    try {
      await settleUntil(() => page.shows(TITLE), 'the kept task, before any answer', interact);
      expect(page.runtime.isRefused('ws')).toBe(false);

      verdict.reject(new RelaySessionError('this device is not accepted', RELAY_CLOSE_CODES.authRejected));
      await settleUntil(() => page.runtime.isRefused('ws'), 'the refusal', interact);
      expect(page.shows(TITLE)).toBe(false);
      expect(page.view.container.querySelector('.fy-board')).toBeNull();
    } finally {
      await page.view.unmount();
    }

    // And the device kept nothing of it: the next opening on a silent machine has nothing to draw.
    const silent = deferred<never>();
    const after = await openBoard(async () => await silent.promise);
    try {
      for (let turn = 0; turn < 40; turn += 1)
        await interact(() => new Promise<void>(resolve => setImmediate(resolve)));
      expect(after.shows(TITLE)).toBe(false);
    } finally {
      await after.view.unmount();
    }
  });
});
