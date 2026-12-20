import { describe, expect, test } from 'bun:test';
import { type ApiRequest, type CarrierKey, type Log, errorResponse } from '@ferretry/kernel/contract';
import { session } from '@ferretry/kernel/host';
import { fixedClock } from '@ferretry/kernel/testing';
import { LANES, LINK_CLOSES, REMOTES_PROTOCOL } from '../../contract/index.ts';
import { acceptLink } from '../../daemon/lib/accept.ts';
import { WorkerRegistry } from '../../daemon/lib/registry.ts';
import { daemonIdentity, enrol, FakeDeviceMode, sessionCrypto, WorkerClient } from '../support/session-client.ts';

/**
 * A FAKE WORKER OVER A REAL SESSION: the kernel's own session layer (real handshake, real sealed records, a device-proved
 * stream open) in front of the plugin's real link and registry. Only the device records are scripted
 * (`FakeDeviceMode`), standing where Access's are; the worker gate itself is Gate's (`admission-worker.test.ts`).
 */

const LINK = '/v1/remotes/link';
const log: Log = { debug() {}, info() {}, warn() {}, error() {}, child: () => log };
const hello = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({
    t: 'hello',
    protocol: REMOTES_PROTOCOL,
    name: 'build box',
    capabilities: ['android', 'browser'],
    ...over,
  });

async function machine() {
  const identity = await daemonIdentity();
  const mode = new FakeDeviceMode();
  const clock = fixedClock('2026-12-19T09:00:00.000Z');
  const registry = new WorkerRegistry();
  const accept = acceptLink({ registry, clock, log });
  const layer = session.createSessionLayer({
    crypto: sessionCrypto,
    identity,
    modes: key => (key === 'device' ? mode : undefined),
    dispatch: async () => errorResponse(404, 'no routes here', 'not_found'),
    sockets: {
      upgrade: async (request: ApiRequest) => {
        if (request.path !== LINK) return { outcome: 'unclaimed' };
        const attach = await accept({ request, params: new Map() });
        return { outcome: 'accepted', attach };
      },
      reauthorize: () => true,
    },
    clock,
  });
  const dial = async (name: string, existing?: Awaited<ReturnType<typeof enrol>>) => {
    const worker = existing ?? (await enrol(mode, name));
    const client = new WorkerClient(layer.open('relay' as CarrierKey));
    await client.open(identity.daemonId, worker, LINK);
    return { worker, client };
  };
  return { mode, registry, layer, dial, clock };
}

describe('a worker over a real session', () => {
  test('says hello, is welcomed and listed; a revoke ends the link with 4403 and takes it off the list', async () => {
    const m = await machine();
    const { worker, client } = await m.dial('rig1');
    expect(client.records.find(r => r.t === 'stream-opened')).toBeDefined();

    await client.data(hello());
    expect(client.texts()).toEqual([{ t: 'welcome', protocol: REMOTES_PROTOCOL, worker: worker.deviceId }]);
    expect(m.registry.list()).toMatchObject([
      { id: worker.deviceId, name: 'build box', capabilities: ['android', 'browser'] },
    ]);

    m.mode.revoke(worker.deviceId);
    await client.pump();
    expect(client.end?.code).toBe(4403);
    expect(m.registry.list()).toEqual([]);
    m.layer.close();
  });

  test('a hello that counts past the bound is capped, listed at the bound, and the welcome says so', async () => {
    const m = await machine();
    const { worker, client } = await m.dial('rig-big');
    await client.data(hello({ counts: { android: 500 } }));
    expect(client.texts()).toEqual([
      {
        t: 'welcome',
        protocol: REMOTES_PROTOCOL,
        worker: worker.deviceId,
        notes: ['This worker said 500 for android; Ferretry lists at most 64, so it shows 64.'],
      },
    ]);
    expect(m.registry.list()).toMatchObject([{ id: worker.deviceId, counts: { android: 64 } }]);
    m.layer.close();
  });

  test('the bus bytes ride the data frames both ways over the real session', async () => {
    const m = await machine();
    const heard: number[][] = [];
    m.registry.onLinked(live => live.lane('phones').onData(chunk => heard.push([...chunk])));
    const { worker, client } = await m.dial('rig2');
    await client.data(hello());
    await client.data(new Uint8Array([0, 0, 0, 3, LANES.phones, 123, 125]));
    expect(heard).toEqual([[123, 125]]);

    expect(
      m.registry
        .get(worker.deviceId)
        ?.lane('phones')
        .write(new Uint8Array([4, 5, 6])),
    ).toBe(3);
    await client.pump();
    expect(client.byteChunks()).toEqual([new Uint8Array([0, 0, 0, 4, LANES.phones, 4, 5, 6])]);
    m.layer.close();
  });

  test('a malformed hello is told why and the link closes; a worker that never says hello is closed at the deadline', async () => {
    const m = await machine();
    const bad = await m.dial('rig3');
    await bad.client.data(hello({ capabilities: ['toaster'] }));
    expect(bad.client.records.find(r => r.t === 'stream-close')).toMatchObject({
      code: LINK_CLOSES.badHello.code,
      reason: expect.stringContaining('"toaster"'),
    });
    expect(m.registry.list()).toEqual([]);

    const silent = await m.dial('rig4');
    await m.clock.advance(11_000);
    await silent.client.pump();
    expect(silent.client.records.find(r => r.t === 'stream-close')).toMatchObject({
      code: LINK_CLOSES.helloLate.code,
    });
    m.layer.close();
  });

  test('a worker that links twice keeps one entry, and the older link is ended as replaced', async () => {
    const m = await machine();
    const first = await m.dial('rig5');
    await first.client.data(hello());
    const again = await m.dial('rig5', first.worker);
    await again.client.data(hello({ name: 'second' }));
    await first.client.pump();
    expect(first.client.records.find(r => r.t === 'stream-close')).toMatchObject({
      code: LINK_CLOSES.replaced.code,
    });
    expect(m.registry.list()).toMatchObject([{ id: first.worker.deviceId, name: 'second' }]);
    m.layer.close();
  });
});
