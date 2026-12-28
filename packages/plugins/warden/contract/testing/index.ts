/** @ferretry/plugin-warden/contract/testing — the contract's fake and conformance suite (§7.8). */
import { describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { WardenApi } from '../port.ts';
import { StopSchema, type NeedsOwnerWhy, type Stop, type StopRead, type WardenOpenStopsApi } from '../stops.ts';
import { DEFAULT_WARDEN_CONFIG, effectiveWardenConfig, type WardenBlessingView, type WardenFile } from '../wire.ts';

const AT = '2026-11-07T09:00:00.000Z' as Instant;

/** In-memory `WardenApi`: settings merge over the default, a sweep with nothing wrong finds nothing, a leave is a blessing. */
export function fakeWarden(): WardenApi {
  let file: WardenFile = {};
  const blessings = new Map<string, WardenBlessingView>();
  return {
    flags: async () => [],
    config: async () => effectiveWardenConfig(file),
    configure: async patch => {
      file = { ...file, ...patch };
      return effectiveWardenConfig(file);
    },
    sweep: async () => ({ sweptAt: AT, flags: [] }),
    investigate: async request => ({ state: 'queued', message: `looking at ${request.ferret}` }),
    leave: async request => {
      const blessing: WardenBlessingView = {
        ferret: request.ferret,
        kinds: [],
        expiresAt: AT,
        by: 'owner',
        ...(request.duration === 'until_change' ? { untilChange: true as const } : {}),
      };
      blessings.set(request.ferret, blessing);
      return blessing;
    },
    blessed: async ferret => blessings.get(ferret),
  };
}

export function wardenConformance(name: string, make: () => WardenApi): void {
  describe(`WardenApi conformance: ${name}`, () => {
    test('with no file the settings are the default: on, and free (both triage layers off)', async () => {
      const config = await make().config();
      expect(config).toEqual(DEFAULT_WARDEN_CONFIG);
      expect(config.layers).toEqual({ jev: false, llm: false });
      expect(config.mayActAlone.stop).toBe(false);
    });
    test('a settings patch changes the keys it names and keeps the rest', async () => {
      const api = make();
      const after = await api.configure({ caps: { jevUsdPerDay: 1 } });
      expect(after.caps).toEqual({ ...DEFAULT_WARDEN_CONFIG.caps, jevUsdPerDay: 1 });
      expect(after.intervalMinutes).toBe(2);
    });
    test('leaving a ferret alone is remembered', async () => {
      const api = make();
      const ferret = 'f1' as FerretId;
      expect(await api.blessed(ferret)).toBeUndefined();
      await api.leave({ ferret, duration: '1h' });
      expect((await api.blessed(ferret))?.by).toBe('owner');
    });
  });
}

/**
 * In-memory `WardenOpenStopsApi` for a plugin's own tests (Usage, Loops, Board): `report` is idempotent by key and numbers the
 * open points from 1; `settle` ends one; `ack` and `needOwner` stand in for the ladder's side of it.
 */
export function fakeOpenStops(): WardenOpenStopsApi & {
  ack(key: string, by: string, words: string, at?: string): void;
  needOwner(key: string, why: NeedsOwnerWhy, at?: string): void;
  readonly reported: readonly Stop[];
} {
  const stops = new Map<string, { stop: Stop; read: StopRead }>();
  return {
    get reported() {
      return [...stops.values()].map(entry => entry.stop);
    },
    report: async input => {
      const stop = StopSchema.parse(input);
      const kept = stops.get(stop.key);
      if (kept !== undefined) return { id: kept.read.id };
      const id = stops.size + 1;
      stops.set(stop.key, {
        stop,
        read: {
          key: stop.key,
          id,
          state: 'open',
          openedAt: stop.at,
          asked: [],
          ...(stop.ownerOnly === true ? { ownerOnly: true as const } : {}),
        },
      });
      return { id };
    },
    settle: async (key, why) => {
      const kept = stops.get(key);
      if (kept === undefined || kept.read.state === 'settled') return;
      kept.read = { ...kept.read, state: 'settled', settled: why };
    },
    read: async keys => keys.flatMap(key => (stops.has(key) ? [(stops.get(key) as { read: StopRead }).read] : [])),
    ack: (key, by, words, at = AT) => {
      const kept = stops.get(key);
      if (kept === undefined) return;
      kept.read = {
        ...kept.read,
        state: 'acked',
        by: by === 'owner' ? 'owner' : (by as FerretId),
        byName: by,
        words,
        at: at as Instant,
        outcome: 'handled',
      };
    },
    needOwner: (key, why, at = AT) => {
      const kept = stops.get(key);
      if (kept === undefined) return;
      kept.read = { ...kept.read, state: 'needs-owner', outcome: 'needs-owner', needsOwner: why, at: at as Instant };
    },
  };
}
