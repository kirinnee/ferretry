import { describe, expect, test } from 'bun:test';
import type { FerretRecord } from '../../../../contract/index.ts';
import feature from '../../../../daemon/features/remote-machines.feature.ts';
import type { FerretsContext } from '../../../../daemon/features/types.ts';
import type { BoundRemote, MachineSeat } from '../../../../daemon/lib/remote/index.ts';

const record = {
  id: 'f-1',
  harness: 'claude-code',
  machine: 'h1',
  machineFolder: 'work',
  machineLedger: 'L1',
  state: 'working',
} as unknown as FerretRecord;

/** The feature over a played daemon: one ferret on machine `h1`, which Gate may or may not still know. */
function wired(known: readonly string[]) {
  const settled: string[] = [];
  const periods: number[] = [];
  const stops: (() => unknown)[] = [];
  let bound!: BoundRemote;
  const late: { hostRevoked?: (host: string) => Promise<void> } = {};
  let cancelled = 0;
  const seat = {
    serial: { run: async (_key: string, work: () => Promise<unknown>) => await work() },
    settle: async (current: FerretRecord, state: string) => void settled.push(`${current.id} ${state}`),
  } as unknown as MachineSeat;
  const context = {
    kernel: {
      clock: {
        nowMs: () => 1,
        now: () => '2026-11-06T09:00:00.000Z',
        after: () => () => {},
        every: (ms: number) => {
          periods.push(Number(ms));
          return () => {
            cancelled += 1;
          };
        },
      },
      hosted: { peer: () => undefined, onState: () => () => {} },
      lifecycle: { onStop: (work: () => unknown) => void stops.push(work) },
    },
    registry: { list: () => [{ id: 'f-1', machine: 'h1' }], get: () => record, detailsOf: () => undefined },
    service: {
      bindRemote: (bind: (lent: MachineSeat) => BoundRemote) => {
        bound = bind(seat);
      },
    },
    log: { warn: () => {} },
    late,
    ready: async () => {},
    needs: { gate: { knownHosts: async () => known, audit: async () => {} } },
  } as unknown as FerretsContext;
  feature.register(context);
  return { late, settled, periods, stops, bound: () => bound, cancelled: () => cancelled };
}

const turn = async () => await new Promise<void>(resolve => setTimeout(resolve, 5));

describe('the linked machines, wired', () => {
  test('the service is given the acts, and the machines are looked at once records are loaded', async () => {
    const world = wired(['h1']);
    await turn();
    expect(typeof world.bound().start).toBe('function');
    expect(typeof world.bound().end).toBe('function');
    expect(world.periods).toContain(10_000);
    expect(world.settled).toEqual([]);
    for (const stop of world.stops) await stop();
    expect(world.cancelled()).toBeGreaterThan(0);
  });

  test('a revoked machine settles its ferrets, whether the revoke was heard or found at boot', async () => {
    const heard = wired(['h1']);
    await turn();
    await heard.late.hostRevoked?.('h1');
    expect(heard.settled).toEqual(['f-1 stopped']);

    const missed = wired([]);
    await turn();
    expect(missed.settled).toEqual(['f-1 stopped']);
  });
});
