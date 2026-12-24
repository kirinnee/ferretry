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

const settle = async (): Promise<void> => {
  for (let i = 0; i < 25; i += 1) await new Promise<void>(resolve => setTimeout(resolve, 0));
};

/** A page with three streams whose machine is away; every wait of the loop is the longest there is. */
async function away(options: { chosen?: CarrierPreference; carriers?: readonly unknown[] } = {}) {
  let now = 0;
  let due: { readonly at: number; readonly run: () => void }[] = [];
  const after = (ms: number, run: () => void): void => void due.push({ at: now + ms, run });
  const hosts: Record<string, ScriptedHost> = {
    'laptop.example.test': { kind: 'dead' },
    [RELAY_HOST]: { kind: 'absent', code: 4404 },
    [TUNNEL_HOST]: { kind: 'dead' },
  };
  const dials: { readonly at: number; readonly host: string }[] = [];
  const page: { read?: () => Promise<unknown>; health?: DaemonConnectionHealth } = {};
  const r = await rig(
    hosts,
    options.carriers ?? [RELAY, TUNNEL],
    options.chosen ?? 'relay',
    null,
    network => url => {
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
  const streams = ['/v1/events', '/v1/bus', '/v1/draft'].map(path => {
    const seen: string[] = [];
    // A stream that asked and found nobody is asked for again, as every caller does.
    const begin = (): void =>
      void transport.socket(path, {
        onOpen: () => seen.push('open'),
        onFrame: () => undefined,
        onClose: () => after(1_000, begin),
      });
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
      next.run();
      await settle();
    }
    now = at;
  };
  const retries = (): number => {
    const state = health.state(r.fx.daemonId);
    return state.kind === 'reconnecting' ? state.attempt : 0;
  };
  const dialsTo = (host: string): number[] => dials.filter(dial => dial.host === host).map(dial => dial.at);
  return { r, hosts, until, streams, retries, dialsTo, health };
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
        expect(w.streams).toEqual([['open'], ['open'], ['open']]);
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
    expect(w.streams).toEqual([['open'], ['open'], ['open']]);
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
