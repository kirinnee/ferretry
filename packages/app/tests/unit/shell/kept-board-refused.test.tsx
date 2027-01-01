/**
 * A device the machine has removed, on the REAL shell and the REAL Board: the page opens on the tasks this device kept, the machine
 * then answers "this device is not accepted" (`4403`), and the tasks leave the page at once, not only the store.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { ensureDom, interact, mount } from '../../../src/testing/dom.ts';
import { settleUntil } from '../../../src/testing/settle.ts';
import { RelaySessionError } from '../../../src/session/session-client.ts';
import { RELAY_CLOSE_CODES } from '../../../src/session/wire/index.ts';
import type { TransportAnswer, TransportRequest } from '../../../src/client/transport.ts';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { generated } from '../../../src/generated/surfaces.ts';
import { DeviceLayoutStore } from '../../../src/layout/device-layout.ts';
import { ScrollMemory } from '../../../src/scroll/scroll-memory.ts';
import { App } from '../../../src/shell/app.tsx';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { ShapeMemory } from '../../../src/shell/shape-memory.ts';
import { HeldStores } from '../../../src/storage/held-store.ts';
import { memoryStore } from '../../../src/storage/records.ts';
import type { SurfaceEntry } from '../../../src/surfaces/registry.ts';
import { ThemePreferenceStore } from '../../../src/theme/preferences.ts';
import { CORE, FakeTransport, inventoryOf, json } from '../client/fixtures.ts';
import { MemoryHeldBacking } from '../../support/memory-held-backing.ts';
import { staleMarkGrace } from '../../../src/ui/stale-mark.tsx';
// The mark waits for a computer to be silent a while before it says so (staleMarkGrace); these rows are about what it says, so it does not wait.
beforeAll(() => {
  staleMarkGrace.ms = 0;
});
afterAll(() => {
  staleMarkGrace.ms = 8_000;
});

const board = generated.surfaces.find(entry => entry.id === 'board');
if (board === undefined) throw new Error('no Board in the registry');
const surfaces: readonly SurfaceEntry[] = [...CORE, board as SurfaceEntry];
const TITLE = 'Paint the shed';
const PROJECT = '00000000-0000-4000-8000-000000000001';
const AT = '2026-08-01T09:00:00.000Z';
const FERRET = { kind: 'ferret', name: 'a-ferret', ferret: 'a-ferret' };

/** One task in Doing, as the machine's Board answers it. */
const TASK = {
  format: 1,
  id: 'F1',
  machineId: 'laptop',
  projectId: PROJECT,
  laneId: 'doing',
  lane: 'doing',
  work: { kind: 'make', stage: 'work' },
  badges: [],
  kind: 'feature',
  title: TITLE,
  summary: '',
  ask: { text: 'do it', source: 'session:a-ferret' },
  clarifications: [],
  premise: '',
  context: '',
  terms: [],
  brief: '',
  owner: 'a-ferret',
  assignee: null,
  parent: null,
  dependsOn: [],
  blocked: null,
  dropped: null,
  links: { prs: [], branch: null, commits: [], docs: [] },
  files: [],
  order: null,
  createdAt: AT,
  createdBy: FERRET,
  history: [{ seq: 1, at: AT, actor: FERRET, type: 'created', laneId: 'new' }],
  lastTouchedAt: AT,
  touchedBy: 'a-ferret',
  activity: 'active',
  rollup: {
    children: 0,
    byCategory: { backlog: 0, active: 0, shipped: 0, verify: 0, closed: 0 },
    active: 0,
    lastTouchedAt: null,
  },
  openAsks: [],
  blockedBy: [],
  blocks: [],
  shippedIn: null,
  askedBy: 'person',
};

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
      return tagged({
        counts: { closedHidden: 0, stale: 0, orphaned: 0, active: 0 },
        lanes: { [PROJECT]: { doing: 1 } },
        version: 1,
        quarantined: [],
      });
    case '/v1/board/find':
      return tagged({
        v: 1,
        tasks: request.query?.lane === 'doing' ? [TASK] : [],
        next: null,
        version: 1,
        category: null,
      });
    default:
      return json({ error: 'no route', code: 'not_found' }, 404);
  }
};

/** What the first opening keeps was kept five minutes ago: old enough for the page to say its age. */
const held = new HeldStores(new MemoryHeldBacking(), () => Date.now() - 300_000);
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

    const verdict = Promise.withResolvers<never>();
    const page = await openBoard(async () => await verdict.promise);
    try {
      await settleUntil(() => page.shows(TITLE), 'the kept task, before any answer', interact);
      expect(page.runtime.isRefused('ws')).toBe(false);
      expect(page.shows('What changed on Laptop since then is not here yet.')).toBe(true);
      expect(page.shows('atlas')).toBe(true);

      verdict.reject(new RelaySessionError('this device is not accepted', RELAY_CLOSE_CODES.authRejected));
      await settleUntil(() => page.runtime.isRefused('ws'), 'the refusal', interact);
      expect(page.shows(TITLE)).toBe(false);
      expect(page.shows('atlas')).toBe(false);
      expect(page.view.container.querySelector('.fy-board')).toBeNull();
    } finally {
      await page.view.unmount();
    }

    // And the device kept nothing of it: the next opening on a silent machine has nothing to draw.
    const silent = Promise.withResolvers<never>();
    const after = await openBoard(async () => await silent.promise);
    try {
      for (let turn = 0; turn < 40; turn += 1)
        await interact(() => new Promise<void>(resolve => setImmediate(resolve)));
      expect(after.shows(TITLE)).toBe(false);
      expect(after.shows('atlas')).toBe(false);
    } finally {
      await after.view.unmount();
    }
  });
});
