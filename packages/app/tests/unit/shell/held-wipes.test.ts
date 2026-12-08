/**
 * WHEN THE DEVICE'S HELD READS ARE WIPED (every trigger, `docs/security.md`): the machine is unpaired, forgotten, removed
 * or re-paired; it refuses this device (`4403`); the daemon at its address is not the one paired (`4405`); and a plugin's
 * standing there changes. A standing that did not change wipes nothing.
 */
import { describe, expect, test } from 'bun:test';
import type { TransportRequest } from '../../../src/client/transport.ts';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { RelaySessionError } from '../../../src/session/session-client.ts';
import { DaemonReplacedError } from '../../../src/session/session-error.ts';
import { RELAY_CLOSE_CODES } from '../../../src/session/wire/index.ts';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { HeldStores } from '../../../src/storage/held-store.ts';
import { MemoryHeldBacking } from '../../support/memory-held-backing.ts';
import { memoryStore } from '../../../src/storage/records.ts';
import type { SurfaceEntry } from '../../../src/surfaces/registry.ts';
import { DaemonClient } from '../../../src/client/daemon-client.ts';
import { inventoryFromAnswer, type Inventory } from '../../../src/client/inventory.ts';
import { CORE, FakeTransport, inventoryOf, json, surface } from '../client/fixtures.ts';

const board = surface('board');
(board.manifest as unknown as { actions: { routes: unknown[] } }).actions.routes = [
  { key: 'GET /v1/ferrets', keep: true },
];
const surfaces: SurfaceEntry[] = [...CORE, board];
const READ = '["GET /v1/ferrets",[],[],[]]';

const settle = async (): Promise<void> => {
  for (let i = 0; i < 12; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

function rig(answer: ConstructorParameters<typeof FakeTransport>[0]) {
  const backing = new MemoryHeldBacking();
  const held = new HeldStores(backing, () => 1);
  const transport = new FakeTransport(answer);
  const daemons = new DaemonList({ storage: memoryStore(), now: () => 1 });
  daemons.add({ daemon: 'd1', machine: 'laptop', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
  const runtime = new ShellRuntime({ appVersion: '5.0.0', surfaces, daemons, connect: async () => transport, held });
  /** The device already holds one read of this machine, and of another one. */
  const seed = async (): Promise<void> => {
    for (const daemon of ['d1', 'other']) {
      await held.for(daemon).get(READ);
      await held.for(daemon).put(READ, { etag: '"e1"', body: { rows: [daemon] } });
    }
  };
  const holds = async (daemon: string): Promise<boolean> => (await held.for(daemon).get(READ)) !== undefined;
  return { backing, held, transport, daemons, runtime, seed, holds };
}

const live = (request: TransportRequest) =>
  request.path === '/v1/plugins' ? json(inventoryOf(surfaces)) : json({ protocol: 1, version: '5.0.0' });

describe('the device wipes what a machine said', () => {
  test('on unpair (forget, remove, sign-out here): that machine only', async () => {
    const r = rig(live);
    r.runtime.connection('d1');
    await settle();
    await r.seed();
    r.daemons.remove('d1');
    await settle();
    expect(await r.holds('d1')).toBe(false);
    expect(await r.holds('other')).toBe(true);
  });

  test('on a re-pair: before the new pairing is visible', async () => {
    const r = rig(live);
    await r.seed();
    r.daemons.add({ daemon: 'd1', machine: 'laptop', deviceId: 'dev2', address: 'http://127.0.0.1:40245' });
    await settle();
    expect(await r.holds('d1')).toBe(false);
    expect(await r.holds('other')).toBe(true);
  });

  test('on 4403: the machine refused this device', async () => {
    const r = rig(() => {
      throw new RelaySessionError('unknown device credential', RELAY_CLOSE_CODES.authRejected);
    });
    await r.seed();
    r.runtime.connection('d1');
    await settle();
    expect(r.runtime.isRefused('d1')).toBe(true);
    expect(await r.holds('d1')).toBe(false);
    expect(await r.holds('other')).toBe(true);
  });

  test('when the daemon at the address is not the one paired (its identity changed)', async () => {
    const r = rig(() => {
      throw new DaemonReplacedError('not the daemon paired', false);
    });
    await r.seed();
    r.runtime.connection('d1');
    await settle();
    expect(r.runtime.isReplaced('d1')).toBe(true);
    expect(await r.holds('d1')).toBe(false);
    expect(await r.holds('other')).toBe(true);
  });

  test("when a plugin's standing changes, the whole machine's store goes", async () => {
    let off = false;
    const r = rig(request =>
      request.path === '/v1/plugins'
        ? json(inventoryOf(surfaces, off ? { board: { on: false } } : {}))
        : json({ protocol: 1, version: '5.0.0' }),
    );
    r.runtime.connection('d1');
    await settle();
    await r.seed();
    off = true;
    const connection = r.runtime.connection('d1');
    if (connection.kind !== 'connected') throw new Error('not connected');
    await connection.client.refresh();
    await settle();
    expect(await r.holds('d1')).toBe(false);
    expect(await r.holds('other')).toBe(true);
  });

  test('a re-read that says the same wipes nothing', async () => {
    const r = rig(live);
    r.runtime.connection('d1');
    await settle();
    await r.seed();
    const connection = r.runtime.connection('d1');
    if (connection.kind !== 'connected') throw new Error('not connected');
    await connection.client.refresh();
    await settle();
    expect(await r.holds('d1')).toBe(true);
  });

  test("a client is handed this daemon's own store", async () => {
    const r = rig(live);
    r.runtime.connection('d1');
    await settle();
    const client = r.runtime.client('d1', 'board');
    const kept = 'GET /v1/ferrets';
    await client?.heldStore?.get(READ); // a kept read: reaches d1's store, which now expects its put
    await client?.heldStore?.put(READ, { etag: '"e2"', body: { rows: ['via client'] } });
    expect(client?.keeps?.(kept)).toBe(true);
    expect((await r.held.for('d1').get(READ))?.body).toEqual({ rows: ['via client'] });
    expect(await r.held.for('other').get(READ)).toBeUndefined();
  });

  test('without a store the client holds nothing on the device', async () => {
    const transport = new FakeTransport(live);
    const daemons = new DaemonList({ storage: memoryStore(), now: () => 1 });
    daemons.add({ daemon: 'd1', machine: 'laptop', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
    const runtime = new ShellRuntime({ appVersion: '5.0.0', surfaces, daemons, connect: async () => transport });
    runtime.connection('d1');
    await settle();
    expect(runtime.client('d1', 'board')?.heldStore).toBeUndefined();
    expect(runtime.client('d1', 'board')?.keeps).toBeUndefined();
  });
});

/**
 * A RELOAD IS A NEW PAGE OVER THE SAME DEVICE: the daemon list and the remembered shape (local storage) and the held
 * store (IndexedDB) outlive it. Each `open` is a fresh runtime over that storage, as `main.tsx` builds one.
 */
function device() {
  const storage = memoryStore();
  const backing = new MemoryHeldBacking();
  const first = new DaemonList({ storage, now: () => 1 });
  first.add({ daemon: 'd1', machine: 'laptop', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
  /** One page load: the machine answers its plugin list with `overrides` on this load, or `plugins` answers it. */
  const open = async (
    overrides: Parameters<typeof inventoryOf>[1] = {},
    plugins: (() => ReturnType<typeof json>) | undefined = undefined,
  ) => {
    const held = new HeldStores(backing, () => 1);
    const transport = new FakeTransport(request =>
      request.path === '/v1/plugins'
        ? (plugins?.() ?? json(inventoryOf(surfaces, overrides)))
        : json({ protocol: 1, version: '5.0.0' }),
    );
    const daemons = new DaemonList({ storage, now: () => 1 });
    const runtime = new ShellRuntime({ appVersion: '5.0.0', surfaces, daemons, connect: async () => transport, held });
    runtime.connection('d1');
    await settle();
    const seed = async (): Promise<void> => {
      await held.for('d1').get(READ);
      await held.for('d1').put(READ, { etag: '"e1"', body: { rows: ['d1'] } });
    };
    const holds = async (): Promise<boolean> => (await held.for('d1').get(READ)) !== undefined;
    return { runtime, seed, holds };
  };
  return { open };
}

/** The daemon runs another build of Board than this app (an update on one side): Board is `different`, not usable. */
const SKEWED = { board: { contract: 'board-on-the-daemon' } };

describe('a reload keeps what nothing changed', () => {
  test('a machine that agrees with this app: the held reads survive the reload', async () => {
    const d = device();
    const first = await d.open();
    await first.seed();
    const second = await d.open();
    expect(await second.holds()).toBe(true);
  });

  test('a machine on another build of a plugin (version skew): the held reads survive the reload', async () => {
    const d = device();
    const first = await d.open(SKEWED);
    expect(first.runtime.connection('d1').kind).toBe('connected');
    await first.seed();
    const second = await d.open(SKEWED);
    expect(await second.holds()).toBe(true);
  });

  test('a standing that moved between the loads wipes (a plugin switched off meanwhile)', async () => {
    const d = device();
    const first = await d.open();
    await first.seed();
    const second = await d.open({ board: { on: false } });
    expect(await second.holds()).toBe(false);
  });

  test('a standing that moved between the loads wipes (the skew was resolved by an update)', async () => {
    const d = device();
    const first = await d.open(SKEWED);
    await first.seed();
    const second = await d.open();
    expect(await second.holds()).toBe(false);
  });

  test('a standing that moved between the loads wipes (the plugin is no longer in the list: a grant narrowed)', async () => {
    const d = device();
    const first = await d.open();
    await first.seed();
    const second = await d.open({ board: null });
    expect(await second.holds()).toBe(false);
  });

  test('a skewed machine whose standing moves during the page still wipes', async () => {
    const d = device();
    const first = await d.open(SKEWED);
    await first.seed();
    const connection = first.runtime.connection('d1');
    if (connection.kind !== 'connected') throw new Error('not connected');
    // The same page re-reads after Board was switched off on the daemon.
    (connection.transport as FakeTransport).answer = request =>
      request.path === '/v1/plugins'
        ? json(inventoryOf(surfaces, { board: { on: false } }))
        : json({ protocol: 1, version: '5.0.0' });
    await connection.client.refresh();
    await settle();
    expect(await first.holds()).toBe(false);
  });
});

/** The machine is not answering: its daemon is restarting after an update (no connection reaches it). */
const DOWN = (): never => {
  throw new Error('connect ECONNREFUSED 127.0.0.1:40245');
};
/** The machine answers, but not with a list: a daemon still starting, or a proxy in front of it. */
const STARTING = () => json({ error: 'starting', code: 'unavailable' }, 503);

describe('a plugin list that did not answer is not a standing change', () => {
  test('a reopen while the daemon restarts (no connection) keeps the held reads, and so does the open after it', async () => {
    const d = device();
    const first = await d.open();
    await first.seed();
    const during = await d.open({}, DOWN);
    const connection = during.runtime.connection('d1');
    expect(connection.kind === 'connected' && connection.client.inventory?.kind).toBe('unreadable');
    expect(await during.holds()).toBe(true);
    const after = await d.open();
    expect(await after.holds()).toBe(true);
  });

  test('a reopen while the daemon answers 503 keeps the held reads, and so does the open after it', async () => {
    const d = device();
    const first = await d.open();
    await first.seed();
    const during = await d.open({}, STARTING);
    expect(await during.holds()).toBe(true);
    const after = await d.open();
    expect(await after.holds()).toBe(true);
  });

  test('a re-read that fails during the page keeps the held reads; the list answering the same keeps them too', async () => {
    const d = device();
    const page = await d.open();
    await page.seed();
    const connection = page.runtime.connection('d1');
    if (connection.kind !== 'connected') throw new Error('not connected');
    const transport = connection.transport as FakeTransport;
    const answer = transport.answer;
    transport.answer = request => (request.path === '/v1/plugins' ? DOWN() : answer(request));
    await connection.client.refresh();
    await settle();
    expect(connection.client.inventory?.kind).toBe('unreadable');
    expect(await page.holds()).toBe(true);
    transport.answer = answer;
    await connection.client.refresh();
    await settle();
    expect(await page.holds()).toBe(true);
  });

  test('a failed read and then a narrowed list still wipes (the change is measured from the last real answer)', async () => {
    const d = device();
    const page = await d.open();
    await page.seed();
    const connection = page.runtime.connection('d1');
    if (connection.kind !== 'connected') throw new Error('not connected');
    const transport = connection.transport as FakeTransport;
    const answer = transport.answer;
    transport.answer = request => (request.path === '/v1/plugins' ? DOWN() : answer(request));
    await connection.client.refresh();
    await settle();
    transport.answer = request =>
      request.path === '/v1/plugins' ? json(inventoryOf(surfaces, { board: null })) : answer(request);
    await connection.client.refresh();
    await settle();
    expect(await page.holds()).toBe(false);
  });

  test('a refusal IS an answer: a 403 for the plugin list still wipes', async () => {
    const d = device();
    const first = await d.open();
    await first.seed();
    const refused = await d.open({}, () => json({ error: 'not granted', code: 'grant_not_granted' }, 403));
    expect(await refused.holds()).toBe(false);
  });

  test('another protocol IS an answer: a protocol mismatch still wipes', async () => {
    const d = device();
    const first = await d.open();
    await first.seed();
    const other = await d.open({}, () => json({ protocol: 99, plugins: [] }));
    expect(await other.holds()).toBe(false);
  });
});

/** The machine wants its passkey (the 8 h unlock expired, or a step-up): an answer about the person, not about any plugin. */
const LOCKED = () => json({ error: 'confirm it is you', code: 'unlock_required' }, 401);
const LOCKED_403 = () => json({ error: 'confirm it is you', code: 'unlock_required' }, 403);
const STEP_UP = () => json({ error: 'confirm it is you', code: 'grant_step_up_required' }, 403);

describe('a locked device keeps what it already held, read-only', () => {
  for (const [name, answer] of [
    ['401 unlock_required', LOCKED],
    ['403 unlock_required', LOCKED_403],
    ['403 grant_step_up_required', STEP_UP],
  ] as const)
    test(`a reopen answered ${name} keeps the held reads, and so does the open after the unlock`, async () => {
      const d = device();
      const first = await d.open();
      await first.seed();
      const locked = await d.open({}, answer);
      expect(await locked.holds()).toBe(true);
      const unlocked = await d.open();
      expect(await unlocked.holds()).toBe(true);
    });

  test('the locked page still draws from what it remembered: the board stays allowed, the held row is peeked', async () => {
    const d = device();
    const first = await d.open();
    await first.seed();
    const locked = await d.open({}, LOCKED);
    const connection = locked.runtime.connection('d1');
    if (connection.kind !== 'connected') throw new Error('not connected');
    expect(connection.client.standing('board')).toEqual({ state: 'allowed' });
    const row = await locked.runtime.client('d1', 'board')?.heldStore?.get(READ);
    expect(row?.body).toEqual({ rows: ['d1'] });
  });

  test('the machine locking during the page (a re-read answers locked) keeps the held reads either side of the peek', async () => {
    const d = device();
    const page = await d.open();
    await page.seed();
    const store = page.runtime.client('d1', 'board')?.heldStore;
    const connection = page.runtime.connection('d1');
    if (connection.kind !== 'connected') throw new Error('not connected');
    expect((await store?.get(READ))?.body).toEqual({ rows: ['d1'] });
    const transport = connection.transport as FakeTransport;
    const answer = transport.answer;
    transport.answer = request => (request.path === '/v1/plugins' ? LOCKED() : answer(request));
    await connection.client.refresh();
    await settle();
    expect(await page.holds()).toBe(true);
    expect(connection.client.standing('board')).toEqual({ state: 'allowed' });
    expect((await store?.get(READ))?.body).toEqual({ rows: ['d1'] });
    transport.answer = answer;
    await connection.client.refresh();
    await settle();
    expect(await page.holds()).toBe(true);
  });

  test('a locked answer and then a narrowed list still wipes (measured from the last real answer)', async () => {
    const d = device();
    const page = await d.open();
    await page.seed();
    const connection = page.runtime.connection('d1');
    if (connection.kind !== 'connected') throw new Error('not connected');
    const transport = connection.transport as FakeTransport;
    const answer = transport.answer;
    transport.answer = request => (request.path === '/v1/plugins' ? LOCKED() : answer(request));
    await connection.client.refresh();
    await settle();
    transport.answer = request =>
      request.path === '/v1/plugins' ? json(inventoryOf(surfaces, { board: null })) : answer(request);
    await connection.client.refresh();
    await settle();
    expect(await page.holds()).toBe(false);
  });

  test('a write while locked is still sent and still asks for the unlock; nothing goes without it', async () => {
    const d = device();
    const first = await d.open();
    await first.seed();
    const asked: unknown[] = [];
    const transport = new FakeTransport(request =>
      request.path === '/v1/plugins'
        ? LOCKED()
        : request.path === '/v1/health'
          ? json({ protocol: 1, version: '5.0.0' })
          : LOCKED(),
    );
    const writable = [...CORE, surface('board', { routes: ['POST /v1/write'] })];
    const remembered = inventoryFromAnswer({ status: 200, body: inventoryOf(writable) }) as Extract<
      Inventory,
      { kind: 'read' }
    >;
    const client = new DaemonClient({
      transport,
      surfaces: writable,
      remembered,
      personActing: () => true,
      passkey: {
        daemon: {
          daemon: 'd1',
          machine: 'laptop',
          address: 'http://127.0.0.1:40245',
          deviceId: 'dev',
          carriers: [],
          pairedAt: 1,
          lastSelectedAt: 1,
        },
        handler: {
          ask: async () => false,
          focus: () => {},
          locked: () => [],
          subscribe: () => () => {},
          need: a => (a.status === 401 ? { kind: 'unlock' } : undefined),
          confirm: async () => {
            asked.push('unlock');
            return false;
          },
        },
      },
    });
    await client.start();
    expect(client.standing('board')).toEqual({ state: 'allowed' });
    await client
      .forPackage('board')
      .call('POST /v1/write')
      .catch(() => undefined);
    expect(transport.requests.filter(r => r.path === '/v1/write')).toHaveLength(1);
    expect(asked).toEqual(['unlock']);
    client.stop();
  });

  test('a device the machine does not know (401 unknown_device) still wipes', async () => {
    const d = device();
    const first = await d.open();
    await first.seed();
    const refused = await d.open({}, () => json({ error: 'unknown device', code: 'unknown_device' }, 401));
    expect(await refused.holds()).toBe(false);
  });

  test('a grant narrowed (403 grant_not_granted) still wipes', async () => {
    const d = device();
    const first = await d.open();
    await first.seed();
    const refused = await d.open({}, () => json({ error: 'not granted', code: 'grant_not_granted' }, 403));
    expect(await refused.holds()).toBe(false);
  });
});
