import { describe, expect, test } from 'bun:test';
import { milliseconds } from '@ferretry/std';
import type {
  BusPayload,
  BusPeer,
  BusApi,
  StreamEvent,
  StreamFrom,
  StreamVersion,
} from '../../../contract/bus/index.ts';
import type { Cancel } from '../../../contract/ports/clock.ts';
import {
  BusEngine,
  type SizedTransport,
  type StreamItem,
  type StreamSource,
  type StreamStart,
} from '../../../bus/index.ts';
import { HostLink } from '../../../host/link/lib/host-link.ts';
import { relayCrypto } from '../host-session/identities.ts';
import { HELLO, IDENTITY, OWNER, PRINCIPAL, welcome } from '../bus/rig.ts';
import { type FakeConnection, hostKey, makeLinkRig, until } from './rig.ts';

/** A tail the host serves: re-readable by version, as the Tail log is, and it keeps growing while the link is down. */
class Tail implements StreamSource {
  readonly items: StreamItem[] = [];
  private readonly wakes = new Set<() => void>();
  append(body: BusPayload): void {
    this.items.push({ version: { epoch: 1, seq: this.items.length + 1 }, body });
    for (const wake of [...this.wakes]) wake();
  }
  start(from: StreamFrom): StreamStart {
    return { kind: 'resume', after: from === 'none' ? (this.items.at(-1)?.version ?? null) : from };
  }
  read(after: StreamVersion | null, max: number): readonly StreamItem[] {
    const index = after === null ? 0 : this.items.findIndex(item => item.version.seq > after.seq);
    return index < 0 ? [] : this.items.slice(index, index + max);
  }
  watch(wake: () => void): Cancel {
    this.wakes.add(wake);
    return () => this.wakes.delete(wake);
  }
}

describe('H17: the host link drops mid-reply', () => {
  test('the tail catches up on return with none of its records lost or repeated, under the same epoch', async () => {
    // Arrange: a host serving a tail, a daemon following it, one link between them
    const daemonBuses: BusEngine[] = [];
    let follower: BusPeer<BusApi> | undefined;
    // The daemon's bus is built the moment a link is attached: the process's hello may be the first thing on it.
    const rig = await makeLinkRig({
      onAttach: accepted => {
        const bus = new BusEngine({
          side: 'host',
          transport: accepted.transport as unknown as SizedTransport<never>,
          clock: rig.clock,
          admit: () => ({ ok: true, welcome: welcome() }),
          methods: {},
          handlers: {},
        });
        daemonBuses.push(bus);
        bus.start();
        follower = bus.peer({ caller: OWNER, principal: PRINCIPAL });
        void until(() => bus.state === 'ready', 'the bus ready').then(follow);
      },
    });
    const key = await hostKey();
    rig.mode.keys.set(key.linkId, key.spki);
    const tail = new Tail();
    const connections: FakeConnection[] = [];
    let reachable = true;
    const processEpochs: number[] = [];
    const hostBuses: BusEngine[] = [];
    const heard: number[] = [];
    let last: StreamVersion | undefined;
    let droppedAt: number | undefined;
    const follow = (): void => {
      if (follower === undefined) return;
      follower.open('tail' as never, last ?? { epoch: 1, seq: 0 }, ((event: StreamEvent<BusPayload, BusPayload>) => {
        if (event.kind !== 'item') return;
        heard.push(event.body as number);
        last = event.version;
        if (heard.length === 10 && droppedAt === undefined) {
          droppedAt = heard.length;
          reachable = false;
          connections[0]?.drop();
        }
      }) as never);
    };
    const link = new HostLink({
      crypto: relayCrypto,
      clock: rig.clock,
      daemonId: rig.daemonId,
      signer: key,
      dials: [
        {
          carrier: 'direct',
          dial: async () => {
            if (!reachable) return undefined;
            const conn = rig.connect();
            connections.push(conn);
            return conn.carrier;
          },
        },
      ],
      onConnected: transport => {
        // The SAME hello on every connection: same identity, same epoch.
        processEpochs.push(Number(HELLO.identity.epoch));
        const bus = new BusEngine({
          side: 'process',
          transport: transport as unknown as SizedTransport<never>,
          clock: rig.clock,
          hello: HELLO,
          methods: {},
          handlers: {},
          sources: { tail },
        });
        hostBuses.push(bus);
        bus.start();
      },
    });
    const attached = rig.accepted;

    // Act: records flow, the link dies in the middle, thirty seconds pass with the tail still growing, the link returns
    link.start();
    await until(() => attached.length === 1, 'the first link');
    for (let n = 1; n <= 20; n += 1) tail.append(n);
    await until(() => heard.length >= 10, 'part of the reply');
    expect(droppedAt).toBe(10);
    expect(droppedAt).toBeLessThan(20);
    expect(heard).toHaveLength(10);
    for (let n = 21; n <= 60; n += 1) tail.append(n);
    // Thirty seconds down, a second at a time, the host retrying on its backoff the whole while
    for (let second = 0; second < 30; second += 1) {
      await rig.clock.advance(milliseconds(1_000));
      await new Promise(resolve => setImmediate(resolve));
    }
    expect(attached).toHaveLength(1);
    reachable = true;
    for (let second = 0; second < 40 && attached.length < 2; second += 1) {
      await rig.clock.advance(milliseconds(1_000));
      await until(() => link.state.state !== 'connecting', 'the walk settling');
    }
    await until(() => attached.length === 2, 'the second link');
    for (let n = 61; n <= 80; n += 1) tail.append(n);
    await until(() => heard.length >= 80, 'the whole tail');

    // Assert: every record exactly once, in order, from one epoch
    expect(heard).toEqual(Array.from({ length: 80 }, (_unused, index) => index + 1));
    expect(new Set(processEpochs)).toEqual(new Set([Number(IDENTITY.epoch)]));
    expect(hostBuses).toHaveLength(2);
    link.stop();
  });
});
