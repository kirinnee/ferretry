import { describe, expect, test } from 'bun:test';
import { milliseconds } from '@ferretry/std';
import { BUS_CLOSE_SENTENCES } from '../../../contract/bus/index.ts';
import {
  DEFAULT_LINK_BACKOFF,
  HostLink,
  LINK_ATTEMPT_DEADLINE_MS,
  type LinkCarrierName,
  type LinkDial,
  type LinkState,
} from '../../../host/link/lib/host-link.ts';
import { openHostLink } from '../../../host/link/lib/open-link.ts';
import type { ClientCarrier } from '../../../host/session/client/lib/client.ts';
import { SessionClient } from '../../../host/session/client/lib/client.ts';
import { toBase64Url } from '../../../host/session/index.ts';
import { relayCrypto } from '../host-session/identities.ts';
import { type FakeConnection, hostKey, type LinkRig, makeLinkRig, until } from './rig.ts';

interface Harness {
  readonly rig: LinkRig;
  readonly link: HostLink;
  readonly connections: FakeConnection[];
  readonly connected: { transport: unknown; carrier: LinkCarrierName }[];
  readonly states: LinkState[];
}

async function harness(
  dials: (rig: LinkRig, connections: FakeConnection[]) => readonly LinkDial[],
  options: { register?: boolean } = {},
): Promise<Harness> {
  const rig = await makeLinkRig();
  const key = await hostKey();
  if (options.register !== false) rig.mode.keys.set(key.linkId, key.spki);
  const connections: FakeConnection[] = [];
  const connected: Harness['connected'] = [];
  const states: LinkState[] = [];
  const link = new HostLink({
    crypto: relayCrypto,
    clock: rig.clock,
    daemonId: rig.daemonId,
    signer: key,
    dials: dials(rig, connections),
    onConnected: (transport, carrier) => connected.push({ transport, carrier }),
    onState: state => states.push(state),
  });
  return { rig, link, connections, connected, states };
}

const direct = (rig: LinkRig, connections: FakeConnection[]): LinkDial => ({
  carrier: 'direct',
  dial: async () => {
    const conn = rig.connect();
    connections.push(conn);
    return conn.carrier;
  },
});
const nothing = (carrier: LinkCarrierName): LinkDial => ({ carrier, dial: async () => undefined });

describe('HostLink', () => {
  test('walks the carriers in order and hands the bus transport of the first that opens', async () => {
    // Arrange
    const h = await harness((rig, connections) => [direct(rig, connections), nothing('relay')]);

    // Act
    h.link.start();
    h.link.start();
    await until(() => h.connected.length === 1, 'the connection');

    // Assert
    expect(h.connected[0]?.carrier).toBe('direct');
    expect(h.link.state).toEqual({ state: 'linked', carrier: 'direct' });
    expect(h.states.map(state => state.state)).toEqual(['connecting', 'linked']);
    h.link.stop();
  });

  test('passes over a carrier with nothing to offer, one that throws and one that is refused', async () => {
    // Arrange
    const h = await harness(
      (rig, connections) => [
        nothing('direct'),
        { carrier: 'direct', dial: async () => Promise.reject(new Error('no route')) },
        direct(rig, connections),
      ],
      {},
    );
    const refused = await harness((rig, connections) => [direct(rig, connections), nothing('relay')], {
      register: false,
    });

    // Act
    h.link.start();
    refused.link.start();
    await until(
      () => h.connected.length === 1 && refused.states.some(state => state.state === 'waiting'),
      'both walks',
    );

    // Assert
    expect(h.connected[0]?.carrier).toBe('direct');
    expect(refused.connected).toEqual([]);
    h.link.stop();
    refused.link.stop();
  });

  test('says why, waits a doubling backoff the clock owns, and walks again; a success starts the backoff over', async () => {
    // Arrange
    let open = false;
    const h = await harness((rig, connections) => [
      { carrier: 'direct', dial: async () => (open ? await direct(rig, connections).dial() : undefined) },
    ]);

    // Act
    h.link.start();
    await until(() => h.link.state.state === 'waiting', 'the first wait');
    const first = h.link.state;
    await h.rig.clock.advance(milliseconds(DEFAULT_LINK_BACKOFF.initialMs));
    await until(() => h.states.filter(state => state.state === 'waiting').length === 2, 'the second wait');
    const second = h.link.state;
    open = true;
    await h.rig.clock.advance(milliseconds(DEFAULT_LINK_BACKOFF.initialMs * 2));
    await until(() => h.connected.length === 1, 'the connection');

    // Assert
    expect(first).toEqual({
      state: 'waiting',
      sentence: 'no way to reach the daemon is open right now',
      retryInMs: 500,
    });
    expect(second).toMatchObject({ state: 'waiting', retryInMs: 1_000 });
    h.link.stop();
  });

  test('an opened session alone never starts the backoff over, so a hello refused each time climbs to the cap; a welcome does', async () => {
    // Arrange
    const h = await harness((rig, connections) => [direct(rig, connections)]);
    const waits: number[] = [];
    const openThenDrop = async (round: number, welcomed: boolean) => {
      await until(() => h.connected.length === round, 'the connection');
      if (welcomed) h.link.welcomed();
      h.connections.at(-1)?.drop();
      await until(() => h.link.state.state === 'waiting', 'the drop');
      const state = h.link.state;
      if (state.state !== 'waiting') return;
      waits.push(state.retryInMs);
      await h.rig.clock.advance(milliseconds(state.retryInMs));
    };

    // Act: ten hellos refused, then one welcomed.
    h.link.start();
    for (let round = 1; round <= 10; round += 1) await openThenDrop(round, false);
    await openThenDrop(11, true);

    // Assert
    expect(waits).toEqual([500, 1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000, 30_000, 500]);
    h.link.stop();
  });

  test('the backoff doubles up to its cap and no further', async () => {
    // Arrange
    const h = await harness(() => [nothing('direct')]);

    // Act
    h.link.start();
    const waits: number[] = [];
    for (let round = 0; round < 9; round += 1) {
      await until(() => h.link.state.state === 'waiting' && !waits.includes(-round - 1), 'a wait');
      const state = h.link.state;
      if (state.state === 'waiting') waits.push(state.retryInMs);
      await h.rig.clock.advance(milliseconds(DEFAULT_LINK_BACKOFF.maxMs));
      await until(() => h.link.state.state === 'connecting' || h.link.state.state === 'waiting', 'the next walk');
      await new Promise(resolve => setImmediate(resolve));
    }

    // Assert
    expect(waits.slice(0, 4)).toEqual([500, 1_000, 2_000, 4_000]);
    expect(Math.max(...waits)).toBe(DEFAULT_LINK_BACKOFF.maxMs);
    h.link.stop();
  });

  test('a carrier that never answers is given up on at the deadline and closed', async () => {
    // Arrange: the daemon hears nothing, so the handshake never completes
    const h = await harness((rig, connections) => [
      {
        carrier: 'direct',
        dial: async () => {
          const conn = rig.connect();
          conn.hold = true;
          connections.push(conn);
          return conn.carrier;
        },
      },
      nothing('relay'),
    ]);

    // Act
    h.link.start();
    await until(() => h.connections.length === 1, 'the dial');
    await h.rig.clock.advance(milliseconds(LINK_ATTEMPT_DEADLINE_MS));
    await until(() => h.link.state.state === 'waiting', 'giving up');

    // Assert
    expect(h.connections[0]?.ended).toBeDefined();
    expect(h.connected).toEqual([]);
    h.link.stop();
  });

  test('a carrier that never gets dialled is given up on at the deadline too', async () => {
    // Arrange
    const h = await harness(() => [
      { carrier: 'direct', dial: () => new Promise<ClientCarrier | undefined>(() => undefined) },
    ]);

    // Act
    h.link.start();
    await h.rig.clock.advance(milliseconds(LINK_ATTEMPT_DEADLINE_MS));
    await until(() => h.link.state.state === 'waiting', 'giving up');

    // Assert
    expect(h.link.state.state).toBe('waiting');
    h.link.stop();
  });

  test('a dropped link says so and walks again with a fresh connection', async () => {
    // Arrange
    const h = await harness((rig, connections) => [direct(rig, connections)]);
    h.link.start();
    await until(() => h.connected.length === 1, 'the first connection');

    // Act
    h.connections[0]?.drop();
    await until(() => h.link.state.state === 'waiting', 'the drop');
    const waiting = h.link.state;
    await h.rig.clock.advance(milliseconds(DEFAULT_LINK_BACKOFF.initialMs));
    await until(() => h.connected.length === 2, 'the second connection');

    // Assert
    expect(waiting).toEqual({ state: 'waiting', sentence: BUS_CLOSE_SENTENCES.ended, retryInMs: 500 });
    expect(h.link.state).toEqual({ state: 'linked', carrier: 'direct' });
    h.link.stop();
  });

  test('stopping ends the link, cancels a pending wait and a walk that is still opening, and is safe to repeat', async () => {
    // Arrange
    const linked = await harness((rig, connections) => [direct(rig, connections)]);
    linked.link.start();
    await until(() => linked.connected.length === 1, 'the connection');
    const waiting = await harness(() => [nothing('direct')]);
    waiting.link.start();
    await until(() => waiting.link.state.state === 'waiting', 'the wait');
    const opening = await harness((rig, connections) => [direct(rig, connections)]);

    // Act
    linked.link.stop();
    waiting.link.stop();
    opening.link.start();
    opening.link.stop();
    opening.link.stop();
    await waiting.rig.clock.advance(milliseconds(DEFAULT_LINK_BACKOFF.maxMs));
    await new Promise(resolve => setTimeout(resolve, 50));

    // Assert
    expect(linked.connections[0]?.ended).toBeDefined();
    expect(linked.link.state).toEqual({ state: 'idle' });
    expect(waiting.link.state).toEqual({ state: 'idle' });
    expect(opening.link.state).toEqual({ state: 'idle' });
    expect(opening.connected).toEqual([]);
  });

  test('a link stopped while it was still opening is closed, never left carrying nothing', async () => {
    // Arrange
    const h = await harness((rig, connections) => [direct(rig, connections)]);

    // Act
    h.link.start();
    await until(() => h.connections.length === 1, 'the dial');
    h.link.stop();
    await until(() => h.connections[0]?.ended !== undefined, 'the close');

    // Assert
    expect(h.connected).toEqual([]);
  });
});

describe('the link and the bus cap', () => {
  test('a frame larger than the bus allows closes the link transport too-large, before it is read', async () => {
    // Arrange
    const rig = await makeLinkRig();
    const key = await hostKey();
    rig.mode.keys.set(key.linkId, key.spki);
    const conn = rig.connect();
    const client = new SessionClient({ crypto: relayCrypto, daemonId: rig.daemonId, carrier: conn.carrier });
    await client.handshake();
    const opened = await openHostLink(client, key, toBase64Url(relayCrypto.randomBytes(16)));
    if (!opened.ok) throw new Error('the link did not open');
    await until(() => rig.accepted.length === 1, 'the accepted link');
    const closes: string[] = [];
    rig.accepted[0]?.transport.onClosed(closed => closes.push(closed.code));

    // Act: a length header that claims two mebibytes
    const header = new Uint8Array(4);
    new DataView(header.buffer).setUint32(0, 2 * 1024 * 1024);
    opened.link.write(header);
    await until(() => closes.length === 1, 'the transport closing');

    // Assert
    expect(closes).toEqual(['too-large']);
  });
});

describe('attempt cancellation regressions', () => {
  test('a carrier arriving after its deadline is closed before any handshake', async () => {
    // Arrange
    let finish = (_carrier: ClientCarrier | undefined) => {};
    let signal: AbortSignal | undefined;
    const h = await harness((rig, connections) => [
      {
        carrier: 'direct',
        dial: input => {
          signal = input;
          return new Promise(resolve => {
            finish = resolve;
          });
        },
      },
      { ...direct(rig, connections), carrier: 'relay' },
    ]);
    // Act
    h.link.start();
    await h.rig.clock.advance(milliseconds(LINK_ATTEMPT_DEADLINE_MS));
    await until(() => h.connected.length === 1, 'relay fallback');
    const late = h.rig.connect();
    finish(late.carrier);
    await until(() => late.ended !== undefined, 'late carrier cleanup');
    // Assert
    expect(late.sent).toEqual([]);
    expect(signal?.aborted).toBe(true);
    expect(h.connected[0]?.carrier).toBe('relay');
    expect(h.link.state.state).toBe('linked');
    h.link.stop();
  });

  test('a carrier arriving after stop is closed before any handshake', async () => {
    // Arrange
    let finish = (_carrier: ClientCarrier | undefined) => {};
    let signal: AbortSignal | undefined;
    const h = await harness(() => [
      {
        carrier: 'direct',
        dial: input => {
          signal = input;
          return new Promise(resolve => {
            finish = resolve;
          });
        },
      },
    ]);
    // Act
    h.link.start();
    h.link.stop();
    const late = h.rig.connect();
    finish(late.carrier);
    await until(() => late.ended !== undefined, 'stopped carrier cleanup');
    // Assert
    expect(late.sent).toEqual([]);
    expect(signal?.aborted).toBe(true);
    expect(h.connected).toEqual([]);
    expect(h.link.state.state).toBe('idle');
  });

  test('old stopped work cannot cancel or replace a restarted walks deadline', async () => {
    // Arrange
    const finishes: ((carrier: ClientCarrier | undefined) => void)[] = [];
    const signals: (AbortSignal | undefined)[] = [];
    const h = await harness(() => [
      {
        carrier: 'direct',
        dial: signal => {
          signals.push(signal);
          return new Promise(resolve => finishes.push(resolve));
        },
      },
    ]);
    // Act
    h.link.start();
    h.link.stop();
    h.link.start();
    finishes[0]?.(undefined);
    await new Promise(resolve => setImmediate(resolve));
    // Assert: the old work did not turn the new walk into a wait.
    expect(h.link.state.state).toBe('connecting');
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);
    expect(signals[0]).not.toBe(signals[1]);
    await h.rig.clock.advance(milliseconds(LINK_ATTEMPT_DEADLINE_MS));
    await until(() => h.link.state.state === 'waiting', 'new attempts own deadline');
    expect(h.link.state).toMatchObject({ state: 'waiting', retryInMs: 500 });
    expect(signals[1]?.aborted).toBe(true);
    h.link.stop();
  });
});
