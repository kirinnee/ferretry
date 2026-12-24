/**
 * A machine with a tunnel is away: the tunnel alone is tried every few seconds, because only the relay's dials are scarce
 * (`app/carriers/outage-gate.ts`). On a running clock, through the real shell transport, router and connection model: how
 * soon the page finds the machine, and what that costs the relay.
 */
import { describe, expect, test } from 'bun:test';
import { TUNNEL_TRIES_MS, TUNNEL_TRY_EVERY_MS } from '../../../app/carriers/outage-gate.ts';
import type { CarrierPreference } from '../../../app/lib/carrier-preference.ts';
import { DaemonConnectionHealth } from '../../../app/lib/connection-health.ts';
import type { ScriptedHost } from '../../support/browser-network.ts';
import { rig } from '../../support/router-rig.ts';

const RELAY = { kind: 'relay', url: 'wss://relay.example' };
const RELAY_HOST = 'relay.example';
const TUNNEL = { kind: 'tunnel', url: 'https://k3x9.tunnels.example.com' };
const TUNNEL_HOST = 'k3x9.tunnels.example.com';

/** A page with three streams whose machine is away; every wait of the loop is the longest there is. */
async function away(options: { chosen?: CarrierPreference; carriers?: readonly unknown[] } = {}) {
  let now = 0;
  let due: { readonly at: number; readonly run: () => void }[] = [];
  /** Counts what moves the page: a timer that moved nothing needs no time to settle. */
  let stirred = 0;
  const after = (ms: number, run: () => void): void => {
    stirred += 1;
    due.push({ at: now + ms, run });
  };
  const hosts: Record<string, ScriptedHost> = {
    'laptop.example.test': { kind: 'dead' },
    [RELAY_HOST]: { kind: 'absent', code: 4404 },
    [TUNNEL_HOST]: { kind: 'dead' },
  };
  const settle = async (): Promise<void> => {
    const turn = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));
    // A machine that answers does so with real cryptography, which nothing here can see the end of.
    if (Object.values(hosts).some(host => host.kind === 'carries')) for (let i = 0; i < 25; i += 1) await turn();
    for (let quiet = 0, seen = stirred; quiet < 6; quiet += 1) {
      await turn();
      if (stirred !== seen) quiet = 0;
      seen = stirred;
    }
  };
  const dials: { readonly at: number; readonly host: string }[] = [];
  const page: { read?: () => Promise<unknown>; health?: DaemonConnectionHealth } = {};
  const r = await rig(
    hosts,
    options.carriers ?? [RELAY, TUNNEL],
    options.chosen ?? 'relay',
    null,
    network => url => {
      stirred += 1;
      dials.push({ at: now, host: new URL(url).host });
      return network.openSocket(url);
    },
    () => {
      const health = new DaemonConnectionHealth(
        {
          now: () => now,
          random: () => 0.999,
          isOnline: () => true,
          schedule: (run, ms) => {
            let live = true;
            after(ms, () => {
              if (live) run();
            });
            return () => {
              live = false;
            };
          },
        },
        async () => await page.read?.(),
      );
      page.health = health;
      return {
        after,
        now: () => now,
        random: () => 0.5,
        chosen: () => options.chosen !== undefined,
        health,
        outages: health,
      };
    },
  );
  r.fx.acceptStreams();
  const transport = await r.connect();
  const { health } = page;
  if (transport === undefined || health === undefined) throw new Error('no transport');
  page.read = async () => (await transport.request({ method: 'GET', path: '/v1/carriers' })).status === 200;
  await transport.request({ method: 'GET', path: '/v1/projects' }).catch(() => undefined);
  const closes: (() => void)[] = [];
  const streams = ['/v1/events', '/v1/bus', '/v1/draft'].map((path, at) => {
    const seen: string[] = [];
    // A stream that asked and found nobody is asked for again, as every caller does.
    const begin = (): void => {
      const socket = transport.socket(path, {
        onOpen: () => seen.push('open'),
        onFrame: () => undefined,
        onClose: () => after(1_000, begin),
      });
      closes[at] = () => socket.close();
    };
    begin();
    return seen;
  });
  await settle();
  const until = async (at: number): Promise<void> => {
    for (;;) {
      const next = due.filter(timer => timer.at <= at).sort((a, b) => a.at - b.at)[0];
      if (next === undefined) break;
      due = due.filter(timer => timer !== next);
      now = Math.max(now, next.at);
      const before = stirred;
      next.run();
      for (let turn = 0; turn < 2; turn += 1) await new Promise<void>(resolve => setTimeout(resolve, 0));
      if (stirred !== before) await settle();
    }
    now = at;
  };
  const retries = (): number => {
    const state = health.state(r.fx.daemonId);
    return state.kind === 'reconnecting' ? state.attempt : 0;
  };
  const dialsTo = (host: string): number[] => dials.filter(dial => dial.host === host).map(dial => dial.at);
  /** The streams, once every handshake that is under way had its time: the clock stands still for them. */
  const opened = async (): Promise<readonly string[][]> => {
    for (let i = 0; i < 500 && streams.some(seen => seen.length === 0); i += 1)
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    return streams;
  };
  /** The looks alone: no retry of this rig falls on a full three seconds. */
  const looks = (): number[] => dialsTo(TUNNEL_HOST).filter(at => at > 0 && at % TUNNEL_TRY_EVERY_MS === 0);
  return { r, hosts, until, streams, opened, closes, retries, dialsTo, looks, health };
}

describe('a machine with a tunnel is away', () => {
  for (const chosen of [undefined, 'auto'] as const)
    for (const back of [5_000, 47_000, 117_000])
      test(`${chosen ?? 'the default'}, back after ${String(back / 1_000)} s: the tunnel is dialled within three seconds, and the relay not once more than there were retries`, async () => {
        const w = await away(chosen === undefined ? {} : { chosen });
        await w.until(back);
        // One dial per retry, and the one that found out.
        expect(w.dialsTo(RELAY_HOST).length).toBe(w.retries() + 1);
        expect(w.streams).toEqual([[], [], []]);

        // Only the tunnel is back: the relay still says that nobody is there.
        w.hosts[TUNNEL_HOST] = { kind: 'carries', carrier: 'tunnel' };
        await w.until(back + TUNNEL_TRY_EVERY_MS);

        expect(w.dialsTo(TUNNEL_HOST).some(at => at >= back)).toBe(true);
        expect(await w.opened()).toEqual([['open'], ['open'], ['open']]);
        expect(w.health.state(w.r.fx.daemonId)).toEqual({ kind: 'connected' });
        w.r.fx.layer.close();
      });

  test('after two minutes the tunnel is asked at the relay’s pace again', async () => {
    const w = await away();
    await w.until(TUNNEL_TRIES_MS + 60_000);
    const late = w.dialsTo(TUNNEL_HOST).filter(at => at > TUNNEL_TRIES_MS);
    expect(late.length).toBeLessThanOrEqual(6);
    expect(late.length).toBeGreaterThan(4);
    expect(w.dialsTo(RELAY_HOST).length).toBe(w.retries() + 1);
    w.r.fx.layer.close();
  });

  test('a silent tunnel: the tries go on beside it, and still cost the relay nothing', async () => {
    const w = await away();
    w.hosts[TUNNEL_HOST] = { kind: 'silent' };
    await w.until(40_000);
    expect(w.dialsTo(RELAY_HOST).length).toBeLessThanOrEqual(w.retries() + 1);
    w.hosts[TUNNEL_HOST] = { kind: 'carries', carrier: 'tunnel' };
    await w.until(40_000 + TUNNEL_TRY_EVERY_MS);
    expect(await w.opened()).toEqual([['open'], ['open'], ['open']]);
    w.r.fx.layer.close();
  });

  for (const [says, host] of [
    ['opens and says nothing', { kind: 'opens' }],
    ['says a first word and hangs', { kind: 'impostor', answer: () => new Promise<never>(() => undefined) }],
  ] as const)
    test(`a tunnel that ${says} costs the machine one arrival beside the retries, not one every three seconds`, async () => {
      const w = await away();
      w.hosts[TUNNEL_HOST] = host;
      await w.until(TUNNEL_TRIES_MS);
      // Every retry dials both, the relay a moment later; the one more is the look that opened.
      const retried = w.dialsTo(TUNNEL_HOST).length - 1;
      expect(retried).toBeGreaterThan(5);
      expect(retried).toBeLessThanOrEqual(w.dialsTo(RELAY_HOST).length + 1);
      w.r.fx.layer.close();
    });

  test('a look that opened is the last one, also when the stream that looked is closed while it hangs', async () => {
    const w = await away();
    w.hosts[TUNNEL_HOST] = { kind: 'opens' };
    await w.until(TUNNEL_TRY_EVERY_MS + 500);
    expect(w.looks()).toEqual([TUNNEL_TRY_EVERY_MS]);
    w.closes[0]?.();
    await w.until(30_000);
    expect(w.looks()).toEqual([TUNNEL_TRY_EVERY_MS]);
    w.r.fx.layer.close();
  });

  test('a look refused while another session is opening there is not asked again before its time', async () => {
    const w = await away();
    // The first retry holds the tunnel open; the look beside it is refused, which for any other dial would mean "busy".
    w.hosts[TUNNEL_HOST] = { kind: 'opens' };
    await w.until(2_000);
    w.hosts[TUNNEL_HOST] = { kind: 'dead' };
    await w.until(2 * TUNNEL_TRY_EVERY_MS);
    expect(w.dialsTo(TUNNEL_HOST).filter(at => at > 2_000)).toEqual([TUNNEL_TRY_EVERY_MS, 2 * TUNNEL_TRY_EVERY_MS]);
    w.r.fx.layer.close();
  });

  test('without a tunnel, or with “Relay only” chosen, nothing is tried in between', async () => {
    for (const options of [{ carriers: [RELAY] }, { chosen: 'relay' as const }]) {
      const w = await away(options);
      await w.until(60_000);
      expect(w.dialsTo(TUNNEL_HOST)).toEqual([]);
      expect(w.dialsTo(RELAY_HOST).length).toBe(w.retries() + 1);
      w.r.fx.layer.close();
    }
  });
});
