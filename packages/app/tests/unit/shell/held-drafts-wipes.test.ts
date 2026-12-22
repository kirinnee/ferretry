/**
 * WHEN THE DEVICE'S UNSAVED FILE DRAFTS ARE WIPED (`docs/security/held-drafts.md`): with the pairing's ends — unpair, forget,
 * re-pair, a different daemon at the address — and NOT on a `4403` (a cleartext word a relay can forge), when a plugin's standing
 * changes (a locked device refuses the plugin list) or when the connection is lost: typed text outlives all of them. Only Ferrets
 * is handed the door.
 */
import { describe, expect, test } from 'bun:test';
import type { TransportRequest } from '../../../src/client/transport.ts';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { RelaySessionError } from '../../../src/session/session-client.ts';
import { DaemonReplacedError } from '../../../src/session/session-error.ts';
import { RELAY_CLOSE_CODES } from '../../../src/session/wire/index.ts';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { DraftStores, draftDoorOfClient } from '../../../src/storage/held-drafts.ts';
import { memoryStore } from '../../../src/storage/records.ts';
import type { SurfaceEntry } from '../../../src/surfaces/registry.ts';
import { CORE, FakeTransport, inventoryOf, json, surface } from '../client/fixtures.ts';
import { MemoryHeldBacking } from '../../support/memory-held-backing.ts';

const board = surface('board');
const surfaces: SurfaceEntry[] = [...CORE, board];
const ROW = { baseVersion: 'v1', baseText: 'a\n', text: 'b\n', at: 1 };

const settle = async (): Promise<void> => {
  for (let i = 0; i < 12; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

function rig(answer: ConstructorParameters<typeof FakeTransport>[0]) {
  const drafts = new DraftStores(new MemoryHeldBacking(), () => 1);
  const daemons = new DaemonList({ storage: memoryStore(), now: () => 1 });
  daemons.add({ daemon: 'd1', machine: 'laptop', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
  const runtime = new ShellRuntime({
    appVersion: '5.0.0',
    surfaces,
    daemons,
    connect: async () => new FakeTransport(answer),
    drafts,
  });
  const seed = async (): Promise<void> => {
    for (const daemon of ['d1', 'other']) await drafts.door(daemon).keep('f1', 'a.ts', ROW);
  };
  const holds = async (daemon: string): Promise<boolean> =>
    (await drafts.door(daemon).read('f1', 'a.ts')) !== undefined;
  return { drafts, daemons, runtime, seed, holds };
}

const live = (request: TransportRequest) =>
  request.path === '/v1/plugins' ? json(inventoryOf(surfaces)) : json({ protocol: 1, version: '5.0.0' });

describe('the device wipes the drafts when the pairing ends', () => {
  test('on unpair: that machine only', async () => {
    const r = rig(live);
    r.runtime.connection('d1');
    await settle();
    await r.seed();
    r.daemons.remove('d1');
    await settle();
    expect(await r.holds('d1')).toBe(false);
    expect(await r.holds('other')).toBe(true);
  });

  test('on a re-pair', async () => {
    const r = rig(live);
    await r.seed();
    r.daemons.add({ daemon: 'd1', machine: 'laptop', deviceId: 'dev2', address: 'http://127.0.0.1:40245' });
    await settle();
    expect(await r.holds('d1')).toBe(false);
    expect(await r.holds('other')).toBe(true);
  });

  test('when the daemon at the address is not the one paired', async () => {
    const r = rig(() => {
      throw new DaemonReplacedError('not the daemon paired', false);
    });
    await r.seed();
    r.runtime.connection('d1');
    await settle();
    expect(r.runtime.isReplaced('d1')).toBe(true);
    expect(await r.holds('d1')).toBe(false);
  });
});

describe('and keeps them through a lock, a lost connection or a 4403', () => {
  test('a 4403 (which a relay can forge) deletes nothing; the unpair that follows does', async () => {
    const r = rig(() => {
      throw new RelaySessionError('unknown device credential', RELAY_CLOSE_CODES.authRejected);
    });
    await r.seed();
    r.runtime.connection('d1');
    await settle();
    expect(r.runtime.isRefused('d1')).toBe(true);
    expect(await r.holds('d1')).toBe(true);
    r.daemons.remove('d1');
    await settle();
    expect(await r.holds('d1')).toBe(false);
    expect(await r.holds('other')).toBe(true);
  });

  test("a plugin's standing changing (what a locked device's refused plugin list does) wipes no draft", async () => {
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
    expect(await r.holds('d1')).toBe(true);
  });

  test('a machine that cannot be reached is not a wipe', async () => {
    const r = rig(() => {
      throw new Error('offline');
    });
    await r.seed();
    r.runtime.connection('d1');
    await settle();
    expect(await r.holds('d1')).toBe(true);
  });
});

describe('the door a half is handed', () => {
  test("is this daemon's own", async () => {
    const r = rig(live);
    r.runtime.connection('d1');
    await settle();
    const board = r.runtime.client('d1', 'board');
    // No other plugin is handed the door: it is Ferrets' own (a guard against mistakes; plugins share the origin).
    expect(board === undefined ? 'no client' : draftDoorOfClient(board)).toBeUndefined();
    const client = r.runtime.client('d1', 'ferrets');
    const door = client === undefined ? undefined : draftDoorOfClient(client);
    expect(await door?.keep('f1', 'a.ts', ROW)).toBe(true);
    expect(await r.drafts.door('d1').read('f1', 'a.ts')).toEqual(ROW);
    expect(await r.drafts.door('other').read('f1', 'a.ts')).toBeUndefined();
  });

  test('refuses every keep where the browser has no storage (`drafts: null`)', async () => {
    const daemons = new DaemonList({ storage: memoryStore(), now: () => 1 });
    daemons.add({ daemon: 'd1', machine: 'laptop', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
    const runtime = new ShellRuntime({
      appVersion: '5.0.0',
      surfaces,
      daemons,
      connect: async () => new FakeTransport(live),
      drafts: null,
    });
    runtime.connection('d1');
    await settle();
    const client = runtime.client('d1', 'ferrets');
    expect(await (client === undefined ? undefined : draftDoorOfClient(client))?.keep('f1', 'a.ts', ROW)).toBe(false);
  });
});
