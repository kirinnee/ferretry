import { describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/kernel/contract';
import {
  type FerretEnd,
  ferretEnd,
  OWN_SCRATCH_KEEP_MS,
  type ScratchSweepPorts,
  sweepOwnScratch,
} from '../../daemon/lib/scratch-sweep.ts';

const NOW = Date.parse('2026-12-28T20:00:00.000Z');
const stopped = (agoMs: number): FerretEnd => ({ stoppedAtMs: NOW - agoMs });
const OLD = stopped(OWN_SCRATCH_KEEP_MS + 1);

async function swept(ends: Readonly<Record<string, FerretEnd>>, over: Partial<ScratchSweepPorts> = {}) {
  const cleared: string[] = [];
  const count = await sweepOwnScratch({
    homes: async () => Object.keys(ends),
    holds: async () => true,
    endOf: async ferret => ends[ferret],
    clear: async ferret => cleared.push(ferret) > 0,
    nowMs: () => NOW,
    ...over,
  });
  return { cleared, count };
}

describe('the own folder of a ferret that ended', () => {
  test('is emptied seven days after the end, and at once when the ferret was deleted', async () => {
    const ends = {
      old: OLD,
      week: stopped(OWN_SCRATCH_KEEP_MS),
      fresh: stopped(60_000),
      gone: 'deleted',
      unknown: undefined,
    };
    expect(await swept(ends as Record<string, FerretEnd>)).toEqual({ cleared: ['old', 'gone'], count: 2 });
  });

  test('stays when it holds nothing, when it cannot be emptied, or when the ferret was started in between', async () => {
    expect((await swept({ old: OLD }, { holds: async () => false })).cleared).toEqual([]);
    expect((await swept({ old: OLD }, { clear: async () => false })).count).toBe(0);
    const seen = [OLD, undefined];
    expect((await swept({ old: OLD }, { endOf: async () => seen.shift() })).cleared).toEqual([]);
  });
});

describe('what Ferrets says of a ferret', () => {
  const ferret = 'f1' as FerretId;
  type Ferrets = NonNullable<Parameters<typeof ferretEnd>[1]>;
  const says = async (state: string, stateAt: string, purged?: boolean): Promise<FerretEnd> =>
    await ferretEnd(ferret, {
      get: async () => ({ state, stateAt }),
      purgeDone: async () => purged,
    } as unknown as Ferrets);

  test('only one that is stopped, or deleted, has an end', async () => {
    expect(await says('stopped', '2026-12-28T20:00:00.000Z')).toEqual({ stoppedAtMs: NOW });
    for (const state of ['working', 'idle', 'needs-input'])
      expect(await says(state, '2026-01-01T00:00:00.000Z')).toBeUndefined();
    expect(await says('stopped', 'no time')).toBeUndefined();
    expect(await says('stopped', '2026-12-28T20:00:00.000Z', true)).toBe('deleted');
    expect(await ferretEnd(ferret, { get: async () => undefined } as unknown as Ferrets)).toBeUndefined();
    expect(await ferretEnd(ferret, undefined)).toBeUndefined();
  });
});
