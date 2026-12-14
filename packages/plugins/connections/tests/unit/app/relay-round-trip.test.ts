/**
 * The relay's round trip is measured through the daemon (`app/lib/relay-round-trip.ts`, `app/carriers/router.ts`): the
 * edge's `fy-pong` never crosses the rendezvous's leg to the daemon, so the figure is one read the daemon answered.
 * Direct and tunnel pongs are the daemon's own and stay as they were.
 */
import { describe, expect, test } from 'bun:test';
import type { BrowserSocket } from '../../../app/adapters/browser-relay-dial.ts';
import { KEEPALIVE_INTERVAL_MS } from '../../../app/carriers/carrier-socket.ts';
import { RELAY_PROBE_INTERVAL_MS, RelayRoundTrip } from '../../../app/lib/relay-round-trip.ts';
import { rig } from '../../support/router-rig.ts';

const DIRECT = 'https://laptop.example.test';
const RELAY = 'wss://relay.example';
const pause = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 15));

/** The page's pong takes `POND_MS`; the rendezvous → daemon leg and back, which the pong never crosses, takes `LEG_MS`. */
const POND_MS = 30;
const LEG_MS = 90;

async function pingedRig(host: string, carrier: 'relay' | 'direct', carriers: readonly unknown[], withProbe = true) {
  const clock = { at: 0 };
  const sockets: BrowserSocket[] = [];
  const rtts: number[] = [];
  const probes: string[] = [];
  const r = await rig(
    { [host]: { kind: 'carries', carrier } },
    carriers,
    'auto',
    null,
    network => url => {
      const socket = network.openSocket(url);
      sockets.push(socket);
      return socket;
    },
    {
      monotonic: () => clock.at,
      rtt: ms => void rtts.push(ms),
      ...(withProbe
        ? {
            relayProbe: async (daemonId: string) => {
              probes.push(daemonId);
              clock.at += POND_MS + LEG_MS;
              return true;
            },
          }
        : {}),
    },
  );
  const transport = await r.connect();
  if (transport === undefined) throw new Error('no transport');
  await transport.request({ method: 'GET', path: '/v1/carriers' });
  /** One keepalive ping, answered by the carrier's own pong after `POND_MS`. */
  const ping = async (): Promise<void> => {
    clock.at += KEEPALIVE_INTERVAL_MS;
    r.timers.fireExactly(KEEPALIVE_INTERVAL_MS);
    clock.at += POND_MS;
    sockets[0]?.onmessage?.({ data: 'fy-pong' });
    await pause();
  };
  return { r, rtts, probes, ping };
}

describe('a relay ping includes the rendezvous → daemon leg', () => {
  test('on a relay session the reported round trip is the daemon-answered read, not the edge pong', async () => {
    const { r, rtts, probes, ping } = await pingedRig(new URL(RELAY).host, 'relay', [{ kind: 'relay', url: RELAY }]);

    await ping();

    // The pong alone said 30 ms; the read through the daemon, with its simulated leg, says 120.
    expect(probes).toEqual([r.fx.daemonId]);
    expect(rtts).toEqual([POND_MS + LEG_MS]);
    r.fx.layer.close();
  });

  test('without a probe the relay reports the pong, which is what read low', async () => {
    const { r, rtts, ping } = await pingedRig(new URL(RELAY).host, 'relay', [{ kind: 'relay', url: RELAY }], false);

    await ping();

    expect(rtts).toEqual([POND_MS]);
    r.fx.layer.close();
  });

  test('a direct ping is the daemon’s own pong: unchanged, and nothing is read', async () => {
    const { r, rtts, probes, ping } = await pingedRig(new URL(DIRECT).host, 'direct', [
      { kind: 'direct', url: DIRECT },
    ]);

    await ping();

    expect(probes).toEqual([]);
    expect(rtts).toEqual([POND_MS]);
    r.fx.layer.close();
  });
});

describe('the read is spaced', () => {
  const rig2 = (answers: () => Promise<boolean>) => {
    const clock = { at: 0 };
    const trip = new RelayRoundTrip({ probe: answers, monotonic: () => clock.at });
    return { clock, trip };
  };

  test('one read per interval, however many sessions ping', async () => {
    let reads = 0;
    const { clock, trip } = rig2(async () => {
      reads += 1;
      return true;
    });
    expect(await trip.measure('d')).toBe(0);
    clock.at = RELAY_PROBE_INTERVAL_MS - 1;
    expect(await trip.measure('d')).toBeUndefined();
    clock.at = RELAY_PROBE_INTERVAL_MS;
    expect(await trip.measure('d')).toBe(0);
    expect(reads).toBe(2);
  });

  test('a read still out is not asked again', async () => {
    let release = (): void => undefined;
    const { clock, trip } = rig2(() => new Promise<boolean>(resolve => (release = () => resolve(true))));
    const first = trip.measure('d');
    clock.at = 2 * RELAY_PROBE_INTERVAL_MS;
    expect(await trip.measure('d')).toBeUndefined();
    release();
    expect(await first).toBe(2 * RELAY_PROBE_INTERVAL_MS);
  });

  test('no answer, or a failed read, is no round trip — never a long one', async () => {
    expect(await rig2(async () => false).trip.measure('d')).toBeUndefined();
    expect(
      await rig2(async () => {
        throw new Error('the carrier ended');
      }).trip.measure('d'),
    ).toBeUndefined();
  });
});
